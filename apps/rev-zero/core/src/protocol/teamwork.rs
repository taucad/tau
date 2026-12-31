//! What the app does beside the tree of agents, from what it says: when the person hears of work they did not ask for, who
//! is asked for words, who makes room, and how long is waited before a model is asked again.

use super::{Closing, Outcome, Phase};

/// Whether an agent has nothing in hand by itself: its seat is empty, it rests, or it waits for one that it started.
#[cfg_attr(not(kani), uniffi::export)]
pub fn is_quiet(phase: Phase) -> bool {
    matches!(phase, Phase::Free | Phase::Resting | Phase::Waiting)
}

/// What becomes of a turn of the coordinator that nobody waits for.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[cfg_attr(not(kani), derive(uniffi::Enum))]
pub enum Waking {
    /// Nothing new begins.
    Nothing,
    /// It only reads what the person has seen already, beside their conversation.
    Aside,
    /// The person is shown what it says.
    ToPerson,
}

/// `is_attended`: somebody waits for it already. `was_asked`: they wrote just now, so they will. `was_quiet` and `is_quiet`:
/// before and after this step. `is_aside`: it reads copies, and says nothing. `has_news`: a report came. `is_news_aside`: that
/// report is of something the person has seen already.
#[cfg_attr(not(kani), uniffi::export)]
pub fn coordinator_wakes(
    is_attended: bool,
    was_asked: bool,
    was_quiet: bool,
    is_quiet: bool,
    is_aside: bool,
    has_news: bool,
    is_news_aside: bool,
) -> Waking {
    // A report of real work came while it read a copy: what it says next is for the person.
    let interrupts = is_aside && has_news && !is_news_aside;
    if is_attended || was_asked || is_quiet || !(was_quiet || interrupts) {
        Waking::Nothing
    } else if is_news_aside {
        Waking::Aside
    } else {
        Waking::ToPerson
    }
}

/// Whether the model of an agent whose turn is about to end is asked for words first. Not when more has arrived, which it
/// reads anyway, and not for what the coordinator reads beside its work or while nobody waits.
#[cfg_attr(not(kani), uniffi::export)]
pub fn is_asked_for_words(closing: Closing, has_arrived: bool, is_main: bool, is_attended: bool, is_aside: bool) -> bool {
    closing == Closing::Asks && !has_arrived && (!is_main || is_attended && !is_aside)
}

/// What comes before the coordinator's model is asked, when it has put a question to the person.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[cfg_attr(not(kani), derive(uniffi::Enum))]
pub enum BeforeAsking {
    Ask,
    /// Its turn is over with the question.
    End,
    /// Something came before the person saw the question. It is taken back, and the model is told.
    Withdraw,
}

/// `has_fault`: the last check found something. That is still put right, whatever was asked.
#[cfg_attr(not(kani), uniffi::export)]
pub fn before_asking(has_question: bool, has_arrived: bool, has_fault: bool) -> BeforeAsking {
    match (has_question, has_arrived, has_fault) {
        (true, true, _) => BeforeAsking::Withdraw,
        (true, false, false) => BeforeAsking::End,
        _ => BeforeAsking::Ask,
    }
}

/// Whether a thread may leave its seat to another agent: it rests, asked nothing that is open, and nobody works for it.
#[cfg_attr(not(kani), uniffi::export)]
pub fn may_make_room(is_thread: bool, phase: Phase, outcome: Outcome, has_others_at_work: bool) -> bool {
    is_thread && phase == Phase::Resting && outcome != Outcome::Asked && !has_others_at_work
}

/// Seconds until a model that did not answer is asked again. `tries` counts those that failed.
#[cfg_attr(not(kani), uniffi::export)]
pub fn seconds_until_retry(tries: u8) -> u32 {
    if tries > 1 { 15 } else { 3 }
}
