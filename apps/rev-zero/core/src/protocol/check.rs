//! When the result of an analysis may be on the screen.

/// The result of an analysis speaks of one drawing. The moment the model is another one, the colours on it would be a
/// lie, so they go, and the person is offered to check again. Nothing is worked out unless somebody asked for it.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[cfg_attr(not(kani), derive(uniffi::Record))]
pub struct CheckView {
    pub stage: CheckStage,
    /// Counts what was asked for, so that an answer that comes late is known as one.
    pub run: u32,
    /// The drawing that the question or the answer is about.
    pub drawing: u32,
    /// The drawing that is on the screen.
    pub newest: u32,
    /// There was a result, or one on its way, until the model changed.
    pub is_outdated: bool,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[cfg_attr(not(kani), derive(uniffi::Enum))]
pub enum CheckStage {
    Off,
    Working,
    Shown,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[cfg_attr(not(kani), derive(uniffi::Enum))]
pub enum CheckEvent {
    /// The person taps "Check it", or the assistant asks.
    Ask,
    Done { run: u32 },
    Failed { run: u32 },
    /// The model on the screen is this one from now on.
    Drawn { drawing: u32 },
    /// The person is done, or something else takes the screen.
    Close,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[cfg_attr(not(kani), derive(uniffi::Enum))]
pub enum CheckEffect {
    None,
    Begin { run: u32, drawing: u32 },
    Show,
    /// Stop what still works, and take the colours off.
    End,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[cfg_attr(not(kani), derive(uniffi::Record))]
pub struct CheckStep {
    pub view: CheckView,
    pub effect: CheckEffect,
}

#[cfg_attr(not(kani), uniffi::export)]
pub fn check_initial(drawing: u32) -> CheckView {
    CheckView { stage: CheckStage::Off, run: 0, drawing, newest: drawing, is_outdated: false }
}

#[cfg_attr(not(kani), uniffi::export)]
pub fn check_step(view: CheckView, event: CheckEvent) -> CheckStep {
    let stay = CheckStep { view, effect: CheckEffect::None };
    let off = CheckView { stage: CheckStage::Off, ..view };
    match event {
        CheckEvent::Ask if view.stage == CheckStage::Off => {
            let run = view.run.wrapping_add(1);
            let view = CheckView { stage: CheckStage::Working, run, drawing: view.newest, is_outdated: false, ..view };
            CheckStep { view, effect: CheckEffect::Begin { run, drawing: view.drawing } }
        }
        CheckEvent::Done { run } if view.stage == CheckStage::Working && run == view.run => {
            CheckStep { view: CheckView { stage: CheckStage::Shown, ..view }, effect: CheckEffect::Show }
        }
        CheckEvent::Failed { run } if view.stage == CheckStage::Working && run == view.run => {
            CheckStep { view: off, effect: CheckEffect::End }
        }
        CheckEvent::Drawn { drawing } if drawing == view.newest => stay,
        CheckEvent::Drawn { drawing } => {
            if view.stage == CheckStage::Off {
                return CheckStep { view: CheckView { newest: drawing, ..view }, effect: CheckEffect::None };
            }
            CheckStep { view: CheckView { newest: drawing, is_outdated: true, ..off }, effect: CheckEffect::End }
        }
        CheckEvent::Close if view.stage != CheckStage::Off => CheckStep { view: off, effect: CheckEffect::End },
        _ => stay,
    }
}
