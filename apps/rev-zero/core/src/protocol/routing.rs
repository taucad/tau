//! Where the app goes: which view of a model is open, and what has to make room for it.
//!
//! The person and the assistant open the same views. Only one thing lies over a model at a time. The conversation is the
//! exception, because whoever was asked to open something is still answering there.

#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
#[cfg_attr(not(kani), derive(uniffi::Enum))]
#[cfg_attr(kani, derive(kani::Arbitrary))]
pub enum Destination {
    Model,
    Parameters,
    Parts,
    Conversation,
    History,
    /// The model in the person's room, through the camera.
    Room,
    Projects,
    Settings,
    ProjectSettings,
    /// The model and its ideas side by side.
    Compare,
    Reports,
    /// The circuit beside a board on the desk.
    Bench,
}

pub const DESTINATIONS: [Destination; 12] = [
    Destination::Model,
    Destination::Parameters,
    Destination::Parts,
    Destination::Conversation,
    Destination::History,
    Destination::Room,
    Destination::Projects,
    Destination::Settings,
    Destination::ProjectSettings,
    Destination::Compare,
    Destination::Reports,
    Destination::Bench,
];

/// What can be open about a model. The conversation lies over it. The others cover its lower half, or stand beside it on
/// a wide screen.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
#[cfg_attr(not(kani), derive(uniffi::Enum))]
#[cfg_attr(kani, derive(kani::Arbitrary))]
pub enum Panel {
    Parameters,
    Parts,
    Conversation,
    /// It is opened from the project's title.
    History,
    /// The circuit beside a board on the desk. It is offered where there is a circuit.
    Bench,
}

/// What lies on top of everything else.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
#[cfg_attr(not(kani), derive(uniffi::Enum))]
#[cfg_attr(kani, derive(kani::Arbitrary))]
pub enum OnTop {
    Settings,
    ProjectSettings,
    Reports,
    Ideas,
}

/// What is on the screen.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[cfg_attr(not(kani), derive(uniffi::Record))]
#[cfg_attr(kani, derive(kani::Arbitrary))]
pub struct OnScreen {
    pub panel: Option<Panel>,
    /// A session is open, or the page of them.
    pub at_sessions: bool,
    /// The list of projects has been pulled in, over an open one.
    pub has_list: bool,
    pub in_room: bool,
    pub on_top: Option<OnTop>,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[cfg_attr(not(kani), derive(uniffi::Record))]
#[cfg_attr(kani, derive(kani::Arbitrary))]
pub struct ScreenFacts {
    pub has_project: bool,
    /// The device can show a model in the room.
    pub has_room: bool,
    /// How many versions of the model stand beside each other, the main one included.
    pub ideas: u32,
    /// Something in the model says that it is a circuit.
    pub has_circuit: bool,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[cfg_attr(not(kani), derive(uniffi::Enum))]
pub enum ScreenMove {
    /// There is no way there, and nothing on the screen moves.
    Nowhere(WhyNowhere),
    /// The screen becomes this.
    Here(OnScreen),
    /// No project is open, so the page of all projects is shown under it.
    AllProjects(OnScreen),
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[cfg_attr(not(kani), derive(uniffi::Enum))]
pub enum WhyNowhere {
    NoProject,
    NoRoom,
    NothingToCompare,
    NoCircuit,
}

fn why_nowhere(to: Destination, facts: ScreenFacts) -> Option<WhyNowhere> {
    match to {
        Destination::Projects | Destination::Settings => None,
        Destination::Room if !facts.has_room => Some(WhyNowhere::NoRoom),
        _ if !facts.has_project => Some(WhyNowhere::NoProject),
        Destination::Compare if facts.ideas < 2 => Some(WhyNowhere::NothingToCompare),
        Destination::Bench if !facts.has_circuit => Some(WhyNowhere::NoCircuit),
        _ => None,
    }
}

/// `on` is what is on the screen now.
#[cfg_attr(not(kani), uniffi::export)]
pub fn screen_after(to: Destination, on: OnScreen, facts: ScreenFacts) -> ScreenMove {
    if let Some(why) = why_nowhere(to, facts) {
        return ScreenMove::Nowhere(why);
    }
    // The answer stays in sight.
    let talk = on.panel.filter(|panel| *panel == Panel::Conversation);
    let mut next = OnScreen { at_sessions: on.at_sessions && to == Destination::Conversation, on_top: None, ..on };
    // Whatever lies on top does so over the list as well as over the model.
    let top = match to {
        Destination::Settings => Some(OnTop::Settings),
        Destination::ProjectSettings => Some(OnTop::ProjectSettings),
        Destination::Reports => Some(OnTop::Reports),
        _ => None,
    };
    if top.is_some() {
        return ScreenMove::Here(OnScreen { panel: talk, on_top: top, ..next });
    }
    if to == Destination::Projects {
        let next = OnScreen { panel: talk, in_room: false, has_list: facts.has_project, ..next };
        return if facts.has_project { ScreenMove::Here(next) } else { ScreenMove::AllProjects(next) };
    }
    next.has_list = false;
    // A panel opens over the room as well as over the model.
    match to {
        Destination::Room => next.in_room = true,
        Destination::Model => next.in_room = false,
        _ => {}
    }
    next.panel = match to {
        Destination::Parameters => Some(Panel::Parameters),
        Destination::Parts => Some(Panel::Parts),
        Destination::Conversation => Some(Panel::Conversation),
        Destination::History | Destination::Compare => Some(Panel::History),
        Destination::Bench => Some(Panel::Bench),
        _ => None,
    };
    if to == Destination::Compare {
        next.on_top = Some(OnTop::Ideas);
    }
    ScreenMove::Here(next)
}

/// The button of a panel opens it, and closes it again. A session has the place of all but the conversation, and makes room
/// for them: one that lay under a session was not in sight, so its button opens it.
#[cfg_attr(not(kani), uniffi::export)]
pub fn panel_pressed(pressed: Panel, on: OnScreen) -> OnScreen {
    let was_covered = on.at_sessions && pressed != Panel::Conversation;
    let closes = on.panel == Some(pressed) && !was_covered;
    OnScreen { panel: if closes { None } else { Some(pressed) }, at_sessions: on.at_sessions && !was_covered, ..on }
}

/// Which panels have a button. The history and the bench take the place of the parts while they are open, or the box to write in would have
/// no room.
#[cfg_attr(not(kani), uniffi::export)]
pub fn panel_buttons(open: Option<Panel>) -> Vec<Panel> {
    let third = open.filter(|panel| matches!(panel, Panel::History | Panel::Bench)).unwrap_or(Panel::Parts);
    vec![Panel::Parameters, third, Panel::Conversation]
}

/// The word an assistant asks for it with.
#[cfg_attr(not(kani), uniffi::export)]
pub fn destination_word(to: Destination) -> String {
    match to {
        Destination::Model => "model",
        Destination::Parameters => "parameters",
        Destination::Parts => "parts",
        Destination::Conversation => "conversation",
        Destination::History => "history",
        Destination::Room => "room",
        Destination::Projects => "projects",
        Destination::Settings => "settings",
        Destination::ProjectSettings => "project_settings",
        Destination::Compare => "compare",
        Destination::Reports => "reports",
        Destination::Bench => "bench",
    }
    .into()
}

#[cfg_attr(not(kani), uniffi::export)]
pub fn destinations() -> Vec<Destination> {
    DESTINATIONS.to_vec()
}
