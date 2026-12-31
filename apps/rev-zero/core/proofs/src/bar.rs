use crate::protocol::*;

fn any_side() -> BarSide {
    let side: BarSide = kani::any();
    kani::assume(side.ones <= 4 && side.pairs <= 4 && side.wides <= 4);
    side
}

fn any_bar() -> u32 {
    let bar = kani::any();
    kani::assume(bar <= 10_000);
    bar
}

/// Whatever the width of the row, the buttons in it and the length of the name: a title that keeps to its room stands clear
/// of the buttons at both sides.
#[kani::proof]
fn a_title_stands_between_its_buttons() {
    let (bar, left, right, width) = (any_bar(), any_side(), any_side(), kani::any::<u32>());
    kani::assume(width > 0 && width <= title_room(bar, left, right));
    let place = title_place(bar, left, right, width);
    assert!(place >= (bar_taken(left) + TITLE_AIR) as i64);
    assert!(place + width as i64 <= bar as i64 - (bar_taken(right) + TITLE_AIR) as i64);
}

/// The room is needed: a title wider than what the buttons leave lies beneath one of them wherever it is put. That is what a
/// long name did.
#[kani::proof]
fn a_wider_title_would_be_covered() {
    let (bar, left, right, width, place) = (any_bar(), any_side(), any_side(), kani::any::<u32>(), kani::any::<i64>());
    let free = bar as i64 - bar_taken(left) as i64 - bar_taken(right) as i64;
    kani::assume(free > 0 && width as i64 > free);
    kani::assume(place >= -100_000 && place <= 100_000);
    assert!(place < bar_taken(left) as i64 || place + width as i64 > bar as i64 - bar_taken(right) as i64);
}

/// The room is not given away: no title could be wider by more than the air at its ends, except where a name is long enough.
#[kani::proof]
fn a_title_gets_all_the_room_there_is() {
    let (bar, left, right) = (any_bar(), any_side(), any_side());
    let (room, taken) = (title_room(bar, left, right), bar_taken(left) + bar_taken(right));
    assert!(room == TITLE_MOST || room + taken + 2 * TITLE_AIR >= bar);
}

/// On every page of the app, in the narrowest window, something is left of the name that a finger finds, and the name of
/// the app fits in whole.
#[kani::proof]
fn a_title_is_always_there() {
    let bar = any_bar();
    kani::assume(bar >= BAR_LEAST);
    let one = BarSide { ones: 1, pairs: 0, wides: 0 };
    let over_a_model = BarSide { ones: 1, pairs: 1, wides: 0 };
    let in_the_room = BarSide { ones: 2, pairs: 0, wides: 0 };
    let over_a_conversation = BarSide { ones: 0, pairs: 0, wides: 1 };
    let on_the_projects = BarSide { ones: 0, pairs: 1, wides: 0 };
    for right in [over_a_model, in_the_room, over_a_conversation, one] {
        assert!(title_room(bar, one, right) >= TARGET);
    }
    assert!(title_room(bar, one, on_the_projects) >= WORDMARK);
}
