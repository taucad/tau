use crate::protocol::*;

pub fn any_design() -> Design {
    match kani::any::<u8>() % 6 {
        0 => Design::Realistic,
        1 => Design::Printing,
        2 => Design::Resin,
        3 => Design::SheetMetal,
        4 => Design::Machining,
        _ => Design::Woodworking,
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

/// Nothing is cut from behind or through the part, and turning a face towards the cutter never takes it out of reach.
#[kani::proof]
fn a_cutter_comes_from_the_front_and_a_free_way() {
    let (lean, further, is_free) = (any_length() - any_length(), any_length(), kani::any());
    kani::assume(lean.is_finite());
    assert!(is_free || !cutter_comes_to(lean, || is_free));
    assert!(lean > -0.01 || !cutter_comes_to(lean, || is_free));
    if cutter_comes_to(lean, || is_free) && further >= lean {
        assert!(cutter_comes_to(further, || is_free));
    }
}

/// Making a hidden place or a sharp corner smaller never brings a new complaint, and what is not there has none.
#[kani::proof]
fn less_to_cut_is_never_more_to_say() {
    let (size, smaller) = (any_length(), any_length());
    kani::assume(smaller <= size);
    assert!(unreached_counts(size) || !unreached_counts(smaller));
    assert!(sharp_corner_counts(size) || !sharp_corner_counts(smaller));
    assert!(!unreached_counts(0.0) && !sharp_corner_counts(0.0));
}

/// A finished part never holds more than its shape, and never more than was bought for it. Every one of them is made of
/// something, unless it is printed without walls.
#[kani::proof]
fn a_part_holds_no_more_than_its_shape_or_what_was_bought() {
    let (design, volume, area) = (any_design(), kani::any::<u32>(), kani::any::<u32>());
    let sides = Sides { x: kani::any(), y: kani::any(), z: kani::any() };
    let filling = Filling { walls: kani::any(), infill: kani::any() };
    let needed = material_needed(design, volume, area, sides, filling);
    assert!(needed.in_part <= u64::from(volume));
    assert!(needed.in_part <= needed.bought);
    assert!(design == Design::Printing || needed.in_part == u64::from(volume));
}

/// Another cubic millimetre of wall never makes a print lighter, whatever is inside, and neither does more inside it.
#[kani::proof]
fn more_plastic_never_weighs_less() {
    let (walls, solid) = (u64::from(kani::any::<u16>() % 1_024), u64::from(kani::any::<u16>() % 1_024));
    let infill = kani::any::<u8>();
    kani::assume(walls < solid && infill < 100);
    assert!(printed(walls, solid, infill) <= printed(walls + 1, solid, infill));
    assert!(printed(walls, solid, infill) <= printed(walls, solid, infill + 1));
}
