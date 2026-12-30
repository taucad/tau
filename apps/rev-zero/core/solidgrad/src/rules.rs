//! Which shapes are kept for the next run of a script. Proved in `core/proofs/src/solidgrad_rules.rs`.

/// How many runs a shape stays after the last one that used it. A slider that goes there and back then finds it again.
pub const KEPT: u64 = 2;

/// Whether a shape stays when `run` begins, by the last run that used it.
#[must_use]
pub const fn stays(used: u64, run: u64) -> bool {
    used >= run.saturating_sub(KEPT)
}
