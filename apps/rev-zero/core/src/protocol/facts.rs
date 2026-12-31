//! What can be told of a formula without its numbers: which units go together, whether it goes evenly with a value, and
//! where a rule lets that value end. `facts.rs` walks through the formulas of a model and asks here at each step.

use super::units::{ModelUnit, Quantity};

/// Powers of length, angle, mass, time, force and temperature, twice over, so that a square root has one too.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Powers(pub [i8; 6]);

impl Powers {
    /// Those of a plain number.
    pub const NONE: Self = Self([0; 6]);

    pub fn of(unit: ModelUnit) -> Self {
        Self(match unit.quantity() {
            Quantity::Length => [2, 0, 0, 0, 0, 0],
            Quantity::Area => [4, 0, 0, 0, 0, 0],
            Quantity::Volume => [6, 0, 0, 0, 0, 0],
            Quantity::Angle => [0, 2, 0, 0, 0, 0],
            Quantity::Mass => [0, 0, 2, 0, 0, 0],
            Quantity::Time => [0, 0, 0, 2, 0, 0],
            Quantity::Force => [0, 0, 0, 0, 2, 0],
            Quantity::Pressure => [-4, 0, 0, 0, 2, 0],
            Quantity::Temperature => [0, 0, 0, 0, 0, 2],
            Quantity::Count | Quantity::Ratio => [0; 6],
        })
    }

    /// The unit a model counts these in, if it has a name.
    pub fn unit(self) -> Option<ModelUnit> {
        use ModelUnit::*;
        [Millimetre, SquareMillimetre, CubicMillimetre, Degree, Gram, Second, Newton, Megapascal, Celsius].into_iter().find(|unit| Self::of(*unit) == self)
    }

    /// `None` where a power outgrows its number. Then nothing is said of the units.
    fn each(self, with: impl Fn(usize, i8) -> Option<i8>) -> Option<Self> {
        let mut all = self.0;
        for (at, power) in all.iter_mut().enumerate() {
            *power = with(at, *power)?;
        }
        Some(Self(all))
    }

    pub fn times(self, other: Self) -> Option<Self> {
        self.each(|at, power| power.checked_add(other.0[at]))
    }

    pub fn over(self, other: Self) -> Option<Self> {
        self.each(|at, power| power.checked_sub(other.0[at]))
    }

    /// Raised to `n / d`, so to 1.5 with 3 and 2. `None` when that has no unit.
    pub fn raised(self, n: i8, d: i8) -> Option<Self> {
        self.each(|_, power| {
            let all = i16::from(power) * i16::from(n);
            if d > 0 && all % i16::from(d) == 0 { i8::try_from(all / i16::from(d)).ok() } else { None }
        })
    }
}

/// Whether a term goes up or down evenly with a value: nothing of it, evenly, or neither.
#[derive(Clone, Copy, Debug, PartialEq, Eq, PartialOrd, Ord)]
pub enum Follows {
    Not,
    Evenly,
    Otherwise,
}

impl Follows {
    /// Of a sum or a difference.
    pub fn plus(self, other: Self) -> Self {
        if self > other { self } else { other }
    }

    pub fn times(self, other: Self) -> Self {
        match (self, other) {
            (Self::Not, one) | (one, Self::Not) => one,
            _ => Self::Otherwise,
        }
    }

    pub fn over(self, other: Self) -> Self {
        if other == Self::Not { self } else { Self::Otherwise }
    }
}

/// Where a value has to end for a term that goes evenly with it to stay under nothing, or over it: whether that is the most
/// of the value, and the place. `none` and `one` are the term where the value is 0 and 1. `None` when the value moves
/// nothing.
pub fn end(none: f64, one: f64, is_under: bool) -> Option<(bool, f64)> {
    let slope = one - none;
    if slope == 0.0 {
        return None;
    }
    let at = -none / slope;
    at.is_finite().then_some(((slope > 0.0) == is_under, at))
}

/// The first of `count` values that follows none of the others, so that it can be worked out now. `None` when each of them
/// waits for another, which is a circle.
pub fn ready(count: usize, follows: impl Fn(usize, usize) -> bool) -> Option<usize> {
    (0..count).find(|one| !(0..count).any(|other| follows(*one, other)))
}
