//! The rules of `protocol/switching.rs` for the app, which knows a model by its name and a message by its words.
//!
//! Nothing here decides: names become numbers for one call and names again afterwards, and words are held against a quote.

use crate::asking::holds_quote;
use crate::protocol::{
    AUTO, FlightEvent, ProjectModels, SaidOnce, SwitchAsk, SwitchMeets, SwitchScope, Switcher, ThreadModel, flight_step, model_in_force, quote_counts,
    quote_found, start_pick, switch_step,
};

/// The project's record as the app keeps it. An empty name: the app picks.
#[derive(Clone, Debug, PartialEq, Eq, uniffi::Record)]
pub struct ProjectChoice {
    pub usual: String,
    pub usual_since: u64,
    pub only: String,
    pub only_since: u64,
    pub said: u64,
}

/// A thread's record as the app keeps it. `chosen` is `None` for "As in the project".
#[derive(Clone, Debug, PartialEq, Eq, uniffi::Record)]
pub struct ThreadChoice {
    pub chosen: Option<String>,
    pub since: u64,
    pub flight: Option<String>,
}

/// A message of the person's, from any conversation of the project. Copies that the app made of one for another agent do
/// not count, and an answer that they tapped counts with the question and the title of the choice as its words.
#[derive(Clone, Debug, PartialEq, Eq, uniffi::Record)]
pub struct PersonSaid {
    pub number: u64,
    pub words: String,
}

#[derive(Clone, Debug, PartialEq, Eq, uniffi::Record)]
pub struct ChoiceStep {
    pub project: ProjectChoice,
    pub thread: ThreadChoice,
    pub meets: SwitchMeets,
    /// The model in force for the thread afterwards. Empty: the app picks.
    pub in_force: String,
}

/// Names as numbers, for one call. `AUTO` is the empty name.
struct Names(Vec<String>);

impl Names {
    fn number(&mut self, name: &str) -> u32 {
        if name.is_empty() {
            return AUTO;
        }
        let place = self.0.iter().position(|known| known == name).unwrap_or_else(|| {
            self.0.push(name.to_owned());
            self.0.len() - 1
        });
        place as u32 + 1
    }

    fn name(&self, number: u32) -> String {
        number.checked_sub(1).and_then(|place| self.0.get(place as usize)).cloned().unwrap_or_default()
    }

    fn project(&mut self, project: &ProjectChoice) -> ProjectModels {
        ProjectModels {
            usual: self.number(&project.usual),
            usual_since: project.usual_since,
            only: self.number(&project.only),
            only_since: project.only_since,
            said: project.said,
        }
    }

    fn thread(&mut self, thread: &ThreadChoice) -> ThreadModel {
        ThreadModel {
            chosen: thread.chosen.as_deref().map(|name| self.number(name)),
            since: thread.since,
            flight: thread.flight.as_deref().map(|name| self.number(name)),
        }
    }

    fn project_named(&self, project: ProjectModels) -> ProjectChoice {
        ProjectChoice {
            usual: self.name(project.usual),
            usual_since: project.usual_since,
            only: self.name(project.only),
            only_since: project.only_since,
            said: project.said,
        }
    }

    fn thread_named(&self, thread: ThreadModel) -> ThreadChoice {
        ThreadChoice { chosen: thread.chosen.map(|number| self.name(number)), since: thread.since, flight: thread.flight.map(|number| self.name(number)) }
    }
}

/// The number of the message that an agent's words stand on. `number`: the one the agent gave with them.
#[uniffi::export]
pub fn said_quoted(written: Vec<PersonSaid>, number: Option<u64>, quote: String) -> Option<u64> {
    let words = |text: &str| text.split(|one: char| !one.is_alphanumeric()).filter(|word| !word.is_empty()).count() as u32;
    let quoted = words(&quote);
    let held: Vec<SaidOnce> = written
        .iter()
        .map(|one| SaidOnce { number: one.number, holds: quote_counts(quoted, words(&one.words), holds_quote(&one.words, &quote)) })
        .collect();
    quote_found(&held, number)
}

/// One attempt to change a model, by names. `model`: `None` for no choice here, an empty name for "the app picks".
/// `said`: what [`said_quoted`] found, or zero. The person's own hand needs none.
#[uniffi::export]
pub fn choice_step(project: ProjectChoice, thread: ThreadChoice, by: Switcher, scope: SwitchScope, model: Option<String>, said: u64, is_offered: bool) -> ChoiceStep {
    let mut names = Names(Vec::new());
    let ask = SwitchAsk { by, scope, model: model.as_deref().map(|name| names.number(name)), said, is_offered };
    let step = switch_step(names.project(&project), names.thread(&thread), ask);
    ChoiceStep {
        project: names.project_named(step.project),
        thread: names.thread_named(step.thread),
        meets: step.meets,
        in_force: names.name(model_in_force(step.project, step.thread)),
    }
}

/// The record of a thread that is started now. `named`: the model its starter asks for, or empty. `asked`: the number of
/// the person's message that asks for it, or zero.
#[uniffi::export]
pub fn choice_at_start(project: ProjectChoice, named: String, asked: u64) -> ThreadChoice {
    let mut names = Names(Vec::new());
    let (project, named) = (names.project(&project), names.number(&named));
    names.thread_named(start_pick(project, named, asked))
}

/// The model in force for a thread, by name. Empty: the app picks.
#[uniffi::export]
pub fn choice_in_force(project: ProjectChoice, thread: ThreadChoice) -> String {
    let mut names = Names(Vec::new());
    let (project, thread) = (names.project(&project), names.thread(&thread));
    names.name(model_in_force(project, thread))
}

#[derive(Clone, Debug, PartialEq, Eq, uniffi::Record)]
pub struct FlightNamed {
    pub thread: ThreadChoice,
    pub asks: Option<String>,
    pub made_by: Option<String>,
    pub failed: Option<String>,
}

/// A request of the thread is sent, answered, failed or dropped. `picked`: the model that the app would pick, for
/// [`FlightEvent::Sent`], whose own number is not looked at.
#[uniffi::export]
pub fn flight_named(project: ProjectChoice, thread: ThreadChoice, event: FlightEvent, picked: String) -> FlightNamed {
    let mut names = Names(Vec::new());
    let event = match event {
        FlightEvent::Sent { is_local, .. } => FlightEvent::Sent { picked: names.number(&picked), is_local },
        other => other,
    };
    let step = flight_step(names.project(&project), names.thread(&thread), event);
    FlightNamed {
        thread: names.thread_named(step.thread),
        asks: step.asks.map(|number| names.name(number)),
        made_by: step.made_by.map(|number| names.name(number)),
        failed: step.failed.map(|number| names.name(number)),
    }
}
