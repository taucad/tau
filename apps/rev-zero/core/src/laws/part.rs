//! The parts of a model as they are written. Nothing here decides: these are the words, `check.rs` says which of them make
//! sense together, and `rules.rs` what they mean at a moment.

use super::curve::Curve;
use super::quantity::Dim;

/// What geometry is asked to see. Frames, points, regions, paths and fields are named by their numbers.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
pub enum Prim {
    /// A number that the model keeps for itself.
    Own(u32),
    /// One of the six ways in which the frame `b` sits in the frame `a`: three shifts, then three turns.
    Apart { a: u32, b: u32, way: u8 },
    /// Where a point is in a frame, along one of its three directions.
    Place { frame: u32, point: u32, way: u8 },
    Distance { p: u32, q: u32 },
    /// The length along a path.
    Along(u32),
    /// The angle by which a path lies round a region.
    Wraps { path: u32, region: u32 },
    /// The angle between an axis of one frame and one of another, from nought to half a turn.
    Lean { a: u32, b: u32 },
    /// How far two regions are apart at one of the points where they are nearest.
    Gap { a: u32, b: u32, point: u32 },
    /// How they move on each other there: two ways along the surface, turning on the spot, and two ways of rolling.
    Slip { a: u32, b: u32, point: u32, way: u8 },
    /// How a field changes across a cell, in one of its ways.
    Slope { field: u32, cell: u32, way: u8 },
    /// The value of a field at a point.
    Level { field: u32, node: u32, way: u8 },
}

/// A primitive, so many times. The factor says what it counts itself: the thread of a screw is so many metres to a radian.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Term {
    pub times: f64,
    pub counts: Dim,
    pub of: Prim,
}

/// A sum of primitives. None of them is a measure that is always nought.
#[derive(Clone, Debug, Default, PartialEq)]
pub struct Measure(pub Vec<Term>);

impl From<Prim> for Measure {
    fn from(of: Prim) -> Self {
        Self(vec![Term { times: 1.0, counts: Dim::NONE, of }])
    }
}

impl Measure {
    /// All of it `much` times, where `much` is a plain number.
    pub fn times(mut self, much: f64) -> Self {
        self.0.iter_mut().for_each(|term| term.times *= much);
        self
    }

    /// The same where the factor counts something. Only for a measure of plain factors.
    pub fn times_of(mut self, much: f64, counts: Dim) -> Self {
        self.0.iter_mut().for_each(|term| (term.times, term.counts) = (term.times * much, counts));
        self
    }

    pub fn plus(mut self, other: Self) -> Self {
        self.0.extend(other.0);
        self
    }

    pub fn less(self, other: Self) -> Self {
        self.plus(other.times(-1.0))
    }

    /// The primitive, if it is nothing but one.
    pub fn as_prim(&self) -> Option<Prim> {
        match self.0[..] {
            [Term { times: 1.0, of, .. }] => Some(of),
            _ => None,
        }
    }
}

/// A number that changes.
#[derive(Clone, Debug, PartialEq)]
pub enum Signal {
    Steady(f64),
    /// A curve of the time.
    Clock(Curve),
    /// What a person or a device gives, by its number.
    Live(u32),
    Value(Measure),
    Rate(Measure),
    /// The effort of a part. It is nought where the part is not there or has let go.
    Effort { part: u32, component: u8 },
    Plus(Box<[Signal; 2]>),
    Times(Box<[Signal; 2]>),
    Curve(Curve, Box<Signal>),
}

/// One of the seven laws, with signals where its numbers may change. `specs/physics/Core.lean` says which efforts answer.
#[derive(Clone, Debug, PartialEq)]
pub enum Shape {
    /// Each component answers with a curve of its value and a curve of its rate, all of it `by` times as strong. `within`
    /// holds the efforts of all components together to a size, and then both curves have to be lines.
    Responds { by: Signal, rest: Curve, resist: Curve, within: Option<f64> },
    /// Each effort is so many times the second rate.
    Carries(f64),
    /// Efforts of this size against the motion, or of any size up to it where nothing moves.
    Rubs(Signal),
    Bounds { lo: Option<f64>, hi: Option<f64> },
    /// Each effort is made of the rates of the others by a table, row after row.
    Passes(Vec<Signal>),
    Gives(Vec<Signal>),
    /// For each component its value, its rate and its second rate.
    Sets(Vec<[Signal; 3]>),
}

/// Some measures with one law.
#[derive(Clone, Debug, PartialEq)]
pub struct Part {
    pub id: u32,
    pub measures: Vec<Measure>,
    pub shape: Shape,
    /// The size of effort beyond which it lets go, for good, with all of its group.
    pub most: Option<f64>,
    pub group: Option<u32>,
    /// For a bound: the share of its speed with which a thing comes back from it.
    pub back: Option<f64>,
    /// Seconds.
    pub begins: Option<f64>,
    /// Seconds.
    pub ends: Option<f64>,
}

impl Part {
    pub fn new(id: u32, measures: Vec<Measure>, shape: Shape) -> Self {
        Self { id, measures, shape, most: None, group: None, back: None, begins: None, ends: None }
    }
}
