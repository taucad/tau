//! The ways in which a part moves by itself: the tones it rings at, the tones of the air in a hollow, and the loads at
//! which it gives way sideways.
//!
//! All three are one question: for which shapes is `weight * x = share * stiffness * x`, the largest shares first. It is
//! asked on the coarser grids first, where it costs next to nothing. The shapes found there are then made better all
//! together on the finest one (Knyazev's block conjugate gradients), each step with one trip of the runner.

use rayon::prelude::*;

use crate::{
    Answer, Physics, Plan, Prepared, Problem, Refusal, Runner, Stop, Values, Warmth, cube, inside, levels,
    rules::{self, Hunt, Next},
    runner::{Cubes, Level},
    small,
};

/// Something small and heavy that sits on a node, and does not stiffen the part.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct Mass {
    pub node: u32,
    /// In kilograms.
    pub amount: f64,
}

#[derive(Debug, Clone, PartialEq)]
pub struct Mode {
    /// For a tone, the square of its angular speed, in 1/s²: [`Mode::hertz`]. For buckling, how many times the load.
    pub size: f64,
    /// By what share `size` may be too large on this grid, as an estimate. It is never too small, but for rounding.
    pub off: f64,
    /// Follows [`Modes::nodes`], as in an [`Answer`]. For a tone it is so long that its moving mass is 1 kg.
    pub shape: Vec<f64>,
}

impl Mode {
    pub fn hertz(&self) -> f64 {
        self.size.max(0.0).sqrt() / std::f64::consts::TAU
    }
}

#[derive(Debug, Clone, PartialEq)]
pub struct Modes {
    pub nodes: Vec<u32>,
    /// The lowest first. Moving as a whole is not among them.
    pub found: Vec<Mode>,
    /// The mass that each value of `nodes` moves, and nothing where it is held. Empty for buckling.
    pub mass: Vec<f64>,
    /// Trips of the runner on the finest grid, one for each shape that was made better.
    pub steps: u32,
    /// Those on the coarser grids, counted as the part of a step that they cost.
    pub rough: f64,
}

/// The lowest `many` tones, right to a share `good` of their square.
///
/// `density` has an entry for each material of the problem, in kg/m³. For air in a hollow the problem is a
/// [`Physics::Flux`] that conducts 1, its density is one over the square of the speed of sound, and it is held at 0 where
/// the hollow is open. Loads and what is held at other values than 0 change nothing. A part that nothing holds rings too.
pub fn rings(problem: &Problem, density: &[f64], extra: &[Mass], many: usize, good: f64, runner: &dyn Runner, stop: &Stop) -> Result<Modes, Refusal> {
    let values = problem.physics.values();
    if density.len() != problem.material.len() || !density.iter().all(|d| *d > 0.0 && d.is_finite()) {
        return Err(Refusal::Unusable("a density"));
    }
    if !extra.iter().all(|m| m.amount >= 0.0 && m.amount.is_finite()) {
        return Err(Refusal::Unusable("a mass"));
    }
    problem.check()?;
    let nodes = problem.nodes();
    let place = |node: u32| nodes.binary_search(&node).map_err(|_| Refusal::Outside);
    let mut carried = vec![0.0; nodes.len()];
    let volume = problem.grid.side.powi(3);
    for (i, cube) in problem.fill.cubes.iter().enumerate() {
        let of = density[problem.region.get(i).map_or(0, |r| usize::from(*r))];
        for node in problem.grid.corners(*cube) {
            carried[place(node)?] += of * f64::from(problem.fill.full[i]) * volume / 8.0;
        }
    }
    for mass in extra {
        carried[place(mass.node)?] += mass.amount;
    }

    // What nothing holds is drawn back a little by everything it is made of. That adds the same to the size of every
    // mode, and is taken off again.
    let (prepared, plan, still, shift) = match Prepared::new(problem) {
        Ok((prepared, plan)) => (prepared, plan, vec![], 0.0),
        Err(Refusal::Loose(_)) => {
            let shift = pull_back(problem, density);
            let mut drawn = problem.clone();
            let axes = 0..values as u8;
            drawn.film.extend(nodes.iter().zip(&carried).flat_map(|(node, m)| {
                axes.clone().map(move |axis| crate::Film { node: *node, axis, pull: shift * m, toward: 0.0 })
            }));
            let still = levels::loose(&problem.mapped(nodes.clone())?, values)?;
            let (prepared, plan) = Prepared::new(&drawn)?;
            (prepared, plan, still, shift)
        }
        Err(other) => return Err(other),
    };
    let mass: Vec<f64> = prepared.held().iter().enumerate().map(|(i, held)| if *held { 0.0 } else { carried[i / values] }).collect();

    let mut weights = vec![Weight::Mass(mass.clone())];
    for (at, level) in plan.levels.iter().enumerate().take(plan.levels.len() - 1) {
        let next = &plan.levels[at + 1];
        if let Weight::Mass(fine) = &weights[at] {
            let mut coarse = down(level, fine);
            coarse.iter_mut().zip(&next.inverse).filter(|(_, i)| **i == 0.0).for_each(|(m, _)| *m = 0.0);
            weights.push(Weight::Mass(coarse));
        }
    }
    let mut search = Search { prepared: &prepared, plan, weights, least: 0.0, runner, stop, steps: 0, rough: 0.0 };
    let found = search.run(many, &still, good)?;
    let found = found
        .into_iter()
        .map(|(share, off, mut shape)| {
            let size = 1.0 / share - shift;
            // From a stiffness of 1 to a mass of 1.
            let longer = share.sqrt().recip();
            shape.iter_mut().for_each(|v| *v *= longer);
            Mode { size, off: off / (size * share), shape }
        })
        .collect();
    Ok(Modes { nodes, found, mass, steps: search.steps, rough: search.rough })
}

impl Problem {
    /// How many bytes [`rings`] and [`buckles`] take at most to find `many` modes on the processor, all together.
    /// `examples/known.rs` holds them to that.
    pub fn needs_for_modes(&self, many: usize) -> u64 {
        let values = self.nodes().len() * self.physics.values();
        // Three lists of so many shapes, of where they should go, and of where they went last; and one of them twice.
        let shapes = 3 * 3 * (many + spare(many)) + 2 * (many + spare(many)) + 8;
        self.needs() + (values * shapes * size_of::<f64>()) as u64
    }
}

/// How many times its load a part can take before it gives way sideways, for the lowest `many` ways to do so.
///
/// `answer` is how the part bends under the loads of the problem. Those keep their direction as it gives way. Fewer come
/// back, or none, when the part is pulled and not pushed. What the real part takes is less than this: a part is never
/// quite straight, and may yield before.
pub fn buckles(problem: &Problem, answer: &Answer, warmth: Option<&Warmth>, many: usize, good: f64, runner: &dyn Runner, stop: &Stop) -> Result<Modes, Refusal> {
    if problem.physics != Physics::Solid {
        return Err(Refusal::Unusable("a problem that is not about bending"));
    }
    let stress = inside(problem, answer, warmth)?;
    // A load that would press the material to nothing is no answer: long before that, everything has given way.
    let strain = |(i, s): (usize, &[f64; 6])| {
        let material = &problem.material[problem.region.get(i).map_or(0, |r| usize::from(*r))];
        s.iter().map(|v| v.abs()).fold(0.0, f64::max) / stiffest(material)
    };
    let least = stress.iter().enumerate().map(strain).fold(0.0, f64::max);
    let (prepared, plan) = Prepared::new(problem)?;
    let mut weights = vec![];
    let (mut grid, mut cubes) = (problem.grid, problem.fill.cubes.clone());
    // What presses in each cube, for as much as it is full.
    let mut press: Vec<[f64; 6]> = stress.iter().zip(&problem.fill.full).map(|(s, f)| s.map(|v| -v * f64::from(*f) * grid.side)).collect();
    for at in 0..plan.levels.len() {
        weights.push(Weight::Press(press.clone()));
        if at + 1 < plan.levels.len() {
            let coarse = crate::Grid { cells: grid.cells.map(|n| n.div_ceil(2)), side: 2.0 * grid.side, origin: grid.origin };
            let mut into: Vec<(u32, usize)> = cubes.iter().enumerate().map(|(i, c)| (coarse.cube(grid.cube_place(*c).map(|v| v / 2)), i)).collect();
            into.sort_unstable();
            // An eighth of the volume each, and twice the side.
            let sum = |group: &[(u32, usize)]| std::array::from_fn(|q| group.iter().map(|(_, i)| press[*i][q]).sum::<f64>() / 4.0);
            press = into.chunk_by(|a, b| a.0 == b.0).map(sum).collect();
            cubes = into.chunk_by(|a, b| a.0 == b.0).map(|group| group[0].0).collect();
            grid = coarse;
        }
    }
    let mut search = Search { prepared: &prepared, plan, weights, least, runner, stop, steps: 0, rough: 0.0 };
    let found = search.run(many, &[], good)?;
    let found = found.into_iter().map(|(share, off, shape)| Mode { size: 1.0 / share, off, shape }).collect();
    Ok(Modes { nodes: prepared.nodes().to_vec(), found, mass: vec![], steps: search.steps, rough: search.rough })
}

fn stiffest(material: &Values) -> f64 {
    match material {
        Values::Solid(m) => m[0][0].max(m[1][1]).max(m[2][2]),
        Values::Flux(m) => m[0][0].max(m[1][1]).max(m[2][2]),
    }
}

/// Far below the lowest tone of anything less than some hundred times as long as it is thick, in 1/s².
fn pull_back(problem: &Problem, density: &[f64]) -> f64 {
    let fast = problem.material.iter().zip(density).map(|(m, d)| stiffest(m) / d).fold(0.0, f64::max);
    let long = f64::from(problem.grid.cells.into_iter().max().unwrap_or(1)) * problem.grid.side;
    1e-3 * fast / (long * long)
}

/// What stands against the stiffness.
enum Weight {
    /// Of each value.
    Mass(Vec<f64>),
    /// What presses in each cube (xx, yy, zz, yz, zx, xy), times its side and how full it is.
    Press(Vec<[f64; 6]>),
}

impl Weight {
    fn times(&self, level: &Level, x: &[f64]) -> Vec<f64> {
        match self {
            Self::Mass(mass) => x.par_iter().zip(mass).map(|(x, m)| x * m).collect(),
            Self::Press(press) => {
                let pairs = pairs();
                let cubes = Cubes { corners: &level.cubes, full: &level.full, region: &level.region, layers: &level.layers };
                let mut out = vec![0.0; x.len()];
                cubes.each::<f64, 3, 24>(x, &mut out, |i, values| {
                    let mut out = [0.0; 24];
                    for a in 0..8 {
                        for b in 0..8 {
                            let share = cube::dot(&press[i], &pairs[a][b]);
                            for axis in 0..3 {
                                out[3 * a + axis] += share * values[3 * b + axis];
                            }
                        }
                    }
                    out
                });
                out.par_iter_mut().zip(&level.inverse).filter(|(_, i)| **i == 0.0).for_each(|(o, _)| *o = 0.0);
                out
            }
        }
    }
}

/// For each pair of corners of a cube of side 1, how the slopes of their shares go together: xx, yy, zz, yz, zx, xy.
fn pairs() -> &'static [[[f64; 6]; 8]; 8] {
    static PAIRS: std::sync::LazyLock<[[[f64; 6]; 8]; 8]> = std::sync::LazyLock::new(|| {
        let mut all = [[[0.0; 6]; 8]; 8];
        for p in cube::points() {
            let slopes: [[f64; 3]; 8] = std::array::from_fn(|c| cube::slope(c, p));
            for (row, a) in all.iter_mut().zip(&slopes) {
                for (sum, b) in row.iter_mut().zip(&slopes) {
                    let both = |x: usize, y: usize| a[x] * b[y] + a[y] * b[x];
                    let one = [a[0] * b[0], a[1] * b[1], a[2] * b[2], both(1, 2), both(2, 0), both(0, 1)];
                    sum.iter_mut().zip(one).for_each(|(s, v)| *s += v / 8.0);
                }
            }
        }
        all
    });
    &PAIRS
}

/// Shapes, each with what the stiffness and the weight make of it.
#[derive(Default)]
struct Ways {
    x: Vec<Vec<f64>>,
    stiff: Vec<Vec<f64>>,
    heavy: Vec<Vec<f64>>,
}

struct Search<'a> {
    prepared: &'a Prepared,
    plan: Plan,
    weights: Vec<Weight>,
    /// Shapes with a smaller share are of no interest, and need not be good.
    least: f64,
    runner: &'a dyn Runner,
    stop: &'a Stop,
    steps: u32,
    rough: f64,
}

/// More shapes than asked for, because the last of a group is the slowest to find.
fn spare(many: usize) -> usize {
    2 + many / 4
}

/// A grid has to have so many values for each shape that is looked for.
const ROOM: usize = 30;
/// How good the shapes of a coarser grid have to be. Its own mistake is far larger than this.
const ROUGH: f64 = 1e-2;
/// Nor are they made better more often than this.
const ROUNDS: u32 = 6;
/// So far that the runner is content after one step.
const ONCE: f64 = 1e3;
/// One step sees only a part of what is still wrong. For the bracket it was a quarter.
const UNSEEN: f64 = 4.0;

/// A share, how far off it is, and the shape for which the stiffness gives 1.
type Found = (f64, f64, Vec<f64>);

impl Search<'_> {
    /// The largest share first.
    fn run(&mut self, many: usize, still: &[Vec<f64>], good: f64) -> Result<Vec<Found>, Refusal> {
        let free = |level: &Level| level.inverse.iter().filter(|i| **i != 0.0).count();
        let most = free(&self.plan.levels[0]).saturating_sub(still.len());
        if many == 0 || many > most {
            return Err(Refusal::Unusable("the number of modes"));
        }
        if !(good > 0.0 && good < 1.0) {
            return Err(Refusal::Unusable("the accuracy asked for"));
        }
        let block = (many + spare(many)).min(most);
        let first = (0..self.plan.levels.len()).rev().find(|l| free(&self.plan.levels[*l]) >= ROOM * (block + still.len())).unwrap_or(0);
        // The same numbers each time, so that the same question gets the same answer.
        let mut seed = 0x9e37_79b9_7f4a_7c15u64;
        let mut any = || {
            seed = seed.wrapping_mul(6_364_136_223_846_793_005).wrapping_add(1_442_695_040_888_963_407);
            (seed >> 33) as f64 / 2f64.powi(30) - 1.0
        };
        // On the coarser grids, moving as a whole is looked for like the rest.
        let wide = block + if first > 0 { still.len() } else { 0 };
        let inverse = &self.plan.levels[first].inverse;
        let mut shapes: Vec<Vec<f64>> = (0..wide).map(|_| inverse.iter().map(|i| if *i == 0.0 { 0.0 } else { any() }).collect()).collect();
        for at in (1..=first).rev() {
            let found = self.improve(at, shapes, wide, wide - spare(many), &[], ROUGH)?;
            shapes = found.into_iter().map(|(_, _, x)| up(&self.plan.levels[at - 1], &x)).collect();
        }
        let mut found = self.improve(0, shapes, block, many, still, good)?;
        found.truncate(many);
        found.retain(|(share, ..)| *share > self.least);
        Ok(found)
    }

    /// Mixes `start` into `block` shapes, and makes them better on one grid until the first `many` are good.
    fn improve(&mut self, at: usize, start: Vec<Vec<f64>>, block: usize, many: usize, still: &[Vec<f64>], good: f64) -> Result<Vec<Found>, Refusal> {
        let (level, weight, prepared) = (&self.plan.levels[at], &self.weights[at], self.prepared);
        let stiff = |x: &[f64]| -> Vec<f64> {
            let mut out = if at == 0 {
                prepared.acting(x)
            } else {
                let from: Vec<f32> = x.par_iter().map(|v| *v as f32).collect();
                let mut to = vec![0.0; x.len()];
                level.apply(&from, &mut to);
                to.par_iter().map(|v| f64::from(*v)).collect()
            };
            out.par_iter_mut().zip(&level.inverse).filter(|(_, i)| **i == 0.0).for_each(|(o, _)| *o = 0.0);
            out
        };
        // The ways to move as a whole, made to have nothing in common.
        let mut whole = Ways::default();
        for x in still {
            whole.push(whole.without(x.clone()), &stiff, weight, level);
            let long = dot(&whole.x[whole.x.len() - 1], &whole.stiff[whole.x.len() - 1]).sqrt().recip();
            for list in [&mut whole.x, &mut whole.stiff, &mut whole.heavy] {
                list.last_mut().into_iter().flatten().for_each(|v| *v *= long);
            }
        }
        let tail = Plan { levels: self.plan.levels[at..].to_vec(), smooth: self.plan.smooth.clone(), coarsest: self.plan.coarsest.clone(), lumps: if at == 0 { self.plan.lumps.clone() } else { None } };
        let mut runner = self.runner.ready(tail)?;
        let mut ways = Ways::default();
        for x in start {
            ways.push(whole.without(x), &stiff, weight, level);
        }
        // Which shapes are being made better. For each there is a new way, and later the way it went last.
        let mut open: Vec<usize> = vec![];
        let mut old = ways.x.len();
        let mut off = vec![f64::INFINITY; block];
        let (mut steps, mut rounds) = (0, 0);
        let shares = loop {
            let mut mixes = small::best(&ways.table(&ways.heavy), &ways.table(&ways.stiff), ways.x.len());
            mixes.truncate(block);
            let shares: Vec<f64> = mixes.iter().map(|m| m.0).collect();
            let mut by: Vec<Vec<f64>> = mixes.into_iter().map(|m| m.1).collect();
            open.retain(|i| *i < by.len());
            for i in &open {
                // Where a shape went is all that is new in it.
                by.push(by[*i].iter().enumerate().map(|(k, v)| if k < old { 0.0 } else { *v }).collect());
            }
            ways.mix(&by);
            old = shares.len();
            let last = ways.split_off(old);

            open.clear();
            let next = shares.last().copied().unwrap_or(0.0);
            for (i, share) in shares.iter().enumerate() {
                if rounds > 0 && off[i] <= good {
                    continue;
                }
                let wrong: Vec<f64> = ways.heavy[i].par_iter().zip(&ways.stiff[i]).map(|(h, s)| h - share * s).collect();
                let most = wrong.par_iter().map(|v| v.abs()).reduce(|| 0.0, f64::max);
                if most == 0.0 {
                    off[i] = 0.0;
                    continue;
                }
                let right: Vec<f32> = wrong.par_iter().map(|v| (v / most) as f32).collect();
                let mut found = vec![0.0; right.len()];
                steps += runner.correct(&right, ONCE, true, self.stop, &mut found)?;
                let x = whole.without(found.par_iter().map(|v| f64::from(*v)).collect());
                let along = dot(&x, &wrong);
                ways.push(x, &stiff, weight, level);
                // By how much the share grows when the shape goes there.
                let new = ways.x.len() - 1;
                let gain = UNSEEN * along * along / dot(&ways.x[new], &ways.stiff[new]);
                let gap = (share - next).max(1e-2 * share.abs());
                off[i] = if share + gain.sqrt() < self.least { 0.0 } else { gain / (gap * share.abs()) };
                if off[i].is_nan() {
                    off[i] = f64::INFINITY;
                }
                open.push(i);
            }
            rounds += 1;
            let wanted = many.min(shares.len());
            let fine = off.iter().take(wanted).take_while(|o| **o <= good).count();
            match rules::hunt(Hunt { wanted: wanted as u32, good: fine as u32, rounds, stop: self.stop.is_set() }) {
                Next::Round(_) if at > 0 && rounds >= ROUNDS => break shares,
                Next::Round(_) => ways.append(last),
                Next::Done => break shares,
                Next::Stopped => return Err(Refusal::Stopped),
                Next::NotSettled => return Err(Refusal::NotSettled(off[fine])),
            }
        };
        if at == 0 {
            self.steps += steps;
        } else {
            self.rough += f64::from(steps) * level.cubes.len() as f64 / self.plan.levels[0].cubes.len() as f64;
        }
        Ok(shares.into_iter().zip(off).zip(ways.x).map(|((share, off), x)| (share, off, x)).collect())
    }
}

impl Ways {
    fn push(&mut self, x: Vec<f64>, stiff: &dyn Fn(&[f64]) -> Vec<f64>, weight: &Weight, level: &Level) {
        self.stiff.push(stiff(&x));
        self.heavy.push(weight.times(level, &x));
        self.x.push(x);
    }

    fn split_off(&mut self, at: usize) -> Self {
        Self { x: self.x.split_off(at), stiff: self.stiff.split_off(at), heavy: self.heavy.split_off(at) }
    }

    fn append(&mut self, mut other: Self) {
        self.x.append(&mut other.x);
        self.stiff.append(&mut other.stiff);
        self.heavy.append(&mut other.heavy);
    }

    /// What is left of a shape when these, for each of which the stiffness gives 1, are taken out of it.
    fn without(&self, mut x: Vec<f64>) -> Vec<f64> {
        // Once more, because rounding leaves a little the first time.
        for _ in 0..2 {
            for (own, stiff) in self.x.iter().zip(&self.stiff) {
                let share = dot(stiff, &x);
                x.par_iter_mut().zip(own).with_min_len(CHUNK).for_each(|(v, o)| *v -= share * o);
            }
        }
        x
    }

    /// Each shape with what was made of each other one.
    fn table(&self, of: &[Vec<f64>]) -> Vec<f64> {
        let n = self.x.len();
        let upper: Vec<f64> = (0..n * n).into_par_iter().map(|q| if q % n >= q / n { dot(&self.x[q / n], &of[q % n]) } else { 0.0 }).collect();
        (0..n * n).map(|q| upper[(q / n).min(q % n) * n + (q / n).max(q % n)]).collect()
    }

    /// Puts sums of these in their place. One list after the other, so that only one is there twice.
    fn mix(&mut self, by: &[Vec<f64>]) {
        for list in [&mut self.x, &mut self.stiff, &mut self.heavy] {
            *list = by.iter().map(|by| sum(list, by)).collect();
        }
    }
}

/// Every shape times its number, all added.
fn sum(shapes: &[Vec<f64>], by: &[f64]) -> Vec<f64> {
    let mut out = vec![0.0; shapes.first().map_or(0, Vec::len)];
    out.par_chunks_mut(CHUNK).enumerate().for_each(|(c, out)| {
        for (shape, by) in shapes.iter().zip(by).filter(|(_, by)| **by != 0.0) {
            out.iter_mut().zip(&shape[c * CHUNK..]).for_each(|(o, v)| *o += by * v);
        }
    });
    out
}

const CHUNK: usize = 1 << 12;

fn dot(a: &[f64], b: &[f64]) -> f64 {
    let parts: Vec<f64> = a.par_chunks(CHUNK).zip(b.par_chunks(CHUNK)).map(|(a, b)| cube::dot(a, b)).collect();
    // One after the other, so that the same question always gets the same answer.
    parts.iter().sum()
}

/// Hands amounts to the next coarser grid, all of them.
fn down(level: &Level, fine: &[f64]) -> Vec<f64> {
    let shares = |children: &[u32; 27], axis: usize| {
        let has = children.iter().enumerate().filter(|(_, c)| **c != crate::NONE);
        has.map(|(slot, c)| fine[*c as usize * level.values + axis] / f64::from(rules::part(slot))).sum()
    };
    level.children.par_iter().flat_map_iter(|children| (0..level.values).map(move |axis| shares(children, axis))).collect()
}

/// Takes values from the next coarser grid.
fn up(level: &Level, coarse: &[f64]) -> Vec<f64> {
    let values = level.values;
    let mean = |i: usize| 0.125 * level.parents[i / values].iter().map(|p| coarse[*p as usize * values + i % values]).sum::<f64>();
    level.inverse.par_iter().enumerate().map(|(i, inverse)| if *inverse == 0.0 { 0.0 } else { mean(i) }).collect()
}
