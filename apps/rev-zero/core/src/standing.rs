//! How a session stands, in words: for the person, and the names that agents know the states by.
//!
//! Nothing here decides: `protocol/sessions.rs` says how it stands and which mark it has, and `protocol/roster.rs` what the
//! line about it says.

use crate::protocol::{QuestionPhase, QuestionState, SessionMark, SessionSays, ThreadState, tells_tasks};
use crate::traffic::{TeamWords, team_count, without_session_links};

/// Every state that an agent can ask for.
#[uniffi::export]
pub fn thread_states() -> Vec<ThreadState> {
    vec![ThreadState::WaitingOnYou, ThreadState::Working, ThreadState::Idle, ThreadState::Resolved]
}

/// For the models.
#[uniffi::export]
pub fn thread_state_name(state: ThreadState) -> String {
    match state {
        ThreadState::WaitingOnYou => "asks_person",
        ThreadState::Working => "working",
        ThreadState::Idle => "idle",
        ThreadState::Resolved => "closed",
    }
    .into()
}

/// The marks as headings, from the one that needs the person first to the one nobody has to look at again.
#[uniffi::export]
pub fn mark_headings() -> Vec<SessionMark> {
    use SessionMark::*;
    let mut marks = vec![Resolved, Done, Open, Paused, Working, Failed, Waiting];
    marks.sort_by(|one, other| other.cmp(one));
    marks
}

/// What a mark means, also for those who hear it.
#[uniffi::export]
pub fn mark_title(mark: SessionMark) -> String {
    match mark {
        SessionMark::Waiting => WAITING,
        SessionMark::Failed => "Did not work",
        SessionMark::Working => "Working",
        SessionMark::Paused => "Paused",
        SessionMark::Open => "Not finished",
        SessionMark::Done => "Done",
        SessionMark::Resolved => "Resolved",
    }
    .into()
}

const WAITING: &str = "Waiting on you";

/// What the line about a session is made of.
#[derive(Clone, Debug, PartialEq, uniffi::Record)]
pub struct StandingFact {
    /// Its open question, and what the one was called that has it.
    pub question: Option<String>,
    pub asked: Option<String>,
    /// The last that it wrote.
    pub answer: Option<String>,
    /// What it does now, as it says itself.
    pub progress: String,
    /// The titles of those at work for it.
    pub others: Vec<String>,
}

/// What it does or did.
#[uniffi::export]
pub fn standing_words(says: SessionSays, fact: StandingFact, words: TeamWords) -> String {
    match says {
        SessionSays::Question => fact.question.unwrap_or_default(),
        SessionSays::AskedOther => format!("Asked “{}”", fact.asked.unwrap_or_else(|| format!("another {}", words.one))),
        SessionSays::LastWords => fact.answer.unwrap_or_default(),
        SessionSays::WaitsOnPerson => WAITING.into(),
        SessionSays::Flawed => "Done, but one thing is not right".into(),
        SessionSays::GaveUp => "Could not get it right".into(),
        SessionSays::NoAnswer => "Got no answer from its model".into(),
        SessionSays::Declined => "Declined the task".into(),
        SessionSays::Stopped => "Stopped".into(),
        SessionSays::FirstLine => fact.answer.map_or_else(|| "Done".into(), first_line),
        SessionSays::Done => "Done".into(),
        SessionSays::Paused => "Paused".into(),
        SessionSays::WaitsForOthers => match fact.others.as_slice() {
            [one] => format!("Waiting for “{one}”"),
            others => format!("Waiting for {}", team_count(words, others.len() as u32)),
        },
        SessionSays::TriesAgain => "Trying again".into(),
        SessionSays::Progress if fact.progress.is_empty() => "Thinking".into(),
        SessionSays::Progress => fact.progress,
    }
}

/// The same after how far its tasks are, where that is told.
#[uniffi::export]
pub fn standing_line(done: u32, tasks: u32, state: ThreadState, status: String) -> String {
    if tells_tasks(tasks, state) { format!("{done} of {tasks} tasks · {status}") } else { status }
}

/// Without the marks that a model writes for bold words and headings.
fn first_line(text: String) -> String {
    let breaks = |one: char| matches!(one, '\n' | '\r' | '\u{b}' | '\u{c}' | '\u{85}' | '\u{2028}' | '\u{2029}');
    let line = text.split(breaks).find(|line| !line.is_empty()).unwrap_or(&text).to_owned();
    without_session_links(line).replace(['*', '`', '#'], "").trim().to_owned()
}

/// A question as other models read it, with what became of it. `agent`: what the one was called that has it, or settled it.
#[uniffi::export]
pub fn question_in_words(text: String, choices: Vec<String>, state: QuestionState, answer: Option<String>, agent: Option<String>) -> String {
    let offered = if choices.is_empty() { String::new() } else { format!("\n(Offered: {}.)", choices.join("; ")) };
    let (answer, agent) = (answer.unwrap_or_default(), agent.unwrap_or_else(|| "Somebody else".into()));
    let end = match state.phase {
        QuestionPhase::Open if state.holder == crate::protocol::QuestionHolder::Person => "The person has not answered yet.".into(),
        QuestionPhase::Open => format!("“{agent}” has it and has not answered yet."),
        QuestionPhase::ByPerson => format!("The person answered: {answer}"),
        QuestionPhase::ForPerson { .. } => format!("Answered with the person's words: {answer}"),
        QuestionPhase::ByAgent { .. } => format!("“{agent}” answered: {answer}"),
        QuestionPhase::Withdrawn => "It went on without an answer.".into(),
    };
    format!("{text}{offered}\n({end})")
}
