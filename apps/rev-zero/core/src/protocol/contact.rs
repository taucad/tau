//! When two parts touch, told from triangles that are only near their true surfaces.
//!
//! Lengths are whole nanometres, so every sum is exact.

use super::{Design, design_is_judged};

/// Parts this near count as one body. A gap made on purpose is wider.
pub const TOUCHING: u64 = 50_000;

/// What two triangles say about the surfaces they stand for.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Nearness {
    /// The surfaces come no nearer than this here, and that is more than nothing.
    Apart,
    /// They are within [`TOUCHING`], wherever they are in the reach of their triangles.
    Touching,
    /// It takes finer triangles to say.
    Unsure,
}

/// `gap` is the distance between the triangles, and `strays` how far each may be from its surface.
pub fn nearness(gap: u64, strays: [u64; 2]) -> Nearness {
    let stray = strays[0].saturating_add(strays[1]);
    if gap.saturating_add(stray) <= TOUCHING {
        Nearness::Touching
    } else if gap > stray {
        Nearness::Apart
    } else {
        Nearness::Unsure
    }
}

/// Triangles further apart than this need no look: they are [`Nearness::Apart`]. `strays` are the largest of each side.
pub fn near_reach(strays: [u64; 2]) -> u64 {
    strays[0].saturating_add(strays[1]).max(TOUCHING)
}

/// How near finer triangles have to follow a surface so that nothing stays unsure.
pub const SURE: u64 = TOUCHING / 4 - 1;

/// How many pairs of triangles one check may look at, a few seconds' worth on a phone. What is left over is said to be
/// unchecked.
pub const MOST_LOOKS: u64 = 60_000_000;

/// Takes `wanted` looks from what is left, all or none.
pub fn spend(left: u64, wanted: u64) -> Option<u64> {
    left.checked_sub(wanted)
}

/// Parts up to which joining them for a check takes no longer than people wait anyway.
pub const JOINED_AT_ONCE: u32 = 8;

/// Whether a check joins all parts into one surface, which only the questions about making it need. It takes many times as
/// long as looking at the parts, so a model of many parts gets it once, before the work ends, and never for each change.
#[cfg_attr(not(kani), uniffi::export)]
pub fn needs_joined_check(design: Design, parts: u32, is_last: bool) -> bool {
    design_is_judged(design) && (parts <= JOINED_AT_ONCE || is_last)
}
