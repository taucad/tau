//! What is discrete, and so can be proved for every case (`core/proofs/src/analysis_proofs.rs`): how cubes and nodes are
//! numbered, which nodes of two grids belong together, and when a solve ends.

/// Corner `c` of a cube is at `c & 1`, `c >> 1 & 1`, `c >> 2 & 1`.
pub const fn corner(c: usize) -> [u32; 3] {
    [(c & 1) as u32, (c >> 1 & 1) as u32, (c >> 2 & 1) as u32]
}

/// Whether every node of a grid of so many cubes has a number below `u32::MAX`.
pub fn fits(cells: [u32; 3]) -> bool {
    let nodes = cells.iter().try_fold(1u32, |all, n| all.checked_mul(n.checked_add(1)?));
    cells.iter().all(|n| *n > 0) && nodes.is_some()
}

/// The number of a place in a box of `size`: x runs fastest, then y, then z.
pub fn number(size: [u32; 3], at: [u32; 3]) -> u32 {
    at[0] + size[0] * (at[1] + size[1] * at[2])
}

/// The place with that number.
pub fn place(size: [u32; 3], number: u32) -> [u32; 3] {
    [number % size[0], number / size[0] % size[1], number / size[0] / size[1]]
}

/// The nodes of the grid twice as coarse whose mean a node takes. All eight count alike. A node that lies on one of
/// them has it eight times, and one half-way between two has each four times.
pub fn parents(at: [u32; 3]) -> [[u32; 3]; 8] {
    std::array::from_fn(|c| {
        let step = corner(c);
        std::array::from_fn(|x| at[x] / 2 + (at[x] & step[x]))
    })
}

/// The nodes that take something from a coarse node: itself and those around it, `slot` below 27.
pub fn child(coarse: [u32; 3], slot: usize) -> Option<[u32; 3]> {
    let step = [slot % 3, slot / 3 % 3, slot / 9];
    let mut at = [0; 3];
    for x in 0..3 {
        at[x] = (2 * coarse[x] + step[x] as u32).checked_sub(1)?;
    }
    Some(at)
}

/// One over the share that the child in `slot` takes.
pub const fn part(slot: usize) -> u32 {
    let step = [slot % 3, slot / 3 % 3, slot / 9];
    let (mut part, mut x) = (1, 0);
    while x < 3 {
        if step[x] != 1 {
            part *= 2;
        }
        x += 1;
    }
    part
}

/// How often a round of corrections may leave more than half of what was left before it.
pub const PATIENCE: u32 = 3;

/// Where a solve stands after its remainder was worked out afresh in double precision.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct Standing {
    /// What is left of the load.
    pub left: f64,
    /// What was left the time before.
    pub before: f64,
    pub goal: f64,
    /// Rounds that brought little.
    pub slow: u32,
    pub stop: bool,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Next {
    /// One more round, with so many slow ones so far.
    Round(u32),
    Done,
    Stopped,
    NotSettled,
}

/// Whether to go on. Only a remainder in double precision ends a solve well, never the runner's own.
pub fn next(now: Standing) -> Next {
    if now.stop {
        return Next::Stopped;
    }
    if now.left <= now.goal {
        return Next::Done;
    }
    if !now.left.is_finite() {
        return Next::NotSettled;
    }
    let slow = if now.left <= 0.5 * now.before { now.slow } else { now.slow.saturating_add(1) };
    if slow > PATIENCE { Next::NotSettled } else { Next::Round(slow) }
}

/// How often all shapes of a search for modes are made better together before it is given up.
pub const LONGEST_HUNT: u32 = 60;

/// Where a search for the lowest modes stands.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Hunt {
    pub wanted: u32,
    /// How many of the lowest are good, up to the first one that is not.
    pub good: u32,
    /// How often they were made better.
    pub rounds: u32,
    pub stop: bool,
}

/// Whether to go on. The lowest modes come out only all together, so that none is missing between two others.
pub fn hunt(now: Hunt) -> Next {
    if now.stop {
        Next::Stopped
    } else if now.good >= now.wanted {
        Next::Done
    } else if now.rounds >= LONGEST_HUNT {
        Next::NotSettled
    } else {
        Next::Round(now.rounds)
    }
}
