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
