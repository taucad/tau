//! How wide the title of a page may be, so that it always stands between the buttons at both sides of it (D579).
//!
//! The system places the buttons of the top row and the title between them. It keeps a title apart from the buttons only
//! while there is room for the title: a wider one goes on beneath them, and its first and last letters are covered. A
//! menu's button does not help, because in that row it is as wide as its words, whatever width it is offered.
//!
//! So a title is told its room before it is drawn, and its words end in dots there. The room is what the buttons leave. Each
//! page says which buttons it has, and their sizes are the system's, measured on iOS 27.
//!
//! The proofs hold for every row and every title no wider than its room. That the system's buttons have these sizes, and
//! that it centres a title as `title_place` says, is no proof but a measurement: CI measures every page it photographs.

use super::spacing::{MARGIN, ROW_INSET, TARGET, WITHIN};

/// Two buttons in one capsule, as wide as it gets: with the largest letters. At the usual size it is 12 narrower.
pub const BAR_PAIR: u32 = 116;
/// The button for the sessions, whose symbol is wider than others.
pub const BAR_WIDE: u32 = 58;
/// Between two capsules.
pub const BAR_APART: u32 = 12;
/// What is left free at both ends of the title. Their ends are round, so more than this is seen between them.
pub const TITLE_AIR: u32 = ROW_INSET;
/// A longer name than this is hard to take in, however much room there is.
pub const TITLE_MOST: u32 = 360;
/// No window of the app is narrower.
pub const BAR_LEAST: u32 = 320;
/// The name of the app as a picture, which cannot end in dots.
pub const WORDMARK: u32 = 104;

/// The buttons at one side of the title.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[cfg_attr(not(kani), derive(uniffi::Record))]
#[cfg_attr(kani, derive(kani::Arbitrary))]
pub struct BarSide {
    /// Buttons that stand alone.
    pub ones: u8,
    /// Capsules of two.
    pub pairs: u8,
    /// Buttons for the sessions.
    pub wides: u8,
}

/// From the edge of the row to the end of the last button of a side.
pub fn bar_taken(side: BarSide) -> u32 {
    let (ones, pairs, wides) = (side.ones as u32, side.pairs as u32, side.wides as u32);
    MARGIN + ones * TARGET + pairs * BAR_PAIR + wides * BAR_WIDE + (ones + pairs + wides).saturating_sub(1) * BAR_APART
}

/// The widest that a title may be in a row of this width.
#[cfg_attr(not(kani), uniffi::export)]
pub fn title_room(bar: u32, left: BarSide, right: BarSide) -> u32 {
    bar.saturating_sub(bar_taken(left) + bar_taken(right) + 2 * TITLE_AIR).min(TITLE_MOST)
}

/// What has to stay free at both ends of a title, for the app to hold against the system.
#[cfg_attr(not(kani), uniffi::export)]
pub fn title_air() -> u32 {
    TITLE_AIR
}

/// Where the system lets a title begin: in the middle of the row, or when a button is in the way there, in the middle of
/// what the buttons leave. Below zero is outside the row.
pub fn title_place(bar: u32, left: BarSide, right: BarSide, width: u32) -> i64 {
    let (bar, width) = (bar as i64, width as i64);
    let (from, to) = (bar_taken(left) as i64 + TITLE_AIR as i64, bar - bar_taken(right) as i64 - TITLE_AIR as i64);
    let middle = (bar - width) / 2;
    if middle >= from && middle + width <= to { middle } else { from + (to - from - width) / 2 }
}

const _: () = assert!(TITLE_AIR > 0 && TITLE_AIR < WITHIN && BAR_APART > TITLE_AIR);
