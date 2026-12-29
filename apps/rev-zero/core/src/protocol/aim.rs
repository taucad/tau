//! Where a camera for a picture looks from, when an agent moves it from an earlier picture and cuts the model open.
//!
//! Angles are whole hundredths of a degree, so a picture that is taken again from the numbers it came with is the same one.

/// The side a camera is on, seen from what it looks at.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[cfg_attr(not(kani), derive(uniffi::Record))]
pub struct Aim {
    /// Round the upright axis, from 0, which is the front (-Y), over the right (+X), to less than a whole turn.
    pub yaw: i32,
    /// Up from level, at most straight down on the model or straight up at it.
    pub pitch: i32,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[cfg_attr(not(kani), derive(uniffi::Enum))]
pub enum AimAxis {
    X,
    Y,
    Z,
}

const TURN: i32 = 36_000;
const UPRIGHT: i32 = 9_000;

/// The camera goes round the model to its own right, and up. It stops above and below, so up stays up in the picture.
#[cfg_attr(not(kani), uniffi::export)]
pub fn aim_turned(aim: Aim, right: i32, up: i32) -> Aim {
    let yaw = (aim.yaw % TURN + right % TURN).rem_euclid(TURN);
    Aim { yaw, pitch: aim.pitch.saturating_add(up).clamp(-UPRIGHT, UPRIGHT) }
}

/// Whether the camera is on the side of a plane across `axis` that the axis points to. That side is the one to take away,
/// so that the cut is seen. `None` when it looks along the plane and would see nothing of the cut.
#[cfg_attr(not(kani), uniffi::export)]
pub fn aim_side(aim: Aim, axis: AimAxis) -> Option<bool> {
    let quarter = TURN / 4;
    // How far round from where the camera looks along the plane.
    let past = match axis {
        AimAxis::Z => return (aim.pitch != 0).then_some(aim.pitch > 0),
        AimAxis::X => aim.yaw,
        AimAxis::Y => (aim.yaw - quarter).rem_euclid(TURN),
    };
    (aim.pitch.abs() != UPRIGHT && past % (TURN / 2) != 0).then_some(past < TURN / 2)
}
