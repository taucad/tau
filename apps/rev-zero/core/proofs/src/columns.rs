use crate::protocol::*;

/// What the columns that stand beside a model leave of the width.
fn left(width: u32, shared: Columns, has_panel: bool) -> u32 {
    let list = if shared.list == ListPlace::Beside { LIST } else { 0 };
    let panel = if has_panel && shared.is_panel_beside { PANEL } else { 0 };
    width.saturating_sub(list + panel)
}

/// In a window of any size, a column stands beside the model only when the model keeps a usable width.
#[kani::proof]
fn a_model_is_never_squeezed() {
    let (width, height, has_panel): (u32, u32, bool) = (kani::any(), kani::any(), kani::any());
    let shared = columns(width, height, has_panel);
    let left = left(width, shared, has_panel);
    assert!(left == width || left >= MODEL);
    if shared.list == ListPlace::Beside && has_panel && shared.is_panel_beside {
        assert!(left >= MODEL_BETWEEN);
    }
}

/// A larger window never takes a column away.
#[kani::proof]
fn more_room_never_takes_a_column_away() {
    let (width, height, has_panel): (u32, u32, bool) = (kani::any(), kani::any(), kani::any());
    let (wider, higher): (u32, u32) = (kani::any(), kani::any());
    kani::assume(wider >= width && higher >= height);
    let (before, after) = (columns(width, height, has_panel), columns(wider, higher, has_panel));
    assert!(!before.is_panel_beside || after.is_panel_beside);
    assert!(before.list != ListPlace::Beside || after.list == ListPlace::Beside);
    assert!(before.list == ListPlace::Beneath || after.list != ListPlace::Beneath);
}

/// The list makes way for a panel only, and opening one never moves the list underneath or changes where panels go.
#[kani::proof]
fn a_list_waits_only_for_a_panel() {
    let (width, height): (u32, u32) = (kani::any(), kani::any());
    let (without, with) = (columns(width, height, false), columns(width, height, true));
    assert!(without.list != ListPlace::Waiting);
    assert!((without.list == ListPlace::Beneath) == (with.list == ListPlace::Beneath));
    assert!(without.is_panel_beside == with.is_panel_beside);
}
