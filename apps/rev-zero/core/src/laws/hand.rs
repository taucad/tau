//! What a hand finds out about a model before a solver is asked: which frames it can move, and whether a measure is at an
//! end. `CanMove` and `AtEnd` in `specs/physics/Words.lean` say what the two mean, `joined_is_still` and `at_end_stops` what
//! follows from them, and `core/proofs` that this is them.
//!
//! What it takes hold of is a point of a region, whatever the region is, and the law of the hold is `hold` there.

use std::collections::BTreeMap;

use super::model::{Model, STILL};
use super::part::{Part, Prim, Shape};

/// Whether these ways are all six in which one frame sits in another.
pub fn is_joined(ways: &[u8]) -> bool {
    ways.iter().filter(|way| **way < 6).fold(0, |all, way| all | 1u8 << way) == 0b11_1111
}

/// Goes on from what stands still to all that is joined to it without any play. Every pair is joined.
pub fn spread(stands: &mut [bool], joined: &[[usize; 2]]) {
    // Each round but the last finds at least one more.
    for _ in 0..joined.len() {
        let mut has_grown = false;
        for &[a, b] in joined {
            if stands[a] != stands[b] {
                (stands[a], stands[b], has_grown) = (true, true, true);
            }
        }
        if !has_grown {
            return;
        }
    }
}

/// The ways in which a part says for itself how two frames sit in each other, for as long as the model runs. What can let go
/// says nothing here: a hand may be what tears it off.
pub fn says(part: &Part) -> bool {
    let is_always = part.most.is_none() && part.group.is_none() && part.begins.is_none() && part.ends.is_none();
    is_always
        && match &part.shape {
            Shape::Bounds { lo: Some(lo), hi: Some(hi) } => lo == hi,
            Shape::Sets(_) => true,
            _ => false,
        }
}

/// For each frame, whether a hand can move it. One that is joined in all six ways to a frame that stands still, or goes as
/// something else says, cannot be. What only several parts together keep from moving is not looked through: a hand may pull
/// at it, and nothing comes of it.
pub fn can_move(model: &Model) -> Vec<bool> {
    let mut ways: BTreeMap<[u32; 2], Vec<u8>> = BTreeMap::new();
    for part in model.parts.iter().filter(|part| says(part)) {
        for prim in part.measures.iter().filter_map(|measure| measure.as_prim()) {
            if let Prim::Apart { a, b, way } = prim {
                ways.entry([a, b]).or_default().push(way);
            }
        }
    }
    let locked = ways.into_iter().filter(|(_, ways)| is_joined(ways)).map(|(pair, _)| pair);
    let within = model.frames.iter().enumerate().skip(1).filter(|(_, frame)| !frame.is_loose).map(|(own, frame)| [frame.within, own as u32]);
    let joined: Vec<[usize; 2]> = locked.chain(within).map(|pair| pair.map(|frame| frame as usize)).collect();
    let mut stands = vec![false; model.frames.len()];
    if let Some(still) = stands.get_mut(STILL as usize) {
        *still = true;
    }
    spread(&mut stands, &joined);
    stands.into_iter().map(|stands| !stands).collect()
}

/// Whether a value is at an end of its range, with all three as whole numbers. A solver lets it a little way through or
/// stops it a little before, so `near` counts as there, and four times that as gone again: what trembles at an end is there
/// once. `was` says whether it was there before.
pub fn at_end(value: i64, [lo, hi]: [i64; 2], near: i64, was: bool) -> bool {
    let near = if was { near.saturating_mul(4) } else { near };
    value <= lo.saturating_add(near) || value >= hi.saturating_sub(near)
}
