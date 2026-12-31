//! Which of a part's models a device builds with, and when a model says itself that a part cannot be so. The first is the same as
//! `choose` in `specs/warehouse-lean/Library.lean`.

use std::ops::Range;

/// The place of the model to build, where `reads` says for each of a part's models, in the part's order, whether this device
/// reads its language. `None` when it reads none of them.
pub fn part_choose(reads: &[bool]) -> Option<usize> {
    reads.iter().position(|reads| *reads)
}

/// What comes before the words of an `assert` in `OpenSCAD`. A script's own error has nothing before them.
const ASSERTED: &[u8] = b"Assertion failed: ";
const UNFIT: &[u8] = b"unfit ";

/// Where the parameter and the words for a person are in `unfit bore: The bore is wider than the hub`, which is how a model
/// refuses what no rule in its text can say. `None` for any other failure, which is a mistake in the model.
pub fn part_refused(said: &[u8]) -> Option<(Range<usize>, Range<usize>)> {
    let start = if said.starts_with(ASSERTED) { ASSERTED.len() } else { 0 };
    if !said[start..].starts_with(UNFIT) {
        return None;
    }
    let from = start + UNFIT.len();
    let mut to = from;
    while to < said.len() && (said[to].is_ascii_alphanumeric() || said[to] == b'_') {
        to += 1;
    }
    if to == from || !said[to..].starts_with(b": ") {
        return None;
    }
    let words = to + 2;
    let mut end = words;
    while end < said.len() && said[end] != b'\n' {
        end += 1;
    }
    (end > words).then_some((from..to, words..end))
}
