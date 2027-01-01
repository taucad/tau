//! The bounds of a moment: that none of them says less than it must. Why they hold for any number of capacitors and however long it
//! lasts is in `specs/electronics/Moments.lean`.
use crate::any_below;
use crate::protocol::inrush::*;

fn small(most: u8) -> i32 {
    i32::from(kani::any::<u8>() % (most + 1))
}

/// Capacitors are taken together only where each stands between the same two metals.
#[kani::proof]
#[kani::unwind(10)]
fn capacitors_of_one_pair_share_their_metals() {
    let ends: [[u32; 2]; 3] = std::array::from_fn(|_| [any_below(4) as u32, any_below(4) as u32]);
    let count = any_below(4);
    let is_same = |one: [u32; 2], other: [u32; 2]| one == other || one == [other[1], other[0]];
    if is_one_pair(&ends[..count]) {
        for at in 0..count {
            assert!(is_same(ends[at], ends[0]));
        }
        kani::cover!(count == 3 && ends[1] != ends[0]);
    } else {
        assert!((1..count).any(|at| !is_same(ends[at], ends[0])));
    }
}

/// What is left is never below where it settles, and where it is above, the volts had no time to fall further: a smaller current
/// or a shorter time leaves as much or more.
#[kani::proof]
fn what_is_left_is_no_guess() {
    let (before, floor, rate, seconds) = (small(7) - 3, small(7) - 3, small(7), small(7));
    let (slower, sooner) = (small(7), small(7));
    kani::assume(slower <= rate && sooner <= seconds && floor <= before);
    let least = left(&before, &floor, &rate, &seconds);
    assert!(least >= floor && least <= before);
    assert!(least <= before - slower * sooner || least == floor);
    kani::cover!(least > floor && least < before);
}

/// The greatest current is no less than that of any parts that take something between nought and their most.
#[kani::proof]
#[kani::unwind(4)]
fn no_part_is_left_out() {
    let (first, most): (i32, [i32; 2]) = (small(7), [small(7), small(7)]);
    let takes = [small(7), small(7)];
    kani::assume(takes[0] <= most[0] && takes[1] <= most[1]);
    assert!(greatest(&first, &most) >= first + takes[0] + takes[1]);
    assert!(greatest(&first, &[]) == first);
}
