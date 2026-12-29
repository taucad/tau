//! What a machine shop could not cut from a block: places that no straight cutter reaches, inside corners sharper than
//! a turning cutter leaves them, and sealed hollows. It says nothing about how far a cutter has to reach.
//!
//! Nothing here decides: what a cutter comes to and what is worth a word are rules in `protocol::design`.

use std::collections::HashMap;

use crate::inspect::{Body, Point, Surface};
use crate::protocol::{cutter_comes_to, sharp_corner_counts, unreached_counts};
use crate::rays::Rays;

/// How far from the surface a look at it starts, so that it does not begin inside.
const OFF: f64 = 0.02;
/// Faces that meet at less than this are one curved face in the drawing: the cosine of 32 degrees.
const SMOOTH: f64 = 0.85;
/// Directions tried besides the three axes and straight at the face.
const TILTED: usize = 6;
/// Troubles named for one model.
const MOST: usize = 5;

fn dot(a: Point, b: Point) -> f64 {
    a[0] * b[0] + a[1] * b[1] + a[2] * b[2]
}

fn cross(a: Point, b: Point) -> Point {
    [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]]
}

fn minus(a: Point, b: Point) -> Point {
    std::array::from_fn(|axis| a[axis] - b[axis])
}

/// `from`, and `by` times `along` further.
fn on(from: Point, along: Point, by: f64) -> Point {
    std::array::from_fn(|axis| from[axis] + along[axis] * by)
}

fn unit(a: Point) -> Option<(Point, f64)> {
    let long = dot(a, a).sqrt();
    (long > 1e-9).then(|| (a.map(|c| c / long), long))
}

/// Places that lie together, and how large they are in all.
struct Spot {
    body: usize,
    amount: f64,
    min: Point,
    max: Point,
}

impl Spot {
    fn new(body: usize, at: Point) -> Self {
        Self { body, amount: 0.0, min: at, max: at }
    }

    fn take(&mut self, amount: f64, corners: &[Point]) {
        self.amount += amount;
        for p in corners {
            for axis in 0..3 {
                self.min[axis] = self.min[axis].min(p[axis]);
                self.max[axis] = self.max[axis].max(p[axis]);
            }
        }
    }

    fn place(&self) -> String {
        let [low, high] = [self.min, self.max].map(|p| p.map(|c| format!("{:.1}", c + 0.0)).join(", "));
        format!("between ({low}) and ({high})")
    }
}

/// An edge between two triangles that are not in one curved face.
struct Edge {
    ends: [Point; 2],
    along: Point,
    long: f64,
    faces: [usize; 2],
}

/// A trouble, and the place in `bodies` of the one that has it. `is_bought` passes over screws and the like.
pub(crate) fn troubles(
    mesh: &Surface,
    owner: &[usize],
    bodies: &[Body],
    is_bought: impl Fn(usize) -> bool,
) -> Vec<(usize, String)> {
    let body_of = |t: usize| owner[mesh.tris[t][0] as usize];
    let judged: Vec<bool> = bodies.iter().enumerate().map(|(id, body)| body.volume > 0.0 && !is_bought(id)).collect();
    let normals: Vec<Option<(Point, f64)>> = mesh
        .tris
        .iter()
        .map(|t| {
            let [a, b, c] = t.map(|v| mesh.verts[v as usize]);
            unit(cross(minus(b, a), minus(c, a)))
        })
        .collect();

    // Which way each corner turns, and the lines along which curved faces run, as the side of a hole does along its axis.
    let mut sides: HashMap<(u32, u32), (usize, u32)> = HashMap::with_capacity(mesh.tris.len());
    let mut lines: HashMap<(usize, [i32; 3]), f64> = HashMap::new();
    let mut inside: Vec<Edge> = Vec::new();
    for (index, t) in mesh.tris.iter().enumerate().filter(|(index, _)| judged[body_of(*index)]) {
        for (a, b, c) in [(t[0], t[1], t[2]), (t[1], t[2], t[0]), (t[2], t[0], t[1])] {
            let key = (a.min(b), a.max(b));
            let Some((other, _)) = sides.remove(&key) else {
                sides.insert(key, (index, c));
                continue;
            };
            let (Some((n, _)), Some((m, _))) = (normals[index], normals[other]) else { continue };
            let ends = [a, b].map(|v| mesh.verts[v as usize]);
            let Some((along, long)) = unit(minus(ends[1], ends[0])) else { continue };
            let turn = dot(n, m);
            if turn > SMOOTH {
                if turn < 0.9999 {
                    // Both ways along a line are one.
                    let sign = if along.iter().find(|c| c.abs() > 1e-3).is_some_and(|c| *c < 0.0) { -1.0 } else { 1.0 };
                    let line = along.map(|c| (c * sign * 100.0).round() as i32);
                    *lines.entry((body_of(index), line)).or_default() += long;
                }
            } else if dot(m, minus(mesh.verts[c as usize], ends[0])) > 1e-6 {
                inside.push(Edge { ends, along, long, faces: [index, other] });
            }
        }
    }
    let mut tilted: Vec<Vec<(f64, Point)>> = vec![Vec::new(); bodies.len()];
    for ((body, line), long) in lines {
        let is_axis = line.iter().filter(|c| c.abs() > 1).count() == 1;
        if let Some((line, _)) = unit(line.map(f64::from)).filter(|_| !is_axis) {
            tilted[body].push((long, line));
        }
    }
    for lines in &mut tilted {
        lines.sort_by(|a, b| b.0.total_cmp(&a.0).then_with(|| a.1.partial_cmp(&b.1).unwrap_or(std::cmp::Ordering::Equal)));
        lines.truncate(TILTED);
    }
    let ways = |body: usize| {
        let axes = [[0.0, 0.0, 1.0], [1.0, 0.0, 0.0], [0.0, 1.0, 0.0]];
        axes.into_iter().chain(tilted[body].iter().map(|(_, line)| *line)).flat_map(|way| [way, way.map(|c| -c)])
    };

    let rays = Rays::new(mesh, |t| judged[body_of(t)]);
    let is_free = |body: usize, from: Point, way: Point| !rays.hits(from, way, |t| body_of(t) == body);

    // Faces that a cutter comes to neither from above nor along their side.
    let hidden: Vec<usize> = (0..mesh.tris.len())
        .filter(|t| {
            let body = body_of(*t);
            let Some((n, _)) = normals[*t].filter(|_| judged[body]) else { return false };
            let [a, b, c] = mesh.tris[*t].map(|v| mesh.verts[v as usize]);
            let from = on(std::array::from_fn(|axis| (a[axis] + b[axis] + c[axis]) / 3.0), n, OFF);
            !is_free(body, from, n) && !ways(body).any(|way| cutter_comes_to(dot(n, way), || is_free(body, from, way)))
        })
        .collect();

    // Those that share a corner are one place.
    let mut parent: Vec<usize> = (0..hidden.len()).collect();
    fn root(parent: &mut [usize], mut index: usize) -> usize {
        while parent[index] != index {
            parent[index] = parent[parent[index]];
            index = parent[index];
        }
        index
    }
    let mut first: HashMap<u32, usize> = HashMap::new();
    for (place, t) in hidden.iter().enumerate() {
        for v in mesh.tris[*t] {
            let (a, b) = (root(&mut parent, *first.entry(v).or_insert(place)), root(&mut parent, place));
            parent[a.max(b)] = a.min(b);
        }
    }
    let mut unreached: HashMap<usize, Spot> = HashMap::new();
    for (place, t) in hidden.iter().enumerate() {
        let corners = mesh.tris[*t].map(|v| mesh.verts[v as usize]);
        let spot = unreached.entry(root(&mut parent, place)).or_insert_with(|| Spot::new(body_of(*t), corners[0]));
        spot.take(normals[*t].map_or(0.0, |(_, twice)| twice / 2.0), &corners);
    }

    // Inside corners that only a cutter standing along them would come to, and that is round.
    let mut sharp: HashMap<usize, (usize, Spot)> = HashMap::new();
    for edge in inside.iter().filter(|edge| sharp_corner_counts(edge.long)) {
        let body = body_of(edge.faces[0]);
        let [Some((n, _)), Some((m, _))] = edge.faces.map(|t| normals[t]) else { continue };
        let middle = on(edge.ends[0], edge.along, edge.long / 2.0);
        let from = on(on(middle, n, OFF), m, OFF);
        let cuts = |way: Point| {
            dot(edge.along, way).abs() < 0.9 && cutter_comes_to(dot(n, way).min(dot(m, way)), || is_free(body, from, way))
        };
        let between = unit(on(n, m, 1.0)).map(|(way, _)| way);
        if [n, m].into_iter().chain(between).any(cuts) || ways(body).any(cuts) {
            continue;
        }
        // Where nothing gets in at all, the face says it.
        if !ways(body).any(|way| is_free(body, from, way)) {
            continue;
        }
        let (count, spot) = sharp.entry(body).or_insert_with(|| (0, Spot::new(body, middle)));
        *count += 1;
        spot.take(edge.long, &edge.ends);
    }

    let mut troubles: Vec<(usize, f64, String)> = Vec::new();
    for spot in unreached.into_values().filter(|spot| unreached_counts(spot.amount)) {
        let text = format!(
            "has a place of {:.0} mm² that no straight cutter reaches from outside, {}. Open it to one side, make it in two \
             parts, or leave it if it is turned, or cut with a thread or slot cutter.",
            spot.amount,
            spot.place()
        );
        troubles.push((spot.body, spot.amount, text));
    }
    for (count, spot) in sharp.into_values() {
        let what = if count == 1 { "a sharp inside corner".to_owned() } else { format!("{count} sharp inside corners") };
        let text = format!(
            "has {what} {}, where a round cutter leaves its own radius. Round upright inside corners by a third of their \
             depth or more, or let the corner run out past the wall.",
            spot.place()
        );
        troubles.push((spot.body, spot.amount * 10.0, text));
    }
    troubles.sort_by(|a, b| b.1.total_cmp(&a.1).then_with(|| a.2.cmp(&b.2)));
    troubles.truncate(MOST);
    troubles.into_iter().map(|(body, _, text)| (body, text)).collect()
}
