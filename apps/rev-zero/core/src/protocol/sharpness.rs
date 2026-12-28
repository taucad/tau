//! How sharp the room is drawn, by the time that its pictures take.

/// A hot phone draws more slowly, and a large model takes longer. The screen then gets fewer points and still gets every
/// picture. Times are in microseconds.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[cfg_attr(not(kani), derive(uniffi::Record))]
pub struct RoomSharpness {
    /// The place in `ROOM_SIDES`. 0 is every point the screen has.
    pub level: u8,
    /// How many more pictures were late than in time, lately.
    pub late: u8,
    /// Pictures in a row that would have been in time one level sharper too.
    pub spare: u16,
}

/// The side of the picture at each level, in percent of the screen's.
pub const ROOM_SIDES: [u32; 4] = [100, 85, 72, 60];
/// A third of a second of pictures that are all late. One that something else held up changes nothing.
pub const SHARPNESS_LATE: u8 = 20;
/// Ten seconds. Coming back too soon would be seen as a flicker.
pub const SHARPNESS_SPARE: u16 = 600;

#[cfg_attr(not(kani), uniffi::export)]
pub fn room_sharpness_initial() -> RoomSharpness {
    RoomSharpness { level: 0, late: 0, spare: 0 }
}

/// The side of the picture, in percent of the screen's.
#[cfg_attr(not(kani), uniffi::export)]
pub fn room_side(state: RoomSharpness) -> u32 {
    ROOM_SIDES[usize::from(state.level).min(ROOM_SIDES.len() - 1)]
}

/// The graphics processor worked on a picture for `time`, and the screen changes every `refresh`.
#[cfg_attr(not(kani), uniffi::export)]
pub fn room_sharpness(state: RoomSharpness, time: u32, refresh: u32) -> RoomSharpness {
    let level = state.level.min(ROOM_SIDES.len() as u8 - 1);
    let late = if time > refresh { state.late.saturating_add(1) } else { state.late.saturating_sub(1) };
    if late >= SHARPNESS_LATE {
        // At the last level nothing is left to give up.
        let level = (level + 1).min(ROOM_SIDES.len() as u8 - 1);
        return RoomSharpness { level, late: 0, spare: 0 };
    }
    if level == 0 || !fits(level, time, refresh) {
        return RoomSharpness { level, late, spare: 0 };
    }
    if state.spare.saturating_add(1) >= SHARPNESS_SPARE {
        return RoomSharpness { level: level - 1, late: 0, spare: 0 };
    }
    RoomSharpness { level, late, spare: state.spare + 1 }
}

/// One level sharper it would take three quarters of a refresh at most, even if all of the time went into points.
fn fits(level: u8, time: u32, refresh: u32) -> bool {
    let points = |level: u8| u64::from(ROOM_SIDES[usize::from(level)]).pow(2);
    u64::from(time) * points(level - 1) * 4 <= u64::from(refresh) * points(level) * 3
}
