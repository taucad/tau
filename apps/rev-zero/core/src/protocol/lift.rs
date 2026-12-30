//! What may be drawn on a thing that the system lifts from the page (D579).
//!
//! A button that opens a menu is lifted, and so is what a long hold opens one on. The system takes a picture of the thing,
//! moves that into the menu and back, and puts the thing itself in its place when it has arrived. The picture ends where
//! the system says the thing does, which need not be where we drew its edge: in the top row it keeps `BAR_KEPT` of a
//! button that is `TARGET` high. Glass has its edge and its shadow at the rim and beyond, so glass in that picture loses
//! them until the menu is gone.
//!
//! So glass is never in the picture. It stands under what is lifted, where the page draws it and nothing cuts it, and what is
//! lifted has only its words and symbols, with room around them. Then nothing stands at the rim that a cut could take away.
//!
//! The proofs hold for every cut that keeps the words. That the system's does is no proof but a measurement, and CI makes it
//! again on the title of a project (`title-menu`).

use super::spacing::TARGET;
use super::style::{points_at, text_style, Standing, TextPlace, TextRole};

/// What the system keeps of the height of a button in the top row, measured on iOS 27.
pub const BAR_KEPT: u32 = 36;
/// The words of the top row grow with the person's setting up to this one, the third above the usual. The app stops them at
/// `xxLarge`, which is the same.
pub const BAR_SETTING_MOST: usize = 5;

/// Whether glass is drawn on something that is lifted, or not. The app has one modifier for glass, and it asks this.
#[cfg_attr(not(kani), uniffi::export)]
pub fn draws_glass(is_lifted: bool) -> bool {
    !is_lifted
}

/// The least height that a menu's button in the top row has to keep, for the app to hold against the system.
#[cfg_attr(not(kani), uniffi::export)]
pub fn bar_kept() -> u32 {
    BAR_KEPT
}

/// The height of a line of the title in the top row. The system's lines are at most three halves of their letters.
pub fn title_line(setting: usize) -> u32 {
    (points_at(text_style(TextPlace::Bar, TextRole::Title, Standing::Usual).size)[setting] * 3).div_ceil(2)
}

const _: () = assert!(BAR_KEPT < TARGET);
