//! What the assistant's two tools for parts go by: which copy of a part they speak of, and when a change that the assistant wrote has
//! to bring parts with it (docs/decisions/warehouse.md, D741 and D743).

/// Where a part is read.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum PartShelf {
    /// As the project has it.
    Project,
    Library,
}

/// Which copy counts. One that the project holds is what is built, also when the library has moved on, so nothing else is told of it
/// and nothing that is placed is held against anything else.
pub fn part_shelf(is_held: bool, is_offered: bool) -> Option<PartShelf> {
    if is_held {
        Some(PartShelf::Project)
    } else if is_offered {
        Some(PartShelf::Library)
    } else {
        None
    }
}

/// Whether a change has to bring a part: it names one that the project does not hold, and named or needed none such before. What was
/// missing already is an older fault, which is told by itself and holds up no other work.
pub fn part_is_brought(is_used: bool, is_held: bool, was_missing: bool) -> bool {
    is_used && !is_held && !was_missing
}
