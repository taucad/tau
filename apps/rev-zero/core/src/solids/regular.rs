//! Lays a regular grid on a thin surface.
//!
//! The solver bends a sheet rightly only when its triangles come from squares that are all halved the same way, so that
//! every inner point has six neighbours: a plate of uneven triangles is a third too stiff, however fine they are. So a
//! grid of boxes is laid around the surface. Every line of the grid that goes through the surface gives a square between
//! the four boxes around it, and every box one point, on the outline or a fold of the surface when that is in the box.

use std::collections::HashMap;

use super::Unfit;
use super::even::Mesh;
use super::space::{P, add, bounds, cross, dot, length, mix, scale, sub, unit};
use super::surface::Surface;
use crate::kernel::Stop;

/// More boxes than this take longer than anybody waits.
const MOST: usize = 2_000_000;
const SETTLINGS: usize = 8;

/// The same surface as squares about `spacing` wide along the axes `along`, each cut in two.
pub fn regular(mesh: &Mesh, along: &[P; 3], spacing: f64, stop: &Stop) -> Result<Mesh, Unfit> {
    let mesh = Mesh { points: mesh.points.iter().map(|p| along.map(|axis| dot(axis, *p))).collect(), triangles: mesh.triangles.clone() };
    // The points are to be in the middle of the boxes.
    let middles: [Vec<f64>; 3] = std::array::from_fn(|axis| levels(&mesh, axis, spacing));
    let lines = middles.clone().map(|middles| {
        // A flat sheet has one level across it, and so no step there.
        let step = |i: usize| middles.get(i.wrapping_add(1)).zip(middles.get(i)).map_or(spacing, |(b, a)| b - a);
        let (first, last) = (middles[0], middles[middles.len() - 1]);
        let mut lines = vec![first - step(0) / 2.0];
        lines.extend(middles.windows(2).map(|pair| (pair[0] + pair[1]) / 2.0));
        lines.push(last + step(middles.len().wrapping_sub(2)) / 2.0);
        lines
    });
    let count = middles.clone().map(|middles| middles.len());
    if count[0].saturating_mul(count[1]).saturating_mul(count[2]) > MOST {
        return Err(Unfit::TooFine);
    }
    let surface = Surface::new(&mesh.points, &mesh.triangles);
    let name = |at: [usize; 3]| at[0] + count[0] * (at[1] + count[1] * at[2]);
    // Of every box: where the grid's lines cross the surface on its edges.
    let mut boxes: HashMap<usize, (P, f64)> = HashMap::new();
    let mut squares: Vec<([usize; 4], bool)> = Vec::new();
    for axis in 0..3 {
        stop.check()?;
        let (u, v) = ((axis + 1) % 3, (axis + 2) % 3);
        for i in 1..count[u] {
            for j in 1..count[v] {
                let mut from = [0.0; 3];
                (from[axis], from[u], from[v]) = (lines[axis][0], lines[u][i], lines[v][j]);
                let mut way = [0.0; 3];
                way[axis] = 1.0;
                let mut met: Vec<(f64, bool)> = Vec::new();
                surface.crossings(from, way, |far, _, leaves| met.push((from[axis] + far, leaves)));
                met.sort_by(|a, b| a.0.total_cmp(&b.0));
                // Two faces that share the edge a line goes through.
                met.dedup_by(|a, b| a.1 == b.1 && (a.0 - b.0).abs() < 1e-6 * spacing);
                for (place, leaves) in met {
                    let k = lines[axis].partition_point(|line| *line <= place).clamp(1, count[axis]) - 1;
                    let mut spot = from;
                    spot[axis] = place;
                    let around = [(i - 1, j - 1), (i, j - 1), (i, j), (i - 1, j)].map(|(a, b)| {
                        let mut at = [0; 3];
                        (at[axis], at[u], at[v]) = (k, a, b);
                        name(at)
                    });
                    for one in around {
                        let sum = boxes.entry(one).or_insert(([0.0; 3], 0.0));
                        *sum = (add(sum.0, spot), sum.1 + 1.0);
                    }
                    squares.push((around, leaves));
                }
            }
        }
    }
    if squares.is_empty() {
        return Err(Unfit::TooCoarse);
    }
    let folds = Folds::new(&mesh);
    let mut names: Vec<usize> = boxes.keys().copied().collect();
    names.sort_unstable();
    let places: HashMap<usize, u32> = names.iter().enumerate().map(|(i, name)| (*name, i as u32)).collect();
    let point = |name: &usize| {
        let at = [name % count[0], name / count[0] % count[1], name / count[0] / count[1]];
        let low = std::array::from_fn(|axis| lines[axis][at[axis]]);
        let high = std::array::from_fn(|axis| lines[axis][at[axis] + 1]);
        let (sum, share) = boxes[name];
        let middle = scale(sum, 1.0 / share);
        folds.inside(low, high).unwrap_or_else(|| surface.nearest(middle, f64::INFINITY).map_or(middle, |near| near.at))
    };
    let points: Vec<P> = names.iter().map(point).collect();
    let mut made = Mesh { points, triangles: Vec::with_capacity(squares.len() * 2) };
    for (around, leaves) in squares {
        let [a, b, c, d] = around.map(|name| places[&name]);
        // Always from the lowest box to the highest.
        for t in [[a, b, c], [a, c, d]] {
            let t = if leaves { t } else { [t[0], t[2], t[1]] };
            if length(made.cross(&t)) > 1e-6 * spacing * spacing {
                made.triangles.push(t);
            }
        }
    }
    // Two layers in one box give edges with more than two triangles, and a finer grid tells the layers apart. Only at a
    // bridge narrower than a box it is a few, and there the largest two are enough, unless that takes something off.
    let before = made.triangles.len();
    while made.open_up() {}
    if before - made.triangles.len() > before / 200 || made.count() != mesh.count() {
        return Err(Unfit::TooCoarse);
    }
    // Where a round part only just comes into a box, its point is close to the next.
    let is_corner = |p: &P| folds.corners.iter().any(|corner| length(sub(*corner, *p)) < 1e-9);
    let fixed = (0..made.points.len() as u32).filter(|v| is_corner(&made.points[*v as usize])).collect();
    made.settle(&surface, &folds.lines, &fixed, 0.05 * spacing, SETTLINGS);
    let back = |p: &P| (0..3).fold([0.0; 3], |sum, i| add(sum, scale(along[i], p[i])));
    made.points = made.points.iter().map(back).collect();
    Ok(made.tidied())
}

/// The axes that most of the surface runs along: across its largest flat side, and along the longest edge of that.
pub fn axes(surface: &Surface) -> [P; 3] {
    let own = [[1.0, 0.0, 0.0], [0.0, 1.0, 0.0], [0.0, 0.0, 1.0]];
    let whole: f64 = surface.faces().iter().map(|face| face.area()).sum();
    let Some(face) = surface.faces().iter().max_by(|a, b| a.area().total_cmp(&b.area())) else { return own };
    if face.area() < 0.05 * whole {
        return own;
    }
    let count = face.corners.len();
    let side = |i: usize| sub(face.corners[(i + 1) % count], face.corners[i]);
    let long = (0..count).map(side).max_by(|a, b| length(*a).total_cmp(&length(*b))).unwrap_or(own[0]);
    let is_own = |way: P| own.iter().any(|axis| dot(*axis, way).abs() > 0.999_999);
    // A disc has no long side.
    if is_own(face.normal) && (is_own(unit(long)) || length(long) < 0.2 * face.area().sqrt()) {
        return own;
    }
    let first = unit(long);
    [first, unit(cross(face.normal, first)), face.normal]
}

/// Where the points go across one axis: at both ends, on every large flat side, and evenly between.
fn levels(mesh: &Mesh, axis: usize, spacing: f64) -> Vec<f64> {
    let (low, high) = bounds(&mesh.points);
    let mut flats: Vec<(f64, f64)> = mesh
        .triangles
        .iter()
        .filter_map(|t| {
            let across = mesh.cross(t);
            let level = t.iter().map(|v| mesh.points[*v as usize][axis]).sum::<f64>() / 3.0;
            (unit(across)[axis].abs() > 0.9999).then(|| (level, length(across) / 2.0))
        })
        .collect();
    flats.sort_by(|a, b| a.0.total_cmp(&b.0));
    let mut stops = vec![low[axis]];
    for group in flats.chunk_by(|a, b| b.0 - a.0 < 0.01 * spacing) {
        let area: f64 = group.iter().map(|(_, area)| area).sum();
        let level = group.iter().map(|(level, area)| level * area).sum::<f64>() / area;
        let last = stops.last().copied().unwrap_or(low[axis]);
        if area > 4.0 * spacing * spacing && level - last > 0.5 * spacing && high[axis] - level > 0.5 * spacing {
            stops.push(level);
        }
    }
    if high[axis] - low[axis] > 0.01 * spacing {
        stops.push(high[axis]);
    }
    let mut levels = vec![stops[0]];
    for pair in stops.windows(2) {
        let count = ((pair[1] - pair[0]) / spacing).round().max(1.0) as usize;
        levels.extend((1..=count).map(|i| pair[0] + (pair[1] - pair[0]) * i as f64 / count as f64));
    }
    levels
}

/// The outline of a surface and its folds.
struct Folds {
    lines: Vec<(P, P)>,
    corners: Vec<P>,
}

impl Folds {
    fn new(mesh: &Mesh) -> Self {
        let creases = mesh.creases();
        let mut order: Vec<_> = creases.iter().copied().collect();
        order.sort_unstable();
        let at = |v: u32| mesh.points[v as usize];
        Self { lines: order.into_iter().map(|(a, b)| (at(a), at(b))).collect(), corners: mesh.corners(&creases).into_iter().map(at).collect() }
    }

    /// Where the point of a box belongs: at a corner in it, or in the middle of the lines through it.
    fn inside(&self, low: P, high: P) -> Option<P> {
        let is_in = |p: &&P| (0..3).all(|i| p[i] >= low[i] && p[i] <= high[i]);
        let middle = mix(low, high, 0.5);
        let from_middle = |p: P| length(sub(p, middle));
        if let Some(corner) = self.corners.iter().filter(is_in).min_by(|a, b| from_middle(**a).total_cmp(&from_middle(**b))) {
            return Some(*corner);
        }
        let mut sum = ([0.0; 3], 0.0);
        for (a, b) in &self.lines {
            let way = sub(*b, *a);
            let (mut from, mut to) = (0.0_f64, 1.0_f64);
            for i in 0..3 {
                if way[i].abs() < 1e-12 {
                    if a[i] < low[i] || a[i] > high[i] {
                        to = -1.0;
                    }
                } else {
                    let (one, other) = ((low[i] - a[i]) / way[i], (high[i] - a[i]) / way[i]);
                    (from, to) = (from.max(one.min(other)), to.min(one.max(other)));
                }
            }
            if to > from {
                let long = (to - from) * length(way);
                sum = (add(sum.0, scale(mix(*a, *b, (from + to) / 2.0), long)), sum.1 + long);
            }
        }
        (sum.1 > 0.0).then(|| {
            // On a round line the middle is a little beside it.
            let middle = scale(sum.0, 1.0 / sum.1);
            super::even::nearest_on(&self.lines, middle).unwrap_or(middle)
        })
    }
}
