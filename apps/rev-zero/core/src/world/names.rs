//! How physics is spelled in a USD file. No other file of the reader knows a name, and the sliders of joints
//! (`usd/joints.rs`) take theirs from here.
//!
//! `physics:` is OpenUSD's own standard, `mjc:` is MuJoCo's schema, and `tau:` is what neither of them has.

/// The names of one way of a joint of no kind.
macro_rules! way {
    ($way:literal) => {
        Way {
            name: $way,
            limits: [concat!("limit:", $way, ":physics:low"), concat!("limit:", $way, ":physics:high")],
            drive: Drive {
                stiffness: concat!("drive:", $way, ":physics:stiffness"),
                damping: concat!("drive:", $way, ":physics:damping"),
                target: concat!("drive:", $way, ":physics:targetPosition"),
                speed: concat!("drive:", $way, ":physics:targetVelocity"),
                most: concat!("drive:", $way, ":physics:maxForce"),
                kind: concat!("drive:", $way, ":physics:type"),
            },
        }
    };
}

pub const SCENE: &str = "PhysicsScene";
pub const GRAVITY_DIRECTION: &str = "physics:gravityDirection";
pub const GRAVITY_MAGNITUDE: &str = "physics:gravityMagnitude";
/// Seconds.
pub const TIME_STEP: &str = "mjc:option:timestep";

pub const RIGID_BODY: &str = "PhysicsRigidBodyAPI";
pub const BODY_ENABLED: &str = "physics:rigidBodyEnabled";
pub const KINEMATIC: &str = "physics:kinematicEnabled";
/// A body that keyframes move begins again after the last of them.
pub const REPEATS: &str = "tau:body:repeats";
/// What the names of the numbers begin with that place a prim.
pub const PLACES: &str = "xformOp:";

pub const MASS: &str = "physics:mass";
/// How exactly the shape of a mesh is touched.
pub const APPROXIMATION: &str = "physics:approximation";
pub const DENSITY: &str = "physics:density";
/// The row of `materials` that a material is.
pub const MATERIAL: &str = "tau:material:id";
pub const CENTER: &str = "physics:centerOfMass";
pub const INERTIA: &str = "physics:diagonalInertia";
pub const INERTIA_AXES: &str = "physics:principalAxes";

pub const COLLISION: &str = "PhysicsCollisionAPI";
pub const COLLISION_ENABLED: &str = "physics:collisionEnabled";
pub const FILTERED_PAIRS: &str = "physics:filteredPairs";
pub const COLLISION_GROUP: &str = "PhysicsCollisionGroup";
pub const GROUP_MEMBERS: &str = "collection:colliders:includes";
pub const FILTERED_GROUPS: &str = "physics:filteredGroups";
pub const INVERTED_GROUPS: &str = "physics:invertFilteredGroups";

pub const TURNS: &str = "PhysicsRevoluteJoint";
pub const SLIDES: &str = "PhysicsPrismaticJoint";
pub const BALL: &str = "PhysicsSphericalJoint";
pub const HOLDS: &str = "PhysicsFixedJoint";
pub const DISTANCE: &str = "PhysicsDistanceJoint";
pub const OTHER_JOINT: &str = "PhysicsJoint";
/// The six ways of a joint of no kind, each with its limits and its drive. Without limits a way is free, and with the lower one
/// above the upper one it is held.
pub const WAYS: [Way; 6] = [way!("transX"), way!("transY"), way!("transZ"), way!("rotX"), way!("rotY"), way!("rotZ")];
/// Limits on how far the two sides are from each other, whichever way.
pub const FAR_LIMITS: [&str; 2] = ["limit:distance:physics:low", "limit:distance:physics:high"];
pub const JOINT_ENABLED: &str = "physics:jointEnabled";
pub const SIDES: [Side; 2] = [
    Side { body: "physics:body0", at: "physics:localPos0", turn: "physics:localRot0" },
    Side { body: "physics:body1", at: "physics:localPos1", turn: "physics:localRot1" },
];
pub const AXIS: &str = "physics:axis";
pub const LOWER_LIMIT: &str = "physics:lowerLimit";
pub const UPPER_LIMIT: &str = "physics:upperLimit";
pub const CONES: [&str; 2] = ["physics:coneAngle0Limit", "physics:coneAngle1Limit"];
pub const LEAST_DISTANCE: &str = "physics:minDistance";
pub const MOST_DISTANCE: &str = "physics:maxDistance";
pub const BREAK_FORCE: &str = "physics:breakForce";
pub const BREAK_TORQUE: &str = "physics:breakTorque";
/// The two bodies of a joint pass through each other unless this is set.
pub const JOINED_COLLIDE: &str = "physics:collisionEnabled";
/// A joint that closes a loop.
pub const CLOSES_LOOP: &str = "physics:excludeFromArticulation";
/// Dry friction in the joint: newtons, or newton metres where it turns.
pub const JOINT_FRICTION: &str = "mjc:frictionloss";

/// Degrees where it turns, the file's unit of length where it slides.
pub const POSITION: &str = "tau:joint:position";
pub const FOLLOWS: &str = "tau:joint:follows";
/// How far this joint goes for each step of the one it follows.
pub const RATIO: &str = "tau:joint:ratio";
/// It follows only because a loop of joints makes it so. The sliders need to know, and the solver finds it out by itself.
pub const BY_LOOP: &str = "tau:joint:byLoop";

/// The drives of a joint that turns and of one that slides.
pub const ANGULAR: Drive = Drive {
    stiffness: "drive:angular:physics:stiffness",
    damping: "drive:angular:physics:damping",
    target: "drive:angular:physics:targetPosition",
    speed: "drive:angular:physics:targetVelocity",
    most: "drive:angular:physics:maxForce",
    kind: "drive:angular:physics:type",
};
pub const LINEAR: Drive = Drive {
    stiffness: "drive:linear:physics:stiffness",
    damping: "drive:linear:physics:damping",
    target: "drive:linear:physics:targetPosition",
    speed: "drive:linear:physics:targetVelocity",
    most: "drive:linear:physics:maxForce",
    kind: "drive:linear:physics:type",
};
/// How far a drive goes before it keeps a set, in the joint's units.
pub const DRIVE_YIELD: &str = "tau:drive:yield";

/// Its points are prims with this, and what it runs over is a sphere or a cylinder.
pub const TENDON: &str = "MjcTendon";
pub const POINT: &str = "MjcSiteAPI";
pub const TENDON_KIND: &str = "mjc:type";
pub const PATH: &str = "mjc:path";
/// The order in which it goes through the prims of its path, if it is not theirs.
pub const PATH_ORDER: &str = "mjc:path:indices";
/// Which piece of the tendon each step is on, and what the length of each piece is divided by.
pub const PATH_PIECES: &str = "mjc:path:segments";
pub const PATH_DIVISORS: &str = "mjc:path:divisors";
/// For a tendon that joints wind up: the file's unit of length to a radian, or to a unit where they slide.
pub const PATH_WINDS: &str = "mjc:path:coef";
/// A point on the side that a tendon passes a round thing on, and for each prim of the path which of them it takes.
pub const SIDE_POINTS: &str = "mjc:sideSites";
pub const SIDE_ORDER: &str = "mjc:sideSites:indices";
pub const LIMITED: &str = "mjc:limited";
pub const LENGTHS: [&str; 2] = ["mjc:range:min", "mjc:range:max"];
pub const REST_LENGTH: &str = "mjc:springlength";
/// MuJoCo's names know nothing of the file's units, so their forces are in newtons: here N/m, N·s/m and N.
pub const TENDON_STIFFNESS: &str = "mjc:stiffness";
pub const TENDON_DAMPING: &str = "mjc:damping";
pub const TENDON_FRICTION: &str = "mjc:frictionloss";
/// The file's unit of length squared.
pub const TENDON_AREA: &str = "tau:tendon:area";
/// One for all its bends, or one for each step of its path.
pub const BEND_FRICTION: &str = "tau:tendon:bendFriction";
/// How far it is stretched before it stays longer, in the file's unit of length.
pub const TENDON_YIELD: &str = "tau:tendon:yield";

/// Newtons, or newton metres on a joint that turns. For a muscle, from 0 to 1.
pub const PULL: &str = "MjcActuator";
pub const PULL_ON: &str = "mjc:target";
pub const PULL_GEAR: &str = "mjc:gear";
pub const PULL_LIMITED: &str = "mjc:ctrlLimited";
pub const PULL_RANGE: [&str; 2] = ["mjc:ctrlRange:min", "mjc:ctrlRange:max"];
pub const PULL_FORCE_LIMITED: &str = "mjc:forceLimited";
pub const PULL_FORCE: [&str; 2] = ["mjc:forceRange:min", "mjc:forceRange:max"];
/// How it works: over time, with what it is told and with where it is.
pub const PULL_KINDS: [&str; 3] = ["mjc:dynType", "mjc:gainType", "mjc:biasType"];
pub const PULL_TIMING: &str = "mjc:dynPrm";
pub const PULL_GAIN: &str = "mjc:gainPrm";
pub const PULL_BIAS: &str = "mjc:biasPrm";
pub const PULL_LENGTHS: [&str; 2] = ["mjc:lengthRange:min", "mjc:lengthRange:max"];

/// How hard each place where a body touches something can be pulled before it lets go, as a force in the file's units.
pub const STICKINESS: &str = "tau:body:stickiness";

/// MuJoCo's way to let a joint follow another. Ours is [`FOLLOWS`].
pub const JOINT_EQUALITY: &str = "MjcEqualityJointAPI";

/// A part that bends, squeezes or stretches.
pub const SOFT: &str = "PhysicsDeformableBodyAPI";
/// `solid`, `sheet` or `wire`.
pub const SOFT_FORM: &str = "tau:soft:form";
/// Of a sheet or a wire, in the file's unit of length.
pub const THICKNESSES: &str = "physics:thicknesses";

pub const FRICTION: &str = "physics:dynamicFriction";
pub const STATIC_FRICTION: &str = "physics:staticFriction";
pub const BOUNCE: &str = "physics:restitution";
/// Metres.
pub const SPIN_FRICTION: &str = "mjc:torsionalfriction";
/// Metres.
pub const ROLL_FRICTION: &str = "mjc:rollingfriction";

/// Pressures, in the file's units: a kilogram to a unit of length and second squared.
pub const YOUNG: &str = "physics:youngsModulus";
pub const YIELD_STRENGTH: &str = "tau:material:yieldStrength";
/// How soon it stops to swing: the share of the damping with which it would not swing at all.
pub const DAMPING: &str = "tau:material:damping";
pub const POISSON: &str = "physics:poissonsRatio";

/// What names about physics begin with, those of other simulators among them.
const ABOUT_PHYSICS: [&str; 14] = [
    "physics:",
    "drive:",
    "limit:",
    "mjc:",
    "tau:body:",
    "tau:drive:",
    "tau:joint:",
    "tau:material:",
    "tau:muscle:",
    "tau:soft:",
    "tau:tendon:",
    "physx",
    "newton:",
    "state:",
];

/// No news to the author when the solver does not hear them: a tendon's look is drawn from the first (`usd/tendons.rs`),
/// strength is for studies, because in a trial no material breaks, joints are posed by the next two (`usd/joints.rs`),
/// and the last names the scene, of which there is one.
const HEARD_ELSEWHERE: [&str; 9] = [
    "tau:tendon:coils",
    "tau:tendon:coilRadius",
    "tau:muscle:volume",
    "tau:muscle:tendonLength",
    "tau:material:tensileStrength",
    "tau:material:stretchAtBreak",
    POSITION,
    BY_LOOP,
    "physics:simulationOwner",
];

/// Whether a file that says this expects the solver to heed it.
pub fn is_physics(name: &str) -> bool {
    ABOUT_PHYSICS.iter().any(|start| name.starts_with(start)) && !HEARD_ELSEWHERE.contains(&name)
}

pub struct Side {
    pub body: &'static str,
    pub at: &'static str,
    pub turn: &'static str,
}

pub struct Way {
    pub name: &'static str,
    pub limits: [&'static str; 2],
    pub drive: Drive,
}

pub struct Drive {
    pub stiffness: &'static str,
    pub damping: &'static str,
    pub target: &'static str,
    pub speed: &'static str,
    pub most: &'static str,
    pub kind: &'static str,
}
