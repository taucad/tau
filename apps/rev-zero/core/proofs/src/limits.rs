use crate::protocol::*;

fn any_side() -> LimitSide {
    if kani::any() { LimitSide::Above } else { LimitSide::Below }
}

/// Whatever the true value is, as long as it is within reach: yes means that it keeps to the limit, and no that it does
/// not. For all numbers, infinite ones and those that are none included.
#[kani::proof]
#[kani::solver(cadical)]
fn yes_and_no_hold_for_every_value_within_reach() {
    let (least, most, limit, truth): (f64, f64, f64, f64) = (kani::any(), kani::any(), kani::any(), kani::any());
    let side = any_side();
    kani::assume(truth >= least && truth <= most);
    match within(least, most, side, limit) {
        StudyMet::Yes => assert!(if side == LimitSide::Below { truth <= limit } else { truth >= limit }),
        StudyMet::No => assert!(if side == LimitSide::Below { truth > limit } else { truth < limit }),
        StudyMet::TooClose => {}
    }
}

/// A value is within its own reach, so nothing is said that the value itself contradicts.
#[kani::proof]
#[kani::solver(cadical)]
fn a_value_is_within_its_own_reach() {
    let (value, by): (f64, f64) = (kani::any(), kani::any());
    kani::assume(value.is_finite() && by >= 0.0);
    let (least, most) = reach(value, by);
    assert!(least <= value && value <= most);
}

/// When nobody knows how far off it is, nothing is claimed.
#[kani::proof]
fn nothing_is_claimed_without_knowing_the_error() {
    assert!(met(kani::any(), None, any_side(), kani::any()) == StudyMet::TooClose);
}
