//! Electricity and magnetism in parts at rest, and circuits over time (decisions D396 to D399).
//!
//! Charge between conductors ([`Charged`]), current through a solid ([`Carrying`]) and magnets with coils ([`Magnets`])
//! are the same sum as heat, on the grid of equal cubes of `core/analysis`. A circuit ([`Circuit`]) needs no grid.
//!
//! SI units throughout: metres, volts, amperes, teslas, newtons. Like every analysis these are estimates.

mod board;
mod charge;
mod circuit;
mod current;
mod magnet;
pub mod rules;
mod space;
mod terminals;

pub use board::Board;
pub use charge::{Charged, Part, Spark, Strong};
pub use circuit::{Circuit, Element, Is, Trace, Wave};
pub use current::{Carrying, Contact, Lost};
pub use magnet::{Coil, Kind, Magnets, Pull};
pub use space::Space;
pub use terminals::{Given, Terminals};

/// What an empty space holds, in farads for each metre (CODATA 2022).
pub const EPSILON: f64 = 8.854_187_818_8e-12;
/// In teslas for each ampere on a metre (CODATA 2022).
pub const MU: f64 = 1.256_637_061_27e-6;
