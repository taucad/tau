//! How sharp the room is drawn, by the time that its pictures take.

/// A hot phone draws more slowly, and a large model takes longer. The screen then gets fewer points and still gets every
/// picture, but only while that helps: a model with very many corners takes as long with few points as with all. Times are
/// in microseconds.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[cfg_attr(not(kani), derive(uniffi::Record))]
pub struct RoomSharpness {
    /// The place in `ROOM_SIDES`. 0 is every point the screen has.
    pub level: u8,
    /// How many more pictures were late than in time, lately.
    pub late: u8,
    /// Pictures in a row that would have been in time one level sharper too.
    pub spare: u16,
    /// The shortest of the late pictures at this level, which nothing else on the graphics processor held up.
    pub best: u32,
    /// The same at the level before, one sharper. 0 when there was none.
    pub before: u32,
    /// Fewer points did not make pictures of this model quicker, so it keeps the ones it has.
    pub is_pointless: bool,
}

/// The side of the picture at each level, in percent of the screen's.
pub const ROOM_SIDES: [u32; 4] = [100, 85, 72, 60];
/// A third of a second of pictures that are all late. One that something else held up changes nothing.
pub const SHARPNESS_LATE: u8 = 20;
/// Ten seconds. Coming back too soon would be seen as a flicker.
pub const SHARPNESS_SPARE: u16 = 600;

#[cfg_attr(not(kani), uniffi::export)]
pub fn room_sharpness_initial() -> RoomSharpness {
    at(0, 0, false)
}

fn at(level: u8, before: u32, is_pointless: bool) -> RoomSharpness {
    RoomSharpness { level, late: 0, spare: 0, best: u32::MAX, before, is_pointless }
}

/// The side of the picture, in percent of the screen's.
#[cfg_attr(not(kani), uniffi::export)]
pub fn room_side(state: RoomSharpness) -> u32 {
    ROOM_SIDES[usize::from(state.level).min(ROOM_SIDES.len() - 1)]
}

/// The graphics processor worked on a picture for `time`, and the screen changes every `refresh`.
#[cfg_attr(not(kani), uniffi::export)]
pub fn room_sharpness(state: RoomSharpness, time: u32, refresh: u32) -> RoomSharpness {
    let last = ROOM_SIDES.len() as u8 - 1;
    let level = state.level.min(last);
    if state.is_pointless {
        return state;
    }
    let is_late = is_late(time, refresh);
    let late = if is_late { state.late.saturating_add(1) } else { state.late.saturating_sub(1) };
    let best = if is_late { state.best.min(time) } else { state.best };
    if late >= SHARPNESS_LATE {
        // A quarter of the points and more were given up. If not even a twelfth of the time went with them, take them back.
        return if level > 0 && u64::from(best) * 12 > u64::from(state.before) * 11 {
            at(level - 1, 0, true)
        } else if level < last {
            at(level + 1, best, false)
        } else {
            RoomSharpness { late: 0, spare: 0, best: u32::MAX, ..state }
        };
    }
    if level == 0 || !fits(level, time, refresh) {
        return RoomSharpness { level, late, spare: 0, best, ..state };
    }
    if state.spare.saturating_add(1) >= SHARPNESS_SPARE {
        // How long that level took before is no longer known.
        return at(level - 1, u32::MAX, false);
    }
    RoomSharpness { level, late, spare: state.spare + 1, best, ..state }
}

/// The picture before is moved to the screen after this one is drawn and in the same refresh, so a sixth is kept for that.
pub fn is_late(time: u32, refresh: u32) -> bool {
    u64::from(time) * 6 > u64::from(refresh) * 5
}

/// One level sharper it would take two thirds of a refresh at most, even if all of the time went into points.
fn fits(level: u8, time: u32, refresh: u32) -> bool {
    let points = |level: u8| u64::from(ROOM_SIDES[usize::from(level)]).pow(2);
    u64::from(time) * points(level - 1) * 3 <= u64::from(refresh) * points(level) * 2
}
