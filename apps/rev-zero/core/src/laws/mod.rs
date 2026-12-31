//! What physics is made of. A model is a list of parts: a few measures of where things are, with one law that says which
//! efforts answer them.
//!
//! Nothing here names a thing or a solver. `specs/physics` has the same words with the proofs of what they mean, and
//! `specs/physics/tie.ts` fails when the two differ. The words of files and of people are written in these ones elsewhere.
//!
//! All numbers are in metres, kilograms, seconds, kelvins, amperes and radians.

pub mod check;
pub mod curve;
pub mod part;
pub mod quantity;
pub mod question;
pub mod rules;

pub use check::{Unfit, Why, check};
pub use curve::{Curve, Knot};
pub use part::{Measure, Part, Prim, Shape, Signal};
pub use quantity::Dim;
pub use question::{Asks, Counts, First, Free, Limit, Question};
