//! What adding, updating or removing a package may change in a project.
//!
//! So far this has the rule for one line of the lock file. The plan of a whole change comes with the rules of the lock file
//! (docs/decisions/warehouse.md).
#![allow(dead_code)] // Until the first rule that uses it.

use super::PartPin;

/// Whether a change may leave this package at `after`, where the project had it at `before`. `None` is a package that the
/// project does not hold.
///
/// What a project holds moves only when it is asked for by name. What it lacks may come along, because something needs it.
pub fn part_may_change(before: Option<PartPin>, after: Option<PartPin>, asked: bool) -> bool {
    asked || before.is_none() || before == after
}
