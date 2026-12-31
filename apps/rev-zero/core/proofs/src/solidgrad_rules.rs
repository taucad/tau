//! Which shapes SolidGrad keeps for the next run of a script.

use crate::solidgrad_kept::*;

/// A shape that a run used is there for the runs after it, for as many as it is kept, and is let go of after that. So a
/// run never loses what it made itself, and memory does not grow with every run.
#[kani::proof]
fn a_shape_stays_for_the_runs_after_the_one_that_used_it() {
    let (used, later): (u64, u64) = (kani::any(), kani::any());
    kani::assume(used.checked_add(later).is_some());
    assert!(stays(used, used + later) == (later <= KEPT));
}
