//! Curves as they are stored: numbers, so that a file can hold one and a program can check it.

use super::rules::Number;

/// From a place on, a polynomial of how far one is beyond it. `more` are the numbers of the first to the fifth power.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Knot<N = f64> {
    pub at: N,
    pub value: N,
    pub more: [N; 5],
}

/// A curve of one number.
#[derive(Clone, Debug, PartialEq)]
pub enum Curve {
    /// The line `value + slope · (x − start)`, and from each knot on what the knot says.
    Pieces { start: f64, value: f64, slope: f64, knots: Vec<Knot> },
    /// `size · (e^(x / over) − 1)`: slow below nought and fast above.
    Grows { size: f64, over: f64 },
    /// `size · tanh(x / over)`, which levels off on both sides.
    Levels { size: f64, over: f64 },
    /// `size / (from + slope · x)`.
    Shares { size: f64, from: f64, slope: f64 },
    /// `size · sin(turn · x + from)`.
    Waves { size: f64, turn: f64, from: f64 },
    /// The first stretch of another, as long as `every`, again and again. Each time it begins `climbs` further up.
    Again { every: f64, climbs: f64, of: Box<Curve> },
}

/// A piece at a place that is `beyond` its knot.
fn piece<N: Number>(knot: &Knot<N>, beyond: N) -> N {
    knot.value + knot.more.iter().rev().fold(N::ZERO, |sum, more| (sum + *more) * beyond)
}

/// The line, or the last knot that lies before `x`.
pub fn at<N: Number>(start: N, value: N, slope: N, knots: &[Knot<N>], x: N) -> N {
    let last = knots.iter().take_while(|knot| knot.at < x).last();
    last.map_or(value + slope * (x - start), |knot| piece(knot, x - knot.at))
}

/// Whether the curve never falls, as far as its numbers show it: the knots are in order, none begins below where the piece
/// before it ends, and no number but a value is below nought.
pub fn rises<N: Number>(start: N, value: N, slope: N, knots: &[Knot<N>]) -> bool {
    let is_up = |knot: &Knot<N>| knot.more.into_iter().all(|more| N::ZERO <= more);
    let joins = |i: usize| {
        let knot = &knots[i];
        match i.checked_sub(1).map(|before| &knots[before]) {
            None => value + slope * (knot.at - start) <= knot.value,
            Some(before) => before.at <= knot.at && piece(before, knot.at - before.at) <= knot.value,
        }
    };
    N::ZERO <= slope && (0..knots.len()).all(|i| is_up(&knots[i]) && joins(i))
}

impl Curve {
    pub const NOTHING: Self = Self::line(0.0, 0.0);

    /// A line through nought at `rest`.
    pub const fn line(slope: f64, rest: f64) -> Self {
        Self::Pieces { start: rest, value: 0.0, slope, knots: Vec::new() }
    }

    pub const fn steady(value: f64) -> Self {
        Self::Pieces { start: 0.0, value, slope: 0.0, knots: Vec::new() }
    }

    /// Nothing inside a band and a line on both sides of it.
    pub fn band(slope: f64, [lo, hi]: [f64; 2]) -> Self {
        let more = [slope, 0.0, 0.0, 0.0, 0.0];
        Self::Pieces {
            start: lo,
            value: 0.0,
            slope,
            knots: vec![Knot { at: lo, value: 0.0, more: [0.0; 5] }, Knot { at: hi, value: 0.0, more }],
        }
    }

    /// The number itself, held between two others.
    pub fn between([lo, hi]: [f64; 2]) -> Self {
        let more = [1.0, 0.0, 0.0, 0.0, 0.0];
        Self::Pieces {
            start: lo,
            value: lo,
            slope: 0.0,
            knots: vec![Knot { at: lo, value: lo, more }, Knot { at: hi, value: hi, more: [0.0; 5] }],
        }
    }

    pub fn at(&self, x: f64) -> f64 {
        match self {
            Self::Pieces { start, value, slope, knots } => at(*start, *value, *slope, knots, x),
            Self::Grows { size, over } => size * (x / over).exp_m1(),
            Self::Levels { size, over } => size * (x / over).tanh(),
            Self::Shares { size, from, slope } => size / (from + slope * x),
            Self::Waves { size, turn, from } => size * (turn * x + from).sin(),
            Self::Again { every, climbs, of } => {
                let rounds = (x / every).floor();
                rounds * climbs + of.at(x - rounds * every)
            }
        }
    }

    /// Whether it never falls. Then it is the slope of an energy that is bowed upward, and a law may be made of it
    /// (`stored_sound` and `named_curve_sound` of the proofs).
    pub fn rises(&self) -> bool {
        match self {
            Self::Pieces { start, value, slope, knots } => rises(*start, *value, *slope, knots),
            Self::Grows { size, over } | Self::Levels { size, over } => 0.0 <= *size && 0.0 < *over,
            Self::Waves { size, .. } => *size == 0.0,
            Self::Shares { .. } | Self::Again { .. } => false,
        }
    }

    /// How fast it changes at each place. `None` where that is none of these curves.
    pub fn slope(&self) -> Option<Self> {
        Some(match self {
            Self::Pieces { start, slope, knots, .. } => {
                let of = |knot: &Knot| {
                    let [one, two, three, four, five] = knot.more;
                    Knot { at: knot.at, value: one, more: [2.0 * two, 3.0 * three, 4.0 * four, 5.0 * five, 0.0] }
                };
                Self::Pieces { start: *start, value: *slope, slope: 0.0, knots: knots.iter().map(of).collect() }
            }
            Self::Waves { size, turn, from } => Self::Waves { size: size * turn, turn: *turn, from: from + std::f64::consts::FRAC_PI_2 },
            Self::Again { every, of, .. } => Self::Again { every: *every, climbs: 0.0, of: Box::new(of.slope()?) },
            Self::Grows { .. } | Self::Levels { .. } | Self::Shares { .. } => return None,
        })
    }

    /// The slope and the rest of a curve that is one line through nought.
    pub fn as_line(&self) -> Option<[f64; 2]> {
        match self {
            Self::Pieces { start, value, slope, knots } if *value == 0.0 && knots.is_empty() => Some([*slope, *start]),
            _ => None,
        }
    }

    /// The slope and the band of rest of a curve that [`Self::band`] or [`Self::line`] made.
    pub fn as_band(&self) -> Option<(f64, [f64; 2])> {
        match self {
            Self::Pieces { slope, knots, .. } if knots.len() == 2 => {
                let ends = [knots[0].at, knots[1].at];
                (*self == Self::band(*slope, ends)).then_some((*slope, ends))
            }
            _ => self.as_line().map(|[slope, rest]| (slope, [rest; 2])),
        }
    }

    /// The two numbers of a curve that [`Self::between`] made.
    pub fn as_between(&self) -> Option<[f64; 2]> {
        let Self::Pieces { knots, .. } = self else { return None };
        let [Knot { at: lo, .. }, Knot { at: hi, .. }] = knots[..] else { return None };
        (*self == Self::between([lo, hi])).then_some([lo, hi])
    }

    /// Whether every number of it is one.
    pub fn is_finite(&self) -> bool {
        match self {
            Self::Pieces { start, value, slope, knots } => {
                let is_whole = |knot: &Knot| knot.at.is_finite() && knot.value.is_finite() && knot.more.iter().all(|more| more.is_finite());
                [start, value, slope].into_iter().all(|number| number.is_finite()) && knots.iter().all(is_whole)
            }
            Self::Grows { size, over } | Self::Levels { size, over } => size.is_finite() && over.is_finite(),
            Self::Shares { size, from, slope } => [size, from, slope].into_iter().all(|number| number.is_finite()),
            Self::Waves { size, turn, from } => [size, turn, from].into_iter().all(|number| number.is_finite()),
            Self::Again { every, climbs, of } => *every > 0.0 && every.is_finite() && climbs.is_finite() && of.is_finite(),
        }
    }
}
