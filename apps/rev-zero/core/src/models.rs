//! The rules of `protocol/switching.rs` for the app, which knows a model by its name and a message by its words.
//!
//! Nothing here decides: names become numbers for one call and names again afterwards, and words are held against a quote.

use crate::asking::{holds_quote, is_accent};
use crate::protocol::{
    AUTO, FlightEvent, ModelFrom, ProjectModels, SaidOnce, SwitchAsk, SwitchMeets, SwitchScope, Switcher, ThreadModel, Unswitched, flight_step,
    model_from, model_in_force, number_given, project_models_mended, quote_counts, quote_found, remedy_scope, said_next,
    scope_meant, start_model, start_pick, switch_step, thread_model_initial, thread_model_mended,
};

/// The project's record as the app keeps it. An empty name: the app picks.
#[derive(Clone, Debug, PartialEq, Eq, uniffi::Record)]
pub struct ProjectChoice {
    pub usual: String,
    pub usual_since: u64,
    /// What new threads start with. `None`: as the coordinator.
    pub started: Option<String>,
    pub started_since: u64,
    pub only: String,
    pub only_since: u64,
    pub said: u64,
}

/// A thread's record as the app keeps it. `chosen` is `None` for the project's own conversation.
#[derive(Clone, Debug, PartialEq, Eq, uniffi::Record)]
pub struct ThreadChoice {
    pub chosen: Option<String>,
    pub since: u64,
    pub flight: Option<String>,
}

/// A message of the person's, from any conversation of the project. Copies that the app made of one for another agent do
/// not count. `words`: what they typed. For a choice that they tapped it is the title of that choice and nothing else: the
/// question is the agent's, so its words are never theirs.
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
            started: project.started.as_deref().map(|name| self.number(name)),
            started_since: project.started_since,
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
            started: project.started.map(|number| self.name(number)),
            started_since: project.started_since,
            only: self.name(project.only),
            only_since: project.only_since,
            said: project.said,
        }
    }

    fn thread_named(&self, thread: ThreadModel) -> ThreadChoice {
        ThreadChoice { chosen: thread.chosen.map(|number| self.name(number)), since: thread.since, flight: thread.flight.map(|number| self.name(number)) }
    }
}

/// The record of the project's own conversation, which has no choice of its own.
#[uniffi::export]
pub fn thread_choice_initial() -> ThreadChoice {
    Names(Vec::new()).thread_named(thread_model_initial())
}

/// The person wrote a message or tapped a choice, in whichever conversation of the project. The number of it is `said` of
/// what comes back.
#[uniffi::export]
pub fn choice_said(project: ProjectChoice) -> ProjectChoice {
    let mut names = Names(Vec::new());
    let project = names.project(&project);
    names.project_named(said_next(project))
}

/// The numbers and records of a project that is opened.
#[derive(Clone, Debug, PartialEq, Eq, uniffi::Record)]
pub struct ChoicesMended {
    /// One for each of `kept`. Zero: none, and no agent can stand on that message.
    pub numbers: Vec<u64>,
    pub project: ProjectChoice,
    pub threads: Vec<ThreadChoice>,
}

/// Puts the numbers and the records of a project right when it is opened. `kept`: the number of every message of the
/// person's in the order of their times, zero where it has none.
#[uniffi::export]
pub fn choices_mended(project: ProjectChoice, threads: Vec<ThreadChoice>, kept: Vec<u64>) -> ChoicesMended {
    let mut names = Names(Vec::new());
    let (project, threads) = (names.project(&project), threads.iter().map(|one| names.thread(one)).collect::<Vec<_>>());
    let counted = kept.iter().copied().chain(threads.iter().map(|one| one.since)).chain([project.said, project.usual_since, project.started_since, project.only_since]);
    let highest = counted.max().unwrap_or(0);
    let numbers: Vec<u64> = kept.iter().enumerate().map(|(place, &kept)| number_given(place as u64, kept, highest)).collect();
    let project = project_models_mended(project, numbers.iter().copied().max().unwrap_or(0).max(highest));
    ChoicesMended {
        numbers,
        threads: threads.iter().map(|one| names.thread_named(thread_model_mended(project, *one))).collect(),
        project: names.project_named(project),
    }
}

/// How many words a text has. An apostrophe stands inside a word: "don't" is one.
fn word_count(text: &str) -> u32 {
    let text: String = text.chars().filter(|one| !matches!(one, '\'' | '\u{2019}')).collect();
    text.split(|one: char| !one.is_alphanumeric() && !is_accent(one)).filter(|word| !word.is_empty()).count() as u32
}

/// The number of the message that an agent's words stand on. `number`: the one the agent gave with them.
#[uniffi::export]
pub fn said_quoted(written: Vec<PersonSaid>, number: Option<u64>, quote: String) -> Option<u64> {
    let quoted = word_count(&quote);
    let held: Vec<SaidOnce> = written
        .iter()
        .map(|one| SaidOnce { number: one.number, holds: quote_counts(quoted, word_count(&one.words), holds_quote(&one.words, &quote)) })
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

/// What a pick or a call is for, by names (`scope_meant`). `word`: `Project` or `All` where it was said, otherwise nothing.
/// `model`: as for [`choice_step`].
#[uniffi::export]
pub fn choice_meant(project: ProjectChoice, is_main: bool, names_other: bool, word: Option<SwitchScope>, model: Option<String>) -> SwitchScope {
    let leaves_it = model.is_none_or(|name| name.is_empty());
    scope_meant(Names(Vec::new()).project(&project), is_main, names_other, word, leaves_it)
}

/// The record of a thread that is started now. `named`: the model its starter asks for, or empty. `asked`: the number of
/// the person's message that asks for it, or zero. `is_offered`: the person can use that model.
#[uniffi::export]
pub fn choice_at_start(project: ProjectChoice, named: String, asked: u64, is_offered: bool) -> ThreadChoice {
    let mut names = Names(Vec::new());
    let (project, named) = (names.project(&project), names.number(&named));
    names.thread_named(start_pick(project, named, asked, is_offered))
}

/// What a thread starts with where nobody names a model for it. Empty: the app picks for each request.
#[uniffi::export]
pub fn choice_for_new(project: ProjectChoice) -> String {
    let mut names = Names(Vec::new());
    let given = start_model(names.project(&project));
    names.name(given)
}

/// What a thread asks now, and why. For the project's own conversation it is asked with [`thread_choice_initial`].
#[derive(Clone, Debug, PartialEq, Eq, uniffi::Record)]
pub struct ChoiceNow {
    /// Empty: the app picks, and may take another by itself when one fails.
    pub model: String,
    pub from: ModelFrom,
    /// What another model picked on the card of a failure is for.
    pub remedy: SwitchScope,
}

#[uniffi::export]
pub fn choice_now(project: ProjectChoice, thread: ThreadChoice) -> ChoiceNow {
    let mut names = Names(Vec::new());
    let (project, thread) = (names.project(&project), names.thread(&thread));
    ChoiceNow { model: names.name(model_in_force(project, thread)), from: model_from(project, thread), remedy: remedy_scope(project, thread) }
}

/// What happens to a thread's request, by names (`FlightEvent`). `picked`: the model that the app would pick now, which is
/// the one on the device where `is_local`.
#[derive(Clone, Debug, PartialEq, Eq, uniffi::Enum)]
pub enum FlightMeets {
    Sent { picked: String, is_local: bool },
    Answered,
    /// The model that failed already rests, so `picked` is not it where there is another.
    Failed { picked: String, is_local: bool },
    Dropped,
}

#[derive(Clone, Debug, PartialEq, Eq, uniffi::Record)]
pub struct FlightNamed {
    pub thread: ThreadChoice,
    /// The model that the request is sent to.
    pub asks: Option<String>,
    /// The model that the answer is marked with, for good.
    pub made_by: Option<String>,
    /// The model that did not answer: the one that the card names and that rests.
    pub failed: Option<String>,
    /// The next request goes to another model (`fault_meets`).
    pub goes_elsewhere: bool,
}

/// A request of the thread is sent, answered, failed or dropped.
#[uniffi::export]
pub fn flight_named(project: ProjectChoice, thread: ThreadChoice, event: FlightMeets) -> FlightNamed {
    let mut names = Names(Vec::new());
    let event = match event {
        FlightMeets::Sent { picked, is_local } => FlightEvent::Sent { picked: names.number(&picked), is_local },
        FlightMeets::Answered => FlightEvent::Answered,
        FlightMeets::Failed { picked, is_local } => FlightEvent::Failed { picked: names.number(&picked), is_local },
        FlightMeets::Dropped => FlightEvent::Dropped,
    };
    let step = flight_step(names.project(&project), names.thread(&thread), event);
    FlightNamed {
        thread: names.thread_named(step.thread),
        asks: step.asks.map(|number| names.name(number)),
        made_by: step.made_by.map(|number| names.name(number)),
        failed: step.failed.map(|number| names.name(number)),
        goes_elsewhere: step.goes_elsewhere,
    }
}

/// How an agent gets a change through that no message of the person's carried. The app asks nothing itself: the agent does,
/// in words that the person can answer shortly.
const ASKS_FIRST: &str = "Name the model and ask the person in your reply whether to switch. Their next message is a fresh instruction: call this \
    again with its number and quote it. A whole short message such as “yes” counts as the quote, and so does the title of the choice that they \
    tapped after ask_person.";

/// What an agent reads when it names a model that the person cannot use. `offered`: the names of those that they can.
#[uniffi::export]
pub fn no_such_model(model: String, offered: Vec<String>) -> String {
    format!("There is no model “{model}” for this person. They can use: {}.", offered.join(", "))
}

/// What the agent that called `switch_model` reads. `title`: the thread that the call names, where it is not its own.
/// `model`: the name that the person reads, or `None` where the call names none or leaves the choice to the app.
#[uniffi::export]
pub fn switch_told(meets: SwitchMeets, scope: SwitchScope, title: Option<String>, model: Option<String>, offered: Vec<String>) -> String {
    let what = match (scope, title) {
        (SwitchScope::One, Some(title)) => format!("“{title}”"),
        (SwitchScope::One, None) => "This thread".into(),
        (SwitchScope::Project, _) => "This conversation".into(),
        (SwitchScope::Started, _) => "Every new thread".into(),
        (SwitchScope::All, _) => "Every thread".into(),
    };
    let to = match (&model, scope) {
        (Some(model), SwitchScope::All) => format!("only {model}"),
        (Some(model), _) => model.clone(),
        (None, SwitchScope::One | SwitchScope::Project) => "the model that the app picks".into(),
        (None, SwitchScope::Started) => "the model of this conversation".into(),
        (None, SwitchScope::All) => "its own model again".into(),
    };
    match meets {
        SwitchMeets::Switched if scope == SwitchScope::Started => format!("{what} starts with {to}. Those that there are keep theirs."),
        SwitchMeets::Switched if scope == SwitchScope::Project => {
            format!("{what} uses {to} from its next request on. Threads that there are keep theirs, and new ones start with it unless the person chose another for them.")
        }
        SwitchMeets::Switched => format!("{what} uses {to} from its next request on."),
        SwitchMeets::Already => format!("{what} uses {to} already."),
        SwitchMeets::Waits if scope == SwitchScope::All => {
            format!("The person has said since that other models may be used. {} is the project's model now, and no limit for the others.", model.unwrap_or_default())
        }
        SwitchMeets::Waits => format!("{what} keeps {to} for later: the person has said since which model alone is used, and that holds until they lift it. Tell them so."),
        SwitchMeets::Stays { why: Unswitched::NotAsked } => format!("Nothing was switched: no message of the person's with that number holds the words you quoted. {ASKS_FIRST}"),
        SwitchMeets::Stays { why: Unswitched::Older } => format!("Nothing was switched: the person has said something newer about this. {ASKS_FIRST}"),
        SwitchMeets::Stays { why: Unswitched::NotYours } => {
            "Nothing was switched: you can change only the model of your own thread. Tell the person that they can change the others in the main conversation or in the project's settings.".into()
        }
        SwitchMeets::Stays { why: Unswitched::NoSuchModel } => format!("Nothing was switched. {}", no_such_model(model.unwrap_or_default(), offered)),
    }
}
