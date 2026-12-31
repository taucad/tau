//! Offsets of a solid's faces, and shells made with them.
//!
//! Every face moves along its normal, edges and corners follow to where the
//! moved faces meet, and the pieces keep their neighbours. An offset that
//! would remove a piece is refused.

use crate::blend::{joint, through};
use crate::boolean::{boolean, compact, Op};
use crate::curve::{meet, settle, Curve, Sample};
use crate::error::{Error, Result};
use crate::intersect::{intersect_where, Near};
use crate::primitive::CURVE_TOL;
use crate::scalar::Var;
use crate::solid::{
    Coedge, Edge, Face, Place, Solid, SurfaceRecord, Tolerance, Vertex, Whereabouts,
};
use crate::spline::Grid;
use crate::surface::{Kind, Placement, Surface};
use crate::vec3::{add, along, cross, dist, dot, norm, scale, sub, unit, Bounds, P, V3};
use std::sync::Arc;

/// Strips of a fitted surface thinner than this share of it are not divided. What is still
/// off there is a kink in what it should follow.
const THIN: f64 = 1e-5;

/// Degree of an offset freeform surface.
const DEGREE: usize = 7;

fn refuse<T>(what: &'static str, at: P) -> Result<T> {
    Err(Error::Touching { what, at })
}

/// A point of a surface moved along its normal, with exact derivatives.
pub(crate) fn moved(s: &SurfaceRecord, u: f64, v: f64, by: &Var) -> V3<Var> {
    let m = s.shape.motion(u, v);
    let n = s.shape.normal_motion(u, v);
    let mut rates = vec![[0.0; 3]; by.d.len()];
    let mut lengthen = |n: usize| rates.resize(rates.len().max(n), [0.0; 3]);
    m.rates
        .iter()
        .for_each(|r| lengthen(s.source.param(r.param).d.len()));
    for r in &m.rates {
        for (k, w) in s.source.param(r.param).d.iter().enumerate() {
            rates[k] = along(&rates[k], *w, &r.p);
        }
    }
    for (p, r) in &n.rates {
        for (k, w) in s.source.param(*p).d.iter().enumerate() {
            rates[k] = along(&rates[k], *w * by.v, r);
        }
    }
    for (rate, w) in rates.iter_mut().zip(&by.d) {
        *rate = along(rate, *w, &n.n);
    }
    let p = along(&m.p, by.v, &n.n);
    std::array::from_fn(|i| Var::with_rates(p[i], rates.iter().map(|r| r[i]).collect()))
}

/// A surface moved along its normal, which freeform ones follow to about
/// eleven digits.
pub(crate) fn lifted(s: &SurfaceRecord, by: &Var, size: f64) -> Result<Surface<Var>> {
    let Some(net) = &s.shape.net else {
        return s.source.offset(by);
    };
    let old = &net.grid;
    let mut knots = [0, 1].map(|k| {
        // Edges may move out over the margin, so that is followed too.
        let (lo, hi) = old.reach(k);
        let closed = old.closed[k];
        let mut out = vec![(lo, 1)];
        let kinks = old.kinks(k).into_iter();
        // The normal has one derivative less than the surface.
        let inner = kinks.map(|(t, same)| (t, (DEGREE + 1 - same).min(DEGREE)));
        for (t, repeats) in inner.filter(|x| x.0 > lo).chain([(hi, 1)]) {
            let from = out.last().unwrap().0;
            let share = (t - from) / (hi - lo);
            let parts = (share * if closed { 16.0 } else { 2.0 }).ceil();
            for i in 1..parts as usize {
                out.push((from + (t - from) * i as f64 / parts, 1));
            }
            out.push((t, repeats));
        }
        out
    });
    for k in (0..2).filter(|k| old.closed[*k]) {
        // A kink where the surface closes stays there.
        let start = old.kinks(k).into_iter().find(|x| x.0 == knots[k][0].0);
        knots[k][0].1 = start.map_or(1, |x| (DEGREE + 1 - x.1).min(DEGREE));
    }
    let target = |u: f64, v: f64| {
        let m = s.shape.motion(u, v);
        along(&m.p, by.v, &s.shape.normal_motion(u, v).n)
    };
    let sample = |u: f64, v: f64| moved(s, u, v, by);
    let mut tips = [const { None }; 2];
    for end in (0..2).filter(|end| old.pinched[*end]) {
        let ((u, _), v) = (old.reach(0), old.reach(1));
        let v = [v.0, v.1][end];
        let p = moved(s, u, v, &0.0.into());
        let at = p.each_ref().map(|x| x.v);
        if s.shape
            .points()
            .iter()
            .any(|sharp| dist(sharp, &at) < 1e-9 * size)
        {
            return refuse("a freeform face with a sharp tip cannot be offset", at);
        }
        let normal = sub(&moved(s, u, v, &1.0.into()), &p);
        tips[end] = Some(Tip {
            p: add(&p, &scale(&normal, by)),
            normal,
        });
    }
    let made = fitted(knots, [DEGREE; 2], old.closed, tips, &sample, &target, size)?;
    made.ok_or(Error::Touching {
        what: "a freeform face bends too sharply for this offset",
        at: s.shape.point(old.reach(0).0, old.reach(1).0),
    })
}

/// Knots of a surface to be, each with its number of repeats.
pub(crate) type Knots = [Vec<(f64, usize)>; 2];

/// A point to which a surface runs smoothly, with the normal there.
#[derive(Clone)]
pub(crate) struct Tip {
    p: V3<Var>,
    normal: V3<Var>,
}

impl Tip {
    /// Let the surface run to it at the start or end of `v`. The poles that are beside it
    /// lie in its tangent plane, except for rounding.
    fn close(&self, grid: &mut Grid, poles: &mut [V3<Var>], end: usize) {
        grid.pinched[end] = true;
        let (row, rows) = (grid.count(0), grid.count(1));
        let (first, next) = [(0, 1), (rows - 1, rows - 2)][end];
        poles[first * row..][..row].fill(self.p.clone());
        for p in &mut poles[next * row..][..row] {
            let off = dot(&sub(p, &self.p), &self.normal);
            *p = sub(p, &scale(&self.normal, &off));
        }
    }
}

/// The surface when it runs to these points at the start and end of `v`.
fn closed_at(s: Surface<Var>, tips: &[Option<Tip>; 2]) -> Surface<Var> {
    let Some(net) = s.net.as_ref().filter(|_| tips.iter().any(|t| t.is_some())) else {
        return s;
    };
    let (mut grid, mut poles) = ((*net.grid).clone(), net.poles.clone());
    for (end, tip) in tips.iter().enumerate() {
        if let Some(tip) = tip {
            tip.close(&mut grid, &mut poles, end);
        }
    }
    Surface::spline(Arc::new(grid), poles)
}

/// A freeform surface through given points, with more knots added until it
/// follows them to about eleven digits. `None` if that takes too many.
pub(crate) fn fitted(
    mut knots: Knots,
    degree: [usize; 2],
    closed: [bool; 2],
    tips: [Option<Tip>; 2],
    sample: &dyn Fn(f64, f64) -> V3<Var>,
    target: &dyn Fn(f64, f64) -> P,
    size: f64,
) -> Result<Option<Surface<Var>>> {
    loop {
        let mut grid = Grid::between(degree, [&knots[0], &knots[1]], closed);
        // The old margin is part of this surface. A polynomial means nothing far
        // outside the strip that it was fitted in, so add only a little.
        let strip = |k: usize| {
            let (n, all) = (knots[k].len(), &knots[k]);
            let ends = (all[1].0 - all[0].0).min(all[n - 1].0 - all[n - 2].0);
            0.1 * ends / (all[n - 1].0 - all[0].0)
        };
        grid.margin = [0, 1].map(strip);
        let row = |v: &f64| grid.nodes(0).iter().map(|u| sample(*u, *v)).collect();
        let samples: Vec<Vec<V3<Var>>> = grid.nodes(1).iter().map(row).collect();
        let out = through(grid, &samples);
        let fitted = out.net.as_ref().unwrap();
        let off = |u: f64, v: f64| {
            let sum = |sum: P, (i, w): (usize, [f64; 3])| {
                along(&sum, w[0], &fitted.poles[i].clone().map(|x| x.v))
            };
            let p = fitted.grid.weights(u, v).into_iter().fold([0.0; 3], sum);
            dist(&p, &target(u, v))
        };
        // Halve the strips in which the fit is poor. On a line through nodes of the other
        // direction only the fit in this direction counts. Straight lines need no halving.
        let nodes = [0, 1].map(|k| fitted.grid.nodes(k));
        let mut worst: f64 = 0.0;
        let mut next = knots.clone();
        let poor = |k: usize, w: &[(f64, usize)], on_nodes: bool| -> f64 {
            // Along straight lines the error is largest at an end.
            let places: &[f64] = if degree[1 - k] > 1 {
                &[0.41]
            } else {
                &[0.0, 1.0]
            };
            let mut far: f64 = 0.0;
            for x in knots[1 - k].windows(2) {
                for place in places {
                    let mut other = x[0].0 + place * (x[1].0 - x[0].0);
                    if on_nodes {
                        let away = |t: &f64| (t - other).abs();
                        let near = nodes[1 - k]
                            .iter()
                            .min_by(|a, b| away(a).total_cmp(&away(b)));
                        other = near.copied().unwrap_or(other);
                    }
                    for share in [0.23, 0.5, 0.77] {
                        let t = w[0].0 + share * (w[1].0 - w[0].0);
                        far = far.max(if k == 0 { off(t, other) } else { off(other, t) });
                    }
                }
            }
            far
        };
        for on_nodes in [true, false] {
            for k in (0..2).filter(|k| degree[*k] > 1) {
                next[k] = vec![knots[k][0]];
                let least = THIN * (knots[k][knots[k].len() - 1].0 - knots[k][0].0);
                for w in knots[k].windows(2) {
                    worst = worst.max(poor(k, w, false));
                    if poor(k, w, on_nodes) > 0.5e-11 * size && w[1].0 - w[0].0 > least {
                        next[k].push((0.5 * (w[0].0 + w[1].0), 1));
                    }
                    next[k].push(w[1]);
                }
            }
            if next != knots {
                break;
            }
        }
        if worst <= 1e-11 * size {
            return Ok(Some(closed_at(out, &tips)));
        }
        // Straight lines take two knots where a curved strip may take many.
        let most = if degree[1] > 1 { 10000 } else { 400 };
        if next == knots || next[0].len() * next[1].len() > most {
            return Ok((worst < 1e-9 * size).then(|| closed_at(out, &tips)));
        }
        knots = next;
    }
}

/// The new surface for an old one, beside some faces and near a point.
type Follow<'a> = &'a dyn Fn(usize, &[usize], P) -> Result<usize>;

/// New surfaces for the faces of a solid.
pub(crate) struct Refaced {
    /// A copy of the solid, with the new surfaces added.
    pub out: Solid,
    /// The surface that each face gets.
    pub faces: Vec<usize>,
    /// The surface that each old one becomes where it only helps to define an
    /// edge between smoothly joined faces.
    pub helpers: Vec<usize>,
    /// Where the marked faces were taken as a whole.
    pub carried: Option<(Placement<f64>, Vec<bool>)>,
    /// How far each face goes out, for an offset.
    pub lifts: Option<Vec<f64>>,
    /// Faces whose new surface has its normal on the other side.
    pub turned: Vec<usize>,
    /// Surfaces made so far, by the old one and by what was done to it.
    pub made: Vec<(usize, Var, usize)>,
}

impl Refaced {
    pub fn new(s: &Solid) -> Self {
        let mut out = s.clone();
        out.history = None;
        Refaced {
            out,
            faces: s.faces.iter().map(|f| f.surface).collect(),
            helpers: (0..s.surfaces.len()).collect(),
            carried: None,
            lifts: None,
            turned: vec![],
            made: vec![],
        }
    }

    pub fn add(&mut self, name: String, source: Surface<Var>) -> usize {
        let shape = source.value();
        self.out.surfaces.push(SurfaceRecord {
            shape,
            source,
            name,
        });
        self.out.surfaces.len() - 1
    }

    /// Give a face a new surface. Faces with one surface to which the same is
    /// `done` go on sharing one.
    pub fn put(
        &mut self,
        face: usize,
        done: Var,
        make: impl FnOnce() -> Result<(String, Surface<Var>)>,
    ) -> Result<()> {
        let old = self.out.faces[face].surface;
        let same = |m: &&(usize, Var, usize)| m.0 == old && m.1.v == done.v && m.1.d == done.d;
        let known = self.made.iter().find(same).map(|m| m.2);
        self.faces[face] = match known {
            Some(id) => id,
            None => {
                let (name, source) = make()?;
                let id = self.add(name, source);
                self.made.push((old, done, id));
                id
            }
        };
        Ok(())
    }
}

/// How far faces may reach past where they were.
pub(crate) enum Reach {
    /// No further than this.
    Within(f64),
    /// This far, and as far as their edges have moved.
    WithEdges(f64),
}

impl Solid {
    /// The solid with its faces moved outwards by the distances `by`, one for
    /// each face. Negative distances move them inwards.
    pub fn offset(&self, feature: &str, by: &[Var]) -> Result<Solid> {
        self.offset_named(by, &|f| {
            let name = &self.surfaces[self.faces[f].surface].name;
            format!("{feature}/{name}")
        })
    }

    /// `offset`, given the names of the new surfaces by face.
    pub(crate) fn offset_named(&self, by: &[Var], name: &dyn Fn(usize) -> String) -> Result<Solid> {
        if by.len() != self.faces.len() {
            return Err(Error::InvalidInput("an offset needs a distance per face"));
        }
        let widest = by.iter().map(|b| b.v.abs()).fold(0.0, f64::max);
        self.tried(widest, &self.lifts(by), &|s, in_turn| match in_turn {
            false => s.offset_whole(by, name),
            true => s.offset_in_turn(by, name),
        })
    }

    /// The furthest that freeform surfaces go against and along their normals.
    fn lifts(&self, by: &[Var]) -> [f64; 2] {
        let free = |f: &Face| self.surfaces[f.surface].shape.net.is_some();
        let faces = self.faces.iter().zip(by).filter(|x| free(x.0));
        faces.fold([0.0, 0.0], |[lo, hi], (f, by)| {
            let lift = f.sense * by.v;
            [lift.min(lo), lift.max(hi)]
        })
    }

    /// `offset`, where all pieces keep their neighbours.
    fn offset_whole(&self, by: &[Var], name: &dyn Fn(usize) -> String) -> Result<Solid> {
        let _fit = crate::fit::from(&[self]);
        let size = self.bounds.diagonal();
        // Edges whose walls are tangent on only part of them, with that surface.
        let mut bent: Vec<(usize, usize)> = vec![];
        for (i, e) in self.edges.iter().enumerate() {
            let sides: Vec<&Var> = (self.faces.iter().zip(by))
                .filter(|(f, _)| e.between.contains(&f.surface))
                .map(|x| x.1)
                .collect();
            // Smoothly joined faces lie on a third surface to define the edge.
            let same = |b: &&Var| b.v == sides[0].v && b.d == sides[0].d;
            let held = self.held(e)?;
            let helped = held.iter().any(|s| !e.between.contains(s));
            if helped && !sides.iter().all(same) {
                let at = self.sample(e, e.range.0)?.p;
                return refuse("a face can only be opened at sharp edges", at);
            }
            if !helped || sides[0].v == 0.0 {
                continue;
            }
            // That surface stays if the faces are tangent all along the edge. At a small angle
            // they part by its square.
            let far = sides[0].v.abs();
            for k in [0.0, 0.17, 0.39, 0.61, 0.83, 1.0] {
                let x = self.sample(e, e.range.0 + k * (e.range.1 - e.range.0))?;
                let [m, n] = e
                    .between
                    .map(|s| self.surfaces[s].shape.project(&x.p).normal);
                let sine = dot(&cross(&m, &n), &x.tangent);
                if far * sine * sine > crate::fit::now() * size {
                    let helpers: Vec<_> = held
                        .into_iter()
                        .filter(|s| !e.between.contains(s))
                        .collect();
                    let alone = |s: usize| {
                        self.edges.iter().filter(|e| e.on.contains(&s)).count() == 1
                            && self.faces.iter().all(|f| f.surface != s)
                    };
                    if helpers.len() != 1 || !alone(helpers[0]) {
                        let what =
                            "walls that are tangent on only part of their edge cannot be offset";
                        return refuse(what, x.p);
                    }
                    bent.push((i, helpers[0]));
                    break;
                }
            }
        }
        // Surfaces that only help to define an edge stand square to its faces
        // and stay.
        let mut new = Refaced::new(self);
        for (i, (f, by)) in self.faces.iter().zip(by).enumerate() {
            if by.v == 0.0 && by.d.iter().all(|d| *d == 0.0) {
                continue;
            }
            let lift = by.clone() * Var::from(f.sense);
            let old = &self.surfaces[f.surface];
            let made = || Ok((name(i), lifted(old, &lift, size)?));
            new.put(i, lift.clone(), made)?;
        }
        for (i, helper) in bent {
            let beside = |f: &usize| {
                let mut edges = self.faces[*f].loops.iter().flatten();
                edges.any(|c| c.edge == i)
            };
            let faces: Vec<usize> = (0..self.faces.len()).filter(beside).collect();
            let &[a, b] = &faces[..] else {
                let at = self.sample(&self.edges[i], self.edges[i].range.0)?.p;
                return refuse("a seam with a bend cannot be offset", at);
            };
            let made = self.mitre(&self.edges[i], [a, b], &by[a])?;
            let name = format!("{}/edge", name(a));
            new.helpers[helper] = new.add(name, made);
        }
        let widest = by.iter().map(|b| b.v.abs()).fold(0.0, f64::max);
        new.lifts = Some(by.iter().map(|b| b.v).collect());
        self.reseated(new, Reach::Within(widest))
    }

    /// The solid with new surfaces under its faces. Edges and corners follow to
    /// where those meet, and all pieces keep their neighbours. Refused if that
    /// takes a piece away or makes the solid run into itself.
    pub(crate) fn reseated(&self, new: Refaced, reach: Reach) -> Result<Solid> {
        let _fit = crate::fit::from(&[self]);
        let size = self.bounds.diagonal();
        let Refaced {
            mut out,
            faces: moves,
            helpers,
            carried,
            lifts,
            turned,
            ..
        } = new;
        // Where to look for a point that some faces share.
        let carry = |p: &P, faces: &[usize]| match (&carried, &lifts) {
            (Some((to, marked)), _) if faces.iter().any(|f| marked[*f]) => to.point(p),
            (_, Some(lifts)) => self.lifted_point(p, faces, lifts),
            _ => *p,
        };
        // The faces beside each edge: first the one to its left.
        let mut beside = vec![[usize::MAX; 2]; self.edges.len()];
        for (i, f) in self.faces.iter().enumerate() {
            for c in f.loops.iter().flatten() {
                beside[c.edge][!c.forward as usize] = i;
            }
        }
        let is_face = |s: usize| self.faces.iter().any(|f| f.surface == s);
        // Where a surface used by some faces goes.
        let follow = |s: usize, faces: &[usize], at: P| -> Result<usize> {
            let mut to = faces
                .iter()
                .filter(|f| self.faces[**f].surface == s)
                .map(|f| moves[*f]);
            match to.next() {
                Some(id) if to.all(|x| x == id) => Ok(id),
                Some(_) => refuse("faces that touch move by different distances", at),
                None if is_face(s) => refuse("an edge depends on a face it does not touch", at),
                None => Ok(helpers[s]),
            }
        };
        let mut around: Vec<Vec<usize>> = vec![vec![]; self.vertices.len()];
        // The surfaces that meet at each corner now, without those that only
        // helped to make it.
        let mut meets: Vec<Vec<usize>> = vec![vec![]; self.vertices.len()];
        let held = (self.edges.iter())
            .map(|e| self.held(e))
            .collect::<Result<Vec<_>>>()?;
        for ((e, faces), held) in self.edges.iter().zip(&beside).zip(&held) {
            for v in e.ends.into_iter().flatten() {
                around[v].extend(faces);
                meets[v].extend(faces.map(|f| self.faces[f].surface));
                meets[v].extend(held);
            }
        }
        out.vertices.clear();
        for ((v, faces), meets) in self.vertices.iter().zip(&around).zip(&meets) {
            let on = self
                .pins(v, meets)
                .into_iter()
                .map(|s| follow(s, faces, v.p))
                .collect::<Result<Vec<_>>>()?;
            let shape = |k: usize| &out.surfaces[on[k]].shape;
            let p = meet([shape(0), shape(1), shape(2)], carry(&v.p, faces))?;
            if (3..on.len()).any(|k| shape(k).project(&p).distance.abs() > 1e-8 * size) {
                let what = "a corner where more than three faces meet cannot be offset";
                return refuse(what, v.p);
            }
            out.vertices.push(Vertex { p, on });
        }
        out.edges.clear();
        for ((e, faces), held) in self.edges.iter().zip(&beside).zip(&held) {
            let new = self.moved_edge(
                &out,
                e,
                *held,
                *faces,
                &moves,
                &follow,
                &carry,
                lifts.is_none(),
            )?;
            out.edges.push(new);
        }
        // How far each edge went.
        let mut went = vec![0.0f64; self.edges.len()];
        if let Reach::WithEdges(_) = reach {
            for (i, went) in went.iter_mut().enumerate() {
                let (old, new) = (&self.edges[i], &out.edges[i]);
                for part in [0.0, 0.25, 0.5, 0.75, 1.0] {
                    let at = |s: &Solid, e: &Edge| {
                        s.sample(e, e.range.0 + part * (e.range.1 - e.range.0))
                    };
                    *went = went.max(dist(&at(self, old)?.p, &at(&out, new)?.p));
                }
            }
        }
        out.bounds = Bounds::empty();
        for (i, f) in self.faces.iter().enumerate() {
            let mut bounds = Bounds::empty();
            let widest = match reach {
                Reach::Within(far) => far,
                Reach::WithEdges(far) => {
                    let edges = f.loops.iter().flatten().map(|c| 2.0 * went[c.edge]);
                    edges.fold(far, f64::max)
                }
            };
            bounds.include(&f.bounds.lo, 1.01 * widest);
            bounds.include(&f.bounds.hi, 1.01 * widest);
            let mut new = Face {
                surface: moves[i],
                sense: if turned.contains(&i) {
                    -f.sense
                } else {
                    f.sense
                },
                bounds: bounds.union(&out.edge_bounds(&f.loops)),
                outline: Default::default(),
                ..f.clone()
            };
            new.base = out.base_of(&new)?;
            out.bounds = out.bounds.union(&new.bounds);
            out.faces[i] = new;
        }
        compact(&mut out);
        out.clear_poles()?;
        out.check()?;
        out.check_apart()?;
        self.check_kept(&out)?;
        Ok(out)
    }

    /// About where a point goes that some faces share when these are lifted.
    fn lifted_point(&self, p: &P, faces: &[usize], lifts: &[f64]) -> P {
        let mut to = *p;
        let mut known: Vec<P> = vec![];
        for &f in faces {
            let n = self.outward(&self.faces[f], p);
            // What this one adds to those before it.
            let fresh = known.iter().fold(n, |x, k| along(&x, -dot(&x, k), k));
            let sine = norm(&fresh);
            if sine < 0.2 {
                continue;
            }
            let way = unit(&fresh);
            to = along(&to, (lifts[f] - dot(&sub(&to, p), &n)) / sine, &way);
            known.push(way);
        }
        to
    }

    /// The two surfaces that define an edge: those of the faces beside it where
    /// they cross, and else the ones it was made with.
    pub(crate) fn held(&self, e: &Edge) -> Result<[usize; 2]> {
        if !e.has_helper() {
            return Ok(e.on);
        }
        for part in [0.0, 0.25, 0.5, 0.75, 1.0] {
            let p = self
                .sample(e, e.range.0 + part * (e.range.1 - e.range.0))?
                .p;
            let [a, b] = e.between.map(|s| self.surfaces[s].shape.project(&p).normal);
            if norm(&cross(&a, &b)) < 1e-2 {
                return Ok(e.on);
            }
        }
        Ok(e.between)
    }

    /// The surfaces that hold a corner in place, first three that fix it. Those
    /// not among the ones that `meets` lists count only where it needs them.
    fn pins(&self, v: &Vertex, meets: &[usize]) -> Vec<usize> {
        let normal = |s: usize| self.surfaces[s].shape.project(&v.p).normal;
        let mut on = v.on.clone();
        on.retain(|s| meets.contains(s));
        for k in 2..on.len() {
            for j in 1..k {
                for i in 0..j {
                    let [a, b, c] = [i, j, k].map(|x| normal(on[x]));
                    if dot(&cross(&a, &b), &c).abs() > 1e-2 {
                        on.swap(0, i);
                        on.swap(1, j);
                        on.swap(2, k);
                        return on;
                    }
                }
            }
        }
        v.on.clone()
    }

    /// Check that a copy of this solid with other surfaces still encloses its
    /// space the same way. Edges and faces are known to stay apart.
    fn check_kept(&self, new: &Solid) -> Result<()> {
        for f in new.faces.iter().filter(|f| !f.loops.is_empty()) {
            new.check_nested(f)?;
        }
        new.check_faces_apart()?;
        let bodies = self.shells()?;
        if bodies.len() == 1 && bodies[0].1.is_empty() {
            return Ok(());
        }
        let tol = Tolerance::for_size(new.bounds.diagonal());
        for (outer, holes) in &bodies {
            let sides = [(outer, Place::Outside)].into_iter();
            for (shell, side) in sides.chain(holes.iter().map(|h| (h, Place::Inside))) {
                let f = &new.faces[shell[0]];
                let p = match f.loops.iter().flatten().next() {
                    Some(c) => new.sample(&new.edges[c.edge], new.edges[c.edge].range.0)?.p,
                    None => new.surfaces[f.surface].shape.base_point(),
                };
                let mut rest = new.clone();
                let mut i = 0..;
                rest.faces.retain(|_| !shell.contains(&i.next().unwrap()));
                if rest.locate(&p, tol)? != side {
                    return refuse("a separate part or a cavity would pass through a wall", p);
                }
            }
        }
        Ok(())
    }

    /// Check that the loops of a face lie inside each other as they should: a
    /// line across the face goes in and out by turns.
    pub(crate) fn check_nested(&self, f: &Face) -> Result<()> {
        let s = &self.surfaces[f.surface].shape;
        let outline = self.outline_of(f)?;
        let mut stops = outline.stops();
        stops.dedup_by(|a, b| (*a - *b).abs() < 1e-9 * (1.0 + b.abs()));
        let tip = self.tip_of(f)?;
        let step = (stops.len() / 24).max(1);
        for w in stops.windows(2).step_by(step) {
            // Not halfway, where symmetric parts have more corners.
            let u = w[0] + 0.437 * (w[1] - w[0]);
            // A line that hardly crosses an edge tells nothing.
            let Ok(rungs) = self.rungs(s, &outline, u) else {
                continue;
            };
            let mut inside = outline.base_at(f.base, u);
            if tip.is_some_and(|tip| rungs.iter().all(|r| r.v > tip)) {
                inside += 1.0;
            }
            for (i, r) in rungs.iter().enumerate() {
                inside += r.up;
                let next = rungs.get(i + 1);
                let close = next.is_some_and(|n| n.v - r.v < 1e-9 * (1.0 + r.v.abs()));
                if !close && inside != 0.0 && inside != 1.0 {
                    let at = s.point(u, r.v);
                    return refuse("a face would turn inside out or lose its hole", at);
                }
            }
        }
        Ok(())
    }

    /// The part of a box where two faces might come close to each other.
    fn shared_room(&self, i: usize, j: usize, room: Bounds) -> Option<Bounds> {
        let mut open = vec![(room, 0)];
        let mut out: Option<Bounds> = None;
        while let Some((cell, depth)) = open.pop() {
            let (c, r) = (cell.center(), 0.51 * cell.diagonal());
            if !self.may_reach(i, &c, r) || !self.may_reach(j, &c, r) {
                continue;
            }
            if depth == 6 {
                out = Some(out.map_or(cell, |o| o.union(&cell)));
            } else {
                open.extend(cell.split().into_iter().map(|c| (c, depth + 1)));
            }
        }
        out
    }

    /// Check that faces without a common edge do not cross in a loop that meets
    /// no edge. Flat faces never do.
    fn check_faces_apart(&self) -> Result<()> {
        let size = self.bounds.diagonal();
        let touches = |i: usize, j: usize| {
            let own = |e: usize| {
                let of = |f: usize| self.faces[f].loops.iter().flatten().any(|c| c.edge == e);
                of(i) && of(j)
            };
            self.faces[i].loops.iter().flatten().any(|c| own(c.edge))
        };
        for i in 0..self.faces.len() {
            for j in 0..i {
                let (a, b) = (&self.faces[i], &self.faces[j]);
                let [sa, sb] = [a, b].map(|f| &self.surfaces[f.surface].shape);
                if a.surface == b.surface || sa.kind == Kind::Plane && sb.kind == Kind::Plane {
                    continue;
                }
                let Some(room) = a.bounds.overlap(&b.bounds, 0.0) else {
                    continue;
                };
                if touches(i, j) {
                    continue;
                }
                let Some(room) = self.shared_room(i, j, room) else {
                    continue;
                };
                let faces = [i, j].map(|f| Whereabouts::new(self, f));
                let matters = |c: &P, r: f64, _: bool| {
                    let both = faces[0].reaches(c, r)? && faces[1].reaches(c, r)?;
                    Ok(if both { Near::More } else { Near::Nothing })
                };
                let curves =
                    match intersect_where(sa, sb, &room, size, CURVE_TOL * size, vec![], matters) {
                        Ok((curves, _)) => curves,
                        // Surfaces may touch where their faces do not, or at a
                        // corner that both faces have.
                        Err(Error::Tangent { at }) => {
                            let near = 1e-3 * size;
                            let corner = |f: &Face| -> Vec<usize> {
                                let ends =
                                    f.loops.iter().flatten().map(|c| self.edges[c.edge].ends);
                                let ends = ends.flatten().flatten();
                                ends.filter(|v| dist(&self.vertices[*v].p, &at) < 10.0 * near)
                                    .collect()
                            };
                            let theirs = corner(b);
                            let known = corner(a).iter().any(|v| theirs.contains(v));
                            if !known
                                && self.reaches(i, &at, near)?
                                && self.reaches(j, &at, near)?
                            {
                                return Err(Error::Tangent { at });
                            }
                            continue;
                        }
                        Err(e) => return Err(e),
                    };
                for c in curves.iter().filter(|c| c.closed) {
                    let p = c.nodes[0].p;
                    if self.is_within(a, &p)? && self.is_within(b, &p)? {
                        return refuse("two faces of the solid would cross", p);
                    }
                }
            }
        }
        Ok(())
    }

    fn moved_edge(
        &self,
        out: &Solid,
        e: &Edge,
        held: [usize; 2],
        faces: [usize; 2],
        moves: &[usize],
        follow: Follow,
        carry: &dyn Fn(&P, &[usize]) -> P,
        rigid: bool,
    ) -> Result<Edge> {
        let old = self.sample(e, 0.5 * (e.range.0 + e.range.1))?;
        let gone = || Error::Touching {
            what: "an offset removes an edge",
            at: old.p,
        };
        // The edge is looked for around here.
        let carried = |old: &Sample| {
            let step = 1e-4 * self.bounds.diagonal();
            let (start, ahead) = (carry(&old.p, &faces), along(&old.p, step, &old.tangent));
            Sample {
                p: start,
                tangent: unit(&sub(&carry(&ahead, &faces), &start)),
                speed: old.speed,
            }
        };
        let mut from = old.p;
        let mut middle = carried(&old);
        let [x, y] = held.map(|s| follow(s, &faces, old.p));
        let on = [x?, y?];
        let first = self.faces[faces[0]].surface == e.between[0];
        let between = [!first as usize, first as usize].map(|k| moves[faces[k]]);
        let [a, b] = on.map(|s| &out.surfaces[s].shape);
        let corners = e.ends.map(|v| v.map(|v| out.vertices[v].p));
        let edge = |curve: Curve, range| Edge {
            on,
            between,
            curve: Arc::new(curve),
            range,
            ends: e.ends,
        };
        if let (Kind::Plane, Kind::Plane, Some([p, q])) = (a.kind, b.kind, corners) {
            let way = sub(&q, &p);
            if dot(&way, &middle.tangent) <= 1e-7 * self.bounds.diagonal() {
                return Err(gone());
            }
            let line = Curve::line(a, b, p, q);
            let range = (0.0, line.length());
            return Ok(edge(line, range));
        }
        let mut seed = settle(a, b, middle.p, &middle.p, &middle.tangent);
        if e.ends.is_none() {
            // Any point of a closed edge will do.
            for part in [0.0, 0.25, 0.75, 0.125, 0.375, 0.625, 0.875] {
                if seed.is_some() {
                    break;
                }
                let old = self.sample(e, e.range.0 + part * (e.range.1 - e.range.0))?;
                (from, middle) = (old.p, carried(&old));
                seed = settle(a, b, middle.p, &middle.p, &middle.tangent);
            }
        }
        let seed = seed.ok_or_else(gone)?;
        let mut room = self.edge_bounds(&[vec![Coedge {
            edge: self.edges.iter().position(|x| std::ptr::eq(x, e)).unwrap(),
            forward: true,
        }]]);
        let shift = dist(&seed, &middle.p) + if rigid { 0.0 } else { dist(&middle.p, &from) };
        let own = room;
        let own_ends = own
            .corners()
            .map(|p| if rigid { carry(&p, &faces) } else { p });
        for p in own_ends
            .iter()
            .chain(corners.iter().flatten())
            .chain([&seed])
        {
            room.include(p, 0.05 * own.diagonal() + 1.5 * shift);
        }
        let size = self.bounds.diagonal();
        // An edge that bends more than before may need a larger box.
        let mut curve = match (Curve::trace(a, b, seed, &room, CURVE_TOL * size), e.ends) {
            // The surfaces are tangent at an end of the edge or beyond it.
            (Err(Error::Tangent { .. }), Some(ends)) => {
                let (_, curve, range) = joint(out, on, ends, &room, size)?;
                let half = curve.eval(a, b, 0.5 * (range.0 + range.1))?;
                if dot(&half.tangent, &middle.tangent) <= 0.0 {
                    return Err(gone());
                }
                return Ok(edge(curve, range));
            }
            (found, _) => found?,
        };
        for grow in [0.3, 2.0] {
            let holds = |p: &P| Ok(curve.nearest(a, b, p, 1e-6 * size)?.is_some());
            let whole = match corners {
                None => curve.closed,
                Some([p, q]) => holds(&p)? && holds(&q)?,
            };
            if whole {
                break;
            }
            let (lo, hi) = (room.lo, room.hi);
            let more = grow * room.diagonal();
            room.include(&lo, more);
            room.include(&hi, more);
            curve = Curve::trace(a, b, seed, &room, CURVE_TOL * size)?;
        }
        if e.ends.is_none() && !curve.closed {
            return Err(gone());
        }
        let place = |curve: &Curve, p: &P| -> Result<f64> {
            let near = curve.nearest(a, b, p, 1e-6 * size)?;
            Ok(near.ok_or_else(gone)?.0)
        };
        let at = place(&curve, &seed)?;
        if dot(&curve.eval(a, b, at)?.tangent, &middle.tangent) < 0.0 {
            curve = curve.reversed();
        }
        let whole = curve.length();
        let range = match corners {
            None => (0.0, whole),
            Some([p, q]) => {
                let (from, at) = (place(&curve, &p)?, place(&curve, &seed)?);
                let mut to = place(&curve, &q)?;
                // The middle of the edge tells which way round it goes.
                let mut mid = at;
                if curve.closed {
                    mid = from + (at - from).rem_euclid(whole);
                    to = from + (to - from).rem_euclid(whole);
                }
                if !(from < mid && mid < to) {
                    return Err(gone());
                }
                (from, to)
            }
        };
        Ok(edge(curve, range))
    }

    /// Hollow the solid out, leaving walls of this thickness inside its
    /// faces. Faces listed as open are removed.
    pub fn shelled(&self, feature: &str, thickness: &Var, open: &[usize]) -> Result<Solid> {
        if !(thickness.v.is_finite() && thickness.v > 0.0) {
            return Err(Error::InvalidInput("a shell needs a positive thickness"));
        }
        if open.iter().any(|f| *f >= self.faces.len()) {
            return Err(Error::InvalidInput("there is no such face"));
        }
        // The hollow reaches out through open faces, so that it cuts them cleanly. At
        // the bottom of a slot or a pocket it would run into the walls beside it, so
        // there it ends on the open face.
        let mut by = vec![-thickness.clone(); self.faces.len()];
        let mut out = Vec::new();
        for &i in open {
            let mut free = true;
            for c in self.faces[i].loops.iter().flatten() {
                free &= self.sticks_out(c.edge)?;
            }
            by[i] = Var::from(if free { 0.5 * thickness.v } else { 0.0 });
            out.push(by[i].clone());
        }
        let name = |f: usize| {
            let name = &self.surfaces[self.faces[f].surface].name;
            format!("{feature}/{name}")
        };
        let hollow = self.tried(thickness.v, &self.lifts(&by), &|s, in_turn| match in_turn {
            false => s.offset_whole(&by, &name),
            true => (s.offset_in_turn(&by, &name))
                .or_else(|_| s.hollowed(feature, thickness, open, &out, &name)),
        })?;
        boolean(self, &hollow, Op::Difference)
    }

    /// The hollow of a shell, made as if all were closed and opened after that.
    fn hollowed(
        &self,
        feature: &str,
        thickness: &Var,
        open: &[usize],
        out: &[Var],
        name: &dyn Fn(usize) -> String,
    ) -> Result<Solid> {
        let closed = self.offset(feature, &vec![-thickness.clone(); self.faces.len()])?;
        let hollow = self.opened(closed, open, out, thickness, name)?;
        self.check_opened(&hollow, open, thickness.v)?;
        Ok(hollow)
    }

    /// Check that no wall is left under an open face where none of the other faces is near.
    fn check_opened(&self, hollow: &Solid, open: &[usize], thickness: f64) -> Result<()> {
        let tol = Tolerance::for_size(self.bounds.diagonal());
        let left = boolean(self, hollow, Op::Difference)?;
        for v in &left.vertices {
            let mut below = false;
            for &i in open {
                let f = &self.faces[i];
                let foot = self.surfaces[f.surface].shape.project(&v.p);
                let deep = -f.sense * foot.distance;
                let foot = along(&v.p, -foot.distance, &foot.normal);
                below |= deep > -tol.clear
                    && deep < thickness
                    && self.place_on_face(i, &foot, tol)? != Place::Outside;
            }
            if !below {
                continue;
            }
            let mut near = false;
            for i in (0..self.faces.len()).filter(|i| !open.contains(i)) {
                near = near || self.distance_to_face(i, &v.p)? <= thickness + 10.0 * tol.clear;
            }
            if !near {
                return refuse("a wall would be left below an open face", v.p);
            }
        }
        Ok(())
    }

    /// The face nearest to a point, among those whose outward normal there
    /// leans less than about 45 degrees from `facing`.
    pub fn face_near(&self, p: &P, facing: Option<&P>) -> Result<usize> {
        let mut near = Vec::new();
        for (i, f) in self.faces.iter().enumerate() {
            if facing.is_none_or(|n| dot(&self.outward(f, p), n) >= 0.7) {
                near.push((self.distance_to_face(i, p)?, i));
            }
        }
        self.nearest(near, "two faces are equally near to the point")
    }

    /// How far a point is from a face.
    pub fn distance_to_face(&self, i: usize, p: &P) -> Result<f64> {
        let f = &self.faces[i];
        let foot = self.surfaces[f.surface].shape.project(p);
        let q = along(p, -foot.distance, &foot.normal);
        let _fit = crate::fit::from(&[self]);
        let tol = Tolerance::for_size(self.bounds.diagonal());
        let mut best = f64::INFINITY;
        if self.place_on_face(i, &q, tol)? != Place::Outside {
            best = foot.distance.abs();
        }
        for c in f.loops.iter().flatten() {
            best = best.min(self.distance_to_edge(c.edge, p)?);
        }
        Ok(best)
    }
}
