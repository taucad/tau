//! How the time of a model is divided between what its kernel did.
//!
//! Which kernel is made faster, and where, rests on these figures, so the sums are proved (`core/proofs/src/kernel_times_proofs.rs`).
//! The module has no dependencies so the prover can read it.

/// What a step of a kernel does, whichever kernel it is.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum StepKind {
    /// A box, a ball, or an outline pulled or turned into a solid.
    Solids,
    /// An outline along a path, or from one outline to another.
    Swept,
    Joined,
    Rounded,
    Hollowed,
    /// Moved, turned, mirrored or stretched.
    Placed,
    /// A question about a shape, such as how long an edge is.
    Asked,
    Other,
}

pub const KINDS: [StepKind; 8] = [
    StepKind::Joined,
    StepKind::Rounded,
    StepKind::Hollowed,
    StepKind::Swept,
    StepKind::Solids,
    StepKind::Placed,
    StepKind::Asked,
    StepKind::Other,
];

/// Steps of one kind together. Times are in microseconds.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct StepTime {
    pub asked: u64,
    /// How many were not known from before.
    pub made: u64,
    pub took: u64,
    /// Of a single one. Nothing can be stopped or shown before it ends.
    pub longest: u64,
}

impl StepTime {
    #[must_use]
    pub fn and(self, other: Self) -> Self {
        Self {
            asked: self.asked.saturating_add(other.asked),
            made: self.made.saturating_add(other.made),
            took: self.took.saturating_add(other.took),
            longest: self.longest.max(other.longest),
        }
    }
}

/// Puts a step to those of its kind.
pub fn put(kinds: &mut [StepTime; KINDS.len()], kind: StepKind, step: StepTime) {
    let place = place(kind);
    kinds[place] = kinds[place].and(step);
}

#[must_use]
pub fn place(kind: StepKind) -> usize {
    match kind {
        StepKind::Joined => 0,
        StepKind::Rounded => 1,
        StepKind::Hollowed => 2,
        StepKind::Swept => 3,
        StepKind::Solids => 4,
        StepKind::Placed => 5,
        StepKind::Asked => 6,
        StepKind::Other => 7,
    }
}

/// All the kinds together.
#[must_use]
pub fn sum(kinds: &[StepTime; KINDS.len()]) -> StepTime {
    let mut all = StepTime::default();
    let mut at = 0;
    while at < kinds.len() {
        all = all.and(kinds[at]);
        at += 1;
    }
    all
}

/// What is left of a run for the script itself, when its steps and what was measured between them are taken out. Two clocks
/// never agree to the microsecond, so steps that seem longer than the run leave nothing.
#[must_use]
pub fn script(run: u64, steps: u64, measured: u64) -> u64 {
    run.saturating_sub(steps).saturating_sub(measured)
}
