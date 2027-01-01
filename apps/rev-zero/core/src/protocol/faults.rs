//! A circuit with one thing wrong: what counts as one fault, whether it can change anything, and how a limit stands over all of
//! them.
//!
//! The rules here are proved in `proofs/src/faults.rs`. `electronics/faults.rs` makes the versions and asks each.

use super::{LimitSide, StudyMet};

/// Millimetres from hole to hole of a breadboard, with what a drawing may be off.
pub const PITCH: f64 = 2.54;
const SLACK: f64 = 0.1;

/// Whether two holes are next to each other, so that a drop of solder, a bent leg or a loose strand can join them. One that lies
/// across a corner is further.
pub fn is_beside(one: [f64; 3], other: [f64; 3]) -> bool {
    let apart = [one[0] - other[0], one[1] - other[1], one[2] - other[2]];
    let square = apart[0] * apart[0] + apart[1] * apart[1] + apart[2] * apart[2];
    square <= (PITCH + SLACK) * (PITCH + SLACK)
}

/// Whether two lists put the same things together, whatever their sets are called. Only the places that count are compared.
pub fn is_as_before(before: &[u32], after: &[u32], counts: impl Fn(usize) -> bool) -> bool {
    let all = before.len().min(after.len());
    // To which set of the other list each set went, both ways.
    let sets = |list: &[u32]| list.iter().map(|set| *set as usize + 1).max().unwrap_or(0);
    let (mut there, mut back) = (vec![None; sets(before)], vec![None; sets(after)]);
    for at in 0..all {
        if !counts(at) {
            continue;
        }
        let (one, other) = (before[at], after[at]);
        if *there[one as usize].get_or_insert(other) != other || *back[other as usize].get_or_insert(one) != one {
            return false;
        }
    }
    before.len() == after.len()
}

/// How one limit stands with one thing wrong.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Stood {
    pub met: StudyMet,
    /// The number that is held against the limit. Nothing where nothing holds what is asked about.
    pub got: Option<f64>,
}

/// How a limit stands that no number is held against. Where nothing holds what it is about, or nothing is joined to it, there are no
/// volts: fewer than every limit that they have to be above. Of a limit that they have to be below nothing can be said.
pub fn without_number(is_loose: bool, side: LimitSide) -> StudyMet {
    if is_loose && side == LimitSide::Above { StudyMet::No } else { StudyMet::TooClose }
}

/// Whether the first is worse: a limit that is broken before one that nobody can tell, no volts at all before too few, and then
/// whichever is further beyond the limit.
pub fn is_worse(one: Stood, other: Stood, side: LimitSide) -> bool {
    let rank = |stood: Stood| match stood.met {
        StudyMet::No => 2u8,
        StudyMet::TooClose => 1,
        StudyMet::Yes => 0,
    };
    if rank(one) != rank(other) {
        return rank(one) > rank(other);
    }
    match (one.got, other.got) {
        (None, Some(_)) => true,
        (Some(one), Some(other)) => match side {
            LimitSide::Above => one < other,
            LimitSide::Below => one > other,
        },
        (_, None) => false,
    }
}

/// How a limit stands over every version, the one without a fault among them.
pub fn over_all(all: &[Stood]) -> StudyMet {
    let mut met = if all.is_empty() { StudyMet::TooClose } else { StudyMet::Yes };
    let mut at = 0;
    while at < all.len() {
        met = match (met, all[at].met) {
            (StudyMet::No, _) | (_, StudyMet::No) => StudyMet::No,
            (StudyMet::TooClose, _) | (_, StudyMet::TooClose) => StudyMet::TooClose,
            _ => StudyMet::Yes,
        };
        at += 1;
    }
    met
}
