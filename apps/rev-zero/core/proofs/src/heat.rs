use crate::heat_rules as rules;

/// What is missing at one node is never forgotten at the next, and a number that is none makes the whole bound endless.
#[kani::proof]
fn a_bound_never_shrinks() {
    let (before, share, gives): (f64, f64, f64) = (kani::any(), kani::any(), kani::any());
    let after = rules::lacks(before, share, gives);
    assert!(!after.is_nan());
    assert!(before.is_nan() || after >= before);
    assert!(share.is_nan() || after >= share);
    if before.is_nan() || share.is_nan() || !(gives > 0.0) {
        assert!(after == f64::INFINITY);
    }
}

/// A result comes out only when the last round moved no more than the larger of the two limits. A temperature that is no
/// number never comes to rest, and before the tenth round only the strict limit counts.
#[kani::proof]
fn only_what_rests_has_settled() {
    let (moved, before, close, near): (f64, f64, f64, f64) = (kani::any(), kani::any(), kani::any(), kani::any());
    kani::assume(close <= near);
    let round = kani::any();
    if rules::has_settled(moved, before, close, near, round) {
        assert!(moved <= near && (round > 10 || moved <= close));
    }
}
