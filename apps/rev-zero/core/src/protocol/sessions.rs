//! How what passes between sessions is told in a conversation.
//!
//! Small tables, so that every screen says the same thing in the same way. How a session itself stands is in `status.rs`.
//!
//! 0. `passed_place` and `passed_form`: whether something that passed between two sessions is a line with the full name, a
//!    source of the answer, or part of one line that sums up.
//! 1. `line_form`: whether a line of the app's own between the messages has words, is only a sign, or is not there.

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
    /// What became of the work here: that it was interrupted, waits, or goes on with another model.
    State,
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
        // Nothing else in the conversation says it.
        TalkLine::State => LineForm::Words,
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
