use crate::protocol::*;

fn any_state() -> TestState {
    match kani::any::<u8>() {
        0 => TestState::Passed,
        1 => TestState::Failed,
        2 => TestState::Unclear,
        3 => TestState::Outdated { was: if kani::any() { StudyMet::Yes } else { StudyMet::No } },
        4 => TestState::NotRun,
        5 => TestState::Beyond,
        _ => TestState::SetAside,
    }
}

fn any_count() -> TestCount {
    TestCount {
        passed: kani::any(),
        failed: kani::any(),
        unclear: kani::any(),
        outdated: kani::any(),
        not_run: kani::any(),
        beyond: kani::any(),
        set_aside: kani::any(),
        bare: kani::any(),
    }
}

/// The sign for "passes" is only on what passes for the model on the screen, and a failure is never hidden by another sign.
#[kani::proof]
fn a_sign_never_flatters() {
    let (state, count, is_current): (TestState, TestCount, bool) = (any_state(), any_count(), kani::any());
    let (test, part) = (test_sign(state, is_current), part_sign(count, is_current));
    assert!((test == CheckSign::Passes) == (is_current && state == TestState::Passed));
    assert!((part == CheckSign::Passes) == (is_current && standing(count) == PartStanding::Complete));
    assert!((test == CheckSign::Fails) == (is_current && state == TestState::Failed));
    assert!((part == CheckSign::Fails) == (is_current && count.failed > 0));
    assert!((test == CheckSign::Unknown) == !is_current && (part == CheckSign::Unknown) == !is_current);
}

/// A part with one test has the sign that fits the test's own.
#[kani::proof]
#[kani::unwind(3)]
fn a_part_agrees_with_its_only_test() {
    let state = any_state();
    let (test, part) = (test_sign(state, true), part_sign(count_part(&[state]), true));
    assert!((test == CheckSign::Passes) == (part == CheckSign::Passes));
    assert!((test == CheckSign::Fails) == (part == CheckSign::Fails));
}

/// Counted together, a part without any test keeps the others from being complete, and a failure stays one.
#[kani::proof]
#[kani::unwind(4)]
fn a_bare_part_is_never_lost_in_a_count() {
    let (states, bare): ([TestState; 2], u32) = ([any_state(), any_state()], kani::any());
    let count = count_shared(&states, bare);
    assert!(bare == 0 || part_sign(count, true) != CheckSign::Passes);
    assert!((part_sign(count, true) == CheckSign::Fails) == states.contains(&TestState::Failed));
    assert!((part_sign(count, true) == CheckSign::Passes) == (bare == 0 && states == [TestState::Passed; 2]));
}

/// "All pass" is said of what is complete and of nothing else, no more pass than there are, and where the two numbers are the
/// same no test fails or is open.
#[kani::proof]
fn all_is_said_only_when_complete() {
    let (count, is_current): (TestCount, bool) = (any_count(), kani::any());
    let said = checks_said(count, is_current);
    assert!((said == ChecksSaid::Looking) == !is_current);
    assert!(matches!(said, ChecksSaid::All { .. }) == (is_current && standing(count) == PartStanding::Complete));
    match said {
        ChecksSaid::All { all } => assert!(all == count.passed && all > 0),
        ChecksSaid::Some { passed, all } => {
            assert!(passed == count.passed && passed <= all && all > 0);
            // Beyond four thousand million tests a sum stops growing.
            if passed == all && all < u32::MAX {
                assert!(count.failed == 0 && count.unclear == 0 && count.outdated == 0 && count.not_run == 0 && count.beyond == 0);
            }
        }
        ChecksSaid::Nothing => assert!(count.passed == 0 && count.failed == 0),
        ChecksSaid::Looking => {}
    }
}

/// Nothing is offered that would be a lie or that the rules refuse: a result goes on the model and into a report only when it
/// is of the model on the screen, no test with an answer runs again, and what runs can be stopped.
#[kani::proof]
fn what_is_offered_for_a_test_is_right() {
    let (state, has_field, is_running, is_current): (TestState, bool, bool, bool) = (any_state(), kani::any(), kani::any(), kani::any());
    let doings = test_doings(state, has_field, is_running, is_current);
    let has_answer = matches!(state, TestState::Passed | TestState::Failed | TestState::Unclear);
    assert!(!doings.show || (doings.share && has_field));
    assert!(doings.share == (is_current && has_answer));
    assert!(doings.run.is_some() == (is_current && !is_running && is_due(state, TestCost::Heavy, true)));
    assert!(doings.run.is_none() || !has_answer);
    assert!((doings.run == Some(RunOffer::Again)) == (doings.run.is_some() && matches!(state, TestState::Outdated { .. })));
    assert!(doings.stop == is_running);
    assert!(!(doings.set_aside && doings.take_in));
    // Setting aside can always be taken back, and the other way round.
    assert!(!is_current || (doings.take_in == (state == TestState::SetAside) && doings.set_aside != doings.take_in));
}

/// What the short list leaves out passes or was left out by the person.
#[kani::proof]
fn the_short_list_hides_nothing_open() {
    let state = any_state();
    assert!(needs_a_look(state) || matches!(test_sign(state, true), CheckSign::Passes | CheckSign::SetAside));
}

/// A study without a limit never has the sign of a result, and has none only when it is answered for the model on the screen.
/// What can be done with it is what can be done with a test, without setting it aside.
#[kani::proof]
fn an_answer_is_never_a_verdict() {
    let (state, has_field, is_running, is_current): (TestState, bool, bool, bool) = (any_state(), kani::any(), kani::any(), kani::any());
    let sign = question_sign(state, is_current);
    let has_answer = matches!(state, TestState::Passed | TestState::Failed | TestState::Unclear);
    assert!(!matches!(sign, Some(CheckSign::Passes | CheckSign::SoFar | CheckSign::Fails | CheckSign::Unclear)));
    assert!(sign.is_none() == (is_current && has_answer));
    let (question, test) = (question_doings(state, has_field, is_running, is_current), test_doings(state, has_field, is_running, is_current));
    assert!(!question.set_aside && TestDoings { set_aside: test.set_aside, ..question } == test);
}
