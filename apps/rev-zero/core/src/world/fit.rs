//! Lets hollow things be hollow: cuts what collides into convex pieces, because a solver takes every mesh for its hull.

use std::collections::HashMap;
use std::hash::{DefaultHasher, Hash, Hasher};
use std::sync::Arc;

use openrscad_geom::{Kernel as _, Mesh};

use super::pose::{Vector, bounds, length, less};
use super::{Form, MILLIMETRE, Surface, World};
use crate::solids::{Hull, Shape as Outline, Solids, Unfit};

/// The share of a part's size that its pieces may stand off from it, and the least and the most of that in millimetres. It
/// has to be less than the play between things that go into each other.
const OFF: f64 = 0.02;
const LEAST: f64 = 0.1;
const MOST: f64 = 0.6;
/// The most pieces to a part. More cost more at every step.
const PIECES: usize = 64;
/// A part that fills this much of its hull is as good as its hull.
const FULL: f64 = 0.9;

/// Cuts the parts of a world that are hollow. A single body touches nothing but the floor, which only meets its hull, so it
/// stays whole: put all that is tried together into one world first. `solids` keeps the pieces for the next time, and
/// stopping it ends this too, with what is left as hulls. Tells what does not fit closely.
pub fn fit(world: &mut World, solids: &Solids) -> Vec<String> {
    let mut problems = Vec::new();
    if world.bodies.len() + world.softs.len() < 2 {
        return problems;
    }
    let mut known: HashMap<*const Surface, Vec<Arc<Surface>>> = HashMap::new();
    for shape in world.bodies.iter_mut().flat_map(|body| &mut body.shapes) {
        let Form::Mesh(surface) = &shape.form else { continue };
        if shape.is_filled {
            continue;
        }
        if let Some(pieces) = known.get(&Arc::as_ptr(surface)) {
            shape.pieces.clone_from(pieces);
            continue;
        }
        let points = surface.points.iter().map(|point| point.map(|c| c / MILLIMETRE)).collect();
        let outline = Outline { points, triangles: surface.triangles.clone() };
        if is_full(&outline) {
            continue;
        }
        let long = size(&outline.points);
        let within = (long * OFF).clamp(LEAST, MOST);
        match solids.hulls(key(surface), &outline, within, PIECES) {
            Ok(hulls) => {
                if hulls.within > within * 1.001 {
                    problems.push(format!("{}: it is touched up to {:.1} mm away from where it is", shape.name, hulls.within));
                }
                if hulls.pieces.len() > 1 {
                    shape.pieces = hulls.pieces.iter().map(|hull| Arc::new(metres(hull))).collect();
                }
            }
            Err(Unfit::Stopped) => problems.push(format!("{}: it is touched as if it were filled, for want of time", shape.name)),
            Err(problem) => problems.push(format!("{}: it is touched as if it were filled, because {problem}", shape.name)),
        }
        known.insert(Arc::as_ptr(surface), shape.pieces.clone());
    }
    problems
}

/// Whether a part has next to nothing hollow.
fn is_full(outline: &Outline) -> bool {
    let mut mesh = Mesh::new();
    mesh.verts.clone_from(&outline.points);
    mesh.tris.clone_from(&outline.triangles);
    let hull = openrscad_geom::RustManifoldKernel::new().hull(vec![mesh]);
    hull.is_ok_and(|hull| outline.volume() > FULL * hull.volume())
}

/// From corner to corner of the box around it.
fn size(points: &[Vector]) -> f64 {
    let (low, high) = bounds(points);
    length(less(high, low))
}

fn metres(hull: &Hull) -> Surface {
    Surface { points: hull.points.iter().map(|point| point.map(|c| c * MILLIMETRE)).collect(), triangles: hull.triangles.clone() }
}

/// The same for the same shape, also after the file was read anew.
fn key(surface: &Surface) -> u64 {
    let mut hasher = DefaultHasher::new();
    surface.points.iter().flatten().for_each(|c| c.to_bits().hash(&mut hasher));
    surface.triangles.hash(&mut hasher);
    hasher.finish()
}
