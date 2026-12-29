use crate::protocol::*;

/// No list of choices opens in the middle of a window that has the room for it at the button.
#[kani::proof]
fn choices_open_at_the_button() {
    let (what, width, height, has_windows): (Opens, u32, u32, bool) = (kani::any(), kani::any(), kani::any(), kani::any());
    let opened = opens_as(what, width, height, has_windows);
    if what != Opens::Place && width >= PANEL + MODEL && height >= LIST_HEIGHT {
        assert!(opened == OpensAs::Menu || opened == OpensAs::Popover);
    }
    // And a card with pages is never put where it does not fit.
    if what == Opens::Pages && opened == OpensAs::Popover {
        let card = pages_card(height);
        assert!(width >= card.width + 2 * EDGE && height >= card.height + 2 * EDGE);
        assert!(card.height >= CHOICES_HIGH);
    }
}

/// A window that grows never turns what opens at the button into something that takes the screen.
#[kani::proof]
fn more_room_never_takes_the_screen() {
    let (what, width, height, has_windows): (Opens, u32, u32, bool) = (kani::any(), kani::any(), kani::any(), kani::any());
    let (wider, higher): (u32, u32) = (kani::any(), kani::any());
    kani::assume(wider >= width && higher >= height);
    if opens_as(what, width, height, has_windows) != OpensAs::Sheet {
        assert!(opens_as(what, wider, higher, has_windows) != OpensAs::Sheet);
    }
}

/// Where the system keeps windows for such places, nothing covers the model for them.
#[kani::proof]
fn a_place_has_its_window() {
    let (width, height): (u32, u32) = (kani::any(), kani::any());
    assert!(opens_as(Opens::Place, width, height, true) == OpensAs::Window);
}
