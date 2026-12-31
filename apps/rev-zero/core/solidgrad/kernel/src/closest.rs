//! Exact distances with rates: between solids, from points, across walls and to
//! the sides of a box.
//!
//! The ends of a shortest line lie on faces, edges or corners, and the line is
//! square to them. A mesh finds every pair of these that could hold the
//! shortest line. Newton's method then finds the line on the surfaces
//! themselves, so nothing of the mesh is left in the answer.

use crate::describe::Fold;
use crate::error::{Error, Result};
use crate::fit;
use crate::intersect::{crossings, Line};
use crate::primitive::block;
use crate::scalar::Var;
use crate::solid::{Place, Solid, Tolerance};
use crate::surface::{Kind, Projection, Surface};
use crate::vec3::{add, along, cross, dist, dot, norm, scale, sub, unit, Bounds, P};
use std::cmp::Ordering;
use std::collections::BinaryHeap;

/// Sides of a full circle in the first mesh, and in those that follow if it was
/// too coarse to lead to an answer.
const SEGMENTS: [usize; 3] = [24, 48, 96];
/// Lengths that differ by less than this share of the part are equal.
const TIE: f64 = 1e-9;
/// Equally short lines between the same two features that are kept.
const ALIKE: usize = 32;
/// How much further the normals of a piece may turn between its corners.
const SPREAD: f64 = 0.05;

/// What an end of a line lies on, by index.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Feature {
    Face(usize),
    Edge(usize),
    Corner(usize),
    /// Where a face runs to a point on its axis, as a cone does.
    Tip(usize),
    /// A given point that belongs to no solid.
    Free,
}

/// A shortest line.
#[derive(Clone, Debug)]
pub struct Reach {
    /// Zero for parts that touch or overlap, and less for a point in a solid.
    pub size: f64,
    pub ends: [P; 2],
    pub on: [Feature; 2],
    /// The faces at each end. Empty for a given point.
    pub between: [String; 2],
    /// How the size changes with each design parameter. `None` where it has no
    /// derivative, as when equally short lines change differently.
    pub rates: Vec<Option<f64>>,
    /// How the size changes as the second end moves, for a given point. `None`
    /// where several lines are equally short.
    pub way: Option<P>,
}

/// A flat piece near a feature: up to three points of it, and how far the
/// feature can be from the piece.
struct Piece {
    on: Feature,
    points: Vec<P>,
    pad: f64,
    cone: Cone,
}

/// Directions around an axis, up to an angle from it.
#[derive(Clone, Copy)]
struct Cone {
    axis: P,
    half: f64,
}

struct Node {
    bounds: Bounds,
    cone: Cone,
    /// A piece, or two further nodes.
    next: std::result::Result<usize, [usize; 2]>,
}

/// A solid prepared for measuring distances.
pub struct Body<'a> {
    solid: &'a Solid,
    pieces: Vec<Piece>,
    nodes: Vec<Node>,
    /// The two faces of each edge, and how they meet.
    sides: Vec<([usize; 2], Fold)>,
    size: f64,
}

/// A line that is square to what its ends lie on.
#[derive(Clone, Copy)]
struct Link {
    size: f64,
    ends: [P; 2],
    on: [Feature; 2],
}

fn angle(a: &P, b: &P) -> f64 {
    norm(&cross(a, b)).atan2(dot(a, b))
}

impl Cone {
    fn around(all: &[P]) -> Cone {
        let sum = all.iter().fold([0.0; 3], |s, n| add(&s, n));
        if norm(&sum) < 1e-6 {
            return Cone::any();
        }
        let axis = unit(&sum);
        let half = all.iter().map(|n| angle(&axis, n)).fold(0.0, f64::max);
        Cone { axis, half }
    }

    fn any() -> Cone {
        Cone {
            axis: [0.0, 0.0, 1.0],
            half: std::f64::consts::PI,
        }
    }

    fn with(&self, o: &Cone) -> Cone {
        let sum = add(&self.axis, &o.axis);
        if norm(&sum) < 1e-6 {
            return Cone::any();
        }
        let axis = unit(&sum);
        let reach = |c: &Cone| angle(&axis, &c.axis) + c.half;
        Cone {
            axis,
            half: reach(self).max(reach(o)).min(std::f64::consts::PI),
        }
    }

    /// Whether directions of the two can be opposite to within an angle.
    fn opposes(&self, o: &Cone, within: f64) -> bool {
        angle(&self.axis, &scale(&o.axis, &-1.0)) <= self.half + o.half + within
    }
}

/// A ball around something, with the directions of its normals.
struct Spot {
    center: P,
    radius: f64,
    cone: Cone,
    /// How far off the normals a line may leave it.
    within: f64,
}

/// Whether a line from somewhere in one ball to somewhere in the other can run
/// against a normal of the first and along one of the second.
fn faces_off(a: &Spot, b: &Spot) -> bool {
    let way = sub(&b.center, &a.center);
    let (far, loose) = (norm(&way), a.radius + b.radius);
    if loose >= far {
        return a.cone.opposes(&b.cone, a.within + b.within);
    }
    let slack = (loose / far).asin();
    let back = scale(&way, &-1.0);
    angle(&back, &a.cone.axis) <= a.cone.half + slack + a.within
        && angle(&way, &b.cone.axis) <= b.cone.half + slack + b.within
}

impl Node {
    fn spot(&self, within: f64) -> Spot {
        Spot {
            center: self.bounds.center(),
            radius: 0.5 * self.bounds.diagonal(),
            cone: self.cone,
            within: within + SPREAD,
        }
    }
}

impl Piece {
    fn spot(&self, within: f64) -> Spot {
        let sum = self.points.iter().fold([0.0; 3], |s, p| add(&s, p));
        let center = scale(&sum, &(1.0 / self.points.len() as f64));
        let far = self.points.iter().map(|p| dist(p, &center));
        // A line in the middle of a face is square to it.
        let square = matches!(self.on, Feature::Face(_));
        Spot {
            radius: far.fold(0.0, f64::max) + self.pad,
            center,
            cone: self.cone,
            within: SPREAD + if square { 0.0 } else { within },
        }
    }
}

/// How far two boxes are apart.
fn apart(a: &Bounds, b: &Bounds) -> f64 {
    norm(&std::array::from_fn(|i| {
        (a.lo[i] - b.hi[i]).max(b.lo[i] - a.hi[i]).max(0.0)
    }))
}

/// The closest points of two segments, which can be points.
fn between_segments(a: [&P; 2], b: [&P; 2]) -> [P; 2] {
    let (d, e, r) = (sub(a[1], a[0]), sub(b[1], b[0]), sub(a[0], b[0]));
    let (dd, ee, de) = (dot(&d, &d), dot(&e, &e), dot(&d, &e));
    let (dr, er) = (dot(&d, &r), dot(&e, &r));
    let det = dd * ee - de * de;
    let mut s = if det > 1e-14 * dd * ee {
        ((de * er - dr * ee) / det).clamp(0.0, 1.0)
    } else {
        0.0
    };
    let mut t = if ee > 0.0 { (de * s + er) / ee } else { 0.0 };
    if !(0.0..=1.0).contains(&t) || ee == 0.0 {
        t = t.clamp(0.0, 1.0);
        s = if dd > 0.0 {
            ((de * t - dr) / dd).clamp(0.0, 1.0)
        } else {
            0.0
        };
    }
    [along(a[0], s, &d), along(b[0], t, &e)]
}

/// Where a line square to a triangle, or along `way`, meets it.
fn onto_triangle(p: &P, way: Option<&P>, t: &[P]) -> Option<P> {
    let n = cross(&sub(&t[1], &t[0]), &sub(&t[2], &t[0]));
    let square = dot(&n, &n);
    if square == 0.0 {
        return None;
    }
    let height = dot(&sub(p, &t[0]), &n);
    let foot = match way {
        None => along(p, -height / square, &n),
        Some(w) => {
            let k = -height / dot(w, &n);
            if !(0.0..=1.0).contains(&k) {
                return None;
            }
            along(p, k, w)
        }
    };
    let inside = |i: usize| {
        let (a, b) = (&t[i], &t[(i + 1) % 3]);
        dot(&cross(&sub(b, a), &sub(&foot, a)), &n) >= 0.0
    };
    (0..3).all(inside).then_some(foot)
}

/// The closest points of two pieces.
fn between_pieces(a: &[P], b: &[P]) -> [P; 2] {
    let mut best = (f64::INFINITY, [a[0], b[0]]);
    let mut keep = |two: [P; 2]| {
        let d = dist(&two[0], &two[1]);
        if d < best.0 {
            best = (d, two);
        }
    };
    let sides = |t: &[P]| match t.len() {
        1 => vec![[0, 0]],
        2 => vec![[0, 1]],
        _ => vec![[0, 1], [1, 2], [2, 0]],
    };
    for s in sides(a) {
        for t in sides(b) {
            keep(between_segments(s.map(|i| &a[i]), t.map(|i| &b[i])));
        }
    }
    for flip in [false, true] {
        let (one, other) = if flip { (b, a) } else { (a, b) };
        if other.len() < 3 {
            continue;
        }
        for p in one {
            if let Some(q) = onto_triangle(p, None, other) {
                keep(if flip { [q, *p] } else { [*p, q] });
            }
        }
        for [i, j] in sides(one) {
            if let Some(q) = onto_triangle(&one[i], Some(&sub(&one[j], &one[i])), other) {
                keep([q, q]);
            }
        }
    }
    best.1
}

/// How the normal beside a point turns as the point moves along each axis.
fn turning(s: &Surface, foot: &Projection, p: &P, h: f64) -> [P; 3] {
    let axis = |k: usize, w: f64| -> P { std::array::from_fn(|m| if m == k { w } else { 0.0 }) };
    if matches!(s.kind, Kind::Spline | Kind::Helix) {
        // Finding the foot takes long here, so use its coordinates.
        let (su, sv) = s.tangents(foot.u, foot.v);
        let n = s.normal_motion(foot.u, foot.v);
        let (a, b, c) = (dot(&su, &su), dot(&su, &sv), dot(&sv, &sv));
        let det = a * c - b * b;
        return [0, 1, 2].map(|k| {
            let (x, y) = (su[k], sv[k]);
            let (du, dv) = ((x * c - y * b) / det, (y * a - x * b) / det);
            along(&scale(&n.nu, &du), dv, &n.nv)
        });
    }
    [0, 1, 2].map(|k| {
        let ahead = s.project(&add(p, &axis(k, h))).normal;
        let back = s.project(&sub(p, &axis(k, h))).normal;
        scale(&sub(&ahead, &back), &(0.5 / h))
    })
}

/// Solve a small dense system in place.
fn solve(mut m: Vec<Vec<f64>>) -> Option<Vec<f64>> {
    let n = m.len();
    for i in 0..n {
        let best = (i..n).max_by(|&a, &b| m[a][i].abs().total_cmp(&m[b][i].abs()))?;
        m.swap(i, best);
        let pivot = m[i].clone();
        if pivot[i].abs() < 1e-14 {
            return None;
        }
        for row in m.iter_mut().skip(i + 1) {
            let share = row[i] / pivot[i];
            (i..=n).for_each(|k| row[k] -= share * pivot[k]);
        }
    }
    let mut x = vec![0.0; n];
    for i in (0..n).rev() {
        let rest: f64 = (i + 1..n).map(|k| m[i][k] * x[k]).sum();
        x[i] = (m[i][n] - rest) / m[i][i];
    }
    Some(x)
}

/// Entries of a search, nearest first.
struct Entry(f64, usize, usize);
impl PartialEq for Entry {
    fn eq(&self, o: &Self) -> bool {
        self.cmp(o) == Ordering::Equal
    }
}
impl Eq for Entry {}
impl PartialOrd for Entry {
    fn partial_cmp(&self, o: &Self) -> Option<Ordering> {
        Some(self.cmp(o))
    }
}
impl Ord for Entry {
    fn cmp(&self, o: &Self) -> Ordering {
        o.0.total_cmp(&self.0)
            .then((o.1, o.2).cmp(&(self.1, self.2)))
    }
}

/// Pieces joined two by two into nodes. The last node holds all.
fn tree(pieces: &[Piece]) -> Vec<Node> {
    fn grow(pieces: &[Piece], of: &mut [usize], nodes: &mut Vec<Node>) -> usize {
        if let [i] = *of {
            let mut bounds = Bounds::empty();
            for p in &pieces[i].points {
                bounds.include(p, pieces[i].pad);
            }
            nodes.push(Node {
                bounds,
                cone: pieces[i].cone,
                next: Ok(i),
            });
            return nodes.len() - 1;
        }
        let mut room = Bounds::empty();
        of.iter()
            .for_each(|&i| room.include(&pieces[i].points[0], 0.0));
        let long = sub(&room.hi, &room.lo);
        let k = (0..3).max_by(|&a, &b| long[a].total_cmp(&long[b])).unwrap();
        of.sort_by(|&a, &b| pieces[a].points[0][k].total_cmp(&pieces[b].points[0][k]));
        let (low, high) = of.split_at_mut(of.len() / 2);
        let two = [grow(pieces, low, nodes), grow(pieces, high, nodes)];
        let [a, b] = two.map(|i| &nodes[i]);
        nodes.push(Node {
            bounds: a.bounds.union(&b.bounds),
            cone: a.cone.with(&b.cone),
            next: Err(two),
        });
        nodes.len() - 1
    }
    let mut nodes = Vec::new();
    grow(
        pieces,
        &mut (0..pieces.len()).collect::<Vec<_>>(),
        &mut nodes,
    );
    nodes
}

impl<'a> Body<'a> {
    pub fn new(solid: &'a Solid) -> Result<Self> {
        Self::finer(solid, SEGMENTS[0])
    }

    fn finer(solid: &'a Solid, segments: usize) -> Result<Self> {
        let _fit = fit::at_least(solid.fit);
        let mut sides = vec![[usize::MAX; 2]; solid.edges.len()];
        for (i, f) in solid.faces.iter().enumerate() {
            for c in f.loops.iter().flatten() {
                sides[c.edge][!c.forward as usize] = i;
            }
        }
        let folds = solid.folds(&sides)?;
        let mut body = Body {
            solid,
            pieces: vec![],
            nodes: vec![],
            sides: sides.into_iter().zip(folds).collect(),
            size: solid.bounds.diagonal(),
        };
        body.add_faces(segments)?;
        body.add_edges(segments)?;
        for i in 0..solid.vertices.len() {
            let p = solid.vertices[i].p;
            let normals = body.normals(Feature::Corner(i), &p);
            body.pieces.push(Piece {
                on: Feature::Corner(i),
                points: vec![p],
                pad: 0.0,
                cone: Cone::around(&normals),
            });
        }
        body.add_tips()?;
        body.nodes = tree(&body.pieces);
        Ok(body)
    }

    fn add_faces(&mut self, segments: usize) -> Result<()> {
        let mesh = self.solid.mesh(segments)?;
        for (k, t) in mesh.triangles.iter().enumerate() {
            let face = mesh.triangle_faces[k] as usize;
            let s = &self.solid.surfaces[self.solid.faces[face].surface].shape;
            let points: Vec<P> = t.iter().map(|&i| mesh.positions[i as usize]).collect();
            let mix = |w: [f64; 3]| -> P {
                std::array::from_fn(|i| (0..3).map(|j| w[j] * points[j][i]).sum())
            };
            let looks = [
                [1.0 / 3.0; 3],
                [0.5, 0.5, 0.0],
                [0.0, 0.5, 0.5],
                [0.5, 0.0, 0.5],
            ];
            let off = |w: [f64; 3]| s.project(&mix(w)).distance.abs();
            let pad = if s.kind == Kind::Plane {
                0.0
            } else {
                2.0 * looks.map(off).into_iter().fold(0.0, f64::max)
            };
            let normals = mesh.normal_triangles[k].map(|i| mesh.normals[i as usize]);
            self.pieces.push(Piece {
                on: Feature::Face(face),
                points,
                pad,
                cone: Cone::around(&normals),
            });
        }
        Ok(())
    }

    fn add_edges(&mut self, segments: usize) -> Result<()> {
        let step = std::f64::consts::TAU / segments as f64;
        for (i, e) in self.solid.edges.iter().enumerate() {
            let whole = e.range.1 - e.range.0;
            for w in Solid::spans(e).windows(2) {
                let mut todo = vec![(w[0], w[1], 0)];
                while let Some((a, b, depth)) = todo.pop() {
                    let mid = 0.5 * (a + b);
                    let [p, m, q] = [a, mid, b].map(|t| self.solid.sample(e, t));
                    let (p, m, q) = (p?, m?, q?);
                    let turn = angle(&p.tangent, &m.tangent) + angle(&m.tangent, &q.tangent);
                    if turn > step && depth < 12 {
                        todo.extend([(a, mid, depth + 1), (mid, b, depth + 1)]);
                        continue;
                    }
                    let middle = scale(&add(&p.p, &q.p), &0.5);
                    let mut normals = self.normals(Feature::Edge(i), &p.p);
                    normals.extend(self.normals(Feature::Edge(i), &q.p));
                    let pad = 2.0 * dist(&middle, &m.p);
                    let piece = |on: Feature, pad: f64| Piece {
                        on,
                        points: vec![p.p, q.p],
                        pad,
                        cone: Cone::around(&normals),
                    };
                    self.pieces.push(piece(Feature::Edge(i), pad));
                    // The triangles of a face leave out slivers beside its curved
                    // edges, which are as wide as an arc is high over a side of
                    // the mesh.
                    if turn > 1e-9 {
                        let radius = (b - a) / turn;
                        let side = (1.5 * step * radius).min(whole);
                        let wide = pad + side * side / (4.0 * radius);
                        for f in self.sides[i].0 {
                            self.pieces.push(piece(Feature::Face(f), wide));
                        }
                    }
                }
            }
        }
        Ok(())
    }

    /// Points on an axis where a face ends without a corner.
    fn add_tips(&mut self) -> Result<()> {
        for (i, f) in self.solid.faces.iter().enumerate() {
            let s = &self.solid.surfaces[f.surface].shape;
            for p in s.points() {
                let known = |v: &crate::solid::Vertex| dist(&v.p, &p) < 1e-9 * self.size;
                if self.solid.vertices.iter().any(known) {
                    continue;
                }
                let mut covered = true;
                for u in [0.3, 2.4, 4.5] {
                    let size = s
                        .extent()
                        .map_or(s.a.abs().max(s.b.abs()), |b| b.diagonal());
                    let beside = s.beside_point(&p, u, 1e-4 * size);
                    covered &= match beside {
                        Some(q) => self.solid.is_within(f, &q)?,
                        None => false,
                    };
                }
                if covered {
                    self.pieces.push(Piece {
                        on: Feature::Tip(i),
                        points: vec![p],
                        pad: 0.0,
                        cone: Cone::any(),
                    });
                }
            }
        }
        Ok(())
    }

    /// The outward normals of the faces at a feature.
    fn normals(&self, on: Feature, p: &P) -> Vec<P> {
        let of = |f: usize| self.solid.outward(&self.solid.faces[f], p);
        match on {
            Feature::Face(f) => vec![of(f)],
            Feature::Edge(e) => self.sides[e].0.map(of).to_vec(),
            Feature::Corner(v) => {
                let meets = |e: usize| self.solid.edges[e].ends.is_some_and(|x| x.contains(&v));
                let edges = (0..self.sides.len()).filter(|&e| meets(e));
                let mut faces: Vec<usize> = edges.flat_map(|e| self.sides[e].0).collect();
                faces.sort();
                faces.dedup();
                faces.into_iter().map(of).collect()
            }
            Feature::Tip(_) | Feature::Free => vec![],
        }
    }

    /// The width of a face that goes around a round bar, ball or tube.
    fn bore(&self, on: Feature) -> Option<f64> {
        let Feature::Face(f) = on else {
            return None;
        };
        let shape = &self.solid.surfaces[self.solid.faces[f].surface].shape;
        match shape.kind {
            Kind::Cylinder | Kind::Sphere => Some(2.0 * shape.a),
            Kind::Torus | Kind::Helix => Some(2.0 * shape.b),
            _ => None,
        }
    }

    /// The surfaces that hold an end which can slide on a feature.
    fn holds(&self, on: Feature) -> Vec<usize> {
        match on {
            Feature::Face(f) => vec![self.solid.faces[f].surface],
            Feature::Edge(e) => self.solid.edges[e].on.to_vec(),
            _ => vec![],
        }
    }

    /// Whether a point of the feature's surfaces is on the feature itself.
    fn covers(&self, on: Feature, p: &P) -> bool {
        match on {
            Feature::Face(f) => {
                let f = &self.solid.faces[f];
                let near = f.bounds.touches_ball(p, 1e-9 * self.size);
                near && self.solid.is_within(f, p).unwrap_or(false)
            }
            Feature::Edge(e) => {
                let e = &self.solid.edges[e];
                let near = self.solid.nearest_on(e, p, 1e-8 * self.size);
                near.is_ok_and(|x| x.is_some())
            }
            _ => true,
        }
    }

    fn name(&self, on: Feature) -> String {
        let face = |f: usize| {
            self.solid.surfaces[self.solid.faces[f].surface]
                .name
                .clone()
        };
        match on {
            Feature::Face(f) | Feature::Tip(f) => face(f),
            Feature::Edge(e) => self.solid.edge_name(e),
            Feature::Corner(v) => {
                let on = self.solid.vertices[v].on.iter();
                let mut all: Vec<&str> =
                    on.map(|&s| self.solid.surfaces[s].name.as_str()).collect();
                all.sort();
                all.join(" & ")
            }
            Feature::Free => String::new(),
        }
    }

    /// How fast a feature moves along `way` at a point, with each parameter.
    fn speeds(&self, on: Feature, p: &P, way: &P, count: usize) -> Vec<Option<f64>> {
        let on_surfaces = match on {
            Feature::Corner(v) => self.solid.vertices[v].on.clone(),
            Feature::Tip(f) => vec![self.solid.faces[f].surface],
            _ => self.holds(on),
        };
        let mut out: Vec<Option<f64>> = match on {
            Feature::Free => vec![Some(0.0); count],
            Feature::Face(_) | Feature::Edge(_) => {
                let feet: Vec<(P, Vec<f64>)> = (on_surfaces.iter())
                    .map(|&s| self.solid.normal_rate_in(s, p, count))
                    .collect();
                // The line is a mix of the normals.
                let share = match &feet[..] {
                    [a, b] => {
                        let (x, y) = (dot(way, &a.0), dot(way, &b.0));
                        let c = dot(&a.0, &b.0);
                        let det = norm(&cross(&a.0, &b.0)).powi(2);
                        vec![(x - c * y) / det, (y - c * x) / det]
                    }
                    all => all.iter().map(|a| dot(way, &a.0)).collect(),
                };
                let sum = |k: usize| feet.iter().zip(&share).map(|(f, w)| w * f.1[k]).sum();
                (0..count).map(|k| Some(sum(k))).collect()
            }
            Feature::Corner(v) => {
                let moves = self.solid.vertex_rate(v).unwrap_or_default();
                let mut out: Vec<_> = moves.iter().map(|m| m.map(|m| dot(&m, way))).collect();
                // More parameters than this solid knows of do not move it.
                let still = if moves.is_empty() { None } else { Some(0.0) };
                out.resize(count, still);
                out
            }
            Feature::Tip(f) => {
                let s = &self.solid.surfaces[self.solid.faces[f].surface].source;
                let plain = |q: &[Var; 3]| q.each_ref().map(|x| x.v);
                let far = |q: &[Var; 3]| dist(&plain(q), p);
                let near = |a: &[Var; 3], b: &[Var; 3]| far(a).total_cmp(&far(b));
                let tip = s.ends().into_iter().min_by(near).expect("it has a tip");
                let rate = |k: usize| tip.each_ref().map(|x| *x.d.get(k).unwrap_or(&0.0));
                (0..count).map(|k| Some(dot(&rate(k), way))).collect()
            }
        };
        // Where faces that line up come apart, there are two rates.
        for kink in &self.solid.kinks {
            let named = |&s: &usize| kink.between.contains(&self.solid.surfaces[s].name);
            if kink.parameter < count && on_surfaces.iter().any(named) {
                out[kink.parameter] = None;
            }
        }
        out
    }

    /// The line near `ends` that is square to both features, if it is there.
    fn settle(&self, other: &Body, on: [Feature; 2], ends: [P; 2]) -> Option<Link> {
        let bodies = [self, other];
        let size = self.size.max(other.size);
        let holds = [0, 1].map(|i| bodies[i].holds(on[i]));
        // Where the unknowns of each end start, then those of each surface.
        let free = holds.each_ref().map(|h| !h.is_empty());
        let first = [0, 3 * free[0] as usize];
        let moving = first[1] + 3 * free[1] as usize;
        let count = moving + holds[0].len() + holds[1].len();
        let mut x = ends;
        let mut pull: Vec<f64> = Vec::new();
        // Whether a line is square, and its ends on their surfaces, to rounding.
        let fine = 1e-14 * (size + norm(&ends[0]) + norm(&ends[1]));
        let mut last = f64::INFINITY;
        let mut done = count == 0;
        for step in 0..40 {
            if done {
                break;
            }
            let mut rest: f64 = 0.0;
            let gap = sub(&x[0], &x[1]);
            let mut m = vec![vec![0.0; count + 1]; count];
            let mut row = moving;
            for i in 0..2 {
                if !free[i] {
                    continue;
                }
                let (at, sign) = (first[i], [1.0, -1.0][i]);
                let mut lean = scale(&gap, &sign);
                for k in 0..3 {
                    // A little more than one, for lines that can slide freely.
                    m[at + k][at + k] += 1.0 + 1e-8;
                    if free[1 - i] {
                        m[at + k][first[1 - i] + k] -= 1.0;
                    }
                    m[at + k][count] = -sign * gap[k];
                }
                let feet: Vec<_> = (holds[i].iter())
                    .map(|&s| bodies[i].solid.surfaces[s].shape.project(&x[i]))
                    .collect();
                if step == 0 {
                    // Pulls that balance the line as well as they can.
                    let out = scale(&gap, &-sign);
                    let y: Vec<f64> = feet.iter().map(|f| dot(&out, &f.normal)).collect();
                    pull.extend(match (&feet[..], &y[..]) {
                        ([a, b], [x, y]) => {
                            let c = dot(&a.normal, &b.normal);
                            let det = (1.0 - c * c).max(1e-12);
                            vec![(x - c * y) / det, (y - c * x) / det]
                        }
                        _ => y,
                    });
                }
                for (k, foot) in feet.iter().enumerate() {
                    rest = rest.max(foot.distance.abs());
                    lean = along(&lean, pull[row - moving + k], &foot.normal);
                }
                rest = rest.max(norm(&lean));
                for (&s, foot) in holds[i].iter().zip(&feet) {
                    let s = &bodies[i].solid.surfaces[s].shape;
                    let bend = pull[row - moving];
                    if s.kind != Kind::Plane {
                        let turn = turning(s, foot, &x[i], 1e-5 * size);
                        for (k, d) in turn.iter().enumerate() {
                            (0..3).for_each(|j| m[at + j][at + k] += bend * d[j]);
                        }
                    }
                    for k in 0..3 {
                        m[at + k][row] = foot.normal[k];
                        m[row][at + k] = foot.normal[k];
                    }
                    m[row][count] = -foot.distance;
                    row += 1;
                }
            }
            if rest <= fine {
                done = true;
                break;
            }
            let next = solve(m)?;
            let mut far: f64 = 0.0;
            for i in 0..2 {
                if free[i] {
                    let d: P = std::array::from_fn(|k| next[first[i] + k]);
                    far = far.max(norm(&d));
                    x[i] = add(&x[i], &d);
                }
            }
            pull = next[moving..].to_vec();
            if far.is_nan() || far >= size {
                return None;
            }
            // Rounding keeps the steps from shrinking further.
            done = far < fine || far >= 0.5 * last && far < 1e3 * fine;
            last = far;
        }
        if !done {
            return None;
        }
        let kept = (0..2).all(|i| bodies[i].covers(on[i], &x[i]));
        kept.then(|| Link {
            size: dist(&x[0], &x[1]),
            ends: x,
            on,
        })
    }

    /// All shortest links to another body that `counts` accepts. With `wall`
    /// only faces that are opposite to within this angle are looked at, and
    /// links may be longest ones too. Else a search that misses is an error.
    fn shortest(
        &self,
        other: &Body,
        wall: Option<f64>,
        counts: &dyn Fn(&Link) -> Result<bool>,
    ) -> Result<Vec<Link>> {
        let size = self.size.max(other.size);
        let tie = TIE * size;
        let own = std::ptr::eq(self, other);
        let mut found: Vec<Link> = Vec::new();
        let mut best = f64::INFINITY;
        // The least distance between points that are known exactly.
        let mut seen = f64::INFINITY;
        let mut queue = BinaryHeap::new();
        let entry = |i: usize, j: usize| {
            let (a, b) = (&self.nodes[i], &other.nodes[j]);
            let fits = wall.is_none_or(|w| faces_off(&a.spot(0.5 * w), &b.spot(0.5 * w)));
            fits.then(|| Entry(apart(&a.bounds, &b.bounds), i, j))
        };
        queue.extend(entry(self.nodes.len() - 1, other.nodes.len() - 1));
        while let Some(Entry(least, i, j)) = queue.pop() {
            if least > best.min(seen) + tie {
                break;
            }
            let (a, b) = (&self.nodes[i], &other.nodes[j]);
            let (a, b) = match (&a.next, &b.next) {
                (Ok(a), Ok(b)) => (&self.pieces[*a], &other.pieces[*b]),
                (Err(two), Err(more)) if own && i == j => {
                    // Each pair once.
                    let pairs = [(two[0], more[0]), (two[0], more[1]), (two[1], more[1])];
                    queue.extend(pairs.into_iter().filter_map(|(i, j)| entry(i, j)));
                    continue;
                }
                (Err(two), next) if next.is_ok() || a.bounds.diagonal() > b.bounds.diagonal() => {
                    queue.extend(two.iter().filter_map(|&i| entry(i, j)));
                    continue;
                }
                (_, Err(two)) => {
                    queue.extend(two.iter().filter_map(|&j| entry(i, j)));
                    continue;
                }
                _ => unreachable!("one of the two has further nodes"),
            };
            if wall.is_some_and(|w| !faces_off(&a.spot(0.5 * w), &b.spot(0.5 * w))) {
                continue;
            }
            // No line across a round bar is shorter than its width.
            let same = |l: &Link, bore: f64| l.on == [a.on; 2] && l.size < bore + tie;
            let known = |bore: f64| found.iter().any(|l| same(l, bore));
            if own && a.on == b.on && self.bore(a.on).is_some_and(known) {
                continue;
            }
            let ends = between_pieces(&a.points, &b.points);
            let near = dist(&ends[0], &ends[1]);
            if wall.is_none() {
                for p in &a.points {
                    seen = b.points.iter().map(|q| dist(p, q)).fold(seen, f64::min);
                }
            }
            if near - a.pad - b.pad > best.min(seen) + tie {
                continue;
            }
            let Some(link) = self.settle(other, [a.on, b.on], ends) else {
                continue;
            };
            if link.size > best + tie {
                continue;
            }
            // Around a rod there is no end of equal ones. Some will do.
            let again = |l: &&Link| l.on == link.on && l.size <= link.size + tie;
            if found.iter().filter(again).count() >= ALIKE || !counts(&link)? {
                continue;
            }
            best = best.min(link.size);
            found.push(link);
            if wall.is_none() && best <= tie {
                break;
            }
        }
        if best > seen + tie {
            return Err(MISSED);
        }
        found.retain(|l| l.size <= best + tie);
        // Of equal ones, a line between the middles of faces says the most.
        let rank = |l: &Link| -> usize {
            let each = l.on.map(|on| match on {
                Feature::Face(_) => 0,
                Feature::Edge(_) => 1,
                _ => 2,
            });
            each.iter().sum()
        };
        found.sort_by_key(rank);
        Ok(found)
    }

    /// The first of equally short links, with the rates on which all agree.
    fn sum_up(&self, other: &Body, links: &[Link], count: usize) -> Reach {
        let first = links[0];
        let way = |l: &Link| unit(&sub(&l.ends[1], &l.ends[0]));
        let touching = first.size <= TIE * self.size.max(other.size);
        let mut rates = vec![None; count];
        if !touching {
            for (n, l) in links.iter().enumerate() {
                let w = way(l);
                let far = other.speeds(l.on[1], &l.ends[1], &w, count);
                let near = self.speeds(l.on[0], &l.ends[0], &w, count);
                for (k, r) in rates.iter_mut().enumerate() {
                    let rate = far[k].zip(near[k]).map(|(a, b)| a - b);
                    let same = |a: f64, b: f64| (a - b).abs() <= 1e-7 * (1.0 + a.abs());
                    if n == 0 {
                        *r = rate;
                    } else if !r.zip(rate).is_some_and(|(a, b)| same(a, b)) {
                        *r = None;
                    }
                }
            }
        }
        let ways = links.iter().map(way);
        let same = !touching && ways.clone().all(|w| dist(&w, &way(&first)) < 1e-6);
        Reach {
            size: if touching { 0.0 } else { first.size },
            ends: first.ends,
            on: first.on,
            between: [self.name(first.on[0]), other.name(first.on[1])],
            rates,
            way: same.then(|| way(&first)),
        }
    }

    /// The distance to another solid. Zero if they touch or overlap.
    pub fn distance(&self, other: &Body) -> Result<Reach> {
        let count = self.solid.parameters().max(other.solid.parameters());
        let links = match self.shortest(other, None, &|_| Ok(true)) {
            Ok(links) => links,
            Err(e) => finer(&e, |n| {
                let (a, b) = (Body::finer(self.solid, n)?, Body::finer(other.solid, n)?);
                a.shortest(&b, None, &|_| Ok(true))
            })?,
        };
        let mut out = self.sum_up(other, &links, count);
        // Without a crossing, a part of one is in the other or outside it.
        if out.size > 0.0 && (self.surrounds(other)? || other.surrounds(self)?) {
            out.size = 0.0;
            out.rates = vec![None; count];
            out.way = None;
        }
        Ok(out)
    }

    /// Whether a separate piece of another solid's boundary is in this one,
    /// given that the boundaries do not meet.
    fn surrounds(&self, other: &Body) -> Result<bool> {
        let mut group: Vec<usize> = (0..other.solid.faces.len()).collect();
        for ([a, b], _) in &other.sides {
            let (from, to) = (group[*a], group[*b]);
            let same = group.iter_mut().filter(|g| **g == from);
            same.for_each(|g| *g = to);
        }
        for (i, piece) in other.pieces.iter().enumerate() {
            let Feature::Face(f) = piece.on else {
                continue;
            };
            let first = |p: &Piece| matches!(p.on, Feature::Face(g) if group[g] == group[f]);
            if other.pieces[..i].iter().any(first) {
                continue;
            }
            if self.signed(&piece.points[0])?.size < 0.0 {
                return Ok(true);
            }
        }
        Ok(false)
    }

    /// The distance of a point from the surface of the solid, negative inside.
    pub fn signed(&self, p: &P) -> Result<Reach> {
        let count = self.solid.parameters();
        let points = |size: f64| {
            let pieces = vec![Piece {
                on: Feature::Free,
                points: vec![*p],
                pad: 0.0,
                cone: Cone::any(),
            }];
            Body {
                solid: self.solid,
                nodes: tree(&pieces),
                pieces,
                sides: vec![],
                size,
            }
        };
        let point = points(self.size);
        let links = match self.shortest(&point, None, &|_| Ok(true)) {
            Ok(links) => links,
            Err(e) => finer(&e, |n| {
                Body::finer(self.solid, n)?.shortest(&point, None, &|_| Ok(true))
            })?,
        };
        let mut out = self.sum_up(&point, &links, count);
        if out.size == 0.0 {
            return Ok(out);
        }
        // Beside the middle of a face its normal tells the side.
        let face = links.iter().find_map(|l| match l.on[0] {
            Feature::Face(f) => Some((f, l.ends[0])),
            _ => None,
        });
        let inside = match face {
            Some((f, foot)) => {
                dot(
                    &self.solid.outward(&self.solid.faces[f], &foot),
                    &sub(p, &foot),
                ) < 0.0
            }
            None => {
                let _fit = fit::at_least(self.solid.fit);
                let tol = Tolerance::for_size(self.size);
                self.solid.locate(p, tol)? == Place::Inside
            }
        };
        if inside {
            out.size = -out.size;
            out.rates.iter_mut().for_each(|r| *r = r.map(|r| -r));
            out.way = out.way.map(|w| scale(&w, &-1.0));
        }
        Ok(out)
    }

    /// The least and greatest coordinate along each axis, as the distance from a
    /// plane beyond the solid. Returns `[lo, hi]` for each axis with the rates.
    pub fn extent(&self) -> Result<[[Reach; 2]; 3]> {
        let (around, size) = (self.solid.bounds, self.size);
        let side = |axis: usize, up: usize| -> Result<Reach> {
            let mut by = add(&around.center(), &[-2.0 * size; 3]);
            by[axis] = if up == 1 {
                around.hi[axis] + 0.25 * size
            } else {
                around.lo[axis] - 4.25 * size
            };
            let slab = block("side", [0; 3].map(|_| Var::from(4.0 * size)))?;
            let slab = slab.moved([0.0, 0.0, 1.0], 0.0.into(), by.map(Var::from));
            let mut out = self.distance(&Body::new(&slab)?)?;
            out.size = out.ends[0][axis];
            if up == 1 {
                out.rates.iter_mut().for_each(|r| *r = r.map(|r| -r));
            }
            Ok(out)
        };
        let both = |axis: usize| Ok([side(axis, 0)?, side(axis, 1)?]);
        Ok([both(0)?, both(1)?, both(2)?])
    }

    /// The thinnest wall: the shortest line through material that is square to
    /// the surface at both ends. Sides that open by up to an angle, in radians,
    /// also hold a wall between them where they are closest. If they meet there
    /// the wall runs out to nothing, and its size is zero. `None` for a solid
    /// that has no opposite sides.
    pub fn thinnest(&self, opening: f64) -> Result<Option<Reach>> {
        let count = self.solid.parameters();
        for (i, ([a, b], fold)) in self.sides.iter().enumerate() {
            let e = &self.solid.edges[i];
            for k in 1..8 {
                let t = e.range.0 + (e.range.1 - e.range.0) * k as f64 / 8.0;
                let p = self.solid.sample(e, t)?.p;
                let [n, m] = [*a, *b].map(|f| self.solid.outward(&self.solid.faces[f], &p));
                // A hair less, so that a corner of just this angle is none.
                if *fold == Fold::Convex && angle(&n, &scale(&m, &-1.0)) < opening - 1e-9 {
                    return Ok(Some(Reach {
                        size: 0.0,
                        ends: [p; 2],
                        on: [Feature::Edge(i); 2],
                        between: [*a, *b].map(|f| self.name(Feature::Face(f))),
                        rates: vec![None; count],
                        way: None,
                    }));
                }
            }
        }
        let tol = Tolerance::for_size(self.size);
        let counts = |l: &Link| -> Result<bool> {
            if l.size <= tol.clear {
                return Ok(false);
            }
            let way = unit(&sub(&l.ends[1], &l.ends[0]));
            let back = scale(&way, &-1.0);
            Ok(self.enters(l.on[0], &l.ends[0], &way, opening)
                && self.enters(l.on[1], &l.ends[1], &back, opening)
                && self.is_filled(&l.ends, tol)?)
        };
        let links = self.shortest(self, Some(opening), &counts)?;
        Ok((!links.is_empty()).then(|| self.sum_up(self, &links, count)))
    }

    /// Whether a line from a feature goes into the material, square to a face
    /// or nearly, or between the normals of a groove.
    fn enters(&self, on: Feature, p: &P, way: &P, opening: f64) -> bool {
        let inward: Vec<P> = self
            .normals(on, p)
            .iter()
            .map(|n| scale(n, &-1.0))
            .collect();
        if inward.iter().any(|n| angle(n, way) <= 0.5 * opening + 1e-9) {
            return true;
        }
        let groove = |e: usize| self.sides[e].1 == Fold::Concave;
        let within = |n: &P, m: &P| {
            let (x, y, c) = (dot(way, n), dot(way, m), dot(n, m));
            x - c * y >= -1e-9 && y - c * x >= -1e-9
        };
        match on {
            Feature::Edge(e) => groove(e) && within(&inward[0], &inward[1]),
            Feature::Corner(v) => {
                let meets = |e: &usize| self.solid.edges[*e].ends.is_some_and(|x| x.contains(&v));
                let mut edges = (0..self.sides.len()).filter(meets).peekable();
                let deep = edges.peek().is_some() && edges.all(groove);
                deep && inward.iter().all(|n| dot(n, way) >= 0.0)
            }
            _ => false,
        }
    }

    /// Whether there is material all along a line between two boundary points.
    fn is_filled(&self, ends: &[P; 2], tol: Tolerance) -> Result<bool> {
        let _fit = fit::at_least(self.solid.fit);
        let gap = sub(&ends[1], &ends[0]);
        let (length, dir) = (norm(&gap), unit(&gap));
        let middle = along(&ends[0], 0.5 * length, &dir);
        if matches!(self.solid.locate(&middle, tol), Ok(Place::Outside)) {
            return Ok(false);
        }
        let ray = Line { from: ends[0], dir };
        let edge = 1e-6 * length;
        for f in &self.solid.faces {
            if !f.bounds.meets_ray(&ray.from, &ray.dir, tol.clear) {
                continue;
            }
            let s = &self.solid.surfaces[f.surface].shape;
            for h in crossings(&ray, (0.0, length), s, &f.bounds, self.size)? {
                let within = h.t > edge && h.t < length - edge;
                if within && h.clean && self.solid.is_within(f, &h.at.p).unwrap_or(false) {
                    return Ok(false);
                }
            }
        }
        Ok(true)
    }
}

const MISSED: Error = Error::Inconsistent("the closest points could not be found");

/// Try again with finer meshes after a search missed.
fn finer(e: &Error, again: impl Fn(usize) -> Result<Vec<Link>>) -> Result<Vec<Link>> {
    let mut last = Err(e.clone());
    for n in &SEGMENTS[1..] {
        last = again(*n);
        if last.is_ok() {
            break;
        }
    }
    last
}
