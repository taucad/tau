use crate::protocol::{PartRole, part_value_open};

/// What the part or a choice settles is never changed by a value. To write out what is so anyway is always allowed.
#[kani::proof]
fn a_value_never_overrules_a_choice() {
    let role = [PartRole::Free, PartRole::Fixed, PartRole::Chosen][crate::any_below(3)];
    let same = kani::any();
    let open = part_value_open(role, same);
    assert!(open || matches!(role, PartRole::Fixed | PartRole::Chosen));
    assert!(!open || same || role == PartRole::Free);
    assert!(part_value_open(role, true));
}
