use crate::protocol::*;

/// What truly happened, beside what the rule keeps.
#[derive(Clone, Copy, kani::Arbitrary)]
struct Truth {
    now: u64,
    /// Somebody else changed something that the agent was not shown.
    is_behind: bool,
}

/// It holds at the start and after each step, so it holds in work of any length: an agent that counts as having seen the
/// newest model has been shown every change of the others.
fn holds(seen: u64, truth: Truth) -> bool {
    seen <= truth.now && (seen != truth.now || !truth.is_behind)
}

#[kani::proof]
fn knowing_never_passes_over_a_change_of_another() {
    let (seen, truth): (u64, Truth) = kani::any();
    kani::assume(truth.now < u64::MAX && holds(seen, truth));
    let next = truth.now + 1;
    let (seen, truth) = match kani::any::<u8>() {
        // Somebody else changes something.
        0 => (seen, Truth { now: next, is_behind: true }),
        // Its own change lands, prepared from any model there was. When that was not the newest, others were in between.
        1 => {
            let shown: u64 = kani::any_where(|shown| *shown <= truth.now);
            let has_others = shown != truth.now;
            let is_known: bool = kani::any();
            (seen_after_landing(seen, is_known.then_some(shown), kani::any::<bool>().then_some(next), has_others), Truth { now: next, ..truth })
        }
        // It is shown everything.
        2 => (seen_after_report(seen, truth.now, true, kani::any()), Truth { is_behind: false, ..truth }),
        // A report without texts tells of a change in one only when the agent knows them all.
        _ => {
            let knows_texts: bool = kani::any();
            (seen_after_report(seen, truth.now, false, knows_texts), Truth { is_behind: truth.is_behind && !knows_texts, ..truth })
        }
    };
    assert!(holds(seen, truth));
    // So an edit is taken only from one that knows all.
    assert!(!edit_is_current(seen, truth.now) || !truth.is_behind);
}

/// An agent that works alone and saw everything has seen its own change too, so it need not read the model again.
#[kani::proof]
fn knowing_goes_on_with_its_own_change() {
    let (seen, landed): (u64, u64) = kani::any();
    assert!(seen_after_landing(seen, Some(seen), Some(landed), false) == landed);
}

/// A size is held against a model only when it was said about that very one.
#[kani::proof]
fn knowing_holds_nobody_to_an_old_size() {
    let (said_at, now, is_alone): (Option<u64>, u64, bool) = kani::any();
    let holds = expectation_holds(said_at, now, is_alone);
    assert!((holds == ExpectationHolds::All) == (said_at == Some(now)));
    assert!(holds != ExpectationHolds::Bodies || is_alone);
}

/// Whatever is wrong is told, and a fault of the shape is never told as one of the tests.
#[kani::proof]
fn knowing_tells_of_every_fault() {
    let verdict = match kani::any::<u8>() {
        0 => Verdict::Sound,
        1 => Verdict::Broken,
        2 => Verdict::Doubtful,
        _ => Verdict::Unchecked,
    };
    let (was_quick, has_findings, has_open, has_eased): (bool, bool, bool, bool) = kani::any();
    let told = check_told(verdict, was_quick, has_findings, has_open, has_eased);
    assert!(told != CheckTold::Nothing || verdict == Verdict::Sound);
    assert!(!matches!(told, CheckTold::TestsOpen | CheckTold::TestsEased) || !has_findings);
    if verdict == Verdict::Broken && has_findings {
        assert!(told == CheckTold::Fault);
    }
    let build: f64 = kani::any();
    assert!(!tries_sliders(verdict, kani::any(), build) || verdict != Verdict::Broken);
}
