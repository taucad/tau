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

/// Of two errors neither is lost, and one that is no number never looks small.
#[kani::proof]
fn the_worse_of_two_errors_is_kept() {
    let (one, other): (f64, f64) = (kani::any(), kani::any());
    let worse = rules::worse(one, other);
    assert!(!worse.is_nan());
    assert!(if one.is_nan() || other.is_nan() { worse == f64::INFINITY } else { worse >= one && worse >= other });
}

/// A study stops at a grid only when every part is seen on it, and after three grids of which neither step moved anything
/// too much. An error that is no number never stops it.
#[kani::proof]
fn a_grid_is_fine_enough_only_after_three() {
    let (now, before, accuracy): (f64, f64, f64) = (kani::any(), kani::any(), kani::any());
    kani::assume(accuracy > 1e-300 && accuracy <= 1.0);
    let (is_whole, steps) = (kani::any(), kani::any());
    if rules::is_fine_enough(is_whole, steps, rules::still_moves(now, before), accuracy) {
        assert!(is_whole && steps >= 2);
        assert!(now <= accuracy / 2.0 && before / 2.0 <= accuracy / 2.0);
    }
}

/// Solving again always comes to an end: each time it is asked for more exactly, and never for more than the least. It ends
/// early only when the answer is good enough.
#[kani::proof]
fn solving_again_comes_to_an_end() {
    let (off, allowed, ask, least): (f64, f64, f64, f64) = (kani::any(), kani::any(), kani::any(), kani::any());
    kani::assume(ask.is_finite() && least > 0.0 && least.is_finite());
    match rules::asks_next(off, allowed, ask, least) {
        Some(next) => assert!(next < ask && next >= least && !(off <= allowed)),
        None => assert!(off <= allowed || ask <= least),
    }
}

/// A step in which something melts is done only when the last round moved next to nothing, and either every cube is what
/// that round took it for or their turns are over.
#[kani::proof]
fn a_melting_step_is_done_only_at_rest() {
    let (moved, is_same, round, turns): (f64, bool, usize, usize) = (kani::any(), kani::any(), kani::any(), kani::any());
    if rules::has_melted(moved, is_same, round, turns) {
        assert!(moved <= 1e-4 && (is_same || round >= turns));
    }
    // Before the first round nothing has moved yet, which counts as endless.
    assert!(!rules::has_melted(f64::INFINITY, is_same, round, turns));
}

/// Every corner solid makes a solid cube, every corner liquid a liquid one, and exactly half still counts as solid. For
/// corners that are melted by sixteenths.
#[kani::proof]
fn a_cube_is_what_most_of_it_is() {
    let sixteenths: [u8; 8] = kani::any();
    kani::assume(sixteenths.iter().all(|s| *s <= 16));
    let sum: u32 = sixteenths.iter().map(|s| u32::from(*s)).sum();
    assert_eq!(rules::is_liquid(sixteenths.map(|s| f64::from(s) / 16.0)), sum > 64);
}

/// There are at least as many steps as were asked for, and never none. The four lengths, 1, 2, 4 and 8, taken this often each,
/// make up 15 times the shortest, which is what a step is worked out from.
#[kani::proof]
fn no_step_is_left_out() {
    let many: usize = kani::any();
    kani::assume(many <= 1 << 40);
    let each = rules::steps_of_each(many);
    assert!(each >= 1 && 4 * each >= many);
    assert_eq!((0..4).map(|lot| each << lot).sum::<usize>(), 15 * each);
}

/// A bound is given only for a material that has one number in all directions, and a rough answer that gives heat off.
#[kani::proof]
fn a_bound_needs_one_number() {
    let k: [[f64; 3]; 3] = kani::any();
    if rules::is_alike(&k) {
        assert!(k[0][0] == k[1][1] && k[1][1] == k[2][2]);
        assert!(k[0][1] == 0.0 && k[0][2] == 0.0 && k[1][0] == 0.0 && k[1][2] == 0.0 && k[2][0] == 0.0 && k[2][1] == 0.0);
    }
    let (high, gives): (f64, f64) = (kani::any(), kani::any());
    if rules::can_bound(high, gives) {
        assert!(!high.is_nan() && !gives.is_nan() && high > 0.0 && gives > 0.0);
    }
}

/// A rod ends at least `least` inside of the surface and less than one cube further, on either side. For surfaces that cross
/// a line at any 256th of a cube, up to 1024 cubes along.
#[kani::proof]
fn a_rod_is_never_too_short() {
    let (at, inside): (u32, u32) = (kani::any(), kani::any());
    kani::assume(at <= 1024 * 256 && inside <= 256);
    let (crossing, least) = (f64::from(at) / 256.0, f64::from(inside) / 256.0);
    let faces_up: bool = kani::any();
    let end = rules::rod_end(crossing, least, faces_up);
    let long = if faces_up { crossing - end } else { end - crossing };
    assert!(long >= least && long < least + 1.0);
    // From both sides of a wall they do not pass each other.
    assert!(2.0 * (rules::SHORTEST + 1.0) <= rules::THIN);
}

/// Only water that has the time and something cold enough freezes.
#[kani::proof]
fn only_what_gets_cold_freezes() {
    let (is_over_time, coldest, at): (bool, f64, f64) = (kani::any(), kani::any(), kani::any());
    assert_eq!(rules::can_freeze(is_over_time, coldest, at), is_over_time && coldest < at);
}
