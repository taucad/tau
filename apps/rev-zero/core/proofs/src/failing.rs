use crate::protocol::*;

fn any_fault() -> AnswerFault {
    match kani::any::<u8>() {
        0 => AnswerFault::Cancelled,
        1 => AnswerFault::LineCut,
        2 => AnswerFault::Line { is_offline: kani::any() },
        3 => AnswerFault::Unfinished,
        4 => AnswerFault::Unreachable,
        5 => AnswerFault::SignedOut,
        6 => AnswerFault::Account,
        7 => AnswerFault::NotAllowed,
        8 => AnswerFault::NoCredit,
        9 => AnswerFault::Status { code: kani::any() },
        _ => AnswerFault::Other,
    }
}

/// A request that was refused as wrong is never sent again as it is, and one that a pause can mend is never given up.
#[kani::proof]
fn failing_sends_again_only_what_can_help() {
    let (fault, is_away, has_answered) = (any_fault(), kani::any(), kani::any());
    let meets = fault_meets(fault, is_away, has_answered);
    if let AnswerFault::Status { code } = fault {
        // Nobody else can go on with what a model that is gone has begun.
        let is_final = !model_failed(fault) || code == 404 && has_answered;
        assert!((meets == FaultMeets::One { failure: Failure::Rejected }) == is_final);
        // A fault of one model stops no other agent.
        assert!(matches!(meets, FaultMeets::One { .. }));
    } else {
        assert!(meets != FaultMeets::One { failure: Failure::Rejected });
    }
    if matches!(fault, AnswerFault::SignedOut | AnswerFault::NoCredit | AnswerFault::NotAllowed) {
        assert!(matches!(meets, FaultMeets::All { .. }));
    }
    kani::cover!(meets == FaultMeets::One { failure: Failure::Transient });
}

/// Only what the person or the device can mend pauses everybody, and "suspended" is said only while the app is away.
#[kani::proof]
fn failing_pauses_for_a_reason_that_holds() {
    let (fault, is_away, has_answered) = (any_fault(), kani::any(), kani::any());
    if let FaultMeets::All { why } = fault_meets(fault, is_away, has_answered) {
        assert!(matches!(why, Pause::Suspended | Pause::Offline | Pause::SignedOut | Pause::NoCredit | Pause::ModelPaused));
        assert!(why != Pause::Suspended || is_away);
        assert!(why != Pause::Offline || fault == AnswerFault::Line { is_offline: true });
        // A model on the device could answer instead.
        assert!(is_out_of_reach(fault));
    }
}

/// What was stopped is no fault of a model or of the line, so it is neither asked for again nor given to another model.
#[kani::proof]
fn failing_leaves_what_was_stopped() {
    let fault = any_fault();
    if matches!(fault, AnswerFault::Cancelled | AnswerFault::LineCut) {
        assert!(!is_line_broken(fault) && !model_failed(fault));
    }
    assert!(!(is_line_broken(fault) && model_failed(fault)));
    assert!(!model_failed(fault) || is_out_of_reach(fault));
}
