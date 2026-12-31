//! What the list of parts to buy and make counts.
//!
//! So far this has the rule for one thing in the project. The walk and what makes two parts the same come with the list
//! (docs/decisions/warehouse.md).
#![allow(dead_code)] // Until the first rule that uses it.

/// What a thing in a project is to somebody who has to get it.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum PartOrigin {
    /// Bought as it is, with all that is in it.
    Bought,
    /// Made from a model, whether that came from a library or not.
    Made,
    /// Only holds other things together.
    Group,
}

/// Whether a thing is a line of the list, and whether what is inside it is counted too.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct PartCounted {
    pub line: bool,
    pub inside: bool,
}

/// Nobody buys the radio chip on a board they buy. Everybody buys the bolts in a bracket they print.
pub fn part_counted(origin: PartOrigin) -> PartCounted {
    PartCounted { line: origin != PartOrigin::Group, inside: origin != PartOrigin::Bought }
}
