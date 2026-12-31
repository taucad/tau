//! What becomes of the packages of a project when two devices that changed it bring their work together.
//!
//! So far this has the rule for one line of the lock file. That packages which need each other go together comes with the
//! rules of the lock file (docs/decisions/warehouse.md).
#![allow(dead_code)] // Until the first rule that uses it.

use super::PartPin;

/// One package after two devices met.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum PartMet {
    /// The project holds this, or does not hold the package.
    Settled(Option<PartPin>),
    /// Both changed it, each in another way. No rule can choose, so the person does.
    Differs,
}

/// The side that changed a package since the version both devices have is right about it.
pub fn part_met(mine: Option<PartPin>, theirs: Option<PartPin>, base: Option<PartPin>) -> PartMet {
    if mine == theirs || theirs == base {
        PartMet::Settled(mine)
    } else if mine == base {
        PartMet::Settled(theirs)
    } else {
        PartMet::Differs
    }
}
