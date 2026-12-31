//! What a part takes, as its datasheet `part.usda` declares it, and what is wrong with what it is given.
//!
//! So far this has which values may be written at all. The check of a part and the test that a datasheet has to pass come
//! with the runner (docs/decisions/warehouse.md, D711 to D717).
#![allow(dead_code)] // Until the first rule that uses it.

/// Who says what a parameter is.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum PartRole {
    /// Whoever places the part.
    Free,
    /// The part, such as the head that goes with a thread.
    Fixed,
    /// The variant that is chosen. The value is only its label.
    Chosen,
}

/// Whether a value may be written for a parameter. `same` is whether it is what the part has there anyway, under the choices made.
///
/// A label that is typed and not chosen would order one part and build another.
pub fn part_value_open(role: PartRole, same: bool) -> bool {
    role == PartRole::Free || same
}
