//! Turns a kernel mesh into GPU buffers: crease-aware normals and feature edges.

use std::collections::HashMap;

use openrscad_geom::Mesh;

/// Faces meeting at less than this angle shade smoothly and draw no edge.
/// Below 30°, so a 12-sided cylinder still reads as faceted.
pub(crate) const CREASE_COSINE: f64 = 0.906_307_787; // 25°

/// One part's GPU-ready geometry, in millimetres and the part's own space.
#[derive(uniffi::Record, Clone, Debug, PartialEq)]
pub struct PartMesh {
    /// Interleaved little-endian `f32`: position xyz, normal xyz (24 bytes a vertex).
    pub vertices: Vec<u8>,
    /// Little-endian `u32`, three per triangle.
    pub indices: Vec<u8>,
    /// Little-endian `f32`: two xyz points per feature edge (24 bytes an edge).
    pub edges: Vec<u8>,
    pub triangle_count: u32,
}

fn subtract(a: [f64; 3], b: [f64; 3]) -> [f64; 3] {
    [a[0] - b[0], a[1] - b[1], a[2] - b[2]]
}

fn cross(a: [f64; 3], b: [f64; 3]) -> [f64; 3] {
    [
        a[1] * b[2] - a[2] * b[1],
        a[2] * b[0] - a[0] * b[2],
        a[0] * b[1] - a[1] * b[0],
    ]
}

fn dot(a: [f64; 3], b: [f64; 3]) -> f64 {
    a[0] * b[0] + a[1] * b[1] + a[2] * b[2]
}

fn normalized(v: [f64; 3]) -> [f64; 3] {
    let length = dot(v, v).sqrt();
    if length > 0.0 {
        v.map(|c| c / length)
    } else {
        [0.0, 0.0, 1.0]
    }
}

fn push_f32(out: &mut Vec<u8>, values: [f64; 3]) {
    for value in values {
        out.extend_from_slice(&(value as f32).to_le_bytes());
    }
}

/// What the faces of a mesh say about its normals.
struct Faces {
    /// Length is twice the area, so summing these weights a normal by face area.
    weighted: Vec<[f64; 3]>,
    unit: Vec<[f64; 3]>,
    /// Faces around each vertex, as one flat array with offsets.
    offsets: Vec<usize>,
    around: Vec<u32>,
    crease_cosine: f64,
}

/// Each face's normal, as long as twice its area.
fn weighted(verts: &[[f64; 3]], tris: &[[u32; 3]]) -> Vec<[f64; 3]> {
    let corner = |index: u32| verts[index as usize];
    tris.iter()
        .map(|t| cross(subtract(corner(t[1]), corner(t[0])), subtract(corner(t[2]), corner(t[0]))))
        .collect()
}

impl Faces {
    fn of(mesh: &Mesh, crease_cosine: f64) -> Self {
        let weighted = weighted(&mesh.verts, &mesh.tris);
        let unit = weighted.iter().map(|n| normalized(*n)).collect();
        let mut offsets = vec![0usize; mesh.verts.len() + 1];
        for t in &mesh.tris {
            for v in t {
                offsets[*v as usize + 1] += 1;
            }
        }
        for i in 1..offsets.len() {
            offsets[i] += offsets[i - 1];
        }
        let mut cursor = offsets.clone();
        let mut around = vec![0u32; mesh.tris.len() * 3];
        for (face, t) in mesh.tris.iter().enumerate() {
            for v in t {
                around[cursor[*v as usize]] = face as u32;
                cursor[*v as usize] += 1;
            }
        }
        Self { weighted, unit, offsets, around, crease_cosine }
    }

    /// The faces around a corner that shade as one with this face of it.
    fn smooth(&self, vertex: u32, face: usize) -> impl Iterator<Item = u32> + '_ {
        let around = &self.around[self.offsets[vertex as usize]..self.offsets[vertex as usize + 1]];
        around.iter().copied().filter(move |other| dot(self.unit[face], self.unit[*other as usize]) >= self.crease_cosine)
    }
}

/// A normal from the faces that share it.
fn normal(weighted: &[[f64; 3]], faces: impl Iterator<Item = u32>) -> [f64; 3] {
    normalized(faces.fold([0.0; 3], |sum, face| {
        let n = weighted[face as usize];
        [sum[0] + n[0], sum[1] + n[1], sum[2] + n[2]]
    }))
}

impl PartMesh {
    pub(crate) fn new(raw: &Mesh, crease_cosine: f64) -> Self {
        // Seams come out of the kernel as duplicate vertices; without a weld every seam draws an edge.
        let mesh = raw.welded(1e-7);
        let faces = Faces::of(&mesh, crease_cosine);
        Self::split(&mesh, &faces, &feature_edges(&mesh, &faces), |_, _| ())
    }

    /// `made` hears of each vertex as it is made: which of the mesh it is, and a face that has it.
    fn split(mesh: &Mesh, faces: &Faces, creases: &[[u32; 2]], mut made: impl FnMut(u32, usize)) -> Self {
        let mut vertices = Vec::with_capacity(mesh.verts.len() * 24);
        let mut indices = Vec::with_capacity(mesh.tris.len() * 12);
        let mut emitted: HashMap<(u32, [i16; 3]), u32> = HashMap::with_capacity(mesh.verts.len());
        for (face, t) in mesh.tris.iter().enumerate() {
            for v in t {
                let normal = normal(&faces.weighted, faces.smooth(*v, face));
                let key = (*v, normal.map(|c| (c * 32_000.0).round() as i16));
                let next = emitted.len() as u32;
                let index = *emitted.entry(key).or_insert_with(|| {
                    push_f32(&mut vertices, mesh.verts[*v as usize]);
                    push_f32(&mut vertices, normal);
                    made(*v, face);
                    next
                });
                indices.extend_from_slice(&index.to_le_bytes());
            }
        }
        let mut edges = Vec::with_capacity(creases.len() * 24);
        creases.as_flattened().iter().for_each(|v| push_f32(&mut edges, mesh.verts[*v as usize]));
        Self { vertices, indices, edges, triangle_count: mesh.tris.len() as u32 }
    }

    /// Bytes held by the buffers.
    pub(crate) fn byte_count(&self) -> usize {
        self.vertices.len() + self.indices.len() + self.edges.len()
    }
}

/// Creases and open boundaries, sorted so equal meshes give equal bytes.
fn feature_edges(mesh: &Mesh, faces: &Faces) -> Vec<[u32; 2]> {
    let mut sides: Vec<(u32, u32, u32)> = Vec::with_capacity(mesh.tris.len() * 3);
    for (face, t) in mesh.tris.iter().enumerate() {
        for (a, b) in [(t[0], t[1]), (t[1], t[2]), (t[2], t[0])] {
            sides.push((a.min(b), a.max(b), face as u32));
        }
    }
    sides.sort_unstable();
    let mut out = Vec::new();
    for group in sides.chunk_by(|x, y| (x.0, x.1) == (y.0, y.1)) {
        let smooth = group.len() > 1
            && group
                .windows(2)
                .all(|w| dot(faces.unit[w[0].2 as usize], faces.unit[w[1].2 as usize]) >= faces.crease_cosine);
        if !smooth {
            out.push([group[0].0, group[0].1]);
        }
    }
    out
}

/// A mesh whose points move while its triangles stay. It gives the vertices of a [`PartMesh`] again, in the same order, so
/// that the indices on the graphics card still fit.
#[cfg(feature = "physics")]
pub(crate) struct Supple {
    /// For each vertex, which point of the raw mesh it is.
    points: Vec<u32>,
    /// The faces that each vertex has its normal from, as one flat array with offsets.
    offsets: Vec<usize>,
    faces: Vec<u32>,
    tris: Vec<[u32; 3]>,
    creases: Vec<[u32; 2]>,
}

#[cfg(feature = "physics")]
impl Supple {
    pub(crate) fn new(raw: &Mesh, crease_cosine: f64) -> Self {
        let mesh = raw.welded(1e-7);
        // A weld keeps the first of the points that it joins, and their order.
        let mut kept = mesh.verts.iter().peekable();
        let first: Vec<u32> = (0u32..).zip(&raw.verts).filter(|(_, at)| kept.next_if_eq(at).is_some()).map(|(index, _)| index).collect();
        let around = Faces::of(&mesh, crease_cosine);
        let creases = feature_edges(&mesh, &around);
        let (mut points, mut offsets, mut faces) = (Vec::new(), vec![0], Vec::new());
        PartMesh::split(&mesh, &around, &creases, |vertex, face| {
            points.push(first[vertex as usize]);
            faces.extend(around.smooth(vertex, face));
            offsets.push(faces.len());
        });
        let of_raw = |vertex: u32| first[vertex as usize];
        Self {
            points,
            offsets,
            faces,
            tris: mesh.tris.iter().map(|t| t.map(of_raw)).collect(),
            creases: creases.iter().map(|edge| edge.map(of_raw)).collect(),
        }
    }

    /// The same for a mesh that is drawn already, with its points: each place once.
    pub(crate) fn of(part: &PartMesh) -> (Self, Vec<[f64; 3]>) {
        let floats = |bytes: &[u8]| -> Vec<[u32; 3]> {
            let number = |four: &[u8]| u32::from_le_bytes([four[0], four[1], four[2], four[3]]);
            bytes.chunks_exact(12).map(|at| [number(&at[..4]), number(&at[4..8]), number(&at[8..])]).collect()
        };
        let mut known: HashMap<[u32; 3], u32> = HashMap::new();
        let mut places = Vec::new();
        let mut place = |at: [u32; 3]| {
            *known.entry(at).or_insert_with(|| {
                places.push(at.map(|c| f64::from(f32::from_bits(c))));
                places.len() as u32 - 1
            })
        };
        // Every second one is a normal.
        let points: Vec<u32> = floats(&part.vertices).into_iter().step_by(2).map(&mut place).collect();
        let creases = floats(&part.edges).chunks_exact(2).map(|edge| [place(edge[0]), place(edge[1])]).collect();
        let corners = floats(&part.indices);
        let mesh = Mesh { tris: corners.iter().map(|t| t.map(|corner| points[corner as usize])).collect(), verts: places };
        let around = Faces::of(&mesh, CREASE_COSINE);
        let mut first = vec![None; points.len()];
        for (face, corners) in corners.iter().enumerate() {
            corners.iter().for_each(|corner| first[*corner as usize] = first[*corner as usize].or(Some(face)));
        }
        let (mut offsets, mut faces) = (vec![0], Vec::new());
        for (point, face) in points.iter().zip(first) {
            faces.extend(face.into_iter().flat_map(|face| around.smooth(*point, face)));
            offsets.push(faces.len());
        }
        (Self { points, offsets, faces, tris: mesh.tris, creases }, mesh.verts)
    }

    /// The vertices and the edges with the raw points here, laid out as in [`PartMesh`].
    pub(crate) fn at(&self, points: &[[f64; 3]]) -> (Vec<u8>, Vec<u8>) {
        let weighted = weighted(points, &self.tris);
        let mut vertices = Vec::with_capacity(self.points.len() * 24);
        for (point, faces) in self.points.iter().zip(self.offsets.windows(2)) {
            push_f32(&mut vertices, points[*point as usize]);
            push_f32(&mut vertices, normal(&weighted, self.faces[faces[0]..faces[1]].iter().copied()));
        }
        let mut edges = Vec::with_capacity(self.creases.len() * 24);
        self.creases.as_flattened().iter().for_each(|point| push_f32(&mut edges, points[*point as usize]));
        (vertices, edges)
    }
}
