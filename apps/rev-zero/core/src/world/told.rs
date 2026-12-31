//! What a file says of physics and a world does not follow, or follows otherwise than it is written. Nothing here decides:
//! the reader does, and this puts it into words.

use std::fmt::{Display, Formatter, Result as Written};

use super::names::{FOLLOWS, HOLDS, JOINT_EQUALITY, KINEMATIC, POINT, YOUNG};
use crate::solids;

/// One thing that is told of what a file says.
#[derive(Clone, Debug, PartialEq)]
pub struct Told {
    /// The path of the prim, or the name of the part.
    pub of: String,
    /// How many more it is true of.
    pub more: usize,
    pub what: Unread,
}

impl Told {
    pub(super) fn new(of: impl Display, what: Unread) -> Self {
        Self { of: of.to_string(), more: 0, what }
    }
}

impl Display for Told {
    fn fmt(&self, out: &mut Formatter<'_>) -> Written {
        match self.more {
            0 => write!(out, "{}: {}", self.of, self.what),
            more => write!(out, "{} and {more} more: {}", self.of, self.what),
        }
    }
}

/// What is not followed as it is written, and why. Lengths are in millimetres.
#[derive(Clone, Debug, PartialEq, thiserror::Error)]
pub enum Unread {
    #[error("it falls and is pushed, so its keyframes do nothing; with {KINEMATIC} they move it")]
    KeyframesOfFree,
    #[error("it is drawn elsewhere than its first keyframe puts it, and jumps there when it starts")]
    JumpsToStart,
    #[error("it repeats, and its last keyframe is not where its first one is, so it goes further each time")]
    GoesFurther,
    #[error("it names a part that is not there")]
    NoSuchPart,
    #[error("it is on a part that is flattened to nothing")]
    Flattened,
    #[error("both its sides are on the same part")]
    SameSides,
    #[error("its two sides are {0:.2} mm apart")]
    Apart(f64),
    #[error("it leans as far to every side, by the smaller of its two angles")]
    RoundCone,
    #[error("{JOINT_EQUALITY} is not read; use {FOLLOWS}")]
    Equality,
    #[error("its drive is taken as a force, not as an acceleration")]
    AsForce,
    #[error("its pieces may overlap and are too detailed to unite, so it may be taken as heavier than it is")]
    MayOverlap,
    #[error("it is too thin to weigh anything or to be touched")]
    TooThin,
    #[error("a plane without an end cannot move, so it is left out")]
    EndlessPlane,
    #[error("a cone cannot be touched yet; use a mesh")]
    Cone,
    #[error("nothing says what it weighs: give it a part or physics:mass")]
    Weightless,
    #[error("it cannot follow a joint that is not there or closes a loop")]
    FollowsNothing,
    #[error("it says that a loop moves it, but no joint closes one, so nothing holds it")]
    NoLoop,
    #[error("a loop cannot be closed by a joint that slides or moves in several ways, so it is left out")]
    LoopBy,
    #[error("it closes a loop or can break, so its limits, drive and friction do nothing")]
    LoopIsBare,
    #[error("a joint that only keeps a distance cannot break")]
    DistanceBreaks,
    #[error("only a joint that turns, meets or holds can break")]
    OthersBreak,
    #[error("{0} is held, so its drive does nothing")]
    HeldWay(String),
    #[error("its limit on the distance is not read; use a joint of the kind PhysicsDistanceJoint")]
    DistanceOfWays,
    #[error("it has no stiffness, so it cannot stay longer")]
    LongerBySlack,
    #[error("{0} is not there")]
    NotThere(String),
    #[error("its bends have no friction, because nothing pulls it and it has no stiffness")]
    SlackBends,
    #[error("{0} is no joint that can wind it up")]
    NoWinder(String),
    #[error("it names no joint that winds it up")]
    Unwound,
    #[error("step {0} of its path is not there")]
    NoStep(usize),
    #[error("each piece of a tendon starts and ends in a point")]
    OpenPiece,
    #[error("{0} is neither a point with {POINT} nor a sphere or a cylinder")]
    NoGuide(String),
    #[error("it names nothing to pull on")]
    PullsNothing,
    #[error("{0} is no tendon, and no joint that turns or slides")]
    NoPull(String),
    #[error("a muscle has to say how short and how long what it pulls on gets, in mjc:lengthRange")]
    MuscleLength,
    #[error("a muscle has to say how hard it can pull, as the third number of mjc:gainPrm")]
    MuscleForce,
    #[error("the numbers of its muscle make none")]
    NoMuscle,
    #[error("only a plain pull and a muscle are read; give a joint a drive for the rest")]
    OtherPull,
    #[error("it is drawn into {0} and has no joint, so it is held there; give it a joint to let it move")]
    DrawnInto(String),
    #[error("a soft part is held by a body, and this joint names only one of the two")]
    SoftNeedsTwo,
    #[error("a soft part can only be held by a body, with a {HOLDS}")]
    SoftHeldBy,
    #[error("it says that it is not {0:.2} mm thick, which its shape is")]
    OtherThickness(f64),
    #[error("nothing of it is in {0} or touches it, so that does not hold it")]
    HoldsNothing(String),
    #[error("nothing says how stiff it is: give its material {YOUNG}")]
    NoStiffness,
    #[error("its pieces cannot be joined into one")]
    Unjoined,
    #[error("it has no shape")]
    NoShape,
    #[error("“{0}” is no form of a soft part; it is a solid, a sheet or a wire")]
    NoForm(String),
    #[error("{0}")]
    Uncut(solids::Unfit),
    #[error("a file for MuJoCo cannot say how keyframes move it, so it stands still")]
    NoKeyframes,
    #[error("{0} has no effect here")]
    NoEffect(String),
    #[error("{0} changes over time, and that is not followed")]
    Moving(String),
    #[error("it is touched up to {0:.1} mm away from where it is")]
    TouchedOff(f64),
    #[error("it is touched as if it were filled, for want of time")]
    FilledInTime,
    #[error("it is touched as if it were filled, because {0}")]
    Filled(solids::Unfit),
}
