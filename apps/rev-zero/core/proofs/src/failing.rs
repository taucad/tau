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
        10 => AnswerFault::ModelOut,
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
        // A model that Tau says is out is never asked again by the app itself.
        assert!((meets == FaultMeets::One { failure: Failure::Rejected }) == (fault == AnswerFault::ModelOut));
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

/// A refusal whose name says that asking again does not help is never sent again, whatever status came with it: not as a
/// 503, which would otherwise count as an outage that passes. It stops nobody else, and another model may take over.
#[kani::proof]
fn a_refusal_that_stays_is_never_sent_again() {
    let (code, name, is_away, has_answered): (u16, RefusalName, bool, bool) = kani::any();
    let fault = refusal_fault(code, name);
    if name != RefusalName::Other {
        assert!(fault == AnswerFault::ModelOut);
        assert!(!is_sent_again(fault, is_away, has_answered));
        assert!(fault_meets(fault, is_away, has_answered) == FaultMeets::One { failure: Failure::Rejected });
        assert!(model_failed(fault) && takes_over(fault, true, false) && !takes_over(fault, false, false));
    } else {
        // Everything else is read by its status, as before.
        assert!(fault == AnswerFault::Status { code });
    }
}

/// Only an outage that may pass is sent again by itself: never what was refused as wrong, what the person has to mend, or
/// what was stopped by a pause of everybody.
#[kani::proof]
fn only_what_may_pass_is_sent_again() {
    let (fault, is_away, has_answered) = (any_fault(), kani::any(), kani::any());
    if is_sent_again(fault, is_away, has_answered) {
        assert!(!matches!(fault, AnswerFault::ModelOut | AnswerFault::SignedOut | AnswerFault::NoCredit | AnswerFault::NotAllowed));
        if let AnswerFault::Status { code } = fault {
            assert!(code == 429 || code >= 500 || (code == 404 && !has_answered));
        }
    }
    kani::cover!(is_sent_again(fault, is_away, has_answered));
}

/// A model that is out is passed over for a time that always ends, for as long as Tau says where it says so, and a model
/// that did not fail is not passed over at all.
#[kani::proof]
fn a_model_that_is_out_comes_back() {
    let (fault, back_in): (AnswerFault, Option<u64>) = (any_fault(), kani::any());
    let rests = model_rests(fault, back_in);
    assert!(rests <= LONGEST_OUT_SECONDS);
    assert!((rests > 0) == model_failed(fault));
    if fault == AnswerFault::ModelOut {
        match back_in {
            Some(seconds) if seconds > 0 && seconds <= LONGEST_OUT_SECONDS => assert!(rests == seconds),
            Some(seconds) if seconds > LONGEST_OUT_SECONDS => assert!(rests == LONGEST_OUT_SECONDS),
            _ => assert!(rests == OUT_SECONDS),
        }
        // A time is said exactly when Tau gave one.
        assert!((out_says(back_in) == OutSays::OutUntil) == back_in.is_some_and(|seconds| seconds > 0));
    }
}
