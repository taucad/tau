//! A hand never pulls a joint past where it ends.

use crate::protocol::*;

fn a_way() -> (f64, f64) {
    let (min, max): (f64, f64) = kani::any();
    kani::assume(joint_moves(min, max));
    (min, max)
}

/// Whatever the finger says, also when it says nothing, the joint stays where it can be.
#[kani::proof]
fn a_joint_stays_within_its_limits() {
    let (min, max) = a_way();
    let (position, step): (f64, f64) = kani::any();
    kani::assume(min <= position && position <= max);
    let next = joint_moved(position, step, min, max);
    assert!(min <= next && next <= max);
}

/// It goes the way of the step or stays, and a step that is no number moves nothing.
#[kani::proof]
fn a_joint_goes_the_way_it_is_pulled() {
    let (min, max) = a_way();
    let (position, step): (f64, f64) = kani::any();
    kani::assume(min <= position && position <= max);
    let next = joint_moved(position, step, min, max);
    assert!(!(step > 0.0) || next >= position);
    assert!(!(step < 0.0) || next <= position);
    assert!(step.is_finite() || next == position);
}

/// Any place that is asked for ends within the limits, and one that is within them is kept.
#[kani::proof]
fn a_place_is_brought_within_the_limits() {
    let (min, max) = a_way();
    let place: f64 = kani::any();
    let kept = joint_within(place, min, max);
    assert!(min <= kept && kept <= max);
    assert!(!(min <= place && place <= max) || kept == place);
}

/// The hand is told of the end on both sides, and only there.
#[kani::proof]
fn both_ends_are_felt() {
    let (min, max) = a_way();
    let position: f64 = kani::any();
    kani::assume(min <= position && position <= max);
    assert!(joint_at_limit(position, min, max) == (position == min || position == max));
}
