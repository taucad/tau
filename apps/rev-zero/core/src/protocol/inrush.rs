//! What is said of the moment in which a circuit gets its power, and of the one in which its parts begin to take more, without
//! working it out from one moment to the next.
//!
//! Between two states a capacitor is a source whose volts go slowly from one to another. So a circuit at a moment is a circuit at
//! rest with a source in the place of each capacitor, and a bound of those sources' volts is a bound of everything. Here are the
//! bounds. They hold for capacitors that all stand between the same two metals, as many as there are:
//!
//! - From then on the volts of each stay between what they were and what the rest alone would bring there: `stays_within`.
//! - They fall no faster than the most that leaves the capacitor lets them: `falls_no_further`.
//! - What a source gives is greatest in the first moment, and each part that takes something adds no more than that:
//!   `greatest_at_first`.
//!
//! The theorems are in `specs/electronics/Moments.lean`. The rules here are proved in `proofs/src/inrush.rs`, and
//! `electronics/inrush.rs` has the circuits.

use super::circuit_study::Exact;

/// Whether all capacitors stand between the same two metals, whichever way round.
pub fn is_one_pair(ends: &[[u32; 2]]) -> bool {
    let Some([a, b]) = ends.first().copied() else { return true };
    let mut at = 1;
    while at < ends.len() {
        if ends[at] != [a, b] && ends[at] != [b, a] {
            return false;
        }
        at += 1;
    }
    true
}

/// The fewest volts that a capacitor still has after some seconds: what it had before, less what the greatest current takes out of
/// it, and never fewer than where it would settle. `per_second` are volts: those amperes over its farads.
pub fn left<N: Exact>(before: &N, floor: &N, per_second: &N, seconds: &N) -> N {
    let least = before.plus(&per_second.times(seconds).minus());
    if least > *floor { least } else { floor.clone() }
}

/// What a source gives at the most while a circuit gets its power: what goes into the empty capacitors and what has only ohms, and
/// all that any part may take besides.
pub fn greatest<N: Exact>(first: &N, loads: &[N]) -> N {
    let mut all = first.clone();
    let mut at = 0;
    while at < loads.len() {
        if loads[at] > N::nought() {
            all = all.plus(&loads[at]);
        }
        at += 1;
    }
    all
}
