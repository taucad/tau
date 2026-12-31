//! A line that turns into another without a jump of its speed.
//!
//! `core/proofs/src/laws_proofs.rs` proves the two knots of a corner: the curve is on the one line where it begins and on the
//! other where it ends, with the slope of each, and between them it is never further from both than at the middle. So it goes
//! round at one steady acceleration.

use super::curve::Knot;
use super::rules::Number;

/// Two lines that meet at `at` at some `time`. The corner begins `half` before that and ends as long after.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Corner<N = f64> {
    pub time: N,
    pub at: N,
    /// The slope of the line before it.
    pub before: N,
    pub half: N,
    /// Half of its acceleration.
    pub bends: N,
}

impl<N: Number> Corner<N> {
    /// The slope of the line after it.
    pub fn after(&self) -> N {
        let quarter = self.bends * self.half;
        self.before + quarter + quarter + quarter + quarter
    }
}

/// What a curve is from the beginning of a corner on, and from its end on.
pub fn around<N: Number>(corner: Corner<N>) -> [Knot<N>; 2] {
    let Corner { time, at, before, half, bends } = corner;
    let after = corner.after();
    [
        Knot { at: time - half, value: at - before * half, more: [before, bends, N::ZERO, N::ZERO, N::ZERO] },
        Knot { at: time + half, value: at + after * half, more: [after, N::ZERO, N::ZERO, N::ZERO, N::ZERO] },
    ]
}
