//! The checklist of a project: what was found for each test, and how every part stands with it.
//!
//! Nothing here decides: the rules are in `protocol/verify.rs`, with their proofs, and in `specs/verify/Checklist.lean`. This
//! keeps the results on the disk and hands the rules what they ask for.

mod record;
mod tell;

pub use record::*;
pub use tell::*;
