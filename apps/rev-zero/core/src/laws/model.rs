//! A whole model: where its frames, points, paths and regions are, the numbers that it keeps, and what its parts say of
//! them. Nothing here decides.

use super::part::{Measure, Part, Prim};
use super::quantity::Dim;
use super::question::{Counts, First};
use super::region::Region;

/// The frame that everything else is in, and that nothing moves.
pub const STILL: u32 = 0;

#[derive(Clone, Debug, Default)]
pub struct Model {
    /// The first is [`STILL`]. A frame stands in one that comes before it.
    pub frames: Vec<Frame>,
    pub points: Vec<Point>,
    pub regions: Vec<Placed>,
    pub paths: Vec<Vec<Step>>,
    pub owns: Vec<Own>,
    pub lives: Vec<Live>,
    /// In any order. It means the same in every other.
    pub parts: Vec<Part>,
    /// What geometry alone does not tell of the start: a turn counts on past a full one.
    pub first: First,
}

#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Frame {
    /// The frame that it stands in.
    pub within: u32,
    /// Whether it can move in that. One that cannot is only another way to see the same thing.
    pub is_loose: bool,
    /// Where it is there at the start, and how it is turned: a unit quaternion, the real part first.
    pub at: [f64; 3],
    pub turn: [f64; 4],
}

/// A point that stays where it is in a frame.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Point {
    pub frame: u32,
    pub at: [f64; 3],
}

/// A region that stays where it is in a frame.
#[derive(Clone, Debug, PartialEq)]
pub struct Placed {
    pub frame: u32,
    pub at: [f64; 3],
    pub turn: [f64; 4],
    pub region: Region,
}

/// A path goes the shortest way from each step to the next.
#[derive(Clone, Copy, Debug, PartialEq)]
pub enum Step {
    /// Through a point. `grip` is how hard it is held in the bend that it makes there.
    Through { point: u32, grip: f64 },
    /// Round a region where that is in the way, on the side of a point if one is named.
    Round { region: u32, side: Option<u32>, grip: f64 },
}

/// A number that the model keeps for itself.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Own {
    pub counts: Counts,
    pub dim: Dim,
}

/// What comes from outside.
#[derive(Clone, Debug, PartialEq)]
pub enum Live {
    /// What a person or a device gives, at any moment.
    Given,
    /// What this measure is where nothing that has a rest of its own is moved from it. Geometry finds it before the start.
    AtRest(Measure),
}

impl Model {
    /// What a primitive counts.
    pub fn dim(&self, prim: Prim) -> Dim {
        match prim {
            Prim::Own(own) => self.owns.get(own as usize).map_or(Dim::NONE, |own| own.dim),
            Prim::Apart { way: 3.., .. } | Prim::Lean { .. } | Prim::Wraps { .. } | Prim::Slip { way: 2.., .. } => Dim::ANGLE,
            Prim::Apart { .. } | Prim::Place { .. } | Prim::Distance { .. } | Prim::Along(_) | Prim::Gap { .. } | Prim::Slip { .. } => {
                Dim::LENGTH
            }
            Prim::Slope { .. } | Prim::Level { .. } => Dim::NONE,
        }
    }
}
