//! How physics is spelled in a USD file. No other file of the reader knows a name, and the sliders of joints
//! (`usd/joints.rs`) take theirs from here.
//!
//! `physics:` is OpenUSD's own standard, `mjc:` is MuJoCo's schema, and `tau:` is what neither of them has.

pub const SCENE: &str = "PhysicsScene";
pub const GRAVITY_DIRECTION: &str = "physics:gravityDirection";
pub const GRAVITY_MAGNITUDE: &str = "physics:gravityMagnitude";
/// Seconds.
pub const TIME_STEP: &str = "mjc:option:timestep";

pub const RIGID_BODY: &str = "PhysicsRigidBodyAPI";
pub const BODY_ENABLED: &str = "physics:rigidBodyEnabled";
pub const KINEMATIC: &str = "physics:kinematicEnabled";

pub const MASS: &str = "physics:mass";
pub const DENSITY: &str = "physics:density";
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

pub const FRICTION: &str = "physics:dynamicFriction";
pub const STATIC_FRICTION: &str = "physics:staticFriction";
pub const BOUNCE: &str = "physics:restitution";
/// Metres.
pub const SPIN_FRICTION: &str = "mjc:torsionalfriction";
/// Metres.
pub const ROLL_FRICTION: &str = "mjc:rollingfriction";

pub struct Side {
    pub body: &'static str,
    pub at: &'static str,
    pub turn: &'static str,
}

pub struct Drive {
    pub stiffness: &'static str,
    pub damping: &'static str,
    pub target: &'static str,
    pub speed: &'static str,
    pub most: &'static str,
    pub kind: &'static str,
}
