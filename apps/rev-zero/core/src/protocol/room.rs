//! Where a model stands in the room.

/// How the model is held in the room.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[cfg_attr(not(kani), derive(uniffi::Enum))]
pub enum RoomPhase {
    /// In front of the camera, until a surface is found.
    Hanging,
    /// Set down where no surface was known. It comes down on the first one found under it.
    Floating,
    /// On a surface, at rest.
    Standing,
    /// On a surface, under a finger that slides it.
    Held,
}

/// Where the model stands, and what the last looks at the room agree on.
///
/// ARKit keeps measuring a surface after it is found, and each look is a little different. A model that followed
/// every look would never lie still, and one that followed none would hover and seem to slide as the camera moves.
/// So a model at rest is moved only when many looks in a row agree, and then once.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[cfg_attr(not(kani), derive(uniffi::Record))]
pub struct RoomPlacement {
    pub phase: RoomPhase,
    /// The height that the last looks agree on, in the terms of `RoomEvent::Look`.
    pub seen: i32,
    /// How many looks in a row agree on it.
    pub looks: u8,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[cfg_attr(not(kani), derive(uniffi::Enum))]
pub enum RoomEvent {
    /// One look for a level surface, about ten a second. `height` is in millimetres: in the room before the model
    /// stands, and from the foot of the model after. `is_whole` is a plane ARKit has found, not a patch it guesses.
    Look { height: Option<i32>, is_whole: bool },
    /// The person wants it here. `on_surface` says whether one is known at this place.
    SetDown { on_surface: bool },
    /// A finger begins to slide the model, and lets go.
    Grasped,
    Released,
    /// Hang in front of the camera again.
    PlaceAgain,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[cfg_attr(not(kani), derive(uniffi::Enum))]
pub enum RoomEffect {
    None,
    /// Put the model on the surface of this look or tap.
    Stand,
    /// Leave the model in the air where it hangs.
    Float,
    /// Bring the model up by this many millimetres, or down.
    Shift { by: i32 },
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[cfg_attr(not(kani), derive(uniffi::Record))]
pub struct RoomStep {
    pub next: RoomPlacement,
    pub effect: RoomEffect,
}

/// A difference smaller than this is not worth moving a model at rest for.
pub const ROOM_REST: u32 = 4;
/// A difference larger than this is another surface, not a better measurement of the same one.
pub const ROOM_REACH: u32 = 120;
/// A step this high under a sliding model is another surface to go to.
pub const ROOM_LEDGE: u32 = 20;
/// Looks that must agree: on a whole plane, on a guessed patch, and to move a model at rest.
pub const ROOM_LOOKS_WHOLE: u8 = 4;
pub const ROOM_LOOKS_PATCH: u8 = 8;
pub const ROOM_LOOKS_REST: u8 = 10;
pub const ROOM_LOOKS_HELD: u8 = 2;

#[cfg_attr(not(kani), uniffi::export)]
pub fn room_initial() -> RoomPlacement {
    RoomPlacement { phase: RoomPhase::Hanging, seen: 0, looks: 0 }
}

#[cfg_attr(not(kani), uniffi::export)]
pub fn room_step(state: RoomPlacement, event: RoomEvent) -> RoomStep {
    let fresh = |phase| RoomPlacement { phase, seen: 0, looks: 0 };
    let (next, effect) = match (event, state.phase) {
        (RoomEvent::PlaceAgain, _) => (fresh(RoomPhase::Hanging), RoomEffect::None),
        (RoomEvent::SetDown { on_surface: true }, RoomPhase::Hanging | RoomPhase::Floating) => {
            (fresh(RoomPhase::Standing), RoomEffect::Stand)
        }
        (RoomEvent::SetDown { on_surface: false }, RoomPhase::Hanging) => (fresh(RoomPhase::Floating), RoomEffect::Float),
        (RoomEvent::Grasped, RoomPhase::Standing) => (fresh(RoomPhase::Held), RoomEffect::None),
        (RoomEvent::Released, RoomPhase::Held) => (fresh(RoomPhase::Standing), RoomEffect::None),
        (RoomEvent::Look { height, is_whole }, _) => return look(state, height, is_whole),
        _ => (state, RoomEffect::None),
    };
    RoomStep { next, effect }
}

fn look(state: RoomPlacement, height: Option<i32>, is_whole: bool) -> RoomStep {
    let stands = matches!(state.phase, RoomPhase::Standing | RoomPhase::Held);
    // What counts at all, how close looks must be to agree, and how many it takes.
    let (counts, spread, needed) = match (state.phase, height) {
        (_, None) => (false, 0, 1),
        (RoomPhase::Hanging | RoomPhase::Floating, Some(_)) => {
            (true, 15, if is_whole { ROOM_LOOKS_WHOLE } else { ROOM_LOOKS_PATCH })
        }
        (RoomPhase::Standing, Some(by)) => {
            (is_whole && (ROOM_REST..=ROOM_REACH).contains(&by.unsigned_abs()), 3, ROOM_LOOKS_REST)
        }
        (RoomPhase::Held, Some(by)) => (is_whole && by.unsigned_abs() >= ROOM_LEDGE, 15, ROOM_LOOKS_HELD),
    };
    let Some(height) = height.filter(|_| counts) else {
        return RoomStep { next: RoomPlacement { seen: 0, looks: 0, ..state }, effect: RoomEffect::None };
    };
    // Compared with the first look of the run, so that a surface which creeps does not agree with itself.
    let agrees = state.looks > 0 && height.abs_diff(state.seen) <= spread;
    let next = if agrees {
        RoomPlacement { looks: state.looks.saturating_add(1), ..state }
    } else {
        RoomPlacement { seen: height, looks: 1, ..state }
    };
    if next.looks < needed {
        return RoomStep { next, effect: RoomEffect::None };
    }
    let phase = if stands { state.phase } else { RoomPhase::Standing };
    let effect = if stands { RoomEffect::Shift { by: height } } else { RoomEffect::Stand };
    RoomStep { next: RoomPlacement { phase, seen: 0, looks: 0 }, effect }
}
