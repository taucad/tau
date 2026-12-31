//! What a check is called in USD. No other file spells these names.
//!
//! USD has no schema for them, so all of them are ours. If the alliance agrees on one, this file and [`super::layer`] change,
//! and nothing else. Nothing here decides.

/// The prim that holds one prim for each test.
pub(super) const CHECKS: &str = "Checks";
pub(super) const NUMBER: &str = "Number_";

/// On a part: that it has a list of tests, and which.
pub(super) const CHECKED: &str = "TauCheckedAPI";
pub(super) const OF_PART: &str = "tau:checks";

/// All parts of the model, those without a test as well: relationships, or their names as text when those are not paths.
pub(super) const PARTS: &str = "tau:checks:parts";
pub(super) const PARTS_NAMES: &str = "tau:checks:parts:names";

pub(super) const NAME: &str = "tau:check:name";
pub(super) const KIND: &str = "tau:check:kind";
/// The parts it is about, in the same way. More than one when they are copies of each other.
pub(super) const OF: &str = "tau:check:of";
pub(super) const OF_NAMES: &str = "tau:check:of:names";
/// The file that says what is asked. One of the two, or none for a rule.
pub(super) const STUDY: &str = "tau:check:study";
pub(super) const CLAIM: &str = "tau:check:claim";

/// What came out. Written by an export only, and never evidence.
pub(super) const STATE: &str = "tau:check:state";
pub(super) const WAS: &str = "tau:check:was";
pub(super) const READ: &str = "tau:check:read";
pub(super) const WORDS: &str = "tau:check:words";
pub(super) const WHEN: &str = "tau:check:when";
pub(super) const TOOK: &str = "tau:check:took";
pub(super) const FOUND: &str = "tau:check:found";
pub(super) const ASSUMED: &str = "tau:check:assumed";

/// Of a number.
pub(super) const VALUE: &str = "tau:check:value";
pub(super) const UNIT: &str = "tau:check:unit";
pub(super) const LEAST: &str = "tau:check:least";
pub(super) const MOST: &str = "tau:check:most";
pub(super) const ABOVE: &str = "tau:check:above";
pub(super) const BELOW: &str = "tau:check:below";
