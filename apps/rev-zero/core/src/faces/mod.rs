//! How far the triangles of a model are from the exact faces they were made for (D515).
//!
//! Nothing here decides. `find.rs` proposes a distance for each triangle and each side of one, `near.rs` and `edge.rs` check it
//! as Lean proved it (`specs/geometry/Faces.lean`, `Edges.lean`), `around.rs` adds up what that leaves open about the volume, and `protocol/faces.rs` puts the answers together, as Kani
//! proved it.

pub mod around;
pub mod edge;

#[allow(dead_code, reason = "what refuses a distance is for claims about faces, which come next (D517)")]
pub mod find;
#[allow(dead_code, reason = "as above")]
pub mod near;

use std::collections::{HashMap, HashSet};

use crate::{FaceMet, FaceStray, FacesMet};
use find::Surface;

/// What rounding to whole ticks may hide, in ticks. A corner moves by less than one, and so does the place of its face. The
/// direction of an axis turns by less than 2⁻³⁰, and so does the slope of a cone, and each moves a face by less than 1.5 where
/// its triangles are.
const ROUNDED: u32 = 8;

/// The triangles of a model, and the exact faces and edges they were made for. In millimetres.
pub struct Skin<'a> {
    pub points: &'a [[f64; 3]],
    pub triangles: &'a [[u32; 3]],
    /// The face each triangle is on.
    pub faces: &'a [u32],
    /// Nothing for a free-form one.
    pub surfaces: &'a [Option<Surface>],
    pub sides: Vec<Side<'a>>,
}

/// A side of a triangle that follows an exact edge.
pub struct Side<'a> {
    pub face: u32,
    pub ends: [u32; 2],
    /// The edge lies between these. None when it has none.
    pub controls: &'a [[f64; 3]],
    /// By how much the model leaves open where the edge is.
    pub tolerance: f64,
}

fn corners<const N: usize>(points: &[[f64; 3]], places: [u32; N]) -> Option<[[f64; 3]; N]> {
    let found = places.map(|place| points.get(place as usize).copied());
    found.iter().all(Option::is_some).then(|| found.map(Option::unwrap_or_default))
}

/// How far each triangle is from its face.
fn met(points: &[[f64; 3]], triangles: &[[u32; 3]], faces: &[u32], surfaces: &[Option<Surface>]) -> Vec<FaceMet> {
    // Around the triangles of each face. Seen from the middle of it, the numbers stay small.
    let mut around = vec![([f64::MAX; 3], [f64::MIN; 3]); surfaces.len()];
    for (triangle, face) in triangles.iter().zip(faces) {
        let (Some(corners), Some((low, high))) = (corners(points, *triangle), around.get_mut(*face as usize)) else { continue };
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
    let met = |(place, triangle): (usize, &[u32; 3])| {
        let face = match faces.get(place).and_then(|face| exact.get(*face as usize)) {
            Some(Some(Some(face))) => face,
            Some(None) => return FaceMet::FreeForm,
            _ => return FaceMet::Open,
        };
        let found = corners(points, *triangle).and_then(|corners| {
            let [a, b, c] = corners.map(find::ticks);
            let corners = [a?, b?, c?];
            let (e, shown) = find::near(face, corners)?;
            face.is_near(e, &shown, corners).then(|| u32::try_from(e).ok()?.checked_add(ROUNDED))?
        });
        found.map_or(FaceMet::Open, FaceMet::Within)
    };
    triangles.iter().enumerate().map(met).collect()
}

/// How far a side is from its edge.
fn side_met(points: &[[f64; 3]], side: &Side<'_>) -> FaceMet {
    if side.controls.is_empty() {
        return FaceMet::FreeForm;
    }
    let found = corners(points, side.ends).and_then(|ends| {
        let [a, b] = ends.map(find::ticks);
        let (a, b) = (a?, b?);
        let controls = side.controls.iter().map(|control| find::ticks(*control)).collect::<Option<Vec<_>>>()?;
        let (e, pins) = find::side(a, b, &controls)?;
        let open = find::ticks([side.tolerance, 0.0, 0.0])?[0];
        edge::is_near(e, a, b, &pins).then(|| u32::try_from(e.checked_add(open)?).ok()?.checked_add(ROUNDED))?
    });
    found.map_or(FaceMet::Open, FaceMet::Within)
}

/// How far the triangles of a model are from its exact faces.
pub fn stray(points: &[[f64; 3]], triangles: &[[u32; 3]], faces: &[u32], surfaces: &[Option<Surface>]) -> FaceStray {
    met(points, triangles, faces, surfaces).into_iter().fold(FacesMet::default(), FacesMet::meet).answer()
}

/// For each face, how far the exact skin of the model is at most from the triangles of that face, up to its edges.
pub fn skin(skin: &Skin<'_>) -> Vec<FaceStray> {
    let Skin { points, triangles, faces, surfaces, sides } = skin;
    let mut all = vec![FacesMet::default(); surfaces.len()];
    let mut meet = |face: u32, met: FaceMet| {
        if let Some(all) = all.get_mut(face as usize) {
            *all = all.meet(met);
        }
    };
    let edges: HashMap<_, _> = sides
        .iter()
        .flat_map(|side| {
            let ([a, b], met) = (side.ends, side_met(points, side));
            [((side.face, a, b), met), ((side.face, b, a), met)]
        })
        .collect();
    let around = |(triangle, face): (&[u32; 3], &u32)| {
        let ([a, b, c], face) = (*triangle, *face);
        [(face, a, b), (face, b, c), (face, c, a)]
    };
    let mut ways: HashMap<_, u32> = HashMap::new();
    for side in triangles.iter().zip(*faces).flat_map(around) {
        *ways.entry(side).or_default() += 1;
    }
    for ((face, a, b), times) in &ways {
        let back = ways.get(&(*face, *b, *a)).copied().unwrap_or(0);
        meet(*face, FaceMet::of_side(*times, back, edges.get(&(*face, *a, *b)).copied()));
    }
    for (met, face) in met(points, triangles, faces, surfaces).into_iter().zip(*faces) {
        meet(*face, met);
    }
    let tight = |surface: &Option<Surface>| surface.as_ref().and_then(Surface::tight).map(|size| (size * near::TICKS) as u32);
    all.into_iter().zip(*surfaces).map(|(all, surface)| all.answer().where_round(tight(surface))).collect()
}

/// A triangle in ticks, and how far the exact skin is at most from it.
pub type Known = (u32, [near::P; 3]);

/// Each triangle with its number. `far` is what [`skin`] says of each face. None when a face has no number, or something is too
/// large. A triangle that rounding made into a line, or into a place, goes round nothing. It is left out, and its distance is lent
/// to those beside it.
pub fn known(points: &[[f64; 3]], triangles: &[[u32; 3]], faces: &[u32], far: &[FaceStray]) -> Option<Vec<Known>> {
    let mut all: Vec<Known> = Vec::with_capacity(triangles.len());
    let (mut lines, mut lent) = (HashMap::new(), HashSet::new());
    for (triangle, face) in triangles.iter().zip(faces) {
        let FaceStray::Within(e) = *far.get(*face as usize)? else { return None };
        let [a, b, c] = corners(points, *triangle)?.map(find::ticks);
        let corners = [a?, b?, c?];
        let mut ends = corners;
        ends.sort_unstable();
        if ends[0] == ends[1] || ends[1] == ends[2] {
            let known: &mut u32 = lines.entry((ends[0], ends[2])).or_default();
            *known = e.max(*known);
        } else {
            all.push((e, corners));
        }
    }
    for (e, [a, b, c]) in &mut all {
        for (from, to) in [(*a, *b), (*b, *c), (*c, *a), (*a, *a), (*b, *b), (*c, *c)] {
            let line = (from.min(to), from.max(to));
            if let Some(known) = lines.get(&line) {
                *e = (*e).max(*known);
                lent.insert(line);
            }
        }
    }
    (lent.len() == lines.len()).then_some(all)
}

/// Between which two numbers the volume of the exact solid lies, in cubic millimetres. The mesh has to be closed and go round no
/// place twice.
pub fn volume(known: &[Known]) -> Option<[f64; 2]> {
    let shown = known.iter().map(|(e, corners)| {
        let (most, shown) = find::around((*e).into(), *corners)?;
        Some((i64::from(*e), most, shown, *corners))
    });
    let (six, slack) = around::between(shown.collect::<Option<Vec<_>>>()?)?;
    let size = |six: i128| six as f64 / (6.0 * near::TICKS.powi(3));
    Some([size(six - slack), size(six + slack)])
}
