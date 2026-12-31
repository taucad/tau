//! What may be said of a part under load. The numbers come from an analysis that can be off, and what is said has to be
//! true for every number that it could be instead.

use super::StudyMet;

/// Just what the material takes. How hard a part is stressed is counted in such small shares, about a millionth each. It
/// is a power of two, so that nothing has to be divided.
pub const STRENGTH_ALL: u32 = 1 << 20;

/// How many cubes thick a part is that is held on two sides, when `most` of the size that there is room for fit into it.
/// An even number, so that a grid of cubes twice as wide shows it as thick, or one. `None` when not even one fits.
pub fn cubes_across(most: u32) -> Option<u32> {
    match most {
        0 => None,
        1 => Some(1),
        _ => Some(most - most % 2),
    }
}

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

/// The hardest place of a part, as it was read. Everything that bears on what may be said of it.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[cfg_attr(kani, derive(kani::Arbitrary))]
pub struct StrengthSeen {
    /// How hard it is stressed, in shares of what the material takes.
    pub hard: u32,
    /// By how many shares of itself that can be off. `None` when nobody can say.
    pub off: Option<u32>,
    /// It is read beside a sharp inner corner, where the stress on paper has no end.
    pub is_corner: bool,
    /// The material stays bent before it breaks, which evens out the stress at such a corner.
    pub bends_first: bool,
    /// What gives way first is what holds two layers or two fibres together. That never bends first.
    pub parts: bool,
    /// Somewhere the part is pressed harder than anybody has said that the material takes.
    pub is_crushed: bool,
}

/// Whether it is known how far off the number can be.
pub fn strength_off(seen: StrengthSeen) -> Option<u32> {
    let is_forgiving = !seen.is_corner || (seen.bends_first && !seen.parts);
    seen.off.filter(|_| is_forgiving && !seen.is_crushed)
}

/// What may be said of the part.
pub fn strength_verdict(seen: StrengthSeen) -> StrengthState {
    let off = strength_off(seen);
    let (least, most) = strength_range(seen.hard, off.unwrap_or(0));
    strength_state(least, off.map(|_| most))
}

/// Whether a part takes its load, for somebody who named no limit. `is_bound` says that the sums behind the number were
/// checked, or that what they leave is known to be small.
pub fn strength_met(state: Option<StrengthState>, is_bound: bool) -> StudyMet {
    match state {
        Some(StrengthState::Under) if is_bound => StudyMet::Yes,
        Some(StrengthState::Over) => StudyMet::No,
        _ => StudyMet::TooClose,
    }
}

/// No solve is asked for less than this share of its load. Rounding leaves about as much.
pub const STRENGTH_LEAST: f64 = 1e-11;

/// What to ask of the next solve when the last one was asked for `ask` and its error is still too large. `less` is the share of
/// that which should do, and is taken down to the next step of four times less, a thousandth at most. `None` when there is
/// nothing more to be had, so a study always ends.
pub fn strength_again(ask: f64, less: f64) -> Option<f64> {
    if !(ask > STRENGTH_LEAST) {
        return None;
    }
    let next = if less >= 0.25 {
        ask * 0.25
    } else if less >= 0.0625 {
        ask * 0.0625
    } else if less >= 0.015625 {
        ask * 0.015625
    } else {
        ask * 0.0009765625
    };
    Some(if next > STRENGTH_LEAST { next } else { STRENGTH_LEAST })
}

/// How far off a stress from warmth can be, where the strength of a part that hot is known. `keeps` is how warm its material may
/// get for the table to be true of it.
pub fn strength_warm(hottest: f64, keeps: f64, off: Option<f64>) -> Option<f64> {
    off.filter(|_| hottest <= keeps)
}

/// Which of several ways to give way is nearest, and how near, from what each has reached. A way that the table knows nothing
/// of is `None`. What cannot be counted counts as more than anything, so that it is never taken for little.
pub fn strength_first<const N: usize>(reached: [Option<f64>; N]) -> Option<(usize, f64)> {
    let mut first: Option<(usize, f64)> = None;
    let mut at = 0;
    while at < N {
        if let Some(hard) = reached[at] {
            let hard = if hard.is_nan() { f64::INFINITY } else { hard };
            if first.is_none_or(|(_, most)| hard > most) {
                first = Some((at, hard));
            }
        }
        at += 1;
    }
    first
}

/// Whether a press is harder than anybody has said that the material takes. What breaks without bending first takes more when
/// it is pressed than when it is pulled, but the table does not say how much.
pub fn strength_crushed(bends_first: bool, breaks: Option<f64>, press: f64) -> bool {
    !bends_first && breaks.is_some_and(|breaks| !(press <= breaks))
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
