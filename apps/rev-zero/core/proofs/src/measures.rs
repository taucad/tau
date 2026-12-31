use crate::protocol::*;

/// In every size a window of a Mac can have, and however wide the person draws its columns, the model keeps a usable width
/// beside those that are there. So nothing is ever cut off at the edge.
#[kani::proof]
fn a_window_keeps_room_for_the_model() {
    let (width, has_panel): (u32, bool) = (kani::any(), kani::any());
    kani::assume(width >= WINDOW_LEAST[0]);
    let has_list = list_has_room(width, has_panel);
    let list = if has_list { LIST } else { 0 };
    let panel = if has_panel { panel_most(width, has_list) } else { 0 };
    assert!(width >= list + panel && width - list - panel >= MODEL_LEAST);
    assert!(panel == 0 || panel >= PANEL_LEAST);
}

/// Only an open panel takes the list away, and a window that grows never does.
#[kani::proof]
fn the_list_comes_back() {
    let (width, wider, has_panel): (u32, u32, bool) = (kani::any(), kani::any(), kani::any());
    kani::assume(width >= WINDOW_LEAST[0] && wider >= width);
    assert!(list_has_room(width, false));
    assert!(!list_has_room(width, has_panel) || list_has_room(wider, has_panel));
}
