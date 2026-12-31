//! Which files of a project's `parts/` a person and the assistant may write.
//!
//! So far this has the rule for the text of a path. A link in the path, and the places that have to ask, come with the
//! project's copies (docs/decisions/warehouse.md).
#![allow(dead_code)] // Until the first place that asks.

/// Whether a file at this path may be written by anybody but the warehouse itself. Only the project's own parts in
/// `parts/own/` are open in `parts/`, and all outside it is.
///
/// Capitals make no difference, because on a phone's disk `Parts` and `parts` are one folder. The path is a plain one of
/// letters without marks: `names_model_file` lets no other through.
pub fn part_may_write(path: &[u8]) -> bool {
    let mut steps = path.split(|byte| *byte == b'/');
    if !steps.next().is_some_and(|first| first.eq_ignore_ascii_case(b"parts")) {
        return true;
    }
    steps.next().is_some_and(|library| library.eq_ignore_ascii_case(b"own")) && steps.next().is_some_and(|part| !part.is_empty())
}
