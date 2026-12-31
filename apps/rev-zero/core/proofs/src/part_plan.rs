//! For all pins and all numbers.

use super::part_meet::any_line;
use crate::protocol::{PartHeld, part_may_change};

fn any_held() -> Option<PartHeld> {
    any_line().map(|pin| PartHeld { pin, number: kani::any() })
}

/// A package that nobody asked for is never moved to another content and never taken away.
#[kani::proof]
#[kani::unwind(33)]
fn what_nobody_asked_for_stays() {
    let (before, after) = (any_held(), any_held());
    if part_may_change(before, after, false) {
        assert!(before.is_none() || after == before);
    }
}

/// Also when it is asked for, no package goes back to an older state of its library.
#[kani::proof]
#[kani::unwind(33)]
fn nothing_goes_back() {
    let (before, after) = (any_held(), any_held());
    if let (true, Some(before), Some(after)) = (part_may_change(before, after, kani::any()), before, after) {
        assert!(after.number >= before.number);
    }
}

/// And that is all it forbids: what is new, what is dropped on request, what is newer and what stays as it is are free.
#[kani::proof]
#[kani::unwind(33)]
fn nothing_else_is_refused() {
    let (before, after) = (any_held(), any_held());
    assert!(part_may_change(None, after, false));
    assert!(part_may_change(before, None, true));
    assert!(part_may_change(before, before, kani::any()));
    if let (Some(old), Some(new)) = (before, after) {
        kani::assume(new.number >= old.number);
        assert!(part_may_change(before, after, true));
    }
}
