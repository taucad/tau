//! What one session can know and say of another: where it stands in the project, who may write to it, which words of the
//! person's go on to it, and the one line that says what it does.

use crate::protocol::{Outcome, Phase, SessionSeat, ThreadState, thread_state};

/// Whether a session is listed under another one. `of` is that one's number, and 0 is the project's own conversation, which
/// also has those whose starter is gone for good.
#[cfg_attr(not(kani), uniffi::export)]
pub fn session_under(id: u32, starter: u32, is_starter_here: bool, of: u32) -> bool {
    id != 0 && if starter == 0 || is_starter_here { of == starter } else { of == 0 }
}

/// How a session stands to the one that wants to write to it.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[cfg_attr(not(kani), derive(uniffi::Enum))]
#[cfg_attr(kani, derive(kani::Arbitrary))]
pub enum Kinship {
    Itself,
    /// The writer started it.
    Below,
    /// Both were started by the same one.
    Beside,
}

/// Whether an agent can write to a session, besides the one that started it. A worker that has finished (`is_aside`) is
/// started again for that, so it is out of reach for a writer that may not start one (`starts_again`).
#[cfg_attr(not(kani), uniffi::export)]
pub fn session_in_reach(kinship: Kinship, are_threads: bool, is_thread: bool, is_aside: bool, starts_again: bool) -> bool {
    match kinship {
        Kinship::Itself => false,
        Kinship::Below => is_thread || !is_aside || starts_again,
        Kinship::Beside => are_threads && is_thread,
    }
}

/// How many messages of the person's go on at once.
pub const MOST_PASSED_ON: u32 = 5;

/// How many of the person's newest messages an agent passes on, of those it asked for.
#[cfg_attr(not(kani), uniffi::export)]
pub fn passed_on(asked: i64) -> u32 {
    asked.clamp(1, i64::from(MOST_PASSED_ON)) as u32
}

/// Whether a message can be passed on as the person's. `by_agent`: an agent wrote it to another. `is_question`: it stands for
/// a question of a session. `stays_here`: it was said to a model on this device.
pub fn is_persons_to_pass(by_person: bool, by_agent: bool, is_question: bool, stays_here: bool) -> bool {
    by_person && !by_agent && !is_question && !stays_here
}

/// What the line about a session says.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[cfg_attr(not(kani), derive(uniffi::Enum))]
pub enum SessionSays {
    /// The question it waits with.
    Question,
    /// Who has its question.
    AskedOther,
    /// The whole of its last answer, which asks the person something.
    LastWords,
    WaitsOnPerson,
    Flawed,
    GaveUp,
    NoAnswer,
    Declined,
    Stopped,
    /// How its last answer begins.
    FirstLine,
    Done,
    Paused,
    /// For which others it waits.
    WaitsForOthers,
    TriesAgain,
    /// What it does at this moment.
    Progress,
}

/// `question` is whether the person has the question it waits with, if it waits with one. `is_moving` is false while the
/// whole project stands still. `has_answer`: it has said something.
#[cfg_attr(not(kani), uniffi::export)]
pub fn session_says(is_thread: bool, seat: SessionSeat, question: Option<bool>, is_moving: bool, has_answer: bool) -> SessionSays {
    let state = thread_state(is_thread, seat, question == Some(false));
    if state == ThreadState::Working {
        return match seat {
            _ if !is_moving => SessionSays::Paused,
            SessionSeat::Taken { phase: Phase::Waiting, .. } => SessionSays::WaitsForOthers,
            SessionSeat::Taken { phase: Phase::Backoff, .. } => SessionSays::TriesAgain,
            _ => SessionSays::Progress,
        };
    }
    match question {
        Some(true) => return SessionSays::Question,
        Some(false) => return SessionSays::AskedOther,
        None => {}
    }
    if state == ThreadState::WaitingOnYou {
        return if has_answer { SessionSays::LastWords } else { SessionSays::WaitsOnPerson };
    }
    let outcome = match seat {
        SessionSeat::Taken { outcome, .. } | SessionSeat::Left { outcome, .. } => outcome,
        SessionSeat::Unknown => Outcome::Done,
    };
    match outcome {
        Outcome::Flawed => SessionSays::Flawed,
        Outcome::GaveUp => SessionSays::GaveUp,
        Outcome::Failed => SessionSays::NoAnswer,
        Outcome::Declined => SessionSays::Declined,
        Outcome::Stopped => SessionSays::Stopped,
        Outcome::Done | Outcome::Asked if has_answer => SessionSays::FirstLine,
        Outcome::Done | Outcome::Asked => SessionSays::Done,
    }
}

/// Whether the person can give a question of one session to this one to decide. Never to the one that asks, and only to a
/// thread that goes on: one that is resolved, or that they stopped, would never answer.
#[cfg_attr(not(kani), uniffi::export)]
pub fn may_decide(is_thread: bool, is_asker: bool, state: ThreadState, is_halted: bool) -> bool {
    is_thread && !is_asker && state != ThreadState::Resolved && !is_halted
}

/// Whether the line about a session begins with how far its tasks are. While it waits for the person, what it wants of them
/// is all that counts.
pub fn tells_tasks(tasks: u32, state: ThreadState) -> bool {
    tasks > 0 && state != ThreadState::WaitingOnYou
}

/// How many messages of another conversation an agent reads when it does not say, and at most.
pub const USUALLY_READ: i64 = 4;
pub const MOST_READ: i64 = 20;

/// Whether an agent may read a message of another conversation. What was said to a model on this device is for nobody else.
pub fn others_may_read(stays_here: bool) -> bool {
    !stays_here
}

/// How many of the newest messages an agent reads, of `there` that it may, when it asked for so many. It is told of the
/// rest.
pub fn read_back(asked: Option<i64>, there: usize) -> usize {
    (asked.unwrap_or(USUALLY_READ).clamp(1, MOST_READ) as usize).min(there)
}

/// How many sessions a request names. The rest are one tool away.
pub const MOST_NAMED: usize = 20;

/// Whether the session at `place` is among the `most` that changed last. Of two that changed together, the first counts as
/// the newer one.
pub fn is_among_latest(changed: &[u64], place: usize, most: usize) -> bool {
    let newer = |other: usize| changed[other] > changed[place] || (changed[other] == changed[place] && other < place);
    (0..changed.len()).filter(|other| newer(*other)).count() < most
}

/// How much of what the person wrote to other agents is kept with an open question: the newest so many messages.
pub const MOST_HEARD: usize = 20;

/// How many of `there` messages make room for one more.
pub fn heard_room(there: usize) -> usize {
    (there + 1).saturating_sub(MOST_HEARD)
}

/// Which session goes on with work that is asked for again: of those with the same title (`alike`), the one started last.
pub fn last_alike(alike: &[bool]) -> Option<usize> {
    alike.iter().rposition(|is_alike| *is_alike)
}
