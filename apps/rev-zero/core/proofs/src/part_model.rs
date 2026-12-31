//! Parts with up to six models. `specs/warehouse-lean/Library.lean` has it for any number.

use crate::any_below;
use crate::protocol::part_model_chosen;

/// The first model that the device reads is built, and a part is refused only when there is none.
#[kani::proof]
#[kani::unwind(8)]
fn the_first_model_that_is_read() {
    let all: [bool; 6] = kani::any();
    let reads = &all[..any_below(7)];
    match part_model_chosen(reads) {
        Some(at) => {
            assert!(reads[at]);
            let before = any_below(6);
            assert!(before >= at || !reads[before]);
        }
        None => {
            let any = any_below(6);
            assert!(any >= reads.len() || !reads[any]);
        }
    }
}

/// A model in one more language, put last, changes nothing where the part was built before.
#[kani::proof]
#[kani::unwind(8)]
fn one_more_language_changes_no_part() {
    let all: [bool; 6] = kani::any();
    let before = any_below(6);
    let chosen = part_model_chosen(&all[..before]);
    if chosen.is_some() {
        assert!(part_model_chosen(&all[..before + 1]) == chosen);
    }
}
