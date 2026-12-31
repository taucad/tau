//! What happens inside a part at rest: how it bends, how warm it gets, where a charge sits.
//!
//! A grid of equal cubes is laid over the shape, and a cube counts by how full it is. So a shape from any kernel will
//! do, no mesh of the inside can fail, and all cubes of a material share one small matrix.
//!
//! ```text
//! Mesh -> fill -> Problem -> solve(…, &dyn Runner) -> Answer
//! ```
//!
//! SI units throughout: metres, newtons, pascals, watts, kelvin.
//!
//! What flows round a part, or through it, is in [`flow`], on the same grid.
//!
//! An answer is an estimate. How far it is from the truth on this grid is for a check to say that trusts neither
//! this crate nor a runner.

mod check;
pub mod cube;
pub mod flow;
mod grid;
mod hollow;
mod levels;
mod lumps;
mod modes;
mod near;
mod problem;
pub mod recount;
mod response;
pub mod rules;
mod runner;
mod small;
mod solve;

pub use check::{Check, check, reading};
pub use grid::{Fill, Grid, Mesh, SLIVER, Share, facing, fill, join, spread};
pub use hollow::{Hollow, Mouth, Tone, hollows};
pub use near::{near, under};
pub use modes::{Mass, Mode, Modes, buckles, rings};
pub use problem::{Case, Film, Held, Load, Physics, Problem, Values, Warmth, grows, warmth, within};
pub use lumps::Lumps;
pub use runner::{Cpu, Level, NONE, Plan, Ready, Runner, Step};
pub use solve::{Answer, Prepared, Solve, Stop, inside, solve};

// The stress right at the surface, and the place where it is hardest.
mod closer;
pub mod look;
mod part;
mod sharp;
mod surface;
mod worst;

pub use closer::{Solved, furthest};
pub use part::{Body, Part, Swing, Touch, Warm};
pub use sharp::sharpen;
pub use surface::{Bit, bits, drawn, on_surface, pulls};
pub use worst::{Spot, worst};

/// Why there is no answer. Whoever shows it to a person finds the words.
#[derive(Debug, Clone, PartialEq, thiserror::Error)]
pub enum Refusal {
    #[error("the grid holds nothing")]
    Empty,
    #[error("the grid has more cubes than can be numbered")]
    TooLarge,
    #[error("the surface is not closed")]
    Open,
    #[error("the shape or a place on it is outside the grid")]
    Outside,
    #[error("{0} is not usable")]
    Unusable(&'static str),
    /// Nothing keeps this piece from moving away, or its temperature from being anything at all.
    #[error("the piece at {0:?} is not held")]
    Loose([f64; 3]),
    #[error("the sum did not settle: {0:e} of the load is left")]
    NotSettled(f64),
    /// Nearly as fast as sound, or faster: air is squeezed then.
    #[error("the flow is too fast")]
    TooFast,
    #[error("the channel is closed between its openings")]
    Blocked,
    /// The flow gets out of the part here, where no opening was named.
    #[error("the channel is open at {0:?}")]
    Leaks([f64; 3]),
    #[error("a wall is thinner than the cubes")]
    Thin,
    #[error("stopped")]
    Stopped,
    #[error("the runner failed: {0}")]
    Runner(String),
}

// How a part is best made.
pub mod balance;
mod bars;
pub mod fits;
mod lighter;
pub mod lighter_rules;
pub mod printed;
mod printed_rules;
mod size;
mod size_rules;

pub use bars::{Bar, Bars, Laid, bars};
pub use lighter::{Light, Lighter, lighter};
pub use size::{Moves, Speeds, Tried, next_size, work_rate};
