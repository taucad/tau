//! What a tap on the model does. The first one selects at once, without waiting for a second, and a second one right after
//! it takes that selection back and shows the whole model.

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[cfg_attr(not(kani), derive(uniffi::Enum))]
pub enum TapStage {
    /// The next touch has nothing before it.
    Rest,
    /// A finger is down, with no tap that it could belong to.
    First,
    /// A tap has selected, and another right after it would make a double tap.
    Selected,
    /// A finger is down again, right after that tap.
    Second,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[cfg_attr(not(kani), derive(uniffi::Enum))]
pub enum TapEvent {
    /// A finger lands. The system counts touches that follow each other closely, in time and in place: 1 is a new start.
    Landed { count: u32 },
    /// It left again without having moved or stayed: a tap.
    Tapped,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[cfg_attr(not(kani), derive(uniffi::Enum))]
pub enum TapEffect {
    Nothing,
    /// Select what is under the finger, or let go of it (`pick_act`).
    Select,
    /// Take back what the tap before this one selected or let go of, and show the whole model.
    ShowAll,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[cfg_attr(not(kani), derive(uniffi::Record))]
pub struct TapStep {
    pub stage: TapStage,
    pub effect: TapEffect,
}

#[cfg_attr(not(kani), uniffi::export)]
pub fn tap_step(stage: TapStage, event: TapEvent) -> TapStep {
    let (stage, effect) = match (event, stage) {
        (TapEvent::Landed { count }, TapStage::Selected) if count > 1 => (TapStage::Second, TapEffect::Nothing),
        (TapEvent::Landed { .. }, _) => (TapStage::First, TapEffect::Nothing),
        (TapEvent::Tapped, TapStage::Second) => (TapStage::Rest, TapEffect::ShowAll),
        (TapEvent::Tapped, _) => (TapStage::Selected, TapEffect::Select),
    };
    TapStep { stage, effect }
}
