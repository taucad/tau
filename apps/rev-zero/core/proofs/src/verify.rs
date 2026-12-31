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

fn any_verdict() -> Verdict {
    match kani::any::<u8>() {
        0 => Verdict::Unchecked,
        1 => Verdict::Sound,
        2 => Verdict::Doubtful,
        _ => Verdict::Broken,
    }
}

fn any_turn() -> TurnState {
    TurnState { failures: kani::any(), repairs: kani::any(), verdict: any_verdict(), told: kani::any() }
}

/// The check at the end of a turn does what `turn_tests` says, with one count for the shape and the tests: it sends back, ends
/// or ends open in the same cases. So what is proved of that rule holds for the turn that the app runs.
#[kani::proof]
fn the_turn_follows_the_rule_for_tests() {
    let (state, changed, count): (TurnState, bool, TestCount) = (any_turn(), kani::any(), any_count());
    let verdict = tests_verdict(changed, count, 0, kani::any()).unwrap();
    let step = turn_checked(state, worse_verdict(Verdict::Sound, verdict), false);
    assert!(step.decision == match turn_tests(changed, count, 0, state.repairs) {
        TurnTests::End => TurnDecision::Finish,
        TurnTests::SendBack => TurnDecision::Repair,
        TurnTests::EndOpen => TurnDecision::FinishFlawed,
        TurnTests::Wait => unreachable!(),
    });
}

/// Whatever is found of the shape, a turn that changed the model never ends as if all were well while a test is open, also
/// not when the assistant says once more that it is done.
#[kani::proof]
fn no_finding_of_the_shape_hides_an_open_test() {
    let (count, quick, waited): (TestCount, u32, bool) = (any_count(), kani::any(), kani::any());
    let shape = any_verdict();
    if let Some(tests) = tests_verdict(true, count, quick, waited) {
        let both = worse_verdict(shape, tests);
        assert!(both == shape || both == tests);
        let step = turn_checked(any_turn(), both, false);
        if step.decision == TurnDecision::Finish || turn_step(step.next, false, false).decision == TurnDecision::Finish {
            assert!(matches!(standing(count), PartStanding::Complete | PartStanding::PassedSoFar));
            assert!(shape == Verdict::Sound || shape == Verdict::Doubtful);
        }
    }
}

/// Quick tests are waited for once. After that there is a verdict, also when one of them never answered, and then it is open.
#[kani::proof]
fn nobody_waits_twice_for_a_test() {
    let (changed, count, quick): (bool, TestCount, u32) = (kani::any(), any_count(), kani::any());
    assert!(tests_verdict(changed, count, quick, true).is_some());
    assert!(tests_verdict(changed, count, quick, false).is_none() == (changed && quick > 0));
    if changed && (count.not_run > 0 || count.outdated > 0) {
        assert!(tests_verdict(changed, count, quick, true) == Some(Verdict::Broken));
    }
}

/// Tests that ran are looked at before the turn ends, so one that passes now is not told as open, and one that fails now is
/// not passed over. It gives no more room to be sent back in.
#[kani::proof]
fn tests_that_ran_are_looked_at() {
    let state = any_turn();
    let next = turn_tool_result(state, false, tests_reopen(state.verdict));
    let step = turn_step(next, false, false);
    assert!(step.decision == if state.verdict == Verdict::Sound { TurnDecision::Finish } else { TurnDecision::Check });
    assert!(step.next.repairs == state.repairs);
}

/// A part is left out of a turn only when each of its tests was there before and reads the same. Up to four tests.
#[kani::proof]
#[kani::unwind(6)]
fn only_an_untouched_part_is_left_out() {
    let all: [(Option<u8>, u8); TESTS] = [kani::any(), kani::any(), kani::any(), kani::any()];
    let many: usize = kani::any();
    kani::assume(many <= TESTS);
    let tests = &all[..many];
    assert!(is_touched(tests) == tests.iter().any(|(then, now)| *then != Some(*now)));
}

fn any_against() -> Option<TestAgainst> {
    let side = if kani::any() { LimitSide::Above } else { LimitSide::Below };
    let reach = if kani::any() { Some((kani::any(), kani::any())) } else { None };
    if kani::any() { Some(TestAgainst { reach, side, limit: kani::any() }) } else { None }
}

/// Kept is said only when every number that can be true keeps its limit, and broken only when none of one can. A limit on
/// something that the answer does not say is never kept. For up to three limits and all numbers, also those that are none.
#[kani::proof]
#[kani::unwind(5)]
fn an_answer_passes_only_when_every_limit_is_kept() {
    let all = [any_against(), any_against(), any_against()];
    let many: usize = kani::any();
    kani::assume(many <= 3);
    let against = &all[..many];
    let met = judged(against);
    let place: usize = kani::any();
    kani::assume(place < many);
    let truth: f64 = kani::any();
    let keeps = |one: &TestAgainst| match one.side {
        LimitSide::Above => truth >= one.limit,
        LimitSide::Below => truth <= one.limit,
    };
    if met == StudyMet::Yes {
        assert!(against[place].is_some_and(|one| one.reach.is_some_and(|(least, most)| least <= most && (!(least <= truth && truth <= most) || keeps(&one)))));
    }
    // One limit that is surely broken is enough.
    if let Some(TestAgainst { reach: Some((least, most)), side, limit }) = against[place] {
        if least <= most && ((side == LimitSide::Below && least > limit) || (side == LimitSide::Above && most < limit)) {
            assert!(met == StudyMet::No);
        }
    }
}

#[kani::proof]
fn one_piece_is_said_of_one_piece_only() {
    let (pieces, apart): (usize, usize) = (kani::any(), kani::any());
    let met = in_one_piece(pieces, apart);
    assert!((met == StudyMet::Yes) == (pieces == 1 && apart < 2));
    assert!((met == StudyMet::No) == (pieces > 0 && apart >= 2));
}

fn any_box() -> TestBox {
    TestBox { low: [kani::any(), kani::any(), kani::any()], high: [kani::any(), kani::any(), kani::any()] }
}

/// A pair that is passed over could not have clashed: whatever two parts share is inside both of their boxes. For all places.
#[kani::proof]
#[kani::unwind(5)]
fn a_pair_that_is_passed_over_does_not_clash() {
    let (one, other, shared) = (any_box(), any_box(), any_box());
    let mut axis = 0;
    while axis < 3 {
        kani::assume(one.low[axis] <= shared.low[axis] && other.low[axis] <= shared.low[axis]);
        kani::assume(shared.high[axis] <= one.high[axis] && shared.high[axis] <= other.high[axis]);
        axis += 1;
    }
    if does_clash(&shared, kani::any()) {
        assert!(may_clash(&one, &other));
    }
}

/// A step is less than one from the number, and a place never has the name of what is no place.
#[kani::proof]
fn a_step_is_near_its_number() {
    let steps: f64 = kani::any();
    let near = in_steps(steps, 1.0);
    if near == i64::MIN {
        assert!(!(steps >= -9e12 && steps <= 9e12));
    } else {
        assert!(near.abs() <= 9_000_000_000_001 && (near as f64 - steps).abs() < 1.0);
    }
}

/// What the app cannot tell is never passed for it and never due again, and every other state is as it was.
#[kani::proof]
fn what_the_app_cannot_tell_passes_nothing() {
    let state = any_state();
    let own = own_state(state);
    assert!((own == TestState::Passed) == (state == TestState::Passed) && own != TestState::Unclear);
    assert!(own == state || (state == TestState::Unclear && own == TestState::Beyond && !is_due(own, TestCost::Quick, true)));
}

/// A test that asks less than when the turn began does not pass quietly: whatever else was found, the assistant hears of it
/// before the turn ends, or the turn ends open. When nothing else is wrong it may stand by it, because the person may have
/// asked for it.
#[kani::proof]
fn an_eased_test_is_never_passed_over() {
    let (state, eased): (TurnState, usize) = (any_turn(), kani::any());
    let found = worse_verdict(any_verdict(), eased_verdict(true, eased));
    let step = turn_checked(state, found, false);
    if eased > 0 {
        assert!(matches!(step.decision, TurnDecision::Repair | TurnDecision::FinishFlawed));
    }
    let alone = turn_checked(state, eased_verdict(true, eased), false);
    if alone.decision == TurnDecision::Repair {
        assert!(turn_step(alone.next, false, false).decision == TurnDecision::Finish);
    }
    assert!(eased_verdict(false, eased) == Verdict::Sound);
}

/// Nothing goes missing without a word while its part is there, and what the app could test it still can.
#[kani::proof]
fn only_a_test_that_asks_as_much_is_left_out() {
    let (part_stays, could, can): (bool, bool, Option<bool>) = (kani::any(), kani::any(), kani::any());
    let (is_looser, is_other): (bool, bool) = (kani::any(), kani::any());
    let is_as_much = match can {
        None => !part_stays,
        Some(can) => (can || !could) && !is_looser && !is_other,
    };
    assert!(test_eased(part_stays, could, can, is_looser, is_other).is_none() == is_as_much);
}

fn any_side() -> LimitSide {
    if kani::any() { LimitSide::Above } else { LimitSide::Below }
}

/// When a limit does not count as eased, whatever keeps it now would have kept it before.
#[kani::proof]
fn what_keeps_a_limit_that_was_not_eased_kept_the_old_one() {
    let (then, now): ((LimitSide, f64), (LimitSide, f64)) = ((any_side(), kani::any()), (any_side(), kani::any()));
    let (least, most): (f64, f64) = (kani::any(), kani::any());
    if !limit_eased(then, Some(now)) && within(least, most, now.0, now.1) == StudyMet::Yes {
        assert!(within(least, most, then.0, then.1) == StudyMet::Yes);
    }
    assert!(limit_eased(then, None));
    // The same limit is not eased.
    assert!(then.1.is_nan() || !limit_eased(then, Some(then)));
}
