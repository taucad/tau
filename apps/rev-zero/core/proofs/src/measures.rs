use crate::protocol::*;

/// In every size a window of a Mac can have, and however wide the person draws its columns, the model keeps a usable width
/// beside those that are open. So nothing is ever cut off at the edge.
#[kani::proof]
fn a_window_has_room_for_what_is_open() {
    let (width, has_list, has_panel): (u32, bool, bool) = (kani::any(), kani::any(), kani::any());
    kani::assume(width >= window_least(has_list, has_panel));
    let (list, panel): (u32, u32) = (kani::any(), kani::any());
    kani::assume(if has_list { (LIST_LEAST..=LIST_MOST).contains(&list) } else { list == 0 });
    kani::assume(if has_panel { (PANEL_LEAST..=PANEL_MOST).contains(&panel) } else { panel == 0 });
    assert!(width >= list + panel && width - list - panel >= MODEL);
    // And never less than the list has, or the system finds no end.
    assert!(width - list - panel > list);
}

/// With one column a window can stand beside another one on the smallest screen, and closing something never makes it grow.
#[kani::proof]
fn a_window_grows_only_for_more() {
    let (has_list, has_panel): (bool, bool) = (kani::any(), kani::any());
    let least = window_least(has_list, has_panel);
    assert!(least >= window_least(false, has_panel) && least >= window_least(has_list, false));
    assert!((has_list && has_panel) || least == WINDOW_LEAST[0]);
}
