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

pub mod balance;
mod bars;
pub mod cube;
pub mod fits;
mod grid;
mod levels;
mod lighter;
pub mod lighter_rules;
pub mod printed;
mod printed_rules;
mod problem;
pub mod rules;
mod runner;
mod solve;

pub use bars::{Bar, Bars, Laid, bars};
pub use grid::{Fill, Grid, Mesh, SLIVER, Share, fill, join, spread};
pub use lighter::{Light, Lighter, lighter};
pub use problem::{Case, Film, Held, Load, Physics, Problem, Values, Warmth, grows, warmth, within};
pub use runner::{Cpu, Level, NONE, Plan, Ready, Runner, Step};
pub use solve::{Answer, Prepared, Solve, Stop, inside, solve};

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
