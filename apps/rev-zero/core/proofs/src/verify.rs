use crate::protocol::*;

const KEPT: usize = 3;
const TESTS: usize = 4;

fn any_met() -> StudyMet {
    match kani::any::<u8>() {
        0 => StudyMet::Yes,
        1 => StudyMet::No,
        _ => StudyMet::TooClose,
    }
}

fn any_state() -> TestState {
    match kani::any::<u8>() {
        0 => TestState::Passed,
        1 => TestState::Failed,
        2 => TestState::Unclear,
        3 => TestState::Outdated { was: any_met() },
        4 => TestState::NotRun,
        5 => TestState::Beyond,
        _ => TestState::SetAside,
    }
}

fn any_known() -> TestKnown<u8> {
    TestKnown { now: kani::any(), is_set_aside: kani::any() }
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

/// Passed, failed and not clear are each said only of a result under the name that the test has now, and it is the newest of
/// those. Any other result makes it out of date and says nothing more. Up to three results.
#[kani::proof]
#[kani::unwind(5)]
fn only_a_result_of_the_model_as_it_is_counts() {
    let known = any_known();
    let all: [(u8, StudyMet); KEPT] = [(kani::any(), any_met()), (kani::any(), any_met()), (kani::any(), any_met())];
    let many: usize = kani::any();
    kani::assume(many <= KEPT);
    let kept = &all[..many];
    let state = test_state(&known, kept);
    let place: usize = kani::any();
    kani::assume(place < KEPT);
    let is_newest = |at: usize| at < many && Some(kept[at].0) == known.now && !(0..at).any(|i| Some(kept[i].0) == known.now);
    if known.is_set_aside {
        assert!(state == TestState::SetAside);
    } else if known.now.is_none() {
        assert!(state == TestState::Beyond);
    } else if is_newest(place) {
        assert!(state == match kept[place].1 {
            StudyMet::Yes => TestState::Passed,
            StudyMet::No => TestState::Failed,
            StudyMet::TooClose => TestState::Unclear,
        });
    } else if !(0..many).any(|i| Some(kept[i].0) == known.now) {
        assert!(state == if many == 0 { TestState::NotRun } else { TestState::Outdated { was: kept[0].1 } });
    }
}

/// A change that leaves the test its name changes nothing, and one that brings an old name back brings its result back.
#[kani::proof]
#[kani::unwind(5)]
fn a_test_that_was_worked_out_once_is_never_due_again() {
    let known = any_known();
    let mut kept: [(u8, StudyMet); KEPT] = [(kani::any(), any_met()), (kani::any(), any_met()), (kani::any(), any_met())];
    let place: usize = kani::any();
    kani::assume(place < KEPT);
    if let Some(now) = known.now {
        kept[place].0 = now;
    }
    let cost = if kani::any() { TestCost::Quick } else { TestCost::Heavy };
    assert!(!is_due(test_state(&known, &kept), cost, kani::any()));
}

/// With the new one in front there is one result for each state of the model, and there are never more than fit.
#[kani::proof]
fn the_record_of_a_test_holds_each_state_once() {
    let (older, new, place): (u8, u8, usize) = (kani::any(), kani::any(), kani::any());
    if result_stays(&older, place, &new) {
        assert!(older != new && place < MOST_KEPT - 1);
    } else {
        assert!(older == new || place >= MOST_KEPT - 1);
    }
}

/// A heavy test runs only when somebody asked, and one that is due once it has been asked for is one that has no answer.
#[kani::proof]
fn nothing_heavy_runs_by_itself() {
    let state = any_state();
    assert!(!is_due(state, TestCost::Heavy, false));
    let is_open = matches!(state, TestState::Outdated { .. } | TestState::NotRun);
    assert!(is_due(state, TestCost::Heavy, true) == is_open && is_due(state, TestCost::Quick, kani::any()) == is_open);
}

/// Complete is said only when there is a test and every one passed. For up to four tests.
#[kani::proof]
#[kani::unwind(6)]
fn complete_means_that_every_test_passed() {
    let all: [TestState; TESTS] = [any_state(), any_state(), any_state(), any_state()];
    let many: usize = kani::any();
    kani::assume(many <= TESTS);
    let tests = &all[..many];
    let said = standing(count_part(tests));
    assert!((said == PartStanding::Complete) == (many > 0 && tests.iter().all(|test| *test == TestState::Passed)));
    assert!((said == PartStanding::Failing) == tests.iter().any(|test| *test == TestState::Failed));
    if said == PartStanding::PassedSoFar {
        assert!(tests.iter().all(|test| matches!(test, TestState::Passed | TestState::Beyond | TestState::SetAside)));
        assert!(tests.iter().any(|test| *test == TestState::Passed));
    }
}

/// Counting one more test is adding it to the sum. With the proof above this holds for a list of any length.
#[kani::proof]
#[kani::unwind(6)]
fn a_list_is_counted_test_by_test() {
    let tests: [TestState; TESTS] = [any_state(), any_state(), any_state(), any_state()];
    let split: usize = kani::any();
    kani::assume(split > 0 && split < TESTS);
    assert!(count_part(&tests) == count_together(count_part(&tests[..split]), count_part(&tests[split..])));
}

/// The whole is complete exactly when each of its parts is, so one part cannot hide behind the others. A part with nothing to
/// go by shows as well. For every count, also one that is full.
#[kani::proof]
fn the_whole_hides_no_part() {
    let (one, other) = (any_count(), any_count());
    let of = |count| standing(count);
    let whole = of(count_together(one, other));
    assert!(count_together(one, other) == count_together(other, one));
    if of(one) == PartStanding::Complete && of(other) == PartStanding::Complete {
        assert!(whole == PartStanding::Complete);
    }
    if whole == PartStanding::Complete {
        // A count without any test in it is no part of its own: `count_part` calls that one bare.
        let is_nothing = |count: TestCount| count == TestCount::default();
        assert!(of(one) == PartStanding::Complete || is_nothing(one));
        assert!(of(other) == PartStanding::Complete || is_nothing(other));
    }
    assert!((whole == PartStanding::Failing) == (of(one) == PartStanding::Failing || of(other) == PartStanding::Failing));
    let bare = count_part(&[]);
    assert!(of(bare) == PartStanding::Open && of(count_together(one, bare)) != PartStanding::Complete);
}

#[kani::proof]
fn only_the_person_sets_a_test_aside() {
    assert!(may_set_aside(TestAsker::Person) && !may_set_aside(TestAsker::Assistant));
}

/// A turn that changed the model never ends as if all were well while a test is open or fails. And it ends: each time it is
/// sent back the number grows, and after the last one it is let go.
#[kani::proof]
fn a_turn_ends_and_never_hides_an_open_test() {
    let (changed, count, quick, sent_back): (bool, TestCount, u32, u32) = (kani::any(), any_count(), kani::any(), kani::any());
    let end = turn_tests(changed, count, quick, sent_back);
    let is_well = matches!(standing(count), PartStanding::Complete | PartStanding::PassedSoFar);
    if end == TurnTests::End {
        assert!(!changed || (is_well && quick == 0));
    }
    assert!((end == TurnTests::Wait) == (changed && quick > 0));
    if end == TurnTests::SendBack {
        assert!(sent_back < MOST_SENT_BACK && !is_well);
    }
    if sent_back >= MOST_SENT_BACK && quick == 0 {
        assert!(matches!(end, TurnTests::End | TurnTests::EndOpen));
    }
}
