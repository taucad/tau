//! Faces moved from their place, and faces that lean: draft angles.
//!
//! Only the surfaces under the chosen faces change. Edges, corners and all
//! other faces follow as they do for an offset.

use crate::error::{Error, Result};
use crate::offset::{fitted, moved, Reach, Refaced};
use crate::scalar::{Real, Var};
use crate::sketch::direction;
use crate::solid::{Place, Solid, SurfaceRecord, Tolerance};
use crate::surface::{Kind, Placement, Surface};
use crate::vec3::{add, along, cross, dist, dot, norm, scale, sub, Bounds, P, V3};
use std::cell::RefCell;
use std::collections::HashMap;
use std::f64::consts::{FRAC_PI_2, PI, TAU};
use std::rc::Rc;

/// Degree of a freeform leaning face around the part. It is straight the
/// other way.
const DEGREE: usize = 7;

/// A point on the neutral plane, and the way up the new face from there for
/// each unit of height.
type Ruling = Rc<(V3<Var>, V3<Var>)>;

/// How faces lean.
#[derive(Clone, Debug)]
pub struct Draft {
    /// The way the part leaves its mould. Any length.
    pub pull: V3<Var>,
    /// A point of the plane, square to `pull`, in which the faces stay put.
    pub neutral: V3<Var>,
    /// Between the leaning faces and `pull`, in radians. When positive, faces
    /// look towards `pull` and the part gets slimmer that way.
    pub angle: Var,
}

/// The part of a surface that carries a face, seen along the pull.
struct Wall {
    /// Whether the normal of the surface points out of the part.
    sense: f64,
    /// How far it must reach along the pull.
    heights: (f64, f64),
    /// On a ring, whether it crosses the neutral plane outside (1) or inside (-1) the
    /// circle in the middle of the tube.
    side: f64,
    /// The part of a ring that it takes up around the axis, if not all.
    around: Option<(f64, f64)>,
}

fn plain(v: &V3<Var>) -> P {
    [v[0].v, v[1].v, v[2].v]
}

/// Whether a number is zero and stays so when parameters change.
fn stays_zero(x: &Var, size: f64) -> bool {
    x.v.abs() <= 1e-12 * size && x.d.iter().all(|d| d.abs() <= 1e-10 * size.max(1.0))
}

/// Whether two surfaces are the same, and stay so when parameters change.
fn same_surface(a: &Surface<Var>, b: &Surface<Var>, size: f64) -> bool {
    let zero = |v: &V3<Var>, size: f64| v.iter().all(|x| stays_zero(x, size));
    let off = sub(&a.origin, &b.origin);
    let sizes = [(&a.a, &b.a), (&a.b, &b.b)];
    if a.kind != b.kind
        || !sizes
            .iter()
            .all(|(x, y)| stays_zero(&((*x).clone() - (*y).clone()), size))
    {
        return false;
    }
    match a.kind {
        Kind::Plane => zero(&sub(&a.z, &b.z), 1.0) && stays_zero(&dot(&off, &a.z), size),
        Kind::Cylinder => zero(&sub(&a.z, &b.z), 1.0) && zero(&cross(&off, &a.z), size),
        Kind::Sphere => zero(&off, size),
        Kind::Cone | Kind::Torus => zero(&sub(&a.z, &b.z), 1.0) && zero(&off, size),
        Kind::Helix | Kind::Spline => false,
    }
}

impl Draft {
    /// The pull with length one, once the angle is known to be fine.
    fn checked(&self) -> Result<V3<Var>> {
        if self.angle.v.is_nan() || self.angle.v.abs() > FRAC_PI_2 - 0.01 {
            return Err(Error::InvalidInput(
                "a draft angle must be below 89 degrees",
            ));
        }
        direction(&self.pull)
    }

    /// The surface through the line where `s` meets the neutral plane, leaning
    /// by the angle all along it.
    fn lean(
        &self,
        s: &SurfaceRecord,
        wall: &Wall,
        pull: &V3<Var>,
        size: f64,
    ) -> Result<Surface<Var>> {
        let (source, sense) = (&s.source, wall.sense);
        let (sin, cos) = self.angle.clone().sin_cos();
        let up = dot(&source.z, pull);
        if source.kind == Kind::Plane {
            // The part of the normal square to the pull.
            let level = sub(&source.z, &scale(pull, &up));
            let long = dot(&level, &level).sqrt();
            if long.v < 1e-6 {
                let what = "a face square to the pull has no draft angle";
                return Err(Error::InvalidInput(what));
            }
            let level = scale(&level, &(Var::cst(1.0) / long.clone()));
            let z = add(&scale(&level, &cos), &scale(pull, &(sin * Var::cst(sense))));
            // Climb the old plane to the neutral one.
            let slope = sub(pull, &scale(&source.z, &up));
            let climb = dot(&sub(&self.neutral, &source.origin), pull) / (long.clone() * long);
            let x = cross(pull, &level);
            return Ok(Surface {
                origin: add(&source.origin, &scale(&slope, &climb)),
                y: cross(&z, &x),
                x,
                z,
                ..source.clone()
            });
        }
        let tied = || cross(&source.z, pull).iter().all(|x| stays_zero(x, 1.0));
        let round = match source.kind {
            Kind::Sphere => true,
            Kind::Cylinder | Kind::Cone | Kind::Torus => tied(),
            _ => false,
        };
        if !round {
            return self.lean_freely(s, wall, pull, size);
        }
        // The circle in the neutral plane, and whether the wall looks away from its axis.
        let axis = match source.kind {
            Kind::Sphere => pull,
            _ => &source.z,
        };
        let height = dot(&sub(&self.neutral, &source.origin), axis);
        // Half the width of a ball or a tube at that height.
        let half = |r: &Var| -> Result<Var> {
            let square = r.clone() * r.clone() - height.clone() * height.clone();
            if square.v < 1e-6 * r.v * r.v {
                let what = "this curved face does not cross the neutral plane all the way round";
                return Err(Error::InvalidInput(what));
            }
            Ok(square.sqrt())
        };
        let (radius, outside) = match source.kind {
            Kind::Sphere => (half(&source.a)?, sense),
            Kind::Torus => {
                let side = Var::cst(wall.side);
                (
                    source.a.clone() + half(&source.b)? * side,
                    sense * wall.side,
                )
            }
            Kind::Cone => {
                let (sin, cos) = source.b.clone().sin_cos();
                (source.a.clone() + height.clone() * sin / cos, sense)
            }
            _ => (source.a.clone(), sense),
        };
        let at = |h: f64| {
            let above = h - dot(&plain(&self.neutral), &plain(pull));
            radius.v - outside * above * sin.v / cos.v
        };
        if radius.v <= 1e-9 * size || at(wall.heights.0).min(at(wall.heights.1)) <= 1e-9 * size {
            let what = "a round face comes to a point at this draft angle";
            return Err(Error::InvalidInput(what));
        }
        let straight = self.angle.v == 0.0 && self.angle.d.iter().all(|d| *d == 0.0);
        let mut out = Surface {
            kind: if straight { Kind::Cylinder } else { Kind::Cone },
            origin: add(&source.origin, &scale(axis, &height)),
            a: radius,
            b: self.angle.clone() * Var::cst(-outside * dot(axis, pull).v.signum()),
            ..source.clone()
        };
        if source.kind == Kind::Sphere {
            // Any direction square to the pull will do.
            let way = plain(pull);
            let least = (0..3).min_by(|i, j| way[*i].abs().total_cmp(&way[*j].abs()));
            let mut aside = [0.0; 3];
            aside[least.unwrap()] = 1.0;
            out.x = direction(&cross(&aside.map(Var::cst), pull))?;
            out.y = cross(pull, &out.x);
            out.z = pull.clone();
        }
        Ok(out)
    }

    /// `lean`, for any surface that crosses the neutral plane once along each
    /// line of constant `u`.
    fn lean_freely(
        &self,
        s: &SurfaceRecord,
        wall: &Wall,
        pull: &V3<Var>,
        size: f64,
    ) -> Result<Surface<Var>> {
        let (shape, sense, heights) = (&s.shape, wall.sense, wall.heights);
        let (way, home) = (plain(pull), plain(&self.neutral));
        let none = || {
            let what = "this curved face does not cross the neutral plane all the way round";
            Error::InvalidInput(what)
        };
        // Where a line of constant `u` crosses the neutral plane.
        let limits = shape.net.as_ref().map(|n| n.grid.reach(1));
        let crossing = |u: f64| -> Result<f64> {
            let mut v = match limits {
                Some((lo, hi)) => 0.5 * (lo + hi),
                None if wall.side < 0.0 => PI,
                None => 0.0,
            };
            let mut last = f64::INFINITY;
            for _ in 0..50 {
                let above = dot(&sub(&shape.point(u, v), &home), &way);
                let climb = dot(&shape.tangents(u, v).1, &way);
                let step = above / climb;
                if !step.is_finite() {
                    return Err(none());
                }
                v -= step;
                if let Some((lo, hi)) = limits {
                    v = v.clamp(lo - (hi - lo), hi + (hi - lo));
                }
                if above.abs() <= 1e-15 * size || step.abs() >= last && above.abs() < 1e-12 * size {
                    return Ok(v);
                }
                last = step.abs();
            }
            Err(none())
        };
        if matches!(shape.kind, Kind::Plane | Kind::Sphere | Kind::Helix) {
            let what = "a wound tube cannot get a draft angle";
            return Err(Error::InvalidInput(what));
        }
        let (sin, cos) = self.angle.clone().sin_cos();
        // The point on the neutral plane and the direction up the new face.
        let known = RefCell::new(HashMap::new());
        let ruling = |u: f64| -> Result<Ruling> {
            if let Some(known) = known.borrow().get(&u.to_bits()) {
                return Ok(Rc::clone(known));
            }
            let v = crossing(u)?;
            let motion = shape.motion(u, v);
            let turn = shape.normal_motion(u, v);
            let climb = dot(&motion.sv, &way);
            if climb.abs() < 1e-3 * norm(&motion.sv) {
                return Err(none());
            }
            let p = moved(s, u, v, &Var::cst(0.0));
            // Other dimensions move the crossing along that line.
            let slip = dot(&sub(&self.neutral, &p), pull) * Var::cst(1.0 / climb);
            let p = add(&p, &scale(&motion.sv.map(Var::cst), &slip));
            let mut n = turn.n.map(Var::cst);
            for (k, rate) in &turn.rates {
                let by = s.source.param(*k);
                let by = Var {
                    v: 0.0,
                    ..by.clone()
                };
                n = add(&n, &scale(&rate.map(Var::cst), &by));
            }
            n = add(&n, &scale(&turn.nv.map(Var::cst), &slip));
            let level = sub(&n, &scale(pull, &dot(&n, pull)));
            let level = direction(&level)?;
            let slope = sub(
                &scale(pull, &cos),
                &scale(&level, &(sin.clone() * Var::cst(sense))),
            );
            // By height rather than by length, so that all lines end together.
            let made = Rc::new((p, scale(&slope, &(Var::cst(1.0) / cos.clone()))));
            known.borrow_mut().insert(u.to_bits(), Rc::clone(&made));
            Ok(made)
        };
        let net = shape.net.as_ref();
        let closed = net.map_or(wall.around.is_none(), |n| n.grid.closed[0]);
        let mut around: Vec<(f64, usize)> = Vec::new();
        let whole = wall.around.unwrap_or((0.0, TAU));
        let (lo, hi) = net.map_or(whole, |n| n.grid.reach(0));
        let kinks = net.map_or(vec![], |n| n.grid.kinks(0));
        let repeats = |same: usize| (DEGREE + 1 - same).min(DEGREE);
        let first = kinks.iter().find(|k| k.0 == lo);
        around.push((lo, first.map_or(1, |k| repeats(k.1))));
        let inner = kinks.iter().filter(|k| k.0 > lo);
        for (t, repeats) in inner.map(|k| (k.0, repeats(k.1))).chain([(hi, 1)]) {
            let from = around.last().unwrap().0;
            let parts = ((t - from) / (hi - lo) * if closed { 16.0 } else { 2.0 }).ceil();
            for i in 1..parts as usize {
                around.push((from + (t - from) * i as f64 / parts, 1));
            }
            around.push((t, repeats));
        }
        // The new face keeps the side that its normal is on.
        let flip = dot(
            &shape
                .tangents(0.5 * (lo + hi), crossing(0.5 * (lo + hi))?)
                .1,
            &way,
        );
        let flip = flip.signum();
        let level = dot(&home, &way);
        let pad = 0.1 * (heights.1 - heights.0);
        let (bottom, top) = (heights.0 - pad - level, heights.1 + pad - level);
        let ends = [flip * bottom, flip * top];
        let across = vec![(ends[0].min(ends[1]), 1), (ends[0].max(ends[1]), 1)];
        // Every line must exist before the surface is fitted through them.
        let mut last: Option<(P, P)> = None;
        for i in 0..=96 {
            let u = lo + (hi - lo) * i as f64 / 96.0;
            let line = ruling(u)?;
            let (p, slope) = (plain(&line.0), plain(&line.1));
            if let Some((q, old)) = last {
                let ahead = sub(&p, &q);
                let folded = |h: f64| {
                    let step = sub(&along(&p, h, &slope), &along(&q, h, &old));
                    dot(&step, &ahead) <= 0.0
                };
                if folded(bottom) || folded(top) {
                    let what = "a curved face bends too sharply for this draft angle";
                    return Err(Error::Touching { what, at: p });
                }
            }
            last = Some((p, slope));
        }
        let sample = |u: f64, v: f64| {
            let line = ruling(u).expect("checked along the whole face");
            add(&line.0, &scale(&line.1, &Var::cst(flip * v)))
        };
        let target = |u: f64, v: f64| {
            let line = ruling(u).expect("checked along the whole face");
            along(&plain(&line.0), flip * v, &plain(&line.1))
        };
        let made = fitted(
            [around, across],
            [DEGREE, 1],
            [closed, false],
            [const { None }; 2],
            &sample,
            &target,
            size,
        )?;
        made.ok_or(Error::InvalidInput(
            "a curved face bends too sharply for this draft angle",
        ))
    }
}

impl Solid {
    /// Which faces are listed, once the list is known to be fine.
    fn listed(&self, faces: &[usize]) -> Result<Vec<bool>> {
        if faces.is_empty() {
            return Err(Error::InvalidInput("no face was chosen"));
        }
        if faces.iter().any(|f| *f >= self.faces.len()) {
            return Err(Error::InvalidInput("there is no such face"));
        }
        Ok((0..self.faces.len()).map(|f| faces.contains(&f)).collect())
    }

    /// The name of a changed surface. It stays the same unless other faces
    /// still use the old surface.
    fn renamed_for(&self, feature: &str, face: usize, chosen: &[bool]) -> String {
        let id = self.faces[face].surface;
        let name = &self.surfaces[id].name;
        let mut rest = self.faces.iter().zip(chosen);
        if rest.any(|(f, chosen)| f.surface == id && !chosen) {
            return format!("{feature}/{name}");
        }
        name.clone()
    }

    /// The faces on both sides of each edge where they join smoothly.
    fn smooth_edges(&self) -> Vec<(usize, [usize; 2])> {
        let mut beside = vec![Vec::new(); self.edges.len()];
        for (i, f) in self.faces.iter().enumerate() {
            f.loops
                .iter()
                .flatten()
                .for_each(|c| beside[c.edge].push(i));
        }
        let all = self.edges.iter().zip(beside).enumerate();
        all.filter(|(_, (e, _))| e.has_helper())
            .map(|(i, (_, f))| (i, [f[0], f[1]]))
            .collect()
    }

    /// The solid with some faces moved by the distance `by` along their
    /// normals, outwards if it is positive.
    pub fn offset_faces(&self, feature: &str, faces: &[usize], by: &Var) -> Result<Solid> {
        let chosen = self.listed(faces)?;
        for (e, [a, b]) in self.smooth_edges() {
            if chosen[a] != chosen[b] {
                return Err(Error::Touching {
                    what: "a face that joins a moved one smoothly must move too",
                    at: self.sample(&self.edges[e], self.edges[e].range.0)?.p,
                });
            }
        }
        let by: Vec<Var> = (chosen.iter())
            .map(|c| if *c { by.clone() } else { 0.0.into() })
            .collect();
        // Only names that would stand for two surfaces must change.
        self.offset_named(&by, &|f| self.renamed_for(feature, f, &chosen))
    }

    /// The solid with some faces moved, turned or scaled in space. The rest
    /// stay in their planes and other surfaces, and grow or shrink to fit.
    pub fn placed_faces(&self, feature: &str, faces: &[usize], to: &Placement) -> Result<Solid> {
        if to.mirror {
            return Err(Error::InvalidInput("faces cannot be moved by a mirror"));
        }
        let chosen = self.listed(faces)?;
        let place = to.value();
        let far = |b: &Bounds| {
            let each = b.corners().map(|c| dist(&c, &place.point(&c)));
            each.into_iter().fold(0.0, f64::max)
        };
        let picked = self.faces.iter().zip(&chosen).filter(|x| *x.1);
        let far = picked.map(|(f, _)| far(&f.bounds)).fold(0.0, f64::max);
        self.tried(far, &[], &|s, in_turn| {
            s.placed_once(feature, &chosen, to, far, in_turn)
        })
    }

    /// `placed_faces` for surfaces as they are, all at once or `in_turn`.
    fn placed_once(
        &self,
        feature: &str,
        chosen: &[bool],
        to: &Placement,
        far: f64,
        in_turn: bool,
    ) -> Result<Solid> {
        let size = self.bounds.diagonal();
        let goes = |s: usize| self.surfaces[s].source.placed(to);
        let slides = |s: usize| same_surface(&self.surfaces[s].source, &goes(s), size);
        let mut new = Refaced::new(self);
        for f in (0..self.faces.len()).filter(|f| chosen[*f]) {
            let made = || {
                let name = self.renamed_for(feature, f, chosen);
                Ok((name, goes(self.faces[f].surface)))
            };
            new.put(f, Var::cst(0.0), made)?;
        }
        // What defines a smooth joint moves along with it.
        let mut helps: Vec<[bool; 2]> = vec![[false; 2]; self.surfaces.len()];
        for (e, sides) in self.smooth_edges() {
            let e = &self.edges[e];
            let any = sides.iter().any(|f| chosen[*f]);
            if any
                && !sides
                    .iter()
                    .all(|f| chosen[*f] || slides(self.faces[*f].surface))
            {
                return Err(Error::Touching {
                    what: "a face that joins a moved one smoothly must move too",
                    at: self.sample(e, 0.5 * (e.range.0 + e.range.1))?.p,
                });
            }
            for s in e.on.iter().filter(|s| !e.between.contains(s)) {
                helps[*s][any as usize] = true;
            }
        }
        for (s, [stays, moves]) in helps.into_iter().enumerate() {
            if !moves || slides(s) {
                continue;
            }
            if stays {
                let what = "a moved face shares a smooth joint with one that stays";
                return Err(Error::InvalidInput(what));
            }
            new.helpers[s] = new.add(self.surfaces[s].name.clone(), goes(s));
        }
        let to = to.value();
        if in_turn {
            let made = new.targets();
            return self.replaced(chosen, &made, None, Some(to));
        }
        new.carried = Some((to, chosen.to_vec()));
        self.reseated(new, Reach::WithEdges(far))
    }

    /// The solid with some walls made to lean, as for a part that must slide
    /// out of a mould.
    pub fn drafted(&self, feature: &str, faces: &[usize], draft: &Draft) -> Result<Solid> {
        let chosen = self.listed(faces)?;
        let _fit = crate::fit::from(&[self]);
        let size = self.bounds.diagonal();
        let pull = draft.checked()?;
        let way = plain(&pull);
        for (e, sides) in self.smooth_edges() {
            let e = &self.edges[e];
            let one = chosen[sides[0]] != chosen[sides[1]];
            let middle = self.sample(e, 0.5 * (e.range.0 + e.range.1))?;
            let what = if one {
                "a face that joins a drafted one smoothly needs the draft angle too"
            } else if chosen[sides[0]] {
                // The joint leans within the surface that defines it.
                let defines = |s: &&usize| !e.between.contains(s);
                let flat = |s: &usize| {
                    let s = &self.surfaces[*s].shape;
                    s.kind != Kind::Plane || dot(&s.z, &way).abs() < 1e-9
                };
                if e.on.iter().filter(defines).all(flat) {
                    continue;
                }
                "faces that join smoothly across the pull cannot get a draft angle"
            } else {
                continue;
            };
            return Err(Error::Touching { what, at: middle.p });
        }
        // How far the ends of the leaning faces move.
        let (lo, hi) = self.heights(&chosen, &way);
        let still = dot(&plain(&draft.neutral), &way);
        let far = draft.angle.v.abs().tan() * (hi - still).abs().max((still - lo).abs());
        self.tried(far.min(size), &[], &|s, in_turn| {
            s.drafted_once(feature, &chosen, draft, &pull, in_turn)
        })
    }

    /// `drafted` for surfaces as they are, all at once or `in_turn`.
    fn drafted_once(
        &self,
        feature: &str,
        chosen: &[bool],
        draft: &Draft,
        pull: &V3<Var>,
        in_turn: bool,
    ) -> Result<Solid> {
        let size = self.bounds.diagonal();
        let way = plain(pull);
        let mut new = Refaced::new(self);
        // Faces on one surface go on sharing one, unless they cross the neutral plane in
        // different places.
        let mut walls: Vec<(usize, Wall, Vec<usize>)> = Vec::new();
        for (i, f) in self.faces.iter().enumerate().filter(|x| chosen[x.0]) {
            let wall = self.wall_of(i, draft, &way)?;
            let known = walls.iter_mut().find(|(s, w, _)| {
                *s == f.surface
                    && w.sense == wall.sense
                    && w.side == wall.side
                    && w.around == wall.around
            });
            match known {
                Some((_, w, faces)) => {
                    w.heights.0 = w.heights.0.min(wall.heights.0);
                    w.heights.1 = w.heights.1.max(wall.heights.1);
                    faces.push(i);
                }
                None => walls.push((f.surface, wall, vec![i])),
            }
        }
        for (k, (s, wall, faces)) in walls.iter().enumerate() {
            let mut name = self.renamed_for(feature, faces[0], chosen);
            let before = walls[..k].iter().filter(|w| w.0 == *s).count();
            if before > 0 {
                name = format!("{name}/{}", before + 1);
            }
            let id = new.add(name, draft.lean(&self.surfaces[*s], wall, pull, size)?);
            faces.iter().for_each(|f| new.faces[*f] = id);
            // The normal of a cone looks away from its axis, that of a ring's inside to it.
            let old = self.surfaces[*s].shape.kind;
            if wall.side < 0.0
                && old == Kind::Torus
                && new.out.surfaces[id].shape.kind != Kind::Spline
            {
                new.turned.extend(faces);
            }
        }
        if in_turn {
            let still = Some((&draft.neutral, pull));
            return self.replaced(chosen, &new.targets(), still, None);
        }
        self.reseated(new, Reach::WithEdges(0.0))
    }

    /// What a draft angle has to know about a face.
    fn wall_of(&self, face: usize, draft: &Draft, way: &P) -> Result<Wall> {
        let only: Vec<bool> = (0..self.faces.len()).map(|k| k == face).collect();
        let f = &self.faces[face];
        let s = &self.surfaces[f.surface].shape;
        let mut wall = Wall {
            sense: f.sense,
            heights: self.heights(&only, way),
            side: 1.0,
            around: None,
        };
        if !matches!(s.kind, Kind::Sphere | Kind::Torus) {
            return Ok(wall);
        }
        let tol = Tolerance::for_size(self.bounds.diagonal());
        let holds =
            |p: &P| -> Result<bool> { Ok(self.place_on_face(face, p, tol)? != Place::Outside) };
        if s.kind == Kind::Sphere {
            if holds(&along(&s.origin, s.a, way))? || holds(&along(&s.origin, -s.a, way))? {
                let what = "a ball that is round at its top or bottom has no draft angle there";
                return Err(Error::InvalidInput(what));
            }
            return Ok(wall);
        }
        let mut feet = Vec::new();
        for c in f.loops.iter().flatten() {
            let e = &self.edges[c.edge];
            for k in 0..=16 {
                let t = e.range.0 + k as f64 / 16.0 * (e.range.1 - e.range.0);
                feet.push(s.project(&self.sample(e, t)?.p));
            }
        }
        if feet.is_empty() {
            return Err(Error::InvalidInput("a whole ring has no draft angle"));
        }
        // The face goes round the axis up to the widest gap between its edges.
        let mut turns: Vec<f64> = feet.iter().map(|q| q.u.rem_euclid(TAU)).collect();
        turns.sort_by(f64::total_cmp);
        turns.push(turns[0] + TAU);
        let gaps = turns.windows(2).map(|w| (w[1] - w[0], w[1]));
        let (gap, start) = gaps.fold((0.0, 0.0), |a, b| if b.0 > a.0 { b } else { a });
        if gap > 0.5 {
            let pad = 0.2 * gap;
            wall.around = Some((start - pad, start + TAU - gap + pad));
        }
        // Where the neutral plane crosses the tube, looking for places on the face.
        let home = plain(&draft.neutral);
        let (lo, hi) = wall.around.unwrap_or((0.0, TAU));
        let mut sides = [false; 2];
        for i in 0..24 {
            let u = lo + (hi - lo) * (i as f64 + 0.5) / 24.0;
            let above = |v: f64| dot(&sub(&s.point(u, v), &home), way);
            for k in 0..48 {
                let ends = [k, k + 1].map(|k| TAU * k as f64 / 48.0);
                let [a, b] = ends.map(above);
                if (a > 0.0) == (b > 0.0) {
                    continue;
                }
                let v = ends[0] + (ends[1] - ends[0]) * a / (a - b);
                let p = s.point(u, v);
                if holds(&p)? {
                    sides[(v.cos() < 0.0) as usize] = true;
                }
            }
        }
        let outside = feet.iter().any(|q| q.v.cos() > 1e-6);
        let inside = feet.iter().any(|q| q.v.cos() < -1e-6);
        wall.side = match (sides, [outside, inside]) {
            ([true, false], _) | ([false, false], [true, false]) => 1.0,
            ([false, true], _) | ([false, false], [false, true]) => -1.0,
            _ => {
                let what = "a ring that crosses the neutral plane twice has no draft angle";
                return Err(Error::InvalidInput(what));
            }
        };
        Ok(wall)
    }

    /// The range that the edges of some faces take up along a direction.
    fn heights(&self, faces: &[bool], way: &P) -> (f64, f64) {
        let chosen = self.faces.iter().zip(faces).filter(|x| *x.1);
        let corners = chosen.flat_map(|(f, _)| self.edge_bounds(&f.loops).corners());
        corners.fold((f64::INFINITY, f64::NEG_INFINITY), |(lo, hi), c| {
            let h = dot(&c, way);
            (lo.min(h), hi.max(h))
        })
    }
}
