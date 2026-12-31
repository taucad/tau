use crate::protocol::{PART_WAYS, PartWay, part_counted};

/// Nothing is left out in silence: what is no line is opened, and what is not opened is a line. Only what is bought hides
/// what is in it.
#[kani::proof]
fn nothing_is_left_out() {
    let way = if kani::any() { Some(PART_WAYS[crate::any_below(PART_WAYS.len())]) } else { None };
    let shaped = kani::any();
    let counted = part_counted(shaped, way);
    assert!(counted.line || counted.inside);
    assert!(counted.inside == (way != Some(PartWay::Bought)));
    assert!(!shaped || counted.line);
}
