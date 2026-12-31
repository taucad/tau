//! The room that a face passes through when it moves.
//!
//! A face that moves outwards adds the room between its old and its new place, and one
//! that moves inwards takes it away. The room ends at the surfaces beside the face, taken
//! further where needed. Faces can move one after the other this way, whatever edges come
//! or go, since each room is joined to the solid or cut from it.
//!
//! Walls that lean towards each other can meet before the face has arrived. The lowest
//! such meeting is found first. It ends the wall between the two that meet there, and the
//! search goes on above it, as for the ridges of a roof.

use crate::blend::joint;
use crate::boolean::compact;
use crate::curve::{meet, settle, Curve, Sample};
use crate::error::{Error, Result};
use crate::primitive::CURVE_TOL;
use crate::solid::{Coedge, Edge, Face, Solid, SurfaceRecord, Tolerance, Vertex};
use crate::surface::{Kind, Surface};
use crate::vec3::{add, along, cross, dist, dot, norm, scale, sub, unit, Bounds, P};
use std::sync::Arc;

/// Surfaces that cross at a smaller sine do not fix their common edge here.
const FLAT: f64 = 1e-3;

/// Three surfaces fix a point if the determinant of their normals is larger.
const FIXED: f64 = 1e-6;

fn refuse<T>(what: &'static str, at: P) -> Result<T> {
    Err(Error::Touching { what, at })
}

fn forward(edge: usize) -> Coedge {
    Coedge {
        edge,
        forward: true,
    }
}

fn back(c: &Coedge) -> Coedge {
    Coedge {
        forward: !c.forward,
        ..*c
    }
}

/// A side of the room, on one of the surfaces beside the face.
struct Wall {
    surface: usize,
    sense: f64,
    /// Its boundary so far, from where its left end has grown to, down, along the face
    /// and up to where its right end has grown to.
    path: Vec<Coedge>,
    /// The edge of the face that it stands on.
    foot: Coedge,
    /// Whether the face turns about that edge, so that there is no wall.
    hinge: bool,
    /// Other parts of the boundary.
    rings: Vec<Vec<Coedge>>,
}

/// The edge between two walls, as far as it has grown.
#[derive(Clone)]
struct Post {
    on: [usize; 2],
    tip: usize,
}

struct Room {
    out: Solid,
    /// The surfaces of the face before and after, if there is one after.
    from: usize,
    to: Option<usize>,
    /// The way out of the old face, as a sign of its surface normal, and whether the
    /// face goes there.
    sense: f64,
    outwards: bool,
    /// How far up there can be anything.
    limit: f64,
    around: Bounds,
    size: f64,
    tol: Tolerance,
}

impl Room {
    fn shape(&self, s: usize) -> &Surface {
        &self.out.surfaces[s].shape
    }

    fn point(&self, v: usize) -> P {
        self.out.vertices[v].p
    }

    fn up(&self) -> f64 {
        if self.outwards {
            self.sense
        } else {
            -self.sense
        }
    }

    /// The way up beside a point.
    fn rise(&self, p: &P) -> P {
        scale(&self.shape(self.from).project(p).normal, &self.up())
    }

    fn height(&self, p: &P) -> f64 {
        self.up() * self.shape(self.from).project(p).distance
    }

    /// How far a point is beyond the new place of the face.
    fn past(&self, p: &P) -> f64 {
        match self.to {
            Some(to) => self.up() * self.shape(to).project(p).distance,
            None => self.height(p) - self.limit,
        }
    }

    fn vertex(&mut self, p: P, on: &[usize]) -> Result<usize> {
        for (i, v) in self.out.vertices.iter_mut().enumerate() {
            let d = dist(&v.p, &p);
            if d <= self.tol.on {
                on.iter().for_each(|s| {
                    if !v.on.contains(s) {
                        v.on.push(*s);
                    }
                });
                return Ok(i);
            }
            if d <= self.tol.clear {
                return refuse("a moved face almost loses an edge", p);
            }
        }
        // The first three have to fix the point.
        let normal = |s: &usize| self.shape(*s).project(&p).normal;
        let mut on = on.to_vec();
        let mut best = (0.0, [0, 1, 2]);
        for k in 2..on.len() {
            for j in 1..k {
                for i in 0..j {
                    let [a, b, c] = [i, j, k].map(|x| normal(&on[x]));
                    let det = dot(&cross(&a, &b), &c).abs();
                    if det > 1.5 * best.0 {
                        best = (det, [i, j, k]);
                    }
                }
            }
        }
        if best.0 < FIXED {
            return refuse("surfaces do not fix a vertex", p);
        }
        (0..3).for_each(|i| on.swap(i, best.1[i]));
        self.out.vertices.push(Vertex { p, on });
        Ok(self.out.vertices.len() - 1)
    }

    fn add_edge(
        &mut self,
        on: [usize; 2],
        between: [usize; 2],
        (curve, range): (Curve, (f64, f64)),
        ends: Option<[usize; 2]>,
    ) -> usize {
        self.out.edges.push(Edge {
            on,
            between,
            curve: Arc::new(curve),
            range,
            ends,
        });
        self.out.edges.len() - 1
    }

    /// The curve on two surfaces from one point to another, leaving the first this way.
    fn arc(&self, on: [usize; 2], ends: [usize; 2], way: &P) -> Result<(Curve, (f64, f64))> {
        let [a, b] = on.map(|s| self.shape(s));
        let [p, q] = ends.map(|v| self.point(v));
        let gone = || Error::Touching {
            what: "an offset removes an edge",
            at: p,
        };
        let ahead = sub(&q, &p);
        if a.kind == Kind::Plane && b.kind == Kind::Plane {
            if dot(&ahead, way) <= 0.0 {
                return Err(gone());
            }
            let line = Curve::line(a, b, p, q);
            let range = (0.0, line.length());
            return Ok((line, range));
        }
        let mut room = self.around;
        room.include(&p, 0.1 * room.diagonal());
        room.include(&q, 0.1 * room.diagonal());
        for _ in 0..3 {
            let mut curve = match Curve::trace(a, b, p, &room, CURVE_TOL * self.size) {
                // The surfaces are tangent at an end of the curve or beyond it.
                Err(Error::Tangent { .. }) => {
                    let (_, curve, range) = joint(&self.out, on, ends, &room, self.size)?;
                    if dot(&curve.eval(a, b, range.0)?.tangent, way) <= 0.0 {
                        return Err(gone());
                    }
                    return Ok((curve, range));
                }
                found => found?,
            };
            let place = |curve: &Curve, x: &P| curve.nearest(a, b, x, 1e-6 * self.size);
            let start = place(&curve, &p)?.ok_or_else(gone)?.0;
            if dot(&curve.eval(a, b, start)?.tangent, way) < 0.0 {
                curve = curve.reversed();
            }
            if let (Some((s, _)), Some((mut t, _))) = (place(&curve, &p)?, place(&curve, &q)?) {
                if curve.closed {
                    t = s + (t - s).rem_euclid(curve.length());
                }
                if t <= s {
                    return Err(gone());
                }
                return Ok((curve, (s, t)));
            }
            let (lo, hi, more) = (room.lo, room.hi, room.diagonal());
            room.include(&lo, more);
            room.include(&hi, more);
        }
        Err(gone())
    }

    /// The closed curve on two surfaces that passes near a sample, the same way round.
    fn ring(&self, on: [usize; 2], near: &Sample) -> Option<(Curve, (f64, f64))> {
        let [a, b] = on.map(|s| self.shape(s));
        let seed = settle(a, b, near.p, &near.p, &near.tangent)?;
        let mut room = self.around;
        room.include(&seed, 0.0);
        let mut curve = Curve::trace(a, b, seed, &room, CURVE_TOL * self.size).ok()?;
        if !curve.closed {
            return None;
        }
        let at = curve.nearest(a, b, &seed, 1e-6 * self.size).ok()??.0;
        if dot(&curve.eval(a, b, at).ok()?.tangent, &near.tangent) < 0.0 {
            curve = curve.reversed();
        }
        let long = curve.length();
        Some((curve, (0.0, long)))
    }

    /// The point shared by some surfaces, near another point.
    fn common(&self, on: &[usize], near: &P) -> Option<P> {
        let n: Vec<P> = on
            .iter()
            .map(|s| self.shape(*s).project(near).normal)
            .collect();
        let mut best = (FIXED, None);
        for k in 2..on.len() {
            for j in 1..k {
                for i in 0..j {
                    let det = dot(&cross(&n[i], &n[j]), &n[k]).abs();
                    if det > 1.5 * best.0 {
                        best = (det, Some([i, j, k]));
                    }
                }
            }
        }
        let p = meet(best.1?.map(|i| self.shape(on[i])), *near).ok()?;
        let off = |s: &usize| self.shape(*s).project(&p).distance.abs();
        let fits = on.iter().all(|s| off(s) <= self.tol.on);
        (fits && p.iter().all(|x| x.is_finite())).then_some(p)
    }

    /// The way in which a post grows from a point on it.
    fn grows(&self, on: [usize; 2], p: &P) -> P {
        let [a, b] = on.map(|s| self.shape(s).project(p).normal);
        let way = unit(&cross(&a, &b));
        let up = dot(&way, &self.rise(p));
        scale(&way, &up.signum())
    }

    /// The way in which a post leaves `p` for `q`. A level one, as along a ridge, does not
    /// say so itself.
    fn heads(&self, on: [usize; 2], p: &P, q: &P) -> P {
        let way = self.grows(on, p);
        if dot(&way, &self.rise(p)) < 1e-6 {
            return sub(q, p);
        }
        way
    }

    /// Let the post between two walls grow to a vertex.
    fn grow(&mut self, walls: [&mut Wall; 2], post: &mut Post, to: usize) -> Result<()> {
        if post.tip == to {
            return Ok(());
        }
        let (p, q) = (self.point(post.tip), self.point(to));
        let way = self.heads(post.on, &p, &q);
        let arc = self.arc(post.on, [post.tip, to], &way)?;
        let between = [walls[0].surface, walls[1].surface];
        let e = self.add_edge(post.on, between, arc, Some([post.tip, to]));
        let [left, right] = walls;
        left.path.push(forward(e));
        right.path.insert(0, back(&forward(e)));
        post.tip = to;
        Ok(())
    }

    /// The place where the wall between two others ends below the new face, and its height.
    fn end_of(&self, posts: [&Post; 2]) -> Option<(P, f64)> {
        let tips = posts.map(|x| self.point(x.tip));
        if tips.iter().any(|p| self.past(p) >= -self.tol.on) {
            return None;
        }
        let mut on = posts[0].on.to_vec();
        on.extend(posts[1].on);
        on.sort();
        on.dedup();
        let middle = scale(&add(&tips[0], &tips[1]), &0.5);
        let floor = tips
            .iter()
            .map(|p| self.height(p))
            .fold(f64::NEG_INFINITY, f64::max);
        let far = -self.past(&middle);
        let mut best: Option<(P, f64)> = None;
        for part in [0.5, 0.0, 1.0] {
            let near = along(&middle, part * far, &self.rise(&middle));
            let Some(p) = self.common(&on, &near) else {
                continue;
            };
            let h = self.height(&p);
            let ahead = posts.iter().zip(&tips).all(|(post, tip)| {
                let d = sub(&p, tip);
                norm(&d) <= self.tol.on || dot(&d, &self.heads(post.on, tip, &p)) > 0.0
            });
            let below = h >= floor - self.tol.on && self.past(&p) <= self.tol.clear;
            if ahead && below && best.is_none_or(|b| h < b.1) {
                best = Some((p, h));
            }
        }
        best
    }

    /// Where a post passes the new face.
    fn top_of(&self, post: &Post, to: usize) -> Option<P> {
        let tip = self.point(post.tip);
        let left = -self.past(&tip);
        if left <= self.tol.on {
            return Some(tip);
        }
        let way = self.grows(post.on, &tip);
        let steep = self.up() * dot(&self.shape(to).project(&tip).normal, &way);
        let near = along(&tip, left / steep.max(0.05), &way);
        let p = self.common(&[post.on[0], post.on[1], to], &near)?;
        (dot(&sub(&p, &tip), &way) > 0.0).then_some(p)
    }
}

impl Solid {
    /// The surface that bounds the room of a face at one of its edges: that of the face
    /// beside it or, where the two are tangent, the one across them.
    fn bound_at(&self, e: &Edge, from: usize) -> Result<usize> {
        let middle = self.sample(e, 0.5 * (e.range.0 + e.range.1))?.p;
        let n = |s: usize| self.surfaces[s].shape.project(&middle).normal;
        let held = self.held(e)?;
        let sine = |s: &usize| norm(&cross(&n(*s), &n(from)));
        let across = held.into_iter().filter(|s| *s != from);
        let best = across.max_by(|a, b| sine(a).total_cmp(&sine(b)));
        match best.filter(|s| sine(s) > FLAT) {
            Some(s) => Ok(s),
            None => refuse("a face cannot move away from one that it touches", middle),
        }
    }

    /// The surfaces that hold the edge between two walls at a vertex.
    fn post_on(&self, v: usize, walls: [usize; 2], from: usize) -> Result<[usize; 2]> {
        let p = self.vertices[v].p;
        let normal = |s: usize| self.surfaces[s].shape.project(&p).normal;
        let [a, b] = walls.map(normal);
        if norm(&cross(&a, &b)) > FLAT {
            return Ok(walls);
        }
        // The two are tangent. Some edge that ends here knows what crosses them.
        let up = normal(from);
        let ends = |e: &&Edge| e.ends.is_some_and(|w| w.contains(&v));
        let mut best = (FLAT, None);
        for s in self.edges.iter().filter(ends).flat_map(|e| e.on) {
            let n = normal(s);
            let way = cross(&a, &n);
            // It has to lead away from the face.
            let good = norm(&way).min(dot(&unit(&way), &up).abs());
            if norm(&way) > FLAT && good > best.0 {
                best = (good, Some(s));
            }
        }
        match best.1 {
            Some(s) => Ok([walls[0], s]),
            None => refuse("surfaces do not fix a vertex", p),
        }
    }

    /// The room between a face and its new place on `to`. Without one the surface
    /// shrinks to nothing on the way, within the distance `limit`.
    pub(crate) fn swept(
        &self,
        face: usize,
        to: Option<&SurfaceRecord>,
        outwards: bool,
        limit: f64,
    ) -> Result<Solid> {
        let f = &self.faces[face];
        let from = f.surface;
        let mut out = Solid {
            surfaces: self.surfaces.clone(),
            vertices: vec![],
            edges: vec![],
            faces: vec![],
            bounds: Bounds::empty(),
            kinks: vec![],
            history: None,
            fit: crate::fit::now(),
            near_misses: crate::fit::missed(),
        };
        out.surfaces.extend(to.cloned());
        let mut around = f.bounds;
        around.include(&f.bounds.lo, 1.1 * limit);
        around.include(&f.bounds.hi, 1.1 * limit);
        let size = self.bounds.diagonal();
        let mut room = Room {
            out,
            from,
            to: to.map(|_| self.surfaces.len()),
            sense: f.sense,
            outwards,
            limit,
            around,
            size,
            tol: Tolerance::for_size(size),
        };
        let mut floors: Vec<Vec<Coedge>> = Vec::new();
        let mut tops: Vec<Vec<Coedge>> = Vec::new();
        let mut done: Vec<Wall> = Vec::new();
        // Closed edges, with a wall each.
        let mut single: Vec<(Wall, Sample)> = Vec::new();
        for l in &f.loops {
            let (mut walls, mut posts, middles) = self.stand(&mut room, l)?;
            floors.push(walls.iter().rev().map(|w| back(&w.foot)).collect());
            if posts.is_empty() {
                single.push((walls.remove(0), middles[0]));
                continue;
            }
            let rings = room.close(&mut walls, &mut posts, &mut done)?;
            for (wall, foot) in rings {
                single.push((wall, foot));
            }
            if walls.is_empty() {
                continue;
            }
            let Some(to) = room.to else {
                return refuse(
                    "a face shrinks to nothing in more than one place",
                    room.point(0),
                );
            };
            tops.push(room.cover(walls, posts, to, &mut done)?);
        }
        room.finish_rings(single, &mut tops, &mut done)?;
        let around = room
            .out
            .edges
            .iter()
            .fold(room.around, |b, e| b.union(&e.curve.bounds(e.range)));
        let whole = |surface: usize, sense: f64, loops: Vec<Vec<Coedge>>| Face {
            surface,
            sense,
            loops,
            base: false,
            bounds: around,
            outline: Default::default(),
        };
        let mut faces = vec![whole(from, -room.up(), floors)];
        if let Some(to) = room.to.filter(|_| !tops.is_empty()) {
            faces.push(whole(to, room.up(), tops));
        }
        for w in done.into_iter().filter(|w| !w.hinge) {
            let mut loops = vec![w.path];
            loops.extend(w.rings);
            faces.push(whole(w.surface, w.sense, loops));
        }
        let mut out = room.out;
        if !outwards {
            // So far everything was seen from the other side.
            for l in faces.iter_mut().flat_map(|f| &mut f.loops) {
                l.reverse();
                l.iter_mut().for_each(|c| c.forward = !c.forward);
            }
            faces[0].sense = f.sense;
            if faces.len() > 1 && Some(faces[1].surface) == to.map(|_| self.surfaces.len()) {
                faces[1].sense = -f.sense;
            }
        }
        out.faces = faces;
        out.bounds = around;
        compact(&mut out);
        for i in 0..out.faces.len() {
            out.faces[i].base = out.base_of(&out.faces[i])?;
        }
        out.clear_poles()?;
        out.check()?;
        out.check_apart()?;
        for f in out.faces.iter().filter(|f| !f.loops.is_empty()) {
            out.check_nested(f)?;
        }
        Ok(out)
    }

    /// The walls around one loop of a face, and the posts between them.
    #[allow(clippy::type_complexity)]
    fn stand(&self, room: &mut Room, l: &[Coedge]) -> Result<(Vec<Wall>, Vec<Post>, Vec<Sample>)> {
        let from = room.from;
        let along_loop = |c: &Coedge| -> Result<Sample> {
            let e = &self.edges[c.edge];
            let x = self.sample(e, 0.5 * (e.range.0 + e.range.1))?;
            let way = if c.forward { 1.0 } else { -1.0 };
            Ok(Sample {
                tangent: scale(&x.tangent, &way),
                ..x
            })
        };
        let end = |c: &Coedge, last: bool| {
            self.edges[c.edge]
                .ends
                .map(|v| v[(c.forward == last) as usize])
        };
        // Edges in a row beside one surface have one wall.
        let mut runs: Vec<(usize, Vec<Coedge>)> = Vec::new();
        for c in l {
            let s = self.bound_at(&self.edges[c.edge], from)?;
            match runs.last_mut().filter(|r| r.0 == s) {
                Some(r) => r.1.push(*c),
                None => runs.push((s, vec![*c])),
            }
        }
        if runs.len() > 1 && runs[0].0 == runs[runs.len() - 1].0 {
            let mut last = runs.pop().unwrap();
            last.1.append(&mut runs[0].1);
            runs[0] = last;
        }
        let closed = runs.len() == 1;
        let mut walls = Vec::new();
        let mut middles = Vec::new();
        let mut posts = Vec::new();
        for (k, (s, run)) in runs.iter().enumerate() {
            let x = along_loop(&run[0])?;
            let inward = cross(
                &scale(&room.shape(from).project(&x.p).normal, &room.sense),
                &x.tangent,
            );
            let sense = -dot(&room.shape(*s).project(&x.p).normal, &inward).signum();
            let e = &self.edges[run[0].edge];
            let same = run.len() == 1 && e.on.contains(&from) && e.on.contains(s);
            let mut ends = None;
            if !closed {
                let mut place =
                    |v: Option<usize>, pair: [usize; 2]| -> Result<(usize, [usize; 2])> {
                        let v = v.ok_or(Error::Inconsistent("loop is not connected"))?;
                        let on = self.post_on(v, pair, from)?;
                        let all = [from, on[0], on[1], pair[0], pair[1]];
                        let mut each: Vec<usize> = Vec::new();
                        let known = &self.vertices[v].on;
                        all.into_iter().chain(known.iter().copied()).for_each(|s| {
                            if !each.contains(&s) {
                                each.push(s);
                            }
                        });
                        Ok((room.vertex(self.vertices[v].p, &each)?, on))
                    };
                let before = runs[(k + runs.len() - 1) % runs.len()].0;
                let after = runs[(k + 1) % runs.len()].0;
                let (a, _) = place(end(&run[0], false), [before, *s])?;
                let (b, on) = place(end(&run[run.len() - 1], true), [*s, after])?;
                posts.push(Post { on, tip: b });
                ends = Some([a, b]);
            }
            let hinge = match room.to {
                Some(to) => {
                    let mut off = 0.0f64;
                    for c in run {
                        let e = &self.edges[c.edge];
                        for part in [0.0, 0.3, 0.7, 1.0] {
                            let p = self
                                .sample(e, e.range.0 + part * (e.range.1 - e.range.0))?
                                .p;
                            off = off.max(room.shape(to).project(&p).distance.abs());
                        }
                    }
                    off <= room.tol.on
                }
                None => false,
            };
            let beside = if hinge { room.to.unwrap() } else { *s };
            let mut foot = forward(0);
            if same {
                let ends = ends.map(|[a, b]| if run[0].forward { [a, b] } else { [b, a] });
                let curve = ((*e.curve).clone(), e.range);
                foot.edge = room.add_edge(e.on, [from, beside], curve, ends);
                foot.forward = run[0].forward;
            } else {
                let on = [from, *s];
                let curve = match ends {
                    Some([a, b]) => {
                        let first = &self.edges[run[0].edge];
                        let start = if run[0].forward {
                            first.range.0
                        } else {
                            first.range.1
                        };
                        let way = self.sample(first, start)?.tangent;
                        let way = scale(&way, &if run[0].forward { 1.0 } else { -1.0 });
                        room.arc(on, [a, b], &way)?
                    }
                    None => match room.ring(on, &x) {
                        Some(ring) => ring,
                        None => return refuse("an edge of a moved face is not closed", x.p),
                    },
                };
                foot.edge = room.add_edge(on, [from, beside], curve, ends);
            }
            walls.push(Wall {
                surface: *s,
                sense,
                path: vec![foot],
                foot,
                hinge,
                rings: vec![],
            });
            middles.push(x);
        }
        Ok((walls, posts, middles))
    }
}

impl Room {
    /// End all walls that end below the new face. Returns those that go all the way
    /// around by themselves after that.
    fn close(
        &mut self,
        walls: &mut Vec<Wall>,
        posts: &mut Vec<Post>,
        done: &mut Vec<Wall>,
    ) -> Result<Vec<(Wall, Sample)>> {
        let mut alone = Vec::new();
        while walls.len() > 1 {
            let n = walls.len();
            // Post `i` stands between walls `i` and `i + 1`.
            let beside = |i: usize| [(i + n - 1) % n, i];
            // A wall between two parts of one surface can end without a point.
            let twin = (0..n).find(|&i| {
                let [a, b] = [(i + n - 1) % n, (i + 1) % n];
                walls[a].surface == walls[b].surface
                    && !walls[i].hinge
                    && !walls[a].hinge
                    && !walls[b].hinge
                    && self.parted(beside(i).map(|k| &posts[k]))
            });
            if let Some(i) = twin {
                self.pinch(walls, posts, i, &mut alone)?;
                continue;
            }
            let mut first: Option<(usize, P, f64)> = None;
            for i in (0..n).filter(|i| n > 2 && !walls[*i].hinge) {
                if let Some((p, h)) = self.end_of(beside(i).map(|k| &posts[k])) {
                    if first.as_ref().is_none_or(|x| h < x.2) {
                        first = Some((i, p, h));
                    }
                }
            }
            let Some((i, p, _)) = first else {
                break;
            };
            let past = self.past(&p);
            if past >= -self.tol.clear && past.abs() > self.tol.on && self.to.is_some() {
                return refuse("a moved face just loses an edge", p);
            }
            let [a, b] = beside(i);
            let c = (i + 1) % n;
            let mut on = posts[a].on.to_vec();
            on.extend(posts[b].on);
            on.sort();
            on.dedup();
            let v = self.vertex(p, &on)?;
            let mut ended = walls.remove(i);
            let mut post = [posts[a].clone(), posts[b].clone()];
            let [x, y] = [a, c].map(|k| if k > i { k - 1 } else { k });
            self.grow([&mut walls[x], &mut ended], &mut post[0], v)?;
            self.grow([&mut ended, &mut walls[y]], &mut post[1], v)?;
            done.push(ended);
            let pair = [walls[x].surface, walls[y].surface];
            let [s, t] = pair.map(|s| self.shape(s).project(&p).normal);
            if norm(&cross(&s, &t)) < FLAT {
                return refuse("walls beside a moved face do not cross", p);
            }
            posts[a] = Post { on: pair, tip: v };
            posts.remove(b);
        }
        Ok(alone)
    }

    /// Whether the new face does not cut the curve between two posts on the same two
    /// surfaces.
    fn parted(&self, posts: [&Post; 2]) -> bool {
        let Some(to) = self.to else {
            return true;
        };
        let tops = posts.map(|x| self.top_of(x, to));
        match tops {
            [Some(p), Some(q)] => dist(&p, &q) <= self.tol.on,
            _ => true,
        }
    }

    /// Close wall `i` along the surface that is on both sides of it.
    fn pinch(
        &mut self,
        walls: &mut Vec<Wall>,
        posts: &mut Vec<Post>,
        i: usize,
        alone: &mut Vec<(Wall, Sample)>,
    ) -> Result<()> {
        let n = walls.len();
        let [a, c] = [(i + n - 1) % n, (i + 1) % n];
        let ends = [posts[a].tip, posts[i].tip];
        let on = posts[a].on;
        if ends[0] != ends[1] {
            // From the lower end up, where that is clear.
            let [p, q] = ends.map(|v| self.point(v));
            let falls = self.height(&q) < self.height(&p) - self.tol.clear;
            let ([p, q], low) = if falls {
                ([q, p], [ends[1], ends[0]])
            } else {
                ([p, q], ends)
            };
            let way = self.heads(on, &p, &q);
            let arc = self.arc(on, low, &way)?;
            let between = [walls[a].surface, walls[i].surface];
            let mut along_top = forward(self.add_edge(on, between, arc, Some(low)));
            along_top.forward = !falls;
            walls[i].path.push(back(&along_top));
            walls[a].path.push(along_top);
        }
        if a != c {
            let rest = std::mem::take(&mut walls[c].path);
            walls[a].path.extend(rest);
            let kept = Post {
                on: posts[c].on,
                tip: posts[c].tip,
            };
            posts[a] = kept;
        }
        let sample = |room: &Room, w: &Wall| -> Result<Sample> {
            let e = &room.out.edges[w.foot.edge];
            let x = room.out.sample(e, 0.5 * (e.range.0 + e.range.1))?;
            let way = if w.foot.forward { 1.0 } else { -1.0 };
            Ok(Sample {
                tangent: scale(&x.tangent, &way),
                ..x
            })
        };
        let mut gone: Vec<usize> = if a != c { vec![i, c] } else { vec![i] };
        gone.sort();
        for k in gone.into_iter().rev() {
            let w = walls.remove(k);
            posts.remove(k);
            if k == i || a == c {
                let x = sample(self, &w)?;
                alone.push((w, x));
            }
        }
        if walls.len() == 1 {
            // Its boundary is closed by now.
            let w = walls.remove(0);
            posts.clear();
            let x = sample(self, &w)?;
            alone.push((w, x));
        }
        Ok(())
    }

    /// Let the posts grow up to the new face and close the walls there. Returns the loop
    /// of the new face.
    fn cover(
        &mut self,
        mut walls: Vec<Wall>,
        mut posts: Vec<Post>,
        to: usize,
        done: &mut Vec<Wall>,
    ) -> Result<Vec<Coedge>> {
        let n = walls.len();
        for (i, post) in posts.iter_mut().enumerate() {
            let tip = self.point(post.tip);
            let Some(p) = self.top_of(post, to) else {
                return refuse("a moved face does not reach the one beside it", tip);
            };
            let on = [post.on[0], post.on[1], to];
            let v = self.vertex(p, &on)?;
            let mut pair = [i, (i + 1) % n].map(|k| {
                std::mem::replace(
                    &mut walls[k],
                    Wall {
                        surface: 0,
                        sense: 0.0,
                        path: vec![],
                        foot: forward(0),
                        hinge: false,
                        rings: vec![],
                    },
                )
            });
            let [left, right] = &mut pair;
            self.grow([left, right], post, v)?;
            let [left, right] = pair;
            walls[i] = left;
            walls[(i + 1) % n] = right;
        }
        let mut top = Vec::new();
        for (i, mut w) in walls.into_iter().enumerate() {
            if w.hinge {
                top.push(w.foot);
                done.push(w);
                continue;
            }
            let ends = [posts[(i + n - 1) % n].tip, posts[i].tip];
            let p = self.point(ends[0]);
            if ends[0] == ends[1] {
                return refuse("a moved face loses an edge", p);
            }
            let way = self.top_way(&w, to, &p);
            let arc = self.arc([to, w.surface], ends, &way)?;
            let e = self.add_edge([to, w.surface], [to, w.surface], arc, Some(ends));
            w.path.push(back(&forward(e)));
            top.push(forward(e));
            done.push(w);
        }
        Ok(top)
    }

    /// The way along the edge of the new face at a wall, the same way round as below.
    fn top_way(&self, w: &Wall, to: usize, p: &P) -> P {
        let lid = scale(&self.shape(to).project(p).normal, &self.up());
        let side = scale(&self.shape(w.surface).project(p).normal, &w.sense);
        let way = unit(&cross(&lid, &side));
        if self.outwards {
            way
        } else {
            scale(&way, &-1.0)
        }
    }

    /// Finish the walls that go all the way around.
    fn finish_rings(
        &mut self,
        mut single: Vec<(Wall, Sample)>,
        tops: &mut Vec<Vec<Coedge>>,
        done: &mut Vec<Wall>,
    ) -> Result<()> {
        if let Some(to) = self.to {
            for (mut w, x) in single {
                if w.hinge {
                    tops.push(vec![w.foot]);
                    done.push(w);
                    continue;
                }
                let start = settle(self.shape(w.surface), self.shape(to), x.p, &x.p, &x.tangent);
                let ring = start.and_then(|p| {
                    let way = self.top_way(&w, to, &p);
                    self.ring(
                        [to, w.surface],
                        &Sample {
                            p,
                            tangent: way,
                            ..x
                        },
                    )
                });
                if let Some(ring) = ring {
                    let e = self.add_edge([to, w.surface], [to, w.surface], ring, None);
                    w.rings.push(vec![back(&forward(e))]);
                    tops.push(vec![forward(e)]);
                } else {
                    self.closes(&w)?;
                }
                done.push(w);
            }
            return Ok(());
        }
        // Two walls can end where they meet.
        if let [(a, x), (b, _)] = &mut single[..] {
            let on = [a.surface, b.surface];
            let near = along(&x.p, self.limit, &self.rise(&x.p));
            let ring = self.ring(on, &Sample { p: near, ..*x });
            if let Some(ring) = ring.filter(|_| on[0] != on[1]) {
                let e = self.add_edge(on, on, ring, None);
                a.rings.push(vec![back(&forward(e))]);
                b.rings.push(vec![forward(e)]);
            }
        }
        for (w, _) in single {
            if w.rings.is_empty() {
                self.closes(&w)?;
            }
            done.push(w);
        }
        Ok(())
    }

    /// Whether a wall can have an end with one boundary all the way around.
    fn closes(&self, w: &Wall) -> Result<()> {
        let kind = self.shape(w.surface).kind;
        if w.path.len() > 1 || matches!(kind, Kind::Plane | Kind::Sphere) {
            return Ok(());
        }
        let e = &self.out.edges[w.foot.edge];
        let at = self.out.sample(e, e.range.0)?.p;
        refuse("a moved face does not reach the one beside it", at)
    }
}
