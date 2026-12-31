//! Where to look for a claim's counterexample, and how to cut space for its proof.
//!
//! Nothing here is trusted. A point it finds is looked at again with exact bounds, and however it cuts, what the check
//! in `promise.rs` settles is true. A bad choice costs time and ends in "not decided".
//!
//! Nothing here decides.

use super::bounds::{Bounds, Maybe, ONE};
use super::promise::{Cut, Goal, Promise};
use crate::kernel::Stop;

/// Points tried before a proof is, and how many of the best are walked uphill.
const TRIED: usize = 2_048;
const WALKED: usize = 12;
const WALK: usize = 48;
/// Steps of formulas worked out before a claim is left undecided: some seconds. It counts work and not time, so that every
/// device gives the same answer.
pub const MOST_WORK: usize = 250_000_000;
/// Cuts after which a box is too small to be worth another.
const DEEPEST: u32 = 250;

#[derive(Clone, Debug, PartialEq)]
pub enum Found {
    /// Proved for every point and every position.
    Kept,
    /// False here: the point, then the sliders. `by` is about how deep the fault is, in the formula's own measure.
    Broken { at: Vec<f64>, by: f64 },
    /// Neither, within the work that was allowed.
    Open,
}

fn number(q: i64) -> f64 {
    q as f64 / ONE as f64
}

/// A point where the claim is false, if one is easily found.
fn counterexample(promise: &Promise, stop: &Stop) -> Option<Found> {
    let wrong = &promise.wrong;
    let mut work = (Vec::new(), Vec::new(), Vec::new());
    let mut best: Vec<(f64, Vec<f64>)> = Vec::new();
    for (_, over) in &promise.goals {
        if over.iter().any(|side| side.lo > side.hi) {
            continue;
        }
        let mut value = |point: &[f64]| {
            wrong.values(point, &mut work.0);
            let value = work.0[wrong.roots[0]];
            if value.is_finite() { value } else { f64::NEG_INFINITY }
        };
        let mut starts: Vec<(f64, Vec<f64>)> = (0..TRIED)
            .map(|i| {
                let point: Vec<f64> = over
                    .iter()
                    .enumerate()
                    .map(|(axis, side)| {
                        // Steps by roots of different primes, which fill space evenly.
                        const PRIMES: [f64; 8] = [2.0, 3.0, 5.0, 7.0, 11.0, 13.0, 17.0, 19.0];
                        let step = PRIMES[axis % 8].sqrt() * (1 + axis / 8) as f64;
                        let share = ((i + 1) as f64 * step).fract();
                        // Faults like the ends of sliders.
                        let share = if axis >= 3 && i % 2 == 0 { share.round() } else { share };
                        number(side.lo) + share * (number(side.hi) - number(side.lo))
                    })
                    .collect();
                (value(&point), point)
            })
            .collect();
        starts.sort_by(|a, b| b.0.total_cmp(&a.0));
        starts.truncate(WALKED);
        for (mut height, mut point) in starts {
            if stop.check().is_err() {
                return None;
            }
            let mut reach = 0.1;
            for _ in 0..WALK {
                wrong.values(&point, &mut work.0);
                let rates = wrong.rates(wrong.roots[0], &work.0, over.len(), &mut work.1);
                let widths: Vec<f64> = over.iter().map(|side| number(side.hi) - number(side.lo)).collect();
                let longest = rates.iter().zip(&widths).map(|(r, w)| (r * w).abs()).fold(0.0, f64::max);
                if !(longest > 0.0 && longest.is_finite()) {
                    break;
                }
                let next: Vec<f64> = point
                    .iter()
                    .enumerate()
                    .map(|(axis, at)| {
                        let by = reach * widths[axis] * rates[axis] * widths[axis] / longest;
                        (at + by).clamp(number(over[axis].lo), number(over[axis].hi))
                    })
                    .collect();
                wrong.values(&next, &mut work.0);
                let there = work.0[wrong.roots[0]];
                if there > height {
                    (height, point) = (there, next);
                } else {
                    reach *= 0.6;
                }
            }
            best.push((height, point));
        }
    }
    best.sort_by(|a, b| b.0.total_cmp(&a.0));
    best.into_iter().filter(|(height, _)| *height > 0.0).find_map(|(by, point)| {
        let exact: Vec<i64> = point.iter().map(|v| super::promise::parts(*v)).collect();
        promise.is_broken_at(&exact, &mut work.2).then_some(Found::Broken { at: point, by })
    })
}

const EVERY: u32 = 7;

/// Looks one cut ahead along every side, and takes the one that leaves the least above zero.
struct Ahead<'a> {
    stop: &'a Stop,
    /// Steps of the formula that may still be worked out.
    left: usize,
    pieces: &'a mut usize,
    widths: Vec<f64>,
    values: Vec<f64>,
    rates: Vec<f64>,
    bounds: Vec<Maybe>,
}

impl Ahead<'_> {
    /// The widest side, or the one along which the formula changes most, seen from the middle.
    fn longest(&mut self, goal: &Goal, over: &[Bounds], widest_first: bool) -> Option<usize> {
        let largest = |by: &dyn Fn(usize) -> f64| {
            (0..over.len())
                .filter(|axis| over[*axis].hi - over[*axis].lo > 1)
                .map(|axis| (by(axis) * (number(over[axis].hi) - number(over[axis].lo)), axis))
                .filter(|(by, _)| *by > 0.0 && by.is_finite())
                .max_by(|a, b| a.0.total_cmp(&b.0))
                .map(|(_, axis)| axis)
        };
        let widths = &self.widths;
        let widest = || largest(&|axis| 1.0 / widths[axis].max(1e-9));
        if widest_first {
            return widest();
        }
        let middle: Vec<f64> = over.iter().map(|side| number(side.lo) / 2.0 + number(side.hi) / 2.0).collect();
        goal.tape.values(&middle, &mut self.values);
        let rates = goal.tape.rates(goal.tape.roots[1], &self.values, over.len(), &mut self.rates);
        largest(&|axis| rates[axis].abs()).or_else(widest)
    }
}

impl Cut for Ahead<'_> {
    fn axis(&mut self, goal: &Goal, over: &[Bounds], depth: u32) -> Option<usize> {
        let work = 2 * over.len() * goal.tape.len();
        if self.left < work || depth > DEEPEST || (self.pieces.is_multiple_of(256) && self.stop.check().is_err()) {
            return None;
        }
        self.left -= work;
        *self.pieces += 1;
        // What helps most now can lead nowhere, so now and then the widest side is cut whatever it gains.
        let is_forced = depth % EVERY == EVERY - 1;
        let steepest = self.longest(goal, over, is_forced)?;
        if is_forced {
            return Some(steepest);
        }
        let mut half = over.to_vec();
        let mut best = (f64::INFINITY, steepest);
        for (axis, side) in over.iter().enumerate().filter(|(_, side)| side.hi - side.lo > 1) {
            let middle = (side.lo + side.hi) >> 1;
            let left = [Bounds { hi: middle, ..*side }, Bounds { lo: middle, ..*side }].map(|part| {
                half[axis] = part;
                goal.most(&half, &mut self.bounds).max(0.0)
            });
            half[axis] = *side;
            let left = left[0] + left[1];
            if left < best.0 * 0.999 || (axis == steepest && left <= best.0 * 1.001) {
                best = (left, axis);
            }
        }
        Some(best.1)
    }
}

/// Look for a counterexample, then for a proof. `pieces` counts how often space was cut.
pub fn decide(promise: &Promise, most: usize, stop: &Stop, pieces: &mut usize) -> Found {
    if let Some(broken) = counterexample(promise, stop) {
        return broken;
    }
    let ways = promise.goals.len();
    let is_kept = promise.holds(|way, goal, over| {
        let first = promise.kind == super::promise::Kind::Within && way + 1 < ways;
        super::promise::covers(
            goal,
            over,
            &mut Ahead {
                stop,
                left: if first { most / 50 } else { most },
                pieces: &mut *pieces,
                widths: over.iter().map(|side| number(side.hi) - number(side.lo)).collect(),
                values: Vec::new(),
                rates: Vec::new(),
                bounds: Vec::new(),
            },
        )
    });
    if is_kept { Found::Kept } else { Found::Open }
}
