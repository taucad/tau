//! How the path of a tendon falls into pieces, and which constraints of the solver belong to which tie.

use std::ops::Range;

/// One step of a tendon's path.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Step {
    /// The number of the piece that the file puts it in.
    pub piece: usize,
    /// Whether it is a point, and not something round to go about.
    pub is_point: bool,
}

/// Hands out the pieces of a path in order, as the steps from and up to. Steps in a row with the same number are one piece.
/// `false` for a path that no solver takes: every piece has to start in one point and end in another.
pub fn pieces(steps: &[Step], mut take: impl FnMut(Range<usize>)) -> bool {
    let mut start = 0;
    for next in 1..=steps.len() {
        if next < steps.len() && steps[next].piece == steps[start].piece {
            continue;
        }
        if next - start < 2 || !steps[start].is_point || !steps[next - 1].is_point {
            return false;
        }
        take(start..next);
        start = next;
    }
    start > 0
}

/// The constraints of a tie, from how many had been written when each tie began and how many there are in all. Ties let go
/// one by one, so a constraint belongs to one of them only.
pub fn group(starts: &[usize], written: usize, tie: usize) -> Range<usize> {
    starts[tie]..starts.get(tie + 1).copied().unwrap_or(written)
}
