//! The grid, and how full each of its cubes is.

use std::collections::BTreeMap;

use rayon::prelude::*;

use crate::{Refusal, rules};

/// [`fill`] leaves out a cube less full than this: it would hang on the part like a feather and bend out of all proportion.
pub const SLIVER: f32 = 1.0 / 64.0;

/// Equal cubes in a box.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct Grid {
    pub cells: [u32; 3],
    /// Of a cube, in metres.
    pub side: f64,
    /// The lowest corner, in metres.
    pub origin: [f64; 3],
}

/// A closed surface, whose triangles run anticlockwise seen from outside.
#[derive(Debug, Clone, Default)]
pub struct Mesh {
    /// In metres.
    pub points: Vec<[f64; 3]>,
    pub triangles: Vec<[u32; 3]>,
}

/// The cubes that hold something, in the order of their numbers, and how full each one is, from 0 to 1. [`fill`] makes
/// it from a surface; anything else that knows how full a cube is may make one too. It is used exactly as it is.
#[derive(Debug, Clone, Default, PartialEq)]
pub struct Fill {
    pub cubes: Vec<u32>,
    pub full: Vec<f32>,
}

/// What a node carries of a surface.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct Share {
    /// See [`Grid::node`].
    pub node: u32,
    /// In square metres.
    pub area: f64,
    /// The same with its direction, outwards. A pressure pushes with minus itself times this.
    pub facing: [f64; 3],
}

impl Grid {
    /// The smallest grid round a box. Its cubes stay where they are when the box grows, so that an answer for a shape
    /// is a good start for the shape a little changed.
    pub fn round(low: [f64; 3], high: [f64; 3], side: f64) -> Result<Self, Refusal> {
        if !(side > 0.0 && side.is_finite()) {
            return Err(Refusal::Unusable("the size of a cube"));
        }
        // A face that lies on the grid but for a rounding does not get a layer of its own.
        let first = low.map(|v| (v / side + 1e-6).floor());
        let last = high.map(|v| (v / side - 1e-6).ceil());
        let mut cells = [0; 3];
        for x in 0..3 {
            let many = last[x] - first[x];
            if many.is_nan() || many < 1.0 {
                return Err(Refusal::Empty);
            }
            if many > f64::from(u32::MAX) {
                return Err(Refusal::TooLarge);
            }
            cells[x] = many as u32;
        }
        let grid = Self { cells, side, origin: first.map(|v| v * side) };
        if rules::fits(cells) { Ok(grid) } else { Err(Refusal::TooLarge) }
    }

    /// The number of a cube: x runs fastest, then y, then z.
    pub fn cube(&self, at: [u32; 3]) -> u32 {
        rules::number(self.cells, at)
    }

    /// The number of a node, a corner of cubes. There is one more along each edge than there are cubes.
    pub fn node(&self, at: [u32; 3]) -> u32 {
        rules::number(self.nodes(), at)
    }

    /// How many nodes there are along each edge.
    pub fn nodes(&self) -> [u32; 3] {
        self.cells.map(|n| n + 1)
    }

    /// Where a cube is, counted in cubes.
    pub fn cube_place(&self, cube: u32) -> [u32; 3] {
        rules::place(self.cells, cube)
    }

    /// Where a node is, counted in cubes.
    pub fn node_place(&self, node: u32) -> [u32; 3] {
        rules::place(self.nodes(), node)
    }

    /// Where a node is, in metres.
    pub fn at(&self, node: u32) -> [f64; 3] {
        let place = self.node_place(node);
        std::array::from_fn(|x| self.origin[x] + f64::from(place[x]) * self.side)
    }

    /// The numbers of a cube's corners, see [`rules::corner`].
    pub fn corners(&self, cube: u32) -> [u32; 8] {
        let at = self.cube_place(cube);
        std::array::from_fn(|c| {
            let step = rules::corner(c);
            self.node([at[0] + step[0], at[1] + step[1], at[2] + step[2]])
        })
    }
}

impl Fill {
    pub fn of(&self, cube: u32) -> f32 {
        self.cubes.binary_search(&cube).map_or(0.0, |i| self.full[i])
    }

    /// Every cube of the grid, the empty ones too, x fastest, then y, then z.
    pub fn everywhere(&self, grid: &Grid) -> Vec<f32> {
        let mut all = vec![0.0; grid.cells.iter().map(|n| *n as usize).product()];
        for (cube, full) in self.cubes.iter().zip(&self.full) {
            all[*cube as usize] = *full;
        }
        all
    }

    /// In cubic metres.
    pub fn volume(&self, grid: &Grid) -> f64 {
        self.full.iter().map(|f| f64::from(*f)).sum::<f64>() * grid.side.powi(3)
    }
}

/// A flat piece of a triangle inside one cube, counted in cubes from the grid's origin.
#[derive(Clone, Copy)]
pub(crate) struct Piece {
    points: [[f64; 3]; 10],
    len: usize,
}

impl Piece {
    fn new(points: [[f64; 3]; 3]) -> Self {
        let mut piece = Self { points: [[0.0; 3]; 10], len: 3 };
        piece.points[..3].copy_from_slice(&points);
        piece
    }

    fn push(&mut self, p: [f64; 3]) {
        // A triangle cut by the six planes of a cube has nine corners at most.
        if self.len < self.points.len() {
            self.points[self.len] = p;
            self.len += 1;
        }
    }

    /// What lies below the plane, and what lies above it.
    fn cut(&self, axis: usize, plane: f64) -> [Self; 2] {
        let mut parts = [Self { points: [[0.0; 3]; 10], len: 0 }; 2];
        for i in 0..self.len {
            let (p, q) = (self.points[i], self.points[(i + 1) % self.len]);
            let (a, b) = (p[axis] - plane, q[axis] - plane);
            if a <= 0.0 {
                parts[0].push(p);
            }
            if a >= 0.0 {
                parts[1].push(p);
            }
            if a * b < 0.0 {
                let t = a / (a - b);
                let mut on: [f64; 3] = std::array::from_fn(|x| p[x] + t * (q[x] - p[x]));
                on[axis] = plane;
                parts[0].push(on);
                parts[1].push(on);
            }
        }
        parts
    }

    /// Hands on the piece in each layer of cubes across an axis.
    fn layers(self, axis: usize, cells: u32, each: &mut dyn FnMut(u32, Self)) {
        let (low, high) = self.points[..self.len]
            .iter()
            .fold((f64::INFINITY, f64::NEG_INFINITY), |(l, h), p| (l.min(p[axis]), h.max(p[axis])));
        let (mut layer, mut rest) = ((low.max(0.0) as u32).min(cells - 1), self);
        while layer + 1 < cells && f64::from(layer + 1) < high {
            let [here, beyond] = rest.cut(axis, f64::from(layer + 1));
            each(layer, here);
            rest = beyond;
            layer += 1;
        }
        each(layer, rest);
    }

    pub fn triangles(&self) -> impl Iterator<Item = [[f64; 3]; 3]> + '_ {
        (2..self.len).map(|i| [self.points[0], self.points[i - 1], self.points[i]])
    }

    /// The triangles of it: the middle of each one, and its area with its direction.
    pub fn fan(&self) -> impl Iterator<Item = ([f64; 3], [f64; 3])> + '_ {
        self.triangles().map(|[a, b, c]| {
            (std::array::from_fn(|x| (a[x] + b[x] + c[x]) / 3.0), facing([a, b, c]))
        })
    }
}

/// Half the cross product: as long as the triangle's area, and pointing outwards.
pub(crate) fn facing([a, b, c]: [[f64; 3]; 3]) -> [f64; 3] {
    let u: [f64; 3] = std::array::from_fn(|x| b[x] - a[x]);
    let v: [f64; 3] = std::array::from_fn(|x| c[x] - a[x]);
    std::array::from_fn(|x| 0.5 * (u[(x + 1) % 3] * v[(x + 2) % 3] - u[(x + 2) % 3] * v[(x + 1) % 3]))
}

/// Cuts a triangle at the grid and hands on each piece with the place of its cube.
pub(crate) fn cut(mesh: &Mesh, triangle: usize, grid: &Grid, each: &mut dyn FnMut([u32; 3], Piece)) -> Result<(), Refusal> {
    let corners = mesh.triangles.get(triangle).ok_or(Refusal::Unusable("a triangle's number"))?;
    let mut points = [[0.0; 3]; 3];
    for (point, corner) in points.iter_mut().zip(corners) {
        let p = mesh.points.get(*corner as usize).ok_or(Refusal::Unusable("a corner of a triangle"))?;
        for x in 0..3 {
            let (v, most) = ((p[x] - grid.origin[x]) / grid.side, f64::from(grid.cells[x]));
            if !(v > -1e-3 && v < most + 1e-3) {
                return Err(Refusal::Outside);
            }
            point[x] = v.clamp(0.0, most);
        }
    }
    Piece::new(points).layers(2, grid.cells[2], &mut |k, slab| {
        slab.layers(1, grid.cells[1], &mut |j, bar| bar.layers(0, grid.cells[0], &mut |i, piece| each([i, j, k], piece)));
    });
    Ok(())
}

/// How full a closed surface makes each cube, worked out exactly but for rounding: nothing is sampled, so a wall
/// between two layers of cubes has its true thickness. Where surfaces overlap, a cube is full and not twice full.
pub fn fill(mesh: &Mesh, grid: &Grid) -> Result<Fill, Refusal> {
    if !rules::fits(grid.cells) {
        return Err(Refusal::TooLarge);
    }
    // The solid under a piece reaches from it down along x: part of its own cube, and all of each cube before.
    let marks = (0..mesh.triangles.len())
        .into_par_iter()
        .map(|t| {
            let mut marks = vec![];
            cut(mesh, t, grid, &mut |at, piece| {
                let (mut own, mut before) = (0.0, 0.0);
                for (middle, facing) in piece.fan() {
                    own += facing[0] * (middle[0] - f64::from(at[0]));
                    before += facing[0];
                }
                if before != 0.0 || own != 0.0 {
                    marks.push((grid.cube(at), own, before));
                }
            })?;
            Ok(marks)
        })
        .collect::<Result<Vec<_>, Refusal>>()?;
    let mut marks = marks.concat();
    marks.par_sort_unstable_by_key(|m| m.0);

    let inside_out = marks.iter().map(|(cube, own, before)| own + before * f64::from(grid.cube_place(*cube)[0])).sum::<f64>() < 0.0;
    let turn = if inside_out { -1.0 } else { 1.0 };
    let along = grid.cells[0];
    let rows = marks
        .par_chunk_by(|a, b| a.0 / along == b.0 / along)
        .map(|row| {
            let first = row[0].0 / along * along;
            let (mut fill, mut beyond, mut i) = (Fill::default(), 0.0, row.len());
            let mut cube = row[i - 1].0;
            // From the far end back: what lies beyond a cube fills it from end to end.
            loop {
                let (mut own, mut before) = (0.0, 0.0);
                while i > 0 && row[i - 1].0 == cube {
                    i -= 1;
                    own += turn * row[i].1;
                    before += turn * row[i].2;
                }
                let full = (own + beyond).min(1.0);
                if full >= f64::from(SLIVER) {
                    fill.cubes.push(cube);
                    fill.full.push(full as f32);
                }
                beyond += before;
                if cube == first || (i == 0 && beyond.abs() < 1e-9) {
                    break;
                }
                cube -= 1;
            }
            fill.cubes.reverse();
            fill.full.reverse();
            // Before the first cube there is nothing, unless the surface has a hole.
            if beyond.abs() < 1e-4 { Ok(fill) } else { Err(Refusal::Open) }
        })
        .collect::<Result<Vec<_>, _>>()?;
    let fill = Fill {
        cubes: rows.iter().flat_map(|r| &r.cubes).copied().collect(),
        full: rows.iter().flat_map(|r| &r.full).copied().collect(),
    };
    if fill.cubes.is_empty() { Err(Refusal::Empty) } else { Ok(fill) }
}

/// Lays several parts on one grid. Also gives, for each cube, which part it belongs to: the one it has most of. Where
/// two parts meet inside a cube, it is as full as both together.
pub fn join(parts: &[Fill]) -> Result<(Fill, Vec<u8>), Refusal> {
    if parts.len() > 1 + usize::from(u8::MAX) {
        return Err(Refusal::TooLarge);
    }
    let of = |(part, fill): (usize, &Fill)| fill.cubes.iter().zip(&fill.full).map(|(c, f)| (*c, part as u8, *f)).collect::<Vec<_>>();
    let mut all: Vec<(u32, u8, f32)> = parts.iter().enumerate().flat_map(of).collect();
    all.par_sort_unstable_by_key(|c| (c.0, c.1));
    let (mut fill, mut region) = (Fill::default(), vec![]);
    for cube in all.chunk_by(|a, b| a.0 == b.0) {
        fill.cubes.push(cube[0].0);
        fill.full.push(cube.iter().map(|c| c.2).sum::<f32>().min(1.0));
        // The first of those that are equal, so that the order in a cube does not matter.
        region.push(cube.iter().rev().max_by(|a, b| a.2.total_cmp(&b.2)).map_or(0, |c| c.1));
    }
    if fill.cubes.is_empty() { Err(Refusal::Empty) } else { Ok((fill, region)) }
}

/// Shares a surface out among the nodes of the cubes under it, for a force, a pressure, or air that cools. No share is
/// negative and they add up to its area. They turn the part as the surface would, but where it lies in a cube that was
/// left out as a sliver: there they act on the face of the cube beside it.
pub fn spread(mesh: &Mesh, triangles: &[u32], grid: &Grid, fill: &Fill) -> Result<Vec<Share>, Refusal> {
    let mut shares = BTreeMap::<u32, (f64, [f64; 3])>::new();
    for triangle in triangles {
        let mut lost = false;
        cut(mesh, *triangle as usize, grid, &mut |_, piece| {
            for (middle, facing) in piece.fan() {
                let area = facing.iter().map(|v| v * v).sum::<f64>().sqrt();
                if area == 0.0 {
                    continue;
                }
                // Just under the surface, so that a face that lies on the grid belongs to the cubes of the part.
                let under: [f64; 3] = std::array::from_fn(|x| middle[x] - 1e-6 * facing[x] / area);
                let Some(cube) = nearest(grid, fill, under) else {
                    lost = true;
                    continue;
                };
                for c in 0..8 {
                    let step = rules::corner(c);
                    let weight: f64 = (0..3)
                        .map(|x| {
                            let along = (middle[x] - f64::from(cube[x])).clamp(0.0, 1.0);
                            if step[x] == 1 { along } else { 1.0 - along }
                        })
                        .product();
                    let share = shares.entry(grid.node(std::array::from_fn(|x| cube[x] + step[x]))).or_default();
                    share.0 += weight * area;
                    for x in 0..3 {
                        share.1[x] += weight * facing[x];
                    }
                }
            }
        })?;
        if lost {
            return Err(Refusal::Outside);
        }
    }
    let unit = grid.side * grid.side;
    Ok(shares.into_iter().map(|(node, (area, facing))| Share { node, area: area * unit, facing: facing.map(|v| v * unit) }).collect())
}

/// The cube at a place, or the nearest one round it that counts.
pub(crate) fn nearest(grid: &Grid, fill: &Fill, at: [f64; 3]) -> Option<[u32; 3]> {
    let here = at.map(|v| v.floor() as i64);
    (0..27)
        .filter_map(|slot| {
            let mut cube = [0; 3];
            let mut far = 0.0;
            for (x, step) in [slot % 3, slot / 3 % 3, slot / 9].into_iter().enumerate() {
                let i = here[x] + [0, -1, 1][step];
                cube[x] = u32::try_from(i).ok().filter(|i| *i < grid.cells[x])?;
                far += (at[x] - i as f64 - 0.5).powi(2);
            }
            // The place's own cube comes first, however near the next one is.
            (fill.of(grid.cube(cube)) > 0.0).then_some((if slot == 0 { 0.0 } else { far }, cube))
        })
        .min_by(|a, b| a.0.total_cmp(&b.0))
        .map(|(_, cube)| cube)
}
