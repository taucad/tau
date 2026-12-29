//! A model as physics sees it: bodies, what joins them and what pulls them.
//!
//! [`read`] takes it from a USD stage, [`mjcf`] writes it for a solver. In between there is no name of either. Everything
//! is in metres, kilograms, seconds and radians with Z up, and the reader is the only place that converts.
//!
//! The bodies stand as the model is posed: a joint that is set to 20° starts there.

mod mass;
mod mjcf;
pub(crate) mod names;
mod pose;
mod read;

use std::sync::Arc;

pub use mass::Mass;
pub use mjcf::{Mjcf, mjcf};
pub use pose::Pose;
pub(crate) use read::{floor, loose, read};

use crate::engine::{EngineError, ProjectFile, on_deep_stack, planner};
use crate::kernel::Stop;
use crate::reads::{Files, ProjectFiles};
use crate::source::ParameterOverride;
use crate::usd;

/// Metres to a millimetre, which is what the kernels measure in.
pub(crate) const MILLIMETRE: f64 = 1e-3;
/// Seconds to a step, unless the file says otherwise. A contact has to take several steps and still be over before things
/// sink into each other, so small things need short ones.
const STEP: f64 = 5e-4;

#[derive(Clone, Debug, Default)]
pub struct World {
    pub bodies: Vec<Body>,
    /// Never a loop: every body is moved by one joint at most, and what closes a loop is among the ties.
    pub joints: Vec<Joint>,
    pub ties: Vec<Tie>,
    /// Pairs of bodies that pass through each other.
    pub apart: Vec<[usize; 2]>,
    pub gravity: [f64; 3],
    /// The height of the floor under the model. `None` where nothing can fall, or the file has a ground of its own.
    pub floor: Option<f64>,
    /// Seconds to a step.
    pub step: f64,
}

/// What moves as one.
#[derive(Clone, Debug)]
pub struct Body {
    /// The path of its prim.
    pub name: String,
    /// Which of the parts that were given are in it.
    pub parts: Vec<usize>,
    /// Where it is at the start.
    pub place: Pose,
    pub mass: Mass,
    pub kind: Kind,
    /// What it collides with, in its own coordinates.
    pub shapes: Vec<Shape>,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Kind {
    /// It goes where forces and its joint let it.
    Free,
    Fixed,
}

#[derive(Clone, Debug)]
pub struct Shape {
    pub name: String,
    pub form: Form,
    pub place: Pose,
    pub material: MaterialValues,
}

#[derive(Clone, Debug)]
pub enum Form {
    /// Half of each side.
    Box([f64; 3]),
    /// The three radii.
    Ellipsoid([f64; 3]),
    /// Along Z: the radius and half the length.
    Cylinder(f64, f64),
    /// Along Z: the radius and half the length without its caps.
    Capsule(f64, f64),
    /// Z is up from it, and it never ends.
    Plane,
    /// It collides as its convex hull.
    Mesh(Arc<Surface>),
}

/// Triangles in metres.
#[derive(Debug, Default)]
pub struct Surface {
    pub points: Vec<[f64; 3]>,
    pub triangles: Vec<[u32; 3]>,
}

/// What a shape is made of.
#[derive(Clone, Debug, PartialEq)]
pub struct MaterialValues {
    /// The path of the material in the file. `None` when nobody said what it is made of, and all values are assumed.
    pub name: Option<String>,
    /// kg/m³.
    pub density: f64,
    /// Sliding, against itself.
    pub friction: f64,
    /// Against turning on the spot and against rolling, in metres. `None` when nobody said so.
    pub spin: Option<f64>,
    pub roll: Option<f64>,
    /// Share of the speed that is kept in a bounce.
    pub bounce: f64,
}

/// Lets one body move against another in one way.
#[derive(Clone, Debug)]
pub struct Joint {
    pub name: String,
    /// The body that carries it. `None` is the ground.
    pub carrier: Option<usize>,
    pub body: usize,
    pub motion: Motion,
    /// A point it goes through and its direction, in the world at the start.
    pub at: [f64; 3],
    pub axis: [f64; 3],
    /// Where it is at the start.
    pub position: f64,
    pub drive: Option<Drive>,
    /// Dry friction: N, or N·m where it turns.
    pub friction: f64,
}

#[derive(Clone, Copy, Debug, PartialEq)]
pub enum Motion {
    Turn { limits: Option<[f64; 2]> },
    Slide { limits: Option<[f64; 2]> },
    /// How far its axis can lean.
    Ball { cone: Option<f64> },
    Hold,
}

/// A spring, a damper or a motor. What it pushes with is `stiffness · (target − position) + damping · (speed − its speed)`.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Drive {
    /// N/m, or N·m to a radian.
    pub stiffness: f64,
    pub damping: f64,
    pub target: f64,
    pub speed: f64,
    /// The most it can push with. `None` has no limit.
    pub most: Option<f64>,
    /// How far from its target it goes before it stays bent.
    pub yields: Option<f64>,
}

/// What holds between bodies beyond the joints that move them.
#[derive(Clone, Debug)]
pub struct Tie {
    pub name: String,
    pub hold: Hold,
    /// It lets go past this. Whoever runs the world looks, because the solver does not.
    pub breaks: Option<Breaks>,
}

#[derive(Clone, Debug, PartialEq)]
pub enum Hold {
    /// A joint goes `ratio` as far as another, both from where they start.
    Follow { joint: usize, leader: usize, ratio: f64 },
    /// Two bodies meet in a point, and turn on it as they like. Points are in the world at the start.
    Meet { bodies: Pair, at: [f64; 3] },
    /// They turn against each other about one axis.
    Hinge { bodies: Pair, at: [f64; 3], axis: [f64; 3] },
    /// They stay as they are to each other.
    Weld { bodies: Pair, at: [f64; 3] },
    /// A point on each stays within reach of the other.
    Reach { bodies: Pair, points: [[f64; 3]; 2], least: f64, most: Option<f64> },
}

/// Two bodies. `None` is the ground.
pub type Pair = [Option<usize>; 2];

#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Breaks {
    /// N. Infinite when no force breaks it.
    pub force: f64,
    /// N·m.
    pub torque: f64,
}

/// A part as it is drawn. Its name is the path of its prim.
pub(crate) struct TrialPart {
    pub name: Arc<str>,
    /// Millimetres, in the part's own coordinates.
    pub mesh: Arc<openrscad_geom::Mesh>,
    /// To the drawing's millimetres, with Z up.
    pub place: crate::matrix::Matrix,
}

/// The world of a project that is not open anywhere, and what is wrong with its physics.
pub fn world(
    files: Vec<ProjectFile>,
    entry: &str,
    overrides: &[ParameterOverride],
) -> Result<(World, Vec<String>), EngineError> {
    let mut project = ProjectFiles::default();
    for file in files {
        if let Some(bytes) = &file.bytes {
            project.set(&file.path, bytes);
        }
    }
    let files: Arc<dyn Files> = Arc::new(project);
    on_deep_stack(|| usd::world(&planner(), &files, entry, overrides, &Stop::default()))
}
