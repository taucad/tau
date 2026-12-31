//! One use of a part as JSON, and the same in USD.
//!
//! So far this has where one entry of `set` is written. Both ways as a whole come with the list of parts
//! (docs/decisions/warehouse.md).
#![allow(dead_code)] // Until the first rule that uses it.

/// What JSON gives for a parameter.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum PartGiven {
    Number,
    Flag,
    Text,
}

/// Where USD has it.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum PartWritten {
    /// The choice of a variant.
    Selection,
    /// The value of an attribute.
    Value,
    /// Nowhere: no variant is called by a number. The person hears which entry it was, and nothing of the `set` is written.
    Refused,
}

/// `chooses` is whether the part has a variant set by the entry's name.
///
/// A choice is never written as a value too. USD would then show the label that was written and build the variant that was not chosen.
pub fn part_written(chooses: bool, given: PartGiven) -> PartWritten {
    match (chooses, given) {
        (false, _) => PartWritten::Value,
        (true, PartGiven::Number) => PartWritten::Refused,
        (true, PartGiven::Flag | PartGiven::Text) => PartWritten::Selection,
    }
}
