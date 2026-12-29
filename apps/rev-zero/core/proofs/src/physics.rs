use crate::physics_rules::*;

/// As many constraints as are looked at together. Each is decided alone, by `holds`, so more would show nothing new.
const SOME: usize = 4;

/// After a run went wrong nothing of it is shown, whatever happens next, until a saved state is reached.
#[kani::proof]
fn a_run_that_went_wrong_is_not_shown() {
    let (is_good, event): (bool, Event) = (kani::any(), kani::any());
    assert!(!good(is_good, Event::Stepped { well: false }));
    if !is_good && good(is_good, event) {
        assert!(event == Event::Restored { there: true });
    }
    // And a good one is not hidden without a reason.
    if is_good && !good(is_good, event) {
        assert!(matches!(event, Event::Stepped { well: false } | Event::Restored { there: false }));
    }
}

/// Letting go of a tie frees all that belongs to it and nothing else.
#[kani::proof]
fn letting_go_frees_the_whole_tie_and_no_other() {
    let owners: [Option<usize>; SOME] = kani::any();
    let held: [bool; SOME] = kani::any();
    let tie: usize = kani::any();
    for i in 0..SOME {
        let now = holds(owners[i], held[i], Hold::Release { tie });
        if owners[i] == Some(tie) {
            assert!(!now);
        } else {
            assert!(now == held[i]);
        }
    }
}

/// What was let go comes back only with a saved state in which it held.
#[kani::proof]
fn only_a_saved_state_brings_a_tie_back() {
    let (owner, event): (Option<usize>, Hold) = (kani::any(), kani::any());
    if holds(owner, false, event) {
        assert!(event == Hold::Restore { held: true });
    }
    let held: bool = kani::any();
    assert!(holds(owner, kani::any(), Hold::Restore { held }) == held);
}

/// A constraint never changes hands, and a claim touches no other. So no two ties share one.
#[kani::proof]
fn no_two_ties_share_a_constraint() {
    let before: [Option<usize>; SOME] = kani::any();
    let mut owners = before;
    let (constraint, tie): (usize, usize) = (kani::any(), kani::any());
    let claimed = claim(&mut owners, constraint, tie).is_some();
    for i in 0..SOME {
        if claimed && i == constraint {
            assert!(owners[i] == Some(tie) && (before[i].is_none() || before[i] == Some(tie)));
        } else {
            assert!(owners[i] == before[i]);
        }
    }
    assert!(claimed == (constraint < SOME && (before[constraint].is_none() || before[constraint] == Some(tie))));
}

/// A product is exact, or it is known to be too large. It never wraps to a small one.
#[kani::proof]
fn a_product_is_exact_or_too_large() {
    let (a, b): (u64, u64) = (kani::any(), kani::any());
    let product = times(a, b);
    let (a, b) = (a.max(1), b.max(1));
    if product <= PIECES {
        assert!(a <= PIECES && b <= PIECES && product == a * b);
    } else {
        assert!(a > PIECES || b > PIECES || a * b > PIECES);
    }
}

/// While a world fits, every part in it with all its repetitions is within the limit.
#[kani::proof]
fn a_world_that_fits_has_no_part_that_is_too_large() {
    let (size, said): (Size, Said) = (kani::any(), kani::any());
    kani::assume(size.most >= 1 && size.repeats >= 1);
    let next = size.with(said);
    // What was assumed holds at the start, and stays.
    assert!(Size::START.most >= 1 && Size::START.repeats >= 1 && next.most >= 1 && next.repeats >= 1);
    if next.fits() {
        match said {
            Said::Pieces(count) => assert!(count <= next.most && next.repeats == size.repeats),
            Said::Side(long) => assert!(long <= PIECES && long * long / 16 <= next.most && next.repeats == size.repeats),
            Said::Repeat(count) => assert!(next.repeats == times(size.repeats, count) && next.most == size.most),
        }
        assert!(next.most <= PIECES && next.repeats <= PIECES && next.most * next.repeats <= PIECES);
    }
}

/// Once a world is too large, nothing it says later makes it fit.
#[kani::proof]
fn a_world_that_is_too_large_stays_so() {
    let (size, said): (Size, Said) = (kani::any(), kani::any());
    kani::assume(size.most >= 1 && size.repeats >= 1);
    if !size.fits() {
        assert!(!size.with(said).fits());
    }
}
