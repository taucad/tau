//! What is asked, on one grid.

use rayon::prelude::*;

use crate::{Fill, Grid, Refusal};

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

impl Problem {
    /// The nodes that cubes of the fill touch, in the order of their numbers. Every list with a value for each node
    /// follows this one, and a [`Physics::Solid`] has its three values side by side.
    pub fn nodes(&self) -> Vec<u32> {
        let mut nodes: Vec<u32> = self.fill.cubes.par_iter().flat_map_iter(|c| self.grid.corners(*c)).collect();
        nodes.par_sort_unstable();
        nodes.dedup();
        nodes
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
