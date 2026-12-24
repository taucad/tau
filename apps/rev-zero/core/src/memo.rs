//! Booleans that remember their steps, so a change to one feature redoes only the steps that
//! feature takes part in.
//!
//! OpenRSCAD already keeps every subtree. That does not help the commonest slow model: one body
//! with many cuts or bosses, where one changed feature used to unite all of them again. Here a
//! long union is folded as a tree whose groups are chosen by the operands themselves
//! ([`joins_group`]), so a changed, added or removed feature leaves the other groups as they
//! were. A result depends only on the operands and never on earlier edits.

use std::collections::HashMap;
use std::sync::{Mutex, MutexGuard, PoisonError};

use manifold_rust::cancel::CancelToken;
use manifold_rust::csg_tree::CsgNode;
use manifold_rust::manifold::Manifold;
use manifold_rust::types::{Error, MeshGL64, OpType};
use openrscad_geom::{GeomError, Kernel, Mesh, RustManifoldKernel};
use sha2::{Digest, Sha256};

use crate::kernel::Stop;
use crate::protocol::joins_group;

/// Names a solid by what it is made of. It never leaves memory.
type Name = [u8; 16];

/// Bytes a kept solid takes for each of its triangles: three half-edges, the normals, the
/// triangle's origin and its share of the vertices.
const BYTES_PER_TRIANGLE: usize = 200;
/// Builds a step stays after its last use.
const LIFETIME: u64 = 8;

struct Kept {
    solid: Manifold,
    last_used: u64,
}

#[derive(Default)]
struct Memory {
    kept: HashMap<Name, Kept>,
    generation: u64,
}

#[derive(Default)]
pub(crate) struct Memo {
    steps: Mutex<Memory>,
}

fn name(parts: &[&[u8]]) -> Name {
    let mut hasher = Sha256::new();
    for part in parts {
        hasher.update(part);
    }
    let digest: [u8; 32] = hasher.finalize().into();
    std::array::from_fn(|i| digest[i])
}

fn name_of(mesh: &Mesh) -> Name {
    let mut bytes = Vec::with_capacity(16 + mesh.verts.len() * 24 + mesh.tris.len() * 12);
    bytes.extend_from_slice(&(mesh.verts.len() as u64).to_le_bytes());
    for value in mesh.verts.as_flattened() {
        bytes.extend_from_slice(&value.to_bits().to_le_bytes());
    }
    for index in mesh.tris.as_flattened() {
        bytes.extend_from_slice(&index.to_le_bytes());
    }
    name(&[&bytes])
}

fn checked(solid: Manifold) -> Result<Manifold, GeomError> {
    match solid.status() {
        Error::NoError => Ok(solid),
        Error::Cancelled => Err(GeomError::Cancelled),
        status => Err(GeomError::Kernel(status.to_string())),
    }
}

fn to_solid(mesh: &Mesh) -> Result<Manifold, GeomError> {
    // Seams arrive as duplicate vertices, and the kernel needs shared edges.
    let mesh = mesh.welded(1e-7);
    checked(Manifold::from_mesh_gl64(&MeshGL64 {
        num_prop: 3,
        vert_properties: mesh.verts.as_flattened().to_vec(),
        tri_verts: mesh.tris.as_flattened().iter().map(|i| u64::from(*i)).collect(),
        ..MeshGL64::default()
    }))
}

fn to_mesh(solid: &Manifold) -> Mesh {
    let mesh = solid.get_mesh_gl64(-1);
    let stride = (mesh.num_prop as usize).max(3);
    Mesh {
        verts: mesh.vert_properties.chunks_exact(stride).map(|p| [p[0], p[1], p[2]]).collect(),
        tris: mesh.tri_verts.as_chunks::<3>().0.iter().map(|t| [t[0] as u32, t[1] as u32, t[2] as u32]).collect(),
    }
}

impl Memo {
    /// A panic can leave a step half written, so a poisoned memory starts again empty.
    fn lock(&self) -> MutexGuard<'_, Memory> {
        self.steps.lock().unwrap_or_else(|poisoned: PoisonError<_>| {
            let mut steps = poisoned.into_inner();
            *steps = Memory::default();
            self.steps.clear_poison();
            steps
        })
    }

    fn recall(&self, name: Name, make: impl FnOnce() -> Result<Manifold, GeomError>) -> Result<Manifold, GeomError> {
        {
            let mut steps = self.lock();
            let generation = steps.generation;
            if let Some(kept) = steps.kept.get_mut(&name) {
                kept.last_used = generation;
                return Ok(kept.solid.clone());
            }
        }
        let solid = make()?;
        let mut steps = self.lock();
        let last_used = steps.generation;
        steps.kept.insert(name, Kept { solid: solid.clone(), last_used });
        Ok(solid)
    }

    fn leaf(&self, mesh: &Mesh) -> Result<(Name, Manifold), GeomError> {
        let name = name_of(mesh);
        Ok((name, self.recall(name, || to_solid(mesh))?))
    }

    /// The booleans, until `stop` says so. The steps that finished by then stay.
    pub fn until(&self, stop: &Stop) -> Steps<'_> {
        Steps { memo: self, token: stop.token() }
    }

    /// Mark the end of a build: drop steps no recent build used, then the oldest until the rest
    /// fits. Returns the bytes that stay.
    pub fn trim(&self, budget: usize) -> usize {
        let mut steps = self.lock();
        let oldest = steps.generation.saturating_sub(LIFETIME);
        steps.generation += 1;
        steps.kept.retain(|_, kept| kept.last_used >= oldest);
        let bytes = |kept: &Kept| kept.solid.num_tri() * BYTES_PER_TRIANGLE;
        let mut held: usize = steps.kept.values().map(bytes).sum();
        if held > budget {
            let mut order: Vec<(u64, Name)> = steps.kept.iter().map(|(name, kept)| (kept.last_used, *name)).collect();
            order.sort_unstable();
            for (_, name) in order {
                if held <= budget {
                    break;
                }
                held -= steps.kept.remove(&name).as_ref().map_or(0, bytes);
            }
        }
        held
    }

    pub fn clear(&self) {
        *self.lock() = Memory::default();
    }
}

/// [`Memo`] as a kernel for one build.
pub(crate) struct Steps<'a> {
    memo: &'a Memo,
    token: CancelToken,
}

impl Steps<'_> {
    /// One operation over two or more solids. For `Subtract` the first is the base.
    fn apply(&self, step: OpType, of: &[(Name, Manifold)]) -> Result<(Name, Manifold), GeomError> {
        let code = [step as u8];
        let mut parts: Vec<&[u8]> = vec![&code];
        parts.extend(of.iter().map(|(name, _)| name.as_slice()));
        let name = name(&parts);
        let solid = self.memo.recall(name, || {
            // The tree joins solids that are apart without a boolean.
            let solids = of.iter().map(|(_, solid)| CsgNode::leaf(solid.as_impl().clone())).collect();
            checked(Manifold::from_impl(CsgNode::op_n(step, solids).evaluate_with_token(Some(&self.token))))
        })?;
        Ok((name, solid))
    }

    fn join(&self, step: OpType, mut group: Vec<(Name, Manifold)>) -> Result<(Name, Manifold), GeomError> {
        match group.pop() {
            Some(only) if group.is_empty() => Ok(only),
            last => {
                group.extend(last);
                self.apply(step, &group)
            }
        }
    }

    /// Fold the operands level by level. Every group but the last has at least two members, so
    /// each level is at most half the one below, plus one.
    fn fold(&self, step: OpType, meshes: &[Mesh]) -> Result<Option<(Name, Manifold)>, GeomError> {
        let mut level = Vec::with_capacity(meshes.len());
        for mesh in meshes.iter().filter(|m| !m.is_empty()) {
            level.push(self.memo.leaf(mesh)?);
        }
        while level.len() > 1 {
            let mut next = Vec::with_capacity(level.len().div_ceil(2));
            let mut group = Vec::new();
            for item in level {
                let last = item.0[0];
                group.push(item);
                if !joins_group(group.len() as u32, last) {
                    next.push(self.join(step, std::mem::take(&mut group))?);
                }
            }
            if !group.is_empty() {
                next.push(self.join(step, group)?);
            }
            level = next;
        }
        Ok(level.pop())
    }
}

impl Kernel for Steps<'_> {
    fn id(&self) -> &'static str {
        "manifold-rust-steps"
    }

    fn union(&self, meshes: Vec<Mesh>) -> Result<Mesh, GeomError> {
        Ok(self.fold(OpType::Add, &meshes)?.map(|(_, solid)| to_mesh(&solid)).unwrap_or_default())
    }

    fn difference(&self, base: Mesh, tools: Vec<Mesh>) -> Result<Mesh, GeomError> {
        if base.is_empty() {
            return Ok(base);
        }
        let base = self.memo.leaf(&base)?;
        // Subtracting the united tools once is far cheaper than going over the base for each.
        let (_, solid) = match self.fold(OpType::Add, &tools)? {
            None => base,
            Some(tools) => self.apply(OpType::Subtract, &[base, tools])?,
        };
        Ok(to_mesh(&solid))
    }

    fn intersection(&self, meshes: Vec<Mesh>) -> Result<Mesh, GeomError> {
        if meshes.iter().any(Mesh::is_empty) {
            return Ok(Mesh::new());
        }
        Ok(self.fold(OpType::Intersect, &meshes)?.map(|(_, solid)| to_mesh(&solid)).unwrap_or_default())
    }

    fn hull(&self, meshes: Vec<Mesh>) -> Result<Mesh, GeomError> {
        RustManifoldKernel::new().hull(meshes)
    }

    fn cancel_token(&self) -> Option<&CancelToken> {
        Some(&self.token)
    }
}
