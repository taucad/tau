//! What the person sends while the assistant works: when it goes in, and that none of it is lost.
//!
//! A message never interrupts. It waits until the assistant is about to be asked again, which is when the tools it called
//! have finished, and goes in with their results. If the request ends first, the message is the next request. Only the
//! person can say not to wait for that.

/// How a request ended.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[cfg_attr(not(kani), derive(uniffi::Enum))]
pub enum RequestEnd {
    Answered,
    /// The person pressed stop.
    Stopped,
    /// No answer came. The next request would most likely fail the same way.
    Failed,
    /// The project is being left.
    Left,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[cfg_attr(not(kani), derive(uniffi::Enum))]
pub enum FollowEvent {
    /// The person sent a message.
    Sent,
    /// The assistant is about to be asked. `can_join` is whether what waits may go to the model that is asked.
    Asking { can_join: bool },
    /// The person takes one message back to change it.
    TakenBack,
    /// The person wants one of them read now. `can_join` as in `Asking`.
    Hurried { can_join: bool },
    Ended { how: RequestEnd },
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[cfg_attr(not(kani), derive(uniffi::Enum))]
pub enum FollowEffect {
    None,
    /// Begin a request with the message that was just sent.
    Begin,
    /// Put it behind those that wait.
    Wait,
    /// Everything that waits goes in now, in the order it was sent.
    Join,
    /// Break off the answer that is being given, and ask again. What waits goes in then.
    CutIn,
    /// Stop the request, and begin the next with the message the person chose.
    TakeOver,
    /// Begin a request with the message that has waited longest. The others can join it.
    Next,
    /// Everything that waits goes back to where it was written.
    GiveBack,
    /// Everything that waits goes into the conversation of the project that is left, unanswered.
    Keep,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[cfg_attr(not(kani), derive(uniffi::Record))]
pub struct FollowState {
    pub is_working: bool,
    pub waiting: u32,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[cfg_attr(not(kani), derive(uniffi::Record))]
pub struct FollowStep {
    pub next: FollowState,
    pub effect: FollowEffect,
}

#[cfg_attr(not(kani), uniffi::export)]
pub fn follow_step(state: FollowState, event: FollowEvent) -> FollowStep {
    let FollowState { is_working, waiting } = state;
    let (is_working, waiting, effect) = match event {
        FollowEvent::Sent if !is_working => (true, waiting, FollowEffect::Begin),
        FollowEvent::Sent => (true, waiting.saturating_add(1), FollowEffect::Wait),
        FollowEvent::Asking { can_join: true } if is_working && waiting > 0 => (true, 0, FollowEffect::Join),
        FollowEvent::TakenBack if waiting > 0 => (is_working, waiting - 1, FollowEffect::None),
        // It still waits after this. `Asking` or `Ended` follows at once and says where it goes.
        FollowEvent::Hurried { can_join } if is_working && waiting > 0 => {
            (true, waiting, if can_join { FollowEffect::CutIn } else { FollowEffect::TakeOver })
        }
        FollowEvent::Ended { .. } if waiting == 0 => (false, 0, FollowEffect::None),
        FollowEvent::Ended { how } => match how {
            RequestEnd::Answered | RequestEnd::Stopped => (true, waiting - 1, FollowEffect::Next),
            RequestEnd::Failed => (false, 0, FollowEffect::GiveBack),
            RequestEnd::Left => (false, 0, FollowEffect::Keep),
        },
        FollowEvent::Asking { .. } | FollowEvent::TakenBack | FollowEvent::Hurried { .. } => (is_working, waiting, FollowEffect::None),
    };
    FollowStep { next: FollowState { is_working, waiting }, effect }
}
