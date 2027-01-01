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
        11 => AnswerFault::Refused,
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
        // What Tau refuses by name for good, and a company that the person has not allowed, is never asked again by the
        // app itself.
        let is_final = matches!(fault, AnswerFault::ModelOut | AnswerFault::Refused | AnswerFault::NotAllowed);
        assert!((meets == FaultMeets::One { failure: Failure::Rejected }) == is_final);
    }
    if matches!(fault, AnswerFault::SignedOut | AnswerFault::NoCredit) {
        assert!(matches!(meets, FaultMeets::All { .. }));
    }
    // A company that is not allowed is in the way of the thread that asks it, and of no other.
    assert!(fault != AnswerFault::NotAllowed || matches!(meets, FaultMeets::One { .. }));
    kani::cover!(meets == FaultMeets::One { failure: Failure::Transient });
}

/// Only what the person or the device can mend pauses everybody, and "suspended" is said only while the app is away.
#[kani::proof]
fn failing_pauses_for_a_reason_that_holds() {
    let (fault, is_away, has_answered) = (any_fault(), kani::any(), kani::any());
    if let FaultMeets::All { why } = fault_meets(fault, is_away, has_answered) {
        assert!(matches!(why, Pause::Suspended | Pause::Offline | Pause::SignedOut | Pause::NoCredit));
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
/// 503, which would otherwise count as an outage that passes, and not as a line of a stream, which has no status. It
/// stops nobody else. Where the name is about the model, another model may take over.
#[kani::proof]
fn a_refusal_that_stays_is_never_sent_again() {
    let (code, name, is_away, has_answered): (u16, RefusalName, bool, bool) = kani::any();
    let fault = refusal_fault(code, name);
    if name != RefusalName::Other {
        assert!(!is_sent_again(fault, is_away, has_answered));
        assert!(fault_meets(fault, is_away, has_answered) == FaultMeets::One { failure: Failure::Rejected });
        assert!((fault == AnswerFault::ModelOut) == (name == RefusalName::ModelOut));
        assert!(model_failed(fault) == (name == RefusalName::ModelOut));
    } else {
        // Everything else is read by its status, as before, and a line without one as a fault that may pass.
        assert!(fault == if code == 0 { AnswerFault::Other } else { AnswerFault::Status { code } });
    }
    if name == RefusalName::ModelOut {
        assert!(takes_over(fault, true, false) && !takes_over(fault, false, false));
    }
}

/// Tau writes the name of a refusal in two shapes: in place of a stream as the type of the error, and inside a stream as
/// the code of the line and of its error, whose type is then a word that is no name. Whatever else stands in the places
/// that the shape leaves open, the name is read as what it means, in both. So the refusal of the screenshots is found
/// whether it comes before the first word or after it.
#[kani::proof]
fn a_refusal_is_read_in_both_shapes() {
    let (name, noise): (RefusalName, RefusalName) = kani::any();
    // In place of a stream: no code anywhere, and the name is the type.
    assert!(refusal_read(RefusalName::Other, RefusalName::Other, name) == name);
    // Inside a stream: the name is the code of the error and of the line. The type says only that it is Tau's.
    assert!(refusal_read(name, name, RefusalName::Other) == name);
    // An older or a newer Tau that writes it in one of the two places only.
    assert!(refusal_read(name, RefusalName::Other, RefusalName::Other) == name);
    assert!(refusal_read(RefusalName::Other, name, RefusalName::Other) == name);
    // A place that says something is never overruled by one that says nothing.
    let read = refusal_read(noise, name, RefusalName::Other);
    assert!(read == if noise == RefusalName::Other { name } else { noise });
    // And what is read as lasting is not sent again, with a status or without.
    let code: u16 = kani::any();
    if name != RefusalName::Other {
        assert!(!is_sent_again(refusal_fault(code, refusal_read(name, name, RefusalName::Other)), kani::any(), kani::any()));
        assert!(!is_sent_again(refusal_fault(code, refusal_read(RefusalName::Other, RefusalName::Other, name)), kani::any(), kani::any()));
    }
}

/// Only an outage that may pass is sent again by itself: never what was refused as wrong, what the person has to mend, or
/// what was stopped by a pause of everybody.
#[kani::proof]
fn only_what_may_pass_is_sent_again() {
    let (fault, is_away, has_answered) = (any_fault(), kani::any(), kani::any());
    if is_sent_again(fault, is_away, has_answered) {
        assert!(!matches!(fault, AnswerFault::ModelOut | AnswerFault::Refused | AnswerFault::SignedOut | AnswerFault::NoCredit | AnswerFault::NotAllowed));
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
