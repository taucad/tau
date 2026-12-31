//! What a study is called in USD. No other file spells these names.
//!
//! USD has no schema for a study, so all of them are ours. If the alliance agrees on one, this file and [`super::layer`]
//! change, and nothing else.

/// The prim that a study is, the default one of its layer.
pub(super) const STUDY: &str = "Study";
pub(super) const HELD: &str = "Held_";
pub(super) const LOAD: &str = "Load_";
pub(super) const MIX: &str = "Mix_";
pub(super) const LIMIT: &str = "Limit_";
pub(super) const OWN: &str = "Own_";

pub(super) const NAME: &str = "tau:study:name";
/// A relationship to the part, or its name as text when that is not a path.
pub(super) const OF: &str = "tau:study:of";
pub(super) const OF_NAME: &str = "tau:study:of:name";
pub(super) const KIND: &str = "tau:study:kind";
pub(super) const MATERIAL: &str = "tau:study:material";
pub(super) const LAW: &str = "tau:study:law";
pub(super) const ACCURACY: &str = "tau:study:accuracy";
pub(super) const GRID: &str = "tau:study:grid";
pub(super) const SECONDS: &str = "tau:study:seconds";
pub(super) const PICTURES: &str = "tau:study:pictures";
/// In which states of a circuit at rest.
pub(super) const STATES: &str = "tau:study:states";

/// How something is held, what a load is, or what a limit is put on.
pub(super) const WHAT: &str = "tau:study:what";
pub(super) const AMOUNT: &str = "tau:study:amount";
/// The same as for the part. Of a limit it is a part or a pin of a circuit.
pub(super) const ON: &str = "tau:study:on";
pub(super) const ON_NAME: &str = "tau:study:on:name";
pub(super) const NEAR: &str = "tau:study:on:near";
pub(super) const WITHIN: &str = "tau:study:on:within";
pub(super) const SIDE: &str = "tau:study:on:side";

pub(super) const LOADS: &str = "tau:study:loads";
pub(super) const TIMES: &str = "tau:study:times";

/// Of a measure of the project's own.
pub(super) const UNIT: &str = "tau:study:unit";
pub(super) const FROM: &str = "tau:study:from";

pub(super) const ABOVE: &str = "tau:study:above";
pub(super) const BELOW: &str = "tau:study:below";
