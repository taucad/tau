//! Which shapes are kept for the next run of a script. Proved in `core/proofs/src/solidgrad_rules.rs`.

/// How many runs a shape stays after the last one that used it. A slider that goes there and back then finds it again.
pub const KEPT: u64 = 2;

/// Whether a shape stays when `run` begins, by the last run that used it.
#[must_use]
pub const fn stays(used: u64, run: u64) -> bool {
    used >= run.saturating_sub(KEPT)
}

/// How far a rate of a volume may be from the right one, as a share of it.
pub const ASTRAY: f64 = 1e-6;

/// Whether each rate is how fast a volume grows when the whole solid does.
#[must_use]
pub fn swells(volume: f64, rates: &[f64]) -> bool {
    let right = 3.0 * volume;
    rates.iter().all(|rate| (rate - right).abs() <= ASTRAY * right.abs())
}
