//! When dictation ends, and what becomes of the words.
//!
//! Only the person ends it, with a tap or a spoken command. A pause never does, however long it is. Speech is written
//! down a moment after it is said, so the words are sent only after all that was heard has been written.

/// What closed the microphone.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[cfg_attr(not(kani), derive(uniffi::Enum))]
pub enum DictationClose {
    /// The person pressed send.
    Pressed,
    /// The person said a command to send, such as “send it”.
    SaidSend,
    /// The person said a command to stop, such as “stop dictation”, or the microphone was taken away.
    Stopped,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[cfg_attr(not(kani), derive(uniffi::Enum))]
pub enum DictationStage {
    Listening,
    /// The microphone is closed, and the rest is being written down.
    Closing { why: DictationClose },
    Ended,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[cfg_attr(not(kani), derive(uniffi::Enum))]
pub enum DictationEvent {
    /// More was written down, apart from a command.
    Words,
    /// Nothing new was written for a while.
    Quiet,
    Close { why: DictationClose },
    /// All that was heard is written down, and nothing more can come. `says_send` is whether it still ends with a
    /// command to send: the recogniser can change its mind about the last words.
    Written { says_send: bool },
    /// The recogniser failed, or takes too long.
    Broke,
    Cancelled,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[cfg_attr(not(kani), derive(uniffi::Enum))]
pub enum DictationEffect {
    None,
    /// Close the microphone and write down the rest.
    Close,
    /// Send the words.
    Send,
    /// Put the words where they can be read and changed.
    Keep,
    /// The same, and say that some can be missing.
    Review,
    /// There is nothing to send.
    Drop,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[cfg_attr(not(kani), derive(uniffi::Record))]
pub struct DictationState {
    pub stage: DictationStage,
    pub has_words: bool,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[cfg_attr(not(kani), derive(uniffi::Record))]
pub struct DictationStep {
    pub next: DictationState,
    pub effect: DictationEffect,
}

#[cfg_attr(not(kani), uniffi::export)]
pub fn dictation_step(state: DictationState, event: DictationEvent) -> DictationStep {
    use DictationStage::{Closing, Ended, Listening};
    let DictationState { stage, has_words } = state;
    let (stage, has_words, effect) = match (stage, event) {
        (Ended, _) => (Ended, has_words, DictationEffect::None),
        (_, DictationEvent::Words) => (stage, true, DictationEffect::None),
        (Listening, DictationEvent::Close { why }) => (Closing { why }, has_words, DictationEffect::Close),
        (Closing { why }, DictationEvent::Written { says_send }) if has_words => {
            let is_meant = why == DictationClose::Pressed || (why == DictationClose::SaidSend && says_send);
            (Ended, true, if is_meant { DictationEffect::Send } else { DictationEffect::Keep })
        }
        // The end of the words is only expected once the microphone is closed.
        (_, DictationEvent::Written { .. } | DictationEvent::Broke) if has_words => (Ended, true, DictationEffect::Review),
        // The recogniser has nothing more to say. The microphone was closed, so it should have ended.
        (Closing { .. }, DictationEvent::Quiet) => {
            (Ended, has_words, if has_words { DictationEffect::Review } else { DictationEffect::Drop })
        }
        (_, DictationEvent::Written { .. } | DictationEvent::Broke | DictationEvent::Cancelled) => {
            (Ended, has_words, DictationEffect::Drop)
        }
        (_, DictationEvent::Quiet | DictationEvent::Close { .. }) => (stage, has_words, DictationEffect::None),
    };
    DictationStep { next: DictationState { stage, has_words }, effect }
}
