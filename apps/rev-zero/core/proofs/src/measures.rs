use crate::protocol::*;

/// In every size a window of a Mac can have, the list and a panel fit beside the model, and it keeps a usable width. So
/// nothing has to make way there.
#[kani::proof]
fn a_window_has_room_for_all_three() {
    let (width, has_list, has_panel): (u32, bool, bool) = (kani::any(), kani::any(), kani::any());
    kani::assume(width >= WINDOW_LEAST[0]);
    let beside = if has_list { LIST_LEAST } else { 0 } + if has_panel { PANEL_LEAST } else { 0 };
    assert!(width >= beside && width - beside >= MODEL_LEAST);
}
