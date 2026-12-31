//! Finds an older relative for an object that has none by its path, such as a new file made from another one.

use crate::ObjectId;
use rayon::prelude::*;
use std::collections::HashMap;

const FEATURES: usize = 6;
/// Shorter objects gain nothing, and longer ones cost more time than their bytes are worth.
const SIZES: std::ops::Range<usize> = 128..16 << 20;

type Sketch = [u32; FEATURES];

/// A few numbers that two contents share when much of their text is the same: the largest values that several hashes
/// take over the same sample of places. The chance that one is equal is the part of the sample both have.
fn sketch(data: &[u8]) -> Sketch {
    const MIX: [u64; FEATURES] = [
        0x9e37_79b9_7f4a_7c15,
        0xc2b2_ae3d_27d4_eb4f,
        0x1656_67b1_9e37_79f9,
        0xd6e8_feb8_6659_fd93,
        0xa076_1d64_78bd_642f,
        0xe703_7ed1_a0b4_28db,
    ];
    let mut best = [0; FEATURES];
    let mut rolling = 0u64;
    for &byte in data {
        // The low 32 bits depend on the last 32 bytes, so a shared stretch gives the same values wherever it stands.
        rolling = (rolling << 1).wrapping_add((u64::from(byte) + 1).wrapping_mul(MIX[0]) >> 32);
        if rolling & 0x3c00_0000 == 0 {
            let value = rolling & 0xffff_ffff;
            for (best, mix) in best.iter_mut().zip(MIX) {
                *best = (*best).max((value.wrapping_mul(mix) >> 32) as u32);
            }
        }
    }
    best
}

/// For each item that wants one, an earlier item that shares the most with it. Items are a name, a content that may be
/// compared, and whether a relative is wanted.
pub(super) fn find(items: &[(ObjectId, Option<&[u8]>, bool)]) -> Vec<Option<usize>> {
    let bytes = |wanted: bool| -> usize {
        items.iter().filter(|(.., wants)| *wants || !wanted).filter_map(|(_, data, _)| *data).map(<[u8]>::len).sum()
    };
    // Every item has to be read to be compared with. That must be worth it to the ones that want a relative.
    let wanted = bytes(true);
    if wanted == 0 || wanted < bytes(false) / 8 {
        return vec![None; items.len()];
    }
    let sketches: Vec<Option<Sketch>> =
        items.par_iter().map(|(_, data, _)| data.filter(|data| SIZES.contains(&data.len())).map(sketch)).collect();
    let mut last: HashMap<(usize, u32), usize> = HashMap::new();
    let mut found = Vec::with_capacity(items.len());
    for (at, sketch) in sketches.iter().enumerate() {
        let Some(sketch) = sketch else {
            found.push(None);
            continue;
        };
        let mut votes = [(usize::MAX, 0); FEATURES];
        for (place, &feature) in sketch.iter().enumerate() {
            // Zero means that no place was sampled.
            let Some(other) = last.insert((place, feature), at).filter(|_| feature != 0) else { continue };
            if let Some(vote) = votes.iter_mut().find(|(item, count)| *item == other || *count == 0) {
                *vote = (other, vote.1 + 1);
            }
        }
        let (other, count) = votes.into_iter().max_by_key(|&(_, count)| count).unwrap_or((0, 0));
        found.push(if items[at].2 && count > 0 { Some(other) } else { None });
    }
    found
}
