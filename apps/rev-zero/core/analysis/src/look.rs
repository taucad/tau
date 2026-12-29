//! When to stop looking closer at the hardest place of a part. Proved for every case in
//! `core/proofs/src/look_proofs.rs`.

/// How often a place is looked at more closely, each time with cubes half as wide.
pub const CLOSEST: u32 = 4;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Look {
    /// Once more. There were so many by now.
    Closer(u32),
    /// The number stays within what was asked.
    Settled,
    /// It goes on changing, and nobody can say where it would end.
    Endless,
}

/// After `looks` closer looks and one more, which changed the number by the share `change`. It may still change by `good`.
pub fn look(looks: u32, change: f64, good: f64) -> Look {
    let looks = looks.saturating_add(1);
    if change <= good {
        Look::Settled
    } else if looks >= CLOSEST || change.is_nan() {
        Look::Endless
    } else {
        Look::Closer(looks)
    }
}
