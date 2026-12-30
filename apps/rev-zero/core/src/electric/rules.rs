//! What is discrete here, and so is proved for every case (`core/proofs/src/electric_proofs.rs`).

/// How a step of a circuit in time went.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct Tried {
    /// How far off it was, as a share of what may be. Not a number when it did not settle.
    pub off: f64,
    /// Halvings in a row that led here.
    pub halved: u32,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Then {
    /// Keep it, and take the next one twice as long.
    Longer,
    /// Keep it, and take the next one as long.
    Same,
    /// Throw it away and take half of it.
    Halve(u32),
    /// The circuit changes faster than can be followed.
    GiveUp,
}

/// Halvings in a row before it gives up. From a thousandth of a run down, this is less than a femtosecond of a second.
pub const HALVINGS: u32 = 40;

/// What follows a step. Only one that was good enough is kept.
pub fn then(tried: Tried) -> Then {
    if tried.off <= 0.1 {
        Then::Longer
    } else if tried.off <= 1.0 {
        Then::Same
    } else if tried.halved < HALVINGS {
        Then::Halve(tried.halved + 1)
    } else {
        Then::GiveUp
    }
}

/// How much of a cube has to insulate where two conductors meet in it.
pub const APART: f32 = 1.0 / 64.0;

/// Whether two conductors would touch in a cube of which they have these shares. A gap narrower than the cube is fine, as
/// long as it is there.
pub fn touch(one: f32, other: f32, insulates: f32) -> bool {
    one > 0.0 && other > 0.0 && insulates < APART
}

/// Wires two points together. `group` says for each point which it belongs with: two are joined when theirs are the same.
pub fn wire(group: &mut [usize], one: usize, other: usize) {
    let (keep, gone) = (group[one], group[other]);
    for g in group.iter_mut() {
        if *g == gone {
            *g = keep;
        }
    }
}
