//! Which of a part's models a device builds with. The same as `choose` in `specs/warehouse-lean/Library.lean`.
#![allow(dead_code)] // Until the first rule that uses it.

/// The place of the model to build, where `reads` says for each of a part's models, in the part's order, whether this device
/// reads its language. `None` when it reads none of them.
pub fn part_model_chosen(reads: &[bool]) -> Option<usize> {
    reads.iter().position(|reads| *reads)
}
