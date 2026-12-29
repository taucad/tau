//! Holds what is drawn into something else and has no joint: a pin, a screw, a hinge's leaf.

use openrscad_geom::Kernel as _;

use super::*;

/// The share of a body that has to be inside another before it is held by it. What stands on something, or is drawn a little
/// into it, stays loose.
const DRAWN_IN: f64 = 0.05;

impl Reader<'_> {
    /// Such a body can go nowhere, and a solver would throw it out. Each is held by the heaviest that it is in.
    pub(super) fn drawn_in(&mut self) {
        let count = self.world.bodies.len();
        let mut is_joined = vec![false; count];
        for joint in &self.world.joints {
            is_joined[joint.body] = true;
            joint.carrier.into_iter().for_each(|body| is_joined[body] = true);
        }
        for tie in &self.world.ties {
            tie.hold.bodies().into_iter().flatten().flatten().for_each(|body| is_joined[body] = true);
        }
        let solids: Vec<Option<Mesh>> = self.world.bodies.iter().map(whole).collect();
        let boxes: Vec<Option<(Vector, Vector)>> = solids.iter().map(|solid| Some(bounds(&solid.as_ref()?.verts))).collect();
        // The heavier holds the lighter, so nothing is held in a ring.
        let weight = |body: usize| {
            let Body { kind, mass, .. } = &self.world.bodies[body];
            (if *kind == Kind::Fixed { f64::INFINITY } else { mass.kilograms }, count - body)
        };
        let is_heavier = |one: usize, other: usize| {
            let ((a, i), (b, j)) = (weight(one), weight(other));
            a.total_cmp(&b).then(i.cmp(&j)).is_gt()
        };
        let (mut held, mut apart) = (Vec::new(), Vec::new());
        for body in 0..count {
            if is_joined[body] || self.world.bodies[body].kind == Kind::Fixed {
                continue;
            }
            let (Some(solid), Some((low, high))) = (&solids[body], boxes[body]) else { continue };
            let near = (0..count)
                .filter(|other| *other != body)
                .filter(|other| !self.world.apart.contains(&[body.min(*other), body.max(*other)]))
                .filter(|other| boxes[*other].is_some_and(|(from, to)| (0..3).all(|i| low[i] < to[i] && from[i] < high[i])));
            let is_in = |other: &usize| {
                let Some(holder) = &solids[*other] else { return false };
                let shared = openrscad_geom::RustManifoldKernel::new().intersection(vec![solid.clone(), holder.clone()]);
                shared.is_ok_and(|shared| shared.volume() > DRAWN_IN * solid.volume())
            };
            let around: Vec<usize> = near.filter(is_in).collect();
            let heavier = around.iter().copied().filter(|other| is_heavier(*other, body));
            let Some(holder) = heavier.reduce(|one, other| if is_heavier(one, other) { one } else { other }) else { continue };
            held.push((body, holder));
            // A hinge's leaf is in the box and in its lid, and must not push either away.
            apart.extend(around.into_iter().map(|other| [body, other]));
        }
        self.part(apart);
        for (body, holder) in held {
            let (name, by) = (self.world.bodies[body].name.clone(), self.world.bodies[holder].name.clone());
            self.warn(&name, format!("it is drawn into {by} and has no joint, so it is held there; give it a joint to let it move"));
            self.world.joints.push(Joint {
                name: format!("{name}.held"),
                carrier: Some(holder),
                body,
                motion: Motion::Hold,
                at: self.world.bodies[body].place.at,
                axis: along(2),
                position: 0.0,
                drive: None,
                friction: 0.0,
            });
        }
    }
}

/// The meshes that a body collides with as one solid, in the world. A body of plain shapes was made for physics, and its
/// author said what holds it.
fn whole(body: &Body) -> Option<Mesh> {
    let meshes: Vec<Mesh> = body
        .shapes
        .iter()
        .filter_map(|shape| {
            let Form::Mesh(surface) = &shape.form else { return None };
            let place = body.place.after(&shape.place);
            let mut mesh = Mesh::new();
            mesh.verts = surface.points.iter().map(|point| times(place.apply(*point), 1.0 / MILLIMETRE)).collect();
            mesh.tris = surface.triangles.clone();
            Some(mesh)
        })
        .collect();
    if meshes.is_empty() { None } else { openrscad_geom::RustManifoldKernel::new().union(meshes).ok() }
}

fn bounds(points: &[Vector]) -> (Vector, Vector) {
    points.iter().fold(([f64::INFINITY; 3], [f64::NEG_INFINITY; 3]), |(low, high), point| {
        (std::array::from_fn(|i| low[i].min(point[i])), std::array::from_fn(|i| high[i].max(point[i])))
    })
}
