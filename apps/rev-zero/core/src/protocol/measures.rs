//! The measures of a page and of a window, in points. Those of a conversation are in `spacing.rs`, the corners in `style.rs`,
//! and the columns beside a model in `columns.rs`.
//!
//! There is one set for a finger and for a mouse. The owner compared the Mac with other apps and asked for the sizes of the
//! phone there, so nothing is smaller for a mouse. What a Mac has of its own is windows, and they keep room for the model.

use super::columns::{LIST, MODEL, PANEL};
use super::spacing::{MARGIN, TARGET, WITHIN};

/// Between neighbouring things.
pub const GAP: u32 = 12;
/// The assistant's bar on a wide screen, where the whole width would be a long way to look.
pub const BAR_WIDTH: u32 = 640;
/// The model in a row of the project list.
pub const ROW_PICTURE: u32 = 48;
/// The narrowest tile on a page of projects.
pub const TILE_WIDTH: u32 = 156;
/// What is seen of a small button inside a card. Its target is still the full size.
pub const CHIP_HEIGHT: u32 = 36;

/// The least a window of a Mac can be: a little less than half of the smallest screen a Mac has, so that two stand side by
/// side.
pub const WINDOW_LEAST: [u32; 2] = [720, 480];
/// How narrow the list and the panel can be drawn there, and how wide.
pub const LIST_LEAST: u32 = 200;
pub const LIST_MOST: u32 = 280;
pub const PANEL_LEAST: u32 = 280;
pub const PANEL_MOST: u32 = 420;
/// A sheet over a window, which a Mac makes as small as its words without this.
pub const SHEET_LEAST: [u32; 2] = [520, 560];

const _: () = assert!(WITHIN < GAP && GAP < MARGIN);
const _: () = assert!(CHIP_HEIGHT < TARGET && TARGET <= ROW_PICTURE);
// Two tiles stand side by side on a phone 360 wide.
const _: () = assert!(2 * TILE_WIDTH + GAP + 2 * MARGIN <= 360);
const _: () = assert!(LIST_LEAST <= LIST_MOST && PANEL_LEAST <= PANEL && PANEL <= PANEL_MOST);
// A sheet never covers the whole width of the window it belongs to.
const _: () = assert!(SHEET_LEAST[0] < WINDOW_LEAST[0]);
// The list floats over the page, and AppKit keeps its width free a second time: a page beside a list and a panel that is
// narrower than the list is a layout without an end, at which the app is closed. Tried on a Mac with macOS 27.
const _: () = assert!(LIST_MOST < MODEL);

/// The least width of a window by what is open in it. It grows when more is opened than it has room for, as Mac apps do, and
/// cannot be made narrower than that.
#[cfg_attr(not(kani), uniffi::export)]
pub fn window_least(has_list: bool, has_panel: bool) -> u32 {
    let needed = MODEL + if has_list { LIST_MOST } else { 0 } + if has_panel { PANEL_MOST } else { 0 };
    if needed > WINDOW_LEAST[0] { needed } else { WINDOW_LEAST[0] }
}

/// The numbers above, for the app to draw with.
#[derive(Clone, Copy, Debug, PartialEq)]
#[cfg_attr(not(kani), derive(uniffi::Record))]
pub struct Measures {
    pub margin: f64,
    pub gap: f64,
    pub bar_width: f64,
    pub list: f64,
    pub list_least: f64,
    pub list_most: f64,
    pub panel: f64,
    pub panel_least: f64,
    pub panel_most: f64,
    pub row_picture: f64,
    pub tile_width: f64,
    pub chip_height: f64,
    pub window_height: f64,
    pub sheet_width: f64,
    pub sheet_height: f64,
}

#[cfg_attr(not(kani), uniffi::export)]
pub fn measures() -> Measures {
    Measures {
        margin: MARGIN.into(),
        gap: GAP.into(),
        bar_width: BAR_WIDTH.into(),
        list: LIST.into(),
        list_least: LIST_LEAST.into(),
        list_most: LIST_MOST.into(),
        panel: PANEL.into(),
        panel_least: PANEL_LEAST.into(),
        panel_most: PANEL_MOST.into(),
        row_picture: ROW_PICTURE.into(),
        tile_width: TILE_WIDTH.into(),
        chip_height: CHIP_HEIGHT.into(),
        window_height: WINDOW_LEAST[1].into(),
        sheet_width: SHEET_LEAST[0].into(),
        sheet_height: SHEET_LEAST[1].into(),
    }
}
