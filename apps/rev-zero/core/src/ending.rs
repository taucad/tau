//! The words for work that is over, by the rules in `protocol/finishing.rs`.
//!
//! Nothing here decides: that file says what a report adds and what is a name.

use crate::protocol::{Outcome, ReportAdds, is_project_name, report_adds};
use crate::refusal::refusal_of_request;

/// The question that an agent ended with.
#[derive(Clone, Debug, PartialEq, uniffi::Record)]
pub struct EndingQuestion {
    pub words: String,
    /// The person has it before them. Otherwise the starter may answer it.
    pub is_with_person: bool,
}

/// An agent whose work is over.
#[derive(Clone, Debug, PartialEq, uniffi::Record)]
pub struct EndedAgent {
    pub number: u32,
    pub title: String,
    /// What it said last.
    pub said: String,
    pub outcome: Outcome,
    /// The person stopped it, and not the agent that started it.
    pub is_halted: bool,
    /// What the app's check still finds.
    pub fault: String,
    /// The tests that ask less now, or nothing.
    pub eased: String,
    pub question: Option<EndingQuestion>,
    /// It worked in a variant of its own.
    pub has_variant: bool,
}

fn how_it_ended(outcome: Outcome, is_halted: bool) -> &'static str {
    match outcome {
        Outcome::Done => "finished",
        Outcome::Flawed => "finished, but the app still finds a fault in the model",
        Outcome::GaveUp => "gave up",
        Outcome::Failed => "failed, because its model did not answer",
        Outcome::Declined => "declined the task",
        Outcome::Stopped if is_halted => "was stopped by the person before it finished. Leave its work until they ask for it",
        Outcome::Stopped => "was stopped before it finished",
        Outcome::Asked => "asked a question and waits for the answer",
    }
}

/// What the one that started an agent reads when its work is over.
#[uniffi::export]
pub fn agent_report(ended: EndedAgent) -> String {
    let EndedAgent { number, title, said, outcome, is_halted, fault, eased, question, has_variant } = ended;
    let adds = report_adds(outcome, !eased.is_empty(), question.as_ref().map(|question| question.is_with_person));
    let asked = question.map(|question| question.words).unwrap_or_default();
    let mut parts = vec![said];
    match adds {
        ReportAdds::Nothing => {}
        ReportAdds::Fault => parts.push(format!("The app's check: {fault}")),
        ReportAdds::Eased => parts.push(format!("The app's check: {eased}")),
        ReportAdds::Question => parts.push(asked),
        ReportAdds::PersonHasIt => {
            parts.push(asked);
            parts.push(
                "The person has the question before them, so do not repeat it, and do not answer it from what you think. When they have told you the answer, pass it on with answer_question."
                    .into(),
            );
        }
    }
    if has_variant {
        parts.push("(From the app: This is in its own variant and not in your model. choose_variant takes it.)".into());
    }
    parts.retain(|part| !part.is_empty());
    let (end, words) = (how_it_ended(outcome, is_halted), parts.join("\n\n"));
    format!("<report from=\"{number}\" title=\"{title}\">\nThis is from an agent, not from the person. It {end}.\n{words}\n</report>")
}

/// The name in a model's answer. `None` for a hyphen, which says that nothing new is asked for, and for what cannot be one.
#[uniffi::export]
pub fn project_name_in(answer: String) -> Option<String> {
    let name = answer.trim_matches(|letter: char| letter.is_whitespace() || "-–—.*`\"“”".contains(letter));
    let has_line_end = name.contains(['\n', '\r', '\u{b}', '\u{c}', '\u{85}', '\u{2028}', '\u{2029}']);
    let is_refused = refusal_of_request(name.into()).is_some();
    is_project_name(name.chars().count(), has_line_end, is_refused).then(|| name.into())
}
