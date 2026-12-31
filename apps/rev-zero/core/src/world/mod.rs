//! A model as physics sees it: bodies, what joins them and what pulls them.
//!
//! [`read`] takes it from a USD stage, [`mjcf`] writes it for a solver. In between there is no name of either. Everything
//! is in metres, kilograms, seconds and radians with Z up, and the reader is the only place that converts.
//!
//! The bodies stand as the model is posed: a joint that is set to 20° starts there.

mod course;
mod drive;
mod fit;
mod join;
mod mass;
mod mjcf;
mod muscle;
pub(crate) mod names;
mod parts;
mod pose;
mod read;
mod refusal;
mod told;

use std::sync::Arc;

pub use course::Course;
pub use drive::Drive;
pub use fit::fit;
pub use join::join;
pub use mass::Mass;
pub use mjcf::{Mjcf, TAKES, mjcf, mjcf_file};
pub use muscle::Muscle;
pub use parts::{Names, parts};
pub use pose::Pose;
pub(crate) use read::{floor, loose, read};
pub use refusal::{NotTaken, Refusal};
pub use told::{Told, Unread};
pub use crate::laws::Surface;

use crate::engine::{EngineError, ProjectFile, on_deep_stack, planner};
use crate::kernel::Stop;
use crate::reads::{Files, ProjectFiles};
use crate::solids::Solids;
use crate::source::ParameterOverride;
use crate::usd;

/// Metres to a millimetre, which is what the kernels measure in.
pub(crate) const MILLIMETRE: f64 = 1e-3;
/// Seconds to a step, unless the file says otherwise. A contact has to take several steps and still be over before things
/// sink into each other, so small things need short ones.
const STEP: f64 = 5e-4;

/// Stands for no limit at the open end of a range, in metres or radians. No joint gets there.
const FAR: f64 = 1e6;

/// Bytes for the pieces of one world.
pub(crate) const PIECES_BUDGET: usize = 64 << 20;

/// A sheet that hangs down by its own weight within this many metres is a cloth.
const LIMP: f64 = 0.03;
/// A sheet that is thinner than this and can keep a set crumples onto itself.
const CRUMPLES: f64 = 3e-4;

#[derive(Clone, Debug, Default)]
pub struct World {
    pub bodies: Vec<Body>,
    /// Never a loop: every body is moved by one joint at most, and what closes a loop is among the ties.
    pub joints: Vec<Joint>,
    pub softs: Vec<Soft>,
    pub tendons: Vec<Tendon>,
    /// What a person or an assistant can pull, in the order of the file.
    pub pulls: Vec<Pull>,
    /// Drives that are told where to go while the world runs. No file has them: whoever runs a board's program puts them in.
    pub servos: Vec<Servo>,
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
    /// Where it is at the start. What moves freely has its origin at its centre of mass, and not where its prim has it.
    pub place: Pose,
    pub mass: Mass,
    pub kind: Kind,
    /// What it collides with, in its own coordinates.
    pub shapes: Vec<Shape>,
}

#[derive(Clone, Debug, PartialEq)]
pub enum Kind {
    /// It goes where forces and its joint let it.
    Free,
    Fixed,
    /// It goes where its file says, whatever pushes on it.
    Moved(Arc<Course>),
}

impl Kind {
    /// Nothing that pushes on it moves it.
    pub fn is_set(&self) -> bool {
        !matches!(self, Self::Free)
    }
}

#[derive(Clone, Debug)]
pub struct Shape {
    pub name: String,
    pub form: Form,
    pub place: Pose,
    pub material: MaterialValues,
    /// How hard each place where it touches something can be pulled before it lets go, in newtons.
    pub sticks: f64,
    /// The author wants it to be touched as its hull.
    pub is_filled: bool,
    /// The convex pieces that a mesh collides as, in the same coordinates ([`fit`]). None: it collides as its hull.
    pub pieces: Vec<Arc<Surface>>,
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
    /// It collides as its pieces ([`Shape::pieces`]).
    Mesh(Arc<Surface>),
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
    /// Young's modulus in pascals: how hard it is to stretch.
    pub young: Option<f64>,
    /// How much thinner it gets for each part that it gets longer.
    pub poisson: Option<f64>,
    /// The stress in pascals that it keeps a set from.
    pub yields: Option<f64>,
    /// How soon it stops to swing: the share of the damping with which it would not swing at all.
    pub damping: f64,
}

/// A part that bends, squeezes or stretches.
#[derive(Clone, Debug)]
pub struct Soft {
    /// The path of its prim.
    pub name: String,
    /// Which of the parts that were given it is made of.
    pub parts: Vec<usize>,
    /// Where it is at the start.
    pub place: Pose,
    /// Its grid, in its own coordinates.
    pub points: Vec<[f64; 3]>,
    pub form: SoftForm,
    /// Kilograms.
    pub mass: f64,
    pub material: MaterialValues,
    pub held: Vec<Held>,
}

#[derive(Clone, Debug)]
pub enum SoftForm {
    /// With `cells` it bends as a whole, through a coarse grid over the box around it with so many cells along each side. A
    /// cell has a point at every corner and half-way between them. Without, every point goes its own way, as a dent needs.
    Solid { tetrahedra: Vec<[u32; 4]>, cells: Option<[u32; 3]> },
    /// Triangles half-way through it.
    Sheet { triangles: Vec<[u32; 3]>, thickness: f64 },
    /// A line of points along its middle.
    Wire { radius: f64 },
}

impl Soft {
    /// Whether it hangs like a cloth.
    pub(crate) fn is_limp(&self) -> bool {
        matches!(self.form, SoftForm::Sheet { thickness, .. } if self.material.is_limp(thickness))
    }

    /// Whether it needs contacts that let nothing pass, which cost more.
    pub(crate) fn folds(&self) -> bool {
        let is_thin = matches!(self.form, SoftForm::Sheet { thickness, .. } if thickness < CRUMPLES);
        self.is_limp() || (is_thin && self.material.yields.is_some())
    }

    pub(crate) fn poisson(&self) -> f64 {
        self.material.solid_poisson()
    }
}

impl MaterialValues {
    /// Whether a sheet of it that is so many metres thick hangs like a cloth.
    fn is_limp(&self, thickness: f64) -> bool {
        let stiffness = self.young.unwrap_or(0.0) * thickness.powi(3) / 12.0 / (1.0 - self.solid_poisson().powi(2));
        (stiffness / (self.density * thickness * 9.81)).cbrt() < LIMP
    }

    /// A solver cannot take what keeps its volume altogether.
    fn solid_poisson(&self) -> f64 {
        self.poisson.unwrap_or(0.3).min(0.49)
    }
}

/// Points of a soft part that go where a body goes.
#[derive(Clone, Debug)]
pub struct Held {
    pub body: usize,
    /// By their place in `Soft::points`. Where there are cells, by their place in the coarse grid, with Z counting fastest.
    pub points: Vec<u32>,
}

/// Lets one body move against another in one way.
#[derive(Clone, Debug)]
pub struct Joint {
    pub name: String,
    /// The body that carries it. `None` is the ground.
    pub carrier: Option<usize>,
    pub body: usize,
    /// The joint before this one, where several move the same body one after the other. This one moves it from where that one
    /// has put it.
    pub after: Option<usize>,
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

/// A string that pulls on what it runs past. It has a length and nothing else: no weight, and it touches nothing but what
/// it runs over.
#[derive(Clone, Debug)]
pub struct Tendon {
    pub name: String,
    pub route: Route,
    /// The shortest and the longest it can be, in metres.
    pub limits: Option<[f64; 2]>,
    /// N/m.
    pub stiffness: f64,
    /// N·s/m.
    pub damping: f64,
    /// The lengths between which its spring does nothing. `None` is its length with every joint where its own spring rests.
    pub rest: Option<[f64; 2]>,
    /// How far it is stretched before it stays longer.
    pub yields: Option<f64>,
    /// Dry friction along all of it, in newtons.
    pub friction: f64,
    /// The area of its cross-section, in m². It says how thick the tendon is and how far a force stretches it, and the solver
    /// knows neither.
    pub area: Option<f64>,
}

#[derive(Clone, Debug)]
pub enum Route {
    Through(Vec<Strand>),
    /// Joints that wind it up, and by how many metres to a radian, or to a metre where they slide.
    Winds(Vec<(usize, f64)>),
}

/// One piece of a tendon that pulleys divide.
#[derive(Clone, Debug)]
pub struct Strand {
    /// What its length is divided by.
    pub divisor: f64,
    pub guides: Vec<Guide>,
}

#[derive(Clone, Debug)]
pub struct Guide {
    /// `None` is the ground.
    pub body: Option<usize>,
    pub kind: GuideKind,
    /// The friction of the bend it makes here.
    pub friction: f64,
}

/// Places are in the world at the start.
#[derive(Clone, Debug)]
pub enum GuideKind {
    /// It goes through this point.
    Point([f64; 3]),
    /// It goes round this where it is in the way: a sphere, or a cylinder without an end.
    Round { form: Form, place: Pose, side: Option<BodyPoint> },
}

/// A point of a body, or of the ground, in the world at the start.
#[derive(Clone, Copy, Debug)]
pub struct BodyPoint {
    pub body: Option<usize>,
    pub at: [f64; 3],
}

/// Something that pulls by as much as it is told to.
#[derive(Clone, Debug)]
pub struct Pull {
    pub name: String,
    pub on: PullOn,
    /// Newtons, or newton metres on a joint that turns, to one of the slider, or of a muscle that is all awake. A negative one
    /// shortens a tendon.
    pub gain: f64,
    /// The ends of the slider.
    pub range: Option<[f64; 2]>,
    /// The least and the most that the gain is taken of: what the slider asks for, or what a muscle makes, held between them.
    pub most: Option<[f64; 2]>,
    pub muscle: Option<Muscle>,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum PullOn {
    Tendon(usize),
    Joint(usize),
}

/// A drive on a joint whose target is told while the world runs, as the electronics in a servo tell its motor. It is one of
/// MuJoCo's pulls, whose amount is the target.
#[derive(Clone, Debug, PartialEq)]
pub struct Servo {
    pub name: String,
    pub joint: usize,
    /// N·m to a radian, or N/m.
    pub stiffness: f64,
    /// N·m·s to a radian, or N·s/m.
    pub damping: f64,
    /// The most it can push with, above nought: N·m, or N.
    pub most: f64,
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

impl Hold {
    /// The bodies it is between, unless it is between joints.
    pub(crate) fn bodies(&self) -> Option<Pair> {
        match self {
            Self::Meet { bodies, .. } | Self::Hinge { bodies, .. } | Self::Weld { bodies, .. } | Self::Reach { bodies, .. } => {
                Some(*bodies)
            }
            Self::Follow { .. } => None,
        }
    }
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
) -> Result<(World, Vec<Told>), EngineError> {
    let mut project = ProjectFiles::default();
    for file in files {
        if let Some(bytes) = &file.bytes {
            project.set(&file.path, bytes);
        }
    }
    let files: Arc<dyn Files> = Arc::new(project);
    let (mut world, mut problems) = on_deep_stack(|| usd::world(&planner(), &files, entry, overrides, &Stop::default()))?;
    problems.extend(fit(&mut world, &Solids::new(PIECES_BUDGET)));
    Ok((world, problems))
}
