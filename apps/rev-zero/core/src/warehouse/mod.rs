//! The parts warehouse: parts that a person buys or makes, described once and placed as often as they like
//! (docs/decisions/warehouse.md).
//!
//! Nothing here decides: what fits a part, what a project may hold and what the list of parts counts are the rules in
//! `protocol/part_*.rs`. The files here read, write and ask.

mod datasheet;
mod index;
mod page;
mod remote;
mod seal;
mod search;
mod store;
