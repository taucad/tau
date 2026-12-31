//! What adding, updating or dropping a part changes in a project.
//!
//! So far this has the rule for one line of the lock file. The plan of a whole change comes with the rules of the lock file
//! (docs/decisions/warehouse.md, D706 and D732).
#![allow(dead_code)] // Until the first rule that uses it.

use super::PartPin;

/// One package that a project holds: its content, and the number that its library had then.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct PartHeld {
    pub pin: PartPin,
    /// Rises with every state of the library. A pin cannot say which of two contents is newer.
    pub number: u64,
}

/// Whether adding, updating or dropping may leave a package at `after`, where the project had it at `before`. `None` is a
/// package that the project does not hold.
///
/// What a project holds changes only when it is asked for by name, and never to an older state: a device whose app was not
/// updated yet would otherwise take back what the other has. What the project lacks may come along, because something needs it.
pub fn part_may_change(before: Option<PartHeld>, after: Option<PartHeld>, asked: bool) -> bool {
    match (before, after) {
        (None, _) => true,
        (Some(_), None) => asked,
        (Some(before), Some(after)) => before == after || asked && after.number >= before.number,
    }
}
