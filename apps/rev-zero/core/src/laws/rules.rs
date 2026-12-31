//! The seven laws at one moment, with numbers in them: which efforts answer, and where the power goes.
//!
//! This is `Law.admits`, `Law.keeps`, `Law.loses` and `Law.brings` of `specs/physics/Core.lean`, for as many components as
//! the lists are long. It is written over any numbers that add and multiply, so that Kani can prove it with whole ones,
//! which do not round.

use std::ops::{Add, Mul, Neg, Sub};

pub trait Number:
    Copy + PartialOrd + Add<Output = Self> + Sub<Output = Self> + Mul<Output = Self> + Neg<Output = Self>
{
    const ZERO: Self;
}

impl Number for f64 {
    const ZERO: Self = 0.0;
}

/// A law of some components at a moment.
#[derive(Clone, Copy, Debug)]
pub enum Now<'a, N> {
    /// What it answers at rest, which is the slope of the energy it keeps, and what it answers as it moves.
    Responds { still: &'a [N], answer: &'a [N] },
    Carries(N),
    Rubs(N),
    Bounds { lo: Option<N>, hi: Option<N> },
    /// Row after row of a table with as many rows as columns.
    Passes(&'a [N]),
    Gives(&'a [N]),
    Sets { value: &'a [N], rate: &'a [N], second: &'a [N] },
}

pub fn dot<N: Number>(x: &[N], y: &[N]) -> N {
    x.iter().zip(y).fold(N::ZERO, |sum, (x, y)| sum + *x * *y)
}

/// The values of the measures, their rates, their second rates and the efforts.
#[derive(Clone, Copy, Debug)]
pub struct State<'a, N> {
    pub h: &'a [N],
    pub r: &'a [N],
    pub a: &'a [N],
    pub e: &'a [N],
}

/// What a bound asks of one component: the value is within, at a bound nothing points through it, the effort pushes away
/// from a bound that is met and is nothing otherwise, and it does no work.
fn is_bounded<N: Number>(lo: Option<N>, hi: Option<N>, h: N, r: N, a: N, e: N) -> bool {
    let zero = N::ZERO;
    let above = lo.is_none_or(|lo| lo <= h && (h != lo || (zero <= r && (r != zero || zero <= a))));
    let below = hi.is_none_or(|hi| h <= hi && (h != hi || (r <= zero && (r != zero || a <= zero))));
    let pushes = (hi.is_some_and(|hi| hi <= h) || e <= zero) && (lo.is_some_and(|lo| h <= lo) || zero <= e);
    above && below && pushes && e * r == zero && (r != zero || e * a == zero)
}

/// Whether efforts within `most` work as hard as any can against a motion, or against one that is about to begin.
fn is_against<N: Number>(most: N, e: &[N], motion: &[N]) -> bool {
    let work = dot(e, motion);
    N::ZERO <= work && work * work == most * most * dot(motion, motion)
}

impl<N: Number> Now<'_, N> {
    /// Whether the efforts answer the law. The lists are as long as the law has components.
    pub fn admits(&self, State { h, r, a, e }: State<'_, N>) -> bool {
        match *self {
            Now::Responds { answer, .. } => e == answer,
            Now::Carries(m) => e.iter().zip(a).all(|(e, a)| *e == m * *a),
            Now::Rubs(most) => {
                let is_still = r.iter().all(|r| *r == N::ZERO);
                dot(e, e) <= most * most && is_against(most, e, r) && (!is_still || is_against(most, e, a))
            }
            Now::Bounds { lo, hi } => (0..e.len()).all(|j| is_bounded(lo, hi, h[j], r[j], a[j], e[j])),
            Now::Passes(table) => e.iter().zip(table.chunks_exact(r.len())).all(|(e, row)| *e == dot(row, r)),
            Now::Gives(given) => e.iter().zip(given).all(|(e, given)| *e == -*given),
            Now::Sets { value, rate, second } => h == value && r == rate && a == second,
        }
    }

    /// Whether it can make no energy at this moment. That what `Responds` keeps is an energy at all is asked of its curve.
    pub fn is_sound(&self, r: &[N]) -> bool {
        match *self {
            Now::Responds { .. } => N::ZERO <= self.loses(r, &[]),
            Now::Carries(m) => N::ZERO <= m,
            Now::Rubs(most) => N::ZERO <= most,
            Now::Bounds { lo, hi } => lo.is_none_or(|lo| hi.is_none_or(|hi| lo <= hi)),
            Now::Passes(table) => {
                let k = r.len();
                (0..k).all(|i| (0..=i).all(|j| table[i * k + j] == -table[j * k + i]))
            }
            Now::Gives(_) | Now::Sets { .. } => true,
        }
    }

    /// How fast the energy that it keeps grows.
    pub fn keeps(&self, r: &[N], a: &[N]) -> N {
        match *self {
            Now::Responds { still, .. } => dot(still, r),
            Now::Carries(m) => m * dot(a, r),
            _ => N::ZERO,
        }
    }

    /// The power that it turns into heat. For one that passes it is what it takes up in all, which is nothing when it is sound.
    pub fn loses(&self, r: &[N], e: &[N]) -> N {
        match *self {
            Now::Responds { still, answer } => {
                answer.iter().zip(still).zip(r).fold(N::ZERO, |sum, ((answer, still), r)| sum + (*answer - *still) * *r)
            }
            Now::Rubs(_) | Now::Passes(_) => dot(e, r),
            _ => N::ZERO,
        }
    }

    /// The power that it brings in from outside.
    pub fn brings(&self, r: &[N], e: &[N]) -> N {
        match *self {
            Now::Gives(given) => dot(given, r),
            Now::Sets { rate, .. } => -dot(e, rate),
            _ => N::ZERO,
        }
    }
}

/// Whether efforts of this size are within a most, all components together.
pub fn bears<N: Number>(most: Option<N>, e: &[N]) -> bool {
    most.is_none_or(|most| dot(e, e) <= most * most)
}

/// Whether a part is there at a time: it has begun and has not ended.
pub fn is_here<N: Number>(begins: Option<N>, ends: Option<N>, time: N) -> bool {
    begins.is_none_or(|begins| begins <= time) && ends.is_none_or(|ends| time < ends)
}
