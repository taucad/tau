//! A whole model: where its frames, points, paths and regions are, the numbers that it keeps, and what its parts say of
//! them. Nothing here decides.

use super::part::{Measure, Part, Prim};
use super::quantity::Dim;
use super::question::{Counts, First};
use super::region::{Region, Surface};
use std::sync::Arc;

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
    /// The surfaces that regions are bounded by.
    pub stores: Vec<Arc<Surface>>,
    pub fields: Vec<Field>,
    /// In any order. It means the same in every other.
    pub parts: Vec<Part>,
    /// What is said once and holds for every cell or node of a field.
    pub every: Vec<Every>,
    /// What can touch.
    pub skins: Vec<Skin>,
    /// Frames of which nothing touches the other.
    pub apart: Vec<[u32; 2]>,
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

/// The cell or the node that is meant in a part that holds for every one.
pub const EACH: u32 = u32::MAX;

/// Values between points: where the matter of a thing is, or how warm it is there.
#[derive(Clone, Debug, PartialEq)]
pub struct Field {
    /// Where its nodes are at the start, seen from this place in the still frame.
    pub at: [f64; 3],
    pub turn: [f64; 4],
    pub nodes: Vec<[f64; 3]>,
    pub cells: Cells,
}

/// Each corner is the number of a node.
#[derive(Clone, Debug, PartialEq)]
pub enum Cells {
    /// From each node to the next.
    Line,
    Triangles(Vec<[u32; 3]>),
    Tetrahedra(Vec<[u32; 4]>),
    /// So many blocks along each side of the box round it, with a node at each corner and half-way between two. What is in
    /// them are these tetrahedra, which have points of their own and go along.
    Blocks { counts: [u32; 3], points: Vec<[f64; 3]>, tetrahedra: Vec<[u32; 4]> },
}

/// Parts that hold for each of many. A primitive names the one that is meant as [`EACH`], and a number that the model keeps for
/// each cell is another in each.
#[derive(Clone, Debug, PartialEq)]
pub struct Every {
    pub field: u32,
    pub over: Over,
    pub parts: Vec<Part>,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Over {
    /// Each cell. The numbers are for a cell of size one: a cubic metre, a square metre of a sheet, a metre of a line.
    Cells,
    /// Each node. The numbers are for all of the field, and a node has the share of them that is nearest to it.
    Nodes,
}

/// What a region does with every other that it touches. At each point where two touch, the gap is bounded, and what slips,
/// spins and rolls there is rubbed with a share of the effort of that bound (`touching` of the proofs).
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Skin {
    pub region: u32,
    /// `None`: what touches it says how. Of two that both say, each share is the square root of the two multiplied.
    pub feel: Option<Feel>,
}

#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Feel {
    pub grip: f64,
    /// Metres. `None` where nobody said so, and then nothing rubs that.
    pub spin: Option<f64>,
    pub roll: Option<f64>,
    /// The share of its speed with which a thing comes back.
    pub back: f64,
    /// The effort at one point up to which it cannot be pulled off, in newtons.
    pub sticks: f64,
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
    /// The field that has one of it in each cell.
    pub each: Option<u32>,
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
    /// All that is said, once each.
    pub fn all_parts(&self) -> impl Iterator<Item = &Part> {
        self.parts.iter().chain(self.every.iter().flat_map(|every| &every.parts))
    }

    /// The loose frame that a point stands still in, or the still one.
    pub fn home(&self, point: u32) -> u32 {
        let mut frame = self.points[point as usize].frame;
        while frame != STILL && !self.frames[frame as usize].is_loose {
            frame = self.frames[frame as usize].within;
        }
        frame
    }

    /// What a primitive counts.
    pub fn dim(&self, prim: Prim) -> Dim {
        match prim {
            Prim::Own(own) => self.owns.get(own as usize).map_or(Dim::NONE, |own| own.dim),
            Prim::Apart { way: 3.., .. } | Prim::Lean { .. } | Prim::Wraps { .. } | Prim::Slip { way: 2.., .. } => Dim::ANGLE,
            Prim::Apart { .. } | Prim::Place { .. } | Prim::Distance { .. } | Prim::Along(_) | Prim::Gap { .. } | Prim::Slip { .. } => {
                Dim::LENGTH
            }
            // The first ways of a cell are how much longer it is, and the others of a sheet and a line how much it bends.
            Prim::Slope { field, way, .. } => match self.fields.get(field as usize).map(|field| &field.cells) {
                Some(Cells::Triangles(_)) if way >= 3 => Dim { length: -1, ..Dim::NONE },
                Some(Cells::Line) if way >= 1 => Dim { length: -1, ..Dim::NONE },
                _ => Dim::NONE,
            },
            Prim::Level { .. } => Dim::LENGTH,
        }
    }
}
