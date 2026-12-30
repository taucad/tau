//! What is asked, on one grid.

use rayon::prelude::*;

use crate::{Answer, Fill, Grid, Mesh, Refusal, cube, fill, levels::Mapped};

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Physics {
    /// Bending and pulling. A node has three values, how far it moves along x, y and z.
    Solid,
    /// Heat, charge, current, seepage, sound. A node has one value.
    Flux,
}

impl Physics {
    /// How many values a node has.
    pub fn values(self) -> usize {
        match self {
            Self::Solid => 3,
            Self::Flux => 1,
        }
    }
}

/// What a material does. There are a few of them for a problem, so their size does not matter.
#[allow(clippy::large_enum_variant)]
#[derive(Debug, Clone, Copy, PartialEq)]
pub enum Values {
    /// Stress from strain (xx, yy, zz, yz, zx, xy; the last three count both ways), in pascals. It may differ for each
    /// direction, as in a printed part.
    Solid([[f64; 6]; 6]),
    /// What flows for a slope of 1, for heat in W/(m K). It may differ for each direction.
    Flux([[f64; 3]; 3]),
}

impl Values {
    /// Alike in all directions: Young's modulus in pascals, and Poisson's ratio.
    pub fn stiff(young: f64, poisson: f64) -> Self {
        let across = young * poisson / ((1.0 + poisson) * (1.0 - 2.0 * poisson));
        let shear = young / (2.0 * (1.0 + poisson));
        Self::Solid(std::array::from_fn(|i| {
            std::array::from_fn(|j| match (i == j, i < 3 && j < 3) {
                (true, true) => across + 2.0 * shear,
                (true, false) => shear,
                (false, true) => across,
                (false, false) => 0.0,
            })
        }))
    }

    /// Alike in all directions.
    pub fn conducting(conductivity: f64) -> Self {
        Self::Flux(std::array::from_fn(|i| std::array::from_fn(|j| if i == j { conductivity } else { 0.0 })))
    }

    /// Whether it takes work to bend it, whatever the way, and as much on the way back.
    fn is_sound(&self) -> bool {
        match self {
            Self::Solid(m) => takes_work(m),
            Self::Flux(m) => takes_work(m),
        }
    }
}

/// Symmetric and positive, by Cholesky.
fn takes_work<const N: usize>(m: &[[f64; N]; N]) -> bool {
    let mut l = [[0.0; N]; N];
    for i in 0..N {
        for j in 0..=i {
            let size = (m[i][i] * m[j][j]).sqrt();
            if (m[i][j] - m[j][i]).abs() > 1e-9 * size {
                return false;
            }
            let left = m[i][j] - (0..j).map(|k| l[i][k] * l[j][k]).sum::<f64>();
            if i == j {
                if !(left > 1e-9 * m[i][i] && left.is_finite()) {
                    return false;
                }
                l[i][i] = left.sqrt();
            } else {
                l[i][j] = left / l[j][j];
            }
        }
    }
    true
}

/// A value that is given. `node` is from [`Grid::node`]; `axis` is 0 for [`Physics::Flux`].
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct Held {
    pub node: u32,
    pub axis: u8,
    pub value: f64,
}

/// What acts on a node: newtons along an axis, or watts.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct Load {
    pub node: u32,
    pub axis: u8,
    pub amount: f64,
}

/// What draws a node's value to another one, the harder the further it is away: the air round a warm part, a spring, or
/// what a node held a moment before.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct Film {
    pub node: u32,
    pub axis: u8,
    /// W/K, or N/m.
    pub pull: f64,
    pub toward: f64,
}

/// A question in SI units on one grid.
#[derive(Debug, Clone)]
pub struct Problem {
    pub grid: Grid,
    pub fill: Fill,
    /// Which entry of `material` each cube of `fill` is made of. Empty when there is only one.
    pub region: Vec<u8>,
    pub physics: Physics,
    pub material: Vec<Values>,
    pub held: Vec<Held>,
    /// Several on one node add up, and so do films.
    pub loads: Vec<Load>,
    pub film: Vec<Film>,
}

/// Bytes for a grid with so many nodes that count, see [`Problem::needs`].
fn needs(nodes: usize, physics: Physics) -> u64 {
    // Measured at up to 511 and 272. The lists of the fill and an answer to begin from are the caller's.
    let each = match physics {
        Physics::Solid => 560,
        Physics::Flux => 300,
    };
    each * nodes as u64 + 100_000
}

/// The finest grid on which a solve keeps to `bytes`, with its fill, but no finer than `finest` metres for a cube.
/// Parts in one assembly share a grid, so give all their surfaces at once.
pub fn within(mesh: &Mesh, physics: Physics, bytes: u64, finest: f64) -> Result<(Grid, Fill), Refusal> {
    if !(finest > 0.0 && finest.is_finite()) {
        return Err(Refusal::Unusable("the size of a cube"));
    }
    let bound = |pick: fn(f64, f64) -> f64, from: f64| {
        mesh.points.iter().fold([from; 3], |b, p| std::array::from_fn(|x| pick(b[x], p[x])))
    };
    let (low, high) = (bound(f64::min, f64::INFINITY), bound(f64::max, f64::NEG_INFINITY));
    let size = (0..3).map(|x| high[x] - low[x]).fold(0.0, f64::max);
    if !size.is_finite() || size <= 0.0 {
        return Err(Refusal::Empty);
    }
    // From coarse to fine, so that no try is much larger than the one that fits.
    let mut best = None;
    let mut side = size / 2.0;
    loop {
        side = side.max(finest);
        let grid = Grid::round(low, high, side)?;
        // A part may be thinner than a coarse cube is worth.
        match fill(mesh, &grid) {
            Ok(filled) => {
                if needs(nodes_of(&grid, &filled).len(), physics) > bytes {
                    break;
                }
                best = Some((grid, filled));
            }
            Err(Refusal::Empty) => {}
            Err(other) => return Err(other),
        }
        if side <= finest {
            break;
        }
        side *= 0.8;
    }
    best.ok_or(Refusal::TooLarge)
}

/// The nodes that cubes of a fill touch, in the order of their numbers.
pub(crate) fn nodes_of(grid: &Grid, fill: &Fill) -> Vec<u32> {
    let mut nodes: Vec<u32> = fill.cubes.par_iter().flat_map_iter(|c| grid.corners(*c)).collect();
    nodes.par_sort_unstable();
    nodes.dedup();
    nodes
}

/// What a solve starts from: what acts on each value of [`Problem::nodes`], and the value of each held one.
#[derive(Debug, Clone, PartialEq)]
pub struct Case {
    pub acts: Vec<f64>,
    /// Values that are not held are passed over.
    pub given: Vec<f64>,
}

impl Problem {
    /// The nodes that cubes of the fill touch, in the order of their numbers. Every list with a value for each node
    /// follows this one, and a [`Physics::Solid`] has its three values side by side.
    pub fn nodes(&self) -> Vec<u32> {
        nodes_of(&self.grid, &self.fill)
    }

    /// How many bytes a solve on the processor takes at most, all grids and lists together. `examples/known.rs` holds it
    /// to that for a block, a sheet and a rod.
    pub fn needs(&self) -> u64 {
        needs(self.nodes().len(), self.physics)
    }

    /// What acts on each value of `nodes`, without the films.
    pub fn loads_on(&self, nodes: &[u32]) -> Result<Vec<f64>, Refusal> {
        self.gather(nodes, self.loads.iter().map(|l| (l.node, l.axis, l.amount)))
    }

    /// How hard films pull at each value of `nodes`, and what they push with while the value is zero.
    pub fn films_on(&self, nodes: &[u32]) -> Result<(Vec<f64>, Vec<f64>), Refusal> {
        let pull = self.gather(nodes, self.film.iter().map(|f| (f.node, f.axis, f.pull)))?;
        let push = self.gather(nodes, self.film.iter().map(|f| (f.node, f.axis, f.pull * f.toward)))?;
        Ok((pull, push))
    }

    /// The value that each value of `nodes` is held at, if it is.
    pub fn held_on(&self, nodes: &[u32]) -> Result<Vec<Option<f64>>, Refusal> {
        let mut all = vec![None; nodes.len() * self.physics.values()];
        for held in &self.held {
            let i = nodes.binary_search(&held.node).map_err(|_| Refusal::Outside)?;
            all[i * self.physics.values() + usize::from(held.axis)] = Some(held.value);
        }
        Ok(all)
    }

    /// Adds up amounts by the value they belong to. One on a node that no cube touches has nothing to act on.
    fn gather(&self, nodes: &[u32], amounts: impl Iterator<Item = (u32, u8, f64)>) -> Result<Vec<f64>, Refusal> {
        let mut all = vec![0.0; nodes.len() * self.physics.values()];
        for (node, axis, amount) in amounts {
            if amount != 0.0 {
                let i = nodes.binary_search(&node).map_err(|_| Refusal::Outside)?;
                all[i * self.physics.values() + usize::from(axis)] += amount;
            }
        }
        Ok(all)
    }

    /// Its cubes and nodes, and what is known of each value.
    pub(crate) fn mapped(&self, nodes: Vec<u32>) -> Result<Mapped, Refusal> {
        let is_held = self.held_on(&nodes)?.iter().map(Option::is_some).collect();
        let pull = self.films_on(&nodes)?.0;
        Ok(Mapped::new(self.grid, self.fill.clone(), self.region.clone(), nodes, is_held, pull))
    }

    pub(crate) fn check(&self) -> Result<(), Refusal> {
        let Self { grid, fill, region, physics, material, .. } = self;
        if !crate::rules::fits(grid.cells) {
            return Err(Refusal::TooLarge);
        }
        let cubes: u64 = grid.cells.iter().map(|n| u64::from(*n)).product();
        let sorted = fill.cubes.windows(2).all(|w| w[0] < w[1]) && fill.cubes.last().is_none_or(|c| u64::from(*c) < cubes);
        let kind = |m: &Values| matches!((m, physics), (Values::Solid(_), Physics::Solid) | (Values::Flux(_), Physics::Flux));
        let axis = |a: u8| usize::from(a) < physics.values();
        let checks = [
            (grid.side > 0.0 && grid.side.is_finite(), "the size of a cube"),
            (!fill.cubes.is_empty(), "an empty fill"),
            (sorted && fill.cubes.len() == fill.full.len(), "the list of cubes"),
            (fill.full.iter().all(|f| *f > 0.0 && *f <= 1.0), "how full a cube is"),
            (region.is_empty() || region.len() == fill.cubes.len(), "the list of regions"),
            (region.iter().all(|r| usize::from(*r) < material.len()), "the number of a material"),
            (!material.is_empty() && material.iter().all(|m| kind(m) && m.is_sound()), "a material"),
            (self.held.iter().all(|h| axis(h.axis) && h.value.is_finite()), "a value that is given"),
            (self.loads.iter().all(|l| axis(l.axis) && l.amount.is_finite()), "a load"),
            (self.film.iter().all(|f| axis(f.axis) && f.pull >= 0.0 && f.pull.is_finite() && f.toward.is_finite()), "a film"),
        ];
        match checks.into_iter().find(|(fine, _)| !fine) {
            Some((_, what)) => Err(Refusal::Unusable(what)),
            None => Ok(()),
        }
    }
}

/// How warm a part is, and how each of its materials grows.
#[derive(Debug, Clone, PartialEq)]
pub struct Warmth {
    /// Kelvin above the temperature at which the part has no stress. An answer to a heat problem on the same fill has
    /// this form.
    pub above: Answer,
    /// For each entry of [`Problem::material`], the strain for each kelvin (xx, yy, zz, yz, zx, xy).
    pub growth: Vec<[f64; 6]>,
}

impl Warmth {
    /// Alike everywhere.
    pub fn even(problem: &Problem, kelvin: f64, growth: Vec<[f64; 6]>) -> Self {
        let nodes = problem.nodes();
        Self { above: Answer { field: vec![kelvin; nodes.len()], nodes, steps: 0, residual: 0.0 }, growth }
    }

    /// How warm the corners of a cube are.
    pub(crate) fn corners(&self, problem: &Problem, cube: u32) -> Result<[f64; 8], Refusal> {
        let mut warm = [0.0; 8];
        for (w, node) in warm.iter_mut().zip(problem.grid.corners(cube)) {
            *w = *self.above.at(node).and_then(|v| v.first()).ok_or(Refusal::Unusable("a temperature"))?;
        }
        Ok(warm)
    }
}

/// Alike in all directions: the strain for each kelvin.
pub fn grows(evenly: f64) -> [f64; 6] {
    [evenly, evenly, evenly, 0.0, 0.0, 0.0]
}

/// What warmth pushes with, as loads for a [`Physics::Solid`] problem.
pub fn warmth(problem: &Problem, warmth: &Warmth) -> Result<Vec<Load>, Refusal> {
    problem.check()?;
    if warmth.growth.len() != problem.material.len() || warmth.above.field.len() != warmth.above.nodes.len() {
        return Err(Refusal::Unusable("a temperature"));
    }
    let mut pushes = vec![];
    for (material, growth) in problem.material.iter().zip(&warmth.growth) {
        let Values::Solid(stiffness) = material else { return Err(Refusal::Unusable("a material")) };
        pushes.push(cube::warmth(stiffness, growth));
    }
    let nodes = problem.nodes();
    let mut all = vec![0.0; nodes.len() * 3];
    // A cube's faces are `side` squared, and what is above is for a side of 1.
    let area = problem.grid.side * problem.grid.side;
    for (i, cube) in problem.fill.cubes.iter().enumerate() {
        let push = &pushes[problem.region.get(i).map_or(0, |r| usize::from(*r))];
        let warm = warmth.corners(problem, *cube)?;
        for (c, node) in problem.grid.corners(*cube).into_iter().enumerate() {
            let at = nodes.binary_search(&node).map_err(|_| Refusal::Outside)?;
            for axis in 0..3 {
                all[at * 3 + axis] += area * f64::from(problem.fill.full[i]) * cube::dot(&push[(c * 3 + axis) * 8..][..8], &warm);
            }
        }
    }
    let load = |(i, amount): (usize, f64)| Load { node: nodes[i / 3], axis: (i % 3) as u8, amount };
    Ok(all.into_iter().enumerate().filter(|(_, v)| *v != 0.0).map(load).collect())
}
