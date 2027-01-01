//! How a session stands, in words: for the person, and the names that agents know the statuses by.
//!
//! Nothing here decides: `protocol/status.rs` says how it stands and what the line about it says.

use crate::protocol::{QuestionPhase, QuestionState, ThreadStands, Status, StatusSays, tells_tasks};
use crate::traffic::{TeamWords, team_count, without_session_links};

/// Every way to stand that an agent can ask for.
#[uniffi::export]
pub fn standings() -> Vec<ThreadStands> {
    let open = |status| ThreadStands::Open { status };
    vec![open(Status::NeedsYou), open(Status::Failed), open(Status::Working), open(Status::Idle), ThreadStands::Resolved]
}

/// For the models.
#[uniffi::export]
pub fn standing_name(standing: ThreadStands) -> String {
    match standing {
        ThreadStands::Open { status: Status::NeedsYou } => "needs_person",
        ThreadStands::Open { status: Status::Failed } => "failed",
        ThreadStands::Open { status: Status::Working } => "working",
        ThreadStands::Open { status: Status::Idle } => "idle",
        ThreadStands::Resolved => "resolved",
    }
    .into()
}

/// What an agent wrote for it, also in the words of an older app.
#[uniffi::export]
pub fn standing_named(name: String) -> Option<ThreadStands> {
    let open = |status| Some(ThreadStands::Open { status });
    match name.as_str() {
        "needs_person" | "asks_person" => open(Status::NeedsYou),
        "failed" => open(Status::Failed),
        "working" => open(Status::Working),
        "idle" => open(Status::Idle),
        "resolved" | "closed" => Some(ThreadStands::Resolved),
        _ => None,
    }
}

/// The headings of the page of all sessions, from the one that needs the person first to the one nobody has to look at
/// again.
#[uniffi::export]
pub fn standing_headings() -> Vec<ThreadStands> {
    let mut all = standings();
    all.sort_by(|one, other| other.cmp(one));
    all
}

/// What a status is called, also for those who hear it.
#[uniffi::export]
pub fn standing_title(standing: ThreadStands) -> String {
    match standing {
        ThreadStands::Open { status: Status::NeedsYou } => NEEDS_YOU,
        ThreadStands::Open { status: Status::Failed } => "Failed",
        ThreadStands::Open { status: Status::Working } => "Working",
        ThreadStands::Open { status: Status::Idle } => "Idle",
        ThreadStands::Resolved => "Resolved",
    }
    .into()
}

const NEEDS_YOU: &str = "Needs you";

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
    /// What the person has to do before the project goes on, as the card in the conversation says it.
    pub remedy: Option<String>,
    /// What the project waits for, where it goes on by itself.
    pub way: Option<String>,
}

/// What it does or did.
#[uniffi::export]
pub fn standing_words(says: StatusSays, fact: StandingFact, words: TeamWords) -> String {
    match says {
        StatusSays::Question => fact.question.unwrap_or_default(),
        StatusSays::AskedOther => format!("Asked “{}”", fact.asked.unwrap_or_else(|| format!("another {}", words.one))),
        StatusSays::LastWords => fact.answer.unwrap_or_default(),
        StatusSays::NeedsYou => NEEDS_YOU.into(),
        StatusSays::Remedy => fact.remedy.unwrap_or_else(|| "Cannot go on".into()),
        StatusSays::Flawed => "Finished, but one thing is not right".into(),
        StatusSays::GaveUp => "Could not get it right".into(),
        StatusSays::NoAnswer => "Got no answer from its model".into(),
        StatusSays::Declined => "Declined the task".into(),
        StatusSays::Interrupted => "Interrupted".into(),
        StatusSays::AppClosed => "Interrupted when the app closed".into(),
        StatusSays::OnHold => "Project on hold".into(),
        StatusSays::FirstLine => fact.answer.map_or_else(|| "Finished".into(), first_line),
        StatusSays::TasksLeft => "Tasks left".into(),
        StatusSays::Finished => "Finished".into(),
        StatusSays::WaitsForPlace => "Waiting for a free place".into(),
        StatusSays::WaitsForWay => fact.way.unwrap_or_else(|| "Waiting to go on".into()),
        StatusSays::WaitsForOthers => match fact.others.as_slice() {
            [one] => format!("Waiting for “{one}”"),
            others => format!("Waiting for {}", team_count(words, others.len() as u32)),
        },
        StatusSays::TriesAgain => "Trying again".into(),
        StatusSays::Progress if fact.progress.is_empty() => "Thinking".into(),
        StatusSays::Progress => fact.progress,
    }
}

/// The same after how far its tasks are, where that is told.
#[uniffi::export]
pub fn standing_line(done: u32, tasks: u32, standing: ThreadStands, status: String) -> String {
    if tells_tasks(tasks, standing) { format!("{done} of {tasks} tasks · {status}") } else { status }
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
