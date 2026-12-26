//! Which model on this device may be in memory.

use super::memory::MEBIBYTE;

/// Memory kept free beside a loaded model, for the 3D view.
pub const MODEL_HEADROOM: u64 = 384 << 20;
/// What Rev0 itself needs before any model.
pub const APP_FLOOR: u64 = 512 << 20;

/// Which model may be in memory.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[cfg_attr(not(kani), derive(uniffi::Enum))]
pub enum Holder {
    Nobody,
    /// The small model that says how demanding a request is.
    Decider,
    Language,
}

/// A language model and the decider are never in memory together.
///
/// The language model holds the memory from the moment it is asked for, so nothing can take it
/// while the decider is dropped, the memory is measured or the model loads.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[cfg_attr(not(kani), derive(uniffi::Record))]
pub struct ModelMemory {
    pub holder: Holder,
    /// The language model is in memory, or on its way there.
    pub loaded: bool,
    /// Someone waits for its answer.
    pub answering: bool,
    /// The system reported pressure during this answer.
    pub warned: bool,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[cfg_attr(not(kani), derive(uniffi::Enum))]
pub enum MemoryEvent {
    DecisionAsked,
    LanguageAsked,
    /// The memory left after `Free` was compared with what the model needs.
    Measured { fits: bool },
    LoadFailed,
    /// The answer is there, failed or was stopped.
    AnswerEnded,
    /// The system reported memory pressure.
    Warning,
    /// The app left the screen.
    Background,
    /// The model was idle long enough, or another one is wanted.
    Rested,
    /// The model's files are being deleted.
    Deleted,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[cfg_attr(not(kani), derive(uniffi::Enum))]
pub enum MemoryEffect {
    None,
    /// Run the decider.
    Decide,
    /// Say no at once.
    Refuse,
    /// Drop the decider and every cache. For a new model, measure next.
    Free,
    /// Load the model, then answer.
    Load,
    Answer,
    /// It does not fit now. Say so.
    Deny,
    Unload,
    /// Stop the answer, unload, and say so.
    Stop,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[cfg_attr(not(kani), derive(uniffi::Record))]
pub struct MemoryStep {
    pub state: ModelMemory,
    pub effect: MemoryEffect,
}

#[cfg_attr(not(kani), uniffi::export)]
pub fn model_memory_initial() -> ModelMemory {
    ModelMemory { holder: Holder::Nobody, loaded: false, answering: false, warned: false }
}

#[cfg_attr(not(kani), uniffi::export)]
pub fn model_memory_step(state: ModelMemory, event: MemoryEvent) -> MemoryStep {
    let initial = model_memory_initial();
    let (state, effect) = match (state.holder, event) {
        (Holder::Language, MemoryEvent::DecisionAsked) => (state, MemoryEffect::Refuse),
        (_, MemoryEvent::DecisionAsked) => (ModelMemory { holder: Holder::Decider, ..initial }, MemoryEffect::Decide),

        (Holder::Language, MemoryEvent::LanguageAsked) if state.answering => (state, MemoryEffect::Refuse),
        (Holder::Language, MemoryEvent::LanguageAsked) if state.loaded => {
            (ModelMemory { answering: true, ..state }, MemoryEffect::Answer)
        }
        (_, MemoryEvent::LanguageAsked) => {
            (ModelMemory { holder: Holder::Language, answering: true, ..initial }, MemoryEffect::Free)
        }
        (Holder::Language, MemoryEvent::Measured { fits }) if !state.loaded => {
            if fits { (ModelMemory { loaded: true, ..state }, MemoryEffect::Load) } else { (initial, MemoryEffect::Deny) }
        }
        (Holder::Language, MemoryEvent::LoadFailed) => (initial, MemoryEffect::Unload),
        (Holder::Language, MemoryEvent::AnswerEnded) if state.answering => {
            // Stopped before anything was loaded, so there is nothing to hold on to.
            let next = if state.loaded { ModelMemory { answering: false, warned: false, ..state } } else { initial };
            (next, MemoryEffect::None)
        }

        (Holder::Language, MemoryEvent::Warning) if state.answering && !state.warned => {
            (ModelMemory { warned: true, ..state }, MemoryEffect::Free)
        }
        (Holder::Language, MemoryEvent::Warning | MemoryEvent::Background | MemoryEvent::Deleted) if state.answering => {
            (initial, MemoryEffect::Stop)
        }
        (Holder::Language, MemoryEvent::Rested) if state.answering => (state, MemoryEffect::None),
        (
            Holder::Language,
            MemoryEvent::Warning | MemoryEvent::Background | MemoryEvent::Deleted | MemoryEvent::Rested,
        )
        | (Holder::Decider, MemoryEvent::Warning | MemoryEvent::Background) => (initial, MemoryEffect::Unload),
        _ => (state, MemoryEffect::None),
    };
    MemoryStep { state, effect }
}

/// Whether a model that needs `need` bytes may be loaded now.
#[cfg_attr(not(kani), uniffi::export)]
pub fn model_fits(available: u64, need: u64) -> bool {
    need.checked_add(MODEL_HEADROOM).is_some_and(|wanted| available >= wanted)
}

/// Whether it could ever be loaded on this device, so whether to offer it at all. `ceiling` is what
/// the process could use at launch.
#[cfg_attr(not(kani), uniffi::export)]
pub fn model_could_fit(ceiling: u64, need: u64) -> bool {
    need.checked_add(APP_FLOOR).is_some_and(|wanted| ceiling >= wanted)
}

/// Bytes the runtime may keep for reuse between steps of an answer.
#[cfg_attr(not(kani), uniffi::export)]
pub fn model_cache(available: u64) -> u64 {
    (available / 16).clamp(16 * MEBIBYTE, 256 * MEBIBYTE)
}
