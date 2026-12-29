//! An agent is never told that something is as it left it, or as it measured it, when that is not certain.

use crate::protocol::*;

/// "As you left it" is said only of what is there, was certain, and has the same stamp.
#[kani::proof]
fn what_was_left_is_never_claimed_wrongly() {
    let (left, now): (Option<u64>, Option<u64>) = kani::any();
    let since = left_since(left, now);
    assert!((since == Since::AsLeft) == (left.is_some() && left == now));
    assert!((since == Since::Gone) == now.is_none());
}

/// A change while it was measured, or at any time after, ends what a measurement says of the model as it is.
#[kani::proof]
fn a_measurement_never_outlives_its_model() {
    let (before, after, now): (u64, u64, u64) = kani::any();
    if still_measures(before, after, now) {
        assert!(before == now && after == now);
    }
    // It holds for a model that nobody touched, and again when a change was taken back.
    assert!(still_measures(now, now, now));
}
