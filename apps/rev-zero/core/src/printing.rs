//! What a 3D printer would have trouble with: undersides that nothing holds while they are laid, and feet too small to
//! stick to the bed. Each body is judged as it stands in the model.

use std::collections::HashMap;

use crate::inspect::{Body, Surface};
use crate::protocol::{prints_unheld, sticks_to_bed};

/// Within this of a body's lowest point a surface lies on the bed. As thick as a coarse first layer.
const FIRST_LAYER: f64 = 0.3;
/// Smaller undersides leave no mark that anybody would see.
const LEAST_AREA: f64 = 4.0;
/// Undersides named for one model.
const MOST: usize = 5;

type Flat = [f64; 2];

/// An underside that is flatter than 45 degrees, looked at from above.
struct Under {
    body: usize,
    area: f64,
    /// Area times middle.
    moment: Flat,
    min: [f64; 3],
    max: [f64; 3],
    around: f64,
    /// Edges with something below them: how long in all, which way they face, and how that lies to the origin.
    held: f64,
    facing: Flat,
    outward: f64,
}

/// A trouble, and the place in `bodies` of the one that has it.
pub(crate) fn troubles(mesh: &Surface, owner: &[usize], bodies: &[Body]) -> Vec<(usize, String)> {
    let corners = |t: &[u32; 3]| t.map(|v| mesh.verts[v as usize]);
    let body_of = |t: &[u32; 3]| owner[t[0] as usize];
    let mut contact = vec![0.0; bodies.len()];
    // What lies flatter than 45 degrees and faces down, but is not on the bed.
    let mut under: Vec<usize> = Vec::new();
    for (index, t) in mesh.tris.iter().enumerate() {
        let [a, b, c] = corners(t);
        let [u, v] = [b, c].map(|p| [p[0] - a[0], p[1] - a[1], p[2] - a[2]]);
        let n = [u[1] * v[2] - u[2] * v[1], u[2] * v[0] - u[0] * v[2], u[0] * v[1] - u[1] * v[0]];
        let long = (n[0] * n[0] + n[1] * n[1] + n[2] * n[2]).sqrt();
        // A bevel of exactly 45 degrees prints, so there is a little to spare.
        if long < 1e-12 || n[2] > -0.72 * long {
            continue;
        }
        let bed = bodies[body_of(t)].min(2) + FIRST_LAYER;
        if [a, b, c].iter().all(|p| p[2] <= bed) {
            contact[body_of(t)] -= n[2] / 2.0;
        } else {
            under.push(index);
        }
    }

    let edges = |t: &[u32; 3]| [(t[0], t[1], t[2]), (t[1], t[2], t[0]), (t[2], t[0], t[1])];
    let key = |a: u32, b: u32| (a.min(b), a.max(b));
    // For each edge of an underside, the undersides it belongs to and whether another face goes down from it.
    let mut known: HashMap<(u32, u32), (Vec<usize>, bool)> = HashMap::with_capacity(under.len() * 2);
    for (place, index) in under.iter().enumerate() {
        for (a, b, _) in edges(&mesh.tris[*index]) {
            known.entry(key(a, b)).or_default().0.push(place);
        }
    }
    let mut is_under = under.iter().copied().peekable();
    for (index, t) in mesh.tris.iter().enumerate() {
        if is_under.next_if_eq(&index).is_some() {
            continue;
        }
        for (a, b, c) in edges(t) {
            if let Some((_, held)) = known.get_mut(&key(a, b)) {
                let [a, b, c] = [a, b, c].map(|v| mesh.verts[v as usize][2]);
                let bed = bodies[body_of(t)].min(2) + FIRST_LAYER;
                *held |= c < a.min(b) - 1e-3 || a.max(b).max(c) <= bed;
            }
        }
    }

    // Those that share an edge are one.
    let mut parent: Vec<usize> = (0..under.len()).collect();
    fn root(parent: &mut [usize], mut index: usize) -> usize {
        while parent[index] != index {
            parent[index] = parent[parent[index]];
            index = parent[index];
        }
        index
    }
    for (places, _) in known.values() {
        for pair in places.windows(2) {
            let (a, b) = (root(&mut parent, pair[0]), root(&mut parent, pair[1]));
            parent[a.max(b)] = a.min(b);
        }
    }
    let mut found: HashMap<usize, Under> = HashMap::new();
    for (place, index) in under.iter().enumerate() {
        let t = &mesh.tris[*index];
        let [a, b, c] = corners(t);
        let one = found.entry(root(&mut parent, place)).or_insert_with(|| Under {
            body: body_of(t),
            area: 0.0,
            moment: [0.0; 2],
            min: a,
            max: a,
            around: 0.0,
            held: 0.0,
            facing: [0.0; 2],
            outward: 0.0,
        });
        let area = ((b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0])).abs() / 2.0;
        one.area += area;
        for axis in 0..2 {
            one.moment[axis] += area * (a[axis] + b[axis] + c[axis]) / 3.0;
        }
        for p in [a, b, c] {
            for axis in 0..3 {
                one.min[axis] = one.min[axis].min(p[axis]);
                one.max[axis] = one.max[axis].max(p[axis]);
            }
        }
        for (a, b, c) in edges(t) {
            let Some((places, held)) = known.get(&key(a, b)) else { continue };
            if places.len() > 1 {
                continue;
            }
            let [a, b, c] = [a, b, c].map(|v| mesh.verts[v as usize]);
            let along = [b[0] - a[0], b[1] - a[1]];
            // Across the edge, away from the underside, and as long as the edge.
            let mut out = [along[1], -along[0]];
            if out[0] * (c[0] - a[0]) + out[1] * (c[1] - a[1]) > 0.0 {
                out = out.map(|c| -c);
            }
            let long = along[0].hypot(along[1]);
            one.around += long;
            if *held {
                one.held += long;
                one.facing = [one.facing[0] + out[0], one.facing[1] + out[1]];
                one.outward += (out[0] * (a[0] + b[0]) + out[1] * (a[1] + b[1])) / 2.0;
            }
        }
    }

    let mut troubles: Vec<(usize, f64, String)> = Vec::new();
    for (body, area) in contact.iter().enumerate().filter(|(body, _)| bodies[*body].volume > 0.0) {
        let [area, foot] = [*area, bodies[body].foot()].map(|area| area.round() as u32);
        if !sticks_to_bed(area, foot) {
            let text = format!("lies on the bed with only {area} mm² of its {foot} mm², so it may come loose while it prints. Give it a flat side to lie on, or lay it another way.");
            troubles.push((body, f64::INFINITY, text));
        }
    }
    for one in found.into_values().filter(|one| one.area >= LEAST_AREA) {
        let middle = one.moment.map(|m| m / one.area);
        // Held on sides that face away from each other, and not only around a foot in its middle.
        let is_bridge = one.held > 0.0
            && one.facing[0].hypot(one.facing[1]) < 0.5 * one.held
            && one.outward - middle[0] * one.facing[0] - middle[1] * one.facing[1] > 0.0;
        let sides = [one.max[0] - one.min[0], one.max[1] - one.min[1]];
        // A ring or a long bent strip is as wide as its area makes it, and a plain shape as its shorter side.
        let is_plain = one.area > 0.6 * sides[0] * sides[1];
        let wide = if is_plain { sides[0].min(sides[1]) } else { 2.0 * one.area / one.around.max(1e-9) };
        if !prints_unheld(wide, is_bridge) {
            let [low, high] = [one.min, one.max].map(|p| p.map(|c| format!("{:.1}", c + 0.0)).join(", "));
            let what = if is_bridge { "spans" } else { "hangs out" };
            let text = format!("has an underside that {what} about {wide:.0} mm with nothing below it, between ({low}) and ({high}). It would need supports. Bevel it at 45 degrees, make it narrower, or lay the part another way.");
            troubles.push((one.body, one.area, text));
        }
    }
    troubles.sort_by(|a, b| b.1.total_cmp(&a.1).then_with(|| a.2.cmp(&b.2)));
    troubles.truncate(MOST);
    troubles.into_iter().map(|(body, _, text)| (body, text)).collect()
}
