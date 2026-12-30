//! How a thing opens: in place, beside the button, over the lower part of the screen, or in a window of its own.
//!
//! It goes by what is opened and the room there is. A few choices belong at the button that has them, and only a window
//! too small to hold them there gets a sheet. So no choice ever opens in the middle of a wide window.

use super::columns::{LIST_HEIGHT, MODEL, PANEL};

/// As wide as a card of choices is drawn, and as high as it gets.
pub const CHOICES: u32 = 304;
pub const CHOICES_HIGH: u32 = 420;
/// The same for a list with sections and pages of its own, such as the models.
pub const PAGES: u32 = 380;
pub const PAGES_HIGH: u32 = 560;
/// What stays free around a card.
pub const EDGE: u32 = 16;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[cfg_attr(not(kani), derive(uniffi::Enum))]
#[cfg_attr(kani, derive(kani::Arbitrary))]
pub enum Opens {
    /// Things to do, such as what can be added to a request.
    Doings,
    /// A short list of which one is on.
    Choice,
    /// A longer one, with pages.
    Pages,
    /// A place of its own that is left again, such as the settings.
    Place,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[cfg_attr(not(kani), derive(uniffi::Enum))]
pub enum OpensAs {
    /// The system's menu, at the button.
    Menu,
    /// A card at the button.
    Popover,
    Sheet,
    Window,
}

/// `has_windows` is whether the system keeps a window of its own for such a place, as a Mac does. There a card is not held
/// inside the window of its button either, so it always fits.
#[cfg_attr(not(kani), uniffi::export)]
pub fn opens_as(what: Opens, width: u32, height: u32, has_windows: bool) -> OpensAs {
    match what {
        Opens::Doings => OpensAs::Menu,
        Opens::Choice => OpensAs::Popover,
        // As wide as a window that has a panel beside the model.
        Opens::Pages if has_windows || width >= PANEL + MODEL && height >= LIST_HEIGHT => OpensAs::Popover,
        Opens::Pages => OpensAs::Sheet,
        Opens::Place if has_windows => OpensAs::Window,
        Opens::Place => OpensAs::Sheet,
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[cfg_attr(not(kani), derive(uniffi::Record))]
pub struct CardSize {
    pub width: u32,
    pub height: u32,
}

/// How large a card with pages is at a button in a window of that height. Never too low to choose from.
#[cfg_attr(not(kani), uniffi::export)]
pub fn pages_card(height: u32) -> CardSize {
    CardSize { width: PAGES, height: height.saturating_sub(2 * EDGE).clamp(CHOICES_HIGH, PAGES_HIGH) }
}

const _: () = assert!(PAGES + 2 * EDGE <= PANEL + MODEL);
// The narrowest phone.
const _: () = assert!(CHOICES + 2 * 8 <= 320);
