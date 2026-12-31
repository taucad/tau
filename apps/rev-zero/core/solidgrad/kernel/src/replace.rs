//! Faces put on other surfaces where edges come or go.
//!
//! The faces move one after the other. Each passes through a room, which is joined to the
//! solid or cut from it. A feature that moves as a whole, such as a hole, is taken out and
//! put back in its new place instead.

use crate::boolean::{boolean, Op};
use crate::error::{Error, Result};
use crate::offset::{lifted, Reach, Refaced};
use crate::scalar::{Real, Var};
use crate::sketch::{extrude, polygon, Frame};
use crate::solid::{Coedge, Face, Place, Solid, SurfaceRecord, Tolerance};
use crate::surface::{Kind, Placement, Surface};
use crate::vec3::{add, along, cross, dist, dot, norm, scale, sub, unit, P, V3};
use std::cell::Cell;

/// Sets the number of a surface apart from its name.
const MARK: char = '\u{1}';

/// Sets the number of a move that is still to come apart from the rest of a name.
const WAIT: char = '\u{2}';

fn refuse<T>(what: &'static str, at: P) -> Result<T> {
    Err(Error::Touching { what, at })
}

/// A surface that moves, with the faces on it.
struct Move {
    from: usize,
    /// Its new place, or `None` if it shrinks to nothing on the way.
    to: Option<SurfaceRecord>,
    /// How far it goes, where that is the same everywhere. Outwards is positive.
    by: Option<f64>,
}

/// The numbers of steps in which offsets are tried.
const STEPS: [usize; 5] = [1, 2, 3, 4, 7];

/// How many orders of the moves are tried.
const ATTEMPTS: usize = 4;

/// How many single moves are tried for each surface before the whole is refused.
const EFFORT: usize = 8;

fn waiting(k: usize) -> String {
    format!("{k}{WAIT}")
}

/// The number that `marked` gave a surface.
fn first_of(name: &str) -> Option<usize> {
    name.split_once(MARK)?.0.parse().ok()
}

/// A point of a plane and its normal.
type Plane<'a> = (&'a V3<Var>, &'a V3<Var>);

impl Refaced {
    /// The new surface of each face that got one.
    pub fn targets(&self) -> Vec<Option<SurfaceRecord>> {
        let old = self.out.faces.iter().map(|f| f.surface);
        let changed = old
            .zip(&self.faces)
            .map(|(old, new)| (old != *new).then_some(*new));
        changed
            .map(|s| s.map(|s| self.out.surfaces[s].clone()))
            .collect()
    }
}

impl Solid {
    /// `offset`, one face after the other. A face that still has to move can be lost that
    /// way although it would be there in the end. Shorter steps avoid that.
    pub(crate) fn offset_in_turn(
        &self,
        by: &[Var],
        name: &dyn Fn(usize) -> String,
    ) -> Result<Solid> {
        let _fit = crate::fit::from(&[self]);
        let mut base = self.clone();
        let mut lifts: Vec<Option<(Var, String)>> = vec![None; self.surfaces.len()];
        for (i, (f, by)) in self.faces.iter().zip(by).enumerate() {
            if by.v == 0.0 && by.d.iter().any(|d| *d != 0.0) {
                let what = "a face that only starts to move changes the edges";
                return Err(Error::InvalidInput(what));
            }
            let lift = by.clone() * Var::from(f.sense);
            match &lifts[f.surface] {
                Some((known, _)) if known.v != lift.v || known.d != lift.d => {
                    base.part_from(i);
                    lifts.push(Some((lift, name(i))));
                }
                Some(_) => {}
                None => lifts[f.surface] = Some((lift, name(i))),
            }
        }
        let mut refused = None;
        let work = Cell::new(EFFORT * (lifts.len() + 4));
        for steps in STEPS {
            let done = base.offset_in_steps(&lifts, steps, &work);
            match done.and_then(|s| self.check_offset(&s, by).map(|_| s)) {
                Err(e) => refused = refused.or(Some(e)),
                done => return done,
            }
        }
        Err(refused.unwrap())
    }

    /// Check the edges of an offset. No face may have passed them, and the faces next to
    /// them must come from one near there.
    fn check_offset(&self, result: &Solid, by: &[Var]) -> Result<()> {
        let size = self.bounds.diagonal();
        let tol = Tolerance::for_size(size);
        let far = by.iter().map(|b| b.v.abs()).fold(0.0, f64::max);
        let slack = 1e-6 * far + 10.0 * tol.clear;
        // How far a face goes together with all those around it.
        let corners: Vec<Vec<usize>> = (self.faces.iter())
            .map(|f| {
                let edges = f
                    .loops
                    .iter()
                    .flatten()
                    .map(|c| (c.edge, self.edges[c.edge].ends));
                let of = |(e, ends): (usize, Option<[usize; 2]>)| {
                    let n = self.vertices.len();
                    ends.map_or(vec![n + e], |ends| ends.to_vec())
                };
                edges.flat_map(of).collect()
            })
            .collect();
        let together = |i: usize| {
            let near = |j: &usize| corners[*j].iter().any(|v| corners[i].contains(v));
            let around = (0..by.len())
                .filter(near)
                .map(|j| by[j].v * by[i].v.signum());
            around.fold(by[i].v.abs(), f64::min)
        };
        let together: Vec<f64> = (0..by.len()).map(together).collect();
        // How far a point is ahead of a face that moves.
        let ahead = |i: usize, q: &P| {
            let f = &self.faces[i];
            let up = self.surfaces[f.surface].shape.project(q).distance * f.sense;
            up * by[i].v.signum()
        };
        let passed = |faces: &[usize], from: &P, q: &P| -> Result<bool> {
            let way = by[faces[0]].v;
            let all = |i: &usize| {
                let ahead = ahead(*i, q);
                by[*i].v * way > 0.0 && ahead > -slack && ahead < together[*i] - slack
            };
            if dist(from, q) <= slack || !faces.iter().all(all) {
                return Ok(false);
            }
            let side = if way < 0.0 {
                Place::Inside
            } else {
                Place::Outside
            };
            for part in [0.02, 0.35, 0.65, 0.98] {
                if self.locate(&along(from, part, &sub(q, from)), tol)? != side {
                    return Ok(false);
                }
            }
            Ok(true)
        };
        // How far a moved face can go past the edges of the old one, by the angles there.
        let spread = |i: usize| -> Result<f64> {
            let mut most: f64 = 0.0;
            for c in self.faces[i].loops.iter().flatten() {
                let e = &self.edges[c.edge];
                for part in [0.0, 0.5, 1.0] {
                    let x = self.sample(e, e.range.0 + part * (e.range.1 - e.range.0))?;
                    let [m, n] = e
                        .between
                        .map(|s| self.surfaces[s].shape.project(&x.p).normal);
                    let sine = norm(&cross(&m, &n));
                    most = most.max(far * (1.0 + dot(&m, &n).abs()) / sine.max(1e-9));
                }
            }
            Ok(1.5 * most)
        };
        let spread: Vec<f64> = (0..by.len()).map(spread).collect::<Result<_>>()?;
        // Whether a face with this normal arrives at a point.
        let reached = |q: &P, n: &P| -> Result<bool> {
            for (i, f) in self.faces.iter().enumerate() {
                let foot = self.surfaces[f.surface].shape.project(q);
                let off = by[i].v * f.sense - foot.distance;
                if off.abs() > 1e-3 * far || dot(&foot.normal, n).abs() < 0.99 {
                    continue;
                }
                let foot = along(q, -foot.distance, &foot.normal);
                if self.place_on_face(i, &foot, tol)? != Place::Outside {
                    return Ok(true);
                }
                for c in f.loops.iter().flatten() {
                    if spread[i] > size
                        || self
                            .nearest_on(&self.edges[c.edge], &foot, spread[i])?
                            .is_some()
                    {
                        return Ok(true);
                    }
                }
            }
            Ok(false)
        };
        for f in &result.faces {
            for c in f.loops.iter().flatten() {
                let e = &result.edges[c.edge];
                for part in [0.0, 0.21, 0.5, 0.83] {
                    let q = result
                        .sample(e, e.range.0 + part * (e.range.1 - e.range.0))?
                        .p;
                    let n = result.outward(f, &q);
                    for (faces, from) in self.below(&q, 2.0 * far, tol)? {
                        if passed(&faces, &from, &q)? {
                            return refuse("moved faces leave a part behind", q);
                        }
                    }
                    if !reached(&q, &n)? {
                        return refuse("moved faces take a part too much", q);
                    }
                }
            }
        }
        Ok(())
    }

    /// The faces that have a point straight below `q` and not further than `far`, one by
    /// one, and also those that meet at an edge or a corner next to it.
    fn below(&self, q: &P, far: f64, tol: Tolerance) -> Result<Vec<(Vec<usize>, P)>> {
        let mut out = Vec::new();
        for (i, f) in self.faces.iter().enumerate() {
            if f.bounds.touches_ball(q, far) {
                let foot = self.surfaces[f.surface].shape.project(q);
                let foot = along(q, -foot.distance, &foot.normal);
                if self.place_on_face(i, &foot, tol)? != Place::Outside {
                    out.push((vec![i], foot));
                }
            }
        }
        let beside = |edge: &dyn Fn(usize) -> bool| -> Vec<usize> {
            let has = |i: &usize| self.faces[*i].loops.iter().flatten().any(|c| edge(c.edge));
            (0..self.faces.len()).filter(has).collect()
        };
        for (i, e) in self.edges.iter().enumerate() {
            if let Some((t, _)) = self.nearest_on(e, q, far)? {
                let x = self.sample(e, t)?;
                if dot(&sub(q, &x.p), &x.tangent).abs() <= tol.clear {
                    out.push((beside(&|c| c == i), x.p));
                }
            }
        }
        for (i, v) in self.vertices.iter().enumerate() {
            if dist(&v.p, q) > far {
                continue;
            }
            let faces = beside(&|c| self.edges[c].ends.is_some_and(|e| e.contains(&i)));
            let n: Vec<P> = faces
                .iter()
                .map(|i| self.outward(&self.faces[*i], &v.p))
                .collect();
            // Two walls alone leave a direction free, in which nothing moves.
            let corner = n.iter().any(|a| {
                let more = |b: &P| n.iter().any(|c| dot(&cross(a, b), c).abs() > 1e-3);
                n.iter().any(more)
            });
            if corner {
                out.push((faces, v.p));
            }
        }
        Ok(out)
    }

    /// Give a face a surface of its own.
    fn part_from(&mut self, face: usize) {
        let old = self.faces[face].surface;
        let new = self.surfaces.len();
        self.surfaces.push(self.surfaces[old].clone());
        self.faces[face].surface = new;
        let edges: Vec<usize> = self.faces[face]
            .loops
            .iter()
            .flatten()
            .map(|c| c.edge)
            .collect();
        for e in edges {
            let e = &mut self.edges[e];
            let sides = e.on.iter_mut().chain(&mut e.between);
            sides.filter(|s| **s == old).for_each(|s| *s = new);
            for v in e.ends.into_iter().flatten() {
                let on = &mut self.vertices[v].on;
                if !on.contains(&new) {
                    on.iter_mut().filter(|s| **s == old).for_each(|s| *s = new);
                }
            }
        }
    }

    fn offset_in_steps(
        &self,
        lifts: &[Option<(Var, String)>],
        steps: usize,
        work: &Cell<usize>,
    ) -> Result<Solid> {
        let size = self.bounds.diagonal();
        let part = Var::from(1.0 / steps as f64);
        let mut now = self.marked();
        for _ in 0..steps {
            let mut moves: Vec<Move> = Vec::new();
            for f in &now.faces {
                let old = &now.surfaces[f.surface];
                if moves.iter().any(|m| m.from == f.surface) {
                    continue;
                }
                let first = first_of(&old.name);
                let Some((lift, name)) = first.and_then(|i| lifts[i].as_ref()) else {
                    return Err(Error::Inconsistent("a face lost its name"));
                };
                if lift.v == 0.0 {
                    continue;
                }
                let lift = lift.clone() * part.clone();
                let radius = match old.shape.kind {
                    Kind::Cylinder | Kind::Sphere => old.shape.a,
                    Kind::Torus | Kind::Helix => old.shape.b,
                    _ => f64::INFINITY,
                };
                let (to, by) = if -lift.v >= radius {
                    (None, -f.sense * radius)
                } else {
                    let source = lifted(old, &lift, size)?;
                    let to = SurfaceRecord {
                        shape: source.value(),
                        source,
                        name: format!("{}{MARK}{name}", first.unwrap()),
                    };
                    (Some(to), f.sense * lift.v)
                };
                moves.push(Move {
                    from: f.surface,
                    to,
                    by: Some(by),
                });
            }
            now = now.in_turn(&moves, None, work)?;
        }
        Ok(now.unmarked())
    }

    /// The hollow inside a shell after it has grown out through the open faces of the
    /// solid, each as far beyond it as `out` says.
    pub(crate) fn opened(
        &self,
        hollow: Solid,
        open: &[usize],
        out: &[Var],
        thickness: &Var,
        name: &dyn Fn(usize) -> String,
    ) -> Result<Solid> {
        let size = self.bounds.diagonal();
        let tol = Tolerance::for_size(size);
        let mut now = hollow;
        for (&i, out) in open.iter().zip(out) {
            let f = &self.faces[i];
            let old = &self.surfaces[f.surface];
            let sense = Var::from(f.sense);
            let floor = lifted(old, &(-thickness.clone() * sense.clone()), size)?.value();
            let source = lifted(old, &(out.clone() * sense), size)?;
            let to = SurfaceRecord {
                shape: source.value(),
                source,
                name: name(i),
            };
            // The faces of the hollow below this one.
            let mut below = Vec::new();
            for g in 0..now.faces.len() {
                let points = now.points_around(g)?;
                if points
                    .iter()
                    .any(|p| floor.project(p).distance.abs() > tol.on)
                {
                    continue;
                }
                let mut over = false;
                for p in &points {
                    let foot = old.shape.project(p);
                    let foot = along(p, -foot.distance, &foot.normal);
                    over |= self.place_on_face(i, &foot, tol)? != Place::Outside;
                }
                if over {
                    below.push(g);
                }
            }
            if below.is_empty() {
                return refuse("nothing is left below an open face", f.bounds.center());
            }
            let far = thickness.v + out.v;
            let rooms = below
                .into_iter()
                .map(|g| now.swept(g, Some(&to), true, far));
            for room in rooms.collect::<Result<Vec<_>>>()? {
                now = boolean(&now, &room, Op::Union)?;
            }
        }
        Ok(now)
    }

    /// The solid with some faces on other surfaces. They may cross the old ones in the
    /// plane `still`. The chosen faces were `carried` as a whole, if that is given.
    pub(crate) fn replaced(
        &self,
        chosen: &[bool],
        to: &[Option<SurfaceRecord>],
        still: Option<Plane>,
        carried: Option<Placement<f64>>,
    ) -> Result<Solid> {
        let _fit = crate::fit::from(&[self]);
        // Faces on one surface that part get a copy each.
        let mut base = self.clone();
        let mut goals: Vec<(usize, Option<&str>)> = Vec::new();
        let mut moves: Vec<Move> = Vec::new();
        for (i, to) in to.iter().enumerate() {
            let goal = to.as_ref().map(|to| to.name.as_str());
            let from = self.faces[i].surface;
            let first = goals.iter().position(|g| g.0 == from);
            if let Some(first) = first {
                let known = goals.iter().find(|g| g.0 == from && g.1 == goal);
                if known.is_some() && goals[first].1 == goal {
                    continue;
                }
                base.part_from(i);
            }
            goals.push((from, goal));
            if let Some(to) = to {
                moves.push(Move {
                    from: base.faces[i].surface,
                    to: Some(to.clone()),
                    by: None,
                });
            }
        }
        let together = carried.is_some() && moves.len() > 1;
        if let Some(place) = carried {
            if let Some(done) = self.shifted(chosen, to, place)? {
                return Ok(done);
            }
        }
        let now = base.marked();
        for m in &mut moves {
            if let Some(to) = &mut m.to {
                to.name = format!("{}{MARK}{}", m.from, to.name);
            }
        }
        let go = |moves: &[Move]| now.in_turn(moves, still, &Cell::new(EFFORT * (moves.len() + 4)));
        let out = go(&moves)?;
        if moves.len() > 1 {
            // Faces that pass others may leave another shape if those go first.
            moves.reverse();
            let other = go(&moves).and_then(|s| Ok(s.measure_plain()?.volume.value));
            let volume = out.measure_plain()?.volume.value;
            let same = |v: f64| (v - volume).abs() <= 1e-9 * self.bounds.diagonal().powi(3);
            if !other.map_or(!together, same) {
                let at = self.bounds.center();
                return refuse("the order of the moved faces makes a difference", at);
            }
        }
        Ok(out.unmarked())
    }

    /// The same solid with the number of each surface in front of its name.
    fn marked(&self) -> Solid {
        let mut out = self.clone();
        out.history = None;
        for (i, s) in out.surfaces.iter_mut().enumerate() {
            s.name = format!("{i}{MARK}{}", s.name);
        }
        out
    }

    fn unmarked(mut self) -> Solid {
        let plain = |name: &mut String| {
            if let Some((_, rest)) = name.rsplit_once(MARK) {
                *name = rest.to_string();
            }
        };
        self.surfaces.iter_mut().for_each(|s| plain(&mut s.name));
        let kinks = self.kinks.iter_mut();
        kinks.flat_map(|k| &mut k.between).for_each(plain);
        self
    }

    /// Move surfaces one after the other. A face can be cut away before its turn although
    /// its own move would bring it back. This shows in the result, and such faces go first
    /// in the next attempt.
    fn in_turn(&self, moves: &[Move], still: Option<Plane>, work: &Cell<usize>) -> Result<Solid> {
        let blocked = self.blocked(moves)?;
        let mut start = self.clone();
        // While a face waits, its name says so.
        for (k, m) in moves.iter().enumerate() {
            let name = &mut start.surfaces[m.from].name;
            *name = format!("{}{name}", waiting(k));
        }
        let mut order: Vec<usize> = (0..moves.len()).collect();
        let mut raised = 0;
        for _ in 0..ATTEMPTS {
            let (out, mut early, ended) = start.in_order(moves, &order, &blocked, still, work)?;
            for m in moves {
                let Some(to) = &m.to else { continue };
                for (i, f) in out.faces.iter().enumerate() {
                    if out.surfaces[f.surface].name != to.name {
                        continue;
                    }
                    let mut old = self.faces.iter().filter(|o| o.surface == m.from);
                    // A ring that becomes a cone can have its normal on the other side.
                    let kinds = [&self.surfaces[m.from], to].map(|s| s.shape.kind);
                    let other = kinds[0] == Kind::Torus && kinds[1] != Kind::Torus;
                    let p = out.points_around(i)?[0];
                    let turned = |o: &Face| match other {
                        true => dot(&self.outward(o, &p), &out.outward(f, &p)) < 0.0,
                        false => o.sense != f.sense,
                    };
                    if old.all(turned) {
                        return refuse("a moved face would turn around", f.bounds.center());
                    }
                }
            }
            let missed = start.missed(&out, moves, still)?;
            if missed.is_empty() {
                for k in ended {
                    start.check_ended(&out, &moves[k])?;
                }
                return Ok(out);
            }
            early.extend(missed);
            let (first, last): (Vec<usize>, Vec<usize>) = order
                .split_off(raised)
                .iter()
                .partition(|k| early.contains(k));
            if first.is_empty() {
                break;
            }
            raised += first.len();
            order.extend(first);
            order.extend(last);
        }
        refuse(
            "moved faces take each other away too early",
            self.bounds.center(),
        )
    }

    /// Move surfaces, the first ones first where possible. Also returns the moves whose
    /// faces were lost before their turn, and those whose faces ended on the way.
    fn in_order(
        &self,
        moves: &[Move],
        order: &[usize],
        blocked: &[Vec<usize>],
        still: Option<Plane>,
        work: &Cell<usize>,
    ) -> Result<(Solid, Vec<usize>, Vec<usize>)> {
        let mut now = self.clone();
        let mut left = order.to_vec();
        let (mut early, mut ended) = (Vec::new(), Vec::new());
        // Freeform faces take far longer.
        let free = |f: &Face| self.surfaces[f.surface].shape.kind == Kind::Spline;
        let price = if self.faces.iter().any(free) { 5 } else { 1 };
        while !left.is_empty() {
            let free = |k: &usize| !blocked[*k].iter().any(|i| left.contains(i));
            let mut refused = None;
            let mut done = None;
            // A wall may only reach the one beside it once that has moved too. Those that did
            // not work out are tried again after the others.
            let mut last = Vec::new();
            for k in left.iter().copied().filter(free) {
                if work.get() == 0 {
                    break;
                }
                work.set(work.get().saturating_sub(price));
                match now.after(k, &moves[k], still) {
                    Ok(next) => {
                        let lost = now.lost(&next, k, &left)?;
                        let arrived = match &moves[k].to {
                            Some(to) => next.faces_named(&to.name) >= now.faces_named(&waiting(k)),
                            None => true,
                        };
                        let fine = lost.is_empty() && arrived;
                        if fine || done.is_none() {
                            done = Some((k, next, lost, arrived));
                        }
                        if fine {
                            break;
                        }
                    }
                    Err(e) => refused = refused.or(Some(e)),
                }
                last.push(k);
            }
            let Some((k, next, lost, arrived)) = done else {
                let what = "moved faces take each other's place";
                let at = self.bounds.center();
                return Err(refused.unwrap_or(Error::Touching { what, at }));
            };
            early.extend(lost);
            if !arrived {
                ended.push(k);
            }
            now = next;
            left.retain(|i| *i != k && !last.contains(i));
            left.extend(last.into_iter().filter(|i| *i != k));
        }
        for f in &now.faces {
            if now.surfaces[f.surface].name.contains(WAIT) {
                return refuse("a part of a moved face stays behind", f.bounds.center());
            }
        }
        for s in &mut now.surfaces {
            if let Some((_, rest)) = s.name.split_once(WAIT) {
                s.name = rest.to_string();
            }
        }
        Ok((now, early, ended))
    }

    /// The number of faces on surfaces with names that begin like this.
    fn faces_named(&self, name: &str) -> usize {
        let named = |f: &&Face| self.surfaces[f.surface].name.starts_with(name);
        self.faces.iter().filter(named).count()
    }

    /// Check that a face that ended before it arrived is not missing in the result, where
    /// the walls around it may have moved apart again.
    fn check_ended(&self, result: &Solid, m: &Move) -> Result<()> {
        let Some(to) = &m.to else {
            return Ok(());
        };
        let tol = Tolerance::for_size(self.bounds.diagonal());
        let old = &self.surfaces[m.from].shape;
        for p in result.corners_and_middles()? {
            let foot = old.project(&p);
            let ahead = foot.distance;
            let past = to.shape.project(&p).distance;
            if past.abs() < 10.0 * tol.clear
                || (past > 0.0) != (ahead > 0.0)
                || past.abs() > ahead.abs()
            {
                continue;
            }
            let at = along(&p, -ahead, &foot.normal);
            for (i, f) in self.faces.iter().enumerate() {
                if f.surface != m.from || self.place_on_face(i, &at, tol)? == Place::Outside {
                    continue;
                }
                // Whether all from the face up to there has changed sides.
                let outwards = ahead * f.sense > 0.0;
                let mut swept = true;
                for part in [0.02, 0.2, 0.4, 0.6, 0.8, 0.98] {
                    let q = along(&at, part * ahead, &foot.normal);
                    let [was, is] = [self, result].map(|s| s.locate(&q, tol));
                    swept &=
                        (was? == Place::Inside) != outwards && (is? != Place::Outside) == outwards;
                }
                if swept {
                    return refuse("walls beside a moved face part again", p);
                }
            }
        }
        Ok(())
    }

    /// Points at all corners and on all edges.
    fn corners_and_middles(&self) -> Result<Vec<P>> {
        let mut points: Vec<P> = self.vertices.iter().map(|v| v.p).collect();
        for e in &self.edges {
            for part in [0.21, 0.5, 0.83] {
                points.push(
                    self.sample(e, e.range.0 + part * (e.range.1 - e.range.0))?
                        .p,
                );
            }
        }
        Ok(points)
    }

    /// The moves still to come of which `next` has fewer faces after move `k`.
    fn lost(&self, next: &Solid, k: usize, left: &[usize]) -> Result<Vec<usize>> {
        let tol = Tolerance::for_size(self.bounds.diagonal());
        let on = |s: &Solid, k: usize| -> Vec<usize> {
            let name = waiting(k);
            let named = |f: &usize| s.surfaces[s.faces[*f].surface].name.starts_with(&name);
            (0..s.faces.len()).filter(named).collect()
        };
        let mut out = Vec::new();
        for &i in left.iter().filter(|i| **i != k) {
            let (before, after) = (on(self, i), on(next, i));
            for &f in &before {
                let mut kept = before.len() == 1 && !after.is_empty();
                for &g in &after {
                    if kept {
                        break;
                    }
                    for p in next.points_around(g)? {
                        kept |= self.place_on_face(f, &p, tol)? != Place::Outside;
                    }
                }
                if !kept {
                    out.push(i);
                    break;
                }
            }
        }
        Ok(out)
    }

    /// The moves that did not happen everywhere: a corner or an edge of the result lies
    /// within the room that one of their faces should have passed through.
    fn missed(&self, result: &Solid, moves: &[Move], still: Option<Plane>) -> Result<Vec<usize>> {
        let tol = Tolerance::for_size(self.bounds.diagonal());
        let points = result.corners_and_middles()?;
        let mut out = Vec::new();
        for (k, m) in moves.iter().enumerate() {
            let old = &self.surfaces[m.from].shape;
            let passed = |p: &P| {
                let from = old.project(p).distance;
                let to = match (&m.to, m.by) {
                    (Some(to), _) => to.shape.project(p).distance,
                    // The surface ends as its own axis or center.
                    (None, by) => from + by.unwrap_or(0.0).abs(),
                };
                from.abs().min(to.abs()) > 10.0 * tol.clear && (from > 0.0) != (to > 0.0)
            };
            let mut near = Vec::new();
            for p in points.iter().filter(|p| passed(p)) {
                let foot = old.project(p);
                let foot = along(p, -foot.distance, &foot.normal);
                for (i, f) in self.faces.iter().enumerate() {
                    if f.surface == m.from
                        && matches!(
                            self.place_on_face(i, &foot, tol),
                            Ok(Place::Inside | Place::Face(_))
                        )
                    {
                        near.push(*p);
                        break;
                    }
                }
            }
            if near.is_empty() {
                continue;
            }
            // Walls that lean towards each other may have stopped the face before.
            let mut hit = false;
            for (room, _) in self.rooms(k, m, still)? {
                for p in &near {
                    hit |= matches!(room.locate(p, tol), Ok(Place::Inside));
                }
            }
            if hit {
                out.push(k);
            }
        }
        Ok(out)
    }

    /// The solid after one move.
    fn after(&self, k: usize, m: &Move, still: Option<Plane>) -> Result<Solid> {
        let mut now = self.clone();
        for (room, outwards) in self.rooms(k, m, still)? {
            let op = if outwards { Op::Union } else { Op::Difference };
            now = boolean(&now, &room, op)?;
        }
        Ok(now)
    }

    /// The moves that each has to wait for, since it ends on a surface that they leave.
    fn blocked(&self, moves: &[Move]) -> Result<Vec<Vec<usize>>> {
        let tol = Tolerance::for_size(self.bounds.diagonal());
        let points: Result<Vec<Vec<P>>> = moves.iter().map(|m| self.points_on(m.from)).collect();
        let points = points?;
        let onto = |m: &Move, i: usize| {
            let to = m.to.as_ref().map(|t| &t.shape);
            to.is_some_and(|t| {
                points[i]
                    .iter()
                    .all(|p| t.project(p).distance.abs() <= tol.clear)
            })
        };
        let waits = |(k, m): (usize, &Move)| {
            (0..moves.len())
                .filter(|i| *i != k && onto(m, *i))
                .collect()
        };
        Ok(moves.iter().enumerate().map(waits).collect())
    }

    /// Points around the faces on a surface.
    fn points_on(&self, surface: usize) -> Result<Vec<P>> {
        let mut out = Vec::new();
        for (i, f) in self.faces.iter().enumerate() {
            if f.surface == surface {
                out.extend(self.points_around(i)?);
            }
        }
        Ok(out)
    }

    fn points_around(&self, face: usize) -> Result<Vec<P>> {
        let f = &self.faces[face];
        let mut out = Vec::new();
        for c in f.loops.iter().flatten() {
            let e = &self.edges[c.edge];
            for k in 0..=8 {
                let t = e.range.0 + k as f64 / 8.0 * (e.range.1 - e.range.0);
                out.push(self.sample(e, t)?.p);
            }
        }
        if out.is_empty() {
            let s = &self.surfaces[f.surface].shape;
            out.extend((0..12).map(|k| s.point(k as f64, 0.7 * k as f64)));
        }
        Ok(out)
    }

    /// Points around a face and all over it.
    fn points_across(&self, face: usize) -> Result<Vec<P>> {
        let mut out = self.points_around(face)?;
        let f = &self.faces[face];
        let s = &self.surfaces[f.surface].shape;
        if s.kind == Kind::Plane {
            return Ok(out);
        }
        let turn = 2.0 * std::f64::consts::PI;
        let mut range = [[f64::INFINITY, f64::NEG_INFINITY]; 2];
        for p in &out {
            let q = s.project(p);
            for (r, x) in range.iter_mut().zip([q.u, q.v]) {
                *r = [r[0].min(x), r[1].max(x)];
            }
        }
        if s.kind != Kind::Spline {
            range[0] = [0.0, turn];
        }
        // A band can be much narrower than the ball or the tube that it lies on.
        let whole = match s.kind {
            Kind::Sphere => Some([-0.25 * turn, 0.25 * turn]),
            Kind::Torus | Kind::Helix => Some([0.0, turn]),
            _ => None,
        };
        let ranges = [Some(range[1]), whole];
        let tol = Tolerance::for_size(self.bounds.diagonal());
        for (i, across) in (0..24).flat_map(|i| ranges.map(|r| (i, r))) {
            let Some(across) = across else { continue };
            for j in 0..9 {
                let at = |r: [f64; 2], part: f64| r[0] + part * (r[1] - r[0]);
                let u = at(range[0], (i as f64 + 0.5) / 24.0);
                let p = s.point(u, at(across, (j as f64 + 0.5) / 9.0));
                if matches!(
                    self.place_on_face(face, &p, tol),
                    Ok(Place::Inside | Place::Face(_))
                ) {
                    out.push(p);
                }
            }
        }
        Ok(out)
    }

    /// The rooms that the faces on a moving surface pass through, and whether they do so
    /// on their way out.
    fn rooms(&self, k: usize, m: &Move, still: Option<Plane>) -> Result<Vec<(Solid, bool)>> {
        let size = self.bounds.diagonal();
        let tol = Tolerance::for_size(size);
        let name = waiting(k);
        let on = |s: &Solid| -> Vec<usize> {
            let named = |f: &usize| s.surfaces[s.faces[*f].surface].name.starts_with(&name);
            (0..s.faces.len()).filter(named).collect()
        };
        let to = m.to.as_ref();
        if let Some(by) = m.by {
            let faces = on(self).into_iter();
            let room = |f| Ok((self.swept(f, to, by > 0.0, by.abs())?, by > 0.0));
            return faces.map(room).collect();
        }
        let Some(target) = to else {
            return Err(Error::Inconsistent("a face goes nowhere"));
        };
        // How far a face goes to either side.
        let spread = |s: &Solid, f: usize| -> Result<(f64, f64)> {
            let face = &s.faces[f];
            let shape = &s.surfaces[face.surface].shape;
            let mut out = (0.0f64, 0.0f64);
            for p in s.points_across(f)? {
                let foot = target.shape.project(&p);
                let n = scale(&shape.project(&p).normal, &face.sense);
                let way = dot(&n, &foot.normal).signum();
                let far = -way * foot.distance;
                out = (out.0.min(far), out.1.max(far));
            }
            Ok(out)
        };
        let mut out = Vec::new();
        for f in on(self) {
            let (lo, hi) = spread(self, f)?;
            if hi.max(-lo) <= tol.on {
                continue;
            }
            let old = &self.surfaces[self.faces[f].surface];
            let shape = &old.shape;
            let planes = match still {
                Some(plane) => stays(&old.source, &target.source, plane, tol),
                None => hinge(shape, &target.shape).into_iter().collect(),
            };
            if planes.len() < 2 && (lo >= -tol.on || hi <= tol.on) {
                let outwards = hi > -lo;
                out.push((self.swept(f, to, outwards, hi.max(-lo))?, outwards));
                continue;
            }
            if planes.is_empty() {
                return refuse("a moved face crosses its old place", shape.origin);
            }
            // Divide the face where it stays.
            for k in 0..=planes.len() {
                let mut part = self.clone();
                for (plane, side) in [(k.checked_sub(1), 1.0), (Some(k), -1.0)] {
                    if let Some((at, way)) = plane.and_then(|k| planes.get(k)) {
                        part = boolean(&part, &self.half(at, way, side)?, Op::Intersection)?;
                        part.history = None;
                    }
                }
                for g in on(&part) {
                    // The other faces on this surface have their own turn.
                    let inside = |p: &P| Ok(self.place_on_face(f, p, tol)? != Place::Outside);
                    let probes: Result<Vec<bool>> =
                        part.points_around(g)?.iter().map(inside).collect();
                    if !probes?.into_iter().all(|x| x) {
                        continue;
                    }
                    let (lo, hi) = spread(&part, g)?;
                    if hi.max(-lo) <= tol.on {
                        continue;
                    }
                    if lo < -tol.on && hi > tol.on {
                        return refuse("a moved face crosses its old place", shape.origin);
                    }
                    let outwards = hi > -lo;
                    out.push((part.swept(g, to, outwards, hi.max(-lo))?, outwards));
                }
            }
        }
        Ok(out)
    }

    /// A block over all of the solid that lies on one side of a plane.
    fn half(&self, at: &V3<Var>, way: &V3<Var>, side: f64) -> Result<Solid> {
        let size = self.bounds.diagonal();
        let n: P = std::array::from_fn(|i| way[i].v);
        let foot = if n[0].abs() < 0.6 * norm(&n) {
            [1.0, 0.0, 0.0]
        } else {
            [0.0, 1.0, 0.0]
        };
        let x = cross(&foot.map(Var::from), way);
        let y = cross(way, &x);
        let long = |v: &V3<Var>| {
            let k = Var::from(1.0) / dot(v, v).sqrt();
            scale(v, &k)
        };
        let (x, y, z) = (long(&x), long(&y), long(way));
        let away = sub(&self.bounds.center(), &std::array::from_fn(|i| at[i].v));
        let plain = |v: &V3<Var>| -> P { std::array::from_fn(|i| v[i].v) };
        let [a, b] = [&x, &y].map(|v| Var::from(dot(&away, &plain(v))));
        let origin = add(at, &add(&scale(&x, &a), &scale(&y, &b)));
        let wide = 0.7 * size;
        let corners = [(-1.0, -1.0), (1.0, -1.0), (1.0, 1.0), (-1.0, 1.0)];
        let corner = |(i, j): (f64, f64)| [Var::from(i * wide), Var::from(j * wide)];
        let frame = Frame { origin, x, y };
        let deep = dot(&away, &plain(&z)).abs() + wide;
        let deep = scale(&z, &Var::from(side * deep));
        extrude("half", &frame, &[polygon(&corners.map(corner))], &deep)
    }

    /// The solid after a whole feature, such as a hole or a boss, moved. `None` if the
    /// chosen faces are not one.
    fn shifted(
        &self,
        chosen: &[bool],
        to: &[Option<SurfaceRecord>],
        place: Placement<f64>,
    ) -> Result<Option<Solid>> {
        let Some((lump, faces, solid)) = self.feature(chosen)? else {
            return Ok(None);
        };
        let size = self.bounds.diagonal();
        let put = |lump: &Solid, faces: &[Option<usize>]| {
            let mut new = Refaced::new(lump);
            for (i, f) in faces.iter().enumerate() {
                if let Some(to) = f.and_then(|f| to[f].as_ref()) {
                    let make = || Ok((to.name.clone(), to.source.clone()));
                    new.put(i, Var::from(0.0), make)?;
                }
            }
            let marked = faces.iter().map(|f| f.is_some_and(|f| chosen[f]));
            new.carried = Some((place.clone(), marked.collect()));
            lump.reseated(new, Reach::WithEdges(size))
        };
        let [away, back] = if solid {
            [Op::Difference, Op::Union]
        } else {
            [Op::Union, Op::Difference]
        };
        let whole = faces.iter().flatten().all(|f| chosen[*f]);
        let made = self.put_back(&lump, &faces, [away, back], put);
        match made {
            // Only a part of a feature moves.
            Err(_) if !whole => Ok(None),
            made => made.map(Some),
        }
    }

    /// The solid with a feature in the place where `put` puts it.
    fn put_back(
        &self,
        lump: &Solid,
        faces: &[Option<usize>],
        [away, back]: [Op; 2],
        put: impl Fn(&Solid, &[Option<usize>]) -> Result<Solid>,
    ) -> Result<Solid> {
        let size = self.bounds.diagonal();
        let tol = Tolerance::for_size(size);
        let mut rest = boolean(self, lump, away)?;
        rest.history = None;
        let volume = |s: &Solid| Ok(s.measure_plain()?.volume.value);
        // What crosses the feature may do so elsewhere afterwards, or not at all. So it is
        // taken whole where that makes no difference in its old place.
        if let Some((lump, faces)) = lump.healed(faces) {
            let same = boolean(&rest, &lump, back).and_then(|s| volume(&s));
            if same.is_ok_and(|v| (v - volume(self).unwrap_or(v)).abs() <= 1e-9 * size.powi(3)) {
                if let Ok(there) = put(&lump, &faces) {
                    return boolean(&rest, &there, back);
                }
            }
        }
        let there = put(lump, faces)?;
        // It has to stay on the faces that it was on.
        for (i, _) in faces.iter().enumerate().filter(|f| f.1.is_none()) {
            let lid = &there.surfaces[there.faces[i].surface];
            for p in there.points_around(i)? {
                let mut on = false;
                for (g, f) in rest.faces.iter().enumerate() {
                    on |= rest.surfaces[f.surface].name == lid.name
                        && rest.place_on_face(g, &p, tol)? != Place::Outside;
                }
                if !on {
                    return refuse("a moved feature leaves the face that it is on", p);
                }
            }
        }
        boolean(&rest, &there, back)
    }

    /// A feature without the cuts that others made in it. `None` if there are none.
    #[allow(clippy::type_complexity)]
    fn healed(&self, faces: &[Option<usize>]) -> Option<(Solid, Vec<Option<usize>>)> {
        let mut out = self.clone();
        let mut gone = vec![false; faces.len()];
        for lid in (0..faces.len()).filter(|i| faces[*i].is_none()) {
            let rim: Vec<usize> = self.faces[lid].loops[0].iter().map(|c| c.edge).collect();
            let cut = |l: &Vec<Coedge>| l.iter().all(|c| rim.contains(&c.edge));
            let found = |i: usize, l: &Vec<Coedge>| i != lid && l.len() == rim.len() && cut(l);
            let Some(i) =
                (0..faces.len()).find(|i| out.faces[*i].loops.iter().any(|l| found(*i, l)))
            else {
                continue;
            };
            let mut whole = out.faces[i].clone();
            whole.loops.retain(|l| !cut(l));
            whole.outline = Default::default();
            if whole.loops.is_empty() {
                whole.base = self.surfaces[whole.surface].shape.has_base();
            } else if let Ok(base) = out.base_of(&whole) {
                whole.base = base;
            }
            // An end of the feature is not a cut in it.
            let closed = matches!(
                self.surfaces[whole.surface].shape.kind,
                Kind::Sphere | Kind::Torus
            );
            if (whole.loops.is_empty() && !closed) || out.check_nested(&whole).is_err() {
                continue;
            }
            out.faces[i] = whole;
            gone[lid] = true;
        }
        if !gone.contains(&true) {
            return None;
        }
        let mut each = gone.iter();
        out.faces.retain(|_| !each.next().unwrap());
        let kept = faces
            .iter()
            .zip(&gone)
            .filter(|x| !x.1)
            .map(|x| *x.0)
            .collect();
        out.keep_used();
        out.check().ok()?;
        Some((out, kept))
    }

    /// The feature that some faces belong to: a part of the boundary that whole loops of
    /// other faces set apart. It comes closed up as a solid, with the face that each of
    /// its faces is, and whether it is material.
    #[allow(clippy::type_complexity)]
    fn feature(&self, chosen: &[bool]) -> Result<Option<(Solid, Vec<Option<usize>>, bool)>> {
        let mut uses: Vec<Vec<(usize, usize)>> = vec![vec![]; self.edges.len()];
        for (i, f) in self.faces.iter().enumerate() {
            for (k, l) in f.loops.iter().enumerate() {
                l.iter().for_each(|c| uses[c.edge].push((i, k)));
            }
        }
        let mut within = chosen.to_vec();
        let mut open: Vec<usize> = (0..chosen.len()).filter(|f| chosen[*f]).collect();
        let mut rims: Vec<(usize, usize)> = Vec::new();
        while let Some(f) = open.pop() {
            for c in self.faces[f].loops.iter().flatten() {
                for &(g, l) in uses[c.edge].iter().filter(|u| u.0 != f) {
                    if within[g] {
                        continue;
                    }
                    if self.faces[g].loops.len() > 1 {
                        if !rims.contains(&(g, l)) {
                            rims.push((g, l));
                        }
                    } else {
                        within[g] = true;
                        open.push(g);
                    }
                }
            }
        }
        rims.retain(|r| !within[r.0]);
        let whole = |&(g, l): &(usize, usize)| {
            let mut edges = self.faces[g].loops[l].iter();
            edges.all(|c| uses[c.edge].iter().any(|u| within[u.0]))
        };
        if !rims.iter().all(whole) {
            return Ok(None);
        }
        let mut lump = self.clone();
        (lump.history, lump.kinks) = (None, vec![]);
        let mut faces: Vec<Option<usize>> = Vec::new();
        lump.faces.clear();
        for f in (0..within.len()).filter(|f| within[*f]) {
            lump.faces.push(self.faces[f].clone());
            faces.push(Some(f));
        }
        for (g, l) in rims {
            let rim = &self.faces[g];
            let mut cap = Face {
                sense: -rim.sense,
                loops: vec![rim.loops[l].clone()],
                outline: Default::default(),
                ..rim.clone()
            };
            // The lid lies on that side of the loop on which it is not endless.
            if lump.check_nested(&cap).is_err() {
                cap.sense = rim.sense;
                if lump.check_nested(&cap).is_err() {
                    return Ok(None);
                }
            }
            lump.faces.push(cap);
            faces.push(None);
        }
        let solid = lump.measure_plain()?.volume.value > 0.0;
        if !solid {
            for f in &mut lump.faces {
                f.sense = -f.sense;
                f.outline = Default::default();
                for l in &mut f.loops {
                    l.reverse();
                    l.iter_mut()
                        .for_each(|c: &mut Coedge| c.forward = !c.forward);
                }
            }
        }
        lump.keep_used();
        lump.check()?;
        Ok(Some((lump, faces, solid)))
    }

    /// Drop the edges and vertices that no face uses.
    fn keep_used(&mut self) {
        let mut used = vec![false; self.edges.len()];
        let coedges = self.faces.iter().flat_map(|f| f.loops.iter().flatten());
        coedges.for_each(|c| used[c.edge] = true);
        let mut to = vec![usize::MAX; self.edges.len()];
        let mut edges = Vec::new();
        for (i, e) in self.edges.drain(..).enumerate() {
            if used[i] {
                to[i] = edges.len();
                edges.push(e);
            }
        }
        self.edges = edges;
        for c in self
            .faces
            .iter_mut()
            .flat_map(|f| f.loops.iter_mut().flatten())
        {
            c.edge = to[c.edge];
        }
        let mut to = vec![usize::MAX; self.vertices.len()];
        let mut vertices = Vec::new();
        for v in self
            .edges
            .iter_mut()
            .filter_map(|e| e.ends.as_mut())
            .flatten()
        {
            if to[*v] == usize::MAX {
                to[*v] = vertices.len();
                vertices.push(self.vertices[*v].clone());
            }
            *v = to[*v];
        }
        self.vertices = vertices;
        self.faces
            .iter_mut()
            .for_each(|f| f.outline = Default::default());
    }
}

/// The planes in which a wall that leans stays where it was, from low to high. A ball or a
/// ring can cross its cone twice.
fn stays(
    old: &Surface<Var>,
    new: &Surface<Var>,
    (at, way): Plane,
    tol: Tolerance,
) -> Vec<(V3<Var>, V3<Var>)> {
    let still = (at.clone(), way.clone());
    let bulges = matches!(old.kind, Kind::Sphere | Kind::Torus);
    if !bulges || !matches!(new.kind, Kind::Cone | Kind::Cylinder) {
        return vec![still];
    }
    let height = dot(&sub(&new.origin, &old.origin), &new.z);
    let mut width = new.a.clone();
    if old.kind == Kind::Torus {
        width = width - old.a.clone();
    }
    let mut slope = Var::from(0.0);
    if new.kind == Kind::Cone {
        let (sin, cos) = new.b.clone().sin_cos();
        slope = sin / cos;
    }
    let square = Var::from(1.0) + slope.clone() * slope.clone();
    let up = Var::from(-2.0) * (width * slope + height) / square;
    if up.v.abs() <= 10.0 * tol.clear {
        return vec![still];
    }
    let more = (add(&new.origin, &scale(&new.z, &up)), way.clone());
    let along_way = dot(&sub(&more.0, at), way).v;
    if along_way > 0.0 {
        vec![still, more]
    } else {
        vec![more, still]
    }
}

/// The plane across the line in which two planes cross.
fn hinge(a: &Surface, b: &Surface) -> Option<(V3<Var>, V3<Var>)> {
    if a.kind != Kind::Plane || b.kind != Kind::Plane {
        return None;
    }
    let line = cross(&a.z, &b.z);
    if norm(&line) < 1e-9 {
        return None;
    }
    let line = unit(&line);
    let rows = [a.z, b.z, line];
    let rhs = [
        dot(&a.z, &a.origin),
        dot(&b.z, &b.origin),
        dot(&line, &a.origin),
    ];
    let at = crate::vec3::solve3(&rows, rhs)?;
    Some((at.map(Var::from), cross(&line, &a.z).map(Var::from)))
}
