//! The surface of a sampled field, as one closed mesh.
//!
//! Marching cubes finds where the surface crosses the grid and joins the crossings into rings,
//! one or more in each cube. Crossings are then measured again on the formula itself, not only
//! between the grid's points. Where a ring turns sharply an edge of the solid runs through the
//! cube, and joining the crossings straight across would leave it ragged. The ring gets a point on
//! that edge instead, found from the planes at its crossings (Kobbelt and others, "Feature
//! Sensitive Surface Extraction from Volume Data", 2001), and neighbouring points are joined.

use std::collections::{HashMap, HashSet};

use openrscad_geom::Mesh;

use super::Grid;
use super::program::Program;
use crate::cubes::{self, Edge};
use crate::engine::EngineError;
use crate::inspect::{Surface, pieces};
use crate::kernel::Stop;

const NONE: u32 = u32::MAX;
/// How near a corner the surface may cross an edge. Closer, and triangles shrink to nothing.
const NEAREST: f64 = 0.001;
/// Halvings of an edge to find a crossing: to a thousandth of a step.
const HALVINGS: usize = 10;
/// A ring whose planes turn by more than this has an edge of the solid in it.
const SHARP_COSINE: f64 = 0.8; // 37°
/// Planes that turn less than this, against the ones that turn most, say nothing about where
/// the edge is.
const FLAT: f64 = 0.08;

/// The rings of surface in a cube, each a list of edges, and whether a fan from the first edge
/// would lay a line on a face of the cube.
struct Case(Vec<(Vec<usize>, bool)>);

fn case(inside: u8) -> Case {
    let next = cubes::next(inside);
    let mut seen = [false; 12];
    let mut rings = Vec::new();
    for start in 0..12 {
        let mut ring = Vec::new();
        let mut at = start;
        while let Some(after) = next[at]
            && !seen[at]
        {
            seen[at] = true;
            ring.push(at);
            at = after;
        }
        if ring.is_empty() {
            continue;
        }
        let clear = |ring: &[usize]| !ring[2..ring.len() - 1].iter().any(|other| cubes::share_face(ring[0], *other));
        let turned = (0..ring.len()).find(|_| {
            let clear = clear(&ring);
            if !clear {
                ring.rotate_left(1);
            }
            clear
        });
        rings.push((ring, turned.is_none()));
    }
    Case(rings)
}

/// The values with a layer of nothing around them, which closes the solid where the bounds cut it.
struct Padded<'a> {
    values: &'a [f32],
    points: [usize; 3],
}

impl Padded<'_> {
    fn at(&self, p: [usize; 3]) -> f32 {
        // Zero wraps to a number no grid has.
        let [x, y, z] = p.map(|i| i.wrapping_sub(1));
        let [nx, ny, nz] = self.points;
        if x < nx && y < ny && z < nz { self.values[(z * ny + y) * nx + x] } else { f32::INFINITY }
    }
}

/// Where the surface crosses an edge of the grid.
struct Crossing {
    /// The end inside the solid, in steps, and the way out along the axis.
    from: [f64; 3],
    axis: usize,
    out: f64,
    /// Whether the bounds cut the solid here, so that the crossing is exactly at `from`.
    cut: bool,
}

/// One ring of a cube, as a range of the list of all their crossings.
struct Ring {
    first: usize,
    count: usize,
    centred: bool,
    /// The cube's lowest corner, in steps. `None` in the layer around the grid.
    cube: Option<[f64; 3]>,
}

struct Found {
    crossings: Vec<Crossing>,
    rings: Vec<Ring>,
    corners: Vec<u32>,
}

fn march(values: &[f32], grid: &Grid, stop: &Stop) -> Result<Found, EngineError> {
    let cases: Vec<Case> = (0..=255).map(case).collect();
    let padded = Padded { values, points: grid.points };
    let size = grid.points.map(|n| n + 2);
    let layer = size[0] * size[1];
    // The crossing on each edge, for the layer of points below the cubes and the one above.
    // Edges along z belong to the layer below.
    let mut known = [vec![[NONE; 3]; layer], vec![[NONE; 3]; layer]];
    let mut found = Found { crossings: Vec::new(), rings: Vec::new(), corners: Vec::new() };
    for z in 0..size[2] - 1 {
        stop.check()?;
        for y in 0..size[1] - 1 {
            let mut inside = 0u8;
            for x in 0..size[0] - 1 {
                // The far side of the last cube is the near side of this one.
                inside = inside >> 1 & 0b0101_0101;
                for (bit, dy, dz) in [(1, 0, 0), (3, 1, 0), (5, 0, 1), (7, 1, 1)] {
                    inside |= u8::from(padded.at([x + 1, y + dy, z + dz]) < 0.0) << bit;
                }
                if inside == 0 || inside == 255 {
                    continue;
                }
                let cube = [x, y, z];
                let within = (0..3).all(|axis| (1..grid.points[axis]).contains(&cube[axis]));
                let place = |point: [usize; 3]| point.map(|i| i as f64 - 1.0);
                for (ring, centred) in &cases[usize::from(inside)].0 {
                    found.rings.push(Ring {
                        first: found.corners.len(),
                        count: ring.len(),
                        centred: *centred,
                        cube: within.then(|| place(cube)),
                    });
                    for index in ring {
                        let Edge { axis, corner } = cubes::edge(*index);
                        let low = [x + (corner & 1), y + (corner >> 1 & 1), z + (corner >> 2)];
                        let held = &mut known[corner >> 2][low[1] * size[0] + low[0]][axis];
                        if *held == NONE {
                            let mut high = low;
                            high[axis] += 1;
                            let up = padded.at(low) < 0.0;
                            let (from, to) = if up { (low, high) } else { (high, low) };
                            *held = found.crossings.len() as u32;
                            found.crossings.push(Crossing {
                                from: place(from),
                                axis,
                                out: if up { 1.0 } else { -1.0 },
                                cut: !padded.at(to).is_finite(),
                            });
                        }
                        found.corners.push(*held);
                    }
                }
            }
        }
        known.swap(0, 1);
        known[1].fill([NONE; 3]);
    }
    Ok(found)
}

/// Where the formula itself crosses each edge.
fn settle(program: &Program, crossings: &[Crossing], grid: &Grid, stop: &Stop) -> Result<Vec<[f64; 3]>, EngineError> {
    let along = |crossing: &Crossing, by: f64| {
        let mut place = crossing.from;
        place[crossing.axis] += crossing.out * by;
        std::array::from_fn(|axis| grid.at(axis, place[axis]))
    };
    let mut near = vec![0.0; crossings.len()];
    let mut half = 0.5;
    for _ in 0..HALVINGS {
        let middle: Vec<[f64; 3]> = crossings.iter().zip(&near).map(|(c, near)| along(c, near + half)).collect();
        for (near, value) in near.iter_mut().zip(program.measure(&middle, stop)?) {
            if value < 0.0 {
                *near += half;
            }
        }
        half /= 2.0;
    }
    let place = |(c, near): (&Crossing, &f64)| along(c, if c.cut { 0.0 } else { (near + half).clamp(NEAREST, 1.0 - NEAREST) });
    Ok(crossings.iter().zip(&near).map(place).collect())
}

fn dot(a: [f64; 3], b: [f64; 3]) -> f64 {
    a[0] * b[0] + a[1] * b[1] + a[2] * b[2]
}

/// The way the field grows at each point. Zero where it does not say.
fn slopes(program: &Program, points: &[[f64; 3]], grid: &Grid, stop: &Stop) -> Result<Vec<[f64; 3]>, EngineError> {
    let mut slopes = vec![[0.0; 3]; points.len()];
    for axis in 0..3 {
        let by = grid.step[axis] * 1e-3;
        let moved = |by: f64| -> Vec<[f64; 3]> {
            points
                .iter()
                .map(|point| {
                    let mut point = *point;
                    point[axis] += by;
                    point
                })
                .collect()
        };
        let (after, before) = (program.measure(&moved(by), stop)?, program.measure(&moved(-by), stop)?);
        for ((slope, after), before) in slopes.iter_mut().zip(after).zip(before) {
            slope[axis] = (after - before) / (2.0 * by);
        }
    }
    for slope in &mut slopes {
        let length = dot(*slope, *slope).sqrt();
        *slope = if length > 0.0 && length.is_finite() { slope.map(|c| c / length) } else { [0.0; 3] };
    }
    Ok(slopes)
}

/// The point nearest `start` that lies on all the planes as well as can be. Directions the planes
/// say little about are left alone, so on an edge the point does not slide along it.
fn meeting(start: [f64; 3], planes: &[([f64; 3], [f64; 3])]) -> [f64; 3] {
    let mut m = [[0.0; 3]; 3];
    let mut b = [0.0; 3];
    for (point, normal) in planes {
        let distance = dot(*normal, std::array::from_fn(|a| point[a] - start[a]));
        for row in 0..3 {
            b[row] += normal[row] * distance;
            for column in 0..3 {
                m[row][column] += normal[row] * normal[column];
            }
        }
    }
    // Jacobi: turn the axes until the matrix is a scale along each.
    let mut axes = [[1.0, 0.0, 0.0], [0.0, 1.0, 0.0], [0.0, 0.0, 1.0]];
    for _ in 0..8 {
        for (p, q) in [(0, 1), (0, 2), (1, 2)] {
            if m[p][q] == 0.0 {
                continue;
            }
            let turn = 0.5 * (2.0 * m[p][q]).atan2(m[q][q] - m[p][p]);
            let (s, c) = turn.sin_cos();
            for row in &mut m {
                (row[p], row[q]) = (c * row[p] - s * row[q], s * row[p] + c * row[q]);
            }
            for i in 0..3 {
                (m[p][i], m[q][i]) = (c * m[p][i] - s * m[q][i], s * m[p][i] + c * m[q][i]);
                (axes[p][i], axes[q][i]) = (c * axes[p][i] - s * axes[q][i], s * axes[p][i] + c * axes[q][i]);
            }
        }
    }
    let most = m[0][0].max(m[1][1]).max(m[2][2]);
    let mut point = start;
    for i in 0..3 {
        if m[i][i] > most * FLAT {
            let by = dot(axes[i], b) / m[i][i];
            point = std::array::from_fn(|a| point[a] + axes[i][a] * by);
        }
    }
    point
}

pub(super) fn mesh(program: &Program, values: &[f32], grid: &Grid, stop: &Stop) -> Result<Mesh, EngineError> {
    let found = march(values, grid, stop)?;
    let mut verts = settle(program, &found.crossings, grid, stop)?;
    let normals = slopes(program, &verts, grid, stop)?;
    let mut tris: Vec<[u32; 3]> = Vec::with_capacity(verts.len() * 2);
    // For each line of a ring with a point on an edge of the solid: that point, and the triangle.
    let mut sharp: HashMap<(u32, u32), (u32, usize)> = HashMap::new();
    let mut joined = Vec::new();
    for ring in &found.rings {
        let corners = &found.corners[ring.first..][..ring.count];
        let planes: Vec<_> = corners.iter().map(|v| (verts[*v as usize], normals[*v as usize])).collect();
        let turns = |(i, (_, a)): (usize, &([f64; 3], [f64; 3]))| planes[..i].iter().any(|(_, b)| dot(*a, *b) < SHARP_COSINE);
        let edge = ring.cube.filter(|_| planes.iter().enumerate().any(turns));
        if edge.is_none() && !ring.centred {
            tris.extend(corners[1..].windows(2).map(|pair| [corners[0], pair[0], pair[1]]));
            continue;
        }
        let mut middle = [0.0; 3];
        for (point, _) in &planes {
            middle = std::array::from_fn(|a| middle[a] + point[a] / planes.len() as f64);
        }
        if let Some(cube) = edge {
            let point = meeting(middle, &planes);
            // Outside its own cube it could pass through the surface next door, and on the cube's
            // side it could meet the neighbour's point.
            middle = std::array::from_fn(|a| point[a].clamp(grid.at(a, cube[a] + NEAREST), grid.at(a, cube[a] + 1.0 - NEAREST)));
        }
        let centre = verts.len() as u32;
        verts.push(middle);
        for i in 0..corners.len() {
            let (from, to) = (corners[i], corners[(i + 1) % corners.len()]);
            if edge.is_some() {
                match sharp.remove(&(to, from)) {
                    Some(other) => joined.push((from, to, centre, tris.len(), other)),
                    None => {
                        sharp.insert((from, to), (centre, tris.len()));
                    }
                }
            }
            tris.push([centre, from, to]);
        }
    }
    // Join the points on the solid's edge to each other instead of crossing it.
    let mut once = HashSet::new();
    for (from, to, centre, triangle, (other, second)) in joined {
        // Two rings can share two lines, and one line between their points is enough.
        if !once.insert((centre, other)) {
            continue;
        }
        tris[triangle] = [centre, from, other];
        tris[second] = [other, to, centre];
    }
    Ok(Mesh { verts, tris })
}

/// A loose piece smaller than this share of the largest one is a crumb.
const CRUMB: f64 = 0.001;

/// The surface without loose crumbs. A hollow inside the solid has a volume below zero and stays.
pub(super) fn without_crumbs(mesh: Mesh) -> Mesh {
    let surface = Surface { verts: mesh.verts, tris: mesh.tris };
    let (bodies, owner) = pieces(&surface);
    let least = bodies.iter().map(|body| body.volume).fold(0.0, f64::max) * CRUMB;
    let stays: Vec<bool> = bodies.iter().map(|body| body.volume < 0.0 || body.volume >= least).collect();
    let Surface { verts, tris } = surface;
    if stays.iter().all(|stays| *stays) {
        return Mesh { verts, tris };
    }
    let kept = |vertex: usize| owner.get(vertex).and_then(|body| stays.get(*body)).copied().unwrap_or(false);
    let mut moved = vec![0u32; verts.len()];
    let mut out = Mesh { verts: Vec::with_capacity(verts.len()), tris: Vec::with_capacity(tris.len()) };
    for (vertex, point) in verts.into_iter().enumerate().filter(|(vertex, _)| kept(*vertex)) {
        moved[vertex] = out.verts.len() as u32;
        out.verts.push(point);
    }
    out.tris.extend(tris.into_iter().filter(|t| kept(t[0] as usize)).map(|t| t.map(|vertex| moved[vertex as usize])));
    out
}
