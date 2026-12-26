//! Reading a request that is a command to the app, or a question the app has measured the answer to.
//!
//! As with [`crate::adjust`], a small decision model on the device says *which* command a request is, and which part,
//! value or project it is about. A new name comes from the words themselves, and every answer from the measured model.
//! Anything that is not plain is `None`, and the request goes to the assistant as before.

use crate::adjust::{current_value, plain_name, quoted, targets};
use crate::inspect::{InspectedPart, Inspection};
use crate::protocol::{Command, needs_name, may_run};
use crate::source::{Parameter, ParameterOverride};

/// More than this is an explanation, not a command.
const MOST_WORDS: usize = 16;
/// Scoring grows with every option.
const MOST_OPTIONS: usize = 40;
/// Names listed in one option of the first question.
const MOST_NAMES: usize = 6;
const LONGEST_NAME: usize = 60;
/// Grams in a cubic centimetre of PLA.
const PLA: f64 = 1.24;

/// What the request can be about.
#[derive(uniffi::Record, Clone, Debug, PartialEq)]
pub struct CommandPlace {
    /// Whether a model with something in it is open.
    pub has_model: bool,
    pub can_undo: bool,
    pub can_redo: bool,
    /// The parts by the names people read. The same name twice means both.
    pub parts: Vec<String>,
    /// The other projects, newest first.
    pub projects: Vec<String>,
    pub parameters: Vec<Parameter>,
}

#[derive(uniffi::Record, Clone, Debug, PartialEq)]
pub struct CommandOption {
    pub command: Command,
    /// What the decision model reads.
    pub meaning: String,
}

#[derive(uniffi::Record, Clone, Debug, PartialEq)]
pub struct CommandRequest {
    /// What the decision model reads.
    pub text: String,
    pub options: Vec<CommandOption>,
}

/// The second question, about a command that names something.
#[derive(uniffi::Record, Clone, Debug, PartialEq)]
pub struct CommandDetail {
    pub question: String,
    /// The last one is that none of the others is meant.
    pub options: Vec<String>,
}

// The decision model was trained with these words. Changing one changes how well it answers.
const MEANINGS: [(Command, &str); 25] = [
    (Command::Undo, "Take back the last change."),
    (Command::Redo, "Do the change again that was taken back."),
    (Command::Parameters, "Show the parameters: the sliders for the sizes."),
    (Command::Parts, "Show the list of parts."),
    (Command::Conversation, "Show the conversation so far."),
    (Command::Room, "Show the model in the room through the camera."),
    (Command::Projects, "Go to the list of projects."),
    (Command::Settings, "Open the settings and the account."),
    (Command::Examples, "Show the examples."),
    (Command::Dark, "Make the app dark."),
    (Command::Light, "Make the app light."),
    (Command::System, "Let the app be light or dark as the phone is."),
    (Command::LinesOn, "Draw the lines on the edges of the model."),
    (Command::LinesOff, "Hide the lines on the edges of the model."),
    (Command::GridOn, "Show the grid on the ground."),
    (Command::GridOff, "Hide the grid on the ground."),
    (Command::Open, "Open another project"),
    (Command::Rename, "Give this project the name that is said."),
    (Command::Height, "Say how tall it is, or a part of it."),
    (Command::Size, "Say how big, wide or long it is, or a part of it."),
    (Command::Count, "Say how many separate pieces it has."),
    (Command::Material, "Say what it weighs, its volume or how much material it takes."),
    (Command::Value, "Say what one of its values is now"),
    (Command::Part, "Show, select or look closer at one part"),
    (Command::Whole, "Show the whole model again."),
];

/// What the first question asks.
#[uniffi::export]
pub fn command_question() -> String {
    "What should the app do?".into()
}

/// The last option of the first question.
#[uniffi::export]
pub fn command_nothing() -> String {
    "None of these: a change to the model, a new model, advice, or something else.".into()
}

/// Prepare a request, or `None` when it cannot be a command. `context` says what is selected, in a sentence.
#[uniffi::export]
pub fn command_request(words: String, context: String, place: CommandPlace) -> Option<CommandRequest> {
    let words = words.split_whitespace().collect::<Vec<_>>();
    if words.is_empty() || words.len() > MOST_WORDS {
        return None;
    }
    // Undo is offered when there is nothing to undo, so that “undo” is not taken for something else. It is refused later.
    let is_there = |command: Command| match command {
        Command::Open => !place.projects.is_empty(),
        Command::Value => place.has_model && !place.parameters.is_empty(),
        Command::Part => place.has_model && !place.parts.is_empty(),
        Command::Projects | Command::Settings | Command::Examples | Command::Dark | Command::Light | Command::System => true,
        _ => place.has_model,
    };
    let words = words.join(" ");
    let meaning = |command: Command, meaning: &str| match command {
        Command::Open | Command::Part => with_names(meaning, names(command, &place), &words),
        Command::Value => with_names(meaning, place.parameters.iter().map(|p| plain_name(&p.name)).collect(), &words),
        _ => meaning.to_owned(),
    };
    let options = MEANINGS.iter().filter(|(command, _)| is_there(*command));
    let context = if context.is_empty() { context } else { format!("{context} ") };
    Some(CommandRequest {
        text: format!("{context}The person says: {words}"),
        options: options.map(|(command, text)| CommandOption { command: *command, meaning: meaning(*command, text) }).collect(),
    })
}

/// “Show one part: Tray, Cup.” Only with the names can a request for “the divider” be told from any other. Those that share
/// a word with the request come first, because there is not room for all.
fn with_names(meaning: &str, mut names: Vec<String>, words: &str) -> String {
    let said: Vec<String> = words.to_lowercase().split(|c: char| !c.is_alphanumeric()).filter(|w| w.len() > 2).map(stem).collect();
    let is_said = |name: &String| name.to_lowercase().split(|c: char| !c.is_alphanumeric()).any(|w| said.contains(&stem(w)));
    names.sort_by_key(|name| !is_said(name));
    names.truncate(MOST_NAMES);
    format!("{meaning}: {}.", names.join(", "))
}

/// “walls” and “wall” are the same word here.
fn stem(word: &str) -> String {
    word.strip_suffix('s').unwrap_or(word).to_owned()
}

fn names(command: Command, place: &CommandPlace) -> Vec<String> {
    let mut names: Vec<String> = Vec::new();
    match command {
        Command::Height | Command::Size | Command::Part => {
            for part in &place.parts {
                if !names.contains(part) {
                    names.push(part.clone());
                }
            }
        }
        Command::Open => names.clone_from(&place.projects),
        _ => {}
    }
    names
}

/// What to ask next, or `None` when the first answer says it all. The answer's place goes to [`command_settle`].
#[uniffi::export]
pub fn command_detail(command: Command, place: CommandPlace) -> Option<CommandDetail> {
    let (question, mut options, nothing) = match command {
        Command::Open => ("Which project is meant?", names(command, &place), "None of these projects."),
        Command::Part => ("Which part is meant?", names(command, &place), "None of these parts."),
        Command::Height | Command::Size => ("Which part is meant?", names(command, &place), "The whole model."),
        Command::Value => {
            let values = place.parameters.iter().filter_map(|p| targets(p).into_iter().next()).map(|t| t.meaning).collect();
            ("Which value is asked about?", values, "None of these values.")
        }
        _ => return None,
    };
    options.truncate(MOST_OPTIONS);
    if options.is_empty() {
        return None;
    }
    options.push(nothing.into());
    Some(CommandDetail { question: question.into(), options })
}

/// A command that is sure enough to run.
#[derive(uniffi::Record, Clone, Debug, PartialEq)]
pub struct SettledCommand {
    pub command: Command,
    /// The part, the parameter or the new name. For a project, use `place`.
    pub name: Option<String>,
    /// Which of the projects.
    pub place: Option<u32>,
}

/// `detail` is the place of the second answer and `detail_likelihood` its likelihood, if there was a second question.
/// Likelihoods are in thousandths.
#[uniffi::export]
pub fn command_settle(
    words: String,
    place: CommandPlace,
    command: Command,
    likelihood: u32,
    detail: Option<u32>,
    detail_likelihood: u32,
) -> Option<SettledCommand> {
    let asked = command_detail(command, place.clone());
    let detail_likelihood = if asked.is_some() { detail_likelihood } else { 1_000 };
    let name = match (command, detail) {
        (Command::Rename, _) => new_name(&words),
        (Command::Value, Some(at)) => place.parameters.get(at as usize).map(|p| p.name.clone()),
        (_, Some(at)) => names(command, &place).into_iter().take(MOST_OPTIONS).nth(at as usize),
        _ => None,
    };
    let at = if command == Command::Open { detail } else { None };
    if needs_name(command) && name.is_none() {
        return None;
    }
    may_run(command, likelihood, detail_likelihood, place.has_model, place.can_undo, place.can_redo)
        .then_some(SettledCommand { command, name, place: at })
}

/// The name in “call it Pen holder”.
fn new_name(words: &str) -> Option<String> {
    let words = words.split_whitespace().collect::<Vec<_>>().join(" ");
    let name = if words.contains(['"', '“', '”', '„']) {
        quoted(&words)?
    } else {
        let lower = words.to_lowercase();
        // Lower case can be longer in some scripts, and then the places differ.
        if lower.len() != words.len() {
            return None;
        }
        let announced = [" called ", " named ", " to ", "call it ", "name it ", "call this one ", "name this one ", "rename this one ", "call this ", "name this ", "rename it ", "rename this ", " as ", "title it "];
        let start = announced.iter().find_map(|word| lower.find(word).map(|at| at + word.len()))?;
        let rest = words.get(start..)?;
        let end = [" please", " instead", " thanks", " now"].iter().find_map(|word| rest.to_lowercase().strip_suffix(word).map(str::len));
        rest.get(..end.unwrap_or(rest.len()))?.to_owned()
    };
    let name = name.trim().trim_end_matches(['.', '!', '?', ',']).trim();
    let first = name.chars().next()?;
    (name.chars().count() <= LONGEST_NAME).then(|| first.to_uppercase().chain(name.chars().skip(1)).collect())
}

// ---------------------------------------------------------------- answers ----

fn round(value: f64) -> String {
    let places = if value.abs() < 10.0 { 100.0 } else { 10.0 };
    ((value * places).round() / places + 0.0).to_string()
}

/// The box around every part of one name, or around the whole model.
fn sides(parts: &[InspectedPart], title: Option<&str>, called: impl Fn(&InspectedPart) -> String) -> Option<[f64; 3]> {
    let mut found: Option<[(f64, f64); 3]> = None;
    for part in parts.iter().filter(|p| title.is_none_or(|t| called(p) == t)) {
        let (min, max) = (part.min.first_chunk::<3>()?, part.max.first_chunk::<3>()?);
        let boxed = found.get_or_insert(std::array::from_fn(|axis| (min[axis], max[axis])));
        for axis in 0..3 {
            boxed[axis] = (boxed[axis].0.min(min[axis]), boxed[axis].1.max(max[axis]));
        }
    }
    found.map(|sides| sides.map(|(low, high)| high - low))
}

/// The sentence that answers a question about the model, or `None` when it was not measured.
///
/// `title` is the part the question is about, and `titles` are the names people read for `inspection.parts`, in order.
#[uniffi::export]
pub fn command_answer(command: Command, inspection: Inspection, title: Option<String>, titles: Vec<String>) -> Option<String> {
    let title = title.as_deref();
    let called = |part: &InspectedPart| {
        inspection.parts.iter().position(|p| p == part).and_then(|at| titles.get(at)).cloned().unwrap_or_default()
    };
    let (subject, is_many) = match title {
        None => ("It".to_owned(), false),
        Some(title) => (format!("The {}", title.to_lowercase()), title.ends_with('s') && !title.ends_with("ss")),
    };
    let is = if is_many { "are" } else { "is" };
    match command {
        Command::Height => sides(&inspection.parts, title, called).map(|s| format!("{subject} {is} {} mm tall.", round(s[2]))),
        Command::Size => sides(&inspection.parts, title, called)
            .map(|[x, y, z]| format!("{subject} {is} {} mm wide, {} mm deep and {} mm tall.", round(x), round(y), round(z))),
        Command::Count => match inspection.bodies {
            0 => None,
            1 => Some("It is one piece.".into()),
            count => Some(format!("It has {count} separate pieces.")),
        },
        Command::Material => inspection.volume.filter(|v| *v > 0.0).map(|volume| {
            let solid = volume / 1_000.0;
            format!("It is {} cm³ of material. Printed solid in PLA it weighs about {} g, and less with a loose filling.", round(solid), round(solid * PLA))
        }),
        _ => None,
    }
}

/// The sentence that says what a parameter is now.
#[uniffi::export]
pub fn command_value(name: String, parameters: Vec<Parameter>, overrides: Vec<ParameterOverride>) -> Option<String> {
    let parameter = parameters.iter().find(|p| p.name == name)?;
    let title = plain_name(&parameter.name);
    let first = title.chars().next()?;
    Some(format!("{}{}: {}", first.to_uppercase(), &title[first.len_utf8()..], current_value(parameter, &overrides)))
}
