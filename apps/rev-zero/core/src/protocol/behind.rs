//! Projects that go on off the screen: what becomes of one that is left, and how one is opened that may be open already.

use super::memory::MEBIBYTE;

/// How many projects may be at work behind the one on the screen. Each holds an engine and a model.
pub const MAXIMUM_BEHIND: u32 = 4;
/// What the app must have left for one more project beside those at work.
pub const ROOM_FOR_ONE_MORE: u64 = 512 * MEBIBYTE;

/// What becomes of a project when the person goes elsewhere in the app.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[cfg_attr(not(kani), derive(uniffi::Enum))]
pub enum Leaving {
    /// Nobody is at work in it, so it gives all of its memory back.
    Close,
    /// The assistant goes on in it.
    GoOn,
    /// There is no room for that. The work stops, and the person is told.
    Stop,
}

/// `behind` counts the projects that are open off the screen already, and `available` is what the app may still use.
#[cfg_attr(not(kani), uniffi::export)]
pub fn way_to_leave(is_at_work: bool, behind: u32, available: u64) -> Leaving {
    if !is_at_work {
        Leaving::Close
    } else if behind < MAXIMUM_BEHIND && available >= ROOM_FOR_ONE_MORE {
        Leaving::GoOn
    } else {
        Leaving::Stop
    }
}

/// Where the one copy of a project in memory is. A second would overwrite what the first one saves.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[cfg_attr(not(kani), derive(uniffi::Enum))]
pub enum Held {
    /// Only on disk.
    Nowhere,
    /// It is being read.
    Arriving,
    /// An assistant has it, on the screen or off it.
    Open,
    /// Its work off the screen is over, and it is being saved for the last time.
    Closing,
}

/// How to open a project.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[cfg_attr(not(kani), derive(uniffi::Enum))]
pub enum Opening {
    Load,
    /// Show the copy there is, with whoever works on it.
    TakeBack,
    /// Ask again once it is saved.
    Wait,
    Refuse,
}

/// The person may have any project. An assistant may not take one from another assistant.
#[cfg_attr(not(kani), uniffi::export)]
pub fn way_to_open(held: Held, is_person: bool) -> Opening {
    match held {
        Held::Nowhere => Opening::Load,
        Held::Closing => Opening::Wait,
        Held::Open if is_person => Opening::TakeBack,
        Held::Open | Held::Arriving => Opening::Refuse,
    }
}

/// Whether a project may be read while the one before it is still in memory, so that one takes the other's place on the
/// screen with nothing in between. Where memory is short, the one before goes first.
#[cfg_attr(not(kani), uniffi::export)]
pub fn opens_beside(available: u64) -> bool {
    available >= ROOM_FOR_ONE_MORE
}
