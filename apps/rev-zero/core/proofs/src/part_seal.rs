//! Attributes of up to 26 bytes, which is more than the longest name in the rule.

use crate::any_below;
use crate::protocol::part_inside_is_open;

/// Nothing that says what a part is, what it weighs, where it is bought, where it stands or what fits on it is open.
#[kani::proof]
#[kani::unwind(28)]
fn a_project_changes_nothing_inside_a_part() {
    let bytes: [u8; 26] = kani::any();
    let name = &bytes[..any_below(27)];
    let closed: [&[u8]; 8] =
        [b"tau:part:", b"tau:supply:", b"tau:mate:", b"tau:material:", b"physics:", b"xformOp", b"visibility", b"material:"];
    let which = any_below(closed.len());
    kani::assume(name.starts_with(closed[which]));
    assert!(!part_inside_is_open(name));
}

/// The colour, how clear it is and a note with a name are open, and a note without one is not.
#[kani::proof]
#[kani::unwind(28)]
fn the_look_and_notes_are_open() {
    assert!(part_inside_is_open(b"primvars:displayColor"));
    assert!(part_inside_is_open(b"primvars:displayOpacity"));
    let mut note = *b"tau:note:????";
    let length = any_below(5);
    for at in 0..length {
        note[9 + at] = kani::any();
    }
    assert!(part_inside_is_open(&note[..9 + length]) == (length > 0));
}
