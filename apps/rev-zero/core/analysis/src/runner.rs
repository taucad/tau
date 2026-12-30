//! Who does the arithmetic. The processor here is the reference; a graphics processor does the same another way.

use rayon::prelude::*;

use crate::{Refusal, Stop, lumps::Lumps, rules};

/// In a list of nodes: there is none here.
pub const NONE: u32 = u32::MAX;

/// One grid as a runner needs it. Nodes and cubes are numbered as they stand in these lists. A value is
/// `node * values + axis`.
#[derive(Debug, Clone, Default)]
pub struct Level {
    /// 1 or 3 for each node.
    pub values: usize,
    pub nodes: usize,
    /// The nodes at the corners of each cube, see [`rules::corner`].
    pub cubes: Vec<[u32; 8]>,
    /// By how much each cube's matrix counts.
    pub full: Vec<f32>,
    /// Which matrix each cube has. Empty when there is only one.
    pub region: Vec<u8>,
    /// One after the other, each with `8 * values` rows of as many numbers. They equal their mirror image.
    pub matrices: Vec<f32>,
    /// What each value adds by itself, times the value. Empty when nothing does.
    pub pull: Vec<f32>,
    /// One over the diagonal, and 0 for a value that is held.
    pub inverse: Vec<f32>,
    /// For each layer of cubes across z: its first cube, and the first node at its foot. Two entries more than layers.
    pub layers: Vec<[u32; 2]>,
    /// The most that the matrix gives, measured by its diagonal.
    pub most: f32,
    /// For each node, the eight nodes of the next level whose mean it takes. Some come more than once. Empty on the last
    /// level.
    pub parents: Vec<[u32; 8]>,
    /// For each node of the next level, those here that take from it, each `1 / rules::part(slot)` of it, or [`NONE`].
    pub children: Vec<[u32; 27]>,
}

/// All that a runner needs of a problem: its grids, from the finest on, and how to smooth on them.
#[derive(Debug, Clone, Default)]
pub struct Plan {
    pub levels: Vec<Level>,
    /// Before and after each visit to the coarser grids.
    pub smooth: Vec<Step>,
    /// On the last grid, instead of an exact solution.
    pub coarsest: Vec<Step>,
    /// Once in each step, right after the trip through the grids: what `Right` still misses with the trip's `Answer` goes to
    /// the lumps, and their moves are added to `Answer`. Nothing is smoothed after that. It only saves steps.
    pub lumps: Option<Lumps>,
}

/// Smoothing goes in steps: `move = keep * move + take * inverse * (right - matrix * answer)`, then `answer += move`.
/// The first step keeps nothing.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct Step {
    pub keep: f32,
    pub take: f32,
}

/// Something that can do the sums that take nearly all the time. It is never trusted: what is left after each of its
/// corrections is worked out in double precision, and a wrong one costs time and not truth.
pub trait Runner: Sync {
    fn ready(&self, plan: Plan) -> Result<Box<dyn Ready>, Refusal>;
}

/// A runner with one problem in its memory.
pub trait Ready: Send {
    /// Finds the values for which the matrix of the finest level gives about `right`, whose largest number is 1. What is
    /// left should be `bring` times as long as `right`. Less good is allowed, and then it is asked again with the rest.
    /// Held values get 0, and their numbers in `right` are 0.
    ///
    /// `fresh` says that a new solve begins. Without it `right` is what the last correction left, and the search may go
    /// on from the way it was on, which saves about a third of the steps.
    ///
    /// It looks at `stop` in every step and then ends with [`Refusal::Stopped`]. Returns how many steps it took.
    fn correct(&mut self, right: &[f32], bring: f64, fresh: bool, stop: &Stop, found: &mut [f32]) -> Result<u32, Refusal>;
}

/// The lists of values on the finest grid. The other grids have the first two only.
#[derive(Clone, Copy)]
enum Slot {
    /// What is still missing.
    Right,
    /// What one trip through the grids makes of it.
    Answer,
    /// Where the search goes.
    Way,
    /// What the matrix gives for `Way`.
    Push,
    /// How far the search has come.
    Sum,
}

/// The processor, on all its cores.
#[derive(Debug, Clone, Copy, Default)]
pub struct Cpu;

impl Runner for Cpu {
    fn ready(&self, plan: Plan) -> Result<Box<dyn Ready>, Refusal> {
        let lists = plan
            .levels
            .iter()
            .enumerate()
            .map(|(i, level)| {
                let n = level.nodes * level.values;
                let first = if i == 0 { n } else { 0 };
                Lists {
                    slots: [vec![0.0; n], vec![0.0; n], vec![0.0; first], vec![0.0; first], vec![0.0; first]],
                    rest: vec![0.0; n],
                    step: vec![0.0; n],
                    made: vec![0.0; n],
                }
            })
            .collect();
        Ok(Box::new(OnCpu { plan, lists }))
    }
}

struct OnCpu {
    plan: Plan,
    lists: Vec<Lists>,
}

struct Lists {
    slots: [Vec<f32>; 5],
    /// What is still missing.
    rest: Vec<f32>,
    /// The last move.
    step: Vec<f32>,
    made: Vec<f32>,
}

/// More steps than this for one correction mean that it leads nowhere.
const LONGEST: u32 = 400;
/// So many values are worth a core of their own.
const CHUNK: usize = 1 << 14;

impl Ready for OnCpu {
    /// Conjugate gradients, each step helped by one trip through the coarser grids.
    fn correct(&mut self, right: &[f32], bring: f64, fresh: bool, stop: &Stop, found: &mut [f32]) -> Result<u32, Refusal> {
        let slots = &mut self.lists[0].slots;
        slots[Slot::Right as usize].copy_from_slice(right);
        slots[Slot::Sum as usize].fill(0.0);
        if fresh {
            slots[Slot::Way as usize].fill(0.0);
            slots[Slot::Push as usize].fill(0.0);
        }
        let goal = bring * bring * self.product(Slot::Right, Slot::Right);
        let (mut work, mut steps) = (self.product(Slot::Way, Slot::Push), 0);
        while steps < LONGEST {
            if stop.is_set() {
                return Err(Refusal::Stopped);
            }
            self.trip(0);
            self.lumps()?;
            // The new way undoes nothing that the last one did.
            let turn = if work > 0.0 { -self.product(Slot::Answer, Slot::Push) / work } else { 0.0 };
            self.add(Slot::Way, turn as f32, 1.0, Slot::Answer);
            self.apply(Slot::Way, Slot::Push);
            work = self.product(Slot::Way, Slot::Push);
            let along = self.product(Slot::Right, Slot::Way) / work;
            if !(work > 0.0 && along.is_finite()) {
                break;
            }
            self.add(Slot::Sum, 1.0, along as f32, Slot::Way);
            self.add(Slot::Right, 1.0, -along as f32, Slot::Push);
            steps += 1;
            if self.product(Slot::Right, Slot::Right) <= goal {
                break;
            }
        }
        found.copy_from_slice(&self.lists[0].slots[Slot::Sum as usize]);
        Ok(steps)
    }
}

impl OnCpu {
    /// Smooths, corrects on the next coarser grid, and smooths again.
    fn trip(&mut self, level: usize) {
        if level + 1 == self.plan.levels.len() {
            self.smooth(level, true);
            return;
        }
        self.smooth(level, true);
        self.down(level);
        self.trip(level + 1);
        self.up(level);
        self.smooth(level, false);
    }

    /// Moves and turns whole lumps of the part, after the grids did what they can.
    fn lumps(&mut self) -> Result<(), Refusal> {
        let (Some(lumps), of) = (&self.plan.lumps, &self.plan.levels[0]) else { return Ok(()) };
        let Lists { slots: [right, answer, ..], rest, made, .. } = &mut self.lists[0];
        of.apply(answer, made);
        less(rest, right, made);
        lumps.add(&of.inverse, rest, answer)
    }

    /// `to = matrix * from`, and 0 for a value that is held.
    fn apply(&mut self, from: Slot, to: Slot) {
        let (level, slots) = (&self.plan.levels[0], &mut self.lists[0].slots);
        let mut out = std::mem::take(&mut slots[to as usize]);
        level.apply(&slots[from as usize], &mut out);
        out.par_iter_mut().zip(&level.inverse).with_min_len(CHUNK).for_each(|(v, i)| {
            if *i == 0.0 {
                *v = 0.0;
            }
        });
        slots[to as usize] = out;
    }

    /// `fresh` starts from an answer of 0.
    fn smooth(&mut self, level: usize, fresh: bool) {
        let of = &self.plan.levels[level];
        let steps = if level + 1 == self.plan.levels.len() { &self.plan.coarsest } else { &self.plan.smooth };
        let Lists { slots: [right, answer, ..], rest, step, made } = &mut self.lists[level];
        if fresh {
            answer.fill(0.0);
            rest.copy_from_slice(right);
        } else {
            of.apply(answer, made);
            less(rest, right, made);
        }
        for (q, Step { keep, take }) in steps.iter().enumerate() {
            step.par_iter_mut().zip(&*rest).zip(&of.inverse).with_min_len(CHUNK).for_each(|((s, r), i)| *s = keep * *s + take * i * r);
            answer.par_iter_mut().zip(&*step).with_min_len(CHUNK).for_each(|(a, s)| *a += s);
            if q + 1 < steps.len() {
                of.apply(step, made);
                rest.par_iter_mut().zip(&*made).with_min_len(CHUNK).for_each(|(r, m)| *r -= m);
            }
        }
    }

    /// Hands what is still missing to the next grid.
    fn down(&mut self, level: usize) {
        let of = &self.plan.levels[level];
        let (here, next) = self.lists.split_at_mut(level + 1);
        let Lists { slots: [right, answer, ..], rest, made, .. } = &mut here[level];
        of.apply(answer, made);
        less(rest, right, made);
        // A held value takes nothing from the next level, so it gives it nothing either.
        rest.par_iter_mut().zip(&of.inverse).with_min_len(CHUNK).for_each(|(r, i)| {
            if *i == 0.0 {
                *r = 0.0;
            }
        });
        let shares: [f32; 27] = std::array::from_fn(|slot| 1.0 / rules::part(slot) as f32);
        next[0].slots[Slot::Right as usize].par_chunks_mut(of.values).zip(&of.children).with_min_len(CHUNK / 8).for_each(|(out, children)| {
            out.fill(0.0);
            for (child, share) in children.iter().zip(&shares) {
                if *child != NONE {
                    for (o, v) in out.iter_mut().zip(&rest[*child as usize * of.values..]) {
                        *o += share * v;
                    }
                }
            }
        });
    }

    /// Adds what the next grid found.
    fn up(&mut self, level: usize) {
        let of = &self.plan.levels[level];
        let (here, next) = self.lists.split_at_mut(level + 1);
        let from = &next[0].slots[Slot::Answer as usize];
        let out = here[level].slots[Slot::Answer as usize].par_chunks_mut(of.values);
        out.zip(&of.parents).zip(of.inverse.par_chunks(of.values)).with_min_len(CHUNK / 8).for_each(|((out, parents), inverse)| {
            for (axis, (o, i)) in out.iter_mut().zip(inverse).enumerate() {
                if *i != 0.0 {
                    *o += 0.125 * parents.iter().map(|p| from[*p as usize * of.values + axis]).sum::<f32>();
                }
            }
        });
    }

    /// `to = keep * to + take * from`.
    fn add(&mut self, to: Slot, keep: f32, take: f32, from: Slot) {
        let slots = &mut self.lists[0].slots;
        let mut out = std::mem::take(&mut slots[to as usize]);
        out.par_iter_mut().zip(&slots[from as usize]).with_min_len(CHUNK).for_each(|(o, v)| *o = keep * *o + take * v);
        slots[to as usize] = out;
    }

    fn product(&self, a: Slot, b: Slot) -> f64 {
        let slots = &self.lists[0].slots;
        let parts: Vec<f64> = slots[a as usize]
            .par_chunks(CHUNK)
            .zip(slots[b as usize].par_chunks(CHUNK))
            .map(|(a, b)| a.iter().zip(b).map(|(x, y)| f64::from(*x) * f64::from(*y)).sum())
            .collect();
        // One after the other, so that the same problem always gives the same answer.
        parts.iter().sum()
    }
}

fn less(out: &mut [f32], a: &[f32], b: &[f32]) {
    out.par_iter_mut().zip(a).zip(b).with_min_len(CHUNK).for_each(|((o, a), b)| *o = a - b);
}

impl Level {
    pub(crate) fn apply(&self, from: &[f32], to: &mut [f32]) {
        let cubes = Cubes { corners: &self.cubes, full: &self.full, region: &self.region, layers: &self.layers };
        cubes.multiply(self.values, &self.matrices, from, to);
        if !self.pull.is_empty() {
            to.par_iter_mut().zip(from).zip(&self.pull).with_min_len(CHUNK).for_each(|((t, f), p)| *t += p * f);
        }
    }
}

/// The matrix of a whole grid, which is never written out.
pub(crate) struct Cubes<'a> {
    pub corners: &'a [[u32; 8]],
    pub full: &'a [f32],
    pub region: &'a [u8],
    pub layers: &'a [[u32; 2]],
}

pub(crate) trait Real:
    Copy + Send + Sync + Default + From<f32> + std::ops::Mul<Output = Self> + std::ops::Add<Output = Self> + std::ops::Sub<Output = Self> + std::ops::AddAssign
{
}
impl Real for f32 {}
impl Real for f64 {}

impl Cubes<'_> {
    pub fn multiply<T: Real>(&self, values: usize, matrices: &[T], from: &[T], to: &mut [T]) {
        if values == 3 {
            self.sum::<T, 3, 24>(matrices, from, to);
        } else {
            self.sum::<T, 1, 8>(matrices, from, to);
        }
    }

    fn sum<T: Real, const D: usize, const N: usize>(&self, matrices: &[T], from: &[T], to: &mut [T]) {
        let matrices: &[[[T; N]; N]] = matrices.as_chunks::<N>().0.as_chunks::<N>().0;
        self.each::<T, D, N>(from, to, |i, values| {
            let full = T::from(self.full[i]);
            let mut out = [T::default(); N];
            // A cube that moves as a whole is not strained, and then nothing at all may come out: what rounding leaves would
            // be more than what a long thin part pushes back with.
            for (v, row) in rules::from_first::<T, D, N>(values).iter().zip(&matrices[self.region.get(i).map_or(0, |r| usize::from(*r))]).skip(D) {
                // The matrix is its own mirror image, so its rows are its columns.
                let v = full * *v;
                for (o, m) in out.iter_mut().zip(row) {
                    *o += *m * v;
                }
            }
            rules::balance::<T, D, N>(&mut out);
            out
        });
    }

    /// Hands each cube the values at its corners, and adds up what the cubes make of them.
    pub fn each<T: Real, const D: usize, const N: usize>(&self, from: &[T], to: &mut [T], of: impl Fn(usize, &[T; N]) -> [T; N] + Sync) {
        to.par_chunks_mut(CHUNK).for_each(|c| c.fill(T::default()));
        for odd in 0..2 {
            // Each task gets the nodes at the foot and at the head of its layer, which no other one of its turn has.
            let (mut tasks, mut rest, mut done) = (vec![], &mut *to, 0);
            for k in (odd..self.layers.len().saturating_sub(2)).step_by(2) {
                let ([cube, foot], [end, _], [_, head]) = (self.layers[k], self.layers[k + 1], self.layers[k + 2]);
                let (foot, head) = (foot as usize * D, head as usize * D);
                let (own, after) = std::mem::take(&mut rest).split_at_mut(head - done);
                (rest, done) = (after, head);
                if cube < end {
                    let skip = own.len() - (head - foot);
                    tasks.push((cube as usize..end as usize, foot, &mut own[skip..]));
                }
            }
            // Layers of a few cubes go together: handing one out costs more than it.
            let together = (1024 * tasks.len() / self.corners.len().max(1)).max(1);
            tasks.into_par_iter().with_min_len(together).for_each(|(cubes, foot, own)| {
                for i in cubes {
                    let corners = self.corners[i].map(|n| n as usize * D);
                    let out = of(i, &std::array::from_fn(|q| from[corners[q / D] + q % D]));
                    for (q, o) in out.iter().enumerate() {
                        own[corners[q / D] + q % D - foot] += *o;
                    }
                }
            });
        }
    }
}
