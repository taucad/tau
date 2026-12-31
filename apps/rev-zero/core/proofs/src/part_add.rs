use super::part_meet::any_line;
use crate::protocol::part_may_change;

/// A package that nobody asked for is never moved to another content and never taken away. For all pins.
#[kani::proof]
#[kani::unwind(33)]
fn what_nobody_asked_for_stays() {
    let (before, after) = (any_line(), any_line());
    if part_may_change(before, after, false) {
        assert!(before.is_none() || after == before);
    }
}

/// And that is all it forbids: what is asked for, what is new and what stays as it is are free.
#[kani::proof]
#[kani::unwind(33)]
fn nothing_else_is_refused() {
    let (before, after) = (any_line(), any_line());
    assert!(part_may_change(before, after, true));
    assert!(part_may_change(None, after, false));
    assert!(part_may_change(before, before, kani::any()));
}
