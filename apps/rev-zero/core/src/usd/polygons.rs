//! Geometry that is already in the USD file.

use std::hash::Hasher as _;

use openrscad_geom::Mesh;
use openusd::usd::Prim;
use openusd::vt::Value;

use crate::engine::EngineError;
use crate::kernel::{Identity, KeyHasher, Recipe, Region, Shape, ShapeKey, Stop};
use crate::parts::DisplayMode;

const IDENTITY: Identity = Identity { id: "usd-mesh", version: "1" };

pub(super) struct Polygons {
    key: ShapeKey,
    pub mesh: Mesh,
}

/// The mesh of a prim. `None` when it is not one, or does not hold together.
pub(super) fn recipe(prim: &Prim) -> openusd::Result<Option<Polygons>> {
    if !prim.is_a("Mesh")? {
        return Ok(None);
    }
    let read = |name: &str| prim.attribute(name).get::<Value>();
    let (Some(Value::Vec3fVec(points)), Some(Value::IntVec(counts)), Some(Value::IntVec(indices))) =
        (read("points")?, read("faceVertexCounts")?, read("faceVertexIndices")?)
    else {
        return Ok(None);
    };
    let flipped = matches!(read("orientation")?, Some(Value::Token(side)) if side == "leftHanded");
    let verts: Vec<[f64; 3]> = points.iter().map(|p| <[f32; 3]>::from(*p).map(f64::from)).collect();
    let mut tris = Vec::with_capacity(indices.len());
    let mut rest = &indices[..];
    for count in counts {
        let Some((face, after)) = usize::try_from(count).ok().and_then(|count| rest.split_at_checked(count)) else {
            return Ok(None);
        };
        rest = after;
        let corner = |i: i32| u32::try_from(i).ok().filter(|i| (*i as usize) < verts.len());
        for pair in face.get(1..).unwrap_or_default().windows(2) {
            let (Some(a), Some(b), Some(c)) = (corner(face[0]), corner(pair[0]), corner(pair[1])) else {
                return Ok(None);
            };
            tris.push(if flipped { [a, c, b] } else { [a, b, c] });
        }
    }
    let mut hasher = KeyHasher::new(IDENTITY);
    hasher.write_usize(verts.len());
    verts.as_flattened().iter().for_each(|v| hasher.write_u64(v.to_bits()));
    tris.as_flattened().iter().for_each(|i| hasher.write_u32(*i));
    Ok(Some(Polygons { key: hasher.key(), mesh: Mesh { verts, tris } }))
}

impl Recipe for Polygons {
    fn key(&self) -> ShapeKey {
        self.key
    }

    fn build(&self, _stop: &Stop) -> Result<Shape, EngineError> {
        let regions = Region::new(&self.mesh, None, DisplayMode::Solid).into_iter().collect();
        Ok(Shape { regions, ..Shape::default() })
    }
}
