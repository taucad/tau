use crate::protocol::*;

fn any_design() -> Design {
    match kani::any::<u8>() % 3 {
        0 => Design::Realistic,
        1 => Design::Printing,
        _ => Design::SheetMetal,
    }
}

fn any_making() -> Making {
    match kani::any::<u8>() % 3 {
        0 => Making::Either,
        1 => Making::Solids,
        _ => Making::Exact,
    }
}

/// What Rev0 picks can always be all that the design asks for, and what the words suggest is only overruled where the
/// design has decided. So nobody waits for a decision that changes nothing.
#[kani::proof]
fn the_kernel_picked_suits_the_design() {
    let (design, likely, other) = (any_design(), any_making(), any_making());
    let picked = making_for(design, likely);
    assert!(design_suits(design, picked));
    if design_leaves_kernel_open(design) {
        assert_eq!(picked, likely);
    } else {
        assert_eq!(picked, making_for(design, other));
        assert_ne!(picked, Making::Either);
    }
}

/// The instructions for the kernel that was picked are among those the assistant gets, whatever model is open.
#[kani::proof]
fn a_design_never_hides_the_guide_it_needs() {
    let picked = making_for(any_design(), any_making());
    let open: Option<Making> = if kani::any() { Some(any_making()) } else { None };
    let explained = making_to_explain(picked, open);
    assert!(explained == picked || explained == Making::Either);
}

fn any_length() -> f64 {
    let length: f64 = kani::any();
    kani::assume(length.is_finite() && length >= 0.0);
    length
}

/// Making an underside narrower, or holding it on a second side, never turns a part that prints into one that does not.
/// So advice to do either is never answered with a new complaint.
#[kani::proof]
fn a_narrower_or_better_held_underside_still_prints() {
    let (wide, narrower, is_bridge) = (any_length(), any_length(), kani::any());
    kani::assume(narrower <= wide);
    if prints_unheld(wide, is_bridge) {
        assert!(prints_unheld(narrower, is_bridge));
        assert!(prints_unheld(wide, true));
    }
    assert!(prints_unheld(0.0, is_bridge));
}

/// More of a body on the bed never makes it come loose, and one that lies on it with all it has stays.
#[kani::proof]
fn a_larger_foot_still_sticks() {
    let (contact, more, foot): (u32, u32, u32) = (kani::any(), kani::any(), kani::any());
    kani::assume(more >= contact);
    assert!(!sticks_to_bed(contact, foot) || sticks_to_bed(more, foot));
    assert!(sticks_to_bed(foot, foot));
}

/// What looks up, stands upright or has no size never needs anything below it. A flat ceiling of any size always does.
#[kani::proof]
fn only_what_faces_down_needs_holding() {
    let (up, long) = (any_length(), any_length());
    assert!(!needs_holding(up, long) || long >= 1e-12);
    assert!(!needs_holding(up, long));
    assert!(!needs_holding(-up, 0.0));
    assert!(long < 1e-12 || needs_holding(-long, long));
}

/// What nothing holds is no bridge, and neither is a ledge, whose edges all face one way.
#[kani::proof]
fn a_ledge_is_no_bridge() {
    let (held, lean, outward) = (any_length(), any_length(), any_length());
    assert!(!is_bridge(0.0, lean, outward));
    assert!(!is_bridge(held, held, outward));
    assert!(!is_bridge(held, lean, 0.0));
}

/// The lowest point of a body lies on the bed, and so does all that is lower than something that does.
#[kani::proof]
fn a_body_lies_on_its_lowest_point() {
    let (height, lower, lowest) = (any_length(), any_length(), any_length());
    assert!(lies_on_bed(lowest, lowest));
    kani::assume(lower <= height);
    assert!(!lies_on_bed(height, lowest) || lies_on_bed(lower, lowest));
}
