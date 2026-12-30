//! Whether two kernels that built the same model made the same thing.
//!
//! Each says what the volume of every part is. Two kernels that share no code and agree on it are unlikely to be wrong in
//! the same way. They never agree to the last digit, since both work a curved volume out in steps, so a small difference
//! counts as none.

/// What the two say about one part, or about a whole model.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[cfg_attr(not(kani), derive(uniffi::Enum))]
pub enum Agreement {
    Same,
    Different,
    /// One of them gave no volume that a thing can have.
    NotKnown,
}

/// How far apart two volumes may be, as one part in this many of the larger one: 0.05%. A gear that both kernels make right
/// can be 0.02% apart, and so can two ways in which OpenCascade alone works out its volume.
pub(crate) const FINE: u128 = 2_000;

/// Volumes are whole millionths of a mm³ here, so that comparing them is exact.
const STEPS: f64 = 1e6;

/// `None` for what cannot be the volume of a thing: nothing, less than nothing, no number, or more than a cube of ten metres.
pub(crate) fn steps(volume: f64) -> Option<u64> {
    // NaN is in no range.
    if volume > 0.0 && volume <= 1e12 { Some((volume * STEPS) as u64).filter(|steps| *steps > 0) } else { None }
}

pub(crate) const fn compare(first: Option<u64>, second: Option<u64>) -> Agreement {
    let (Some(first), Some(second)) = (first, second) else { return Agreement::NotKnown };
    let larger = if first > second { first } else { second };
    if first.abs_diff(second) as u128 * FINE <= larger as u128 { Agreement::Same } else { Agreement::Different }
}

/// What the two say about one part, by its volumes in mm³.
#[must_use]
pub fn agreement(first: f64, second: f64) -> Agreement {
    compare(steps(first), steps(second))
}

/// The whole model. It is the same only if every part is, and one part that differs is enough for it to differ.
#[must_use]
pub fn together(parts: &[Agreement]) -> Agreement {
    let mut whole = if parts.is_empty() { Agreement::NotKnown } else { Agreement::Same };
    let mut at = 0;
    while at < parts.len() {
        whole = match (whole, parts[at]) {
            (Agreement::Different, _) | (_, Agreement::Different) => Agreement::Different,
            (Agreement::NotKnown, _) | (_, Agreement::NotKnown) => Agreement::NotKnown,
            (Agreement::Same, Agreement::Same) => Agreement::Same,
        };
        at += 1;
    }
    whole
}
