//! The sessions of a project as they stand below each other, by their numbers.
//!
//! Nothing here decides: `protocol/lineage.rs` says what stands inside what, and `session_under` where one stands whose
//! starter is gone.

use crate::protocol::{Kept, LinkEvent, Stands, WordsMeet, depth, heading, is_inside, links_mend, links_step, words_meet};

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
pub fn session_headings(family: Vec<Kin>, stand: Vec<Stands>) -> Vec<Stands> {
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

/// Whether a thread is open, and which one took its work over, by their numbers.
#[derive(Clone, Copy, Debug, PartialEq, Eq, uniffi::Record)]
pub struct Shelved {
    pub number: u32,
    pub is_resolved: bool,
    /// The number of the thread that took over. Only a resolved thread has one.
    pub replaced_by: Option<u32>,
}

/// What changes the switch of a thread, by its number.
#[derive(Clone, Copy, Debug, PartialEq, Eq, uniffi::Enum)]
pub enum ShelfEvent {
    Resolve { number: u32 },
    Replace { number: u32, by: u32 },
    Reopen { number: u32 },
    Forget { number: u32 },
}

/// What the person's words in a thread lead to.
#[derive(Clone, Copy, Debug, PartialEq, Eq, uniffi::Enum)]
pub enum WordsIn {
    GoOn,
    Reopen,
    /// Another thread took over: the person chooses between that one, by its number, and this one.
    Offer { other: u32 },
}

fn kept(all: &[Shelved]) -> Vec<Kept> {
    let place = |number: u32| all.iter().position(|one| one.number == number);
    all.iter()
        .map(|one| match (one.is_resolved, one.replaced_by) {
            (false, _) => Kept::Open,
            // A link to a thread that is not there is a link to nowhere, which `links_mend` takes away.
            (true, Some(by)) => Kept::Resolved { next: Some(place(by).unwrap_or(all.len())) },
            (true, None) => Kept::Resolved { next: None },
        })
        .collect()
}

fn shelved(all: &[Shelved], kept: &[Kept]) -> Vec<Shelved> {
    all.iter()
        .zip(kept)
        .filter(|(_, kept)| **kept != Kept::Gone)
        .map(|(one, kept)| match kept {
            Kept::Resolved { next } => Shelved { number: one.number, is_resolved: true, replaced_by: next.and_then(|next| all.get(next)).map(|next| next.number) },
            Kept::Open | Kept::Gone => Shelved { number: one.number, is_resolved: false, replaced_by: None },
        })
        .collect()
}

/// The switches and links as they are read from a file, put right: every link that is left leads to an open thread.
#[uniffi::export]
pub fn shelf_mended(all: Vec<Shelved>) -> Vec<Shelved> {
    let mut kept = kept(&all);
    links_mend(&mut kept);
    shelved(&all, &kept)
}

/// One change. Nothing changes when the event names a thread that is not there, or a replacement that is not open.
#[uniffi::export]
pub fn shelf_step(all: Vec<Shelved>, event: ShelfEvent) -> Vec<Shelved> {
    let place = |number: u32| all.iter().position(|one| one.number == number).unwrap_or(all.len());
    let event = match event {
        ShelfEvent::Resolve { number } => LinkEvent::Resolve { one: place(number) },
        ShelfEvent::Replace { number, by } => LinkEvent::Replace { one: place(number), by: place(by) },
        ShelfEvent::Reopen { number } => LinkEvent::Reopen { one: place(number) },
        ShelfEvent::Forget { number } => LinkEvent::Forget { one: place(number) },
    };
    let mut kept = kept(&all);
    links_mend(&mut kept);
    links_step(&mut kept, event);
    shelved(&all, &kept)
}

/// What happens when the person writes in the thread with this number.
#[uniffi::export]
pub fn words_in(all: Vec<Shelved>, number: u32) -> WordsIn {
    let mut kept = kept(&all);
    links_mend(&mut kept);
    let Some(place) = all.iter().position(|one| one.number == number) else { return WordsIn::GoOn };
    match words_meet(&kept, place) {
        WordsMeet::GoOn => WordsIn::GoOn,
        WordsMeet::Reopen => WordsIn::Reopen,
        WordsMeet::Offer { other } => WordsIn::Offer { other: all[other].number },
    }
}
