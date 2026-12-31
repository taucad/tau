//! The sessions of a project as they stand below each other, by their numbers.
//!
//! Nothing here decides: `protocol/lineage.rs` says what stands inside what, and `session_under` where one stands whose
//! starter is gone.

use crate::protocol::{SessionMark, depth, heading, is_inside};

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
pub fn session_headings(family: Vec<Kin>, marks: Vec<SessionMark>) -> Vec<SessionMark> {
    let starters = starters(&family);
    if marks.len() != family.len() {
        return marks;
    }
    (0..family.len()).map(|place| heading(&starters, &marks, place)).collect()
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
