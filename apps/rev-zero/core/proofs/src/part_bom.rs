use crate::protocol::{PartOrigin, part_counted};

/// Nothing is left out in silence: what is no line is opened, and what is not opened is a line. Only what is bought hides
/// what is in it.
#[kani::proof]
fn nothing_is_left_out() {
    let origin = [PartOrigin::Bought, PartOrigin::Made, PartOrigin::Group][crate::any_below(3)];
    let counted = part_counted(origin);
    assert!(counted.line || counted.inside);
    assert!(counted.inside == (origin != PartOrigin::Bought));
    assert!(counted.line == matches!(origin, PartOrigin::Bought | PartOrigin::Made));
}
