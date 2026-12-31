//! Works out how a world moves, with MuJoCo. It takes MJCF, the format MuJoCo documents, and knows nothing of Rev0.
//!
//! Metres, kilograms, seconds, newtons and radians throughout. MuJoCo would end the app on a mistake; here a mistake
//! is a sentence, whatever the text says (`cpp/solver.cpp`, `check.rs`).

mod check;
mod ffi;
mod rules;

pub use ffi::Simulation;

/// A world as text, and the meshes and pictures it names.
#[derive(Clone, Debug, Default)]
pub struct Mjcf {
    pub text: String,
    /// The name as the text has it, and the bytes. Nothing is read from the disk.
    pub files: Vec<(String, Vec<u8>)>,
    /// Which equality constraints, counted as the text has them, hold together as one tie: a hinge that closes a loop
    /// takes two. Without any, each is a tie of its own.
    pub ties: Vec<Vec<usize>>,
}

/// Where a body is at each time, in seconds from the start: one that goes its way whatever pushes on it.
pub type Course = std::sync::Arc<dyn Fn(f64) -> Place + Send + Sync>;

/// Why a world cannot be run.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Refusal(pub String);

impl std::fmt::Display for Refusal {
    fn fmt(&self, to: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        to.write_str(&self.0)
    }
}

impl std::error::Error for Refusal {}

#[derive(Clone, Debug, PartialEq)]
pub enum Health {
    Fine,
    /// The run cannot go on from here. [`Simulation::restore`] an earlier state to try again.
    Diverged {
        what: String,
        /// In seconds from the start.
        when: f64,
    },
}

/// What a hand has hold of.
#[derive(Clone, Copy, Debug, PartialEq)]
pub enum Grip {
    /// A point of a body, in the body's own frame.
    Body { body: usize, at: [f64; 3] },
    /// A point of a soft body, counted from its first.
    Soft { soft: usize, point: usize },
}

/// A spring from what is held to where the finger is. It pulls no harder than `most`, and is made softer for
/// a thing so light that it would shake.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Hand {
    pub grip: Grip,
    pub to: [f64; 3],
    /// Newtons for each metre.
    pub stiffness: f64,
    /// Newtons.
    pub most: f64,
}

/// Where a body is: its frame's origin, and its turn as w, x, y, z.
#[derive(Clone, Copy, Debug, Default, PartialEq)]
#[repr(C)]
pub struct Place {
    pub at: [f64; 3],
    pub turn: [f64; 4],
}

/// How hard a tie is pulled, for whoever decides that it breaks.
#[derive(Clone, Copy, Debug, Default, PartialEq)]
pub struct Strain {
    /// Newtons. For joints that move together it is the torque or force between them.
    pub force: f64,
    /// Newton metres, about the middle of the tie. Only a tie that also holds a turn has one.
    pub torque: f64,
}

/// A tendon, cord or cable.
#[derive(Clone, Debug, Default, PartialEq)]
#[repr(C)]
pub struct Tendon {
    /// Metres along its path.
    pub length: f64,
    /// Newtons, where it begins. Behind a bend with friction it can be less.
    pub tension: f64,
    first: usize,
    points: usize,
}

/// What a run has done with its energy since the account was opened, in joules.
#[derive(Clone, Copy, Debug, Default, PartialEq)]
#[repr(C)]
pub struct Account {
    /// What is held now, by speeds, heights and springs. Only a difference of two of these means anything.
    pub kept: f64,
    /// What a hand has brought in.
    pub hand: f64,
    /// What pulls and motors have brought in.
    pub pulls: f64,
    /// What bodies have brought in that go their own way.
    pub led: f64,
    /// What damping, contacts, dry friction, stops and ties have lost. They are one sum: MuJoCo works out how hard a stop
    /// holds as if nothing were damped, and its damping then takes back what was too much.
    pub lost: f64,
    /// What went into bending things for good.
    pub yielded: f64,
}

/// One moment of a run. Keep one and fill it again: it then takes no new memory.
#[derive(Clone, Debug, Default, PartialEq)]
pub struct Frame {
    pub time: f64,
    /// For how many seconds nothing has moved. A thing at the top of its flight stands for a moment, so ask for some.
    pub still: f64,
    /// In the order of [`Simulation::bodies`]. The first is the ground everything stands on.
    pub bodies: Vec<Place>,
    /// Of all soft bodies, one after the other. [`Soft::points`] says which are whose.
    pub points: Vec<[f64; 3]>,
    /// What each pull gives, in newtons or newton metres.
    pub pulls: Vec<f64>,
    pub ties: Vec<Strain>,
    pub tendons: Vec<Tendon>,
    /// The points all tendons go through, round what they bend about. An infinite one parts two branches.
    paths: Vec<[f64; 3]>,
    /// How hard the hand pulls, in newtons.
    pub hand: f64,
    strains: Vec<ffi::RawStrain>,
}

impl Frame {
    /// The lines a tendon runs along now, each as the points it goes through, in order. There is one, or one for each
    /// branch where a pulley divides it.
    pub fn branches(&self, tendon: usize) -> impl Iterator<Item = &[[f64; 3]]> {
        let path = self.tendons.get(tendon).and_then(|at| self.paths.get(at.first..at.first + at.points)).unwrap_or_default();
        path.split(|point| point[0].is_infinite()).filter(|branch| !branch.is_empty())
    }
}

/// A soft body.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Soft {
    pub name: String,
    pub points: std::ops::Range<usize>,
}

/// All that a run goes on from, permanent deformation included. Only for the simulation it came from, or one of the
/// same world on the same kind of processor.
#[derive(Clone, Debug, PartialEq)]
pub struct State {
    values: Vec<f64>,
    held: Vec<bool>,
    owed: f64,
    exact: bool,
}

impl State {
    /// Whether a run from here goes exactly as the one it was saved from. It does not when a soft body asks for
    /// MuJoCo's `ipc` contact, which remembers more than can be saved. Such a run is better begun again.
    pub fn exact(&self) -> bool {
        self.exact
    }
}
