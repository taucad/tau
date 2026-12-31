//! What is decided when a circuit's tests stand in the checklist: that its rules are one row, and that a limit which is held
//! against kept numbers says what the solve said of it.
use crate::protocol::circuit::Stands;
use crate::protocol::circuit_study::{Went, judge, sides, stands};
use crate::protocol::circuit_tests::*;
use crate::protocol::{LimitSide, StudyMet, TestAgainst, judged, study_heard};

fn any_stands() -> Stands {
    match kani::any::<u8>() % 3 {
        0 => Stands::Passed,
        1 => Stands::Failed,
        _ => Stands::NotKnown,
    }
}

fn as_met(stands: Stands) -> StudyMet {
    match stands {
        Stands::Passed => StudyMet::Yes,
        Stands::Failed => StudyMet::No,
        Stands::NotKnown => StudyMet::TooClose,
    }
}

fn number() -> f64 {
    let number: f64 = kani::any();
    kani::assume(number.is_finite());
    number
}

/// What a solve found: all that can occur, and in it what surely does.
fn found() -> ([f64; 2], [f64; 2]) {
    let (met, within) = ([number(), number()], [number(), number()]);
    kani::assume(within[0] <= met[0] && met[0] <= met[1] && met[1] <= within[1]);
    (met, within)
}

/// At least one, as every row with numbers has.
fn limits() -> [Option<f64>; 2] {
    let limits = [kani::any::<bool>().then(number), kani::any::<bool>().then(number)];
    kani::assume(limits != [None; 2]);
    limits
}

/// How the checklist holds kept numbers against limits.
fn listed(kept: [[f64; 2]; 2], limits: [Option<f64>; 2]) -> StudyMet {
    let one = |at: usize, side: LimitSide| limits[at].map(|limit| Some(TestAgainst { reach: Some((kept[at][0], kept[at][1])), side, limit }));
    match (one(0, LimitSide::Above), one(1, LimitSide::Below)) {
        (Some(least), Some(most)) => judged(&[least, most]),
        (Some(one), None) | (None, Some(one)) => judged(&[one]),
        (None, None) => judged(&[]),
    }
}

/// The row passes exactly when each rule does, and fails exactly when one does. No rules are no pass.
#[kani::proof]
#[kani::unwind(14)]
fn the_rules_are_one_row() {
    let all: [Stands; 12] = std::array::from_fn(|_| any_stands());
    let count: usize = kani::any();
    kani::assume(count <= all.len());
    let rules = &all[..count];
    let met = rules_met(rules);
    assert_eq!(met == StudyMet::Yes, count > 0 && rules.iter().all(|one| *one == Stands::Passed));
    assert_eq!(met == StudyMet::No, rules.iter().any(|one| *one == Stands::Failed));
}

/// Limits beside the kept numbers say the same as the solve does of them, whatever they are.
#[kani::proof]
#[kani::unwind(4)]
fn a_limit_beside_the_numbers_says_the_same() {
    let ((met, within), limits) = (found(), limits());
    let own = judge(Some(&met), &within, [limits[0].as_ref(), limits[1].as_ref()]);
    assert_eq!(listed(sides(&met, &within), limits), as_met(own));
}

/// Kept numbers are rounded away from each other. That never makes a pass or a failure of what is none.
#[kani::proof]
#[kani::unwind(4)]
fn rounding_claims_nothing() {
    let ((met, within), limits) = (found(), limits());
    let own = judge(Some(&met), &within, [limits[0].as_ref(), limits[1].as_ref()]);
    let kept = sides(&met, &within).map(|[least, most]| {
        let wider = [number(), number()];
        kani::assume(wider[0] <= least && most <= wider[1]);
        wider
    });
    let listed = listed(kept, limits);
    assert!(listed != StudyMet::Yes || own == Stands::Passed);
    assert!(listed != StudyMet::No || own == Stands::Failed);
    kani::cover!(listed == StudyMet::Yes);
    kani::cover!(listed == StudyMet::No);
}

/// Whatever became of a run, the list says of it what the study does: the numbers are kept only where they may be held against a
/// limit, and where nothing holds a pin the run's own "no" stands.
#[kani::proof]
#[kani::unwind(4)]
fn the_list_says_what_the_study_says() {
    let ((met, within), limits) = (found(), limits());
    let went = Went {
        is_held: kani::any(),
        is_answered: kani::any(),
        is_covered: kani::any(),
        is_fed: kani::any(),
        tried: kani::any(),
        of: kani::any(),
    };
    let own = judge(Some(&met), &within, [limits[0].as_ref(), limits[1].as_ref()]);
    let said = stands(own, went);
    let has_numbers = stands(Stands::Passed, went) == Stands::Passed;
    let now = if has_numbers { listed(sides(&met, &within), limits) } else { judged(&[None]) };
    assert_eq!(study_heard(now, Some(kept_met(&[(said, has_numbers)]))), as_met(said));
    kani::cover!(!has_numbers && said == Stands::Failed);
}

/// Of a high and a low that are read, the row fails where nothing holds one of them, and a run by itself never passes.
#[kani::proof]
#[kani::unwind(4)]
fn a_run_alone_never_passes() {
    let runs = [(any_stands(), kani::any()), (any_stands(), kani::any())];
    let kept = kept_met(&runs);
    assert!(kept != StudyMet::Yes);
    assert_eq!(kept == StudyMet::No, runs.iter().any(|(stands, has_numbers)| *stands == Stands::Failed && !has_numbers));
}
