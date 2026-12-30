//! Fills a shape with tetrahedra.
//!
//! The solver bends most soft solids through a coarse grid of its own over the box around them and looks up which part of
//! that box is filled. Then these only have to fill the shape well, and their own proportions do not matter. A solid that
//! takes dents moves by the points themselves, so it asks for pieces that can flow ([`Cut::Crossed`]).

use std::collections::HashMap;

use super::rules::{CROSSED, Corner, Side, crossed, inside, number};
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

/// How the boxes of the grid are cut.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
pub enum Cut {
    /// Six pieces along one diagonal. They are few, and too stiff to flow.
    Along,
    /// Twenty-four around a point in the middle, which can flow without changing their volume.
    Crossed,
}

impl Cut {
    /// Crossed boxes have five points each where others have one, so they are wider for points as far apart.
    fn box_width(self) -> f64 {
        match self {
            Self::Along => 1.0,
            Self::Crossed => 5.0_f64.cbrt(),
        }
    }
}

#[derive(Clone, Debug, PartialEq)]
pub struct Solid {
    pub points: Vec<P>,
    /// The last three go anticlockwise when seen from the first.
    pub tetrahedra: Vec<[u32; 4]>,
    /// What they hold, in cubic millimetres.
    pub volume: f64,
    /// How many were turned over when points moved to the surface, so that they lie over others. A crossed cut has none.
    pub turned: usize,
}

/// Tetrahedra that hold the volume of the shape but for a share of [`OFF`]. Where round walls are too thin for the
/// spacing that was asked for, the grid is finer.
pub fn solid(shape: &Shape, spacing: f64, cut: Cut, stop: &Stop) -> Result<Solid, Unfit> {
    shape.check()?;
    let surface = Surface::new(&shape.points, &shape.triangles);
    let volume = shape.volume();
    let mut spacing = if spacing.is_finite() { cut.box_width() * spacing.max(1e-3) } else { return Err(Unfit::TooCoarse) };
    loop {
        match fill(shape, &surface, spacing, cut, stop) {
            Ok(made) if (made.volume - volume).abs() <= OFF * volume && (cut == Cut::Along || made.turned == 0) => return Ok(made),
            Ok(_) | Err(Unfit::TooCoarse) => spacing *= 0.7,
            Err(reason) => return Err(reason),
        }
    }
}

fn fill(shape: &Shape, surface: &Surface, spacing: f64, cut: Cut, stop: &Stop) -> Result<Solid, Unfit> {
    let lines: [Vec<f64>; 3] = std::array::from_fn(|axis| lines(shape, axis, spacing));
    let count = [0, 1, 2].map(|axis| lines[axis].len());
    let each = if cut == Cut::Crossed { 5 } else { 1 };
    if count.into_iter().fold(each, usize::saturating_mul) > 4 * MOST {
        return Err(Unfit::TooFine);
    }
    let corner = |at: [usize; 3]| number(count, at, [0; 3]);
    let settle = |p: P, gap: f64| match surface.nearest(p, NEAR * gap) {
        Some(near) => (near.at, Side::On),
        None => (p, if surface.holds(p) { Side::Inside } else { Side::Outside }),
    };
    // Points in the middles stand half as far from each other.
    let share = if cut == Cut::Crossed { 0.5 } else { 1.0 };
    let mut spots = Vec::with_capacity(count.iter().product());
    for k in 0..count[2] {
        stop.check()?;
        for j in 0..count[1] {
            for i in 0..count[0] {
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
                spots.push(settle(p, share * gap));
            }
        }
    }
    if cut == Cut::Crossed {
        let corners = spots.len();
        spots.resize(each * corners, ([0.0; 3], Side::Outside));
        for k in 1..count[2] {
            stop.check()?;
            for j in 1..count[1] {
                for i in 1..count[0] {
                    let low = [i - 1, j - 1, k - 1];
                    let gap = (0..3).map(|axis| lines[axis][low[axis] + 1] - lines[axis][low[axis]]).fold(f64::INFINITY, f64::min);
                    for spot in (0..CROSSED).step_by(4).map(|piece| crossed(piece)[1]).chain([[1; 3]]) {
                        let middle = std::array::from_fn(|axis| {
                            let line = &lines[axis][low[axis]..=low[axis] + 1];
                            line[0] + (line[1] - line[0]) * f64::from(spot[axis]) / 2.0
                        });
                        spots[number(count, low, spot)] = settle(middle, share * gap);
                    }
                }
            }
        }
    }
    let mut made = Solid { points: Vec::new(), tetrahedra: Vec::new(), volume: 0.0, turned: 0 };
    let mut known: HashMap<Corner, u32> = HashMap::new();
    let mut add = |ids: [usize; 4]| -> Result<(), Unfit> {
        let corners = ids.map(|id| (id as u32, spots[id].1));
        if corners.iter().all(|(_, side)| *side == Side::On) && !surface.holds(middle(&corners, &spots)) {
            return Ok(());
        }
        for tetrahedron in inside(all_on(corners)).into_iter().flatten() {
            let places = tetrahedron.map(|corner| place(corner, &spots, surface));
            let six = six_volumes(places);
            if six.abs() < 1e-9 {
                continue;
            }
            made.volume += six.abs() / 6.0;
            // A piece that is cut may come in any order, so only whole ones say whether they were turned over.
            let is_whole = tetrahedron.iter().all(|corner| matches!(corner, Corner::Old(_)));
            made.turned += usize::from(is_whole && six * six_volumes(tetrahedron.map(|corner| first(corner, &lines, count))) < 0.0);
            let mut ids: [u32; 4] = std::array::from_fn(|i| {
                *known.entry(tetrahedron[i]).or_insert_with(|| {
                    made.points.push(places[i]);
                    made.points.len() as u32 - 1
                })
            });
            if six < 0.0 {
                ids.swap(2, 3);
            }
            made.tetrahedra.push(ids);
        }
        if made.points.len() > MOST { Err(Unfit::TooFine) } else { Ok(()) }
    };
    for k in 1..count[2] {
        stop.check()?;
        for j in 1..count[1] {
            for i in 1..count[0] {
                let low = [i - 1, j - 1, k - 1];
                match cut {
                    Cut::Crossed => (0..CROSSED).try_for_each(|piece| add(crossed(piece).map(|spot| number(count, low, spot))))?,
                    // One for every order to go through the axes. The diagonal runs the same way in all boxes, so
                    // neighbours fit.
                    Cut::Along => {
                        for order in [[0, 1, 2], [0, 2, 1], [1, 0, 2], [1, 2, 0], [2, 0, 1], [2, 1, 0]] {
                            let mut at = low;
                            let mut corners = [corner(low); 4];
                            for (step, axis) in order.into_iter().enumerate() {
                                at[axis] += 1;
                                corners[step + 1] = corner(at);
                            }
                            add(corners)?;
                        }
                    }
                }
            }
        }
    }
    if made.tetrahedra.is_empty() { Err(Unfit::TooCoarse) } else { Ok(made) }
}

fn six_volumes([a, b, c, d]: [P; 4]) -> f64 {
    dot(sub(b, a), cross(sub(c, a), sub(d, a)))
}

/// Where a point of the grid was before it moved to the surface.
fn first(corner: Corner, lines: &[Vec<f64>; 3], count: [usize; 3]) -> P {
    let (Corner::Old(id) | Corner::Between(id, _)) = corner;
    let all: usize = count.iter().product();
    let (range, at) = (id as usize / all, id as usize % all);
    let at = [at % count[0], at / count[0] % count[1], at / count[0] / count[1]];
    std::array::from_fn(|axis| {
        let line = &lines[axis];
        let is_half = range == 1 || (range > 1 && range - 2 != axis);
        if is_half { (line[at[axis]] + line[at[axis] + 1]) / 2.0 } else { line[at[axis]] }
    })
}

fn middle(corners: &[(u32, Side); 4], spots: &[(P, Side)]) -> P {
    std::array::from_fn(|axis| corners.iter().map(|(corner, _)| spots[*corner as usize].0[axis]).sum::<f64>() / 4.0)
}

/// One with every corner on the surface was asked about above, and is inside.
fn all_on(corners: [(u32, Side); 4]) -> [(u32, Side); 4] {
    if corners.iter().all(|(_, side)| *side == Side::On) { corners.map(|(id, _)| (id, Side::Inside)) } else { corners }
}

/// The surface crosses this edge somewhere. The first crossing from inside is looked for along it.
fn place(corner: Corner, spots: &[(P, Side)], surface: &Surface) -> P {
    match corner {
        Corner::Old(at) => spots[at as usize].0,
        Corner::Between(within, without) => {
            let (from, to) = (spots[within as usize].0, spots[without as usize].0);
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
