use crate::protocol::*;

/// One look's groups, and what was met on the way.
#[derive(Clone, Copy)]
struct Met {
    open: GatherOpen,
    /// Bytes of this look's parts in groups, and of every look's.
    own: u64,
    held: u64,
    /// Parts drawn alone for their size, and their bytes.
    large: u64,
    large_bytes: u64,
}

/// Any two groups that follow each other hold more than one is allowed to, so there are at most twice as many as the
/// bytes need, and one.
fn gather_holds(met: &Met) -> bool {
    let open = &met.open;
    met.held <= GATHER_ALL
        && met.own <= met.held
        && open.filled <= GATHER_GROUP
        && open.filled <= met.own
        && if open.groups == 0 { met.own == 0 } else { (open.groups - 1) * GATHER_GROUP + open.filled <= 2 * met.own }
        && met.large * GATHER_PART <= met.large_bytes
}

fn any_met() -> Met {
    let met = Met {
        open: GatherOpen { groups: kani::any(), filled: kani::any() },
        own: kani::any(),
        held: kani::any(),
        large: kani::any(),
        large_bytes: kani::any(),
    };
    // More than any memory, and no sum of them runs over.
    kani::assume(met.open.groups < 1 << 32 && met.large < 1 << 32 && met.large_bytes < 1 << 56);
    met
}

fn take(met: Met, bytes: u64) -> (Met, GatherPlace) {
    let (open, place) = gather_step(met.open, met.held, bytes);
    let next = match place {
        GatherPlace::Alone if bytes > GATHER_PART => {
            Met { open, large: met.large + 1, large_bytes: met.large_bytes + bytes, ..met }
        }
        GatherPlace::Alone => Met { open, ..met },
        _ => Met { open, own: met.own + bytes, held: met.held + bytes, ..met },
    };
    (next, place)
}

#[kani::proof]
fn gather_invariant_is_inductive() {
    assert!(gather_holds(&Met { open: GatherOpen::default(), own: 0, held: 0, large: 0, large_bytes: 0 }));
    let met = any_met();
    kani::assume(gather_holds(&met));
    let bytes = kani::any::<u32>() as u64;
    assert!(gather_holds(&take(met, bytes).0));
}

/// A part of another look changes nothing here but how much there is in all.
#[kani::proof]
fn other_looks_leave_a_look_alone() {
    let met = any_met();
    kani::assume(gather_holds(&met));
    let (open, bytes) = (GatherOpen { groups: kani::any::<u32>() as u64, filled: kani::any::<u32>() as u64 }, kani::any::<u32>() as u64);
    if gather_step(open, met.held, bytes).1 != GatherPlace::Alone {
        assert!(gather_holds(&Met { held: met.held + bytes, ..met }));
    }
}

/// However many parts a model has, one look has at most 17 groups, and what is drawn together stays under its limit.
/// Parts drawn alone for their size are at most one for each megabyte of them.
#[kani::proof]
fn draws_do_not_grow_with_the_number_of_parts() {
    let met = any_met();
    kani::assume(gather_holds(&met));
    assert!(met.open.groups <= 2 * GATHER_ALL / GATHER_GROUP + 1);
    assert!(met.held <= GATHER_ALL);
    assert!(met.large <= met.large_bytes / GATHER_PART);
}

/// A part is refused only for its own size or because the limit of all is reached.
#[kani::proof]
fn a_small_part_finds_a_group() {
    let met = any_met();
    kani::assume(gather_holds(&met));
    let bytes = kani::any::<u32>() as u64;
    let (next, place) = take(met, bytes);
    if bytes <= GATHER_PART && met.held + bytes <= GATHER_ALL {
        assert!(place != GatherPlace::Alone && next.open.groups > 0);
    }
    if place == GatherPlace::Joins {
        assert!(met.open.groups > 0 && next.open.groups == met.open.groups);
    }
}
