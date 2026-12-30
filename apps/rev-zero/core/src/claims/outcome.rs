//! What several answers come to together. A person reads it first, so nothing that is open or false may hide in it.
//!
//! Proved in `core/proofs/src/claims.rs`.

/// How one claim ended.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[cfg_attr(kani, derive(kani::Arbitrary))]
pub enum Verdict {
    Proved,
    Refused,
    Undecided,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[cfg_attr(not(kani), derive(uniffi::Enum))]
pub enum ClaimsOutcome {
    /// There are claims, and every one is proved.
    AllProved,
    /// At least one is false.
    SomeRefused,
    /// None is false, and at least one is open. Also when nothing was claimed.
    SomeUndecided,
}

pub fn outcome(verdicts: &[Verdict]) -> ClaimsOutcome {
    let mut so_far = if verdicts.is_empty() { ClaimsOutcome::SomeUndecided } else { ClaimsOutcome::AllProved };
    let mut place = 0;
    while place < verdicts.len() {
        so_far = match (verdicts[place], so_far) {
            (Verdict::Refused, _) | (_, ClaimsOutcome::SomeRefused) => ClaimsOutcome::SomeRefused,
            (Verdict::Undecided, _) => ClaimsOutcome::SomeUndecided,
            (Verdict::Proved, before) => before,
        };
        place += 1;
    }
    so_far
}
