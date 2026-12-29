//! Fills a shape with tetrahedra.
//!
//! The solver bends a soft solid through a coarse grid of its own over the box around it and looks up which part of that
//! box is filled, so these only have to fill the shape well; their own proportions do not matter.

use std::collections::HashMap;

use super::rules::{Corner, Side, inside};
use super::space::{P, bounds, cross, dot, mix, sub};
use super::surface::Surface;
use super::{Shape, Unfit};
use crate::kernel::Stop;

/// More points than this take longer to collide than anybody waits.
const MOST: usize = 200_000;
/// The share of the volume that a grid may miss.
const OFF: f64 = 0.03;
/// A point of the grid this near to the surface, in spacings, moves onto it.
const NEAR: f64 = 0.3;

#[derive(Clone, Debug, PartialEq)]
pub struct Solid {
    pub points: Vec<P>,
    /// The last three go anticlockwise when seen from the first.
    pub tetrahedra: Vec<[u32; 4]>,
    /// What they hold, in cubic millimetres.
    pub volume: f64,
}

/// Tetrahedra that hold the volume of the shape but for a share of [`OFF`]. Where round walls are too thin for the
/// spacing that was asked for, the grid is finer.
pub fn solid(shape: &Shape, spacing: f64, stop: &Stop) -> Result<Solid, Unfit> {
    shape.check()?;
    let surface = Surface::new(&shape.points, &shape.triangles);
    let volume = shape.volume();
    let mut spacing = if spacing.is_finite() { spacing.max(1e-3) } else { return Err(Unfit::TooCoarse) };
    loop {
        match fill(shape, &surface, spacing, stop) {
            Ok(made) if (made.volume - volume).abs() <= OFF * volume => return Ok(made),
            Ok(_) | Err(Unfit::TooCoarse) => spacing *= 0.7,
            Err(reason) => return Err(reason),
        }
    }
}

fn fill(shape: &Shape, surface: &Surface, spacing: f64, stop: &Stop) -> Result<Solid, Unfit> {
    let lines: [Vec<f64>; 3] = std::array::from_fn(|axis| lines(shape, axis, spacing));
    let [across, deep, high] = [lines[0].len(), lines[1].len(), lines[2].len()];
    if across.saturating_mul(deep).saturating_mul(high) > 4 * MOST {
        return Err(Unfit::TooFine);
    }
    let name = |at: [usize; 3]| (at[0] + across * (at[1] + deep * at[2])) as u32;
    let mut places = Vec::with_capacity(across * deep * high);
    let mut sides = Vec::with_capacity(places.capacity());
    for k in 0..high {
        stop.check()?;
        for j in 0..deep {
            for i in 0..across {
                let p = [lines[0][i], lines[1][j], lines[2][k]];
                // How far the next line is, the shortest way.
                let gap = [(i, 0), (j, 1), (k, 2)]
                    .into_iter()
                    .flat_map(|(at, axis)| {
                        let line = &lines[axis];
                        [at.checked_sub(1).map(|b| line[at] - line[b]), line.get(at + 1).map(|n| n - line[at])]
                    })
                    .flatten()
                    .fold(f64::INFINITY, f64::min);
                match surface.nearest(p, NEAR * gap) {
                    Some(near) => {
                        places.push(near.at);
                        sides.push(Side::On);
                    }
                    None => {
                        places.push(p);
                        sides.push(if surface.holds(p) { Side::Inside } else { Side::Outside });
                    }
                }
            }
        }
    }
    let mut made = Solid { points: Vec::new(), tetrahedra: Vec::new(), volume: 0.0 };
    let mut known: HashMap<Corner, u32> = HashMap::new();
    for k in 1..high {
        stop.check()?;
        for j in 1..deep {
            for i in 1..across {
                let low = [i - 1, j - 1, k - 1];
                // Six tetrahedra along one diagonal of the box, one for every order to go through the axes. The
                // diagonal runs the same way in all boxes, so neighbours fit.
                for order in [[0, 1, 2], [0, 2, 1], [1, 0, 2], [1, 2, 0], [2, 0, 1], [2, 1, 0]] {
                    let mut at = low;
                    let mut corners = [name(low); 4];
                    for (step, axis) in order.into_iter().enumerate() {
                        at[axis] += 1;
                        corners[step + 1] = name(at);
                    }
                    let corners = corners.map(|corner| (corner, sides[corner as usize]));
                    if corners.iter().all(|(_, side)| *side == Side::On) && !surface.holds(middle(&corners, &places)) {
                        continue;
                    }
                    for tetrahedron in inside(all_on(corners)).into_iter().flatten() {
                        let spots = tetrahedron.map(|corner| place(corner, &places, surface));
                        let [a, b, c, d] = spots;
                        let six = dot(sub(b, a), cross(sub(c, a), sub(d, a)));
                        if six.abs() < 1e-9 {
                            continue;
                        }
                        made.volume += six.abs() / 6.0;
                        let mut ids: [u32; 4] = std::array::from_fn(|i| {
                            *known.entry(tetrahedron[i]).or_insert_with(|| {
                                made.points.push(spots[i]);
                                made.points.len() as u32 - 1
                            })
                        });
                        if six < 0.0 {
                            ids.swap(2, 3);
                        }
                        made.tetrahedra.push(ids);
                    }
                }
                if made.points.len() > MOST {
                    return Err(Unfit::TooFine);
                }
            }
        }
    }
    if made.tetrahedra.is_empty() { Err(Unfit::TooCoarse) } else { Ok(made) }
}

fn middle(corners: &[(u32, Side); 4], places: &[P]) -> P {
    std::array::from_fn(|axis| corners.iter().map(|(corner, _)| places[*corner as usize][axis]).sum::<f64>() / 4.0)
}

/// One with every corner on the surface was asked about above, and is inside.
fn all_on(corners: [(u32, Side); 4]) -> [(u32, Side); 4] {
    if corners.iter().all(|(_, side)| *side == Side::On) { corners.map(|(id, _)| (id, Side::Inside)) } else { corners }
}

/// The surface crosses this edge somewhere. The first crossing from inside is looked for along it.
fn place(corner: Corner, places: &[P], surface: &Surface) -> P {
    match corner {
        Corner::Old(at) => places[at as usize],
        Corner::Between(within, without) => {
            let (from, to) = (places[within as usize], places[without as usize]);
            let mut share = 1.0_f64;
            surface.crossings(from, sub(to, from), |far, _, leaves| {
                if leaves {
                    share = share.min(far);
                }
            });
            mix(from, to, share)
        }
    }
}

/// Where the grid's planes across one axis are: at the ends, along every large flat side, and evenly between those. A
/// wall is then as thick as it is, however coarse the rest.
fn lines(shape: &Shape, axis: usize, spacing: f64) -> Vec<f64> {
    let (low, high) = bounds(&shape.points);
    let whole = {
        let size = sub(high, low);
        (size[0] * size[1] * size[2] / size[axis].max(f64::MIN_POSITIVE)).max(f64::MIN_POSITIVE)
    };
    let mut flats: Vec<(f64, f64)> = shape
        .triangles
        .iter()
        .filter_map(|t| {
            let [a, b, c] = t.map(|i| shape.points[i as usize]);
            let area = cross(sub(b, a), sub(c, a));
            let level = a[axis].min(b[axis]).min(c[axis]);
            let is_flat = a[axis].max(b[axis]).max(c[axis]) - level < 1e-4;
            is_flat.then(|| (level, area[axis].abs() / 2.0))
        })
        .collect();
    flats.sort_by(|a, b| a.0.total_cmp(&b.0));
    let mut stops = vec![low[axis]];
    for group in flats.chunk_by(|a, b| b.0 - a.0 < 1e-4) {
        let area: f64 = group.iter().map(|(_, area)| area).sum();
        let last = stops.last().copied().unwrap_or(low[axis]);
        // Two that are very near would make boxes as thin as paper.
        if area > 0.02 * whole && group[0].0 - last > 0.05 * spacing && high[axis] - group[0].0 > 0.05 * spacing {
            stops.push(group[0].0);
        }
    }
    stops.push(high[axis]);
    let mut lines = vec![low[axis]];
    for pair in stops.windows(2) {
        let count = ((pair[1] - pair[0]) / spacing).ceil().max(1.0) as usize;
        lines.extend((1..=count).map(|i| pair[0] + (pair[1] - pair[0]) * i as f64 / count as f64));
    }
    lines
}
