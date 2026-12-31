//! Which parts answer to some words, best first.
//!
//! So far this has what one word counts. The words of a text and the order of the answers come with the search
//! (docs/decisions/warehouse.md, D722).
#![allow(dead_code)] // Until the first rule that uses it.

/// Where a part has a word.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum PartWordPlace {
    /// Its name, another name for it, its standard or its id.
    Name,
    /// The label of a choice, such as M4.
    Label,
    /// Its category, its maker or what one of its parameters is.
    About,
}

/// What a word of `letters` letters that was asked for counts, in half points. `whole` is whether the part has the word itself
/// and not only one that begins with it.
pub fn part_word_counts(place: PartWordPlace, whole: bool, letters: usize) -> u32 {
    let half = match place {
        PartWordPlace::Name => 3,
        PartWordPlace::Label => 2,
        PartWordPlace::About => 1,
    };
    match (whole, letters) {
        (true, _) => 2 * half,
        (false, 3..) => half,
        (false, _) => 0,
    }
}
