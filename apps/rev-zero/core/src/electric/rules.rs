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

/// Ω·m. What resists more than this is no conductor: metals and magnets lie far below, plastics and glass far above.
pub const RESISTS: f64 = 1e-2;
/// Air passes a field on as empty space does. What is nearer to that than this counts as air, such as aluminium and plastic.
pub const PASSES: f64 = 1.5;

/// Whether a material conducts. A metal does, also when no source says how well.
pub fn conducts(resists: Option<f64>, is_metal: bool) -> bool {
    match resists {
        Some(resists) => resists < RESISTS,
        None => is_metal,
    }
}

/// Whether a field from a magnet notices a material.
pub fn is_noticed(permeability: f64) -> bool {
    permeability > PASSES
}

/// Whether a voltage is on a part: on one that is named in any case, and of “all” only on what conducts.
pub fn is_wired(is_named: bool, conducts: bool) -> bool {
    is_named || conducts
}

/// What a study of current lacks before it has an answer.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Flows {
    Yes,
    NoWayOut,
    OnePlace,
    /// Every voltage is given, and they are all the same.
    AllAlike,
}

/// `held` places have a voltage, and at `fed` ones a current goes in or out.
pub fn flows(held: usize, fed: usize, is_alike: bool) -> Flows {
    match (held, fed) {
        (0, _) => Flows::NoWayOut,
        (1, 0) => Flows::OnePlace,
        (_, 0) if is_alike => Flows::AllAlike,
        _ => Flows::Yes,
    }
}

/// Whether what is known of each sum tells how far off a loss is: between two places, or when every voltage is given
/// (`mix_off` and `turned_off` in `specs/electric/Electric.lean`).
pub fn is_bounded(held: usize, fed: usize) -> bool {
    fed == 0 || (held, fed) == (1, 1)
}

/// How far off a number can be as a share of what is true, when it can be off by `part` of what came out. Endless when that
/// is all of it, or no number.
pub fn of_true(part: f64) -> f64 {
    if part < 1.0 { part / (1.0 - part) } else { f64::INFINITY }
}

/// Moments of each turn of a swing at which it is looked at. So its peak is missed by less than [`MISSED`] of it.
pub const TURN: f64 = 72.0;
pub const MISSED: f64 = 1e-3;

/// Something is at rest once it is within this share of all that it moved from where it ends.
pub const RESTS: f64 = 0.02;

/// The first of so many moments from which on all are near the last one.
pub fn rests_from(moments: usize, is_near: impl Fn(usize) -> bool) -> usize {
    let mut from = moments.saturating_sub(1);
    while from > 0 && is_near(from - 1) {
        from -= 1;
    }
    from
}

/// Whether it was followed for long enough after it came to rest, to believe that it stays.
pub fn has_come_to_rest(from: f64, long: f64) -> bool {
    from <= long / 2.0
}

/// How long to follow what fades in at most `slowest` seconds to a third. After so many times that, nothing is left to see.
pub fn waits(slowest: f64) -> f64 {
    (20.0 * slowest).clamp(1e-6, 1e6)
}

/// How much a stricter run changed a number, as a share of it. Nothing that stays nothing did not change.
pub fn changed(rough: f64, strict: f64) -> f64 {
    if rough == strict { 0.0 } else { ((rough - strict) / strict).abs() }
}
