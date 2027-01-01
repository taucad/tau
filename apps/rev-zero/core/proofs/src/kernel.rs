use crate::protocol::*;

fn any_making() -> Making {
    match kani::any::<u8>() % 3 {
        0 => Making::Either,
        1 => Making::Solids,
        _ => Making::Exact,
    }
}

/// A kernel is decided only when it is much the likelier one, neither has an advantage, and more certainty never
/// undecides it.
#[kani::proof]
fn a_kernel_is_decided_only_when_nearly_certain() {
    let (solids, exact): (u32, u32) = (kani::any(), kani::any());
    let decided = making(solids, exact);
    assert!(decided != Making::Solids || solids >= 850 && solids > exact);
    assert_eq!(decided == Making::Solids, making(exact, solids) == Making::Exact);
    let (more, less): (u32, u32) = (kani::any(), kani::any());
    kani::assume(more >= solids && less <= exact);
    assert!(decided != Making::Solids || making(more, less) == Making::Solids);
}

/// The assistant is never without the instructions for the model that is open, and gets all of them
/// when nothing was decided.
#[kani::proof]
fn the_open_model_is_always_explained() {
    let (decided, made) = (any_making(), any_making());
    let open: Option<Making> = if kani::any() { Some(made) } else { None };
    let explained = making_to_explain(decided, open);
    assert!(open.is_none() || explained == Making::Either || explained == made);
    assert!(explained == decided || explained == Making::Either);
    assert!(open.is_some() || explained == decided);
}

/// Who works on an open model has the guide to what it is made of, and who may choose has them all.
#[kani::proof]
fn no_guide_is_missing() {
    let (decided, made) = (any_making(), any_making());
    assert!(needs_guide(making_to_explain(decided, Some(made)), made));
    assert!(needs_guide(Making::Either, made));
    assert!(!needs_guide(Making::Solids, Making::Exact) && !needs_guide(Making::Exact, Making::Solids));
}
