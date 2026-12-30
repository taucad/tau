//! What decides whether an answer is given, proved for every number (`core/proofs/src/heat.rs`).

/// How often the second guess is needed on top of the first, so that together they give off at least what is missing at
/// this node and at those before it. `share` is what is missing here over what the second guess `gives`. A number that is
/// none never passes for a small one.
pub fn lacks(before: f64, share: f64, gives: f64) -> f64 {
    if gives > 0.0 && before <= f64::INFINITY && share <= f64::INFINITY { if share > before { share } else { before } } else { f64::INFINITY }
}

/// Whether surfaces that radiate have come to rest, when the last round `moved` some place by this and the one `before`
/// it by that. `close` is what nobody minds. After ten rounds `near` will do, once rounding is all that moves.
pub fn has_settled(moved: f64, before: f64, close: f64, near: f64, round: u32) -> bool {
    moved <= close || (round > 10 && moved <= near && moved >= before)
}

/// The larger of two errors. One that is no number counts as endless, and never as small.
pub fn worse(one: f64, other: f64) -> f64 {
    if one.is_nan() || other.is_nan() { f64::INFINITY } else if one > other { one } else { other }
}

/// How far a number may still be off because of the grid: as much as the last step moved it, and at least half as much as
/// the step before did, because two coarse grids can agree by chance.
pub fn still_moves(now: f64, before: f64) -> f64 {
    worse(now, before / 2.0)
}

/// Whether a grid is fine enough to stop. `steps` counts the changes of grid so far, `moved` is the most that anything can
/// still move, and half of the accuracy is left for the solver.
pub fn is_fine_enough(is_whole: bool, steps: usize, moved: f64, accuracy: f64) -> bool {
    is_whole && steps >= 2 && moved <= accuracy / 2.0
}

/// How exactly to solve again when an answer can be off by `off`, and only `allowed` was asked for. `None` when it is good
/// enough, or when it was already solved as exactly as is ever asked, and then the result says how far off it can be.
pub fn asks_next(off: f64, allowed: f64, ask: f64, least: f64) -> Option<f64> {
    if off <= allowed || ask <= least {
        return None;
    }
    // An error without end says nothing about how much better it has to be.
    let share = if off > 0.0 && off.is_finite() && allowed.is_finite() { (0.3 * allowed / off).clamp(1e-3, 0.3) } else { 1e-3 };
    let next = ask * share;
    Some(if next > least && next < ask { next } else { least })
}

/// Whether a step in which something melts is done, before another round of it. `moved` is what the round before changed.
/// `is_same` says that every cube is still solid or liquid as that round took it. After `turns` rounds the cubes stay what
/// they are, or two answers could take turns for ever.
pub fn has_melted(moved: f64, is_same: bool, round: usize, turns: usize) -> bool {
    moved <= 1e-4 && (is_same || round >= turns)
}

/// Whether a cube conducts like the liquid: when more than half of what can melt at its corners has.
pub fn is_liquid(corners: [f64; 8]) -> bool {
    corners.iter().sum::<f64>() > 4.0
}

/// How often each length of step is taken, when at least `many` are asked for: four lengths, each twice the one before.
pub fn steps_of_each(many: usize) -> usize {
    many.div_ceil(4).max(1)
}

/// Whether a material conducts alike in all directions. Any other is compared with one that does (`heat::bound_at_rest`).
pub fn is_alike(k: &[[f64; 3]; 3]) -> bool {
    (0..3).all(|i| (0..3).all(|j| k[i][j] == if i == j { k[0][0] } else { 0.0 }))
}

/// Whether a rough answer can bound others at one node: it is warmer there than the room, and surely gives heat off.
pub fn can_bound(high: f64, gives: f64) -> bool {
    high > 0.0 && gives > 0.0
}

/// A rod from a surface to a node is at least this long, in cubes, and at most one cube longer. A shorter one would ask
/// for more exactness than a triangle has.
pub const SHORTEST: f64 = 0.3;
/// Below this many cubes the rods from both sides of a wall would pass each other.
pub const THIN: f64 = 2.0 * (SHORTEST + 1.0);

/// The first place on a line of the grid that is at least `least` inside from where the surface crosses it.
pub fn rod_end(crossing: f64, least: f64, faces_up: bool) -> f64 {
    if faces_up { (crossing - least).floor() } else { (crossing + least).ceil() }
}

/// Whether a liquid can freeze in a study. One at rest has no time for it, and gets no colder than what it touches.
pub fn can_freeze(is_over_time: bool, coldest: f64, freezes_at: f64) -> bool {
    is_over_time && coldest < freezes_at
}
