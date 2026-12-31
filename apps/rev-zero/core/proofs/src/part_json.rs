use crate::protocol::{PartGiven, PartWritten, part_written};

/// A choice is never written as a value, a value never as a choice, and only a number for a choice is refused.
#[kani::proof]
fn a_choice_is_never_a_value() {
    let given = [PartGiven::Number, PartGiven::Flag, PartGiven::Text][crate::any_below(3)];
    let chooses = kani::any();
    let written = part_written(chooses, given);
    assert!(!chooses || written != PartWritten::Value);
    assert!(chooses || written == PartWritten::Value);
    assert!((written == PartWritten::Refused) == (chooses && given == PartGiven::Number));
}
