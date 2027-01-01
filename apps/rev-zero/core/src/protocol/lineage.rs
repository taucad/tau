//! Sessions below the one that started them: which stand inside another, whether anything there goes on, and under which
//! heading a session is found.
//!
//! `starters` has, for each session, the place of the one that started it in the same list. One without stands directly
//! below the project's own conversation. Records from a file could go round in a circle, and everything here ends all the
//! same.

use crate::protocol::{ThreadStands, status_group};

/// Whether `inner` was started by `outer`, or by one that stands inside it.
pub fn is_inside(starters: &[Option<usize>], inner: usize, outer: usize) -> bool {
    let mut at = inner;
    for _ in 0..starters.len() {
        match starters.get(at).copied().flatten() {
            Some(above) if above == outer => return inner != outer,
            Some(above) => at = above,
            None => return false,
        }
    }
    false
}

/// How many stand above a session.
pub fn depth(starters: &[Option<usize>], of: usize) -> usize {
    let mut at = of;
    for count in 0..starters.len() {
        match starters.get(at).copied().flatten() {
            Some(above) if above != of => at = above,
            _ => return count,
        }
    }
    starters.len()
}

/// Under which heading a session is found: how it stands itself, or how work inside it stands that goes on or needs the
/// person, however deep that is and whatever else is beside it.
pub fn heading(starters: &[Option<usize>], stand: &[ThreadStands], of: usize) -> ThreadStands {
    let mut group = stand[of];
    for (place, inside) in stand.iter().enumerate() {
        if is_inside(starters, place, of) {
            group = status_group(group, *inside);
        }
    }
    group
}
