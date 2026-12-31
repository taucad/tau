//! What the list of parts to buy and make counts, and what makes two things one line of it.
//!
//! The same as `bom` in `specs/warehouse-lean/Bom.lean`, which has it for a project of any size (docs/decisions/warehouse.md,
//! D720). `core/src/listing.rs` says what stands where, and this says what comes of it.

use super::{PartValue, PartWay};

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

/// What two things of a project have in common when they are one line.
#[derive(Clone, Debug, PartialEq)]
pub enum PartKey<T, P> {
    /// One package at one pin, made in one way, with the same value for everything that it can be set to. A project's own part
    /// has no pin. Nor has a copy that the lock file does not name.
    ///
    /// The `values` are those of `part_resolved`, in the datasheet's order. So the order in which somebody wrote them is not
    /// in the key, and nor is whether they wrote one that the part has anyway.
    Package { part: T, pin: Option<P>, way: Option<PartWay>, values: Vec<PartValue<T>> },
    /// What is no package goes by its shape (D211), which is the `line` that it has among those, and by how it is made.
    Shape { line: usize, way: Option<PartWay> },
}

/// A thing of the project, where the list meets it.
#[derive(Clone, Debug, PartialEq)]
pub struct PartPlaced<K> {
    /// The place of the thing that this one is in, which comes before it. `None` for one that is in no other.
    pub holder: Option<usize>,
    pub key: K,
    pub shaped: bool,
    pub way: Option<PartWay>,
}

/// Where the list has one thing.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct PartOnLine {
    /// The place of the first thing of its line. The project needs as many of that as there are things on the line. `None` for
    /// one that holds others together, or is inside something that is bought.
    pub first: Option<usize>,
    /// Whether what is in it is counted.
    pub open: bool,
}

/// Before the walk. It is also what stands around a thing that is in no other.
pub const PART_ON_NO_LINE: PartOnLine = PartOnLine { first: None, open: true };

/// Writes for each thing the line that it is on. `on` has a place for every thing.
pub fn part_bom<K: PartialEq>(things: &[PartPlaced<K>], on: &mut [PartOnLine]) {
    for (at, thing) in things.iter().enumerate() {
        let around = match thing.holder {
            Some(holder) if holder < at => on[holder].open,
            _ => true,
        };
        let counted = part_counted(thing.shaped, thing.way);
        let mut first = None;
        if around && counted.line {
            first = Some(at);
            for (before, other) in things[..at].iter().enumerate() {
                if on[before].first == Some(before) && other.key == thing.key {
                    first = Some(before);
                }
            }
        }
        on[at] = PartOnLine { first, open: around && counted.inside };
    }
}
