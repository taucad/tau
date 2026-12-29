//! Finds where every point of a new mesh was on the mesh it replaces, so the viewer can glide from one to the other.
//!
//! A rebuild gives new triangles with no link to the old ones. Two builds of one parametric model still share
//! nearly all of their faces, so this matches faces first, as a CAD program names them: by which way they look,
//! where they are and what they touch. A solid that stayed where it was keeps to its own faces. A corner then goes
//! to the corner of the same faces, a point on an edge to the edge between them, and a point inside a face to the
//! place in it that looks the same way. A face with no partner grows out of its own middle. Kernels take no part:
//! this reads only finished meshes.

use std::collections::{BTreeMap, HashMap};
use std::time::{Duration, Instant};

use crate::mesh::PartMesh;
use crate::protocol::{PartMark, unchanged_parts};

type V3 = [f32; 3];

/// Triangles in either mesh beyond which matching would take longer than the motion is worth.
const MAXIMUM_TRIANGLES: usize = 150_000;
/// Faces beyond which a mesh is a texture rather than a set of faces.
const MAXIMUM_FACES: usize = 1_200;
/// How much a turned normal counts against distance, in sizes of the face.
const TURN: f32 = 2.0;
/// The most two faces may differ and still be one.
const UNLIKE: f32 = 1.6;
/// The same once a point only has to be found near where its neighbours went.
const NEAR_TURN: f32 = 0.3;
const ROUNDS: usize = 8;
const SETTLINGS: usize = 3;
/// No fold worth looking for.
const GOOD: f32 = 0.004;
/// The share of the difference that settling must leave at most, or another time is not worth the wait.
const WORTH: f32 = 0.7;
/// Points below which one thread is as fast as several.
const FEW: usize = 2_000;
/// More would take the cores that draw.
const MAXIMUM_THREADS: usize = 4;
/// Points worked out between two looks at the clock.
const BETWEEN_LOOKS: usize = 256;
const NONE: u32 = u32::MAX;

fn sub(a: V3, b: V3) -> V3 {
    [a[0] - b[0], a[1] - b[1], a[2] - b[2]]
}

fn add(a: V3, b: V3, share: f32) -> V3 {
    [a[0] + b[0] * share, a[1] + b[1] * share, a[2] + b[2] * share]
}

fn cross(a: V3, b: V3) -> V3 {
    [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]]
}

fn dot<const N: usize>(a: &[f32; N], b: &[f32; N]) -> f32 {
    a.iter().zip(b).map(|(x, y)| x * y).sum()
}

fn length(a: V3) -> f32 {
    dot(&a, &a).sqrt()
}

/// When the picture can wait no longer.
#[derive(Clone, Copy)]
pub struct Deadline(Option<Instant>);

impl Deadline {
    pub fn after(microseconds: u32) -> Self {
        Self(Instant::now().checked_add(Duration::from_micros(microseconds.into())))
    }

    /// `None` once it has passed, so that a `?` gives up.
    fn left(self) -> Option<()> {
        self.0.is_none_or(|end| Instant::now() < end).then_some(())
    }
}

/// What `work` gives for every number below `count`, in order, worked out on a few threads. `None` when it is not done
/// in time.
fn spread<T: Send>(count: usize, by: Deadline, work: impl Fn(u32) -> T + Sync) -> Option<Vec<T>> {
    let run = |from: usize, to: usize| {
        let mut part = Vec::with_capacity(to - from);
        for start in (from..to).step_by(BETWEEN_LOOKS) {
            by.left()?;
            part.extend((start as u32..(start + BETWEEN_LOOKS).min(to) as u32).map(&work));
        }
        Some(part)
    };
    let threads = std::thread::available_parallelism().map_or(1, usize::from).min(MAXIMUM_THREADS);
    if count < FEW || threads < 2 {
        return run(0, count);
    }
    let size = count.div_ceil(threads);
    let run = |from: usize| run(from, (from + size).min(count));
    std::thread::scope(|scope| {
        let others: Vec<_> = (size..count).step_by(size).map(|from| scope.spawn(move || run(from))).collect();
        let mut all = run(0);
        for other in others {
            match other.join() {
                Ok(part) => {
                    all = all.zip(part).map(|(mut all, part)| {
                        all.extend(part);
                        all
                    });
                }
                Err(panic) => std::panic::resume_unwind(panic),
            }
        }
        all
    })
}

/// How a mesh came out of the one it takes the place of.
#[derive(uniffi::Record, Clone, Debug, PartialEq)]
pub struct Passage {
    /// For each vertex, three vertices of the old mesh as little-endian `u32` and the share of each as `f32`
    /// (24 bytes a vertex).
    pub origins: Vec<u8>,
    /// For each end of each feature edge, a vertex at the same point, as little-endian `u32`.
    pub edges: Vec<u8>,
}

/// The most the start of a glide may differ from the old shape in volume, and in area.
const MOST_UNLIKE: [f32; 2] = [0.06, 0.12];

/// Where each vertex of `new` was on `old`. `None` when they have too little in common for a glide between them to
/// look like the change it stands for, or when it is not found `within` so many microseconds.
#[uniffi::export]
pub fn trace_passage(new: PartMesh, old: PartMesh, within: u32) -> Option<Passage> {
    let by = Deadline::after(within);
    let (to, from) = std::thread::scope(|scope| {
        let from = scope.spawn(|| Surface::new(&old, by));
        (Surface::new(&new, by), from.join().ok().flatten())
    });
    let (to, from) = (to?, from?);
    let found = origins(&to, &from, by)?;
    if found.unlike.iter().zip(MOST_UNLIKE).any(|(is, most)| !(*is <= most)) {
        return None;
    }
    let mut origins = Vec::with_capacity(found.places.len() * 24);
    for place in &found.places {
        place.corners.iter().for_each(|c| origins.extend_from_slice(&c.to_le_bytes()));
        place.shares.iter().for_each(|s| origins.extend_from_slice(&s.to_le_bytes()));
    }
    let ends = to.creases.iter().flatten().flat_map(|p| to.vertex(*p, NONE).to_le_bytes());
    Some(Passage { origins, edges: ends.collect() })
}

/// A place on a mesh: three of its vertices and how much of each.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Place {
    pub corners: [u32; 3],
    pub shares: [f32; 3],
}

impl Place {
    fn at(vertex: u32) -> Self {
        Self { corners: [vertex; 3], shares: [1.0, 0.0, 0.0] }
    }
}

#[derive(Clone, Copy)]
struct Extent {
    low: V3,
    high: V3,
}

impl Extent {
    const EMPTY: Self = Self { low: [f32::INFINITY; 3], high: [f32::NEG_INFINITY; 3] };

    fn grow(&mut self, p: V3) {
        for axis in 0..3 {
            self.low[axis] = self.low[axis].min(p[axis]);
            self.high[axis] = self.high[axis].max(p[axis]);
        }
    }

    fn size(&self) -> f32 {
        length(sub(self.high, self.low)).max(1e-6)
    }

    /// Where a point of this box is in the other when one is stretched onto the other.
    fn onto(&self, other: &Self, p: V3) -> V3 {
        std::array::from_fn(|axis| {
            let (from, to) = (self.high[axis] - self.low[axis], other.high[axis] - other.low[axis]);
            let middle = |e: &Self| (e.low[axis] + e.high[axis]) / 2.0;
            let stretch = if from > 1e-3 * self.size() && to > 1e-3 * other.size() { to / from } else { 1.0 };
            (p[axis] - middle(self)) * stretch + middle(other)
        })
    }
}

/// Triangles that meet without a crease.
struct Face {
    /// The same for two faces of the same triangles in the same places, in whatever order.
    key: u64,
    /// The solid it is of: faces that hang together.
    body: u32,
    area: f32,
    /// Summed over its area, so its length tells flat from round.
    normal: V3,
    middle: V3,
    extent: Extent,
    /// Sorted.
    touches: Vec<u32>,
}

/// A mesh read back from the buffers the GPU has.
pub struct Surface {
    /// Points, each once, however many normals meet there.
    points: Vec<V3>,
    /// The point of each vertex.
    point_of: Vec<u32>,
    normals: Vec<V3>,
    /// The face of each vertex.
    face_of: Vec<u32>,
    triangles: Vec<[u32; 3]>,
    faces: Vec<Face>,
    /// Vertices at each point: `at[starts[p]..starts[p + 1]]`.
    starts: Vec<u32>,
    at: Vec<u32>,
    /// Triangles at each vertex, the same way.
    around_starts: Vec<u32>,
    around: Vec<u32>,
    /// Creases as pairs of points.
    creases: Vec<[u32; 2]>,
    extent: Extent,
    /// How many solids there are.
    bodies: u32,
}

fn floats(bytes: &[u8]) -> impl Iterator<Item = f32> + '_ {
    bytes.chunks_exact(4).map(|c| f32::from_le_bytes([c[0], c[1], c[2], c[3]]))
}

fn triples(bytes: &[u8]) -> Vec<V3> {
    let all: Vec<f32> = floats(bytes).collect();
    all.chunks_exact(3).map(|c| [c[0], c[1], c[2]]).collect()
}

fn root(parent: &mut [u32], mut i: u32) -> u32 {
    while parent[i as usize] != i {
        parent[i as usize] = parent[parent[i as usize] as usize];
        i = parent[i as usize];
    }
    i
}

/// The bits of a point. Zero has two bit patterns.
fn name(p: V3) -> [u32; 3] {
    p.map(|c| (c + 0.0).to_bits())
}

/// A number for a triangle in its place, whichever corner comes first.
fn named(corners: [V3; 3]) -> u64 {
    // SplitMix64: every bit of the result depends on every bit so far.
    let mix = |seed: u64, more: u32| {
        let mut z = (seed ^ u64::from(more)).wrapping_add(0x9e37_79b9_7f4a_7c15);
        z = (z ^ (z >> 30)).wrapping_mul(0xbf58_476d_1ce4_e5b9);
        z = (z ^ (z >> 27)).wrapping_mul(0x94d0_49bb_1331_11eb);
        z ^ (z >> 31)
    };
    let names = corners.map(name);
    let first = (0..3).min_by_key(|i| names[*i]).unwrap_or(0);
    (0..3).flat_map(|i| names[(first + i) % 3]).fold(0, mix)
}

/// Lists of items by owner, as one flat array and where each owner's part of it starts.
fn grouped(owners: usize, pairs: impl Iterator<Item = (u32, u32)> + Clone) -> (Vec<u32>, Vec<u32>) {
    let mut starts = vec![0u32; owners + 1];
    pairs.clone().for_each(|(owner, _)| starts[owner as usize + 1] += 1);
    for i in 1..starts.len() {
        starts[i] += starts[i - 1];
    }
    let mut next = starts.clone();
    let mut items = vec![0u32; starts[owners] as usize];
    for (owner, item) in pairs {
        items[next[owner as usize] as usize] = item;
        next[owner as usize] += 1;
    }
    (starts, items)
}

impl Surface {
    pub fn new(mesh: &PartMesh, by: Deadline) -> Option<Self> {
        let indices: Vec<u32> =
            mesh.indices.chunks_exact(4).map(|c| u32::from_le_bytes([c[0], c[1], c[2], c[3]])).collect();
        let triangles: Vec<[u32; 3]> = indices.chunks_exact(3).map(|t| [t[0], t[1], t[2]]).collect();
        if triangles.is_empty() || triangles.len() > MAXIMUM_TRIANGLES {
            return None;
        }
        let both = triples(&mesh.vertices);
        let (mut points, mut point_of, mut normals) = (Vec::new(), Vec::new(), Vec::new());
        let mut known: HashMap<[u32; 3], u32> = HashMap::with_capacity(both.len() / 2);
        let mut extent = Extent::EMPTY;
        for vertex in both.chunks_exact(2) {
            let point = *known.entry(name(vertex[0])).or_insert_with(|| {
                points.push(vertex[0]);
                extent.grow(vertex[0]);
                points.len() as u32 - 1
            });
            point_of.push(point);
            normals.push(vertex[1]);
        }
        by.left()?;
        let creases: Vec<[u32; 2]> = triples(&mesh.edges)
            .chunks_exact(2)
            .filter_map(|e| Some([*known.get(&name(e[0]))?, *known.get(&name(e[1]))?]))
            .collect();

        // Triangles that share an edge without a crease are one face.
        let mut sides: Vec<(u32, u32, u32)> = Vec::with_capacity(indices.len() + creases.len());
        for (index, t) in triangles.iter().enumerate() {
            let p = t.map(|v| point_of[v as usize]);
            for (a, b) in [(p[0], p[1]), (p[1], p[2]), (p[2], p[0])] {
                sides.push((a.min(b), a.max(b), index as u32));
            }
        }
        sides.extend(creases.iter().map(|[a, b]| (*a.min(b), *a.max(b), NONE)));
        sides.sort_unstable();
        by.left()?;
        let mut parent: Vec<u32> = (0..triangles.len() as u32).collect();
        for edge in sides.chunk_by(|x, y| (x.0, x.1) == (y.0, y.1)) {
            if edge.last().is_some_and(|last| last.2 != NONE) {
                for pair in edge.windows(2) {
                    let (a, b) = (root(&mut parent, pair[0].2), root(&mut parent, pair[1].2));
                    parent[a.max(b) as usize] = a.min(b);
                }
            }
        }
        let mut faces: Vec<Face> = Vec::new();
        let mut number: Vec<u32> = vec![NONE; triangles.len()];
        let mut face_of = vec![NONE; point_of.len()];
        for (index, t) in triangles.iter().enumerate() {
            let first = root(&mut parent, index as u32) as usize;
            if number[first] == NONE {
                number[first] = faces.len() as u32;
                faces.push(Face {
                    key: 0,
                    body: 0,
                    area: 0.0,
                    normal: [0.0; 3],
                    middle: [0.0; 3],
                    extent: Extent::EMPTY,
                    touches: Vec::new(),
                });
            }
            let face = &mut faces[number[first] as usize];
            let [a, b, c] = t.map(|v| points[point_of[v as usize] as usize]);
            let normal = cross(sub(b, a), sub(c, a));
            let area = length(normal);
            face.area += area;
            face.normal = add(face.normal, normal, 1.0);
            face.key = face.key.wrapping_add(named([a, b, c]));
            for (corner, v) in [a, b, c].into_iter().zip(t) {
                face.middle = add(face.middle, corner, area / 3.0);
                face.extent.grow(corner);
                face_of[*v as usize] = number[first];
            }
        }
        if faces.len() > MAXIMUM_FACES {
            return None;
        }
        by.left()?;
        for face in &mut faces {
            let share = 1.0 / face.area.max(1e-12);
            face.normal = face.normal.map(|c| c * share);
            face.middle = face.middle.map(|c| c * share);
        }
        let vertices = 0..point_of.len() as u32;
        // A vertex no triangle uses belongs nowhere.
        let used = vertices.filter(|v| face_of[*v as usize] != NONE);
        let (starts, at) = grouped(points.len(), used.map(|v| (point_of[v as usize], v)));
        let corners = triangles.iter().enumerate().flat_map(|(i, t)| t.map(|v| (v, i as u32)));
        let (around_starts, around) = grouped(point_of.len(), corners);
        let mut surface =
            Self { points, point_of, normals, face_of, triangles, faces, starts, at, around_starts, around, creases, extent, bodies: 0 };
        for point in 0..surface.points.len() as u32 {
            let here = surface.faces_at(point);
            for a in &here {
                for b in here.iter().filter(|b| *b != a) {
                    let touches = &mut surface.faces[*a as usize].touches;
                    if let Err(place) = touches.binary_search(b) {
                        touches.insert(place, *b);
                    }
                }
            }
        }
        surface.count_bodies();
        Some(surface)
    }

    fn count_bodies(&mut self) {
        let mut parent: Vec<u32> = (0..self.faces.len() as u32).collect();
        for (face, other) in self.faces.iter().enumerate().flat_map(|(i, f)| f.touches.iter().map(move |t| (i as u32, *t))) {
            let (a, b) = (root(&mut parent, face), root(&mut parent, other));
            parent[a.max(b) as usize] = a.min(b);
        }
        let mut number = vec![NONE; self.faces.len()];
        for face in 0..self.faces.len() {
            let first = root(&mut parent, face as u32) as usize;
            if number[first] == NONE {
                number[first] = self.bodies;
                self.bodies += 1;
            }
            self.faces[face].body = number[first];
        }
    }

    /// The solids of this mesh, with their boxes in thousandths of `size`.
    fn marks(&self, size: f32) -> Vec<PartMark> {
        let mut all = vec![(0u64, Extent::EMPTY); self.bodies as usize];
        for face in &self.faces {
            let body = &mut all[face.body as usize];
            body.0 = body.0.wrapping_add(face.key);
            body.1.grow(face.extent.low);
            body.1.grow(face.extent.high);
        }
        all.iter()
            .enumerate()
            .map(|(place, (mesh, extent))| {
                let part = |c: f32| (c / size * 1_000.0).round() as i32;
                let ([low_x, low_y, low_z], [high_x, high_y, high_z]) = (extent.low.map(part), extent.high.map(part));
                PartMark { mesh: *mesh, spot: 0, kind: 0, place: place as u32, low_x, low_y, low_z, high_x, high_y, high_z }
            })
            .collect()
    }

    fn vertices_at(&self, point: u32) -> &[u32] {
        &self.at[self.starts[point as usize] as usize..self.starts[point as usize + 1] as usize]
    }

    fn triangles_at(&self, vertex: u32) -> &[u32] {
        &self.around[self.around_starts[vertex as usize] as usize..self.around_starts[vertex as usize + 1] as usize]
    }

    /// Sorted, each once.
    fn faces_at(&self, point: u32) -> Vec<u32> {
        let mut faces: Vec<u32> = self.vertices_at(point).iter().map(|v| self.face_of[*v as usize]).collect();
        faces.sort_unstable();
        faces.dedup();
        faces
    }

    /// Which way a face looks at one of its points.
    fn normal(&self, point: u32, face: u32) -> V3 {
        let mut sum = [0.0; 3];
        for v in self.vertices_at(point).iter().filter(|v| self.face_of[**v as usize] == face) {
            sum = add(sum, self.normals[*v as usize], 1.0);
        }
        let size = length(sum).max(1e-6);
        sum.map(|c| c / size)
    }

    /// The vertex of a point that belongs to a face, or any.
    fn vertex(&self, point: u32, face: u32) -> u32 {
        let here = self.vertices_at(point);
        here.iter().copied().find(|v| self.face_of[*v as usize] == face).or(here.first().copied()).unwrap_or(0)
    }

    pub fn position(&self, vertex: u32) -> V3 {
        self.points[self.point_of[vertex as usize] as usize]
    }

    pub fn vertex_count(&self) -> usize {
        self.point_of.len()
    }

    pub fn place(&self, place: &Place) -> V3 {
        place.corners.iter().zip(place.shares).fold([0.0; 3], |sum, (v, share)| add(sum, self.position(*v), share))
    }
}

/// The nearest point to `p` on the triangle `a`, `b`, `c`, as shares of its corners. In any number of dimensions.
fn nearest_share<const N: usize>(p: &[f32; N], a: &[f32; N], b: &[f32; N], c: &[f32; N]) -> ([f32; 3], f32) {
    let minus = |x: &[f32; N], y: &[f32; N]| -> [f32; N] { std::array::from_fn(|i| x[i] - y[i]) };
    let (ab, ac, ap) = (minus(b, a), minus(c, a), minus(p, a));
    let (d1, d2) = (dot(&ab, &ap), dot(&ac, &ap));
    let shares = 'found: {
        if d1 <= 0.0 && d2 <= 0.0 {
            break 'found [1.0, 0.0, 0.0];
        }
        let bp = minus(p, b);
        let (d3, d4) = (dot(&ab, &bp), dot(&ac, &bp));
        if d3 >= 0.0 && d4 <= d3 {
            break 'found [0.0, 1.0, 0.0];
        }
        let vc = d1 * d4 - d3 * d2;
        if vc <= 0.0 && d1 >= 0.0 && d3 <= 0.0 {
            let v = d1 / (d1 - d3).max(1e-20);
            break 'found [1.0 - v, v, 0.0];
        }
        let cp = minus(p, c);
        let (d5, d6) = (dot(&ab, &cp), dot(&ac, &cp));
        if d6 >= 0.0 && d5 <= d6 {
            break 'found [0.0, 0.0, 1.0];
        }
        let vb = d5 * d2 - d1 * d6;
        if vb <= 0.0 && d2 >= 0.0 && d6 <= 0.0 {
            let w = d2 / (d2 - d6).max(1e-20);
            break 'found [1.0 - w, 0.0, w];
        }
        let va = d3 * d6 - d5 * d4;
        if va <= 0.0 && d4 >= d3 && d5 >= d6 {
            let w = (d4 - d3) / ((d4 - d3) + (d5 - d6)).max(1e-20);
            break 'found [0.0, 1.0 - w, w];
        }
        let sum = va + vb + vc;
        if !(sum > 0.0) {
            break 'found [1.0, 0.0, 0.0];
        }
        [va / sum, vb / sum, vc / sum]
    };
    let mut off = 0.0;
    for i in 0..N {
        let d = p[i] - (a[i] * shares[0] + b[i] * shares[1] + c[i] * shares[2]);
        off += d * d;
    }
    (shares, off)
}

/// Points of many dimensions, sorted so the nearest few are found without looking at them all.
struct Tree<const N: usize> {
    points: Vec<([f32; N], u32)>,
    axes: Vec<u8>,
}

impl<const N: usize> Tree<N> {
    fn new(mut points: Vec<([f32; N], u32)>) -> Self {
        let mut axes = vec![0; points.len()];
        Self::split(&mut points, &mut axes);
        Self { points, axes }
    }

    fn split(points: &mut [([f32; N], u32)], axes: &mut [u8]) {
        if points.len() < 2 {
            return;
        }
        let (mut low, mut high) = ([f32::INFINITY; N], [f32::NEG_INFINITY; N]);
        for (p, _) in points.iter() {
            for i in 0..N {
                low[i] = low[i].min(p[i]);
                high[i] = high[i].max(p[i]);
            }
        }
        let axis = (0..N).max_by(|a, b| (high[*a] - low[*a]).total_cmp(&(high[*b] - low[*b]))).unwrap_or(0);
        let middle = points.len() / 2;
        points.select_nth_unstable_by(middle, |a, b| a.0[axis].total_cmp(&b.0[axis]).then(a.1.cmp(&b.1)));
        axes[middle] = axis as u8;
        let (left, right) = points.split_at_mut(middle);
        let (left_axes, right_axes) = axes.split_at_mut(middle);
        Self::split(left, left_axes);
        Self::split(&mut right[1..], &mut right_axes[1..]);
    }

    /// The nearest three, nearest first.
    fn nearest(&self, p: &[f32; N]) -> [(f32, u32); 3] {
        let mut best = [(f32::INFINITY, NONE); 3];
        self.search(0, self.points.len(), p, &mut best);
        best
    }

    fn search(&self, from: usize, to: usize, p: &[f32; N], best: &mut [(f32, u32); 3]) {
        if from >= to {
            return;
        }
        let middle = from + (to - from) / 2;
        let (point, item) = &self.points[middle];
        let off: f32 = p.iter().zip(point).map(|(a, b)| (a - b) * (a - b)).sum();
        if off < best[2].0 {
            best[2] = (off, *item);
            best.sort_unstable_by(|a, b| a.0.total_cmp(&b.0));
        }
        let axis = usize::from(self.axes[middle]);
        let side = p[axis] - point[axis];
        let (near, far) = if side < 0.0 { ((from, middle), (middle + 1, to)) } else { ((middle + 1, to), (from, middle)) };
        self.search(near.0, near.1, p, best);
        if side * side < best[2].0 {
            self.search(far.0, far.1, p, best);
        }
    }
}

/// For each face of `new` the face of `old` that it was, each used once. A solid that stayed in its place has only its
/// own faces to choose from, so one that comes, goes or moves takes nothing from it.
///
/// `None` when solids only came or only went: they fade, and the others, which are the same in both, stand still.
fn partners(new: &Surface, old: &Surface) -> Option<Vec<u32>> {
    let size = old.extent.size().max(new.extent.size());
    let (stayed, taken) = unchanged_parts(&new.marks(size), &old.marks(size));
    if stayed.iter().any(Option::is_none) != taken.contains(&false) {
        return None;
    }
    let can_be = |n: &Face, o: &Face| match stayed[n.body as usize] {
        Some(body) => body == o.body,
        None => !taken[o.body as usize],
    };
    // Faces with the same triangles in the same places are sure.
    let theirs: HashMap<u64, u32> = old.faces.iter().enumerate().map(|(j, o)| (o.key, j as u32)).collect();
    let mut kept = vec![NONE; new.faces.len()];
    let mut is_kept = vec![false; old.faces.len()];
    for (i, n) in new.faces.iter().enumerate() {
        if let Some(j) = theirs.get(&n.key).filter(|j| can_be(n, &old.faces[**j as usize]) && !is_kept[**j as usize]) {
            kept[i] = *j;
            is_kept[*j as usize] = true;
        }
    }
    let unlike = |n: &Face, o: &Face| {
        let turned = length(sub(n.normal, o.normal));
        // A model grows from its origin or as a whole; either way a face that kept its place is itself.
        let moved = length(sub(n.middle, o.middle)).min(length(sub(new.extent.onto(&old.extent, n.middle), o.middle)));
        let grown = (n.area.max(1e-12) / o.area.max(1e-12)).ln().abs();
        let stretched = (n.extent.size() / o.extent.size()).ln().abs();
        1.5 * turned + 2.0 * moved / size + 0.2 * grown + 0.3 * stretched
    };
    let mut pairs: Vec<(f32, u32, u32)> = Vec::new();
    for (i, n) in new.faces.iter().enumerate().filter(|(i, _)| kept[*i] == NONE) {
        let from = pairs.len();
        let free = old.faces.iter().enumerate().filter(|(j, o)| !is_kept[*j] && can_be(n, o));
        pairs.extend(free.map(|(j, o)| (unlike(n, o), i as u32, j as u32)).filter(|p| p.0 < UNLIKE));
        // The likeliest few are enough, and keep the list short.
        pairs[from..].sort_unstable_by(|a, b| a.0.total_cmp(&b.0));
        pairs.truncate(from + 12);
    }
    let mut to_old = kept.clone();
    // First each face by itself, then again with what its neighbours turned out to be.
    for round in 0..3 {
        let mut ranked: Vec<(f32, u32, u32)> = pairs
            .iter()
            .map(|&(cost, n, o)| {
                if round == 0 {
                    return (cost, n, o);
                }
                let (mine, theirs) = (&new.faces[n as usize].touches, &old.faces[o as usize].touches);
                let kept = mine.iter().filter(|t| theirs.binary_search(&to_old[**t as usize]).is_ok()).count();
                (cost + 1.0 - kept as f32 / mine.len().max(theirs.len()).max(1) as f32, n, o)
            })
            .collect();
        ranked.sort_unstable_by(|a, b| a.0.total_cmp(&b.0).then((a.1, a.2).cmp(&(b.1, b.2))));
        let mut taken = is_kept.clone();
        to_old.copy_from_slice(&kept);
        for (_, n, o) in ranked {
            if to_old[n as usize] == NONE && !taken[o as usize] {
                to_old[n as usize] = o;
                taken[o as usize] = true;
            }
        }
    }
    Some(to_old)
}

/// What a face of the old mesh offers to search in.
struct Inside {
    tree: Tree<6>,
}

struct Along {
    tree: Tree<9>,
    /// Creases at each point of this curve.
    next: HashMap<u32, Vec<u32>>,
}

/// Where the vertices of a new mesh were on the old one.
pub struct Origins {
    pub places: Vec<Place>,
    /// How far the shape the glide starts from is from the old one, in shares of its volume and its area.
    pub unlike: [f32; 2],
}

/// `None` when no part of the new mesh changed but for solids that came or went, or when time ran out before every
/// point had a place. After that, what there is only gets better, and the best so far is taken.
pub fn origins(new: &Surface, old: &Surface, by: Deadline) -> Option<Origins> {
    // The usual case of a small change: the same triangles in other places.
    if new.triangles == old.triangles && new.point_of == old.point_of {
        let places = (0..new.vertex_count() as u32).map(Place::at).collect();
        return Some(Origins { places, unlike: [0.0; 2] });
    }
    let to_old = partners(new, old)?;
    by.left()?;
    let mut matched = Matcher { turn: TURN, new, old, to_old: &to_old, insides: BTreeMap::new(), curves: BTreeMap::new(), corners: BTreeMap::new(), kept: HashMap::new() };
    matched.keep();
    matched.index();
    let mut found = spread(new.points.len(), by, |point| matched.point(point))?;
    let before = size(old, |v| old.position(v));
    let mut best: Option<(Vec<Place>, [f32; 2])> = None;
    for round in 0..=SETTLINGS {
        if round > 0 && matched.settle(&mut found, by).is_none() {
            break;
        }
        let mut whole = found.clone();
        matched.grow(&mut whole);
        let places: Vec<Place> = (0..new.vertex_count() as u32)
            .map(|v| {
                let Some(found) = whole[new.point_of[v as usize] as usize] else { return Place::at(0) };
                let face = to_old.get(new.face_of[v as usize] as usize).copied().unwrap_or(NONE);
                Place { corners: found.points.map(|p| old.vertex(p, face)), shares: found.shares }
            })
            .collect();
        let after = size(new, |v| old.place(&places[v as usize]));
        let unlike: [f32; 2] = std::array::from_fn(|i| ((after[i] - before[i]) / before[i].abs().max(1e-12)).abs() as f32);
        let is_done = unlike.iter().all(|u| *u < GOOD);
        let (left, last) = (unlike[0] + unlike[1], best.as_ref().map_or(f32::INFINITY, |b| b.1[0] + b.1[1]));
        if left < last {
            best = Some((places, unlike));
        }
        if is_done || !(left < last * WORTH) {
            break;
        }
    }
    let (places, unlike) = best.unwrap_or_default();
    Some(Origins { places, unlike })
}

/// Six times the volume and twice the area of a mesh with its vertices put somewhere.
fn size(surface: &Surface, at: impl Fn(u32) -> V3) -> [f64; 2] {
    let origin = surface.extent.low;
    surface.triangles.iter().fold([0.0; 2], |sum, t| {
        let [a, b, c] = t.map(|v| sub(at(v), origin));
        let across = cross(sub(b, a), sub(c, a));
        [sum[0] + f64::from(dot(&a, &across)), sum[1] + f64::from(length(across))]
    })
}

/// A place on the old mesh, by points.
#[derive(Clone, Copy)]
struct Found {
    points: [u32; 3],
    shares: [f32; 3],
}

impl Found {
    fn at(point: u32) -> Self {
        Self { points: [point; 3], shares: [1.0, 0.0, 0.0] }
    }
}

struct Matcher<'a> {
    /// How much a turned normal counts, in sizes of the face.
    turn: f32,
    new: &'a Surface,
    old: &'a Surface,
    to_old: &'a [u32],
    insides: BTreeMap<u32, Inside>,
    curves: BTreeMap<[u32; 2], Along>,
    corners: BTreeMap<Vec<u32>, Vec<u32>>,
    /// Points of the new mesh with only faces around them that did not change, and which point each was.
    kept: HashMap<u32, u32>,
}

impl Matcher<'_> {
    fn keep(&mut self) {
        let (new, old) = (self.new, self.old);
        let known: HashMap<[u32; 3], u32> = old.points.iter().enumerate().map(|(i, p)| (name(*p), i as u32)).collect();
        let is_same = |face: &u32| {
            let was = self.to_old[*face as usize];
            was != NONE && old.faces[was as usize].key == new.faces[*face as usize].key
        };
        for point in 0..new.points.len() as u32 {
            let faces = new.faces_at(point);
            if let Some(was) = known.get(&name(new.points[point as usize])).filter(|_| faces.iter().all(is_same)) {
                self.kept.insert(point, *was);
            }
        }
    }

    fn index(&mut self) {
        let old = self.old;
        let mut inside: BTreeMap<u32, Vec<([f32; 6], u32)>> = BTreeMap::new();
        for v in 0..old.vertex_count() as u32 {
            let face = old.face_of[v as usize];
            if face != NONE {
                inside.entry(face).or_default().push((self.old_inside(v), v));
            }
        }
        self.curves.clear();
        self.corners.clear();
        self.insides = inside.into_iter().map(|(face, points)| (face, Inside { tree: Tree::new(points) })).collect();
        let mut curves: BTreeMap<[u32; 2], HashMap<u32, Vec<u32>>> = BTreeMap::new();
        for crease in &old.creases {
            let ends = crease.map(|p| old.faces_at(p));
            let shared: Vec<u32> = ends[0].iter().copied().filter(|f| ends[1].contains(f)).collect();
            for (i, a) in shared.iter().enumerate() {
                for b in &shared[i + 1..] {
                    let next = curves.entry([*a, *b]).or_default();
                    next.entry(crease[0]).or_default().push(crease[1]);
                    next.entry(crease[1]).or_default().push(crease[0]);
                }
            }
        }
        for (pair, next) in curves {
            let mut points: Vec<_> = next.keys().map(|p| (self.old_along(*p, pair), *p)).collect();
            points.sort_unstable_by_key(|p| p.1);
            self.curves.insert(pair, Along { tree: Tree::new(points), next });
        }
        for point in 0..old.points.len() as u32 {
            let faces = old.faces_at(point);
            if faces.len() > 2 {
                self.corners.entry(faces).or_default().push(point);
            }
        }
    }

    fn old_inside(&self, vertex: u32) -> [f32; 6] {
        let size = self.old.faces[self.old.face_of[vertex as usize] as usize].extent.size();
        lifted(self.turn, self.old.position(vertex), size, &[self.old.normals[vertex as usize]])
    }

    fn old_along(&self, point: u32, pair: [u32; 2]) -> [f32; 9] {
        let size = self.old.faces[pair[0] as usize].extent.size().min(self.old.faces[pair[1] as usize].extent.size());
        lifted(self.turn, self.old.points[point as usize], size, &pair.map(|f| self.old.normal(point, f)))
    }

    /// Where a point of the new mesh would be if each of its faces only moved and stretched.
    fn guess(&self, point: u32, faces: &[u32]) -> V3 {
        let p = self.new.points[point as usize];
        let mut sum = [0.0; 3];
        for face in faces {
            let old = &self.old.faces[self.to_old[*face as usize] as usize];
            sum = add(sum, self.new.faces[*face as usize].extent.onto(&old.extent, p), 1.0 / faces.len() as f32);
        }
        sum
    }

    fn point(&self, point: u32) -> Option<Found> {
        if let Some(was) = self.kept.get(&point) {
            return Some(Found::at(*was));
        }
        let faces = self.new.faces_at(point);
        if faces.is_empty() || faces.iter().any(|f| self.to_old[*f as usize] == NONE) {
            return None;
        }
        let guess = self.guess(point, &faces);
        // In the order of the old faces, as everything of the old mesh is.
        let mut both: Vec<(u32, u32)> = faces.iter().map(|f| (self.to_old[*f as usize], *f)).collect();
        both.sort_unstable();
        let theirs: Vec<u32> = both.iter().map(|b| b.0).collect();
        if both.len() > 2 {
            let normals: Vec<V3> = both.iter().map(|b| self.new.normal(point, b.1)).collect();
            let size = theirs.iter().map(|f| self.old.faces[*f as usize].extent.size()).fold(f32::INFINITY, f32::min);
            let off = |p: u32| {
                let far = length(sub(self.old.points[p as usize], guess)) / size;
                let turned: f32 = theirs.iter().zip(&normals).map(|(f, n)| length(sub(self.old.normal(p, *f), *n))).sum();
                far + TURN * turned
            };
            if let Some(list) = self.corners.get(&theirs) {
                return list.iter().copied().min_by(|a, b| off(*a).total_cmp(&off(*b))).map(Found::at);
            }
        }
        if both.len() >= 2 {
            let mut best: Option<(f32, Found)> = None;
            for i in 0..both.len() {
                for j in i + 1..both.len() {
                    if let Some(found) = self.along(point, guess, [both[i], both[j]]) {
                        if best.is_none_or(|b| found.0 < b.0) {
                            best = Some(found);
                        }
                    }
                }
            }
            if let Some((_, found)) = best {
                return Some(found);
            }
        }
        self.inside(guess, self.new.normal(point, both[0].1), both[0].0)
    }

    /// Matching each point by itself puts some neighbours in the wrong order, which folds the surface where it is
    /// smooth and one place looks much like the next. So let each follow the points around it, and look again near
    /// there. A stretched or moved surface keeps its shape in this, because every point is midway between its
    /// neighbours already. Corners stay, as they are sure. `None` when time ran out, with nothing changed.
    fn settle(&mut self, found: &mut [Option<Found>], by: Deadline) -> Option<()> {
        let new = self.new;
        let faces: Vec<Vec<u32>> = (0..new.points.len() as u32).map(|p| new.faces_at(p)).collect();
        let kept = &self.kept;
        let free = |p: usize| found[p].is_some() && faces[p].len() < 3 && !kept.contains_key(&(p as u32));
        let old = self.old;
        let spot = |f: &Found| f.points.iter().zip(f.shares).fold([0.0; 3], |sum, (p, share)| add(sum, old.points[*p as usize], share));
        let mut moves: Vec<V3> =
            found.iter().zip(&new.points).map(|(f, p)| f.as_ref().map_or([0.0; 3], |f| sub(spot(f), *p))).collect();
        // A point on a crease follows the crease, and one inside a face all around it.
        let mut links: Vec<(u32, u32)> = new.creases.iter().filter(|c| found[c[0] as usize].is_some() && found[c[1] as usize].is_some()).map(|c| (c[0], c[1])).collect();
        for t in &new.triangles {
            let p = t.map(|v| new.point_of[v as usize]);
            for (a, b) in [(p[0], p[1]), (p[1], p[2]), (p[2], p[0])] {
                let inner = faces[a as usize].len() == 1 || faces[b as usize].len() == 1;
                if inner && found[a as usize].is_some() && found[b as usize].is_some() {
                    links.push((a, b));
                }
            }
        }
        for _ in 0..ROUNDS {
            by.left()?;
            let mut sums = vec![([0.0; 3], 0.0f32); moves.len()];
            for &(a, b) in &links {
                let near = 1.0 / length(sub(new.points[a as usize], new.points[b as usize])).max(1e-6);
                let creased = faces[a as usize].len() > 1 && faces[b as usize].len() > 1;
                for (to, from) in [(a, b), (b, a)] {
                    if creased || faces[to as usize].len() == 1 {
                        let sum = &mut sums[to as usize];
                        *sum = (add(sum.0, moves[from as usize], near), sum.1 + near);
                    }
                }
            }
            for (p, (sum, count)) in sums.iter().enumerate().filter(|(p, s)| s.1 > 0.0 && free(*p)) {
                moves[p] = add(moves[p].map(|c| c / 2.0), *sum, 0.5 / *count);
            }
        }
        self.turn = NEAR_TURN;
        self.index();
        let near = &*self;
        let again = spread(found.len(), by, |point| {
            let p = point as usize;
            if found[p].is_none() || faces[p].len() > 2 || near.kept.contains_key(&point) {
                return None;
            }
            let guess = add(new.points[p], moves[p], 1.0);
            let mut both: Vec<(u32, u32)> = faces[p].iter().map(|f| (near.to_old[*f as usize], *f)).collect();
            both.sort_unstable();
            match both[..] {
                [one] => near.inside(guess, new.normal(point, one.1), one.0),
                [one, other] => near.along(point, guess, [one, other]).map(|f| f.1),
                _ => None,
            }
        })?;
        for (found, again) in found.iter_mut().zip(again) {
            *found = again.or(*found);
        }
        Some(())
    }

    fn along(&self, point: u32, guess: V3, pair: [(u32, u32); 2]) -> Option<(f32, Found)> {
        let key = pair.map(|p| p.0);
        let curve = self.curves.get(&key)?;
        let size = self.old.faces[key[0] as usize].extent.size().min(self.old.faces[key[1] as usize].extent.size());
        let p: [f32; 9] = lifted(self.turn, guess, size, &pair.map(|f| self.new.normal(point, f.1)));
        let mut best: Option<(f32, Found)> = None;
        for (_, start) in curve.tree.nearest(&p).into_iter().filter(|n| n.1 != NONE) {
            let a = self.old_along(start, key);
            for end in curve.next.get(&start).into_iter().flatten() {
                let b = self.old_along(*end, key);
                let (shares, off) = nearest_share(&p, &a, &b, &b);
                if best.is_none_or(|found| off < found.0) {
                    best = Some((off, Found { points: [start, *end, *end], shares }));
                }
            }
        }
        best
    }

    fn inside(&self, guess: V3, normal: V3, face: u32) -> Option<Found> {
        let size = self.old.faces[face as usize].extent.size();
        let p: [f32; 6] = lifted(self.turn, guess, size, &[normal]);
        let mut best: Option<(f32, Found)> = None;
        for (_, vertex) in self.insides.get(&face)?.tree.nearest(&p).into_iter().filter(|n| n.1 != NONE) {
            for triangle in self.old.triangles_at(vertex) {
                let corners = self.old.triangles[*triangle as usize];
                let [a, b, c] = corners.map(|v| self.old_inside(v));
                let (shares, off) = nearest_share(&p, &a, &b, &c);
                if best.is_none_or(|found| off < found.0) {
                    best = Some((off, Found { points: corners.map(|v| self.old.point_of[v as usize]), shares }));
                }
            }
        }
        best.map(|b| b.1)
    }

    /// Give the points of faces that were not there a place to grow from: the edge the face replaced, or the
    /// middle of the ring where it meets the rest.
    fn grow(&self, found: &mut [Option<Found>]) {
        let new = self.new;
        // Points without a place, joined along triangles.
        let mut next: BTreeMap<u32, Vec<u32>> = BTreeMap::new();
        for t in &new.triangles {
            let p = t.map(|v| new.point_of[v as usize]);
            for (a, b) in [(p[0], p[1]), (p[1], p[2]), (p[2], p[0])] {
                if found[a as usize].is_none() && found[b as usize].is_none() {
                    next.entry(a).or_default().push(b);
                    next.entry(b).or_default().push(a);
                }
            }
        }
        let known = |faces: &[u32]| -> Vec<u32> { faces.iter().copied().filter(|f| self.to_old[*f as usize] != NONE).collect() };
        // Rings: points that also touch a face with a partner, joined along edges.
        let mut place: BTreeMap<u32, Found> = BTreeMap::new();
        let mut seen: HashMap<u32, ()> = HashMap::new();
        for start in next.keys() {
            if known(&new.faces_at(*start)).is_empty() || seen.contains_key(start) {
                continue;
            }
            let (mut ring, mut stack) = (Vec::new(), vec![*start]);
            seen.insert(*start, ());
            while let Some(point) = stack.pop() {
                ring.push(point);
                let mine = known(&new.faces_at(point));
                for other in &next[&point] {
                    let theirs = known(&new.faces_at(*other));
                    if theirs.iter().any(|f| mine.contains(f)) && seen.insert(*other, ()).is_none() {
                        stack.push(*other);
                    }
                }
            }
            // Beside two faces that met in an edge before, as a bevel is: grow out of that edge.
            let mut beside: Vec<u32> = ring.iter().flat_map(|p| new.faces_at(*p)).collect();
            beside.extend(beside.clone().iter().flat_map(|f| new.faces[*f as usize].touches.clone()));
            beside.sort_unstable();
            beside.dedup();
            let mine = known(&new.faces_at(*start))[0];
            let guess = |p: u32| self.guess(p, &[mine]);
            let edge = beside.iter().filter(|f| **f != mine && self.to_old[**f as usize] != NONE).find_map(|f| {
                let (a, b) = (self.to_old[mine as usize], self.to_old[*f as usize]);
                self.curves.get(&[a.min(b), a.max(b)])
            });
            if let Some(curve) = edge {
                for point in &ring {
                    let p = guess(*point);
                    let nearest = curve.next.iter().flat_map(|(a, ends)| ends.iter().map(move |b| (*a, *b))).map(|(a, b)| {
                        let (from, to) = (self.old.points[a as usize], self.old.points[b as usize]);
                        let (shares, off) = nearest_share(&p, &from, &to, &to);
                        (off, a, b, shares)
                    });
                    if let Some((_, a, b, shares)) = nearest.min_by(|x, y| x.0.total_cmp(&y.0).then((x.1, x.2).cmp(&(y.1, y.2)))) {
                        place.insert(*point, Found { points: [a, b, b], shares });
                    }
                }
                continue;
            }
            let share = 1.0 / ring.len() as f32;
            let middle = ring.iter().fold([0.0; 3], |sum, p| add(sum, guess(*p), share));
            if let Some(from) = self.nearest_in(middle, self.to_old[mine as usize]) {
                ring.iter().for_each(|p| _ = place.insert(*p, from));
            }
        }
        // A solid that touches nothing that was there grows from the nearest point that was.
        let mut looked: HashMap<u32, ()> = HashMap::new();
        for start in next.keys() {
            if looked.insert(*start, ()).is_some() {
                continue;
            }
            let (mut body, mut stack) = (Vec::new(), vec![*start]);
            let mut is_joined = false;
            while let Some(point) = stack.pop() {
                body.push(point);
                is_joined |= place.contains_key(&point);
                stack.extend(next[&point].iter().filter(|other| looked.insert(**other, ()).is_none()));
            }
            if is_joined {
                continue;
            }
            let share = 1.0 / body.len() as f32;
            let middle = body.iter().fold([0.0; 3], |sum, p| add(sum, new.points[*p as usize], share));
            let off = |p: &u32| length(sub(self.old.points[*p as usize], middle));
            if let Some(from) = (0..self.old.points.len() as u32).min_by(|a, b| off(a).total_cmp(&off(b))) {
                body.iter().for_each(|p| _ = place.insert(*p, Found::at(from)));
            }
        }
        // Everything further in follows the nearest ring.
        let mut queue: std::collections::VecDeque<u32> = place.keys().copied().collect();
        while let Some(point) = queue.pop_front() {
            let from = place[&point];
            for other in &next[&point] {
                if !place.contains_key(other) {
                    place.insert(*other, from);
                    queue.push_back(*other);
                }
            }
        }
        for (point, slot) in found.iter_mut().enumerate().filter(|(_, slot)| slot.is_none()) {
            *slot = place.get(&(point as u32)).copied();
        }
    }

    /// The nearest place in a face, whichever way it looks there.
    fn nearest_in(&self, p: V3, face: u32) -> Option<Found> {
        let old = self.old;
        let corners = |t: &[u32; 3]| t.map(|v| old.point_of[v as usize]);
        old.triangles
            .iter()
            .filter(|t| old.face_of[t[0] as usize] == face)
            .map(|t| {
                let [a, b, c] = corners(t).map(|p| old.points[p as usize]);
                let (shares, off) = nearest_share(&p, &a, &b, &c);
                (off, Found { points: corners(t), shares })
            })
            .min_by(|a, b| a.0.total_cmp(&b.0))
            .map(|b| b.1)
    }
}

/// A position in sizes of a face, with the ways its faces look there.
fn lifted<const N: usize>(turn: f32, p: V3, size: f32, normals: &[V3]) -> [f32; N] {
    std::array::from_fn(|i| if i < 3 { p[i] / size } else { turn * normals[i / 3 - 1][i % 3] })
}
