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
//! An answer is an estimate. How far it is from the truth on this grid is for a check to say that trusts neither
//! this crate nor a runner.

mod closer;
pub mod cube;
mod grid;
mod levels;
pub mod look;
mod part;
mod problem;
pub mod rules;
mod runner;
mod sharp;
mod solve;
mod surface;
mod worst;

pub use closer::Solved;
pub use grid::{Fill, Grid, Mesh, SLIVER, Share, fill, join, spread};
pub use part::{Body, Part, Touch};
pub use problem::{Case, Film, Held, Load, Physics, Problem, Values, Warmth, grows, warmth, within};
pub use runner::{Cpu, Level, NONE, Plan, Ready, Runner, Step};
pub use sharp::sharpen;
pub use solve::{Answer, Prepared, Solve, Stop, inside, solve};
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
    #[error("stopped")]
    Stopped,
    #[error("the runner failed: {0}")]
    Runner(String),
}
