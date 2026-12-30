//! Parts that stand alone are those that were chosen, and something is always left to see.

use crate::protocol::*;

/// Four parts, each more repeats the step. Nothing chosen, everything chosen and a model without parts make no difference.
#[kani::proof]
#[kani::unwind(6)]
fn parts_stand_alone_only_beside_others() {
    let seen: [bool; 4] = kani::any();
    let count: usize = kani::any();
    kani::assume(count <= 4);
    let seen = &seen[..count];
    let chosen = seen.iter().filter(|one| **one).count();
    assert!(stands_out(seen.iter().copied()) == (chosen > 0 && chosen < count));
}

/// A part that did not stand alone comes in only as a new copy of one that did with all of its copies.
#[kani::proof]
fn nothing_joins_that_was_not_chosen() {
    let (in_row, was_shown): (Option<bool>, bool) = kani::any();
    let shown = stays_shown(in_row, was_shown);
    assert!(!shown || was_shown || in_row == Some(true));
    assert!(in_row.is_some() || shown == was_shown);
}
