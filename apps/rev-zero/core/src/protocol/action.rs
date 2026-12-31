//! Everything a person can do, once. A menu bar, a toolbar, a button, a key and a spoken word are doors to the same entry.
//!
//! A shell asks four things of an entry and decides none of them: what it is called, in which menu it is, which key it
//! has, and how it stands now. An entry is offered, or it is off and says why, or this device can never do it and it is
//! not there. Only the device decides the last, so a menu keeps its shape whatever happens (`proofs/src/action.rs`).

use super::command::Command;

#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
#[cfg_attr(not(kani), derive(uniffi::Enum))]
#[cfg_attr(kani, derive(kani::Arbitrary))]
pub enum Act {
    NewProject,
    FindProject,
    Projects,
    Examples,
    Artifacts,
    /// The list of projects beside what is open.
    List,
    Settings,
    Undo,
    Redo,
    Parameters,
    Parts,
    /// The parts to buy or make, of which a tap puts one beside the model.
    Catalogue,
    Conversation,
    History,
    /// Every test of the model, on one page.
    Checks,
    /// The circuit beside a board on the desk.
    Bench,
    Room,
    /// All of the model at once, in the middle.
    Fit,
    /// Every part again, after some were shown alone.
    Whole,
    Lines,
    Grid,
    /// Things fall, and a part is pulled by hand.
    Gravity,
    /// Works out what the project asks of its model, such as how hot it gets.
    Check,
    Rename,
    ProjectSettings,
    Share,
    ResetParameters,
    /// To the words of a request.
    Write,
    Photos,
    Files,
    Dictate,
    Talk,
    Stop,
    Model,
    Kernel,
    Team,
}

/// In the order of the menus.
pub const ACTS: [Act; 36] = [
    Act::NewProject,
    Act::Projects,
    Act::Examples,
    Act::Artifacts,
    Act::Rename,
    Act::ProjectSettings,
    Act::Share,
    Act::Settings,
    Act::Undo,
    Act::Redo,
    Act::FindProject,
    Act::List,
    Act::Parameters,
    Act::Parts,
    Act::Catalogue,
    Act::Conversation,
    Act::History,
    Act::Checks,
    Act::Bench,
    Act::Room,
    Act::Fit,
    Act::Whole,
    Act::Lines,
    Act::Grid,
    Act::Gravity,
    Act::Check,
    Act::ResetParameters,
    Act::Write,
    Act::Photos,
    Act::Files,
    Act::Dictate,
    Act::Talk,
    Act::Stop,
    Act::Model,
    Act::Kernel,
    Act::Team,
];

/// The menus of a bar, as a person knows them from other apps.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[cfg_attr(not(kani), derive(uniffi::Enum))]
pub enum ActMenu {
    /// The one with the app's name.
    App,
    File,
    Edit,
    View,
    Assistant,
}

/// A key held with ⌘, or with Ctrl where there is no ⌘. `key` is what stands on it, in ASCII and small.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[cfg_attr(not(kani), derive(uniffi::Record))]
#[cfg_attr(kani, derive(kani::Arbitrary))]
pub struct Shortcut {
    pub key: u8,
    pub shift: bool,
    pub option: bool,
}

/// What is so now, as far as it decides what can be done.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[cfg_attr(not(kani), derive(uniffi::Record))]
#[cfg_attr(kani, derive(kani::Arbitrary))]
pub struct ActFacts {
    pub device: ActDevice,
    pub has_projects: bool,
    /// A project is open.
    pub has_project: bool,
    /// And it has a model that was built.
    pub has_model: bool,
    pub is_building: bool,
    /// A file is being made to be shared.
    pub is_sharing: bool,
    pub can_undo: bool,
    pub can_redo: bool,
    pub has_parameters: bool,
    /// One of them is not as the assistant set it.
    pub has_changed_parameters: bool,
    /// The project has a circuit in it.
    pub has_circuit: bool,
    /// Some parts are shown alone.
    pub is_apart: bool,
    pub is_in_room: bool,
    /// What is shown cannot be changed: an earlier version, or one that waits for an answer.
    pub is_fixed: bool,
    /// Physics is on.
    pub is_falling: bool,
    /// The project has a study of its model.
    pub has_studies: bool,
    /// One of them is being worked out, or its result is on the model.
    pub is_checking: bool,
    /// The list has the room to stand beside what is open.
    pub fits_list: bool,
    /// How many more pictures the next request takes.
    pub pictures_left: u32,
    pub is_working: bool,
    /// The microphone is in use.
    pub is_hearing: bool,
    /// Tau offers a spoken conversation to this person now.
    pub has_voice: bool,
}

/// What the device can do at all. It does not change while the app runs.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[cfg_attr(not(kani), derive(uniffi::Record))]
#[cfg_attr(kani, derive(kani::Arbitrary))]
pub struct ActDevice {
    /// It can lay a model over the picture of its camera.
    pub sees_room: bool,
    /// It has a microphone and can turn speech into words.
    pub hears: bool,
    /// It can work out how a model does.
    pub checks: bool,
}

/// Why something is off now.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[cfg_attr(not(kani), derive(uniffi::Enum))]
#[cfg_attr(kani, derive(kani::Arbitrary))]
pub enum WhyOff {
    NoProjects,
    NoProject,
    NoModel,
    Building,
    Sharing,
    NothingToUndo,
    NothingToRedo,
    NoParameters,
    NothingChanged,
    NoCircuit,
    AllShown,
    InRoom,
    Apart,
    Fixed,
    Falling,
    NoStudies,
    Checking,
    NoRoomForList,
    EnoughPictures,
    NothingRuns,
    Hearing,
    NoVoice,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[cfg_attr(not(kani), derive(uniffi::Enum))]
pub enum ActStands {
    Offered,
    Off { why: WhyOff },
    /// This device can never do it.
    Absent,
}

/// How an entry stands. The first thing that is in its way is the reason, and the one that a person can do most about
/// comes first.
#[cfg_attr(not(kani), uniffi::export)]
pub fn act_stands(act: Act, facts: ActFacts) -> ActStands {
    use WhyOff::*;
    let lacks = |checks: &[(bool, WhyOff)]| {
        for (holds, why) in checks {
            if !holds {
                return ActStands::Off { why: *why };
            }
        }
        ActStands::Offered
    };
    let f = facts;
    match act {
        Act::Room if !f.device.sees_room => ActStands::Absent,
        Act::Dictate | Act::Talk if !f.device.hears => ActStands::Absent,
        Act::Checks if !f.device.checks => ActStands::Absent,
        // The page of checks has every study, and there is one way to it.
        Act::Check if f.device.checks => ActStands::Absent,

        Act::NewProject | Act::Examples | Act::Artifacts | Act::Settings | Act::Write | Act::Model | Act::Kernel | Act::Team => ActStands::Offered,
        Act::Projects | Act::FindProject => lacks(&[(f.has_projects, NoProjects)]),
        Act::List => lacks(&[(f.fits_list, NoRoomForList)]),

        Act::Rename | Act::ProjectSettings | Act::Conversation | Act::History | Act::Parts => lacks(&[(f.has_project, NoProject)]),
        Act::Parameters => lacks(&[(f.has_project, NoProject), (f.has_parameters, NoParameters)]),
        Act::Bench => lacks(&[(f.has_project, NoProject), (f.has_circuit, NoCircuit)]),
        Act::ResetParameters => {
            lacks(&[(f.has_project, NoProject), (f.has_parameters, NoParameters), (f.has_changed_parameters, NothingChanged)])
        }
        Act::Undo => lacks(&[(f.has_project, NoProject), (f.can_undo, NothingToUndo)]),
        Act::Redo => lacks(&[(f.has_project, NoProject), (f.can_redo, NothingToRedo)]),
        // The way out is always open.
        Act::Room if f.is_in_room => ActStands::Offered,
        Act::Room => lacks(&[(f.has_project, NoProject), (f.has_model, NoModel)]),
        // In the room the person walks around the model.
        Act::Fit | Act::Lines | Act::Grid | Act::Checks => lacks(&[(f.has_project, NoProject), (f.has_model, NoModel), (!f.is_in_room, InRoom)]),
        // What it adds stands beside something.
        Act::Catalogue => lacks(&[(f.has_project, NoProject), (f.has_model, NoModel), (!f.is_in_room, InRoom), (!f.is_fixed, Fixed)]),
        Act::Whole => lacks(&[(f.has_project, NoProject), (f.has_model, NoModel), (f.is_apart, AllShown)]),
        Act::Gravity => lacks(&[
            (f.has_project, NoProject),
            (f.has_model, NoModel),
            (!f.is_in_room, InRoom),
            (!f.is_apart, Apart),
            (!f.is_fixed, Fixed),
            (!f.is_falling, Falling),
        ]),
        Act::Check => lacks(&[
            (f.has_project, NoProject),
            (f.has_model, NoModel),
            (f.has_studies, NoStudies),
            (!f.is_in_room, InRoom),
            (!f.is_apart, Apart),
            (!f.is_fixed, Fixed),
            (!f.is_falling, Falling),
            (!f.is_checking, Checking),
        ]),
        Act::Share => {
            lacks(&[(f.has_project, NoProject), (f.has_model, NoModel), (!f.is_building, Building), (!f.is_sharing, Sharing)])
        }

        Act::Photos | Act::Files => lacks(&[(f.pictures_left > 0, EnoughPictures)]),
        Act::Dictate => lacks(&[(!f.is_hearing, Hearing)]),
        Act::Talk => lacks(&[(f.has_voice, NoVoice), (!f.is_hearing, Hearing)]),
        Act::Stop => lacks(&[(f.is_working, NothingRuns)]),
    }
}

/// Every entry is in one menu.
#[cfg_attr(not(kani), uniffi::export)]
pub fn act_menu(act: Act) -> ActMenu {
    use Act::*;
    match act {
        Settings => ActMenu::App,
        NewProject | Projects | Examples | Artifacts | Rename | ProjectSettings | Share => ActMenu::File,
        Undo | Redo | FindProject | Catalogue => ActMenu::Edit,
        List | Parameters | Parts | Conversation | History | Checks | Bench | Check | Room | Fit | Whole | Lines | Grid | Gravity | ResetParameters => ActMenu::View,
        Write | Photos | Files | Dictate | Talk | Stop | Model | Kernel | Team => ActMenu::Assistant,
    }
}

/// The key of an entry, where it has one. The usual ones are as in every app.
#[cfg_attr(not(kani), uniffi::export)]
pub fn act_shortcut(act: Act) -> Option<Shortcut> {
    let plain = |key| Some(Shortcut { key, shift: false, option: false });
    let shift = |key| Some(Shortcut { key, shift: true, option: false });
    let option = |key| Some(Shortcut { key, shift: false, option: true });
    match act {
        Act::NewProject => plain(b'n'),
        Act::Settings => plain(b','),
        Act::Undo => plain(b'z'),
        Act::Redo => shift(b'z'),
        Act::FindProject => plain(b'f'),
        Act::ProjectSettings => option(b','),
        Act::Share => shift(b'e'),
        Act::List => option(b's'),
        Act::Projects => plain(b'0'),
        Act::Parameters => plain(b'1'),
        Act::Parts => plain(b'2'),
        Act::Catalogue => plain(b'k'),
        Act::Conversation => plain(b'3'),
        Act::History => plain(b'4'),
        Act::Checks => plain(b'5'),
        Act::Bench => plain(b'6'),
        Act::Room => shift(b'r'),
        Act::Fit => plain(b'9'),
        Act::Whole => option(b'9'),
        Act::Lines => shift(b'l'),
        Act::Grid => plain(b'\''),
        Act::Write => plain(b'l'),
        Act::Photos => shift(b'a'),
        Act::Files => option(b'a'),
        Act::Dictate => shift(b'd'),
        Act::Talk => shift(b't'),
        Act::Stop => plain(b'.'),
        Act::Model => shift(b'm'),
        Act::Kernel => shift(b'k'),
        Act::Examples | Act::Artifacts | Act::Rename | Act::Gravity | Act::Check | Act::ResetParameters | Act::Team => None,
    }
}

/// Keys that the system or every text field has already. A Mac's, and what they do elsewhere is no different.
pub fn is_taken(shortcut: Shortcut) -> bool {
    match (shortcut.key, shortcut.shift, shortcut.option) {
        // Quit, close, minimise, hide, print, copy, cut, paste, select all, other window, Spotlight, and help.
        (b'q' | b'w' | b'm' | b'h' | b'p' | b'c' | b'x' | b'v' | b'a' | b'`' | b' ' | b'?', false, false) => true,
        // Log out, and pictures of the screen.
        (b'q' | b'3' | b'4' | b'5' | b'/' | b'?', true, _) => true,
        // Hide others, close all, minimise all, the Dock.
        (b'h' | b'w' | b'm' | b'd', _, true) => true,
        _ => false,
    }
}

/// The entry that a spoken or written command is a door to. The others set something to a value, or ask for one.
#[cfg_attr(not(kani), uniffi::export)]
pub fn act_of(command: Command) -> Option<Act> {
    match command {
        Command::Undo => Some(Act::Undo),
        Command::Redo => Some(Act::Redo),
        Command::Parameters => Some(Act::Parameters),
        Command::Parts => Some(Act::Parts),
        Command::Conversation => Some(Act::Conversation),
        Command::Room => Some(Act::Room),
        Command::Projects => Some(Act::Projects),
        Command::Settings => Some(Act::Settings),
        Command::Examples => Some(Act::Examples),
        Command::Rename => Some(Act::Rename),
        Command::Whole => Some(Act::Whole),
        _ => None,
    }
}

#[cfg(not(kani))]
#[uniffi::export]
pub fn acts() -> Vec<Act> {
    ACTS.to_vec()
}

/// What an entry is called, on every platform and in every place.
#[cfg(not(kani))]
#[uniffi::export]
pub fn act_title(act: Act) -> String {
    match act {
        Act::NewProject => "New project",
        Act::FindProject => "Search projects",
        Act::Projects => "Projects",
        Act::Examples => "Examples",
        Act::Artifacts => "Artifacts",
        Act::List => "Project list",
        Act::Settings => "Settings",
        Act::Undo => "Undo",
        Act::Redo => "Redo",
        Act::Parameters => "Parameters",
        Act::Parts => "Parts",
        Act::Catalogue => "Catalogue",
        Act::Conversation => "Conversation",
        Act::History => "History and ideas",
        Act::Checks => "Checks",
        Act::Bench => "Bench",
        Act::Room => "See it in the room",
        Act::Fit => "Fit to window",
        Act::Whole => "Show whole model",
        Act::Lines => "Lines on edges",
        Act::Grid => "Grid",
        Act::Gravity => "Turn on physics",
        Act::Check => "Check the model",
        Act::Rename => "Rename",
        Act::ProjectSettings => "Project settings",
        Act::Share => "Share",
        Act::ResetParameters => "Reset all parameters",
        Act::Write => "Write a request",
        Act::Photos => "Add photos",
        Act::Files => "Add files",
        Act::Dictate => "Dictate",
        Act::Talk => "Start a conversation",
        Act::Stop => "Stop",
        Act::Model => "Choose a model",
        Act::Kernel => "Choose a kernel",
        Act::Team => "Choose a team",
    }
    .into()
}

/// The reason in words, for a tooltip and for VoiceOver.
#[cfg(not(kani))]
#[uniffi::export]
pub fn why_off(why: WhyOff) -> String {
    match why {
        WhyOff::NoProjects => "There are no projects yet.",
        WhyOff::NoProject => "Open a project first.",
        WhyOff::NoModel => "There is no model yet.",
        WhyOff::Building => "The model is being built.",
        WhyOff::Sharing => "A file is being made.",
        WhyOff::NothingToUndo => "There is nothing to undo.",
        WhyOff::NothingToRedo => "There is nothing to redo.",
        WhyOff::NoParameters => "This model has no parameters.",
        WhyOff::NothingChanged => "No parameter was changed.",
        WhyOff::NoCircuit => "This project has no circuit.",
        WhyOff::AllShown => "The whole model is shown.",
        WhyOff::InRoom => "Not while the model is in the room.",
        WhyOff::Apart => "Only some parts are shown.",
        WhyOff::Fixed => "This version cannot be changed now.",
        WhyOff::Falling => "Physics is on.",
        WhyOff::NoStudies => "The project asks nothing of its model yet.",
        WhyOff::Checking => "A check is on.",
        WhyOff::NoRoomForList => "The window is too small for the list.",
        WhyOff::EnoughPictures => "A request takes no more pictures.",
        WhyOff::NothingRuns => "The assistant is not at work.",
        WhyOff::Hearing => "The microphone is in use.",
        WhyOff::NoVoice => "Spoken conversations are not available now.",
    }
    .into()
}
