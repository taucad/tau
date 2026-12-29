//! How brightly the room lights the model.

/// The picture that ARKit pieces together of a room says well where light comes from and badly how much there is: it
/// begins nearly black, grows brighter as more of the room is seen, and is far too dark for a lamp or a window. So the
/// app gives every picture the same light in all, and this says how bright that is shown. A dark room still dims the
/// model a little.
///
/// All of it is in thousandths of a power of two. 0 shows white in even light as white.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[cfg_attr(not(kani), derive(uniffi::Record))]
pub struct RoomGlow {
    /// What the model is lit with now.
    pub shown: i32,
    /// Where that is going.
    pub goal: i32,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[cfg_attr(not(kani), derive(uniffi::Enum))]
pub enum GlowEvent {
    /// A picture of the room has this much light.
    Seen { level: i32 },
    Passed { milliseconds: u32 },
}

/// The light in the picture of an ordinary room: about a third of white.
pub const GLOW_ORDINARY: i32 = -1_500;
/// Picked by eye from pictures: white keeps its shape, and an orange looks like one. What an ordinary room lights the model with, and the least and the most that any room does.
pub const GLOW_USUAL: i32 = 400;
pub const GLOW_LEAST: i32 = GLOW_USUAL - 500;
pub const GLOW_MOST: i32 = GLOW_USUAL + 250;
/// Of a difference between two rooms the model shows this part.
pub const GLOW_SHARE: i32 = 4;
/// A smaller change than this is ARKit thinking again, not another light.
pub const GLOW_REST: u32 = 100;
/// For a change of one thousandth. The whole way takes three seconds, which nobody sees as a jump.
pub const GLOW_PACE: u32 = 4;
/// The most the person's own setting adds or takes.
pub const GLOW_OWN: i32 = 2_000;

#[cfg_attr(not(kani), uniffi::export)]
pub fn room_glow_initial() -> RoomGlow {
    RoomGlow { shown: GLOW_USUAL, goal: GLOW_USUAL }
}

#[cfg_attr(not(kani), uniffi::export)]
pub fn room_glow(state: RoomGlow, event: GlowEvent) -> RoomGlow {
    match event {
        GlowEvent::Seen { level } => {
            let goal = wanted(level);
            if goal.abs_diff(state.goal) < GLOW_REST { state } else { RoomGlow { goal, ..state } }
        }
        GlowEvent::Passed { milliseconds } => {
            let step = (milliseconds / GLOW_PACE).clamp(1, GLOW_MOST.abs_diff(GLOW_LEAST)) as i32;
            RoomGlow { shown: state.shown + (state.goal - state.shown).clamp(-step, step), ..state }
        }
    }
}

/// What the model is lit with, with the person's own setting. That one counts at once: a finger is on it.
#[cfg_attr(not(kani), uniffi::export)]
pub fn room_glow_shown(state: RoomGlow, own: i32) -> i32 {
    state.shown + own.clamp(-GLOW_OWN, GLOW_OWN)
}

pub fn wanted(level: i32) -> i32 {
    (GLOW_USUAL + level.saturating_sub(GLOW_ORDINARY) / GLOW_SHARE).clamp(GLOW_LEAST, GLOW_MOST)
}
