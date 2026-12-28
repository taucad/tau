//! A request for something new gets its project as soon as there is a name for it, while the assistant still thinks.
//!
//! The assistant can ask for a new project too, or open another one, at any moment. Whatever comes first, one request
//! gets one project for its new model, and none is left behind empty.

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[cfg_attr(not(kani), derive(uniffi::Enum))]
pub enum Placing {
    /// The app makes no project by itself.
    Idle,
    /// A name was asked for.
    Naming,
    /// There is a name, and the project is being made.
    Making,
    /// The project is there. The assistant has not been told.
    Early,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[cfg_attr(not(kani), derive(uniffi::Enum))]
pub enum PlacingEvent {
    Began { has_project: bool },
    /// The answer to the question for a name. There is none when nothing new is asked for, or when nobody answered.
    Named { found: bool, has_project: bool },
    Made { succeeded: bool },
    /// The assistant wants a new project. `is_empty` is whether the open one has no model yet.
    NewWanted { is_empty: bool },
    /// The assistant wants to open another project.
    OtherWanted { is_empty: bool },
    Ended,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[cfg_attr(not(kani), derive(uniffi::Enum))]
pub enum PlacingEffect {
    None,
    /// Ask for a name.
    Ask,
    /// Make the project under the name that came.
    Make,
    /// The project is being made. Ask again when it is there.
    Wait,
    /// The assistant gets the project that was made for it.
    Take,
    /// The assistant makes or opens one by itself. A name that is still to come is not wanted any more.
    Own,
    /// The same, and the project that was made for it goes, because nothing was made in it.
    Replace,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[cfg_attr(not(kani), derive(uniffi::Record))]
pub struct PlacingStep {
    pub next: Placing,
    pub effect: PlacingEffect,
}

#[cfg_attr(not(kani), uniffi::export)]
pub fn placing_step(state: Placing, event: PlacingEvent) -> PlacingStep {
    use Placing::{Early, Idle, Making, Naming};
    let (next, effect) = match (state, event) {
        // The one that is being made belongs to the request before, which waits for it.
        (Making, PlacingEvent::Began { .. } | PlacingEvent::Named { .. } | PlacingEvent::Ended) => (Making, PlacingEffect::None),
        (_, PlacingEvent::Began { has_project: false }) => (Naming, PlacingEffect::Ask),
        (Naming, PlacingEvent::Named { found: true, has_project: false }) => (Making, PlacingEffect::Make),
        (Naming, PlacingEvent::Named { .. }) => (Idle, PlacingEffect::None),
        (Making, PlacingEvent::Made { succeeded }) => (if succeeded { Early } else { Idle }, PlacingEffect::None),
        (Making, PlacingEvent::NewWanted { .. } | PlacingEvent::OtherWanted { .. }) => (Making, PlacingEffect::Wait),
        (Early, PlacingEvent::NewWanted { is_empty: true }) => (Idle, PlacingEffect::Take),
        (Early, PlacingEvent::OtherWanted { is_empty: true }) => (Idle, PlacingEffect::Replace),
        (_, PlacingEvent::NewWanted { .. } | PlacingEvent::OtherWanted { .. }) => (Idle, PlacingEffect::Own),
        (_, PlacingEvent::Began { .. } | PlacingEvent::Ended) => (Idle, PlacingEffect::None),
        (_, PlacingEvent::Named { .. } | PlacingEvent::Made { .. }) => (state, PlacingEffect::None),
    };
    PlacingStep { next, effect }
}
