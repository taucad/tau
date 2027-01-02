use crate::protocol::*;

/// Any window of the app, which is never narrower than `BAR_LEAST`. The height has no limit.
fn any_window() -> (u32, u32) {
    let (width, height) = (kani::any(), kani::any());
    kani::assume(width >= BAR_LEAST && width <= 10_000);
    (width, height)
}

fn end(span: ColumnSpan) -> u32 {
    span.from + span.width
}

/// The columns share out the window: together with the hairlines between them they are exactly as wide as it is, and none
/// lies over another. So a row that keeps to its column is over nothing of its neighbour.
#[kani::proof]
fn the_columns_share_out_the_window() {
    let ((width, height), on) = (any_window(), kani::any());
    let rows = top_rows(width, height, on);
    match rows.list {
        Some(list) => assert!(list.from == 0 && rows.model.span.from == end(list) + DIVIDER),
        None => assert!(rows.model.span.from == 0),
    }
    match rows.panel {
        Some(panel) => assert!(panel.from == end(rows.model.span) + DIVIDER && end(panel) == width),
        None => assert!(end(rows.model.span) == width),
    }
    assert!(rows.list.is_some() == (on.wants_list && rows.columns.list == ListPlace::Beside));
    assert!(rows.panel.is_some() == (rows.columns.is_panel_beside && rows.beside != RightColumn::Nothing));
}

/// In every window and whatever is open, the buttons of the model's row fit into its column beside a name that can be read,
/// and a title that keeps to its room is clear of them.
#[kani::proof]
fn the_row_of_the_model_stays_over_the_model() {
    let ((width, height), on) = (any_window(), kani::any());
    let row = top_rows(width, height, on).model;
    assert!(model_needs(row) <= row.span.width);
    let (left, right) = (model_left(row), actions_side(row.actions));
    let room = title_room(row.span.width, left, right);
    assert!(room >= NAME_LEAST);
    let title: u32 = kani::any();
    kani::assume(title > 0 && title <= room);
    let place = title_place(row.span.width, left, right, title);
    assert!(place >= (bar_taken(left) + TITLE_AIR) as i64);
    assert!(place + title as i64 <= row.span.width as i64 - (bar_taken(right) + TITLE_AIR) as i64);
}

/// The same for a panel: the way out, the title and the actions stand beside each other inside the column, and
/// the title keeps its room. Also in the narrowest panel that a person can draw on a Mac something is left of it.
#[kani::proof]
fn the_row_of_a_panel_stays_over_the_panel() {
    let (beside, wants_whole, has_parameters) = (kani::any(), kani::any(), kani::any());
    let row = panel_row(beside, wants_whole, has_parameters);
    let (left, right) = (1, row.whole_model as u32 + row.reset_all as u32 + row.has_menu as u32);
    assert!(own_room(PANEL, left, right) >= PANEL_NAME_LEAST);
    let width: u32 = kani::any();
    kani::assume(width >= PANEL_LEAST && width <= PANEL_MOST);
    assert!(own_room(width, left, right) >= 2 * TARGET);
    // The buttons and the gaps at both sides and the title are together as wide as the column.
    assert!(own_left(left) + own_room(width, left, right) + own_left(right) == width);
}

/// Nothing is in two places. The button that opens a column is there exactly while the column is not, and what the row has
/// no room for is in the menu and not in the row.
#[kani::proof]
fn nothing_stands_twice() {
    let ((width, height), on): (_, OpenNow) = (any_window(), kani::any());
    let rows = top_rows(width, height, on);
    let row = rows.model;
    assert!(row.has_list_button == rows.list.is_none());
    let are_sessions_beside = rows.panel.is_some() && matches!(rows.beside, RightColumn::Sessions { .. });
    if on.panel == Some(Panel::Conversation) {
        assert!((row.actions == ModelActions::Sessions) == (on.has_sessions && !are_sessions_beside));
    } else {
        // Over the model, each of the two is in the row or in the menu, and never in both. Without a room there is no way to it.
        let has_changes = matches!(row.actions, ModelActions::Changes | ModelActions::ChangesAndRoom);
        let has_room = matches!(row.actions, ModelActions::Room | ModelActions::ChangesAndRoom | ModelActions::InRoom);
        assert!(has_changes != row.changes_in_menu);
        assert!((has_room != row.room_in_menu) == on.has_room && (on.has_room || !has_room && !row.room_in_menu));
    }
}

/// A button goes into the menu only when the name would have too little room with it, and the way back from the room never
/// does.
#[kani::proof]
fn a_button_leaves_only_when_it_has_to() {
    let ((width, height), on): (_, OpenNow) = (any_window(), kani::any());
    let row = top_rows(width, height, on).model;
    if row.room_in_menu || row.changes_in_menu && !on.is_room_open {
        assert!(title_room(row.span.width, model_left(row), actions_side(ModelActions::ChangesAndRoom)) < NAME_LEAST);
    }
    assert!(!(row.room_in_menu && (on.in_room || on.is_room_open)));
}

/// Whatever is beside the model, its row begins with one way out of it: the way back exactly when something lies beneath, and
/// else the cross. So going back often enough always comes to the cross. From a deeper session the menu closes all at once.
#[kani::proof]
fn what_is_open_has_one_way_out() {
    let ((width, height), on): (_, OpenNow) = (any_window(), kani::any());
    let rows = top_rows(width, height, on);
    let row = panel_row(rows.beside, kani::any(), kani::any());
    assert!(row.has_back == (on.trail > 1));
    assert!(row.closes_in_menu == (row.has_back && row.has_menu));
    assert!(trail_step(on.trail, TrailMove::Closes).keeps == 0);
    if on.trail > 0 {
        let back = trail_step(on.trail, TrailMove::GoesBack { left: on.trail - 1 });
        assert!(back.keeps < on.trail && (back.keeps == 0) == !row.has_back);
    }
}

/// What is open beside the model never rearranges the row of the model: with a column as wide as before, the row is as it was.
/// Going from one panel to another changes nothing in it. Only the way to the sessions goes when they are there.
#[kani::proof]
fn a_control_moves_only_with_its_column() {
    let ((width, height), on, other): (_, OpenNow, OpenNow) = (any_window(), kani::any(), kani::any());
    let other = OpenNow { panel: other.panel, trail: other.trail, is_session_in_front: other.is_session_in_front, ..on };
    kani::assume((on.panel == Some(Panel::Conversation)) == (other.panel == Some(Panel::Conversation)));
    let (one, two) = (top_rows(width, height, on), top_rows(width, height, other));
    if one.model.span == two.model.span {
        assert!(one.model == two.model);
    }
    // And from one panel to another every column stays where it is.
    if (one.beside == RightColumn::Nothing) == (two.beside == RightColumn::Nothing) {
        assert!(one.model == two.model && one.list == two.list && one.panel == two.panel);
    }
}

/// The list shows the sessions only beside an open one.
#[kani::proof]
fn the_list_shows_sessions_beside_one() {
    let ((width, height), on): (_, OpenNow) = (any_window(), kani::any());
    let rows = top_rows(width, height, on);
    assert!(rows.list_has_sessions == (rows.list.is_some() && rows.panel.is_some() && on.trail > 0 && on.is_session_in_front));
}
