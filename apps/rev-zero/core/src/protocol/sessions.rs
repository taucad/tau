//! How sessions show where they stand, and how what passes between them is told in a conversation.
//!
//! Small tables, so that every screen says the same thing in the same way:
//!
//! 0. `thread_state` and `session_stands`: how a session itself stands, by where it is in the tree and how its work ended.
//! 1. `session_mark`: the one mark beside a session's name, wherever that name stands.
//! 2. `session_group`: under which heading the page of all sessions has it.
//! 3. `passed_place` and `passed_form`: whether something that passed between two sessions is a line with the full name, a
//!    source of the answer, or part of one line that sums up.
//! 4. `line_form`: whether a line of the app's own between the messages has words, is only a sign, or is not there.
//! 5. `resolves_by_itself`: whether a thread that nobody used for a week is put with those that are resolved.

use crate::protocol::{Outcome, Phase};

/// The mark of a session, the most settled first. The order is the rule: of all that could be shown, the last one is.
#[derive(Clone, Copy, Debug, PartialEq, Eq, PartialOrd, Ord)]
#[cfg_attr(not(kani), derive(uniffi::Enum))]
#[cfg_attr(kani, derive(kani::Arbitrary))]
pub enum SessionMark {
    /// Somebody said that it is done with.
    Resolved,
    /// Nothing is left to do.
    Done,
    /// Some of its tasks are not begun.
    Open,
    /// Something is begun and does not go on.
    Paused,
    Working,
    /// Its work ended without a result.
    Failed,
    /// It cannot go on without the person.
    Waiting,
}

/// How a session itself stands, whatever its tasks say.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[cfg_attr(not(kani), derive(uniffi::Enum))]
#[cfg_attr(kani, derive(kani::Arbitrary))]
pub enum SessionStands {
    /// It asked the person something.
    Asks,
    AtWork,
    AtRest,
    Stopped,
    Failed,
    Resolved,
}

/// Where a session stands, as the person sees it.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[cfg_attr(not(kani), derive(uniffi::Enum))]
#[cfg_attr(kani, derive(kani::Arbitrary))]
pub enum ThreadState {
    WaitingOnYou,
    Working,
    Idle,
    Resolved,
}

/// Where a session is, and how its work ended.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[cfg_attr(not(kani), derive(uniffi::Enum))]
#[cfg_attr(kani, derive(kani::Arbitrary))]
pub enum SessionSeat {
    /// The tree knows it no longer, or not yet.
    Unknown,
    /// It has a seat in the tree.
    Taken { phase: Phase, outcome: Outcome },
    /// Its seat went to another, and this was kept of it. `is_resolved` when somebody is done with it.
    Left { outcome: Outcome, is_resolved: bool },
}

/// `is_thread` is false for a worker, which is not spoken to again. `has_other` is whether another agent has its question.
#[cfg_attr(not(kani), uniffi::export)]
pub fn thread_state(is_thread: bool, seat: SessionSeat, has_other: bool) -> ThreadState {
    let outcome = match seat {
        SessionSeat::Left { is_resolved, .. } if is_resolved || !is_thread => return ThreadState::Resolved,
        SessionSeat::Left { outcome, .. } | SessionSeat::Taken { phase: Phase::Resting, outcome } => outcome,
        SessionSeat::Taken { .. } | SessionSeat::Unknown => return ThreadState::Working,
    };
    if outcome == Outcome::Asked && !has_other { ThreadState::WaitingOnYou } else { ThreadState::Idle }
}

/// How it stands, for its mark.
#[cfg_attr(not(kani), uniffi::export)]
pub fn session_stands(is_thread: bool, seat: SessionSeat, has_other: bool) -> SessionStands {
    let outcome = match (thread_state(is_thread, seat, has_other), seat) {
        (ThreadState::WaitingOnYou, _) => return SessionStands::Asks,
        (ThreadState::Working, _) | (_, SessionSeat::Unknown) => return SessionStands::AtWork,
        // A worker that has finished is done, and nobody has to say so.
        (ThreadState::Resolved, _) if is_thread => return SessionStands::Resolved,
        (_, SessionSeat::Taken { outcome, .. } | SessionSeat::Left { outcome, .. }) => outcome,
    };
    match outcome {
        Outcome::Failed | Outcome::GaveUp | Outcome::Declined => SessionStands::Failed,
        Outcome::Stopped => SessionStands::Stopped,
        Outcome::Done | Outcome::Flawed | Outcome::Asked => SessionStands::AtRest,
    }
}

/// The most unresolved of the session and its tasks. `is_moving` is false while the whole project stands still. `open` and
/// `doing` are how many of its tasks are not begun and how many are under way.
#[cfg_attr(not(kani), uniffi::export)]
pub fn session_mark(stands: SessionStands, is_moving: bool, open: u32, doing: u32) -> SessionMark {
    let own = match stands {
        // Whoever resolved it has seen its tasks.
        SessionStands::Resolved => return SessionMark::Resolved,
        SessionStands::Asks => SessionMark::Waiting,
        SessionStands::Failed => SessionMark::Failed,
        SessionStands::AtWork if is_moving => SessionMark::Working,
        SessionStands::AtWork | SessionStands::Stopped => SessionMark::Paused,
        SessionStands::AtRest => SessionMark::Done,
    };
    let tasks = if doing > 0 {
        SessionMark::Paused
    } else if open > 0 {
        SessionMark::Open
    } else {
        SessionMark::Done
    };
    own.max(tasks)
}

/// Where the page of all sessions has one, by its own mark and the most unresolved mark `inside` it, among the sessions it
/// started. One that rests while a part of its work goes on, or waits for the person, stands where that part would. What
/// went wrong inside is for the session that started it to deal with.
#[cfg_attr(not(kani), uniffi::export)]
pub fn session_group(own: SessionMark, inside: Option<SessionMark>) -> SessionMark {
    match inside {
        Some(inside @ (SessionMark::Waiting | SessionMark::Working)) => own.max(inside),
        _ => own,
    }
}

/// The one of several that needs the person most.
#[cfg_attr(not(kani), uniffi::export)]
pub fn most_unresolved(marks: &[SessionMark]) -> Option<SessionMark> {
    marks.iter().copied().max()
}

/// How long a thread rests before it is resolved without anybody saying so.
pub const UNUSED_SECONDS: u64 = 7 * 24 * 60 * 60;

/// Whether a thread that nobody wrote to, that said nothing and that was not looked at for `unused` seconds is resolved. Not
/// while it, or one it started, is at work or waits for the person (`is_live`), and not while it `has_news` that they have
/// not seen: somebody who was away for two weeks finds everything where it was.
#[cfg_attr(not(kani), uniffi::export)]
pub fn resolves_by_itself(stands: SessionStands, is_live: bool, has_news: bool, unused: u64) -> bool {
    let rests = matches!(stands, SessionStands::AtRest | SessionStands::Stopped | SessionStands::Failed);
    rests && !is_live && !has_news && unused >= UNUSED_SECONDS
}

/// What can pass between two sessions.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[cfg_attr(not(kani), derive(uniffi::Enum))]
#[cfg_attr(kani, derive(kani::Arbitrary))]
pub enum PassedKind {
    /// A session was started with it.
    Task,
    Words,
    Report,
    Question,
    Stop,
    Resolve,
    /// Words that did not arrive.
    Lost,
}

/// Where it is told.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[cfg_attr(not(kani), derive(uniffi::Enum))]
pub enum PassedPlace {
    /// Over the answer that tells of it, with its full name in a line of its own.
    Started,
    /// Over the answer, which rests on it. Several are counted.
    Source,
    /// In the one quiet line that sums up everything else.
    Summed,
}

/// `is_below` is whether the other session is one that this one started, or any at all for the main conversation.
#[cfg_attr(not(kani), uniffi::export)]
pub fn passed_place(kind: PassedKind, is_sent: bool, is_below: bool) -> PassedPlace {
    match kind {
        PassedKind::Task if is_sent => PassedPlace::Started,
        PassedKind::Words | PassedKind::Report | PassedKind::Question if is_below && !is_sent => PassedPlace::Source,
        _ => PassedPlace::Summed,
    }
}

/// How the quiet line says one thing that happened `times` times with `others` different sessions.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[cfg_attr(not(kani), derive(uniffi::Enum))]
pub enum PassedForm {
    /// "From Lid"
    Name,
    /// "3 messages from Lid"
    CountAndName,
    /// "3 messages from 2 threads"
    Counts,
}

#[cfg_attr(not(kani), uniffi::export)]
pub fn passed_form(times: u32, others: u32) -> PassedForm {
    match (times, others) {
        (_, 2..) => PassedForm::Counts,
        (2.., _) => PassedForm::CountAndName,
        _ => PassedForm::Name,
    }
}

/// A line that the app itself puts between the messages of a conversation.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[cfg_attr(not(kani), derive(uniffi::Enum))]
#[cfg_attr(kani, derive(kani::Arbitrary))]
pub enum TalkLine {
    /// What passed between sessions.
    Messages,
    /// What was done for an answer.
    Work,
    /// What goes on now.
    Now,
    /// Where a session belongs, or who resolved it.
    Note,
}

/// How much of it is seen.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[cfg_attr(not(kani), derive(uniffi::Enum))]
pub enum LineForm {
    Nothing,
    /// A mark, a name, a count or a clock, which a tap or VoiceOver explains. Never a sentence.
    Sign,
    /// A few words that say what happened.
    Words,
}

/// `is_led` is whether it is the project's own conversation and sessions share the work. Only the person and the assistant
/// speak there.
#[cfg_attr(not(kani), uniffi::export)]
pub fn line_form(line: TalkLine, is_led: bool) -> LineForm {
    match line {
        _ if !is_led => LineForm::Words,
        TalkLine::Messages | TalkLine::Now => LineForm::Sign,
        TalkLine::Work | TalkLine::Note => LineForm::Nothing,
    }
}

/// Something that an answer may rest on.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[cfg_attr(kani, derive(kani::Arbitrary))]
pub struct Told {
    /// The session, by the number it has now.
    pub number: u32,
    /// Whether it came in, and is not only named.
    pub came_in: bool,
    /// Whether this answer started it. Then it stands with those, and not here.
    pub was_started: bool,
    /// Whether this answer has written to it.
    pub was_sent: bool,
}

/// Whether the one at `place` stands over the answer. They stand there together, each session by the first that tells of
/// it. An answer that only names those it has just written to rests on nothing yet.
pub fn stands_over(told: &[Told], place: usize) -> bool {
    let one = told[place];
    !one.was_started && told.iter().any(|any| any.came_in || !any.was_sent) && !told[..place].iter().any(|before| before.number == one.number)
}

/// How the app says which of those it started have finished.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum FinishedForm {
    Names,
    It,
    Both,
    All,
}

pub fn finished_form(started: usize, finished: usize) -> FinishedForm {
    match started {
        _ if finished < started => FinishedForm::Names,
        1 => FinishedForm::It,
        2 => FinishedForm::Both,
        _ => FinishedForm::All,
    }
}

/// Which of `count` sessions a number means, by its place: the one that has it now, and otherwise one that had it before.
/// `0` is the project's own conversation, and no session.
pub fn session_meant(number: u32, count: usize, now: impl Fn(usize) -> u32, had: impl Fn(usize) -> bool) -> Option<usize> {
    if number == 0 {
        return None;
    }
    (0..count).find(|&place| now(place) == number).or_else(|| (0..count).find(|&place| had(place)))
}

/// In which sentence the app tells of something that passed, when it says itself what was done.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum WorkTold {
    /// "I started"
    Started,
    /// "has finished", of one that was started for the same request.
    Finished,
    /// "reported back"
    Reported,
    /// "I wrote to"
    Wrote,
    Untold,
}

/// `is_main`: the other one is the project's own conversation. `was_started`: the session was started for this request.
pub fn work_told(kind: PassedKind, is_sent: bool, is_main: bool, was_started: bool) -> WorkTold {
    match kind {
        PassedKind::Task if is_sent => WorkTold::Started,
        PassedKind::Report if !is_sent && was_started => WorkTold::Finished,
        PassedKind::Report if !is_sent => WorkTold::Reported,
        PassedKind::Words if is_sent && !is_main && !was_started => WorkTold::Wrote,
        _ => WorkTold::Untold,
    }
}

/// Whether a title that was found in a text stands there as words of its own. `before` and `after` are whether the letter
/// beside it belongs to a word, and `None` where the text ends.
pub fn stands_alone(before: Option<bool>, after: Option<bool>) -> bool {
    before != Some(true) && after != Some(true)
}

/// Whether a project calls the agents beside the assistant threads, and not sessions. `chosen`: whether the team that the
/// person chose is made of threads. `None` is Auto, which takes another team for each request, so the word stays the same
/// once a project has a thread.
pub fn says_threads(chosen: Option<bool>, has_threads: bool) -> bool {
    chosen.unwrap_or(has_threads)
}

/// What a project is doing now, for every place that shows it.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[cfg_attr(not(kani), derive(uniffi::Enum))]
pub enum Doing {
    Nothing,
    /// The assistant itself is done, and those it started go on.
    OthersWork,
    /// The model on the device is being read in.
    GetsReady,
    /// What the assistant says that it does.
    AsTold,
}

/// `is_at_work`: somebody of the project is. `is_answering`: the assistant itself is. `is_open`: the project is, so those
/// that go on are in sight. `is_loading`: the model on the device is not ready. `is_told`: the assistant has said what it
/// does.
#[cfg_attr(not(kani), uniffi::export)]
pub fn doing(is_at_work: bool, is_answering: bool, is_open: bool, is_loading: bool, is_told: bool) -> Doing {
    match (is_at_work, is_answering) {
        (false, _) => Doing::Nothing,
        (true, false) if is_open => Doing::Nothing,
        (true, false) => Doing::OthersWork,
        (true, true) if is_loading => Doing::GetsReady,
        (true, true) if is_told => Doing::AsTold,
        (true, true) => Doing::Nothing,
    }
}
