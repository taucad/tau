use crate::protocol::*;

/// In every size a window can have, the model keeps a usable width beside the columns that are there.
#[kani::proof]
fn a_window_keeps_room_for_the_model() {
    let (width, has_panel): (u32, bool) = (kani::any(), kani::any());
    kani::assume(width >= WINDOW_LEAST[0]);
    let list = if list_has_room(width, has_panel) { LIST_LEAST } else { 0 };
    let panel = if has_panel { PANEL_LEAST } else { 0 };
    assert!(width - list - panel >= MODEL);
}

/// Only an open panel takes the list away, and a window that grows never does.
#[kani::proof]
fn the_list_comes_back() {
    let (width, wider, has_panel): (u32, u32, bool) = (kani::any(), kani::any(), kani::any());
    kani::assume(width >= WINDOW_LEAST[0] && wider >= width);
    assert!(list_has_room(width, false));
    assert!(!list_has_room(width, has_panel) || list_has_room(wider, has_panel));
}
