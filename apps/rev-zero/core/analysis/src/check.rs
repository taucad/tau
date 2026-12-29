//! How far an answer can be off, worked out without trust in whoever found it.
//!
//! Two numbers come out, and the true value on this grid lies between them. `least` needs only the answer. For `most`
//! the load is shared out among the cubes, so that the shares add up to it at every node that is not held; each cube
//! then says what its share can store in it at most. How the shares were found does not matter, and most of this file
//! finds them. What matters is [`count`], which counts everything once more in whole numbers, without rounding, and
//! [`Between`], which rounds the last few steps outwards.
//!
//! Why the true value lies between them is proved in `specs/analysis`: `below`, `above`, `Elastic.paid`, `Cube.paid`.

use rayon::prelude::*;

use crate::{Answer, Physics, Problem, Refusal, Values};

/// Values are counted in steps of the largest one divided by two to this power, and forces likewise.
const FINE: i32 = 33;
/// How full a cube is and how hard a film pulls are counted in steps of one over two to this power.
const PARTS: u32 = 20;
/// What a load may be changed by for the shares to add up, as a part of the largest load on a node.
const CHANGE: f64 = 1e-5;

/// What is known about an answer. "Value" is twice the work of the load less the energy; where everything is held at
/// zero and no film draws elsewhere, it is the work of the load itself.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct Check {
    /// The true value on this grid is at least this, in joules (for heat, in W K).
    pub least: f64,
    /// And at most this. `None` when the load could not be handed on to where the part is held.
    pub most: Option<f64>,
    /// Twice the energy in the answer, at least.
    pub energy: f64,
    /// What the answer leaves unanswered at one node, as a part of the largest force between a cube and a node.
    pub unanswered: f64,
    /// Loads, given values, films and how full each cube is were rounded to whole steps before they were counted: by how much at most, as a part of
    /// the largest one. The two numbers are exact for the rounded ones.
    pub rounded: f64,
}

impl Check {
    /// How far the answer is from the true one on this grid, at most: the energy of the difference as a part of the
    /// energy of the answer, and the root of that, so that it compares with a stress or a movement. An average over the
    /// part, not a promise for one point.
    pub fn off(&self) -> Option<f64> {
        let most = self.most?;
        let gap = (most - self.least).next_up().max(0.0);
        if gap == 0.0 {
            return Some(0.0);
        }
        (self.energy > 0.0).then(|| (gap / self.energy).next_up().sqrt().next_up())
    }
}

/// How far one reading of an answer is off at most, such as how far a corner moves (`reading` in the proofs).
///
/// `of` is the check of the answer. `probe` is the check of a second problem on the same grid and with the same
/// materials: its loads are the reading, one newton where and which way it is taken or a mean of several, and
/// everything that is held or drawn anywhere is held at or drawn to zero. The result is in what a load of one works on:
/// metres, or kelvin.
pub fn reading(of: &Check, probe: &Check) -> Option<f64> {
    let gap = (of.most? - of.least).next_up().max(0.0);
    let gives = probe.most?.max(0.0);
    Some((gap * gives).next_up().sqrt().next_up())
}

/// A number that lies between two others. Every sum moves them apart by a last digit, so it is sure to stay there.
#[derive(Debug, Clone, Copy)]
struct Between {
    low: f64,
    high: f64,
}

impl Between {
    fn exactly(v: f64) -> Self {
        Self { low: v, high: v }
    }

    fn whole(v: i128) -> Self {
        let near = v as f64;
        Self { low: near.next_down(), high: near.next_up() }
    }

    fn plus(self, other: Self) -> Self {
        Self { low: (self.low + other.low).next_down(), high: (self.high + other.high).next_up() }
    }

    fn minus(self, other: Self) -> Self {
        Self { low: (self.low - other.high).next_down(), high: (self.high - other.low).next_up() }
    }

    fn times(self, other: Self) -> Self {
        let all = [self.low * other.low, self.low * other.high, self.high * other.low, self.high * other.high];
        Self {
            low: all.into_iter().fold(f64::INFINITY, f64::min).next_down(),
            high: all.into_iter().fold(f64::NEG_INFINITY, f64::max).next_up(),
        }
    }

    /// `None` when it might be zero or less, which no stiffness is.
    fn one_over(self) -> Option<Self> {
        (self.low > 0.0).then(|| Self { low: (1.0 / self.high).next_down(), high: (1.0 / self.low).next_up() })
    }
}

/// The four stiffnesses of a cube (`Elastic.Stiff`), or the one of a cube that conducts, and one over each.
#[derive(Debug, Clone, Copy)]
struct Stiff {
    k: [Between; 4],
    over: [Between; 4],
}

impl Stiff {
    /// `None` for what is not alike in all directions: the closed form does not cover it.
    fn of(material: &Values) -> Option<Self> {
        let near = |a: f64, b: f64, size: f64| (a - b).abs() <= 1e-12 * size;
        let k = match material {
            Values::Solid(m) => {
                let (l, s) = (m[0][1], m[3][3]);
                let alike = |i: usize, j: usize| match (i == j, i < 3 && j < 3) {
                    (true, true) => l + 2.0 * s,
                    (true, false) => s,
                    (false, true) => l,
                    (false, false) => 0.0,
                };
                if !(0..36).all(|n| near(m[n / 6][n % 6], alike(n / 6, n % 6), m[0][0])) {
                    return None;
                }
                let (l, s) = (Between::exactly(l), Between::exactly(s));
                let some = |n: f64| Between::exactly(n);
                let bulk = some(3.0).times(l).plus(some(2.0).times(s));
                [
                    bulk.times(some(3.0).one_over()?),
                    s,
                    s.times(bulk).times(l.plus(some(2.0).times(s)).one_over()?),
                    l.plus(some(4.0).times(s)),
                ]
            }
            Values::Flux(m) => {
                if !(0..9).all(|n| near(m[n / 3][n % 3], if n / 3 == n % 3 { m[0][0] } else { 0.0 }, m[0][0])) {
                    return None;
                }
                [Between::exactly(m[0][0]); 4]
            }
        };
        let mut over = k;
        for (over, k) in over.iter_mut().zip(k) {
            *over = k.one_over()?;
        }
        Some(Self { k, over })
    }
}

/// One whole number at each corner of a cube, for each direction.
pub(crate) type Corners<const D: usize> = [[i64; D]; 8];

/// The problem in whole numbers. The two bounds are exact for this one.
pub(crate) struct Whole<const D: usize> {
    /// The corners of each cube, as places in the list of nodes.
    pub(crate) corners: Vec<[u32; 8]>,
    /// How full each cube is, in steps of `2^-PARTS`.
    pub(crate) full: Vec<i64>,
    pub(crate) region: Vec<u8>,
    pub(crate) load: Vec<[i64; D]>,
    pub(crate) held: Vec<[bool; D]>,
    /// In steps of `pull_step`.
    pub(crate) pull: Vec<[i64; D]>,
    /// The answer.
    pub(crate) field: Vec<[i64; D]>,
}

/// The shares, and what flows into each film.
pub(crate) struct Shares<const D: usize> {
    pub(crate) cubes: Vec<Corners<D>>,
    pub(crate) films: Vec<[i64; D]>,
}

/// Everything that is added up, for one material: four sums of squares for the energy, times 144, and four for the
/// cost of the shares, times 144 as well.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub(crate) struct Sums {
    pub(crate) energy: [i128; 4],
    pub(crate) cost: [i128; 4],
}

impl Sums {
    fn plus(self, other: Self) -> Option<Self> {
        let mut sum = self;
        for n in 0..4 {
            sum.energy[n] = sum.energy[n].checked_add(other.energy[n])?;
            sum.cost[n] = sum.cost[n].checked_add(other.cost[n])?;
        }
        Some(sum)
    }
}

/// The eight patterns over a cube's corners (`Elastic.m0` to `Elastic.mxyz`): even, x, y, z, xy, yz, zx, xyz.
fn patterns(v: [i64; 8]) -> [i128; 8] {
    const TURNS: [usize; 8] = [0, 1, 2, 4, 3, 6, 5, 7];
    TURNS.map(|turn| {
        (0..8).map(|c: usize| if (c & turn).count_ones() % 2 == turn.count_ones() % 2 { i128::from(v[c]) } else { -i128::from(v[c]) }).sum()
    })
}

fn along<const D: usize>(v: &Corners<D>, axis: usize) -> [i64; 8] {
    v.map(|c| c[axis])
}

fn squares<const N: usize>(terms: [i128; N]) -> Option<i128> {
    terms.into_iter().try_fold(0i128, |sum, t| sum.checked_add(t.checked_mul(t)?))
}

/// `Elastic.energy` or `Cube.energy` for the values of one cube, 144 times, by the stiffness each part goes with.
fn energy<const D: usize>(u: &Corners<D>) -> Option<[i128; 4]> {
    if D == 1 {
        let [_, x, y, z, xy, yz, zx, xyz] = patterns(along(u, 0));
        return Some([squares([x, y, z])?.checked_mul(9)?.checked_add(squares([xy, yz, zx])?.checked_mul(6)?)?.checked_add(squares([xyz])?.checked_mul(3)?)?, 0, 0, 0]);
    }
    let [a, b, c] = [0, 1, 2].map(|axis| patterns(along(u, axis)));
    let ([_, ax, ay, az, axy, ayz, azx, axyz], [_, bx, by, bz, bxy, byz, bzx, bxyz], [_, cx, cy, cz, cxy, cyz, czx, cxyz]) = (a, b, c);
    let shape = [
        squares([ax - by, by - cz, cz - ax])?.checked_mul(6)?,
        squares([cy + bz, az + cx, bx + ay])?.checked_mul(9)?,
        squares([bxy - czx, cyz - axy, azx - byz])?.checked_mul(3)?,
        squares([bzx + cxy, cxy + ayz, ayz + bzx])?.checked_mul(3)?,
    ];
    Some([
        squares([ax + by + cz])?.checked_mul(9)?,
        shape.into_iter().try_fold(0i128, i128::checked_add)?,
        squares([bxy + czx, cyz + axy, azx + byz])?.checked_mul(3)?,
        squares([axyz, bxyz, cxyz])?,
    ])
}

/// `Elastic.cost` or `Cube.cost` for the forces on one cube, 144 times. `None` when they push it away or turn it: then
/// there is no bound on what they can do.
fn cost<const D: usize>(f: &Corners<D>) -> Option<[i128; 4]> {
    if D == 1 {
        let [even, x, y, z, xy, yz, zx, xyz] = patterns(along(f, 0));
        if even != 0 {
            return None;
        }
        return Some([squares([x, y, z])?.checked_mul(36)?.checked_add(squares([xy, yz, zx])?.checked_mul(54)?)?.checked_add(squares([xyz])?.checked_mul(108)?)?, 0, 0, 0]);
    }
    let [a, b, c] = [0, 1, 2].map(|axis| patterns(along(f, axis)));
    let ([a0, ax, ay, az, axy, ayz, azx, axyz], [b0, bx, by, bz, bxy, byz, bzx, bxyz], [c0, cx, cy, cz, cxy, cyz, czx, cxyz]) = (a, b, c);
    if a0 != 0 || b0 != 0 || c0 != 0 || cy != bz || az != cx || bx != ay {
        return None;
    }
    let shape = [
        squares([ax - by, by - cz, cz - ax])?.checked_mul(6)?,
        squares([cy, az, bx])?.checked_mul(36)?,
        squares([bxy - czx, cyz - axy, azx - byz])?.checked_mul(27)?,
        squares([bzx + cxy - ayz, cxy + ayz - bzx, ayz + bzx - cxy])?.checked_mul(27)?,
    ];
    Some([
        squares([ax + by + cz])?.checked_mul(4)?,
        shape.into_iter().try_fold(0i128, i128::checked_add)?,
        squares([bxy + czx, cyz + axy, azx + byz])?.checked_mul(27)?,
        squares([axyz, bxyz, cxyz])?.checked_mul(324)?,
    ])
}

/// What [`count`] finds. Everything is exact.
pub(crate) struct Count {
    /// By material.
    pub(crate) sums: Vec<Sums>,
    /// The load on the answer.
    pub(crate) work: i128,
    /// The films: their energy, and the cost of what flows into them.
    pub(crate) films: [i128; 2],
    /// What the shares leave at held values, on those values.
    pub(crate) rest: i128,
}

/// Counts everything that the bounds rest on. `None` when a share does not balance, when the shares do not add up to
/// the load at some value that is not held, or when a number does not fit.
pub(crate) fn count<const D: usize>(whole: &Whole<D>, shares: Option<&Shares<D>>, materials: usize) -> Option<Count> {
    let parts: Vec<Vec<Sums>> = (0..whole.corners.len())
        .into_par_iter()
        .with_min_len(1024)
        .try_fold(
            || vec![Sums::default(); materials],
            |mut sums, e| {
                let mut one = Sums::default();
                let full = i128::from(whole.full[e]);
                for (sum, part) in one.energy.iter_mut().zip(energy(&whole.corners[e].map(|n| whole.field[n as usize]))?) {
                    *sum = part.checked_mul(full)?;
                }
                if let Some(shares) = shares {
                    // One over how full it is, rounded up.
                    let over = ((1i128 << (2 * PARTS)) + full - 1) / full;
                    for (sum, part) in one.cost.iter_mut().zip(cost(&shares.cubes[e])?) {
                        *sum = part.checked_mul(over)?;
                    }
                }
                let region = whole.region.get(e).map_or(0, |r| usize::from(*r));
                sums[region] = sums[region].plus(one)?;
                Some(sums)
            },
        )
        .collect::<Option<_>>()?;
    let mut sums = vec![Sums::default(); materials];
    for part in parts {
        for (sum, part) in sums.iter_mut().zip(part) {
            *sum = sum.plus(part)?;
        }
    }

    let mut left = vec![[0i64; D]; whole.load.len()];
    if let Some(shares) = shares {
        for (corners, share) in whole.corners.iter().zip(&shares.cubes) {
            for (n, f) in corners.iter().zip(share) {
                for axis in 0..D {
                    let left = &mut left[*n as usize][axis];
                    *left = left.checked_add(f[axis])?;
                }
            }
        }
    }
    let (mut work, mut films, mut rest) = (0i128, [0i128; 2], 0i128);
    for n in 0..whole.load.len() {
        for axis in 0..D {
            let (load, pull, value) = (whole.load[n][axis], i128::from(whole.pull[n][axis]), i128::from(whole.field[n][axis]));
            work = work.checked_add(i128::from(load).checked_mul(value)?)?;
            films[0] = films[0].checked_add(pull.checked_mul(value)?.checked_mul(value)?)?;
            if let Some(shares) = shares {
                let flow = i128::from(shares.films[n][axis]);
                if flow != 0 {
                    if pull <= 0 {
                        return None;
                    }
                    let over = ((1i128 << (2 * PARTS)) + pull - 1) / pull;
                    films[1] = films[1].checked_add(flow.checked_mul(flow)?.checked_mul(over)?)?;
                }
                let left = i128::from(left[n][axis]) + flow - i128::from(load);
                if whole.held[n][axis] {
                    rest = rest.checked_add(left.checked_mul(value)?)?;
                } else if left != 0 {
                    return None;
                }
            }
        }
    }
    Some(Count { sums, work, films, rest })
}

/// Two to a power that makes `most` at most `2^FINE` steps, and at least half of that.
fn step(most: f64) -> f64 {
    if most > 0.0 { 2f64.powi(most.log2().ceil() as i32 - FINE) } else { 1.0 }
}

/// Checks an answer. What the problem and the answer leave open is refused; a wrong answer is not, it gets wide bounds.
pub fn check(problem: &Problem, answer: &Answer) -> Result<Check, Refusal> {
    problem.check()?;
    match problem.physics {
        Physics::Solid => check_for::<3>(problem, answer),
        Physics::Flux => check_for::<1>(problem, answer),
    }
}

fn by_node<const D: usize, T: Copy>(all: &[T]) -> Vec<[T; D]> {
    all.chunks_exact(D).map(|c| std::array::from_fn(|axis| c[axis])).collect()
}

/// A problem and its answer in whole numbers, with the shares and the size of a step of each kind.
pub(crate) struct Laid<const D: usize> {
    pub(crate) whole: Whole<D>,
    pub(crate) shares: Shares<D>,
    stiff: Vec<Stiff>,
    value_step: f64,
    force_step: f64,
    pull_step: f64,
    unanswered: Option<f64>,
    rounded: f64,
}

pub(crate) fn lay_out<const D: usize>(problem: &Problem, answer: &Answer) -> Result<Laid<D>, Refusal> {
    let nodes = problem.nodes();
    if answer.nodes != nodes || answer.field.len() != nodes.len() * D || !answer.field.iter().all(|v| v.is_finite()) {
        return Err(Refusal::Unusable("the answer"));
    }
    let stiff = problem.material.iter().map(Stiff::of).collect::<Option<Vec<_>>>().ok_or(Refusal::Unusable("a material that is not alike in all directions"))?;
    let given = problem.held_on(&nodes)?;
    let (pull, push) = problem.films_on(&nodes)?;
    let load: Vec<f64> = problem.loads_on(&nodes)?.iter().zip(&push).map(|(l, p)| l + p).collect();
    let side = problem.grid.side;

    let most = |all: &mut dyn Iterator<Item = f64>| all.fold(0.0, |m: f64, v| m.max(v.abs()));
    let value_step = step(most(&mut answer.field.iter().copied().chain(given.iter().flatten().copied())));
    let field: Vec<i64> = answer.field.iter().zip(&given).map(|(v, g)| (g.unwrap_or(*v) / value_step).round() as i64).collect();
    let largest_pull = most(&mut pull.iter().copied());
    let pull_step = if largest_pull > 0.0 { 2f64.powi(largest_pull.log2().ceil() as i32 - PARTS as i32) } else { 1.0 };

    let mut whole = Whole::<D> {
        corners: problem
            .fill
            .cubes
            .par_iter()
            .map(|c| problem.grid.corners(*c).map(|n| nodes.binary_search(&n).unwrap_or(0) as u32))
            .collect(),
        full: problem.fill.full.iter().map(|f| ((f64::from(*f) * f64::from(1u32 << PARTS)).round() as i64).max(1)).collect(),
        region: problem.region.clone(),
        load: vec![],
        held: by_node(&given.iter().map(Option::is_some).collect::<Vec<_>>()),
        pull: by_node(&pull.iter().map(|p| if *p > 0.0 { ((p / pull_step).round() as i64).max(1) } else { 0 }).collect::<Vec<_>>()),
        field: by_node(&field),
    };

    // What each cube answers with, as the closed form has it.
    let own: Vec<[[f64; D]; 8]> = (0..whole.corners.len())
        .into_par_iter()
        .map(|e| {
            let k = &stiff[whole.region.get(e).map_or(0, |r| usize::from(*r))];
            let u = whole.corners[e].map(|n| whole.field[n as usize].map(|v| v as f64 * value_step));
            let scale = whole.full[e] as f64 / f64::from(1u32 << PARTS) * side;
            pull_of(&k.k.map(|k| 0.5 * (k.low + k.high) * scale), &u)
        })
        .collect();
    let largest_own = own.par_iter().map(|c| c.iter().flatten().fold(0.0, |m: f64, v| m.max(v.abs()))).reduce(|| 0.0, f64::max);
    let largest_load = most(&mut load.iter().copied());
    let largest_film = most(&mut pull.iter().zip(&answer.field).map(|(p, v)| p * v));
    let force_step = step(largest_own.max(largest_load).max(largest_film));
    whole.load = by_node(&load.iter().map(|l| (l / force_step).round() as i64).collect::<Vec<_>>());

    let mut shares = Shares::<D> {
        cubes: own.par_iter().map(|c| balanced(c.map(|f| f.map(|f| (f / force_step).round() as i64)))).collect(),
        films: (0..nodes.len())
            .map(|n| std::array::from_fn(|axis| (whole.pull[n][axis] as f64 * pull_step * whole.field[n][axis] as f64 * value_step / force_step).round() as i64))
            .collect(),
    };
    let unanswered = hand_on(&mut whole, &mut shares, problem, CHANGE * largest_load / force_step);
    let rounded = {
        // By how much whole steps differ from the numbers they stand for, as a part of the largest one.
        let off = |all: &mut dyn Iterator<Item = (i64, f64)>, step: f64, largest: f64| {
            if largest > 0.0 { all.fold(0.0, |m: f64, (w, v)| m.max((w as f64 * step - v).abs())) / largest } else { 0.0 }
        };
        let loads = off(&mut whole.load.iter().flatten().copied().zip(load.iter().copied()), force_step, largest_load);
        let largest_given = most(&mut given.iter().flatten().copied());
        let values = off(&mut field.iter().zip(&given).filter_map(|(w, g)| Some((*w, (*g)?))), value_step, largest_given);
        let pulls = off(&mut whole.pull.iter().flatten().copied().zip(pull.iter().copied()), pull_step, largest_pull);
        let full = off(&mut whole.full.iter().copied().zip(problem.fill.full.iter().map(|f| f64::from(*f))), 1.0 / f64::from(1u32 << PARTS), 1.0);
        loads.max(values).max(pulls).max(full)
    };
    Ok(Laid { whole, shares, stiff, value_step, force_step, pull_step, unanswered, rounded })
}

fn check_for<const D: usize>(problem: &Problem, answer: &Answer) -> Result<Check, Refusal> {
    let Laid { whole, shares, stiff, value_step, force_step, pull_step, unanswered, rounded } = lay_out::<D>(problem, answer)?;
    let materials = problem.material.len();
    let both = unanswered.and_then(|_| count(&whole, Some(&shares), materials));
    let with_most = both.is_some();
    let count = both.or_else(|| count(&whole, None, materials)).ok_or(Refusal::TooLarge)?;

    // From here on, rounded outwards. The steps are powers of two, and a half to a power is exact.
    let part = Between::exactly(f64::from(1u32 << PARTS)).one_over().ok_or(Refusal::TooLarge)?;
    let [per, side] = [Between::exactly(144.0), Between::exactly(problem.grid.side)].map(|v| v.one_over().map(|over| (v, over)));
    let ((_, over_144), (side, over_side)) = (per.ok_or(Refusal::TooLarge)?, side.ok_or(Refusal::TooLarge)?);
    let value_step = Between::exactly(value_step);
    let force_step = Between::exactly(force_step);
    let pull_step = Between::exactly(pull_step);
    let add = |pick: &dyn Fn(&Sums) -> [i128; 4], by: &dyn Fn(&Stiff) -> [Between; 4]| {
        count.sums.iter().zip(&stiff).fold(Between::exactly(0.0), |sum, (sums, stiff)| {
            pick(sums).into_iter().zip(by(stiff)).fold(sum, |sum, (n, k)| sum.plus(Between::whole(n).times(k)))
        })
    };
    let bent = add(&|s| s.energy, &|k| k.k).times(over_144).times(part).times(side);
    let energy = bent.plus(Between::whole(count.films[0]).times(pull_step)).times(value_step).times(value_step);
    let work = Between::whole(count.work).times(force_step).times(value_step);
    let two = Between::exactly(2.0);
    let least = two.times(work).minus(energy).low;
    let most = if with_most {
        let stored = add(&|s| s.cost, &|k| k.over).times(over_144).times(part).times(over_side);
        let films = Between::whole(count.films[1]).times(part).times(part).times(pull_step.one_over().ok_or(Refusal::TooLarge)?);
        let cost = stored.plus(films).times(force_step).times(force_step);
        Some(cost.minus(two.times(Between::whole(count.rest)).times(force_step).times(value_step)).high)
    } else {
        None
    };
    if !least.is_finite() || !energy.low.is_finite() || most.is_some_and(|m| !m.is_finite()) {
        return Err(Refusal::TooLarge);
    }
    Ok(Check { least, most, energy: energy.low, unanswered: unanswered.unwrap_or(1.0), rounded })
}

/// `Elastic.pull`: the forces that a cube answers with. Rounded, because nothing rests on it.
fn pull_of<const D: usize>(k: &[f64; 4], u: &[[f64; D]; 8]) -> [[f64; D]; 8] {
    const TURNS: [usize; 8] = [0, 1, 2, 4, 3, 6, 5, 7];
    let sign = |c: usize, turn: usize| if (c & turn).count_ones() % 2 == turn.count_ones() % 2 { 1.0 } else { -1.0 };
    let p: [[f64; 8]; D] = std::array::from_fn(|axis| TURNS.map(|turn| (0..8).map(|c| sign(c, turn) * u[c][axis]).sum()));
    let mut g = [[0.0; 8]; D];
    if D == 1 {
        for (n, by) in [0.0, 16.0, 16.0, 16.0, 24.0, 24.0, 24.0, 48.0].into_iter().enumerate().skip(1) {
            g[0][n] = k[0] * p[0][n] / by;
        }
    } else {
        let [size, shape, plate, hour] = *k;
        let (a, b, c) = (p[0], p[1], p[2]);
        let all = 3.0 * size * (a[1] + b[2] + c[3]);
        let [xy, yz, zx] = [b[1] + a[2], c[2] + b[3], a[3] + c[1]].map(|v| shape * v / 16.0);
        let pair = |own: f64, other: f64| (plate * (own + other) + shape * (own - other)) / 48.0;
        g[0] = [0.0, (all + 2.0 * shape * (2.0 * a[1] - b[2] - c[3])) / 48.0, xy, zx, pair(a[4], c[5]), shape * (2.0 * a[5] + c[4] + b[6]) / 48.0, pair(a[6], b[5]), hour * a[7] / 144.0];
        g[1] = [0.0, xy, (all + 2.0 * shape * (2.0 * b[2] - c[3] - a[1])) / 48.0, yz, pair(b[4], c[6]), pair(b[5], a[6]), shape * (2.0 * b[6] + c[4] + a[5]) / 48.0, hour * b[7] / 144.0];
        g[2] = [0.0, zx, yz, (all + 2.0 * shape * (2.0 * c[3] - a[1] - b[2])) / 48.0, shape * (2.0 * c[4] + b[6] + a[5]) / 48.0, pair(c[5], a[4]), pair(c[6], b[4]), hour * c[7] / 144.0];
    }
    std::array::from_fn(|c| std::array::from_fn(|axis| (0..8).map(|n| sign(c, TURNS[n]) * g[axis][n]).sum()))
}

/// What to add at one face of a cube so that all the forces on it neither push nor turn it. Every lever is one edge
/// long, so whole numbers stay whole. The face is across `across`, at its far side when `far`.
fn at_face<const D: usize>(f: &Corners<D>, across: usize, far: bool) -> Corners<D> {
    let mut out = [[0; D]; 8];
    let base = usize::from(far) << across;
    for axis in 0..D {
        out[base][axis] = -f.iter().map(|c| c[axis]).sum::<i64>();
    }
    if D == 3 {
        let [a, b, c] = [across, (across + 1) % 3, (across + 2) % 3];
        // Twice the turn about each axis, with levers of half an edge from the middle. It is even once nothing pushes.
        let turn = |out: &Corners<D>, x: usize, y: usize| -> i64 {
            (0..8)
                .map(|n| {
                    let lever = |axis: usize| if n >> axis & 1 == 1 { 1 } else { -1 };
                    let force = |axis: usize| f[n][axis] + out[n][axis];
                    lever(x) * force(y) - lever(y) * force(x)
                })
                .sum::<i64>()
                / 2
        };
        let [about_a, about_b, about_c] = [turn(&out, b, c), turn(&out, c, a), turn(&out, a, b)];
        let mut couple = |lever: usize, axis: usize, by: i64| {
            out[base | 1 << lever][axis] += by;
            out[base][axis] -= by;
        };
        couple(b, c, -about_a);
        couple(c, a, -about_b);
        couple(b, a, about_c);
    }
    out
}

fn balanced<const D: usize>(mut f: Corners<D>) -> Corners<D> {
    let holds = at_face(&f, 0, false);
    add(&mut f, &holds, 1);
    f
}

fn add<const D: usize>(to: &mut Corners<D>, what: &Corners<D>, times: i64) {
    for (to, what) in to.iter_mut().zip(what) {
        for axis in 0..D {
            to[axis] += times * what[axis];
        }
    }
}

const NOBODY: u32 = u32::MAX;

/// Hands what the answer leaves over from cube to cube, along a tree over each piece of the part, to where the piece is
/// held or cooled. A crumb that cannot be placed, up to `crumb` steps, changes the load instead. Gives the largest
/// leftover as a part of the largest possible force, or `None` when a piece cannot take what is left.
///
/// Nothing rests on this being right: [`count`] counts the result.
fn hand_on<const D: usize>(whole: &mut Whole<D>, shares: &mut Shares<D>, problem: &Problem, crumb: f64) -> Option<f64> {
    let mut left: Vec<[i64; D]> = whole.load.clone();
    for (corners, share) in whole.corners.iter().zip(&shares.cubes) {
        for (n, f) in corners.iter().zip(share) {
            for axis in 0..D {
                left[*n as usize][axis] -= f[axis];
            }
        }
    }
    let mut most = 0;
    for n in 0..left.len() {
        for axis in 0..D {
            left[n][axis] -= shares.films[n][axis];
            // What holds a value takes whatever comes.
            if whole.held[n][axis] {
                left[n][axis] = 0;
            }
            most = most.max(left[n][axis].abs());
        }
    }

    let grid = &problem.grid;
    // Added up over all nodes, with the longest lever there is, it has to fit into a number.
    let longest = grid.cells.iter().map(|n| f64::from(*n)).sum::<f64>();
    if most as f64 * longest * left.len() as f64 > 2f64.powi(58) {
        return None;
    }
    let cubes = &problem.fill.cubes;
    let beside = |cube: u32, axis: usize, far: bool| -> Option<usize> {
        let mut at = grid.cube_place(cube);
        at[axis] = if far { Some(at[axis] + 1).filter(|v| *v < grid.cells[axis])? } else { at[axis].checked_sub(1)? };
        cubes.binary_search(&grid.cube(at)).ok()
    };
    let takes = |n: usize, axis: usize| whole.held[n][axis] || whole.pull[n][axis] > 0;
    let roots = (0..cubes.len()).filter(|e| whole.corners[*e].iter().any(|n| (0..D).any(|axis| takes(*n as usize, axis)))).chain(0..cubes.len());
    let mut seen = vec![false; cubes.len()];
    let mut owner = vec![NOBODY; left.len()];
    let mut change = vec![];
    for root in roots {
        if seen[root] {
            continue;
        }
        // The tree, nearest cubes first. Each one but the root knows the face it shares with the one before it.
        seen[root] = true;
        let mut tree = vec![(root, root, 0usize, false)];
        let mut nodes = vec![];
        let mut next = 0;
        while next < tree.len() {
            let cube = tree[next].0;
            for n in whole.corners[cube] {
                if owner[n as usize] == NOBODY {
                    owner[n as usize] = cube as u32;
                    nodes.push(n as usize);
                }
            }
            for axis in 0..3 {
                for far in [false, true] {
                    if let Some(other) = beside(cubes[cube], axis, far)
                        && !seen[other]
                    {
                        seen[other] = true;
                        tree.push((other, cube, axis, !far));
                    }
                }
            }
            next += 1;
        }
        lean(&mut left, shares, whole, &nodes, |n| grid.node_place(answer_node(problem, whole, n, &owner)));
        // From the far ends back to the root.
        let mut carried = std::collections::HashMap::<usize, Corners<D>>::new();
        for (cube, before, axis, far) in tree.into_iter().rev() {
            let mut on = carried.remove(&cube).unwrap_or([[0; D]; 8]);
            for (c, n) in whole.corners[cube].into_iter().enumerate() {
                if owner[n as usize] == cube as u32 {
                    for axis in 0..D {
                        on[c][axis] += left[n as usize][axis];
                    }
                }
            }
            let holds = at_face(&on, axis, far);
            add(&mut on, &holds, 1);
            add(&mut shares.cubes[cube], &on, 1);
            if cube == before {
                change.push((cube, holds));
                continue;
            }
            // The same nodes, seen from the cube before it.
            let other = carried.entry(before).or_insert([[0; D]; 8]);
            for c in (0..8).filter(|c| (c >> axis & 1 == 1) == far) {
                for x in 0..D {
                    other[c ^ 1 << axis][x] -= holds[c][x];
                }
            }
        }
    }
    for (cube, holds) in change {
        for (n, by) in whole.corners[cube].into_iter().zip(holds) {
            for axis in 0..D {
                if !whole.held[n as usize][axis] {
                    if by[axis].unsigned_abs() as f64 > crumb {
                        return None;
                    }
                    whole.load[n as usize][axis] += by[axis];
                }
            }
        }
    }
    Some(most as f64 / 2f64.powi(FINE))
}

/// The number of a node in the grid, found again from a cube that has it.
fn answer_node<const D: usize>(problem: &Problem, whole: &Whole<D>, n: usize, owner: &[u32]) -> u32 {
    let cube = owner[n] as usize;
    let c = whole.corners[cube].iter().position(|m| *m as usize == n).unwrap_or(0);
    problem.grid.corners(problem.fill.cubes[cube])[c]
}

/// Lets the places that hold or cool a piece lean against what is left on it, all by as little as possible, so that
/// nothing is left that would push the whole piece or turn it.
fn lean<const D: usize>(left: &mut [[i64; D]], shares: &mut Shares<D>, whole: &Whole<D>, nodes: &[usize], place: impl Fn(usize) -> [u32; 3]) {
    let places: Vec<[f64; 3]> = nodes.iter().map(|n| place(*n).map(f64::from)).collect();
    let middle: [f64; 3] = std::array::from_fn(|x| places.iter().map(|p| p[x]).sum::<f64>() / places.len().max(1) as f64);
    // How a force of one along an axis pushes and turns the piece.
    let moves = |p: &[f64; 3], axis: usize| -> [f64; 6] {
        let mut row = [0.0; 6];
        row[axis] = 1.0;
        if D == 3 {
            let (b, c) = ((axis + 1) % 3, (axis + 2) % 3);
            row[3 + c] = -(p[b] - middle[b]);
            row[3 + b] = p[c] - middle[c];
        }
        row
    };
    let size = if D == 3 { 6 } else { 1 };
    let takes = |n: usize, axis: usize| whole.held[n][axis] || whole.pull[n][axis] > 0;
    // Twice, because the first round is rounded to whole steps.
    for _ in 0..2 {
        let mut m = [[0.0; 7]; 6];
        for (n, p) in nodes.iter().zip(&places) {
            for axis in 0..D {
                let row = moves(p, axis);
                for i in 0..size {
                    m[i][6] -= row[i] * left[*n][axis] as f64;
                    if takes(*n, axis) {
                        for j in 0..size {
                            m[i][j] += row[i] * row[j];
                        }
                    }
                }
            }
        }
        let Some(by) = eliminate(m, size) else { return };
        for (n, p) in nodes.iter().zip(&places) {
            for axis in (0..D).filter(|axis| takes(*n, *axis)) {
                let row = moves(p, axis);
                let force = (0..size).map(|i| row[i] * by[i]).sum::<f64>().round() as i64;
                left[*n][axis] += force;
                if !whole.held[*n][axis] {
                    shares.films[*n][axis] -= force;
                }
            }
        }
    }
}

/// Gauss, with the largest pivot first. A direction that nothing holds is left out.
fn eliminate(mut m: [[f64; 7]; 6], size: usize) -> Option<[f64; 6]> {
    let largest = (0..size).map(|i| m[i][i]).fold(0.0, f64::max);
    if largest <= 0.0 {
        return None;
    }
    let mut row_of = [None; 6];
    let mut used = [false; 6];
    for column in 0..size {
        let Some(row) = (0..size).filter(|r| !used[*r]).max_by(|a, b| m[*a][column].abs().total_cmp(&m[*b][column].abs())) else { break };
        if m[row][column].abs() <= 1e-9 * largest {
            continue;
        }
        used[row] = true;
        row_of[column] = Some(row);
        for other in (0..size).filter(|r| *r != row) {
            let by = m[other][column] / m[row][column];
            for c in 0..7 {
                m[other][c] -= by * m[row][c];
            }
        }
    }
    Some(std::array::from_fn(|c| row_of[c].map_or(0.0, |r| m[r][6] / m[r][c])))
}
