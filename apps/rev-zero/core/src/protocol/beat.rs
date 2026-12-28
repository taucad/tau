//! What each refresh of the screen draws in the room.

/// The room gives a picture less often than the screen can show one: 60 times a second against 120. Times are in
/// microseconds, on one clock that only goes forward.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[cfg_attr(not(kani), derive(uniffi::Record))]
pub struct RoomBeat {
    /// The camera has given a picture and it was drawn.
    pub has_picture: bool,
    /// When the newest drawn camera picture went to the screen for the first time.
    pub first: u64,
    /// How far ahead of that camera picture the screen is now.
    pub ahead: u32,
    /// Pictures handed to the graphics processor that it has not finished.
    pub waiting: u8,
}

/// What the screen is about to need.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[cfg_attr(not(kani), derive(uniffi::Record))]
pub struct RoomRefresh {
    pub at: u64,
    /// The camera has given a picture that was not drawn yet.
    pub is_new: bool,
    /// The model moves by itself or by a hand, so its last picture is out of date.
    pub is_moving: bool,
    /// The model goes along with the phone, as before it stands, or nobody knows how the phone moves.
    pub is_carried: bool,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[cfg_attr(not(kani), derive(uniffi::Enum))]
pub enum RoomDrawing {
    /// Leave what the screen shows.
    Keep,
    /// Draw the model over the newest camera picture, then show it as the phone sees it `ahead` later.
    Draw { ahead: u32 },
    /// Show the last drawn picture again, as the phone sees it `ahead` later. It costs next to nothing.
    Turn { ahead: u32 },
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[cfg_attr(not(kani), derive(uniffi::Record))]
pub struct RoomBeatStep {
    pub next: RoomBeat,
    pub picture: RoomDrawing,
}

/// One on the screen's way and one being drawn. More would only show older pictures.
pub const ROOM_WAITING: u8 = 2;
/// Nobody knows where the phone will be much later than the next camera picture.
pub const ROOM_AHEAD: u32 = 17_000;

#[cfg_attr(not(kani), uniffi::export)]
pub fn room_beat_initial() -> RoomBeat {
    RoomBeat { has_picture: false, first: 0, ahead: 0, waiting: 0 }
}

/// `ROOM_WAITING`, for the app to count the refreshes that it cost.
#[cfg_attr(not(kani), uniffi::export)]
pub fn room_waiting() -> u8 {
    ROOM_WAITING
}

/// `ROOM_AHEAD`, for the app to try whether it can say where the phone will be by then.
#[cfg_attr(not(kani), uniffi::export)]
pub fn room_ahead() -> u32 {
    ROOM_AHEAD
}

#[cfg_attr(not(kani), uniffi::export)]
pub fn room_beat(state: RoomBeat, refresh: RoomRefresh) -> RoomBeatStep {
    let keep = RoomBeatStep { next: state, picture: RoomDrawing::Keep };
    // A picture that is not drawn now is still new at the next refresh.
    if state.waiting >= ROOM_WAITING || !(refresh.is_new || state.has_picture) {
        return keep;
    }
    let waiting = state.waiting + 1;
    if refresh.is_new {
        let next = RoomBeat { has_picture: true, first: refresh.at, ahead: 0, waiting };
        return RoomBeatStep { next, picture: RoomDrawing::Draw { ahead: 0 } };
    }
    let ahead = if refresh.is_carried {
        0
    } else {
        refresh.at.saturating_sub(state.first).min(u64::from(ROOM_AHEAD)) as u32
    };
    let next = RoomBeat { ahead, waiting, ..state };
    if refresh.is_moving {
        RoomBeatStep { next, picture: RoomDrawing::Draw { ahead } }
    } else if ahead != state.ahead {
        RoomBeatStep { next, picture: RoomDrawing::Turn { ahead } }
    } else {
        keep
    }
}

/// The graphics processor finished a picture, or could not draw it.
#[cfg_attr(not(kani), uniffi::export)]
pub fn room_beat_finished(state: RoomBeat) -> RoomBeat {
    RoomBeat { waiting: state.waiting.saturating_sub(1), ..state }
}
