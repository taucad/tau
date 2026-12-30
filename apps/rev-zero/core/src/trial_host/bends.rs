//! Draws a soft part from the grid that the solver bends.
//!
//! The solver knows a coarse grid, and the drawing has a fine surface. At the start each point of the surface is tied to
//! the piece of the grid that it is in or next to, and from then on it goes where that piece goes. Nothing here decides: these
//! are sums over places, and how a triangle is cut is proved in `halves.rs`.

use std::collections::HashMap;

use super::halves::cut;
use crate::mesh::PartMesh;
use crate::world::{MILLIMETRE, Pose, Soft, SoftForm};

/// How often a side is halved at most, which makes 256 pieces of it.
const ROUNDS: usize = 8;

type V3 = [f64; 3];

fn add(a: V3, b: V3, by: f64) -> V3 {
    std::array::from_fn(|i| a[i] + b[i] * by)
}

fn less(a: V3, b: V3) -> V3 {
    add(a, b, -1.0)
}

fn dot(a: V3, b: V3) -> f64 {
    a[0] * b[0] + a[1] * b[1] + a[2] * b[2]
}

fn cross(a: V3, b: V3) -> V3 {
    [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]]
}

/// Of length one, or `otherwise` where there is no direction.
fn unit(a: V3, otherwise: V3) -> V3 {
    let long = dot(a, a).sqrt();
    if long > 1e-15 { a.map(|c| c / long) } else { otherwise }
}

/// `v` without what it has along a direction.
fn flat(v: V3, along: V3) -> V3 {
    add(v, along, -dot(v, along))
}

/// What a point of the surface goes with.
struct Anchor {
    /// Points of the grid and the share that each has. A share can be negative for a point outside.
    corners: [u32; 4],
    shares: [f64; 4],
    /// How far it is from there, in directions that turn with the piece: two across the third.
    off: V3,
}

/// The grid of a soft part at one moment: for each point two directions, of which the first is out of a sheet or along a
/// wire. A solid needs none.
struct Grid<'a> {
    points: &'a [V3],
    turns: Vec<[V3; 2]>,
}

/// The surface of a soft part, tied to its grid.
pub(super) struct Bend {
    anchors: Vec<Anchor>,
    /// Of a sheet.
    triangles: Vec<[u32; 3]>,
    is_wire: bool,
}

impl Bend {
    /// `surface` are the points that are drawn, where they are at the start, in metres and in the world of the soft part.
    pub(super) fn new(soft: &Soft, surface: &[V3]) -> Self {
        let grid: Vec<V3> = soft.points.iter().map(|point| soft.place.apply(*point)).collect();
        let (triangles, is_wire) = match &soft.form {
            SoftForm::Sheet { triangles, .. } => (triangles.clone(), false),
            SoftForm::Wire { .. } => (Vec::new(), true),
            SoftForm::Solid { .. } => (Vec::new(), false),
        };
        let mut bend = Self { anchors: Vec::with_capacity(surface.len()), triangles, is_wire };
        let here = &grid;
        let find: Box<dyn Fn(V3) -> ([u32; 4], [f64; 4])> = match &soft.form {
            SoftForm::Solid { tetrahedra, .. } => {
                let inside: Vec<_> = tetrahedra.iter().filter_map(|corners| Inside::of(here, *corners)).collect();
                Box::new(move |point| in_solid(&inside, point))
            }
            SoftForm::Sheet { triangles, .. } => {
                let balls: Vec<_> = triangles.iter().map(|corners| ball(corners.map(|corner| here[corner as usize]))).collect();
                Box::new(move |point| {
                    let mut best = (f64::INFINITY, [0; 4], [1.0, 0.0, 0.0, 0.0]);
                    for ([a, b, c], (middle, radius)) in triangles.iter().zip(&balls) {
                        // Most are too far away to look at.
                        let way = less(point, *middle);
                        if dot(way, way) > (best.0.sqrt() + radius).powi(2) {
                            continue;
                        }
                        let (apart, [s, t, u]) = on_triangle([a, b, c].map(|corner| here[*corner as usize]), point);
                        if apart < best.0 {
                            best = (apart, [*a, *b, *c, *c], [s, t, u, 0.0]);
                        }
                    }
                    (best.1, best.2)
                })
            }
            SoftForm::Wire { .. } => Box::new(move |point| {
                nearest((1..here.len() as u32).map(|end| {
                    let (from, to) = (here[end as usize - 1], here[end as usize]);
                    let way = less(to, from);
                    let share = (dot(less(point, from), way) / dot(way, way).max(1e-30)).clamp(0.0, 1.0);
                    let off = less(point, add(from, way, share));
                    (dot(off, off), [end - 1, end, end, end], [1.0 - share, share, 0.0, 0.0])
                }))
            }),
        };
        let now = bend.grid(&grid);
        for point in surface {
            let (corners, shares) = find(*point);
            let mut anchor = Anchor { corners, shares, off: [0.0; 3] };
            if let Some(ways) = now.ways(&anchor) {
                let off = less(*point, now.place(&anchor));
                anchor.off = ways.map(|way| dot(off, way));
            }
            bend.anchors.push(anchor);
        }
        bend
    }

    /// The surface with the grid here.
    pub(super) fn at(&self, grid: &[V3]) -> Vec<V3> {
        let grid = self.grid(grid);
        let put = |anchor: &Anchor| {
            let at = grid.place(anchor);
            let ways = grid.ways(anchor).unwrap_or_default();
            ways.iter().zip(anchor.off).fold(at, |at, (way, by)| add(at, *way, by))
        };
        self.anchors.iter().map(put).collect()
    }

    fn grid<'a>(&self, points: &'a [V3]) -> Grid<'a> {
        let mut turns = Vec::new();
        if self.is_wire {
            // Carried on from point to point, so that the wire does not twist.
            let mut across = [0.0; 3];
            for index in 0..points.len() {
                let ahead = less(points[(index + 1).min(points.len() - 1)], points[index.saturating_sub(1)]);
                let ahead = unit(ahead, [0.0, 0.0, 1.0]);
                if index == 0 || dot(flat(across, ahead), flat(across, ahead)) < 1e-6 {
                    let least = (0..3).min_by(|a, b| ahead[*a].abs().total_cmp(&ahead[*b].abs())).unwrap_or(0);
                    across = std::array::from_fn(|i| f64::from(i == least));
                }
                across = unit(flat(across, ahead), [1.0, 0.0, 0.0]);
                turns.push([ahead, across]);
            }
        } else if !self.triangles.is_empty() {
            turns = vec![[[0.0; 3]; 2]; points.len()];
            for corners in &self.triangles {
                let [a, b, c] = corners.map(|corner| points[corner as usize]);
                let out = cross(less(b, a), less(c, a));
                corners.iter().for_each(|corner| turns[*corner as usize][0] = add(turns[*corner as usize][0], out, 1.0));
            }
        }
        Grid { points, turns }
    }
}

impl Grid<'_> {
    fn mean(&self, anchor: &Anchor, of: impl Fn(usize) -> V3) -> V3 {
        anchor.corners.iter().zip(anchor.shares).fold([0.0; 3], |sum, (corner, share)| add(sum, of(*corner as usize), share))
    }

    fn place(&self, anchor: &Anchor) -> V3 {
        self.mean(anchor, |corner| self.points[corner])
    }

    /// Three directions square to each other. The first is out of a sheet or along a wire.
    fn ways(&self, anchor: &Anchor) -> Option<[V3; 3]> {
        if self.turns.is_empty() {
            return None;
        }
        let first = unit(self.mean(anchor, |corner| unit(self.turns[corner][0], [0.0; 3])), [0.0, 0.0, 1.0]);
        let across = self.mean(anchor, |corner| self.turns[corner][1]);
        // A sheet has none of its own, and takes the side of its triangle.
        let side = less(self.points[anchor.corners[1] as usize], self.points[anchor.corners[0] as usize]);
        let across = if dot(across, across) > 1e-6 { across } else { side };
        let second = unit(flat(across, first), [1.0, 0.0, 0.0]);
        Some([first, second, cross(first, second)])
    }
}

/// A ball around a triangle.
fn ball(corners: [V3; 3]) -> (V3, f64) {
    let middle = corners.iter().fold([0.0; 3], |sum, corner| add(sum, *corner, 1.0 / 3.0));
    let far = |corner: &V3| dot(less(*corner, middle), less(*corner, middle)).sqrt();
    (middle, corners.iter().map(far).fold(0.0, f64::max))
}

/// The nearest of some pieces, by the square of how far each is.
fn nearest(pieces: impl Iterator<Item = (f64, [u32; 4], [f64; 4])>) -> ([u32; 4], [f64; 4]) {
    let near = pieces.min_by(|one, other| one.0.total_cmp(&other.0));
    near.map_or(([0; 4], [1.0, 0.0, 0.0, 0.0]), |(_, corners, shares)| (corners, shares))
}

/// Tells which share each corner of a tetrahedron has in a point.
struct Inside {
    corners: [u32; 4],
    first: V3,
    /// For the other three corners, how fast their share grows.
    grows: [V3; 3],
    /// Metres to a share of one, to compare how far outside points are.
    size: f64,
}

impl Inside {
    fn of(grid: &[V3], corners: [u32; 4]) -> Option<Self> {
        let [first, a, b, c] = corners.map(|corner| grid[corner as usize]);
        let [a, b, c] = [less(a, first), less(b, first), less(c, first)];
        let six = dot(a, cross(b, c));
        let size = six.abs().cbrt();
        (size > 1e-12).then(|| {
            Self { corners, first, grows: [cross(b, c), cross(c, a), cross(a, b)].map(|way| way.map(|part| part / six)), size }
        })
    }

    fn shares(&self, point: V3) -> [f64; 4] {
        let from = less(point, self.first);
        let [a, b, c] = self.grows.map(|way| dot(from, way));
        [1.0 - a - b - c, a, b, c]
    }
}

/// The tetrahedron that a point is in, or that it is the least outside of.
fn in_solid(pieces: &[Inside], point: V3) -> ([u32; 4], [f64; 4]) {
    let mut best = (f64::INFINITY, [0; 4], [1.0, 0.0, 0.0, 0.0]);
    for piece in pieces {
        let shares = piece.shares(point);
        let outside = -shares.iter().copied().fold(0.0, f64::min) * piece.size;
        if outside < best.0 {
            best = (outside, piece.corners, shares);
            if outside == 0.0 {
                break;
            }
        }
    }
    (best.1, best.2)
}

/// How far a point is from a triangle, squared, and the shares of the corners in the place of it that is nearest.
fn on_triangle([a, b, c]: [V3; 3], point: V3) -> (f64, [f64; 3]) {
    let (ab, ac, ap) = (less(b, a), less(c, a), less(point, a));
    let out = cross(ab, ac);
    let whole = dot(out, out).max(1e-30);
    let (v, w) = (dot(cross(ap, ac), out) / whole, dot(cross(ab, ap), out) / whole);
    let apart = |shares: [f64; 3]| {
        let at = add(add(a, ab, shares[1]), ac, shares[2]);
        let off = less(point, at);
        (dot(off, off), shares)
    };
    if v >= 0.0 && w >= 0.0 && v + w <= 1.0 {
        return apart([1.0 - v - w, v, w]);
    }
    let on_edge = |from: V3, to: V3| {
        let way = less(to, from);
        (dot(less(point, from), way) / dot(way, way).max(1e-30)).clamp(0.0, 1.0)
    };
    let (s, t, u) = (on_edge(a, b), on_edge(b, c), on_edge(c, a));
    let edges = [[1.0 - s, s, 0.0], [0.0, 1.0 - t, t], [u, 0.0, 1.0 - u]].map(apart);
    edges.into_iter().min_by(|one, other| one.0.total_cmp(&other.0)).unwrap_or((f64::INFINITY, [1.0, 0.0, 0.0]))
}

/// The point of a grid that is nearest to a place.
pub(super) fn closest(grid: &[V3], place: V3) -> Option<usize> {
    let far = |point: &V3| dot(less(*point, place), less(*point, place));
    (0..grid.len()).min_by(|one, other| far(&grid[*one]).total_cmp(&far(&grid[*other])))
}

/// How far the point that went the furthest is from where it was, in metres.
pub(super) fn furthest(now: &[V3], then: impl Iterator<Item = V3>) -> f64 {
    now.iter().zip(then).map(|(now, then)| dot(less(*now, then), less(*now, then))).fold(0.0, f64::max).sqrt()
}

/// Where the points of a soft part are at the start.
pub(super) fn start(soft: &Soft) -> Vec<V3> {
    let place: &Pose = &soft.place;
    soft.points.iter().map(|point| place.apply(*point)).collect()
}

/// How far apart neighbours in the grid of a soft part are, in millimetres.
pub(super) fn spacing(soft: &Soft) -> f64 {
    let (mut sum, mut count) = (0.0, 0u32);
    let mut side = |a: u32, b: u32| {
        let way = less(soft.points[a as usize], soft.points[b as usize]);
        (sum, count) = (sum + dot(way, way).sqrt(), count + 1);
    };
    match &soft.form {
        SoftForm::Solid { tetrahedra, .. } => tetrahedra.iter().for_each(|[a, b, c, d]| {
            side(*a, *b);
            side(*c, *d);
        }),
        SoftForm::Sheet { triangles, .. } => triangles.iter().for_each(|[a, b, _]| side(*a, *b)),
        SoftForm::Wire { .. } => (1..soft.points.len() as u32).for_each(|end| side(end - 1, end)),
    }
    sum / f64::from(count.max(1)) / MILLIMETRE
}

/// The same surface with no side of a triangle longer than `most`, so that it can follow a bend: a kernel draws a straight
/// wire with triangles as long as the wire. The vertices that it had come first, in their order.
pub(super) fn finer(part: &PartMesh, most: f64) -> PartMesh {
    let number = |four: &[u8]| u32::from_le_bytes([four[0], four[1], four[2], four[3]]);
    let floats = |bytes: &[u8]| -> Vec<f32> { bytes.chunks_exact(4).map(|four| f32::from_bits(number(four))).collect() };
    let mut vertices: Vec<[f32; 6]> = floats(&part.vertices).chunks_exact(6).map(|v| std::array::from_fn(|i| v[i])).collect();
    let mut triangles: Vec<[u32; 3]> =
        part.indices.chunks_exact(12).map(|t| [number(&t[..4]), number(&t[4..8]), number(&t[8..])]).collect();
    let middle = |a: &[f32], b: &[f32], i: usize| (a[i] + b[i]) / 2.0;
    let is_long = |a: &[f32], b: &[f32]| (0..3).map(|i| f64::from(a[i] - b[i]).powi(2)).sum::<f64>() > most * most;
    // Each round halves what is too long, and a side that two triangles share is halved for both.
    for _ in 0..ROUNDS {
        let mut halves: HashMap<[u32; 2], u32> = HashMap::new();
        let mut half = |a: u32, b: u32| {
            let (from, to) = (vertices[a as usize], vertices[b as usize]);
            is_long(&from, &to).then(|| {
                *halves.entry([a.min(b), a.max(b)]).or_insert_with(|| {
                    vertices.push(std::array::from_fn(|i| middle(&from, &to, i)));
                    vertices.len() as u32 - 1
                })
            })
        };
        let mut made = Vec::with_capacity(triangles.len());
        for [a, b, c] in &triangles {
            let halves = [half(*a, *b), half(*b, *c), half(*c, *a)];
            let (cuts, count) = cut([*a, *b, *c], halves);
            made.extend_from_slice(&cuts[..count]);
        }
        triangles = made;
        if halves.is_empty() {
            break;
        }
    }
    let mut edges: Vec<[f32; 6]> = floats(&part.edges).chunks_exact(6).map(|e| std::array::from_fn(|i| e[i])).collect();
    for _ in 0..ROUNDS {
        if !edges.iter().any(|edge| is_long(&edge[..3], &edge[3..])) {
            break;
        }
        edges = edges
            .into_iter()
            .flat_map(|edge| {
                let (from, to) = edge.split_at(3);
                let at = |i: usize| middle(from, to, i);
                let halves = [[edge[0], edge[1], edge[2], at(0), at(1), at(2)], [at(0), at(1), at(2), edge[3], edge[4], edge[5]]];
                if is_long(from, to) { halves.to_vec() } else { vec![edge] }
            })
            .collect();
    }
    let bytes = |all: &[f32]| all.iter().flat_map(|value| value.to_le_bytes()).collect();
    PartMesh {
        vertices: bytes(vertices.as_flattened()),
        indices: triangles.as_flattened().iter().flat_map(|index| index.to_le_bytes()).collect(),
        edges: bytes(edges.as_flattened()),
        triangle_count: triangles.len() as u32,
    }
}
