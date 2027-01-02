//! What is left when a request comes to rest without an answer: whether it is kept to go on with, whether another model may
//! take it, and what taking back a command that was misread does (D444).

use super::{changes_model, is_out_of_reach, model_failed, AnswerFault, Command, TroubleCause};

/// Whether work that stands still is let go on by one tap. Buying credit and giving permission come first, and have a
/// button of their own.
#[cfg_attr(not(kani), uniffi::export)]
pub fn may_go_on(needs_credit: bool, needs_permission: bool) -> bool {
    !needs_credit && !needs_permission
}

/// Whether a request that is over is kept, so that the person can go on with it. `was_declined` is whether the model would
/// not do it, which no other try changes.
#[cfg_attr(not(kani), uniffi::export)]
pub fn is_kept(has_problem: bool, was_declined: bool, needs_permission: bool, can_go_on: bool) -> bool {
    has_problem && !was_declined || needs_permission || can_go_on
}

/// Whether a request that failed before the app was closed can be gone on with, by what the conversation says of it.
/// Without all of its pictures it would be another request.
#[cfg_attr(not(kani), uniffi::export)]
pub fn is_recalled(has_problem: bool, was_declined: bool, pictures: u32, kept: u32) -> bool {
    !has_problem && !was_declined && pictures == kept
}

/// Whether the next model takes over by itself. `is_auto` is whether the app picks the model, and `has_answer` whether
/// anything was said or changed.
#[cfg_attr(not(kani), uniffi::export)]
pub fn takes_over(fault: AnswerFault, is_auto: bool, has_answer: bool) -> bool {
    is_auto && !has_answer && model_failed(fault)
}

/// Whether a model on the device is offered instead. None of them sees a picture. `is_shown` is the person's switch in
/// Feature flags, and while it is off nothing is offered.
#[cfg_attr(not(kani), uniffi::export)]
pub fn is_offered_here(is_shown: bool, fault: AnswerFault, is_auto: bool, has_answer: bool, has_pictures: bool) -> bool {
    is_shown && is_auto && !has_answer && !has_pictures && is_out_of_reach(fault)
}

/// How a command that was misread is taken back, before the assistant gets the same words. `is_current` is whether the
/// model is still as the command left it.
#[cfg_attr(not(kani), uniffi::export)]
pub fn way_back(command: Command, is_current: bool) -> Option<Command> {
    if !is_current || !changes_model(command) {
        None
    } else if command == Command::Undo {
        Some(Command::Redo)
    } else {
        Some(Command::Undo)
    }
}

/// What is in the way of a session, by what it knows. `was_left_open` is whether the app was only closed while agents were
/// at work. `None` when nothing is.
#[cfg_attr(not(kani), uniffi::export)]
pub fn trouble_cause(needs_sign_in: bool, needs_credit: bool, has_problem: bool, was_left_open: bool, waits: bool) -> Option<TroubleCause> {
    if !has_problem && !waits {
        None
    } else if needs_sign_in {
        Some(TroubleCause::SignedOut)
    } else if needs_credit {
        Some(TroubleCause::NoCredit)
    } else if !has_problem || was_left_open {
        Some(TroubleCause::Paused)
    } else if waits {
        Some(TroubleCause::NoAnswer)
    } else {
        Some(TroubleCause::Told)
    }
}
