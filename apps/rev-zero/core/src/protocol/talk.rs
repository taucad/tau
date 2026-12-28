//! Spoken conversation: when the microphone is on, and one request at a time.

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[cfg_attr(not(kani), derive(uniffi::Enum))]
pub enum TalkPhase {
    Off,
    /// Connecting. The microphone is not on yet.
    Opening,
    Live,
}

/// A spoken conversation, and the work it asked the assistant for.
///
/// The voice only talks; the assistant changes the model, one request at a time. `epoch` counts
/// conversations, so an answer that belongs to an earlier one is ignored.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[cfg_attr(not(kani), derive(uniffi::Record))]
pub struct TalkState {
    pub phase: TalkPhase,
    pub epoch: u64,
    /// The assistant is at work on a spoken request. It goes on when the person hangs up.
    pub working: bool,
    /// A newer request takes its place as soon as it has stopped.
    pub waiting: bool,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[cfg_attr(not(kani), derive(uniffi::Enum))]
pub enum TalkEvent {
    /// The person pressed the button.
    Pressed,
    /// The voice is ready.
    Opened { epoch: u64 },
    /// The connection or the sound failed, or the other end hung up.
    Lost { epoch: u64 },
    /// The app went to the background, or something else needs the microphone.
    Left,
    /// The voice hands a request over.
    Asked { epoch: u64 },
    /// The assistant finished, failed or was stopped.
    WorkEnded,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[cfg_attr(not(kani), derive(uniffi::Enum))]
pub enum TalkEffect {
    None,
    /// Connect, labelled with this epoch.
    Open { epoch: u64 },
    /// Switch the microphone on.
    Listen,
    /// Switch the microphone off and hang up.
    Close,
    /// Give the assistant the newest request.
    Work,
    /// Stop the assistant, whose request was corrected.
    StopWork,
    /// Tell the voice how the work ended.
    Report,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[cfg_attr(not(kani), derive(uniffi::Record))]
pub struct TalkStep {
    pub next: TalkState,
    pub effect: TalkEffect,
}

/// Whether to act on what the voice handed over. `elsewhere` is how likely it was said to somebody
/// else, in thousandths, and `None` when the device cannot say.
///
/// Not listening to the person is worse than working for nothing, so it has to be as good as certain,
/// and whoever says it again is listened to.
#[cfg_attr(not(kani), uniffi::export)]
pub fn heeds(elsewhere: Option<u32>, passed_over_last: bool) -> bool {
    passed_over_last || elsewhere.is_none_or(|likelihood| likelihood < 970)
}

#[cfg_attr(not(kani), uniffi::export)]
pub fn talk_initial() -> TalkState {
    TalkState { phase: TalkPhase::Off, epoch: 0, working: false, waiting: false }
}

#[cfg_attr(not(kani), uniffi::export)]
pub fn talk_step(state: TalkState, event: TalkEvent) -> TalkStep {
    let is_on = state.phase != TalkPhase::Off;
    let off = (TalkState { phase: TalkPhase::Off, ..state }, TalkEffect::Close);
    let (next, effect) = match event {
        TalkEvent::Pressed if !is_on => {
            let epoch = state.epoch.saturating_add(1);
            (TalkState { phase: TalkPhase::Opening, epoch, ..state }, TalkEffect::Open { epoch })
        }
        TalkEvent::Pressed | TalkEvent::Left if is_on => off,
        TalkEvent::Lost { epoch } if is_on && epoch == state.epoch => off,
        TalkEvent::Opened { epoch } if state.phase == TalkPhase::Opening && epoch == state.epoch => {
            (TalkState { phase: TalkPhase::Live, ..state }, TalkEffect::Listen)
        }
        TalkEvent::Asked { epoch } if state.phase == TalkPhase::Live && epoch == state.epoch => {
            if !state.working {
                (TalkState { working: true, ..state }, TalkEffect::Work)
            } else if !state.waiting {
                (TalkState { waiting: true, ..state }, TalkEffect::StopWork)
            } else {
                // The work is stopping already, and the newest words will be used.
                (state, TalkEffect::None)
            }
        }
        TalkEvent::WorkEnded if state.waiting => (TalkState { waiting: false, ..state }, TalkEffect::Work),
        TalkEvent::WorkEnded if state.working => {
            let effect = if state.phase == TalkPhase::Live { TalkEffect::Report } else { TalkEffect::None };
            (TalkState { working: false, ..state }, effect)
        }
        _ => (state, TalkEffect::None),
    };
    TalkStep { next, effect }
}
