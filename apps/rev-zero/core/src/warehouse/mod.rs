//! The parts warehouse: parts that a person buys or makes, described once and placed as often as they like
//! (docs/decisions/warehouse.md).
//!
//! Nothing here decides: what fits a part, what a project may hold and what the list of parts counts are the rules in
//! `protocol/part_*.rs`. The files here read, write and ask.

pub mod datasheet;
pub mod door;
pub mod index;
pub mod json;
pub mod moves;
pub mod page;
pub mod pin;
pub mod remote;
pub mod seal;
pub mod search;
pub mod store;
