//! What stands beside a model: the list of projects at its left and a panel at its right.

/// The list of projects, in points. `Theme.sideWidth` draws it as wide.
pub const LIST: u32 = 320;
/// The parameters or the parts. `Theme.panelWidth` draws them as wide.
pub const PANEL: u32 = 360;
/// The least that a model keeps beside one column: its four buttons at the bottom and a word to ask with.
pub const MODEL: u32 = 300;
/// The least that it keeps between two.
pub const MODEL_BETWEEN: u32 = 380;
/// Lower than this is a phone on its side, where the list would leave neither itself nor the model any room.
pub const LIST_HEIGHT: u32 = 500;

/// Where the list of projects is.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[cfg_attr(not(kani), derive(uniffi::Enum))]
pub enum ListPlace {
    /// Beside what is open.
    Beside,
    /// It would be beside, but the open panel needs the width. It comes back when the panel closes.
    Waiting,
    /// Underneath, and what is open moves aside to show it.
    Beneath,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[cfg_attr(not(kani), derive(uniffi::Record))]
pub struct Columns {
    pub list: ListPlace,
    /// A panel stands beside the model. Otherwise it is a sheet over the lower half.
    pub is_panel_beside: bool,
}

/// How a window is shared out. It goes by the room there is and not by the kind of device: an app beside another on an
/// iPad can be as narrow as a phone, and a phone on its side is as wide as a small iPad and has no lower half to cover.
#[cfg_attr(not(kani), uniffi::export)]
pub fn columns(width: u32, height: u32, has_panel: bool) -> Columns {
    let is_panel_beside = width >= PANEL + MODEL;
    // The wider column decides for both. With a limit of its own, the list would be there in a narrow window and go when
    // the window grows enough for a panel.
    let list = if !is_panel_beside || height < LIST_HEIGHT {
        ListPlace::Beneath
    } else if has_panel && width < LIST + PANEL + MODEL_BETWEEN {
        ListPlace::Waiting
    } else {
        ListPlace::Beside
    };
    Columns { list, is_panel_beside }
}
