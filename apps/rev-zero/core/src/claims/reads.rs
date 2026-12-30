//! What a claim about a region reads of a mesh, step by step as `specs/geometry/Reads.lean` proves it: the triangles that reach
//! the region, and how often one point of it is wound round. Two meshes that read the same hold the same points of the region,
//! so an answer for the one is an answer for the other, whatever was changed elsewhere (`Geo.reads_sound`, `Geo.reads_wall`).
//!
//! Proved in `specs/geometry/Reads.lean`, and compared by the example `triangles`.

use super::triangles::{Mesh, P, Zone, is_ring};

/// A triangle by its corners alone, whatever list those stand in.
pub type Tri = [P; 3];

#[derive(Debug, PartialEq, Hash)]
pub struct Reads {
    pub zone: Zone,
    pub hole: Option<i64>,
    pub at: P,
    /// Not only whether the point is inside: it can be in two bodies at once, and then a wall ends in material and not in air
    /// (`Geo.inside_is_not_enough`).
    pub winds: i64,
    /// Those that no plane keeps out, each from its least corner, in order.
    pub faces: Vec<Tri>,
}

/// Named from its least corner, so that it does not matter from which one a kernel began.
fn from_least([a, b, c]: Tri) -> Tri {
    if a <= b && a <= c {
        [a, b, c]
    } else if b <= c {
        [b, c, a]
    } else {
        [c, a, b]
    }
}

fn listed(faces: impl Iterator<Item = Tri>) -> Vec<Tri> {
    let mut faces: Vec<Tri> = faces.map(from_least).collect();
    faces.sort_unstable();
    faces
}

/// The mesh has to be closed. `plane` looks for a plane that keeps a triangle out of the zone; one that does not only leaves one
/// more in. `None` when the ray from the point is not fair, or the point not in the zone.
pub fn reads(mesh: &Mesh, zone: &Zone, hole: Option<i64>, at: P, along: P, mut plane: impl FnMut(Tri) -> P) -> Option<Reads> {
    let is_out = |plane: P, corners: Tri| zone.is_parted(plane, corners) || hole.is_some_and(|hole| zone.is_in_hole(hole, corners));
    if !zone.holds(at) {
        return None;
    }
    let winds = mesh.winds(along, at)?;
    let faces = mesh.faces.iter().map(|face| mesh.corners_of(*face)).filter(|corners| !is_out(plane(*corners), *corners));
    Some(Reads { zone: *zone, hole, at, winds, faces: listed(faces) })
}

/// For a zone with a hole the point has to be the first of such a ring, which joins all of the wall.
pub fn goes_round(zone: &Zone, hole: i64, points: &[P], half: usize) -> bool {
    let ring: Vec<[i64; 2]> = points.iter().map(|point| zone.across(*point)).collect();
    hole >= 0
        && zone.round.iter().filter(|round| **round).count() == 2
        && is_ring(hole, &ring, half)
        && points.iter().all(|point| zone.holds(*point))
}

/// The triangles that are not within the zone. That nothing is outside reads these alone (`Geo.outside_same`).
pub fn outside(mesh: &Mesh, zone: &Zone) -> Vec<Tri> {
    let is_within = |corners: &Tri| corners.iter().all(|corner| zone.has(*corner));
    listed(mesh.faces.iter().map(|face| mesh.corners_of(*face)).filter(|corners| !is_within(corners)))
}

/// All of them, for a claim that reads the whole.
pub fn all(mesh: &Mesh) -> Vec<Tri> {
    listed(mesh.faces.iter().map(|face| mesh.corners_of(*face)))
}
