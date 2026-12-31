//! What may be said of a whole study: whether the model keeps what was asked of it.
//!
//! The assistant reads one sentence first, and it changes the model or says that it is done by it. "It keeps every limit" is
//! the sentence that must never be wrong: not for a number that nobody can place, not for one that is missing, and not
//! because many good ones hide a bad one.

use super::StudyMet;

/// What came of all limits together.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[cfg_attr(not(kani), derive(uniffi::Enum))]
pub enum StudyEnd {
    /// Nobody said what the answer should be.
    NoLimit,
    /// Every limit is kept.
    Kept,
    /// At least one is not, whatever the others are.
    Broken,
    /// None is known to be broken, and of at least one nobody can say.
    Unknown,
}

/// One limit more, on one number. `None` for a limit on something that the answer has no number for.
pub fn study_end_step(end: StudyEnd, met: Option<StudyMet>) -> StudyEnd {
    match (end, met) {
        (StudyEnd::Broken, _) | (_, Some(StudyMet::No)) => StudyEnd::Broken,
        (StudyEnd::Unknown, _) | (_, None | Some(StudyMet::TooClose)) => StudyEnd::Unknown,
        (StudyEnd::NoLimit | StudyEnd::Kept, Some(StudyMet::Yes)) => StudyEnd::Kept,
    }
}

/// The same for a limit that nobody gave and that holds all the same: a part must not give way under its load. It can take
/// "kept" back. That it is kept is no answer to a question that was not asked, so then it changes nothing.
pub fn study_end_own(end: StudyEnd, met: StudyMet) -> StudyEnd {
    match (end, met) {
        (_, StudyMet::No) => StudyEnd::Broken,
        (StudyEnd::Kept, StudyMet::TooClose) => StudyEnd::Unknown,
        _ => end,
    }
}

/// The engine judges its own numbers too, and may know that a limit is broken where nobody can bound the number from outside.
/// Its "no" is taken then. Its "yes" never is.
pub fn study_heard(own: StudyMet, engine: Option<StudyMet>) -> StudyMet {
    if own == StudyMet::TooClose && engine == Some(StudyMet::No) { StudyMet::No } else { own }
}

/// Seconds after which a question is given up. Nobody waits longer for one answer.
pub const STUDY_PATIENCE: u64 = 90;

/// Which field the picture beside the answer shows, by its place. The one of a limit that is broken comes first, because
/// that is what has to be mended, then one that nobody can place, and then the first.
pub fn study_shown(broken: Option<u32>, unsure: Option<u32>, fields: u32) -> Option<u32> {
    let there = |field: &u32| *field < fields;
    broken.filter(there).or(unsure.filter(there)).or((fields > 0).then_some(0))
}
