//! When dictated words are sent: only after all that was heard has been written down.
//!
//! Speech is written down a moment after it is said. So a pause in the words is no proof that the person has finished,
//! and whoever presses send has usually said more than is on the screen.

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[cfg_attr(not(kani), derive(uniffi::Enum))]
pub enum DictationStage {
    Listening,
    /// No new words for a while. What was heard is being written down, and the microphone is still open.
    CatchingUp,
    /// The microphone is closed, and the rest is being written down.
    Closing,
    Ended,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[cfg_attr(not(kani), derive(uniffi::Enum))]
pub enum DictationEvent {
    /// More was written down.
    Words,
    /// Nothing new was written for as long as a pause lasts.
    Paused,
    /// All that was heard before the pause is written down.
    CaughtUp,
    /// The person pressed send.
    Send,
    /// All that was heard is written down, and nothing more can come.
    Written,
    /// The recogniser failed, or takes too long.
    Broke,
    Cancelled,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[cfg_attr(not(kani), derive(uniffi::Enum))]
pub enum DictationEffect {
    None,
    /// Write down what was heard, and go on listening.
    CatchUp,
    /// Close the microphone and write down the rest.
    Close,
    /// Send the words.
    Send,
    /// Some words can be missing, so the person reads them before they go.
    Review,
    /// There is nothing to send.
    Drop,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[cfg_attr(not(kani), derive(uniffi::Record))]
pub struct DictationState {
    pub stage: DictationStage,
    pub has_words: bool,
    /// Words came while catching up, so the person was still talking.
    pub said_more: bool,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[cfg_attr(not(kani), derive(uniffi::Record))]
pub struct DictationStep {
    pub next: DictationState,
    pub effect: DictationEffect,
}

#[cfg_attr(not(kani), uniffi::export)]
pub fn dictation_step(state: DictationState, event: DictationEvent) -> DictationStep {
    use DictationStage::{CatchingUp, Closing, Ended, Listening};
    let DictationState { stage, has_words, said_more } = state;
    let to = |stage, effect| DictationStep { next: DictationState { stage, has_words, said_more: false }, effect };
    match (stage, event) {
        (Ended, _) => DictationStep { next: state, effect: DictationEffect::None },
        (_, DictationEvent::Words) => DictationStep {
            next: DictationState { stage, has_words: true, said_more: said_more || stage == CatchingUp },
            effect: DictationEffect::None,
        },
        (Listening, DictationEvent::Paused) if has_words => to(CatchingUp, DictationEffect::CatchUp),
        (CatchingUp, DictationEvent::CaughtUp) if said_more => to(Listening, DictationEffect::None),
        (CatchingUp, DictationEvent::CaughtUp) | (Listening | CatchingUp, DictationEvent::Send) => {
            to(Closing, DictationEffect::Close)
        }
        (Closing, DictationEvent::Written) if has_words => to(Ended, DictationEffect::Send),
        // The end of the words is only expected once the microphone is closed.
        (_, DictationEvent::Written | DictationEvent::Broke) if has_words => to(Ended, DictationEffect::Review),
        (_, DictationEvent::Written | DictationEvent::Broke | DictationEvent::Cancelled) => to(Ended, DictationEffect::Drop),
        (_, DictationEvent::Paused | DictationEvent::CaughtUp | DictationEvent::Send) => {
            DictationStep { next: state, effect: DictationEffect::None }
        }
    }
}
