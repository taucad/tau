//! Which links of a flow belong to which cube, and whether the engine's lists can be trusted with that.
//!
//! It has no dependencies, so that the prover reads it. `App/Analysis/Metal/Flow.metal` goes through the links of a cube from
//! the first one on, for as long as they name the cube.

/// In the list of first links: a cube that is solid, and one that no link belongs to. As in Flow.h.
pub const SOLID: u32 = u32::MAX - 1;
pub const PLAIN: u32 = u32::MAX;

/// Row `r` of cubes, `width` long, has the links from `rows[r]` up to `rows[r + 1]`, and `at` says how far along the row the
/// cube of each is. They have to come in that order.
pub fn rows_fit(rows: &[u32], width: usize, at: &[u32]) -> bool {
    let mut next = 0;
    for ends in rows.windows(2) {
        let (from, to) = (ends[0] as usize, ends[1] as usize);
        if from != next || to < from || to > at.len() {
            return false;
        }
        for n in from..to {
            if at[n] as usize >= width || (n > from && at[n] < at[n - 1]) {
                return false;
            }
        }
        next = to;
    }
    rows.len() > 1 && next == at.len()
}

/// Writes into `first` the first link of each cube that has one and is not solid, and into `cubes` the cube of each link.
/// `cubes` has one place more than there are links, for no cube at the end. The lists have passed [`rows_fit`].
pub fn share_out(rows: &[u32], width: usize, at: &[u32], first: &mut [u32], cubes: &mut [u32]) {
    for (row, ends) in rows.windows(2).enumerate() {
        for n in ends[0]..ends[1] {
            let cube = row * width + at[n as usize] as usize;
            if first[cube] == PLAIN {
                first[cube] = n;
            }
            cubes[n as usize] = cube as u32;
        }
    }
    cubes[at.len()] = PLAIN;
}

/// Whether a flow that was worked out elsewhere is to be believed: none of these shares, the push that the stream did not
/// lose and the mass that went missing, is above 2%.
pub fn adds_up(unaccounted: &[f64]) -> bool {
    unaccounted.iter().all(|share| -0.02 <= *share && *share <= 0.02)
}
