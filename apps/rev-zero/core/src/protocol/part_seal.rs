//! What a project may say about a part that it did not make. Everything else is the part's own.
//!
//! So far this has the attributes beneath the part. What may stand on the part itself, and how the layers of a stage are
//! asked who wrote what, comes with the rules of the stage (docs/decisions/warehouse.md).
#![allow(dead_code)] // Until the first rule that uses it.

/// Whether a project may write this attribute on a prim inside a part from a library: its look, and notes.
pub fn part_inside_is_open(attribute: &[u8]) -> bool {
    matches!(attribute, b"primvars:displayColor" | b"primvars:displayOpacity")
        || attribute.strip_prefix(b"tau:note:").is_some_and(|name| !name.is_empty())
}
