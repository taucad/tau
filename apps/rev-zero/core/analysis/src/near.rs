//! Reads and shares out at any place of a part, not only at its nodes.

use crate::{Fill, Grid, rules};

/// The corners of the cube under a place on the surface, each with its share of what is there. The shares add up to 1.
/// `facing` is the direction outwards; inside a part it can be zero. Where the cube holds nothing, the nearest one round
/// it that does stands in for it.
pub fn near(grid: &Grid, fill: &Fill, at: [f64; 3], facing: [f64; 3]) -> Option<[(u32, f64); 8]> {
    let at: [f64; 3] = std::array::from_fn(|x| (at[x] - grid.origin[x]) / grid.side);
    let here = place_under(grid, at, facing);
    let mut best: Option<(f64, [u32; 3])> = None;
    for slot in 0..27 {
        let step = [slot % 3, slot / 3 % 3, slot / 9].map(|s| [0i64, -1, 1][s]);
        let place: [i64; 3] = std::array::from_fn(|x| i64::from(here[x]) + step[x]);
        if (0..3).any(|x| place[x] < 0 || place[x] >= i64::from(grid.cells[x])) {
            continue;
        }
        let place = place.map(|p| p as u32);
        // The place's own cube comes first, however near the next one is.
        let far = if slot == 0 { -1.0 } else { (0..3).map(|x| (at[x] - f64::from(place[x]) - 0.5).powi(2)).sum() };
        if best.is_none_or(|(least, _)| far < least) && fill.of(grid.cube(place)) > 0.0 {
            best = Some((far, place));
        }
        if slot == 0 && best.is_some() {
            break;
        }
    }
    let (_, place) = best?;
    let within: [f64; 3] = std::array::from_fn(|x| (at[x] - f64::from(place[x])).clamp(0.0, 1.0));
    let corners = grid.corners(grid.cube(place));
    Some(std::array::from_fn(|c| {
        let step = rules::corner(c);
        (corners[c], (0..3).map(|x| if step[x] == 1 { within[x] } else { 1.0 - within[x] }).product())
    }))
}

/// The number of the cube just under a place on the surface, whether it holds something or not.
pub fn under(grid: &Grid, at: [f64; 3], facing: [f64; 3]) -> u32 {
    grid.cube(place_under(grid, std::array::from_fn(|x| (at[x] - grid.origin[x]) / grid.side), facing))
}

/// A face that lies on the grid belongs to the cubes of the part.
fn place_under(grid: &Grid, at: [f64; 3], facing: [f64; 3]) -> [u32; 3] {
    std::array::from_fn(|x| ((at[x] - 1e-6 * facing[x]).max(0.0) as u32).min(grid.cells[x] - 1))
}
