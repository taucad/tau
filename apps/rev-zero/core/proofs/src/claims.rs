//! The bounds that claims rest on. `specs/geometry` proves the same steps for numbers of any size. Here it is proved of the
//! shipped source that machine numbers are wide enough for them, and that what each gives holds every result.
//!
//! Multiplying, dividing, roots and the waves multiply numbers of 64 bits, which a bit-level proof does not finish. They are
//! compared with Lean's answers instead: `core/examples/promises.rs`.

use crate::claims_bounds::*;

/// Bounds as every step gives them.
fn any_bounds() -> Bounds {
    let (lo, hi): (i64, i64) = (kani::any(), kani::any());
    kani::assume(-MOST <= lo && lo <= hi && hi <= MOST);
    Bounds { lo, hi }
}

fn any_in(bounds: Bounds) -> i64 {
    let value = kani::any();
    kani::assume(bounds.lo <= value && value <= bounds.hi);
    value
}

fn holds(bounds: Maybe, value: impl Into<i128>) -> bool {
    let value = value.into();
    bounds.is_none_or(|b| -MOST <= b.lo && i128::from(b.lo) <= value && value <= i128::from(b.hi) && b.hi <= MOST)
}

#[kani::proof]
fn sums_are_held() {
    let (a, b) = (any_bounds(), any_bounds());
    let (x, y) = (any_in(a), any_in(b));
    assert!(holds(add(a, b), i128::from(x) + i128::from(y)));
    assert!(holds(sub(a, b), i128::from(x) - i128::from(y)));
    assert!(holds(Some(negative(a)), -x));
}

#[kani::proof]
fn the_least_and_the_greatest_are_held() {
    let (a, b) = (any_bounds(), any_bounds());
    let (x, y) = (any_in(a), any_in(b));
    assert!(min(a, b).is_some() && holds(min(a, b), x.min(y)));
    assert!(max(a, b).is_some() && holds(max(a, b), x.max(y)));
    assert!(holds(hull(a, b), x) && holds(hull(a, b), y));
}

/// The whole part is a multiple of one, at most the number and less than one below it.
#[kani::proof]
fn whole_parts_are_held() {
    let a = any_bounds();
    let x = any_in(a);
    let whole = x & -ONE;
    assert!(whole <= x && x - whole < ONE && whole % ONE == 0);
    assert!(holds(floor(a), whole));
}

/// What is compared is 1 or 0 where that is certain, and either where it is not.
#[kani::proof]
fn comparisons_are_held() {
    let (a, b) = (any_bounds(), any_bounds());
    let (x, y) = (any_in(a), any_in(b));
    assert!(holds(Some(at_most(a, b)), if x <= y { ONE } else { 0 }));
}

/// A point is held by its own bounds, and nothing else is.
#[kani::proof]
fn a_point_is_itself() {
    let (q, x): (i64, i64) = (kani::any(), kani::any());
    let b = exactly(q);
    assert!((b.lo <= x && x <= b.hi) == (x == q));
}

/// Numbers beyond the most are given up on, never cut off.
#[kani::proof]
fn what_does_not_fit_is_given_up() {
    let (lo, hi): (i128, i128) = (kani::any(), kani::any());
    match fit(lo, hi) {
        Some(b) => assert!(i128::from(b.lo) == lo && i128::from(b.hi) == hi && lo <= hi),
        None => assert!(lo > hi || lo < -i128::from(MOST) || hi > i128::from(MOST)),
    }
}

/// Nothing on the way to a product or a quotient is too long for 128 bits, and nothing is divided by zero.
#[kani::proof]
fn products_and_quotients_fit() {
    let (a, b) = (any_bounds(), any_bounds());
    let _ = (mul(a, b), square(a), div(a, b));
}

/// Several claims pass together only when there are some and each one is proved, and they fail together exactly when one is
/// false. So an answer that is open is never read as a pass, whatever stands beside it.
#[kani::proof]
#[kani::unwind(10)]
fn nothing_open_or_false_is_told_as_proved() {
    use crate::claims_outcome::*;
    let all: [Verdict; 8] = kani::any();
    let count: usize = kani::any();
    kani::assume(count <= all.len());
    let some = &all[..count];
    let is = |wanted: Verdict| some.iter().any(|verdict| *verdict == wanted);
    let told = outcome(some);
    assert!((told == ClaimsOutcome::SomeRefused) == is(Verdict::Refused));
    assert!((told == ClaimsOutcome::AllProved) == (count > 0 && !is(Verdict::Refused) && !is(Verdict::Undecided)));
}
