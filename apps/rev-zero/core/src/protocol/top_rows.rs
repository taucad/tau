//! What stands in the row of buttons at the top of each column: the list, the model and a panel (D1110).
//!
//! `columns.rs` says which columns a window has. Here each of them gets one row, as wide as the column itself, with what
//! acts on that column and nothing else. Before, the row of the model went on over the panel beside it, so the panel had a
//! second row beneath, and the name of the project stood in the middle of both.
//!
//! The proofs hold for every window and for everything that can be open. That the system's bar is as wide as the model's
//! column, and that all rows are level, CI measures on every view it photographs (`DemoRows`).

use super::bar::{bar_taken, title_room, BarSide};
use super::columns::{columns, Columns, ListPlace, LIST, PANEL};
use super::routing::Panel;
use super::spacing::{MARGIN, TARGET, WITHIN};

/// The hairline between two columns takes this much at most.
pub const DIVIDER: u32 = 1;
/// The least that the project's name keeps in the model's row: about eight letters and the arrow.
pub const NAME_LEAST: u32 = 2 * TARGET + WITHIN;
/// The least that a title keeps in a panel's row: what a cross and two actions leave.
pub const PANEL_NAME_LEAST: u32 = PANEL - 2 * MARGIN - 3 * (TARGET + WITHIN);

const _: () = assert!(NAME_LEAST >= 2 * TARGET && PANEL_NAME_LEAST >= NAME_LEAST);

/// What a row depends on. Every combination is possible, so no proof assumes one away.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[cfg_attr(not(kani), derive(uniffi::Record))]
#[cfg_attr(kani, derive(kani::Arbitrary))]
pub struct OpenNow {
    /// The conversation lies over the model and is no column.
    pub panel: Option<Panel>,
    /// How many sessions, and pages of them, lie on the project's conversation (`trail.rs`).
    pub trail: u32,
    /// The last of them is a session, and not the page of all.
    pub is_session_in_front: bool,
    /// The person has not put the list away.
    pub wants_list: bool,
    /// The room was asked for, and then its picture is there.
    pub in_room: bool,
    pub is_room_open: bool,
    /// This device can show a model in the room.
    pub has_room: bool,
    /// The project has sessions to show.
    pub has_sessions: bool,
}

/// From where to where a column goes.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[cfg_attr(not(kani), derive(uniffi::Record))]
pub struct ColumnSpan {
    pub from: u32,
    pub width: u32,
}

/// What stands beside the model at the right.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[cfg_attr(not(kani), derive(uniffi::Enum))]
#[cfg_attr(kani, derive(kani::Arbitrary))]
pub enum RightColumn {
    Nothing,
    One { panel: Panel },
    /// A session, or the page of all. `is_nested`: it lies on another of them, and there is a way back.
    Sessions { is_session: bool, is_nested: bool },
}

/// What stands at the right of the project's name.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[cfg_attr(not(kani), derive(uniffi::Enum))]
pub enum ModelActions {
    Nothing,
    /// Undo and redo.
    Changes,
    /// Undo and redo, and the way to the room. While the room is on its way, a wheel stands there.
    ChangesAndRoom,
    /// The way back from the room alone, while it is on its way.
    Room,
    /// "Place again", and the way back from the room.
    InRoom,
    /// The way to all sessions.
    Sessions,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[cfg_attr(not(kani), derive(uniffi::Record))]
pub struct ModelRow {
    pub span: ColumnSpan,
    /// The list is not beside the model, and this brings it.
    pub has_list_button: bool,
    pub actions: ModelActions,
    /// The row has no room for it, so the menu under the name has it.
    pub room_in_menu: bool,
    pub changes_in_menu: bool,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[cfg_attr(not(kani), derive(uniffi::Record))]
pub struct TopRows {
    pub columns: Columns,
    /// The list's column, while it is there. It shows the sessions while one of them is open at the right.
    pub list: Option<ColumnSpan>,
    pub list_has_sessions: bool,
    pub model: ModelRow,
    /// The panel's column, while it is there, and what is in it. `panel_row` says what its row holds.
    pub panel: Option<ColumnSpan>,
    pub beside: RightColumn,
}

/// A session has the place of every panel but the conversation, as `panel_pressed` has it.
fn beside(on: OpenNow) -> RightColumn {
    match on.panel {
        _ if on.trail > 0 => RightColumn::Sessions { is_session: on.is_session_in_front, is_nested: on.trail > 1 },
        Some(Panel::Conversation) | None => RightColumn::Nothing,
        Some(panel) => RightColumn::One { panel },
    }
}

/// The buttons at the left of the name, as `title_room` counts them.
pub fn model_left(row: ModelRow) -> BarSide {
    BarSide { ones: row.has_list_button as u8, pairs: 0, wides: 0 }
}

/// And those at the right.
#[cfg_attr(not(kani), uniffi::export)]
pub fn actions_side(actions: ModelActions) -> BarSide {
    let (ones, pairs, wides) = match actions {
        ModelActions::Nothing => (0, 0, 0),
        ModelActions::Changes => (0, 1, 0),
        ModelActions::ChangesAndRoom => (1, 1, 0),
        ModelActions::Room => (1, 0, 0),
        ModelActions::InRoom => (2, 0, 0),
        ModelActions::Sessions => (0, 0, 1),
    };
    BarSide { ones, pairs, wides }
}

/// How a window is shared out, and what stands in the row of the model.
#[cfg_attr(not(kani), uniffi::export)]
pub fn top_rows(width: u32, height: u32, on: OpenNow) -> TopRows {
    let beside = beside(on);
    let has_panel = beside != RightColumn::Nothing;
    let columns = columns(width, height, has_panel);
    let list = (columns.list == ListPlace::Beside && on.wants_list).then_some(ColumnSpan { from: 0, width: LIST });
    let panel = (columns.is_panel_beside && has_panel).then_some(ColumnSpan { from: width.saturating_sub(PANEL), width: PANEL });
    let from = if list.is_some() { LIST + DIVIDER } else { 0 };
    let to = if panel.is_some() { width.saturating_sub(PANEL + DIVIDER) } else { width };
    let span = ColumnSpan { from, width: to.saturating_sub(from) };

    let mut row = ModelRow { span, has_list_button: list.is_none(), actions: ModelActions::Nothing, room_in_menu: false, changes_in_menu: false };
    let has_both = title_room(span.width, model_left(row), actions_side(ModelActions::ChangesAndRoom)) >= NAME_LEAST;
    let are_sessions_beside = panel.is_some() && matches!(beside, RightColumn::Sessions { .. });
    if on.panel == Some(Panel::Conversation) {
        // It covers the model, so what acts on the model waits until that is in sight again.
        row.actions = if on.has_sessions && !are_sessions_beside { ModelActions::Sessions } else { ModelActions::Nothing };
    } else if on.has_room && on.is_room_open {
        row.actions = ModelActions::InRoom;
        row.changes_in_menu = true;
    } else if !on.has_room {
        row.actions = ModelActions::Changes;
    } else if has_both {
        row.actions = ModelActions::ChangesAndRoom;
    } else if on.in_room {
        // It is the way back, and has to stay under the finger that pressed it.
        row.actions = ModelActions::Room;
        row.changes_in_menu = true;
    } else {
        row.actions = ModelActions::Changes;
        row.room_in_menu = true;
    }
    let list_has_sessions = list.is_some() && matches!(beside, RightColumn::Sessions { is_session: true, .. });
    TopRows { columns, list, list_has_sessions, model: row, panel, beside }
}

/// What the row of a panel holds: one way out first, which is the cross or the arrow, and then, in this order, the rest.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[cfg_attr(not(kani), derive(uniffi::Record))]
pub struct PanelRow {
    /// The way back, in the place of the cross, because something lies beneath (D249).
    pub has_back: bool,
    /// The way out of all of it at once is then in the session's menu.
    pub closes_in_menu: bool,
    /// "Show whole model", at the right.
    pub whole_model: bool,
    /// "Reset all", at the right of that.
    pub reset_all: bool,
    /// What else can be done with a session.
    pub has_menu: bool,
}

/// `wants_whole` and `has_parameters` change with the model, so the panel asks for its row by itself and not the whole window.
#[cfg_attr(not(kani), uniffi::export)]
pub fn panel_row(beside: RightColumn, wants_whole: bool, has_parameters: bool) -> PanelRow {
    let panel = if let RightColumn::One { panel } = beside { Some(panel) } else { None };
    PanelRow {
        has_back: matches!(beside, RightColumn::Sessions { is_nested: true, .. }),
        closes_in_menu: matches!(beside, RightColumn::Sessions { is_nested: true, is_session: true }),
        whole_model: wants_whole && panel.is_some(),
        reset_all: has_parameters && panel == Some(Panel::Parameters),
        has_menu: matches!(beside, RightColumn::Sessions { is_session: true, .. }),
    }
}

/// Where things stand in a row of our own, from its own left edge: `MARGIN` at both ends and `WITHIN` between neighbours.
pub fn own_left(place: u32) -> u32 {
    MARGIN + place * (TARGET + WITHIN)
}

/// The room for the title between so many buttons at the left and at the right.
pub fn own_room(width: u32, left: u32, right: u32) -> u32 {
    width.saturating_sub(own_left(left) + own_left(right))
}

/// The least width at which the row of the model holds what it holds and a name.
pub fn model_needs(row: ModelRow) -> u32 {
    bar_taken(model_left(row)) + bar_taken(actions_side(row.actions)) + 2 * super::bar::TITLE_AIR + NAME_LEAST
}
