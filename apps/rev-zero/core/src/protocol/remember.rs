//! What a write to the project memory does, which entries every agent hears of, and what a reading of it gives.
//!
//! A write that has words in it is always saved: there is no answer that refuses one for its length, its title or for want
//! of room, and none that lets go of another entry to make room (D577). What costs is only what goes into a request, so
//! that is what has a limit. Everything else is on the disk and can be asked for.

/// How many entries every request names.
pub const MOST_TOLD: u32 = 32;

/// How many characters one reading gives in full. An entry that is asked for by its title comes in full whatever it takes.
pub const MOST_LETTERS: u32 = 24_000;

/// The text that came with a write.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[cfg_attr(not(kani), derive(uniffi::Enum))]
#[cfg_attr(kani, derive(kani::Arbitrary))]
pub enum SaidText {
    /// There was none, as when an answer was cut short. That is no wish to take anything away.
    Missing,
    /// It was given, and is empty.
    Empty,
    Words,
}

/// What becomes of the entries. Those it does not name stay as they are.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[cfg_attr(not(kani), derive(uniffi::Enum))]
pub enum Remembering {
    /// The new one goes behind the last.
    Adds,
    /// The one at this place goes, and the new one, which has its title, goes behind the last.
    Replaces { place: u32 },
    TakesAway { place: u32 },
    /// There was nothing to save and nothing to take away.
    Nothing,
}

/// `same` is the place of the entry that has the title, among `count`.
#[cfg_attr(not(kani), uniffi::export)]
pub fn remember(count: u32, same: Option<u32>, text: SaidText) -> Remembering {
    match (text, same.filter(|place| *place < count)) {
        (SaidText::Words, None) => Remembering::Adds,
        (SaidText::Words, Some(place)) => Remembering::Replaces { place },
        (SaidText::Empty, Some(place)) => Remembering::TakesAway { place },
        (SaidText::Empty, None) | (SaidText::Missing, _) => Remembering::Nothing,
    }
}

/// Where an entry stands when they are told: the pinned ones first, and the newest first among each kind. `newer` counts the
/// newer entries of its own kind, and `pinned` all that are pinned.
pub fn memory_rank(is_pinned: bool, newer: u32, pinned: u32) -> u32 {
    if is_pinned { newer } else { pinned.saturating_add(newer) }
}

/// Whether every request names it. The others are counted there, and a reading names them.
#[cfg_attr(not(kani), uniffi::export)]
pub fn is_told(is_pinned: bool, newer: u32, pinned: u32) -> bool {
    memory_rank(is_pinned, newer, pinned) < MOST_TOLD
}

/// Whether a reading gives an entry in full, after others that took `used` characters. Otherwise it gives its title, with
/// which it can be asked for: then `is_asked`, and it always comes.
#[cfg_attr(not(kani), uniffi::export)]
pub fn reads_in_full(is_asked: bool, used: u32, length: u32) -> bool {
    is_asked || used.checked_add(length).is_some_and(|all| all <= MOST_LETTERS)
}
