//! Solids from the faces of a STEP file.

use super::form::Form;
use super::path::{Path, Space};
use super::{about, fail, ReadResult};
use crate::boolean::{compact, link, split_face};
use crate::curve::{meet, settle, Curve};
use crate::error::{Error, Result};
use crate::fit;
use crate::primitive::{face, frame, record, CURVE_TOL};
use crate::scalar::Var;
use crate::solid::{Coedge, Edge, Face, Solid, SurfaceRecord, Vertex};
use crate::spline::Grid;
use crate::surface::{Kind, Surface};
use crate::touch::follow_tip;
use crate::vec3::{add, along, cross, dist, dot, norm, scale, sub, unit, Bounds, P};
use std::collections::{BTreeMap, HashMap};
use std::f64::consts::TAU;
use std::sync::Arc;

/// Faces that meet at a smaller sine than this leave their edge too vague. A surface
/// across the edge then says where it is.
const SMOOTH: f64 = 0.01;
/// Edges further than this from their faces, as a share of the size, are not a matter of
/// rounding.
const WILD: f64 = 1e-3;
/// How often a stretch of an edge is looked at.
const LOOKS: usize = 8;

/// A side of a surface, by index and whether its normal points out.
type Side = (usize, bool);

/// An edge as the file gives it.
struct Wire {
    path: Path,
    /// Corners, by index.
    ends: [usize; 2],
    /// The faces that use it, and whether they run its way.
    uses: Vec<(Side, bool)>,
    /// The entity.
    id: u64,
}

/// The faces of one shell with their edges.
pub struct Shell {
    id: u64,
    surfaces: Vec<Surface<Var>>,
    names: Vec<String>,
    corners: Vec<P>,
    /// The corners by the cell of space that they are in.
    places: HashMap<[i64; 3], Vec<usize>>,
    wires: Vec<Wire>,
    /// Sides with a face that has no edges.
    whole: Vec<Side>,
    size: f64,
}

/// A face as the file gives it.
struct Outline {
    /// The number of its surface, or its own if it has none.
    surface: u64,
    outward: bool,
    edges: Vec<(usize, bool)>,
    /// Points where the file says that its surface may close up.
    ends: Vec<P>,
    name: String,
}

/// Wires that continue each other between the same two sides, each with whether it runs
/// their way.
struct Chain {
    wires: Vec<(usize, bool)>,
    uses: [(Side, bool); 2],
    /// Corners at its ends. `None` for a ring without a corner.
    ends: Option<[usize; 2]>,
}

/// A chain with the surfaces that define it.
struct Rail<'a> {
    shell: &'a Shell,
    chain: &'a Chain,
    /// What moves its ends onto the corners.
    shift: [P; 2],
}

impl Space<'_> {
    /// The faces of a shell, which may be turned inside out.
    pub fn shell(&self, id: u64) -> ReadResult<Shell> {
        let e = self.get(id)?;
        if e.name() == "ORIENTED_CLOSED_SHELL" {
            return self.shell(e.link(2)?);
        }
        if e.name() == "OPEN_SHELL" {
            return fail(Some(id), "this is a sheet and encloses nothing");
        }
        let mut out = Shell {
            id,
            surfaces: vec![],
            names: vec![],
            corners: vec![],
            places: HashMap::new(),
            wires: vec![],
            whole: vec![],
            size: 0.0,
        };
        // The edges of each face first, since they say how far its surface goes.
        let mut corners: HashMap<u64, usize> = HashMap::new();
        let mut wires: HashMap<u64, Option<usize>> = HashMap::new();
        let mut straight: HashMap<[usize; 2], usize> = HashMap::new();
        let mut facets: HashMap<u64, Surface<Var>> = HashMap::new();
        let mut faces = Vec::new();
        for mut f in e.links(1)? {
            let mut around = true;
            let mut e = self.get(f)?;
            while e.name() == "ORIENTED_FACE" {
                around ^= !e.yes(3);
                f = e.link(2)?;
                e = self.get(f)?;
            }
            if !matches!(e.name(), "ADVANCED_FACE" | "FACE_SURFACE" | "FACE") {
                return fail(
                    Some(f),
                    format!("faces of type {} cannot be read", e.name()),
                );
            }
            let mut mine: Vec<(usize, bool)> = Vec::new();
            let mut rings: Vec<Vec<usize>> = Vec::new();
            let mut gone = false;
            let mut ends = Vec::new();
            for b in e.links(1)? {
                let bound = self.get(b)?;
                let ring = self.get(bound.link(1)?)?;
                let along = bound.yes(2) == around;
                match ring.name() {
                    "VERTEX_LOOP" => {
                        ends.push(self.vertex(ring.link(1)?)?);
                        continue;
                    }
                    "EDGE_LOOP" => {}
                    "POLY_LOOP" => {
                        let points = ring.links(1)?;
                        let mut around = points
                            .into_iter()
                            .map(|p| self.corner(p, &mut out, &mut corners))
                            .collect::<ReadResult<Vec<_>>>()?;
                        around.dedup();
                        // A facet that closes the gap between repeats of one point.
                        if around.len() < 4 && (around.len() < 3 || around[0] == around[2]) {
                            gone = true;
                            continue;
                        }
                        for (k, a) in around.iter().enumerate() {
                            let b = around[(k + 1) % around.len()];
                            if *a == b {
                                continue;
                            }
                            let ends = [b.min(*a), b.max(*a)];
                            let wire = *straight.entry(ends).or_insert_with(|| {
                                out.wires.push(Wire {
                                    path: Path::line(ends.map(|k| out.corners[k])),
                                    ends,
                                    uses: vec![],
                                    id: ring.id,
                                });
                                out.wires.len() - 1
                            });
                            mine.push((wire, (ends[0] == *a) == along));
                        }
                        if !along {
                            around.reverse();
                        }
                        rings.push(around);
                        continue;
                    }
                    other => {
                        return fail(
                            Some(ring.id),
                            format!("loops of type {other} cannot be read"),
                        )
                    }
                }
                for o in ring.links(1)? {
                    let oriented = self.get(o)?;
                    oriented.part("ORIENTED_EDGE")?;
                    let (edge, way) = (oriented.link(3)?, oriented.yes(4) == along);
                    let wire = match wires.get(&edge) {
                        Some(w) => *w,
                        None => {
                            let wire = self.wire(edge, &mut out, &mut corners)?;
                            let index = wire.is_some().then_some(out.wires.len());
                            wires.insert(edge, index);
                            out.wires.extend(wire);
                            index
                        }
                    };
                    match wire {
                        Some(wire) => mine.push((wire, way)),
                        None => gone = true,
                    }
                }
            }
            if gone && mine.is_empty() {
                continue;
            }
            let corners = mine.iter().flat_map(|w| out.wires[w.0].ends);
            ends.extend(corners.map(|v| out.corners[v]));
            if e.name() == "FACE" {
                // A facet without a surface. Its loops run around its outward normal.
                let corner = |k: &usize| out.corners[*k];
                let Some(first) = rings.iter().flatten().next().map(corner) else {
                    return fail(Some(f), "a face has neither a surface nor corners");
                };
                let mut across = [0.0; 3];
                for ring in &rings {
                    for (k, a) in ring.iter().enumerate() {
                        let next = &ring[(k + 1) % ring.len()];
                        let [a, b] = [a, next].map(|k| sub(&corner(k), &first));
                        across = add(&across, &cross(&a, &b));
                    }
                }
                if !(norm(&across) > 0.0) {
                    return fail(Some(f), "a face has no area");
                }
                facets.insert(f, flat(&first, &unit(&across)));
                faces.push(Outline {
                    surface: f,
                    outward: true,
                    edges: mine,
                    ends,
                    name: e.text(0),
                });
                continue;
            }
            let outward = e.yes(3) == around;
            faces.push(Outline {
                surface: e.link(2)?,
                outward,
                edges: mine,
                ends,
                name: e.text(0),
            });
        }
        out.close_seams(&mut faces, self.near);
        let mut forms: HashMap<u64, Vec<(usize, bool)>> = HashMap::new();
        let mut covers: HashMap<u64, Vec<P>> = HashMap::new();
        let looks: Vec<Vec<(P, P)>> = out.wires.iter().map(|w| w.path.samples(LOOKS)).collect();
        for f in &faces {
            let seen = f.edges.iter().flat_map(|w| &looks[w.0]).map(|x| x.0);
            covers.entry(f.surface).or_default().extend(seen);
        }
        let mut owners: Vec<Vec<usize>> = vec![vec![]; out.wires.len()];
        for (face, outline) in faces.into_iter().enumerate() {
            let Outline {
                surface,
                outward,
                edges: mine,
                ends,
                name,
            } = outline;
            // A ring that ends on its axis has two such ends, and a face with a corner at
            // one is wanted with that at the top.
            let below = |s: &Surface<Var>| {
                let s = s.value();
                let near = |p: &&P| s.points().iter().any(|q| dist(p, q) < 1e3 * self.near);
                let tips = ends.iter().filter(near);
                let up = |p: &P| dot(&sub(p, &s.origin), &s.z) > 0.0;
                let mut ups = tips.map(up).peekable();
                s.pole().is_some() && ups.peek().is_some() && !ups.any(|up| up)
            };
            let known = forms.get(&surface).into_iter().flatten().copied();
            let known = known.into_iter().find(|f| !below(&out.surfaces[f.0]));
            let (index, flipped) = match known {
                Some(f) => f,
                None => {
                    let Form { shape, flipped } = match facets.remove(&surface) {
                        Some(shape) => Form {
                            shape,
                            flipped: false,
                        },
                        None => self.form(surface, &covers[&surface])?,
                    };
                    let shape = match below(&shape) {
                        true => shape.upside_down(),
                        false => shape,
                    };
                    out.surfaces.push(shape);
                    let given = name.trim();
                    let count = out.names.len() + 1;
                    out.names.push(match given {
                        "" | "NONE" => format!("face{count}"),
                        _ if out.names.iter().any(|n| n == given) => format!("{given}-{count}"),
                        _ => given.into(),
                    });
                    forms
                        .entry(surface)
                        .or_default()
                        .push((out.surfaces.len() - 1, flipped));
                    (out.surfaces.len() - 1, flipped)
                }
            };
            let side = (index, outward != flipped);
            if mine.is_empty() {
                out.whole.push(side);
            }
            for (wire, way) in mine {
                out.wires[wire].uses.push((side, way));
                owners[wire].push(face);
            }
        }
        if let Some(w) = out.wires.iter().find(|w| w.uses.len() != 2) {
            let what = "an edge is not shared by two faces, so the shell is not closed";
            return fail(Some(w.id), what);
        }
        out.face_alike(&owners)?;
        let mut b = Bounds::empty();
        looks.iter().flatten().for_each(|x| b.include(&x.0, 0.0));
        out.size = b.diagonal();
        if out.wires.is_empty() {
            let s = out.surfaces.first();
            out.size = s.map_or(0.0, |s| match s.value().extent() {
                Some(b) => 4.0 * b.diagonal(),
                None => 4.0 * (s.a.v.abs() + s.b.v.abs()),
            });
        }
        if !(out.size > 0.0 && out.size.is_finite()) {
            return fail(Some(id), "a shell has no size");
        }
        Ok(out)
    }

    /// The corner at a vertex, or at a point of a facet. Files repeat some under other
    /// numbers, and the repeats can differ by rounding.
    fn corner(
        &self,
        id: u64,
        out: &mut Shell,
        corners: &mut HashMap<u64, usize>,
    ) -> ReadResult<usize> {
        if let Some(k) = corners.get(&id) {
            return Ok(*k);
        }
        let vertex = self.file.kind(id).eq_ignore_ascii_case("VERTEX_POINT");
        let p = if vertex {
            self.vertex(id)?
        } else {
            self.point(id)?
        };
        let cell = p.map(|x| (x / self.near).floor() as i64);
        let around = (0..27).filter_map(|i| {
            let step = [i % 3, i / 3 % 3, i / 9].map(|k| k - 1);
            out.places.get(&[0, 1, 2].map(|k| cell[k] + step[k]))
        });
        let mut known = around.flatten().copied();
        let known = known.find(|k| dist(&out.corners[*k], &p) <= self.near);
        let k = known.unwrap_or_else(|| {
            out.corners.push(p);
            let k = out.corners.len() - 1;
            out.places.entry(cell).or_default().push(k);
            k
        });
        corners.insert(id, k);
        Ok(k)
    }

    /// An edge, or `None` for a line from a corner to itself.
    fn wire(
        &self,
        id: u64,
        out: &mut Shell,
        corners: &mut HashMap<u64, usize>,
    ) -> ReadResult<Option<Wire>> {
        let e = self.get(id)?;
        e.part("EDGE_CURVE")?;
        let mut ends = [0; 2];
        for (end, i) in ends.iter_mut().zip([1, 2]) {
            *end = self.corner(e.link(i)?, out, corners)?;
        }
        let at = ends.map(|k| out.corners[k]);
        let path = self.stretch(e.link(3)?, at, ends[0] == ends[1], e.yes(4))?;
        Ok(path.map(|path| Wire {
            path,
            ends,
            uses: vec![],
            id,
        }))
    }
}

/// Faces whose normals agree this well at an edge continue each other.
const FLOWING: f64 = 0.999;

impl Shell {
    /// Leave out faces between two edges that lie on each other, and join what they part.
    fn close_seams(&mut self, faces: &mut Vec<Outline>, near: f64) {
        let mut index = 0;
        while index < faces.len() {
            let [(a, along), (b, back)] = faces[index].edges[..] else {
                index += 1;
                continue;
            };
            // Both run around the face, so one goes back where the other came from.
            let [p, q] = [a, b].map(|w| &self.wires[w].path);
            let meets = |k: &f64| {
                let other = if along == back { 1.0 - k } else { *k };
                dist(&p.at(*k).0, &q.at(other).0) <= 1e3 * near
            };
            let beyond = |w: usize| {
                let mut others = faces.iter().enumerate().filter(|f| f.0 != index);
                others.any(|f| f.1.edges.iter().any(|e| e.0 == w))
            };
            let flat = a != b && [0.0, 0.13, 0.37, 0.5, 0.71, 1.0].iter().all(meets);
            if !(flat && beyond(a) && beyond(b)) {
                index += 1;
                continue;
            }
            faces.remove(index);
            for (wire, way) in faces.iter_mut().flat_map(|f| &mut f.edges) {
                if *wire == b {
                    (*wire, *way) = (a, *way != (along == back));
                }
                *wire -= (*wire > b) as usize;
            }
            self.wires.remove(b);
        }
    }

    /// Turn over the faces that disagree with their neighbours. Some files write a face
    /// with its back to the front. `owners` are the faces that use each wire.
    fn face_alike(&mut self, owners: &[Vec<usize>]) -> ReadResult<()> {
        let agree = |w: &Wire| w.uses[0].1 != w.uses[1].1;
        if self.wires.iter().all(agree) {
            return Ok(());
        }
        let count = owners.iter().flatten().max().map_or(0, |n| n + 1);
        let mut beside: Vec<Vec<(usize, bool, u64)>> = vec![vec![]; count];
        for (w, o) in self.wires.iter().zip(owners) {
            beside[o[0]].push((o[1], agree(w), w.id));
            beside[o[1]].push((o[0], agree(w), w.id));
        }
        let mut keeps: Vec<Option<bool>> = vec![None; count];
        for start in 0..count {
            if keeps[start].is_some() {
                continue;
            }
            keeps[start] = Some(true);
            let (mut todo, mut met) = (vec![start], vec![start]);
            while let Some(f) = todo.pop() {
                for (g, agree, id) in &beside[f] {
                    let keep = keeps[f] == Some(*agree);
                    match keeps[*g] {
                        None => {
                            keeps[*g] = Some(keep);
                            todo.push(*g);
                            met.push(*g);
                        }
                        Some(k) if k != keep => {
                            return fail(Some(*id), "the shell has only one side");
                        }
                        _ => {}
                    }
                }
            }
            // The most stay as they are.
            if 2 * met.iter().filter(|f| keeps[**f] == Some(true)).count() < met.len() {
                met.iter().for_each(|f| keeps[*f] = keeps[*f].map(|k| !k));
            }
        }
        // Edges cut most surfaces into one part that can be a face and one without end, so
        // the sense of the face must be wrong. On a sphere or torus both parts can be
        // faces. There the way around the edges is taken to be wrong, unless normals show
        // the opposite where faces continue each other.
        let closes = |((s, _), _): &(Side, bool)| {
            matches!(self.surfaces[*s].kind, Kind::Sphere | Kind::Torus)
        };
        let mut votes = vec![0; count];
        for (w, o) in self.wires.iter().zip(owners) {
            let k = (keeps[o[0]] == Some(true)) as usize;
            if keeps[o[0]] == keeps[o[1]] || !closes(&w.uses[k]) {
                continue;
            }
            for (at, _) in w.path.samples(3) {
                let normal = |((s, outward), _): &(Side, bool)| {
                    let n = self.surfaces[*s].value().project(&at).normal;
                    if *outward {
                        n
                    } else {
                        scale(&n, &-1.0)
                    }
                };
                let cos = dot(&normal(&w.uses[0]), &normal(&w.uses[1]));
                votes[o[k]] += (cos > FLOWING) as i32 - (cos < -FLOWING) as i32;
            }
        }
        let mut round = vec![false; count];
        for (w, o) in self.wires.iter().zip(owners) {
            w.uses
                .iter()
                .zip(o)
                .for_each(|(u, f)| round[*f] = closes(u));
        }
        for (w, o) in self.wires.iter_mut().zip(owners) {
            for (((_, outward), way), f) in w.uses.iter_mut().zip(o) {
                if keeps[*f] == Some(false) {
                    *outward ^= !round[*f] || votes[*f] < 0;
                    *way = !*way;
                }
            }
        }
        Ok(())
    }

    /// The solid inside, or outside if it is a cavity. Its parts are fitted as closely as
    /// the numbers of the file allow.
    pub fn solid(&self, feature: &str, cavity: bool) -> ReadResult<Solid> {
        let mut first = None;
        let shapes: Vec<Surface> = self.surfaces.iter().map(|s| s.value()).collect();
        for step in [1e-9, 1e-8, 1e-7, 1e-6, 5e-6] {
            let _at = fit::at_least(step);
            match self.fitted(feature, cavity, &shapes) {
                Ok(s) => return Ok(s),
                Err(e) => first = first.or(Some(e)),
            }
        }
        about(self.id, Err(first.unwrap()))
    }

    fn fitted(&self, feature: &str, cavity: bool, shapes: &[Surface]) -> Result<Solid> {
        let to = self.merged(shapes);
        let (chains, loose) = self.chains(shapes, &to)?;
        let mut out = Solid {
            surfaces: vec![],
            vertices: vec![],
            edges: vec![],
            faces: vec![],
            bounds: Bounds::empty(),
            kinks: vec![],
            history: None,
            fit: fit::now(),
            near_misses: fit::missed(),
        };
        for ((s, shape), name) in self.surfaces.iter().zip(shapes).zip(&self.names) {
            out.surfaces.push(SurfaceRecord {
                source: s.clone(),
                shape: shape.clone(),
                name: format!("{feature}/{name}"),
            });
        }
        let mut on = Vec::new();
        for c in &chains {
            // Curves of a file can end a little off their corners.
            let mut rail = Rail {
                shell: self,
                chain: c,
                shift: [[0.0; 3]; 2],
            };
            if let Some(ends) = c.ends {
                rail.lead(ends.map(|v| self.corners[v]));
            }
            on.push(rail.define(&mut out)?);
        }
        // Corners that still have edges.
        let mut meeting: BTreeMap<usize, Vec<usize>> = BTreeMap::new();
        for (i, c) in chains.iter().enumerate() {
            for v in c.ends.into_iter().flatten() {
                let at = meeting.entry(v).or_default();
                if at.last() != Some(&i) {
                    at.push(i);
                }
            }
        }
        let mut corner = HashMap::new();
        for (v, edges) in &meeting {
            let edges: Vec<[usize; 2]> = edges.iter().map(|e| on[*e]).collect();
            let vertex = self.vertex(&mut out, self.corners[*v], &edges)?;
            corner.insert(*v, out.vertices.len());
            out.vertices.push(vertex);
        }
        let mut sides: BTreeMap<Side, Vec<Coedge>> = BTreeMap::new();
        for (c, on) in chains.iter().zip(&on) {
            let ends = c.ends.map(|e| e.map(|v| corner[&v]));
            let mut rail = Rail {
                shell: self,
                chain: c,
                shift: [[0.0; 3]; 2],
            };
            if let Some(ends) = ends {
                rail.lead(ends.map(|v| out.vertices[v].p));
            }
            let [a, b] = on.map(|s| &out.surfaces[s].shape);
            let curve = rail.curve(a, b)?;
            for (side, forward) in c.uses {
                let edge = out.edges.len();
                sides
                    .entry(side)
                    .or_default()
                    .push(Coedge { edge, forward });
            }
            out.edges.push(Edge {
                on: *on,
                between: c.uses.map(|u| u.0 .0),
                range: (0.0, curve.length()),
                curve: Arc::new(curve),
                ends,
            });
        }
        let flat = |s: Side| (to[s.0].0, s.1 == to[s.0].1);
        for side in self.whole.iter().map(|s| flat(*s)).chain(loose) {
            sides.entry(side).or_default();
        }
        for e in &out.edges {
            out.bounds = out.bounds.union(&e.curve.bounds(e.range));
        }
        if out.edges.is_empty() {
            out.bounds.include(&[0.0; 3], self.size);
        }
        out.clear_poles()?;
        for ((surface, outward), coedges) in sides {
            let sense = if outward { 1.0 } else { -1.0 };
            let loops = link(&out, &coedges, surface, sense)?;
            let mut whole = Face {
                sense,
                ..face(surface, loops, out.bounds)
            };
            if whole.loops.is_empty() {
                if !out.surfaces[surface].shape.has_base() {
                    return Err(Error::Inconsistent(
                        "a face has no edges and does not close",
                    ));
                }
                whole.base = true;
            } else {
                whole.base = out.base_of(&whole)?;
                whole.outline = Default::default();
            }
            split_face(&mut out, whole, |_| None)?;
        }
        out.bounds = Bounds::empty();
        for i in 0..out.faces.len() {
            let around = out.room_of(&out.faces[i])?;
            out.faces[i].bounds = around;
            out.bounds = out.bounds.union(&around);
        }
        out.part_corners();
        // Files disagree on which way the shell of a cavity faces.
        let volume = out.measure_plain()?.volume.value;
        if (volume < 0.0) != cavity {
            for f in &mut out.faces {
                f.sense = -f.sense;
                for l in &mut f.loops {
                    l.reverse();
                    l.iter_mut().for_each(|c| c.forward = !c.forward);
                }
                f.outline = Default::default();
            }
        }
        compact(&mut out);
        out.check()?;
        Ok(out)
    }

    /// Which surface stands for each one, and whether it faces the same way. Files often
    /// divide one surface into several.
    fn merged(&self, shapes: &[Surface]) -> Vec<(usize, bool)> {
        let mut to: Vec<(usize, bool)> = (0..shapes.len()).map(|i| (i, true)).collect();
        let near = fit::now() * self.size;
        let turned = (3e2 * fit::now()).powi(2).max(1e-12);
        let mut on: Vec<Vec<usize>> = vec![vec![]; shapes.len()];
        for (i, w) in self.wires.iter().enumerate() {
            w.uses.iter().for_each(|u| on[u.0 .0].push(i));
        }
        let agree = |s: &Surface, t: &Surface, p: &P| {
            let (q, r) = (s.project(p), t.project(p));
            let c = dot(&q.normal, &r.normal);
            (q.distance.abs() <= near && c.abs() >= 1.0 - turned).then_some(c > 0.0)
        };
        let same = |a: usize, b: usize| -> Option<bool> {
            let (s, t) = (&shapes[a], &shapes[b]);
            if s.kind == Kind::Spline || t.kind == Kind::Spline {
                return None;
            }
            // Halves of a ring with a corner on the axis each stay two faces.
            if s.pole().is_some() && t.pole().is_some() && dot(&s.z, &t.z) < 0.0 {
                return None;
            }
            let mut way = None;
            for w in on[b].iter().map(|i| &self.wires[*i]) {
                for k in [0.0, 0.31, 0.67] {
                    let (p, d) = w.path.at(k);
                    let n = t.project(&p).normal;
                    for step in [0.0, 0.05 * self.size, -0.05 * self.size] {
                        let y = along(&p, step, &cross(&n, &d));
                        let q = t.project(&y);
                        way = Some(agree(s, t, &along(&y, -q.distance, &q.normal))?);
                    }
                }
            }
            way
        };
        for w in &self.wires {
            let [(a, _), (b, _)] = [w.uses[0].0, w.uses[1].0];
            let (ra, rb) = (to[a], to[b]);
            if ra.0 == rb.0 {
                continue;
            }
            let (p, _) = w.path.at(0.5);
            if agree(&shapes[a], &shapes[b], &p).is_none() {
                continue;
            }
            if let Some(way) = same(a, b) {
                // `b` faces like `a` or not, and so does all that `b` stood for.
                let flip = (way == ra.1) == rb.1;
                let (from, keep) = (rb.0, ra.0);
                for t in to.iter_mut().filter(|t| t.0 == from) {
                    *t = (keep, t.1 == flip);
                }
            }
        }
        to
    }

    /// The edges that are left when a surface needs none within itself, and the sides
    /// that have lost an edge that way.
    fn chains(&self, shapes: &[Surface], to: &[(usize, bool)]) -> Result<(Vec<Chain>, Vec<Side>)> {
        let mut loose = Vec::new();
        let mut uses: Vec<Option<[(Side, bool); 2]>> = Vec::new();
        for w in &self.wires {
            let [a, b] = [0, 1].map(|i| {
                let ((s, outward), way) = w.uses[i];
                ((to[s].0, outward == to[s].1), way)
            });
            if a.1 == b.1 && (a.0 != b.0 || a.0 .0 != b.0 .0) {
                return Err(Error::Inconsistent(
                    "two faces run the same way along an edge",
                ));
            }
            if a.0 == b.0 {
                if a.1 == b.1 {
                    return Err(Error::Inconsistent(
                        "a face runs twice the same way along an edge",
                    ));
                }
                loose.push(a.0);
                uses.push(None);
            } else if a.0 .0 == b.0 .0 {
                return Err(Error::Inconsistent("the solid has no thickness at an edge"));
            } else {
                uses.push(Some([a, b]));
            }
        }
        // The next wire at each end of each, where the two go on smoothly.
        let mut at: HashMap<usize, Vec<(usize, usize)>> = HashMap::new();
        for (i, w) in self
            .wires
            .iter()
            .enumerate()
            .filter(|x| uses[x.0].is_some())
        {
            for (k, v) in w.ends.iter().enumerate() {
                at.entry(*v).or_default().push((i, k));
            }
        }
        let mut next: HashMap<(usize, usize), (usize, usize)> = HashMap::new();
        for ends in at.values() {
            let [x, y] = ends[..] else {
                continue;
            };
            let sides = |i: usize, ahead: bool| {
                let mut s = uses[i].unwrap().map(|(side, way)| (side, way == ahead));
                s.sort();
                s
            };
            if sides(x.0, x.1 == 1) != sides(y.0, y.1 == 0) {
                continue;
            }
            let leaving = |(i, k): (usize, usize)| {
                let (p, d) = self.wires[i].path.at(k as f64);
                (p, scale(&d, &[1.0, -1.0][k]))
            };
            let ((p, d), (_, e)) = (leaving(x), leaving(y));
            // An edge that runs over the round end of a surface is divided there.
            let over = |u: (Side, bool)| {
                let ends = shapes[u.0 .0].round_ends();
                ends.iter().any(|q| dist(q, &p) < 1e-6 * self.size)
            };
            if uses[x.0].unwrap().into_iter().any(over) {
                continue;
            }
            let [a, b] = uses[x.0]
                .unwrap()
                .map(|u| shapes[u.0 .0].project(&p).normal);
            // Two surfaces that cross have only one way on.
            let vague = if norm(&cross(&a, &b)) > SMOOTH {
                0.1
            } else {
                1e-4
            };
            if norm(&add(&d, &e)) < vague {
                next.insert(x, y);
                next.insert(y, x);
            }
        }
        let mut done = vec![false; self.wires.len()];
        let mut out = Vec::new();
        for i in 0..self.wires.len() {
            let Some(own) = uses[i].filter(|_| !done[i]) else {
                continue;
            };
            // Go back to where the chain starts, or around it.
            let (mut start, mut ring) = ((i, 0), false);
            while let Some(before) = next.get(&start) {
                start = (before.0, 1 - before.1);
                if start == (i, 0) {
                    ring = true;
                    break;
                }
            }
            let mut wires = Vec::new();
            let mut here = start;
            loop {
                done[here.0] = true;
                wires.push((here.0, here.1 == 0));
                match next.get(&(here.0, 1 - here.1)) {
                    Some(after) if *after != start => here = *after,
                    _ => break,
                }
            }
            let end = |(i, k): (usize, usize)| self.wires[i].ends[k];
            let ends = (!ring).then(|| [end(start), end((here.0, 1 - here.1))]);
            let turned = wires.iter().find(|w| w.0 == i).is_some_and(|w| !w.1);
            let uses = own.map(|(side, way)| (side, way != turned));
            out.push(Chain { wires, uses, ends });
        }
        Ok((out, loose))
    }

    /// The corner where these edges end, on three surfaces that fix it well.
    fn vertex(&self, out: &mut Solid, p: P, edges: &[[usize; 2]]) -> Result<Vertex> {
        let mut on: Vec<usize> = Vec::new();
        for s in edges.iter().flatten() {
            if !on.contains(s) && !near_tip(&out.surfaces[*s].shape, &p, self.size) {
                on.push(*s);
            }
        }
        let normals = |on: &[usize]| -> Vec<P> {
            on.iter()
                .map(|s| out.surfaces[*s].shape.project(&p).normal)
                .collect()
        };
        let mut n = normals(&on);
        let best = |n: &[P]| {
            let mut best = (0.0, [0; 3]);
            for i in 0..n.len() {
                for j in 0..i {
                    for k in 0..j {
                        let det = dot(&n[i], &cross(&n[j], &n[k])).abs();
                        if det > best.0 * (1.0 + 1e-6) {
                            best = (det, [k, j, i]);
                        }
                    }
                }
            }
            best
        };
        let mut three = best(&n);
        let place = |out: &Solid, on: &[usize], three: [usize; 3]| {
            meet(three.map(|k| &out.surfaces[on[k]].shape), p)
        };
        // Where surfaces cross at small angles, small errors of the file move their
        // common point far.
        let off = on
            .iter()
            .map(|s| out.surfaces[*s].shape.project(&p).distance.abs());
        let off = off.fold(1e-9 * self.size, f64::max);
        let firm = |at: Result<P>| at.is_ok_and(|at| dist(&at, &p) < 20.0 * off);
        if three.0 < 1e-3 || !firm(place(out, &on, three.1)) {
            // A plane across the two that cross most clearly.
            let pairs = (0..n.len()).flat_map(|i| (0..i).map(move |j| (j, i)));
            let size = |(i, j): &(usize, usize)| norm(&cross(&n[*i], &n[*j]));
            let clear = pairs.max_by(|a, b| size(a).total_cmp(&size(b)));
            let Some((i, j)) = clear.filter(|x| size(x) > 1e-6) else {
                // At the tip of a cone or a ring, that alone says where it is.
                let ends_here = |s: &&usize| {
                    let s = &out.surfaces[**s].shape;
                    s.runs_to_tip() && near_tip(s, &p, self.size)
                };
                let Some(tip) = edges.iter().flatten().find(ends_here) else {
                    let what = "surfaces do not fix a vertex";
                    return Err(Error::Touching { what, at: p });
                };
                let planes = follow_tip(&out.surfaces[*tip], &p);
                let at = planes[0].shape.origin;
                let first = out.surfaces.len();
                out.surfaces.extend(planes);
                on.splice(0..0, first..first + 3);
                return Ok(Vertex { p: at, on });
            };
            on.push(out.surfaces.len());
            out.surfaces
                .push(record("", "across", flat(&p, &unit(&cross(&n[i], &n[j])))));
            n = on
                .iter()
                .map(|s| out.surfaces[*s].shape.project(&p).normal)
                .collect();
            three = best(&n);
        }
        let first = three.1.map(|k| on[k]);
        let at = place(out, &on, three.1)?;
        // A point to which a surface runs is where that surface says.
        let mut tips = (edges.iter().flatten()).flat_map(|s| out.surfaces[*s].shape.ends());
        let at = tips
            .find(|tip| dist(tip, &p) < 1e-6 * self.size)
            .unwrap_or(at);
        if !(dist(&at, &p) < WILD * self.size) {
            let what = "a corner is not where its faces meet";
            return Err(Error::Touching { what, at: p });
        }
        on.retain(|s| !first.contains(s));
        Ok(Vertex {
            p: at,
            on: first.into_iter().chain(on).collect(),
        })
    }
}

/// Whether a point is where a cone or a ring runs to its axis. Files round it.
fn near_tip(s: &Surface, p: &P, size: f64) -> bool {
    s.points().iter().any(|tip| dist(tip, p) < 1e-6 * size)
}

/// The plane through a point with this normal.
fn flat(p: &P, z: &P) -> Surface<Var> {
    let side = [0, 1, 2].map(|k| (z[k].abs() < 0.6) as u8 as f64);
    let x = unit(&cross(&side, z));
    frame(Kind::Plane, p.map(Var::from), x, *z, 0.0.into(), 0.0.into())
}

impl Rail<'_> {
    /// Move its ends to these points, and what is between along.
    fn lead(&mut self, to: [P; 2]) {
        let far = self.chain.wires.len() as f64;
        let from = [self.at(0.0).0, self.at(far).0];
        self.shift = [0, 1].map(|i| add(&self.shift[i], &sub(&to[i], &from[i])));
    }

    /// The point and the direction at `t`, which counts wires.
    fn at(&self, t: f64) -> (P, P) {
        let n = self.chain.wires.len();
        let i = (t as usize).min(n - 1);
        let (wire, forward) = self.chain.wires[i];
        let k = t - i as f64;
        let (p, d) = self.shell.wires[wire]
            .path
            .at(if forward { k } else { 1.0 - k });
        let share = t / n as f64;
        let p = along(
            &along(&p, 1.0 - share, &self.shift[0]),
            share,
            &self.shift[1],
        );
        (p, if forward { d } else { scale(&d, &-1.0) })
    }

    /// Where it may be less smooth, ends included.
    fn stops(&self) -> Vec<f64> {
        let mut out = vec![0.0];
        for (i, (wire, forward)) in self.chain.wires.iter().enumerate() {
            let mut inner = self.shell.wires[*wire].path.breaks();
            if !forward {
                inner = inner.iter().rev().map(|k| 1.0 - k).collect();
            }
            out.extend(inner.iter().map(|k| i as f64 + k));
            out.push(i as f64 + 1.0);
        }
        out
    }

    fn looks(&self) -> Vec<(P, P)> {
        let n = self.chain.wires.len() * LOOKS;
        (0..=n).map(|k| self.at(k as f64 / LOOKS as f64)).collect()
    }

    /// The two surfaces that define the edge. A new one is added if its faces are nearly
    /// tangent anywhere along it.
    fn define(&self, out: &mut Solid) -> Result<[usize; 2]> {
        let size = self.shell.size;
        let [i, j] = self.chain.uses.map(|u| u.0 .0);
        let [a, b] = [i, j].map(|s| &out.surfaces[s].shape);
        let looks = self.looks();
        let mut least = f64::INFINITY;
        for (p, _) in &looks {
            let (q, r) = (a.project(p), b.project(p));
            if q.distance.abs().max(r.distance.abs()) > WILD * size {
                let what = "an edge does not lie on its faces";
                return Err(Error::Touching { what, at: *p });
            }
            if !near_tip(a, p, size) && !near_tip(b, p, size) {
                least = least.min(norm(&cross(&q.normal, &r.normal)));
            }
        }
        if least > SMOOTH && !(least < 0.2 && self.passes(a, b)) {
            return Ok([i, j]);
        }
        // Put it across the simpler of the two.
        let i = if a.kind == Kind::Spline { j } else { i };
        let fence = self.fence(&out.surfaces[i].shape, &looks)?;
        let name = format!("{}|{}", self.shell.names[i], self.shell.names[j]);
        out.surfaces.push(record("", &name, fence));
        Ok([i, out.surfaces.len() - 1])
    }

    /// Whether two faces pass each other so flatly that the edge is as good as on both of
    /// them where they cross somewhere else.
    fn passes(&self, a: &Surface, b: &Surface) -> bool {
        let near = fit::now() * self.shell.size;
        let count = 4 * LOOKS * self.chain.wires.len();
        (0..=count).any(|k| {
            let (p, way) = self.at(k as f64 / (4 * LOOKS) as f64);
            let off = [a, b].map(|s| s.project(&p).distance.abs());
            let far = |x: P| dist(&x, &p) > 10.0 * near;
            off[0].max(off[1]) <= near && settle(a, b, p, &p, &way).is_none_or(far)
        })
    }

    /// A surface through the edge that stands across `s`.
    fn fence(&self, s: &Surface, looks: &[(P, P)]) -> Result<Surface<Var>> {
        let near = 1e-9 * self.shell.size;
        let up = |p: &P| s.project(p).normal;
        let (p, d) = looks[looks.len() / 2];
        let stands = |f: &Surface| {
            looks.iter().all(|(p, _)| {
                let q = f.project(p);
                q.distance.abs() < near && norm(&cross(&q.normal, &up(p))) > 0.5
            })
        };
        let plane = flat(&p, &unit(&cross(&d, &up(&p))));
        if stands(&plane.value()) {
            return Ok(plane);
        }
        let first = self.shell.wires[self.chain.wires[0].0].path.circle();
        if let Some((center, axis)) = first {
            let w = sub(&p, &center);
            let foot = along(&w, -dot(&w, &axis), &axis);
            let ring = Surface::ring(center, &axis, &foot, &unit(&cross(&up(&p), &d)));
            // `ring` takes the normal of the surface it makes.
            if stands(&ring) {
                return Ok(ring.moving(&vec![vec![]; ring.params().len()]));
            }
        }
        self.strip(s)
    }

    /// A freeform strip that stands on `s` along the edge.
    fn strip(&self, s: &Surface) -> Result<Surface<Var>> {
        const DEGREE: usize = 5;
        let n = self.chain.wires.len() as f64;
        let closed = self.chain.ends.is_none();
        let turn = if closed { TAU } else { n };
        let looks = self.looks();
        let length: f64 = looks.windows(2).map(|w| dist(&w[0].0, &w[1].0)).sum();
        let tall = 0.05 * length;
        let at = |u: f64| -> (P, P) {
            let (p, _) = self.at((u * n / turn).clamp(0.0, n));
            let q = s.project(&p);
            (along(&p, -q.distance, &q.normal), q.normal)
        };
        let stops = self.stops();
        let mut knots: Vec<(f64, usize)> = stops.iter().map(|t| (t * turn / n, DEGREE)).collect();
        loop {
            let grid = Grid::along(DEGREE, &knots, closed, [1, 2]);
            let feet: Vec<(P, P)> = grid.nodes(0).iter().map(|u| at(*u)).collect();
            let row = |way: f64| -> Vec<_> {
                feet.iter()
                    .map(|(p, n)| along(p, way * tall, n).map(Var::from))
                    .collect()
            };
            let made = crate::blend::through(grid, &[row(-1.0), row(1.0)]);
            let shape = made.value();
            let mut worst = 0.0_f64;
            let mut next = vec![knots[0]];
            for w in knots.windows(2) {
                let off = [0.23, 0.5, 0.77].map(|k| {
                    let u = w[0].0 + k * (w[1].0 - w[0].0);
                    dist(&shape.point(u, 0.5), &at(u).0)
                });
                let off = off.into_iter().fold(0.0, f64::max);
                worst = worst.max(off);
                if off > 1e-10 * self.shell.size {
                    next.push((0.5 * (w[0].0 + w[1].0), 1));
                }
                next.push(w[1]);
            }
            if next.len() == knots.len() || next.len() > 400 && worst < 1e-8 * self.shell.size {
                return Ok(made);
            }
            if next.len() > 400 {
                let what = "a smooth edge bends too sharply";
                return Err(Error::Touching {
                    what,
                    at: looks[0].0,
                });
            }
            knots = next;
        }
    }

    /// The edge on the surfaces that define it.
    fn curve(&self, a: &Surface, b: &Surface) -> Result<Curve> {
        let size = self.shell.size;
        let n = self.chain.wires.len() as f64;
        let ends = [self.at(0.0).0, self.at(n).0];
        if self.chain.ends.is_some_and(|e| e[0] != e[1]) {
            let way = sub(&ends[1], &ends[0]);
            let straight = (1..8).all(|k| {
                let x = along(&ends[0], k as f64 / 8.0, &way);
                let on = |s: &Surface| s.project(&x).distance.abs() < 1e-13 * size;
                let (p, _) = self.at(n * k as f64 / 8.0);
                let off = norm(&cross(&sub(&p, &ends[0]), &unit(&way)));
                on(a) && on(b) && off < WILD * size
            });
            if straight {
                return Ok(Curve::line(a, b, ends[0], ends[1]));
            }
        }
        let at = |t: f64| Ok(self.at(t));
        let closed = self.chain.ends.is_none();
        // A step all the way around would lead nowhere.
        let mut stops: Vec<f64> = self.stops();
        stops.extend((0..=4 * self.chain.wires.len()).map(|k| 0.25 * k as f64));
        stops.sort_by(f64::total_cmp);
        stops.dedup_by(|b, a| *b - *a < 1e-9);
        Curve::fitted(a, b, &at, &stops, closed, CURVE_TOL * size)
    }
}

impl Solid {
    /// A box around a face, from the coordinates that its edges reach.
    fn room_of(&self, f: &Face) -> Result<Bounds> {
        let s = &self.surfaces[f.surface].shape;
        let edges = f.loops.iter().flatten().map(|c| &self.edges[c.edge]);
        let edges = edges.fold(Bounds::empty(), |b, e| b.union(&e.curve.bounds(e.range)));
        if s.kind == Kind::Plane {
            return Ok(edges);
        }
        // Whether a loop goes around, and what the loops enclose in `(u, v)`.
        let (mut around, mut area) = (false, 0.0);
        let mut rect = [(f64::INFINITY, f64::NEG_INFINITY); 2];
        for l in &f.loops {
            let mut last: Option<[f64; 2]> = None;
            let mut first = [0.0; 2];
            let mut sum = 0.0;
            for c in l {
                let e = &self.edges[c.edge];
                for k in 0..=2 * LOOKS {
                    let k = k as f64 / (2 * LOOKS) as f64;
                    let k = if c.forward { k } else { 1.0 - k };
                    let [u, v] = self.place_in(s, e, e.range.0 + k * (e.range.1 - e.range.0))?;
                    let here = match last {
                        Some([a, b]) => [a + s.u_delta(u, a), b + s.v_delta(v, b)],
                        None => [u, v],
                    };
                    match last {
                        Some([a, b]) => {
                            sum += 0.5
                                * ((a - first[0]) * (here[1] - first[1])
                                    - (here[0] - first[0]) * (b - first[1]))
                        }
                        None => first = here,
                    }
                    last = Some(here);
                    for (r, x) in rect.iter_mut().zip(here) {
                        *r = (r.0.min(x), r.1.max(x));
                    }
                }
            }
            let last = last.unwrap_or(first);
            around |= (0..2).any(|k| (last[k] - first[k]).abs() > 1.0) && s.period().is_some();
            area += sum;
        }
        let all = f.loops.is_empty() || around || area * f.sense < 0.0;
        // The looks can miss a little on either side.
        for r in &mut rect {
            let pad = 0.1 * (r.1 - r.0);
            *r = (r.0 - pad, r.1 + pad);
        }
        if all && s.period().is_some() {
            rect[0] = (0.0, TAU);
            if let (from, Some(to)) = s.v_range() {
                rect[1] = (from, to);
            }
        }
        if let Some(tip) = self.tip_of(f)? {
            rect[1] = (rect[1].0.min(tip), rect[1].1.max(tip));
        }
        if let (from, Some(to)) = s.v_range() {
            if !s.is_tube() {
                rect[1] = (rect[1].0.max(from), rect[1].1.min(to));
            }
        }
        Ok(edges.union(&s.room_over(rect)))
    }
}
