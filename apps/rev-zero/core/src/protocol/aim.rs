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

/// A point, in millimetres.
#[derive(Clone, Copy, Debug, PartialEq)]
#[cfg_attr(not(kani), derive(uniffi::Record))]
pub struct AimPoint {
    pub x: f32,
    pub y: f32,
    pub z: f32,
}

impl AimPoint {
    fn along(&self, axis: AimAxis) -> f32 {
        match axis {
            AimAxis::X => self.x,
            AimAxis::Y => self.y,
            AimAxis::Z => self.z,
        }
    }
}

/// A plane across an axis. What is past it, towards `side`, is taken away.
#[derive(Clone, Copy, Debug, PartialEq)]
#[cfg_attr(not(kani), derive(uniffi::Record))]
pub struct AimCut {
    pub axis: AimAxis,
    /// Whether the side that the axis points to is the one taken away.
    pub side: bool,
    /// Where on the axis it is.
    pub at: f32,
}

/// What a picture shows: the ball round a point that fills it, from a side, cut open or whole.
#[derive(Clone, Copy, Debug, PartialEq)]
#[cfg_attr(not(kani), derive(uniffi::Record))]
pub struct AimSight {
    pub aim: Aim,
    pub target: AimPoint,
    pub radius: f32,
    pub cut: Option<AimCut>,
}

/// A side with a name. Some of them cut the model through its middle, with the near half taken away.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[cfg_attr(not(kani), derive(uniffi::Record))]
pub struct AimSide {
    pub aim: Aim,
    pub cut: Option<AimAxis>,
}

/// The sides that have a name an agent can ask for.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum NamedSide {
    Corner,
    Front,
    Back,
    Left,
    Right,
    Top,
    Bottom,
    InsideFromFront,
    InsideFromRight,
    InsideFromTop,
}

/// Where the camera is for a name, and what it cuts open.
pub fn side_of(named: NamedSide) -> AimSide {
    let (yaw, pitch, cut) = match named {
        // A little more from the front than from the left, and not steep, so that three sides are seen.
        NamedSide::Corner => (TURN - 3_600, 2_571, None),
        NamedSide::Front => (0, 0, None),
        NamedSide::Right => (UPRIGHT, 0, None),
        NamedSide::Back => (TURN / 2, 0, None),
        NamedSide::Left => (TURN - UPRIGHT, 0, None),
        NamedSide::Top => (0, UPRIGHT, None),
        NamedSide::Bottom => (0, -UPRIGHT, None),
        NamedSide::InsideFromFront => (0, 0, Some(AimAxis::Y)),
        NamedSide::InsideFromRight => (UPRIGHT, 0, Some(AimAxis::X)),
        NamedSide::InsideFromTop => (0, UPRIGHT, Some(AimAxis::Z)),
    };
    AimSide { aim: Aim { yaw, pitch }, cut }
}

/// What is said of a cut.
#[derive(Clone, Copy, Debug, PartialEq)]
#[cfg_attr(not(kani), derive(uniffi::Enum))]
pub enum AimCutting {
    /// Nothing, so it stays as it was.
    Same,
    Closed,
    /// Without a place it goes through the middle of what is looked at.
    Across { axis: AimAxis, at: Option<f64> },
}

/// Where a picture is wanted from. What it leaves out stays as in the picture it starts from, or shows everything from the
/// usual side.
#[derive(Clone, Copy, Debug, PartialEq)]
#[cfg_attr(not(kani), derive(uniffi::Record))]
pub struct AimWish {
    pub side: Option<AimSide>,
    pub former: Option<AimSight>,
    /// Whether the camera goes to what is in focus. It is there already when that comes from the picture before.
    pub goes_to_focus: bool,
    /// Hundredths of a degree.
    pub right: i32,
    pub up: i32,
    /// How many times nearer.
    pub closer: Option<f64>,
    pub point: Option<AimPoint>,
    /// The radius of the ball to show instead.
    pub radius: Option<f64>,
    pub cut: AimCutting,
}

#[derive(Clone, Copy, Debug, PartialEq)]
#[cfg_attr(not(kani), derive(uniffi::Enum))]
pub enum AimAnswer {
    Seen { sight: AimSight },
    /// Too close or too far away to see anything.
    OutOfReach,
    /// The camera looks along the cut and would see nothing of it.
    AlongCut,
}

const NEAREST: f32 = 0.01;
const FARTHEST: f32 = 1e7;

/// Where the camera goes. `target` and `radius` are the ball around what is in focus, or around everything, and `usual` is
/// the side to look from when nothing else says one.
#[cfg_attr(not(kani), uniffi::export)]
pub fn aim_sight(wish: AimWish, target: AimPoint, radius: f32, usual: Aim) -> AimAnswer {
    let mut sight = wish.former.unwrap_or(AimSight { aim: usual, target, radius, cut: None });
    if let Some(side) = wish.side {
        sight.aim = side.aim;
    }
    // Another subject, so nothing of the old cut is left.
    if wish.goes_to_focus {
        (sight.target, sight.radius, sight.cut) = (target, radius, None);
    }
    if let Some(point) = wish.point {
        sight.target = point;
    }
    if let Some(radius) = wish.radius {
        sight.radius = radius as f32;
    }
    if let Some(closer) = wish.closer {
        let closer = closer as f32;
        if !(closer > 0.0 && closer.is_finite()) {
            return AimAnswer::OutOfReach;
        }
        sight.radius /= closer;
    }
    let within = |place: f32| -FARTHEST < place && place < FARTHEST;
    if !(NEAREST <= sight.radius && sight.radius <= FARTHEST && within(sight.target.x) && within(sight.target.y) && within(sight.target.z)) {
        return AimAnswer::OutOfReach;
    }
    // The half that a named side takes away is the one that it looks at, however the camera is turned from there.
    let named = wish.side.and_then(|side| side.cut);
    if let Some((axis, side)) = named.and_then(|axis| Some((axis, aim_side(sight.aim, axis)?))) {
        sight.cut = Some(AimCut { axis, side, at: sight.target.along(axis) });
    }
    sight.aim = aim_turned(sight.aim, wish.right, wish.up);
    match wish.cut {
        AimCutting::Same => {}
        AimCutting::Closed => sight.cut = None,
        AimCutting::Across { axis, at } => {
            let Some(side) = aim_side(sight.aim, axis) else { return AimAnswer::AlongCut };
            sight.cut = Some(AimCut { axis, side, at: at.map_or(sight.target.along(axis), |at| at as f32) });
        }
    }
    AimAnswer::Seen { sight }
}
