use crate::protocol::*;

/// A network that fails in front of the person is never hidden from them, and leaving the app is never called a failure.
#[kani::proof]
fn only_a_break_on_the_screen_is_told() {
    let (left, is_away): (bool, bool) = (kani::any(), kani::any());
    let told = line_broke(left, is_away, kani::any()) == BrokenLine::Tell;
    assert!(told == (!left && !is_away));
}

/// Nothing is asked for again while the app is away, where the connection would only break once more.
#[kani::proof]
fn nothing_is_asked_again_from_away() {
    assert!(line_broke(kani::any(), true, kani::any()) != BrokenLine::AskAgain);
}

/// A step is asked for again only so often, wherever the app is each time.
#[kani::proof]
#[kani::unwind(6)]
fn picking_up_ends() {
    let mut pick_ups = 0;
    while matches!(line_broke(kani::any(), kani::any(), pick_ups), BrokenLine::AskAgain | BrokenLine::Wait) {
        pick_ups += 1;
        assert!(pick_ups <= MAXIMUM_PICK_UPS);
    }
}
