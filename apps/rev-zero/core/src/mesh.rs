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

impl PartMesh {
    pub(crate) fn new(raw: &Mesh, crease_cosine: f64) -> Self {
        // Seams come out of the kernel as duplicate vertices; without a weld every seam draws an edge.
        let mesh = raw.welded(1e-7);
        let corner = |index: u32| mesh.verts[index as usize];
        // Length is twice the area, so summing these weights a normal by face area.
        let weighted: Vec<[f64; 3]> = mesh
            .tris
            .iter()
            .map(|t| cross(subtract(corner(t[1]), corner(t[0])), subtract(corner(t[2]), corner(t[0]))))
            .collect();
        let unit: Vec<[f64; 3]> = weighted.iter().map(|n| normalized(*n)).collect();

        // Faces around each vertex, as one flat array with offsets.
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

        let mut vertices = Vec::with_capacity(mesh.verts.len() * 24);
        let mut indices = Vec::with_capacity(mesh.tris.len() * 12);
        let mut emitted: HashMap<(u32, [i16; 3]), u32> = HashMap::with_capacity(mesh.verts.len());
        for (face, t) in mesh.tris.iter().enumerate() {
            for v in t {
                let mut sum = [0.0; 3];
                for other in &around[offsets[*v as usize]..offsets[*v as usize + 1]] {
                    if dot(unit[face], unit[*other as usize]) >= crease_cosine {
                        let n = weighted[*other as usize];
                        sum = [sum[0] + n[0], sum[1] + n[1], sum[2] + n[2]];
                    }
                }
                let normal = normalized(sum);
                let key = (*v, normal.map(|c| (c * 32_000.0).round() as i16));
                let next = emitted.len() as u32;
                let index = *emitted.entry(key).or_insert_with(|| {
                    push_f32(&mut vertices, corner(*v));
                    push_f32(&mut vertices, normal);
                    next
                });
                indices.extend_from_slice(&index.to_le_bytes());
            }
        }

        Self {
            vertices,
            indices,
            edges: feature_edges(&mesh, &unit, crease_cosine),
            triangle_count: mesh.tris.len() as u32,
        }
    }

    /// Bytes held by the buffers.
    pub(crate) fn byte_count(&self) -> usize {
        self.vertices.len() + self.indices.len() + self.edges.len()
    }
}

/// Creases and open boundaries, sorted so equal meshes give equal bytes.
fn feature_edges(mesh: &Mesh, unit: &[[f64; 3]], crease_cosine: f64) -> Vec<u8> {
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
                .all(|w| dot(unit[w[0].2 as usize], unit[w[1].2 as usize]) >= crease_cosine);
        if !smooth {
            push_f32(&mut out, mesh.verts[group[0].0 as usize]);
            push_f32(&mut out, mesh.verts[group[0].1 as usize]);
        }
    }
    out
}
