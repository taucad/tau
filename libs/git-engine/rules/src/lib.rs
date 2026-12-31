//! What a Git server and a device that saves to it decide, as pure functions of what they know.
//! Generated from `../../specs/lean/GitRules.lean`, where each rule is explained and its guarantees are proved.
#![no_std]

#[path = "../../specs/lean/corpus/rules.expected"]
#[rustfmt::skip]
mod rules;

pub use rules::*;
