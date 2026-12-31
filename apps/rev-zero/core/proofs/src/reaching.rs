use crate::protocol::*;

/// Words never go to a model that the person has turned away from, and no picture to one that cannot see it. When neither
/// is so, they need not wait.
#[kani::proof]
fn words_go_only_to_the_model_that_was_chosen() {
    let (is_on_device, is_same, can_see, has_pictures): (bool, bool, bool, bool) = kani::any();
    let joins = may_join(is_on_device, is_same, can_see, has_pictures);
    assert!(!joins || is_same && !is_on_device);
    assert!(!joins || can_see || !has_pictures);
    assert!(joins || is_on_device || !is_same || has_pictures && !can_see);
}

/// A choice of the person's is never changed for them, and no answer has two authors.
#[kani::proof]
fn a_model_is_changed_only_before_it_answers() {
    let (has_failed, is_chosen, has_answered): (bool, bool, bool) = kani::any();
    let changes = gets_another_model(has_failed, is_chosen, has_answered);
    assert!(!changes || has_failed && !is_chosen && !has_answered);
    assert!(changes || !has_failed || is_chosen || has_answered);
}

/// Who is neither the coordinator nor in the line of a session reads nothing of it.
#[kani::proof]
fn a_session_is_read_only_from_its_own_line() {
    let (is_itself, is_main, may_write, is_below): (bool, bool, bool, bool) = kani::any();
    let reads = may_read_session(is_itself, is_main, may_write, is_below);
    assert!(is_main || may_write || is_below || !reads);
    assert!(!is_itself || !reads);
    assert!(is_itself || !is_main || reads);
}

/// Nobody answers their own question, and no worker, which ends with its task, is left with one.
#[kani::proof]
fn a_question_goes_to_somebody_who_can_answer() {
    let (is_asking, is_thread, is_main): (bool, bool, bool) = kani::any();
    let decides = agent_may_pass_to(is_asking, is_thread, is_main);
    assert!(!decides || !is_asking && (is_thread || is_main));
    assert!(decides || is_asking || !is_thread && !is_main);
}
