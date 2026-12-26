//! Reading a request that only asks the app to do something, or asks for something it has measured, without a language
//! model.
//!
//! The decision model on the device says which of the things in [`ErrandKind`] is meant, or none, and then which part,
//! project or value it is about. It never writes anything. Every errand can be done again or taken back, and none of
//! them changes a shape.

use crate::adjust::meaning;
use crate::protocol::is_sure;
use crate::source::Parameter;

/// Longer requests ask for more than one of these.
const MOST_WORDS: usize = 14;
const MOST_CHOICES: usize = 40;

/// What the app can do or say by itself.
#[derive(uniffi::Enum, Clone, Copy, Debug, PartialEq, Eq, Hash)]
pub enum ErrandKind {
    Undo,
    Redo,
    ShowModel,
    ShowParameters,
    ShowParts,
    ShowConversation,
    ShowRoom,
    ShowProjects,
    ShowExamples,
    ShowSettings,
    OpenProject,
    LightAppearance,
    DarkAppearance,
    SystemAppearance,
    LinesOn,
    LinesOff,
    GridOn,
    GridOff,
    SelectPart,
    SayHeight,
    SayWidth,
    SayDepth,
    SaySize,
    SayPieces,
    SayVolume,
    SayValue,
}

/// What is there to be asked about.
#[derive(uniffi::Record, Clone, Debug, PartialEq)]
pub struct ErrandPlace {
    /// Whether a model is open that has a shape.
    pub has_model: bool,
    /// Whether a project is open, with a model or without.
    pub is_open: bool,
    /// The names of its parts, as the screen shows them.
    pub parts: Vec<String>,
    /// The names of the other projects.
    pub projects: Vec<String>,
    pub parameters: Vec<Parameter>,
}

/// A question for the decision model. The last option is always that none of the others is meant.
#[derive(uniffi::Record, Clone, Debug, PartialEq)]
pub struct ErrandQuestion {
    pub question: String,
    pub about: String,
    pub options: Vec<String>,
}

/// What a request asks for, once every part of it is sure.
#[derive(uniffi::Record, Clone, Debug, PartialEq)]
pub struct Errand {
    pub kind: ErrandKind,
    /// The place of the part, project or parameter value it is about, in the list it came from.
    pub item: Option<u32>,
}

// The decision model was trained with these words. Changing one changes how well it answers.
impl ErrandKind {
    const ALL: [(Self, &str); 26] = [
        (Self::Undo, "Undo: take back the last change."),
        (Self::Redo, "Redo: bring back the change that was undone."),
        (Self::ShowModel, "Show only the model, and close what is open over it."),
        (Self::ShowParameters, "Open the parameters: the sliders and switches."),
        (Self::ShowParts, "Open the list of all the parts."),
        (Self::ShowConversation, "Open the conversation: what was said before."),
        (Self::ShowRoom, "Show the model in the real room, through the camera (AR)."),
        (Self::ShowProjects, "Leave this project and go to the list of projects."),
        (Self::ShowExamples, "Open the examples: finished models to start from."),
        (Self::ShowSettings, "Open the settings and the account."),
        (Self::OpenProject, "Open another project, by its name."),
        (Self::LightAppearance, "Make the app light."),
        (Self::DarkAppearance, "Make the app dark."),
        (Self::SystemAppearance, "Let the app be light or dark as the phone is."),
        (Self::LinesOn, "Draw the lines on the edges of the model."),
        (Self::LinesOff, "Hide the lines on the edges of the model."),
        (Self::GridOn, "Draw the grid on the ground."),
        (Self::GridOff, "Hide the grid on the ground."),
        (Self::SelectPart, "Point out one part of the model: which one or where it is."),
        (Self::SayHeight, "Say how tall the whole model is."),
        (Self::SayWidth, "Say how wide the whole model is."),
        (Self::SayDepth, "Say how deep the whole model is, from front to back."),
        (Self::SaySize, "Say how big the whole model is."),
        (Self::SayPieces, "Say how many separate pieces the model is."),
        (Self::SayVolume, "Say how much material the model takes: its volume or weight."),
        (Self::SayValue, "Say what one size or setting of the model is now."),
    ];

    /// Whether the app can do it here.
    fn is_possible(self, place: &ErrandPlace) -> bool {
        match self {
            Self::ShowExamples | Self::ShowSettings | Self::LightAppearance | Self::DarkAppearance | Self::SystemAppearance => true,
            Self::OpenProject => !place.projects.is_empty(),
            Self::ShowConversation | Self::ShowProjects | Self::Undo | Self::Redo => place.is_open,
            Self::SelectPart => place.has_model && !place.parts.is_empty(),
            Self::SayValue => place.has_model && !place.parameters.is_empty(),
            _ => place.has_model,
        }
    }

    fn possible(place: &ErrandPlace) -> Vec<(Self, &'static str)> {
        Self::ALL.into_iter().filter(|(kind, _)| kind.is_possible(place)).collect()
    }
}

/// The first question about a request, or `None` when it cannot be an errand.
#[uniffi::export]
pub fn errand_question(words: String, place: ErrandPlace) -> Option<ErrandQuestion> {
    let words: Vec<&str> = words.split_whitespace().collect();
    if words.is_empty() || words.len() > MOST_WORDS {
        return None;
    }
    let open = if place.has_model {
        "A model is open."
    } else if place.is_open {
        "An empty project is open."
    } else {
        "The list of projects is open."
    };
    let options = ErrandKind::possible(&place).into_iter().map(|(_, text)| text.to_owned());
    Some(ErrandQuestion {
        question: "What does the person want from the app?".into(),
        about: format!("{open} The person says: {}", words.join(" ")),
        options: options.chain(["None of these: to make or change something, to get advice, or more than one thing.".into()]).collect(),
    })
}

/// The question that follows the answer to the first one, when something has to be named.
#[uniffi::export]
pub fn errand_detail(words: String, place: ErrandPlace, answer: u32) -> Option<ErrandQuestion> {
    let (kind, _) = *ErrandKind::possible(&place).get(answer as usize)?;
    let (question, names) = match kind {
        ErrandKind::SelectPart => ("Which part is meant?", place.parts),
        ErrandKind::OpenProject => ("Which project is meant?", place.projects),
        ErrandKind::SayValue => ("Which of these is asked about?", place.parameters.iter().map(|p| meaning(p, "").1).collect()),
        _ => return None,
    };
    let names = names.into_iter().take(MOST_CHOICES).chain(["None of these.".into()]).collect();
    let words = words.split_whitespace().collect::<Vec<_>>().join(" ");
    Some(ErrandQuestion { question: question.into(), about: format!("The person says: {words}"), options: names })
}

/// What to do, or `None` when the assistant should have the request. Likelihoods are in thousandths; `detail` answers
/// [`errand_detail`] when that asks something.
#[uniffi::export]
pub fn errand_settle(words: String, place: ErrandPlace, answer: u32, likelihood: u32, detail: Option<u32>, detail_likelihood: u32) -> Option<Errand> {
    let (kind, _) = *ErrandKind::possible(&place).get(answer as usize)?;
    // A number asks for a value, unless it is in a name.
    if !matches!(kind, ErrandKind::OpenProject | ErrandKind::SelectPart) && words.contains(|c: char| c.is_ascii_digit()) {
        return None;
    }
    match errand_detail(words, place, answer) {
        None => is_sure(likelihood, 1_000).then_some(Errand { kind, item: None }),
        Some(asked) => {
            let item = detail.filter(|item| (*item as usize) + 1 < asked.options.len())?;
            is_sure(likelihood, detail_likelihood).then_some(Errand { kind, item: Some(item) })
        }
    }
}

/// What people would call a parameter, in the middle of a sentence.
#[uniffi::export]
pub fn parameter_title(parameter: Parameter) -> String {
    meaning(&parameter, "").0
}
