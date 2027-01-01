//! What one session can know and say of another: where it stands in the project, who may write to it, which words of the
//! person's go on to it, and which one a title means.

use crate::protocol::{ThreadStands, Status};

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

/// Whether the person can give a question of one session to this one to decide. Never to the one that asks, and only to a
/// thread that goes on: one that is resolved, or that they interrupted, would never answer.
#[cfg_attr(not(kani), uniffi::export)]
pub fn may_decide(is_thread: bool, is_asker: bool, standing: ThreadStands, is_halted: bool) -> bool {
    is_thread && !is_asker && standing != ThreadStands::Resolved && !is_halted
}

/// Whether the line about a session begins with how far its tasks are. While it needs the person, what it wants of them
/// is all that counts.
pub fn tells_tasks(tasks: u32, standing: ThreadStands) -> bool {
    tasks > 0 && standing != (ThreadStands::Open { status: Status::NeedsYou })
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

/// What an agent that names a session by its title gets.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum TitleMeans {
    /// Nobody has it.
    Nobody,
    /// Exactly this one, by its place.
    One { place: usize },
    /// Several have it. The agent is given their numbers and says which.
    Several,
}

/// Which session a title means, of those that have it (`alike`). Two sessions may have one title (D806): then the title
/// alone means neither, and the number does. A title never means the first or the last one by chance.
pub fn title_means(alike: &[bool]) -> TitleMeans {
    match (alike.iter().position(|is_alike| *is_alike), last_alike(alike)) {
        (Some(first), Some(last)) if first == last => TitleMeans::One { place: first },
        (Some(_), Some(_)) => TitleMeans::Several,
        _ => TitleMeans::Nobody,
    }
}

/// Whether a session's number stands beside its title wherever the person reads it, as in "Drone layout #5": exactly when
/// another session in sight has the same title. `alike` as above, and it counts the session itself.
pub fn shows_number(alike: &[bool]) -> bool {
    alike.iter().filter(|is_alike| **is_alike).count() > 1
}
