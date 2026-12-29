//! What may be said of a part under load. The numbers come from an analysis that can be off, and what is said has to be
//! true for every number that it could be instead.

/// Just what the material takes. How hard a part is stressed is counted in such small shares, about a millionth each. It
/// is a power of two, so that nothing has to be divided.
pub const STRENGTH_ALL: u32 = 1 << 20;

/// How the hardest place of a part compares with what its material takes. No case says that a part is safe.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[cfg_attr(not(kani), derive(uniffi::Enum))]
pub enum StrengthState {
    /// Under what the material takes, also if the number is as far off as it can be.
    Under,
    /// Over it, also then.
    Over,
    /// The two are closer than the number is good.
    TooClose,
    /// The number still grew when it was looked at last, so it says at most that the part is over.
    Unknown,
}

/// The least and the most that the true number can be. `hard` is how hard the place is stressed, in shares of what the
/// material takes, and `off` by how many such shares of itself it can be off.
pub fn strength_range(hard: u32, off: u32) -> (u64, u64) {
    let away = u64::from(hard) * u64::from(off) / u64::from(STRENGTH_ALL) + 1;
    (u64::from(hard).saturating_sub(away), u64::from(hard) + away)
}

/// What is true for every number between `least` and `most`. `most` is `None` when nobody knows how far the number would go
/// on growing.
pub fn strength_state(least: u64, most: Option<u64>) -> StrengthState {
    let all = u64::from(STRENGTH_ALL);
    if least > all {
        StrengthState::Over
    } else {
        match most {
            None => StrengthState::Unknown,
            Some(most) if most < all => StrengthState::Under,
            Some(_) => StrengthState::TooClose,
        }
    }
}

/// Between which two trials with a swinging load a stress lies.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum StrengthLasts {
    /// Nobody has tried this material.
    Unknown,
    /// Harder than the hardest trial, so it breaks before that one did.
    Fewer,
    /// No harder than the gentlest trial, so it lasts at least as long as that one did. More is not known.
    AtLeast,
    /// Harder than the trial after this one, and no harder than this one.
    After(usize),
}

/// `trials` are the stresses that were tried, from the hardest to the gentlest.
pub fn strength_lasts(stress: f64, trials: &[f64]) -> StrengthLasts {
    let (Some(first), Some(last)) = (trials.first(), trials.last()) else { return StrengthLasts::Unknown };
    if stress.is_nan() || stress > *first {
        return StrengthLasts::Fewer;
    }
    if stress <= *last {
        return StrengthLasts::AtLeast;
    }
    let mut at = 0;
    while at + 1 < trials.len() && stress <= trials[at + 1] {
        at += 1;
    }
    StrengthLasts::After(at)
}
