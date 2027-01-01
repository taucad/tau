//! One thing wrong at a time: that no fault is passed over which changes what touches what, and that a limit passes only where every
//! version keeps it.
use crate::any_below;
use crate::protocol::faults::*;
use crate::protocol::{LimitSide, StudyMet};

const PINS: usize = 3;

fn any_met() -> StudyMet {
    [StudyMet::Yes, StudyMet::No, StudyMet::TooClose][any_below(3)]
}

fn any_stood() -> Stood {
    Stood { met: any_met(), got: if kani::any() { Some(f64::from(kani::any::<i8>())) } else { None } }
}

fn any_side() -> LimitSide {
    if kani::any() { LimitSide::Above } else { LimitSide::Below }
}

/// A fault is left out exactly when every two pins that count are together as before, whatever the sets are numbered.
#[kani::proof]
#[kani::unwind(5)]
fn no_change_is_passed_over() {
    let any = || [0; PINS].map(|_| any_below(PINS) as u32);
    let (before, after): ([u32; PINS], [u32; PINS]) = (any(), any());
    let counts: [bool; PINS] = kani::any();
    let is_same = is_as_before(&before, &after, |at| counts[at]);
    let mut must = true;
    for one in 0..PINS {
        for other in 0..PINS {
            must &= !counts[one] || !counts[other] || (before[one] == before[other]) == (after[one] == after[other]);
        }
    }
    assert!(is_same == must);
    kani::cover!(is_same && before[0] != after[0]);
}

/// Passes only where each version passes, fails exactly where one does.
#[kani::proof]
#[kani::unwind(5)]
fn no_version_is_left_out() {
    let all: [Stood; 3] = [any_stood(), any_stood(), any_stood()];
    let all = &all[..any_below(4)];
    match over_all(all) {
        StudyMet::Yes => assert!(!all.is_empty() && all.iter().all(|one| one.met == StudyMet::Yes)),
        StudyMet::No => assert!(all.iter().any(|one| one.met == StudyMet::No)),
        StudyMet::TooClose => assert!(all.iter().all(|one| one.met != StudyMet::No)),
    }
}

/// Worse is an order: none is worse than itself, no two are worse than each other, and it goes on over a third. What is broken comes
/// before all that is not.
#[kani::proof]
fn worse_is_an_order() {
    let (one, other, third, side) = (any_stood(), any_stood(), any_stood(), any_side());
    assert!(!is_worse(one, one, side));
    assert!(!is_worse(one, other, side) || !is_worse(other, one, side));
    if is_worse(one, other, side) && is_worse(other, third, side) {
        assert!(is_worse(one, third, side));
    }
    if one.met == StudyMet::No && other.met != StudyMet::No {
        assert!(is_worse(one, other, side));
    }
}

/// The nearest holes of a board are beside each other, and those across a corner or two away are not.
#[kani::proof]
fn holes_beside_each_other() {
    let steps = |most: u8| f64::from(kani::any::<u8>() % (most + 1));
    let (x, y) = (steps(3), steps(3));
    let is_next = is_beside([0.0, 0.0, 0.0], [x * PITCH, y * PITCH, 0.0]);
    assert!(is_next == (x + y <= 1.0));
}

/// What nothing holds passes no limit, and only one that it has to be above is broken by it.
#[kani::proof]
fn nothing_passes_without_a_number() {
    let (is_loose, side): (bool, LimitSide) = (kani::any(), any_side());
    let met = without_number(is_loose, side);
    assert!(met != StudyMet::Yes);
    assert!((met == StudyMet::No) == (is_loose && side == LimitSide::Above));
}
