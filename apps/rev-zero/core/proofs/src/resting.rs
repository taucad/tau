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

/// A request that failed or stands still is never lost, whatever is missing: credit and a sign-in are told as a problem,
/// permission is asked for, and nothing else keeps work from going on.
#[kani::proof]
fn nothing_that_can_go_on_is_lost() {
    let (needs_credit, needs_permission, has_problem): (bool, bool, bool) = (kani::any(), kani::any(), kani::any());
    kani::assume(!needs_credit || has_problem);
    assert!(is_kept(has_problem, false, needs_permission, may_go_on(needs_credit, needs_permission)));
}

/// What the model would not do is not offered again, neither at once nor after the app was closed.
#[kani::proof]
fn what_was_declined_is_not_tried_again() {
    assert!(!is_kept(true, true, false, false));
    assert!(!is_recalled(kani::any(), true, kani::any(), kani::any()));
}

/// A request comes back with every picture it had, and never over something newer.
#[kani::proof]
fn a_request_comes_back_whole() {
    let (has_problem, pictures, kept): (bool, u32, u32) = (kani::any(), kani::any(), kani::any());
    if is_recalled(has_problem, kani::any(), pictures, kept) {
        assert!(pictures == kept && !has_problem);
    }
}

/// No other model steps in once something was said or changed, or against the person's choice. Where the next one takes
/// over by itself, one on the device could too, unless there are pictures or the person has those hidden.
#[kani::proof]
fn no_model_steps_in_uninvited() {
    let (fault, is_auto, has_answer, has_pictures): (_, bool, bool, bool) = (any_fault(), kani::any(), kani::any(), kani::any());
    let is_shown: bool = kani::any();
    let (over, here) = (takes_over(fault, is_auto, has_answer), is_offered_here(is_shown, fault, is_auto, has_answer, has_pictures));
    assert!(!(over || here) || is_auto && !has_answer);
    assert!(!here || !has_pictures);
    assert!(!here || is_shown);
    assert!(!over || here || has_pictures || !is_shown);
    if fault == AnswerFault::Cancelled {
        assert!(!over && !here);
    }
}

/// Taking a command back undoes that command alone: nothing where the model has moved on or was never changed, and what
/// was undone is done again.
#[kani::proof]
fn only_the_command_is_taken_back() {
    let command = match kani::any::<u8>() {
        0 => Command::Undo,
        1 => Command::Redo,
        2 => Command::Height,
        3 => Command::Material,
        4 => Command::Dark,
        _ => Command::Parts,
    };
    let is_current = kani::any();
    let back = way_back(command, is_current);
    assert!(back.is_some() == (is_current && changes_model(command)));
    assert!((back == Some(Command::Redo)) == (is_current && command == Command::Undo));
}

/// Whatever stands still says why, and shows a button that lets it go on.
#[kani::proof]
fn what_waits_says_why() {
    let (sign_in, credit, has_problem, left_open, waits): (bool, bool, bool, bool, bool) =
        (kani::any(), kani::any(), kani::any(), kani::any(), kani::any());
    let cause = trouble_cause(sign_in, credit, has_problem, left_open, waits);
    assert!(cause.is_some() == (has_problem || waits));
    if let Some(cause) = cause {
        let offer = remedy(Trouble { cause, waits, is_shared: kani::any(), is_cleared: false, is_coming: false, has_other: kani::any() });
        assert!(!waits || offer.first == Some(RemedyStep::Resume) || offer.second == Some(RemedyStep::Resume));
        assert!(!sign_in || offer.first == Some(RemedyStep::SignIn));
        assert!(sign_in || !credit || offer.first == Some(RemedyStep::AddCredit));
    }
}
