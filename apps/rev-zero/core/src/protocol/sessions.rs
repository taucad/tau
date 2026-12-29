//! How sessions show where they stand, and how what passes between them is told in a conversation.
//!
//! Five small tables, so that every screen says the same thing in the same way:
//!
//! 1. `session_mark`: the one mark beside a session's name, wherever that name stands.
//! 2. `session_group`: under which heading the page of all sessions has it.
//! 3. `passed_place` and `passed_form`: whether something that passed between two sessions is a line with the full name, a
//!    source of the answer, or part of one line that sums up.
//! 4. `line_form`: whether a line of the app's own between the messages has words, is only a sign, or is not there.
//! 5. `resolves_by_itself`: whether a thread that nobody used for a week is put with those that are resolved.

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
