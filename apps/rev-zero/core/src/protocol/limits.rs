//! Whether a number from an analysis keeps to its limit.

/// Three answers and not two. A number that was worked out is only near the true one. When the limit lies between the
/// least and the most it can be, nobody can say, and the screen says that.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[cfg_attr(not(kani), derive(uniffi::Enum))]
pub enum Met {
    Yes,
    No,
    TooClose,
}

/// Which side of the limit is wanted.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[cfg_attr(not(kani), derive(uniffi::Enum))]
pub enum LimitSide {
    Above,
    Below,
}

/// `off` is how far the value can be from the true one, as a share of it: 0.05 is 5%. Without it nobody knows, and then
/// nothing is claimed.
#[cfg_attr(not(kani), uniffi::export)]
pub fn met(value: f64, off: Option<f64>, side: LimitSide, limit: f64) -> Met {
    let Some(off) = off.filter(|off| *off >= 0.0) else { return Met::TooClose };
    let (least, most) = reach(value, value.abs() * off);
    within(least, most, side, limit)
}

/// The answer when the true value is anywhere from `least` to `most`. What is no number is above and below nothing, so it
/// ends as too close.
#[cfg_attr(not(kani), uniffi::export)]
pub fn within(least: f64, most: f64, side: LimitSide, limit: f64) -> Met {
    match side {
        LimitSide::Below if most <= limit => Met::Yes,
        LimitSide::Above if least >= limit => Met::Yes,
        LimitSide::Below if least > limit => Met::No,
        LimitSide::Above if most < limit => Met::No,
        _ => Met::TooClose,
    }
}

/// The least and the most the true value can be, rounded outwards so that the rounding of a sum claims nothing.
pub fn reach(value: f64, by: f64) -> (f64, f64) {
    if by == 0.0 {
        return (value, value);
    }
    let by = by.next_up();
    ((value - by).next_down(), (value + by).next_up())
}
