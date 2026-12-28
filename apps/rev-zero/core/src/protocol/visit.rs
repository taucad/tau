//! The way from a tap on a project's picture to the project on the screen: which one is on its way, and what a tap or
//! a change of mind does meanwhile.

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[cfg_attr(not(kani), derive(uniffi::Enum))]
pub enum VisitStage {
    /// Nothing is on its way.
    Rest,
    /// The picture is on its way to the viewer, and nothing has been left yet.
    Flying,
    /// The project takes the place of the one that was open.
    Opening,
}

/// Projects are known by a number that the app gives them.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[cfg_attr(not(kani), derive(uniffi::Record))]
pub struct Visit {
    pub stage: VisitStage,
    /// What is on its way. It says nothing at rest.
    pub piece: u32,
    /// Tapped while another one was being opened, which cannot be stopped halfway.
    pub next: Option<u32>,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[cfg_attr(not(kani), derive(uniffi::Enum))]
pub enum VisitEvent {
    Tapped { piece: u32 },
    /// The person pulled the list open again.
    ListReturned,
    /// The picture is where the viewer draws the model, or there was nothing to fly.
    Landed,
    /// The project is open, or could not be opened.
    Opened,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[cfg_attr(not(kani), derive(uniffi::Enum))]
pub enum VisitEffect {
    None,
    /// Take this one's picture to the viewer, in place of any other that is on its way.
    Fly { piece: u32 },
    /// Take the picture back to its row. Nothing was left.
    TurnBack,
    Open { piece: u32 },
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[cfg_attr(not(kani), derive(uniffi::Record))]
pub struct VisitStep {
    pub visit: Visit,
    pub effect: VisitEffect,
}

#[cfg_attr(not(kani), uniffi::export)]
pub fn visit_initial() -> Visit {
    Visit { stage: VisitStage::Rest, piece: 0, next: None }
}

/// The project that the person will have in the end, if any is on its way.
#[cfg_attr(not(kani), uniffi::export)]
pub fn visit_goal(visit: Visit) -> Option<u32> {
    match visit.stage {
        VisitStage::Rest => None,
        VisitStage::Flying | VisitStage::Opening => Some(visit.next.unwrap_or(visit.piece)),
    }
}

#[cfg_attr(not(kani), uniffi::export)]
pub fn visit_step(visit: Visit, event: VisitEvent) -> VisitStep {
    let stays = VisitStep { visit, effect: VisitEffect::None };
    let flies = |piece| VisitStep {
        visit: Visit { stage: VisitStage::Flying, piece, next: None },
        effect: VisitEffect::Fly { piece },
    };
    match (visit.stage, event) {
        (VisitStage::Rest, VisitEvent::Tapped { piece }) => flies(piece),
        (VisitStage::Flying, VisitEvent::Tapped { piece }) if piece != visit.piece => flies(piece),
        (VisitStage::Flying, VisitEvent::ListReturned) => VisitStep { visit: visit_initial(), effect: VisitEffect::TurnBack },
        (VisitStage::Flying, VisitEvent::Landed) => VisitStep {
            visit: Visit { stage: VisitStage::Opening, ..visit },
            effect: VisitEffect::Open { piece: visit.piece },
        },
        (VisitStage::Opening, VisitEvent::Tapped { piece }) => VisitStep {
            visit: Visit { next: (piece != visit.piece).then_some(piece), ..visit },
            effect: VisitEffect::None,
        },
        (VisitStage::Opening, VisitEvent::Opened) => match visit.next {
            Some(piece) => flies(piece),
            None => VisitStep { visit: visit_initial(), effect: VisitEffect::None },
        },
        (VisitStage::Rest, _)
        | (VisitStage::Flying, VisitEvent::Tapped { .. } | VisitEvent::Opened)
        | (VisitStage::Opening, VisitEvent::ListReturned | VisitEvent::Landed) => stays,
    }
}
