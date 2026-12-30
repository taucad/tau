//! How far the triangles of a model are from the exact faces they were made for (D515).
//!
//! Nothing here decides. `find.rs` proposes a distance for each triangle, `near.rs` checks it as Lean proved it
//! (`specs/geometry/Faces.lean`), and `protocol/faces.rs` puts the answers together, as Kani proved it.

#[allow(dead_code, reason = "what refuses a distance is for claims about faces, which come next (D517)")]
pub mod find;
#[allow(dead_code, reason = "as above")]
pub mod near;

use crate::{FaceMet, FaceStray, FacesMet};
use find::Surface;

/// What rounding to whole ticks may hide, in ticks. A corner moves by less than one, and so does the place of its face. The
/// direction of an axis turns by less than 2⁻³⁰, and so does the slope of a cone, and each moves a face by less than 1.5 where
/// its triangles are.
const ROUNDED: u32 = 8;

/// How far the triangles of a model are from its exact faces. `faces` has the face each triangle is on, and `surfaces` has
/// nothing for a free-form one.
pub fn stray(points: &[[f64; 3]], triangles: &[[u32; 3]], faces: &[u32], surfaces: &[Option<Surface>]) -> FaceStray {
    let corners = |triangle: &[u32; 3]| {
        let [a, b, c] = triangle.map(|corner| points.get(corner as usize).copied());
        Some([a?, b?, c?])
    };
    // Around the triangles of each face. Seen from the middle of it, the numbers stay small.
    let mut around = vec![([f64::MAX; 3], [f64::MIN; 3]); surfaces.len()];
    for (triangle, face) in triangles.iter().zip(faces) {
        let (Some(corners), Some((low, high))) = (corners(triangle), around.get_mut(*face as usize)) else { continue };
        for point in corners {
            for axis in 0..3 {
                low[axis] = low[axis].min(point[axis]);
                high[axis] = high[axis].max(point[axis]);
            }
        }
    }
    let exact: Vec<_> = surfaces
        .iter()
        .zip(around)
        .map(|(surface, (low, high))| Some(surface.as_ref()?.face(std::array::from_fn(|axis| f64::midpoint(low[axis], high[axis])))))
        .collect();
    let met = |place: usize, triangle: &[u32; 3]| {
        let face = match faces.get(place).and_then(|face| exact.get(*face as usize)) {
            Some(Some(Some(face))) => face,
            Some(None) => return FaceMet::FreeForm,
            _ => return FaceMet::Open,
        };
        let found = corners(triangle).and_then(|corners| {
            let [a, b, c] = corners.map(find::ticks);
            let corners = [a?, b?, c?];
            let (e, shown) = find::near(face, corners)?;
            face.is_near(e, &shown, corners).then(|| u32::try_from(e).ok()?.checked_add(ROUNDED))?
        });
        found.map_or(FaceMet::Open, FaceMet::Within)
    };
    triangles.iter().enumerate().fold(FacesMet::default(), |all, (place, triangle)| all.meet(met(place, triangle))).answer()
}
