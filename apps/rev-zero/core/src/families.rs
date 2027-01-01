//! The sessions of a project as they stand below each other, by their numbers.
//!
//! Nothing here decides: `protocol/lineage.rs` says what stands inside what, and `session_under` where one stands whose
//! starter is gone.

use crate::protocol::{Numbered, ShelfEvent, Shelved, ThreadStands, WordsMeet, depth, heading, is_inside, shelf_mend, shelf_step, thread_named, words_meet};

/// A session and the one that started it. `0` is the project's own conversation.
#[derive(Clone, Copy, Debug, PartialEq, Eq, uniffi::Record)]
pub struct Kin {
    pub number: u32,
    pub starter: u32,
}

/// The place of each one's starter. Below the project's own conversation there is none, nor where the starter is gone.
fn starters(family: &[Kin]) -> Vec<Option<usize>> {
    family.iter().map(|one| if one.starter == 0 { None } else { family.iter().position(|other| other.number == one.starter) }).collect()
}

/// Under which heading each session is found, in the order of `family`.
#[uniffi::export]
pub fn session_headings(family: Vec<Kin>, stand: Vec<ThreadStands>) -> Vec<ThreadStands> {
    let starters = starters(&family);
    if stand.len() != family.len() {
        return stand;
    }
    (0..family.len()).map(|place| heading(&starters, &stand, place)).collect()
}

/// The sessions that stand inside another one, by their places.
#[uniffi::export]
pub fn sessions_inside(family: Vec<Kin>, of: u32) -> Vec<u32> {
    let starters = starters(&family);
    let Some(of) = family.iter().position(|one| one.number == of) else { return vec![] };
    (0..family.len()).filter(|&place| is_inside(&starters, place, of)).map(|place| place as u32).collect()
}

/// From the topmost session down to this one, by their places.
#[uniffi::export]
pub fn session_path(family: Vec<Kin>, to: u32) -> Vec<u32> {
    let starters = starters(&family);
    let Some(to) = family.iter().position(|one| one.number == to) else { return vec![] };
    let mut path = vec![to];
    for _ in 0..depth(&starters, to) {
        match path.last().and_then(|&place| starters[place]) {
            Some(above) if !path.contains(&above) => path.push(above),
            _ => break,
        }
    }
    path.into_iter().rev().map(|place| place as u32).collect()
}

/// The switches and links as they are read from a file, put right: every link that is left leads to an open thread.
#[uniffi::export]
pub fn shelf_mended(mut all: Vec<Shelved>) -> Vec<Shelved> {
    shelf_mend(&mut all);
    all
}

/// The switches and links after one change, and whether anything was done.
#[derive(Clone, Debug, PartialEq, Eq, uniffi::Record)]
pub struct ShelfStep {
    pub all: Vec<Shelved>,
    /// False when the event named a thread that is not there, a replacement that is not open, or a thread that has a
    /// replacement already. The tool that asked is told so.
    pub is_done: bool,
}

/// One change, by the first numbers of the threads.
#[uniffi::export]
pub fn shelf_changed(mut all: Vec<Shelved>, event: ShelfEvent) -> ShelfStep {
    shelf_mend(&mut all);
    let is_done = shelf_step(&mut all, event);
    // A record that was forgotten is gone from the list.
    all.retain(|one| one.number != 0);
    ShelfStep { all, is_done }
}

/// What happens when the person writes in the thread with this number.
#[uniffi::export]
pub fn words_in(mut all: Vec<Shelved>, number: u32) -> WordsMeet {
    shelf_mend(&mut all);
    words_meet(&all, number)
}

/// A thread's numbers as the app keeps them: the one it has in the tree now, and those it had before, the first first.
#[derive(Clone, Debug, PartialEq, Eq, uniffi::Record)]
pub struct ThreadNumbers {
    /// Zero while it has no seat.
    pub now: u32,
    pub former: Vec<u32>,
}

/// The number that a thread is shown with, named by and linked by: its first, for good.
#[uniffi::export]
pub fn thread_number(numbers: ThreadNumbers) -> u32 {
    numbers.former.first().copied().unwrap_or(numbers.now)
}

/// The place, in the list, of the thread that a number names: by its first number, then by the one it has in the tree
/// now, then by any it had in between, which an older app showed.
#[uniffi::export]
pub fn thread_place(all: Vec<ThreadNumbers>, number: u32) -> Option<u32> {
    let numbered: Vec<Numbered> = all.iter().map(|one| Numbered { first: thread_number(one.clone()), now: one.now }).collect();
    let place = thread_named(&numbered, number).or_else(|| if number == 0 { None } else { all.iter().position(|one| one.former.contains(&number)) });
    place.map(|place| place as u32)
}
