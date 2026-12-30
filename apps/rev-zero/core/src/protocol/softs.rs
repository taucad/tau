//! How soft and hollow parts are divided, held and kept apart.

use std::ops::Add;

/// A whole piece of a wire, in the unit of [`Place::share`].
pub const PIECE: u32 = 1_000_000;
/// How far behind the place where a body lets go of a wire it holds it a second time. No two points come closer than this.
pub const BEHIND: u32 = PIECE / 20;

/// A place on a wire: from the point that is held, by a share of the way to a free one beside it, which may be less than none.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Place {
    pub from: usize,
    pub to: usize,
    pub share: i32,
}

/// Hands out the points of a wire in order, with one right where a body lets go of it and one close behind. The solver
/// spreads the bend at a point over half of the pieces on both sides of it, and the piece inside the body does not bend.
///
/// `reach` tells how far a body holds the wire from a held point to a free one. A free point that is nearer to that place
/// than half a piece goes, because a short piece needs short steps.
pub fn clamped(count: usize, is_held: impl Fn(usize) -> bool, reach: impl Fn(usize, usize) -> u32, mut take: impl FnMut(Place)) {
    // Whether a point has others on both sides that are held or not, as asked.
    let is_between = |point: usize, held: bool| {
        point > 0 && point + 1 < count && is_held(point - 1) == held && is_held(point + 1) == held
    };
    let crosses = |piece: usize| piece + 1 < count && is_held(piece) != is_held(piece + 1);
    // Of the piece that begins at a point: which end is held, which is free, and how far it is held.
    let ends = |piece: usize| {
        let (held, free) = if is_held(piece) { (piece, piece + 1) } else { (piece + 1, piece) };
        (held, free, reach(held, free).min(PIECE))
    };
    // A point alone in a body is as good as the place where that lets go, if it is near to it. Two bodies that all but
    // touch leave nothing free between them.
    let has_edge = |piece: usize| {
        let (held, free, far) = ends(piece);
        let is_near = is_between(held, false) && far <= BEHIND;
        let is_closed = is_between(free, true) && ends(free - 1).2 + ends(free).2 > 2 * PIECE - BEHIND;
        !is_near && !is_closed
    };
    let has_behind = |piece: usize| {
        let (held, _, far) = ends(piece);
        !is_between(held, false) || far > 2 * BEHIND
    };
    let stays = |point: usize| {
        let is_kept = |piece: usize| {
            let far = ends(piece).2;
            if is_held(point) {
                is_between(point, false) || far > 2 * BEHIND
            } else if point == 0 || point + 1 == count {
                far <= PIECE - BEHIND
            } else {
                far < PIECE / 2
            }
        };
        (point == 0 || !crosses(point - 1) || is_kept(point - 1)) && (!crosses(point) || is_kept(point))
    };
    for point in 0..count {
        if stays(point) {
            take(Place { from: point, to: point, share: 0 });
        }
        if !crosses(point) {
            continue;
        }
        let (from, to, far) = ends(point);
        let edge = has_edge(point).then_some(Place { from, to, share: far as i32 });
        let behind = has_behind(point).then_some(Place { from, to, share: far as i32 - BEHIND as i32 });
        let both = if from < to { [behind, edge] } else { [edge, behind] };
        both.into_iter().flatten().for_each(&mut take);
    }
}

/// The longest piece of a wire that nothing holds, and whether it is held at both ends. `piece` is the length between a
/// point and the next.
pub fn longest_free<T: Copy + PartialOrd + Add<Output = T>>(
    count: usize,
    none: T,
    is_held: impl Fn(usize) -> bool,
    piece: impl Fn(usize) -> T,
) -> (T, bool) {
    let mut longest = (none, false);
    let mut run = none;
    let mut begins_held = count > 0 && is_held(0);
    for end in 1..count {
        if !(is_held(end - 1) && is_held(end)) {
            run = run + piece(end - 1);
        }
        if is_held(end) || end + 1 == count {
            if run > longest.0 {
                longest = (run, begins_held && is_held(end));
            }
            (run, begins_held) = (none, is_held(end));
        }
    }
    longest
}

/// How many kinds of soft parts a solver can tell apart. Its kinds are bits, the first is for all that is rigid, and one
/// stays free.
pub const KINDS: usize = 30;

/// The kind of a soft part.
pub fn kind(soft: usize) -> u32 {
    2 << (soft % KINDS)
}

/// The kinds of the soft parts that a body is wanted to touch. With more parts than kinds two share one. Then one that the body
/// holds counts for both: it starts inside the body and would be shot out.
pub fn kinds_touched(softs: usize, is_held: impl Fn(usize) -> bool, is_wanted: impl Fn(usize) -> bool) -> u32 {
    let (mut touched, mut held) = (0, 0);
    for soft in 0..softs {
        if is_held(soft) {
            held |= kind(soft);
        } else if is_wanted(soft) {
            touched |= kind(soft);
        }
    }
    touched & !held
}

/// The most cells of a solid that bends as a whole.
pub const CELLS: u32 = 48;

/// How many cells of about one length go along each side of a box, if they are not too many. Micrometres.
pub fn cells_of(size: [u32; 3], cell: u32) -> Option<[u32; 3]> {
    // Half a cell or more counts as one.
    let along = |long: u32| if cell == 0 { CELLS + 1 } else { (long / cell + u32::from(long % cell >= cell.div_ceil(2))).max(1) };
    let cells = size.map(along);
    let few = |cells: u32, more: u32| if more > CELLS { CELLS + 1 } else { (cells * more).min(CELLS + 1) };
    (cells.into_iter().fold(1, few) <= CELLS).then_some(cells)
}

/// Divides a box so that a cell is about twice as long as the box is thin, or longer where those would be too many.
pub fn cells(size: [u32; 3]) -> [u32; 3] {
    let (thin, long) = (size.into_iter().fold(u32::MAX, u32::min), size.into_iter().fold(0, u32::max));
    let mut cell = thin.saturating_mul(2).max(long / CELLS);
    loop {
        if let Some(cells) = cells_of(size, cell) {
            return cells;
        }
        cell = longer(cell);
    }
}

/// The length that is tried next.
pub fn longer(cell: u32) -> u32 {
    cell.saturating_add(cell / 10 + 1)
}

/// What a point of a grid weighs along one side, by Simpson's rule: a cell has a point at each end and one half-way, which
/// weighs four times as much as an end. Where cells meet, two ends do. All points along a side weigh six for each cell.
pub fn weighs(at: u32, cells: u32) -> u32 {
    if at % 2 == 1 {
        4
    } else if at == 0 || at == 2 * cells {
        1
    } else {
        2
    }
}

/// The share of a part's size that its pieces may stand off from it, and the least and the most of that in millimetres. It
/// has to be less than the play between things that go into each other.
const OFF: f64 = 0.02;
pub const LEAST_OFF: f64 = 0.1;
pub const MOST_OFF: f64 = 0.6;
/// A part that fills this much of its hull is as good as its hull.
const FULL: f64 = 0.9;

/// How far the pieces of a hollow part may stand off from it, for one that is so long from corner to corner.
pub fn stands_off(long: f64) -> f64 {
    (long * OFF).max(LEAST_OFF).min(MOST_OFF)
}

/// Whether a part has next to nothing hollow. What cannot be told is cut.
pub fn is_full(volume: f64, hull: f64) -> bool {
    volume > 0.0 && volume >= FULL * hull
}

/// Whether the pieces of a hollow part are as close to it as was asked. What cannot be told is not.
pub fn is_close(found: f64, asked: f64) -> bool {
    found <= asked * 1.001
}

/// Seconds. The solver damps by a time, which it multiplies the stiffness with. This one gives a swing the share of critical
/// damping that is asked, for how fast it swings in radians a second. What does not swing needs none.
pub fn damps_for(share: f64, swing: f64) -> f64 {
    let does_swing = swing > 0.0 && swing.is_finite();
    let time = if does_swing { 2.0 * share / swing } else { 0.0 };
    if time >= 0.0 && time.is_finite() { time } else { 0.0 }
}

/// The strain at which a solid gives way, as the solver counts it: only what changes its shape, not its volume. A bar pulled
/// with the stress it yields at has this much of it (`Geo.bar_changes_shape` in `mathlib/RealYield.lean`).
pub fn yields_at(most: f64, young: f64, poisson: f64) -> f64 {
    most / young * (2.0 * (1.0 + poisson) / 3.0)
}
