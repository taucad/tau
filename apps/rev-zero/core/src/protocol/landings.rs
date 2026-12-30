//! Who may write in a view that others change too. Every landing has a number, and what it changed goes by that number.

use super::{Written, change_lands};

/// How many of the last versions are known by their landing.
pub const LANDINGS_KNOWN: usize = 64;

/// The number of a landing after `last`. `None` when there are no numbers left: a number that comes twice would let somebody
/// write over what they never read.
pub fn landing_next(last: u64) -> Option<u64> {
    last.checked_add(1)
}

/// How many of the oldest are forgotten when one more comes to `known` of them.
pub fn landings_forgotten(known: usize) -> usize {
    known.saturating_add(1).saturating_sub(LANDINGS_KNOWN)
}

/// Whether somebody can write things: `seen` and `now` say which landing last changed each, when they read it and at present.
/// `None` is a thing that nobody has written.
pub fn landing_takes(things: &[(Option<u64>, Option<u64>)]) -> bool {
    let mut index = 0;
    while index < things.len() {
        let (seen, now) = things[index];
        if !change_lands(&[Written { base: number(seen), current: number(now) }]) {
            return false;
        }
        index += 1;
    }
    true
}

/// What an agent goes by for one thing after the app was closed and opened. Landings are counted anew then, so what is kept is
/// the stamp of what it had read there, and nothing for what was not there. `stamp` is that of what is there at present and
/// `now` the landing that it goes by. As long as the two are the same it has read it, and otherwise it goes by a landing
/// that this is not.
#[cfg_attr(not(kani), uniffi::export)]
pub fn landing_seen_again(kept: Option<u64>, stamp: Option<u64>, now: Option<u64>) -> Option<u64> {
    match (kept, stamp) {
        (None, None) => now,
        (Some(kept), Some(stamp)) if kept == stamp => now,
        _ => Some(number(now) ^ 1),
    }
}

/// Landings count from 1.
fn number(landing: Option<u64>) -> u64 {
    match landing {
        Some(number) => number,
        None => 0,
    }
}
