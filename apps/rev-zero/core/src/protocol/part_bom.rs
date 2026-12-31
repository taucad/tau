//! What the list of parts to buy and make counts.
//!
//! So far this has the rule for one thing in the project. The walk and what makes two parts the same come with the list
//! (docs/decisions/warehouse.md, D720).
#![allow(dead_code)] // Until the first rule that uses it.

use super::PartWay;

/// Whether a thing is a line of the list, and whether what is inside it is counted too.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct PartCounted {
    pub line: bool,
    pub inside: bool,
}

/// `shaped` is whether the thing has a model of its own. One without only holds others together. `way` is how it is made, where
/// anybody said so (`way.rs`).
///
/// Nobody buys the radio chip on a board they buy. Everybody buys the bolts in a bracket they print.
pub fn part_counted(shaped: bool, way: Option<PartWay>) -> PartCounted {
    let bought = way == Some(PartWay::Bought);
    PartCounted { line: shaped || bought, inside: !bought }
}
