//! Solids: surfaces, edges, vertices and faces, with no feature-specific data.

use crate::curve::{Curve, Feet, Sample};
use crate::error::{Error, Result};
use crate::fit;
use crate::flush::History;
use crate::intersect::{crossings, Line};
use crate::scalar::{Real, Var};
use crate::surface::{u_rate, Kind, Placement, Surface};
use crate::vec3::{add, along, cross, dist, dot, norm, scale, solve3, sub, unit, Bounds, P};
use std::cell::RefCell;
use std::f64::consts::TAU;
use std::sync::{Arc, OnceLock};

#[derive(Clone, Debug)]
pub struct SurfaceRecord {
    pub shape: Surface,
    /// The same surface with derivatives in the design parameters.
    pub source: Surface<Var>,
    /// The feature and role that made it, such as `drill/side`.
    pub name: String,
}

#[derive(Clone, Debug)]
pub struct Vertex {
    pub p: P,
    /// The surfaces that meet here. The first three fix the point, unless the
    /// first two are tangent. Then the point is where they touch.
    pub on: Vec<usize>,
}

/// A stretch of the curve where two surfaces meet.
#[derive(Clone, Debug)]
pub struct Edge {
    /// Two surfaces that cross here and so define the curve.
    pub on: [usize; 2],
    /// The surfaces of the two faces that share the edge. They differ from
    /// `on` when those faces are tangent and cannot define a curve.
    pub between: [usize; 2],
    pub curve: Arc<Curve>,
    pub range: (f64, f64),
    /// End vertices. `None` for a closed edge that needs no vertex.
    pub ends: Option<[usize; 2]>,
}

impl Edge {
    /// Whether another surface than those of its two faces defines the edge.
    pub(crate) fn has_helper(&self) -> bool {
        self.on.iter().any(|s| !self.between.contains(s))
    }

    /// Whether a parameter of the curve belongs to the edge.
    pub(crate) fn has(&self, t: f64) -> bool {
        let laps = if self.curve.closed { 2 } else { 1 };
        let at = |lap: i32| t + lap as f64 * self.curve.length();
        (0..laps).any(|lap| at(lap) >= self.range.0 && at(lap) <= self.range.1)
    }

    /// Whether an end, `0` or `1`, is where the defining surfaces are tangent.
    pub(crate) fn pinned(&self, end: usize) -> bool {
        let len = self.curve.length();
        let at = [self.range.0, len - self.range.1][end];
        self.curve.pinned[end] && at.abs() < 1e-9 * len
    }
}

#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Coedge {
    pub edge: usize,
    pub forward: bool,
}

/// Part of a surface. Seen from outside the solid, the face lies to the left
/// of its coedges.
#[derive(Clone, Debug)]
pub struct Face {
    pub surface: usize,
    /// `1` when the surface normal points out of the solid, else `-1`.
    pub sense: f64,
    pub loops: Vec<Vec<Coedge>>,
    /// Whether the face contains the start of the surface's `v` range. Only
    /// surfaces that close up there, such as a sphere, can have this set.
    pub base: bool,
    pub bounds: Bounds,
    pub(crate) outline: Kept,
}

/// The outline of a face, kept once it is known. A copy starts without one,
/// since a face is copied in order to change it.
#[derive(Debug, Default)]
pub(crate) struct Kept(OnceLock<Arc<Outline>>);

impl Clone for Kept {
    fn clone(&self) -> Self {
        Kept::default()
    }
}

impl Kept {
    /// The same outline, for a copy that keeps the face as it is.
    pub fn share(&self) -> Kept {
        self.0
            .get()
            .map_or_else(Kept::default, |o| o.clone().into())
    }

    pub fn get(&self) -> Option<&Outline> {
        self.0.get().map(|o| &**o)
    }
}

impl From<Arc<Outline>> for Kept {
    fn from(outline: Arc<Outline>) -> Self {
        Kept(outline.into())
    }
}

/// Coedges followed across a surface.
#[derive(Debug)]
pub(crate) struct Outline {
    sides: Vec<Side>,
    /// Where a boundary crosses the line on which `v` starts again, by `u`.
    /// The face is entered there with `1`, as `u` grows, and left with `-1`.
    wraps: Vec<(f64, f64)>,
    /// Where such positions are measured from.
    home: f64,
    /// The length of `u` that the surface has, and whether it then repeats.
    around: (f64, bool),
}

impl Outline {
    pub fn sides(&self) -> &[Side] {
        &self.sides
    }

    /// The outline of a face bounded by some of the coedges, given by place.
    /// Not for a surface on which `v` starts again.
    pub fn part(&self, sides: impl Iterator<Item = usize>) -> Outline {
        Outline {
            sides: sides.map(|i| self.sides[i].clone()).collect(),
            wraps: vec![],
            ..*self
        }
    }

    /// The same outline where the edges have new numbers.
    pub fn renumbered(&self, to: impl Fn(usize) -> usize) -> Outline {
        let side = |s: &Side| Side {
            edge: to(s.edge),
            ..s.clone()
        };
        Outline {
            sides: self.sides.iter().map(side).collect(),
            wraps: self.wraps.clone(),
            ..*self
        }
    }

    fn past_home(&self, u: f64) -> f64 {
        let (length, repeats) = self.around;
        if repeats {
            (u - self.home).rem_euclid(length)
        } else {
            u - self.home
        }
    }

    fn turned(&self, u: f64) -> f64 {
        let (length, repeats) = self.around;
        if repeats {
            u.rem_euclid(length)
        } else {
            u
        }
    }

    /// Whether the start of `v` at this `u` is in the face, given whether it
    /// is at the surface's home.
    pub fn base_at(&self, base: bool, u: f64) -> f64 {
        let u = self.past_home(u);
        let passed = self.wraps.iter().filter(|w| w.0 <= u);
        base as u8 as f64 + passed.map(|w| w.1).sum::<f64>()
    }

    /// Whether the surface's home is in the face, told from the edges that
    /// cross the start of `v`: past an edge that enters the face it is covered.
    /// `None` if no edge crosses there.
    pub fn base_by_wraps(&self) -> Result<Option<bool>> {
        let mut found = None;
        for (u, change) in &self.wraps {
            let passed = self.wraps.iter().filter(|w| w.0 <= *u);
            let after = (*change > 0.0) as u8 as f64;
            let base = after - passed.map(|w| w.1).sum::<f64>() > 0.5;
            if *found.get_or_insert(base) != base {
                return Err(Error::Inconsistent("face boundary does not nest"));
            }
        }
        Ok(found)
    }

    /// The stretches of `u` over which the start of `v` is in the face.
    pub fn base_ranges(&self, base: bool) -> Vec<(f64, f64)> {
        let mut at: Vec<f64> = self.wraps.iter().map(|w| w.0).collect();
        at.extend([0.0, self.around.0]);
        at.sort_by(f64::total_cmp);
        let pairs = at.windows(2);
        let pairs = pairs.map(|w| (w[0] + self.home, w[1] + self.home));
        pairs
            .filter(|(a, b)| b > a && self.base_at(base, 0.5 * (a + b)) > 0.5)
            .collect()
    }

    /// A mark of each side, and the direction in `u` from there into the face,
    /// as far as the side runs along `v`.
    pub fn flanks(&self) -> Vec<(usize, f64, f64, f64)> {
        let mut out = Vec::new();
        for (i, side) in self.sides.iter().enumerate() {
            for w in side.marks.windows(2) {
                let rise = (w[1].v - w[0].v + 0.5 * TAU).rem_euclid(TAU) - 0.5 * TAU;
                out.push((i, self.turned(w[0].u), w[0].v, -side.way * rise));
            }
        }
        out
    }

    /// Places in `u` where the outline has marks, in order.
    pub fn stops(&self) -> Vec<f64> {
        let marks = self.sides.iter().flat_map(|s| s.marks.iter());
        let mut out: Vec<f64> = marks.map(|m| self.turned(m.u)).collect();
        out.sort_by(f64::total_cmp);
        out
    }
}

#[derive(Clone, Debug)]
pub(crate) struct Side {
    pub edge: usize,
    /// `1` when the face lies on the side of increasing `v` as `u` grows.
    way: f64,
    corners: [P; 2],
    marks: Arc<Vec<Mark>>,
    /// The side meets no line of constant `u` outside this range.
    across: (f64, f64),
    /// `u` and `v` halfway between marks, kept once they are known.
    middles: OnceLock<Arc<Vec<[f64; 2]>>>,
}

/// A point of an edge in the coordinates of a surface.
#[derive(Clone, Copy, Debug)]
struct Mark {
    t: f64,
    u: f64,
    v: f64,
    /// Rate of `u` along the edge.
    rate: f64,
}

#[derive(Clone, Debug)]
pub struct Solid {
    pub surfaces: Vec<SurfaceRecord>,
    pub vertices: Vec<Vertex>,
    pub edges: Vec<Edge>,
    pub faces: Vec<Face>,
    /// Encloses the solid, not always tightly.
    pub bounds: Bounds,
    /// Design parameters for which some rate does not exist.
    pub kinks: Vec<Kink>,
    /// How the solid was made, if some rate does not exist or may not once
    /// another solid is added.
    pub(crate) history: Option<Arc<History>>,
    /// How closely its parts fit together, as a share of its size.
    pub fit: f64,
    /// Whether faces that almost touch were taken as drawn on the way. There may be a
    /// thin slit or sliver that only comes from rounded dimensions, and `with_fit`
    /// would close it.
    pub near_misses: bool,
}

/// A parameter that moves apart surfaces which now coincide, so that growing
/// and shrinking it give different rates.
#[derive(Clone, Debug, PartialEq)]
pub struct Kink {
    pub parameter: usize,
    /// Whether volume is affected. Otherwise only area is.
    pub volume: bool,
    /// The surfaces that part.
    pub between: [String; 2],
}

impl Placement {
    /// Rotate about a unit `axis` through the origin, then translate.
    pub fn rotation(axis: &[Var; 3], angle: &Var, by: [Var; 3]) -> Self {
        let (sin, cos) = angle.clone().sin_cos();
        let rest = Var::cst(1.0) - cos.clone();
        let turned = |k: usize| {
            let e = [0, 1, 2].map(|i| Var::cst((i == k) as u8 as f64));
            let part = scale(axis, &(axis[k].clone() * rest.clone()));
            add(
                &add(&scale(&e, &cos), &scale(&cross(axis, &e), &sin)),
                &part,
            )
        };
        let columns = [0, 1, 2].map(turned);
        Placement {
            turn: [0, 1, 2].map(|i| [0, 1, 2].map(|k| columns[k][i].clone())),
            mirror: false,
            scale: Var::cst(1.0),
            shift: by,
        }
    }

    /// Mirror in the plane through `at` with unit `normal`.
    pub fn mirror(at: &[Var; 3], normal: &[Var; 3]) -> Self {
        let two = Var::cst(2.0);
        let turn = [0, 1, 2].map(|i| {
            [0, 1, 2].map(|k| {
                let unit = Var::cst((i == k) as u8 as f64);
                unit - two.clone() * normal[i].clone() * normal[k].clone()
            })
        });
        Placement {
            turn,
            mirror: true,
            scale: Var::cst(1.0),
            shift: scale(normal, &(two * dot(at, normal))),
        }
    }

    /// This placement, then another.
    pub fn then(&self, next: &Placement) -> Placement {
        let turn = [0, 1, 2].map(|i| {
            [0, 1, 2].map(|k| {
                let column = [0, 1, 2].map(|m| self.turn[m][k].clone());
                dot(&next.turn[i], &column)
            })
        });
        Placement {
            turn,
            mirror: self.mirror != next.mirror,
            scale: self.scale.clone() * next.scale.clone(),
            shift: next.point(&self.shift),
        }
    }
}

/// Distances that count as contact and as clear separation. Anything between
/// is refused.
#[derive(Clone, Copy, Debug)]
pub struct Tolerance {
    pub on: f64,
    pub clear: f64,
}

impl Tolerance {
    pub fn for_size(size: f64) -> Self {
        Tolerance {
            on: fit::now() * size,
            clear: fit::clear() * size,
        }
    }
}

/// How a face lies to a ball.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum Reach {
    No,
    /// An edge of it may be close.
    Near,
    /// It runs through, and no edge is close.
    Inner,
}

/// One face, for asking about many balls. It remembers places where it has no edge.
pub(crate) struct Whereabouts<'a> {
    solid: &'a Solid,
    face: usize,
    inner: RefCell<Vec<(P, f64)>>,
}

impl<'a> Whereabouts<'a> {
    pub fn new(solid: &'a Solid, face: usize) -> Self {
        Whereabouts {
            solid,
            face,
            inner: RefCell::new(vec![]),
        }
    }

    /// Whether the face might come within `r` of `c`.
    pub fn reaches(&self, c: &P, r: f64) -> Result<bool> {
        let holds = |b: &(P, f64)| dist(&b.0, c) + r <= b.1;
        // Boxes come sorted by place, so one that holds this ball came lately.
        if self.inner.borrow().iter().rev().take(32).any(holds) {
            return Ok(true);
        }
        let reach = self.solid.reach(self.face, c, r)?;
        if reach == Reach::Inner {
            self.inner.borrow_mut().push((*c, 2.0 * r));
        }
        Ok(reach != Reach::No)
    }
}

/// Where a point lies relative to a solid or, without `Inside`, to a face.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Place {
    Outside,
    Inside,
    /// Within a face, by index.
    Face(usize),
    /// On an edge, by index.
    Edge(usize),
}

/// A point of a face boundary on a line of constant `u`.
#[derive(Clone, Copy, Debug)]
pub(crate) struct Rung {
    pub v: f64,
    /// `1` when the face lies above, `-1` when it lies below.
    pub up: f64,
    pub coedge: usize,
}

/// A stretch of a face boundary that crosses a line of constant `u` once.
pub(crate) struct Step {
    pub coedge: usize,
    pub up: f64,
    /// Limits on the `v` where it crosses.
    pub within: (f64, f64),
    ends: [Mark; 2],
}

/// Where a function changes sign between two places, given with their values. It takes few
/// steps if the function is smooth, and finds a jump as well.
pub(crate) fn crossing(
    f: impl Fn(f64) -> Result<f64>,
    mut a: (f64, f64),
    mut b: (f64, f64),
) -> Result<f64> {
    let least = 2.0_f64.powi(-45) * (b.0 - a.0).abs();
    let whole = a.1.abs() + b.1.abs();
    // The value now, and the one three steps ago.
    let (mut size, mut before) = (f64::INFINITY, f64::INFINITY);
    let (mut last, mut moved) = (f64::INFINITY, None);
    for k in 0..200 {
        if (b.0 - a.0).abs() <= least {
            break;
        }
        // Halve it where straight lines through the ends do not get closer to zero.
        let halve = k % 3 == 2 && size > 0.01 * before;
        if k % 3 == 2 {
            before = size;
        }
        let share = a.1 / (a.1 - b.1);
        let share = if halve || !share.is_finite() {
            0.5
        } else {
            share
        };
        let t = a.0 + share * (b.0 - a.0);
        if (t - last).abs() <= least && size < 1e-6 * whole {
            return Ok(t);
        }
        last = t;
        let x = f(t)?;
        size = x.abs();
        // An end that stays twice loses weight, or else the other would close in slowly.
        let first = (x < 0.0) == (a.1 < 0.0);
        let less = if moved == Some(first) { 0.5 } else { 1.0 };
        if first {
            (a, b.1) = ((t, x), less * b.1);
        } else {
            (b, a.1) = ((t, x), less * a.1);
        }
        moved = Some(first);
    }
    Ok(b.0)
}

impl Solid {
    pub fn bound(&self, e: &Edge) -> (Arc<Curve>, &Surface, &Surface) {
        (
            e.curve.clone(),
            &self.surfaces[e.on[0]].shape,
            &self.surfaces[e.on[1]].shape,
        )
    }

    pub fn sample(&self, e: &Edge, t: f64) -> Result<Sample> {
        let (c, a, b) = self.bound(e);
        c.eval(a, b, t)
    }

    /// `sample` for one of many places along an edge, where `known` keeps the closest
    /// points on both surfaces from each to the next. That only saves time.
    pub(crate) fn sample_next(&self, e: &Edge, t: f64, known: &mut Feet) -> Result<Sample> {
        let (c, a, b) = self.bound(e);
        c.eval_next(a, b, t, known)
    }

    /// Where a place on an edge lies on a surface, with `known` as in `sample_next`.
    fn place_next(&self, e: &Edge, s: &Surface, t: f64, known: &mut Feet) -> Result<[f64; 2]> {
        Ok(self.stop_next(e, s, t, known)?.1)
    }

    /// `place_next` with the sample.
    fn stop_next(
        &self,
        e: &Edge,
        s: &Surface,
        t: f64,
        known: &mut Feet,
    ) -> Result<(Sample, [f64; 2])> {
        let x = self.sample_next(e, t, known)?;
        let own =
            e.on.iter()
                .position(|i| std::ptr::eq(&self.surfaces[*i].shape, s));
        let near = own.and_then(|i| known.as_ref().map(|k| &k[i]));
        let q = s.project_near(&x.p, near);
        Ok((x, [q.u, q.v]))
    }

    /// Parameters that divide an edge into its stored spans, ends included.
    pub fn spans(e: &Edge) -> Vec<f64> {
        let mut ts = vec![e.range.0];
        ts.extend(e.curve.breaks(e.range.0, e.range.1));
        ts.push(e.range.1);
        ts
    }

    /// `spans`, divided further where the surface's coordinates change fast.
    pub(crate) fn spans_on(&self, e: &Edge, s: &Surface) -> Result<Vec<f64>> {
        // The edge itself is less smooth where a defining surface is.
        let [a, b] = e.on.map(|i| &self.surfaces[i].shape);
        let mut spans = e.curve.smooth.over(e.range, || {
            let spans = self.split_at_breaks(e, a, Self::spans(e))?;
            self.split_at_breaks(e, b, spans)
        })?;
        if !std::ptr::eq(s, a) && !std::ptr::eq(s, b) {
            spans = self.split_at_breaks(e, s, spans)?;
        }
        if s.is_tube() {
            spans = self.split_at_cut(e, s, spans)?;
        }
        if let Some(net) = &s.net {
            spans = self.split_by_knots(e, s, &net.grid, spans)?;
        }
        let even = s.kind == Kind::Spline && s.ends().is_empty();
        if even || s.kind == Kind::Plane || s.kind == Kind::Cylinder && self.runs_along(e, &s.z) {
            return Ok(spans);
        }
        let mut out = vec![spans[0]];
        for w in spans.windows(2) {
            let mut todo = vec![(w[0], w[1], 0)];
            while let Some((a, b, depth)) = todo.pop() {
                if self.ends_at_tip(s, e, a)? || self.ends_at_tip(s, e, b)? {
                    // A straight edge keeps its `u` up to the tip of a cone. A freeform
                    // surface has coordinates that go on smoothly up to the tip.
                    let u =
                        |k: f64| -> Result<f64> { Ok(self.place_in(s, e, a + k * (b - a))?[0]) };
                    let turn =
                        s.u_delta(u(0.1)?, u(0.5)?).abs() + s.u_delta(u(0.5)?, u(0.9)?).abs();
                    let most = match s.net {
                        Some(_) => 0.05 * s.u_width(),
                        None => 1e-9,
                    };
                    if turn < most || depth == 20 {
                        out.push(b);
                        continue;
                    }
                }
                let mut room = f64::INFINITY;
                for t in [a, 0.5 * (a + b), b] {
                    room = room.min(s.chart_scale(&self.sample(e, t)?.p));
                }
                if b - a <= 0.7 * room {
                    out.push(b);
                } else if depth < 30 {
                    let mid = 0.5 * (a + b);
                    todo.extend([(mid, b, depth + 1), (a, mid, depth + 1)]);
                } else {
                    let at = self.sample(e, a)?.p;
                    return Err(Error::Touching {
                        what: "an edge meets a coordinate pole",
                        at,
                    });
                }
            }
        }
        Ok(out)
    }

    /// Whether an edge is a straight line this way between simple surfaces.
    fn runs_along(&self, e: &Edge, way: &P) -> bool {
        let simple = |i: &usize| {
            let kind = self.surfaces[*i].shape.kind;
            matches!(kind, Kind::Plane | Kind::Cylinder)
        };
        let mut nodes = e.curve.nodes.iter();
        e.on.iter().all(simple) && nodes.all(|n| norm(&cross(&n.tangent, way)) < 1e-12)
    }

    /// `spans`, divided where a straight edge or a wide arc passes many knots of a spline
    /// surface.
    fn split_by_knots(
        &self,
        e: &Edge,
        s: &Surface,
        grid: &crate::spline::Grid,
        spans: Vec<f64>,
    ) -> Result<Vec<f64>> {
        let lines = [0, 1].map(|k| grid.breaks(k));
        let known = RefCell::new(None);
        let at = |t: f64| self.place_next(e, s, t, &mut known.borrow_mut());
        let mut out = vec![spans[0]];
        let mut last = at(spans[0])?;
        for w in spans.windows(2) {
            let next = at(w[1])?;
            let mut passed = 0;
            for k in 0..2 {
                let (a, b) = (last[k].min(next[k]), last[k].max(next[k]));
                let between = lines[k].iter().filter(|x| **x > a && **x < b).count();
                let wraps = k == 0 && s.period().is_some_and(|p| b - a > 0.5 * p);
                passed = passed.max(if wraps {
                    lines[k].len() - between
                } else {
                    between
                });
            }
            let parts = passed / 2 + 1;
            let part = |i: usize| w[0] + (w[1] - w[0]) * i as f64 / parts as f64;
            out.extend((1..parts).map(part));
            out.push(w[1]);
            last = next;
        }
        Ok(out)
    }

    /// Divide spans where the edge crosses a line on which `s` is less smooth.
    fn split_at_breaks(&self, e: &Edge, s: &Surface, spans: Vec<f64>) -> Result<Vec<f64>> {
        let lines = [0, 1].map(|k| s.kinks(k));
        if lines.iter().all(Vec::is_empty) {
            return Ok(spans);
        }
        let known = RefCell::new(None);
        let at = |t: f64| self.place_next(e, s, t, &mut known.borrow_mut());
        // The same, and how fast the edge moves over the surface in its coordinates.
        let mark = |t: f64| -> Result<([f64; 2], [f64; 2])> {
            let (x, [u, v]) = self.stop_next(e, s, t, &mut known.borrow_mut())?;
            let (su, sv) = s.tangents(u, v);
            let rates = [u_rate(&su, &sv, &x.tangent), u_rate(&sv, &su, &x.tangent)];
            Ok(([u, v], rates.map(|r| (r * x.speed).abs())))
        };
        let mut out = spans.clone();
        let (mut last, mut before) = mark(spans[0])?;
        for w in spans.windows(2) {
            // At twice the greater pace of both ends it does not come to a line.
            let (next, after) = mark(w[1])?;
            let clear = (0..2).all(|k| {
                let (f, g) = (last[k], next[k]);
                let most = 2.0 * before[k].max(after[k]) * (w[1] - w[0]);
                let far = |x: &f64| (f - x).abs() > most && (g - x).abs() > most;
                (f - g).abs() <= most && lines[k].iter().all(far)
            });
            before = after;
            if clear {
                last = next;
                continue;
            }
            // Spans are short enough that a few steps see every crossing.
            let steps: Vec<f64> = (0..=4)
                .map(|k| w[0] + 0.25 * k as f64 * (w[1] - w[0]))
                .collect();
            for pair in steps.windows(2) {
                let ends = [last, at(pair[1])?];
                last = ends[1];
                for k in 0..2 {
                    let (f, g) = (ends[0][k], ends[1][k]);
                    for line in lines[k].iter().filter(|x| (f < **x) != (g < **x)) {
                        let off = |t: f64| Ok(at(t)?[k] - line);
                        out.push(crossing(off, (pair[0], f - line), (pair[1], g - line))?);
                    }
                }
            }
        }
        out.sort_by(f64::total_cmp);
        let short = 1e-9 * (spans[spans.len() - 1] - spans[0]);
        // Keep the exact ends of the edge.
        let last = out[out.len() - 1];
        out.dedup_by(|b, a| *b - *a < short);
        *out.last_mut().unwrap() = last;
        Ok(out)
    }

    /// Divide spans where the edge crosses the line on which `v` starts again.
    fn split_at_cut(&self, e: &Edge, s: &Surface, spans: Vec<f64>) -> Result<Vec<f64>> {
        let v = |t: f64| -> Result<f64> { Ok(s.project(&self.sample(e, t)?.p).v) };
        let mut out = vec![spans[0]];
        for w in spans.windows(2) {
            // Short enough that `v` changes by less than half a turn in each.
            let steps = ((w[1] - w[0]) / s.girth()).ceil().max(4.0);
            let at = |k: f64| w[0] + k / steps * (w[1] - w[0]);
            for k in 0..steps as usize {
                let (mut a, mut b) = (at(k as f64), at(k as f64 + 1.0));
                let (va, vb) = (v(a)?, v(b)?);
                if (va - vb).abs() < 0.5 * TAU {
                    continue;
                }
                for _ in 0..60 {
                    let m = 0.5 * (a + b);
                    if (v(m)? - va).abs() < 0.5 * TAU {
                        a = m;
                    } else {
                        b = m;
                    }
                }
                let ends = 1e-12 * (w[1] - w[0]);
                if b - w[0] > ends && w[1] - b > ends {
                    out.push(b);
                }
            }
            out.push(w[1]);
        }
        Ok(out)
    }

    /// Start `v` of a tube where no edge runs along that line, and choose a
    /// point there that no edge meets.
    fn clear_cut(&mut self, i: usize) -> Result<bool> {
        let s = &self.surfaces[i].shape;
        let mut seen = Vec::new();
        for e in self.edges.iter().filter(|e| e.between.contains(&i)) {
            for w in Self::spans(e).windows(2) {
                for k in 0..8 {
                    let x = self.sample(e, w[0] + k as f64 / 8.0 * (w[1] - w[0]))?;
                    let q = s.project(&x.p);
                    let along = dot(&unit(&s.tangents(q.u, q.v).0), &x.tangent).abs();
                    seen.push((q.u, q.v, along));
                }
            }
        }
        if seen.is_empty() {
            return Ok(false);
        }
        let far = |a: f64, b: f64| {
            let d = (a - b).rem_euclid(TAU);
            d.min(TAU - d)
        };
        let best = |score: &dyn Fn(f64) -> f64| {
            let at = |k: usize| TAU * (k as f64 + 0.37) / 90.0;
            let pick = |a: &f64, b: &f64| score(*a).total_cmp(&score(*b));
            (0..90).map(at).max_by(pick).unwrap()
        };
        let cut = best(&|v| {
            let room = |q: &(f64, f64, f64)| far(q.1, v) + 1.0 - q.2;
            seen.iter().map(room).fold(f64::INFINITY, f64::min)
        });
        // No face reaches the ends of a helix.
        let home = s.span.map_or_else(
            || {
                best(&|u| {
                    let room = |q: &(f64, f64, f64)| far(q.0, u).hypot(far(q.1, cut));
                    seen.iter().map(room).fold(f64::INFINITY, f64::min)
                })
            },
            |span| span.lo,
        );
        let record = &mut self.surfaces[i];
        let moved = (record.shape.cut, record.shape.home) != (cut, home);
        (record.shape.cut, record.source.cut) = (cut, cut);
        (record.shape.home, record.source.home) = (home, home);
        Ok(moved)
    }

    /// Turn the coordinates of closed-up surfaces so that no edge runs near a
    /// pole. The shape and its derivatives do not change. What faces know in
    /// those coordinates, their outline and base, is worked out again.
    /// Returns which surfaces were turned.
    pub(crate) fn clear_poles(&mut self) -> Result<Vec<bool>> {
        let mut moved = vec![false; self.surfaces.len()];
        for (i, moved) in moved.iter_mut().enumerate() {
            let s = &self.surfaces[i].shape;
            if s.is_tube() {
                *moved = self.clear_cut(i)?;
                continue;
            }
            // A freeform surface can be the image of a ball.
            let image = match s.kind {
                Kind::Spline if s.is_ball() => crate::affine::axes_of(&self.surfaces[i].source),
                _ => None,
            };
            if s.kind != Kind::Sphere && image.is_none() {
                continue;
            }
            let back = image.as_ref().map(|(center, axes)| {
                let plain = |v: &[Var; 3]| v.each_ref().map(|x| x.v);
                let [x, y, z] = [0, 1, 2].map(|k| plain(&axes[k]));
                let room = dot(&cross(&x, &y), &z);
                let rows = [cross(&y, &z), cross(&z, &x), cross(&x, &y)];
                (plain(center), rows.map(|r| scale(&r, &(1.0 / room))))
            });
            // Edge points as directions in the surface's own frame.
            let mut seen = Vec::new();
            for e in self.edges.iter().filter(|e| e.between.contains(&i)) {
                for t in Self::spans(e) {
                    let p = self.sample(e, t)?.p;
                    if let Some((center, rows)) = &back {
                        let w = sub(&p, center);
                        seen.push(unit(&rows.map(|r| dot(&r, &w))));
                        continue;
                    }
                    let n = s.project(&p).normal;
                    seen.push([dot(&n, &s.x), dot(&n, &s.y), dot(&n, &s.z)]);
                }
            }
            let room = |z: &P| {
                seen.iter()
                    .map(|q| 1.0 - dot(q, z).abs())
                    .fold(1.0, f64::min)
            };
            let mut best = [0.0, 0.0, 1.0];
            if room(&best) > 0.1 {
                continue;
            }
            for k in 0..200 {
                let h = 1.0 - (k as f64 + 0.5) / 200.0;
                let (sin, cos) = (2.399963229728653 * k as f64).sin_cos();
                let r = (1.0 - h * h).sqrt();
                let z = [r * cos, r * sin, h];
                if room(&z) > room(&best) {
                    best = z;
                }
            }
            let side = if best[0].abs() < 0.6 {
                [1.0, 0.0, 0.0]
            } else {
                [0.0, 1.0, 0.0]
            };
            let x = unit(&cross(&side, &best));
            let to = [x, cross(&best, &x), best];
            let turned = match &image {
                Some((center, axes)) => crate::affine::tilted(center, axes, &to),
                None => self.surfaces[i].source.turned(&to),
            };
            self.surfaces[i].shape = turned.value();
            self.surfaces[i].source = turned;
            *moved = true;
        }
        for i in 0..self.faces.len() {
            if moved[self.faces[i].surface] {
                self.faces[i].outline = Kept::default();
                self.faces[i].base = self.base_of(&self.faces[i])?;
            }
        }
        Ok(moved)
    }

    /// The parameter and distance of the edge point beside `p`, when closer
    /// than `within`.
    pub(crate) fn nearest_on(&self, e: &Edge, p: &P, within: f64) -> Result<Option<(f64, f64)>> {
        if !e.curve.surrounds(p, within) || !e.curve.bounds(e.range).touches_ball(p, within) {
            return Ok(None);
        }
        let (c, a, b) = self.bound(e);
        if let Some((t, d)) = c.nearest(a, b, p, within)? {
            let laps: &[f64] = if c.closed { &[0.0, 1.0] } else { &[0.0] };
            for lap in laps {
                let t = t + lap * c.length();
                if t >= e.range.0 && t <= e.range.1 {
                    return Ok(Some((t, d)));
                }
            }
        }
        for t in [e.range.0, e.range.1] {
            if c.far(t, p, within) {
                continue;
            }
            let d = dist(&c.eval(a, b, t)?.p, p);
            if d <= within {
                return Ok(Some((t, d)));
            }
        }
        Ok(None)
    }

    /// Whether the middle of edge `a`, or an end of it, lies along edge `b` and
    /// not at an end of that.
    pub(crate) fn lies_along(&self, a: usize, b: usize, tol: Tolerance) -> Result<bool> {
        let (a, b) = (&self.edges[a], &self.edges[b]);
        let ends = |e: &Edge| {
            e.ends
                .iter()
                .flatten()
                .map(|&v| self.vertices[v].p)
                .collect()
        };
        let (mut mine, theirs): (Vec<P>, Vec<P>) = (ends(a), ends(b));
        mine.retain(|p| theirs.iter().all(|q| dist(p, q) > tol.on));
        let middle = 0.5 * (a.range.0 + a.range.1);
        let room = b.curve.bounds(b.range);
        let (about, slack) = a.curve.roughly(middle);
        if room.touches_ball(&about, tol.clear + slack) {
            mine.push(self.sample(a, middle)?.p);
        }
        for p in &mine {
            if self.nearest_on(b, p, tol.on)?.is_some() {
                return Ok(true);
            }
        }
        Ok(false)
    }

    /// Follow a set of coedges across a surface.
    pub(crate) fn outline(&self, s: &Surface, sense: f64, coedges: &[Coedge]) -> Result<Outline> {
        self.outline_with(s, sense, coedges, |_| None)
    }

    /// `outline`, given what is `known` of coedges from an earlier solid.
    pub(crate) fn outline_with<'a>(
        &self,
        s: &Surface,
        sense: f64,
        coedges: &[Coedge],
        known: impl Fn(usize) -> Option<&'a Side>,
    ) -> Result<Outline> {
        let mut out = Vec::new();
        for (i, c) in coedges.iter().enumerate() {
            let e = &self.edges[c.edge];
            // Edges that share a vertex, and both ends of a closed edge, must
            // agree on which side of a line it is.
            let corners = match e.ends {
                Some(v) => v.map(|i| self.vertices[i].p),
                None => [self.sample(e, e.range.0)?.p; 2],
            };
            let way = sense * if c.forward { 1.0 } else { -1.0 };
            if let Some(old) = known(i).filter(|old| old.corners == corners) {
                out.push(Side {
                    edge: c.edge,
                    way,
                    ..old.clone()
                });
                continue;
            }
            let mut side = Side {
                edge: c.edge,
                way,
                corners,
                marks: Default::default(),
                across: (f64::NEG_INFINITY, f64::INFINITY),
                middles: OnceLock::new(),
            };
            let marks = self.spans_on(e, s)?.into_iter();
            let marks = marks.map(|t| self.mark(s, &side, t));
            side.marks = Arc::new(marks.collect::<Result<_>>()?);
            if s.period().is_none() {
                let turn = |w: &[Mark]| (w[0].rate - w[1].rate).abs() * (w[1].t - w[0].t);
                let bulge = side.marks.windows(2).map(turn).fold(0.0, f64::max);
                let us = side.marks.iter().map(|m| m.u);
                let (lo, hi) = us.fold((f64::INFINITY, f64::NEG_INFINITY), |(lo, hi), u| {
                    (lo.min(u), hi.max(u))
                });
                side.across = (lo - bulge, hi + bulge);
            }
            out.push(side);
        }
        let mut wraps = Vec::new();
        if s.is_tube() {
            for (side, w) in out
                .iter()
                .flat_map(|s| s.marks.windows(2).map(move |w| (s, w)))
            {
                // Spans end where they cross, so the crossing is at one end.
                let mid = self.mark(s, side, 0.5 * (w[0].t + w[1].t))?.v;
                for (m, first) in [(&w[0], true), (&w[1], false)] {
                    if (m.v - mid).abs() < 0.5 * TAU {
                        continue;
                    }
                    let grows = (mid < m.v) == first;
                    let change = if grows { -side.way } else { side.way };
                    wraps.push((s.u_turn(m.u - s.home), change));
                }
            }
        }
        Ok(Outline {
            sides: out,
            wraps,
            home: s.home,
            around: (s.u_ends().1 - s.u_ends().0, s.period().is_some()),
        })
    }

    /// Points of a side in surface coordinates, in the direction of the edge.
    pub(crate) fn followed(&self, s: &Surface, side: &Side) -> Result<Vec<[f64; 2]>> {
        let middles = match side.middles.get() {
            Some(known) => known.clone(),
            None => {
                let e = &self.edges[side.edge];
                let pairs = side.marks.windows(2);
                let made = pairs.map(|w| self.place_in(s, e, 0.5 * (w[0].t + w[1].t)));
                let made = Arc::new(made.collect::<Result<Vec<_>>>()?);
                side.middles.get_or_init(|| made).clone()
            }
        };
        let mut out = vec![[side.marks[0].u, side.marks[0].v]];
        for (m, middle) in side.marks[1..].iter().zip(middles.iter()) {
            out.extend([*middle, [m.u, m.v]]);
        }
        Ok(out)
    }

    fn mark(&self, s: &Surface, side: &Side, t: f64) -> Result<Mark> {
        let e = &self.edges[side.edge];
        let x = self.sample(e, t)?;
        let p = if t == e.range.0 {
            side.corners[0]
        } else if t == e.range.1 {
            side.corners[1]
        } else {
            x.p
        };
        if s.is_tip(&p) {
            let [u, v] = self.place_in(s, e, t)?;
            return Ok(Mark { t, u, v, rate: 0.0 });
        }
        let q = s.project(&p);
        let (su, sv) = s.tangents(q.u, q.v);
        Ok(Mark {
            t,
            u: q.u,
            v: q.v,
            rate: u_rate(&su, &sv, &x.tangent),
        })
    }

    /// The surface coordinates of an edge point. At a tip, `u` is the one that
    /// the edge comes from.
    pub(crate) fn place_in(&self, s: &Surface, e: &Edge, t: f64) -> Result<[f64; 2]> {
        let p = self.sample(e, t)?.p;
        let q = s.project(&p);
        if !s.is_tip(&p) {
            return Ok([q.u, q.v]);
        }
        let len = e.range.1 - e.range.0;
        let step = if t - e.range.0 > 0.5 * len {
            -1e-3
        } else {
            1e-3
        };
        let u = s.project(&self.sample(e, t + step * len)?.p).u;
        Ok([u, q.v])
    }

    /// Whether an edge ends at the tip of a surface at `t`.
    fn ends_at_tip(&self, s: &Surface, e: &Edge, t: f64) -> Result<bool> {
        let end = t == e.range.0 || t == e.range.1;
        Ok(end && e.ends.is_some() && s.runs_to_tip() && s.is_tip(&self.sample(e, t)?.p))
    }

    /// Whether edges of a face end at the tip of its surface.
    pub(crate) fn meets_tip(&self, f: &Face) -> bool {
        let s = &self.surfaces[f.surface].shape;
        let ends = |c: &Coedge| self.edges[c.edge].ends;
        s.runs_to_tip()
            && (f.loops.iter().flatten().filter_map(ends).flatten())
                .any(|v| s.is_tip(&self.vertices[v].p))
    }

    /// Boundary points of an outline on the line `u = u0`.
    pub(crate) fn rungs(&self, s: &Surface, outline: &Outline, u0: f64) -> Result<Vec<Rung>> {
        let steps = self.steps(s, outline, u0)?;
        let rungs = steps.iter().map(|x| self.rung(s, outline, u0, x));
        let mut out = rungs.collect::<Result<Vec<_>>>()?;
        out.sort_by(|a, b| a.v.total_cmp(&b.v));
        Ok(out)
    }

    /// Where the boundary crosses the line `u = u0`, roughly. That is cheap to
    /// tell from the marks, and `rung` finds the exact place.
    pub(crate) fn steps(&self, s: &Surface, outline: &Outline, u0: f64) -> Result<Vec<Step>> {
        let off = |m: &Mark| s.u_delta(m.u, u0);
        // Here `v` changes no faster than the distance along the edge.
        let even = matches!(s.kind, Kind::Plane | Kind::Cylinder);
        let mut out = Vec::new();
        for (coedge, side) in outline.sides.iter().enumerate() {
            if u0 < side.across.0 || u0 > side.across.1 {
                continue;
            }
            let step = |a: Mark, b: Mark| {
                let up = side.way * if off(&b) >= 0.0 { 1.0 } else { -1.0 };
                // An edge is slightly longer than its parameter says.
                let spread = if even {
                    0.55 * (b.t - a.t)
                } else {
                    f64::INFINITY
                };
                let middle = 0.5 * (a.v + b.v);
                Step {
                    coedge,
                    up,
                    within: (middle - spread, middle + spread),
                    ends: [a, b],
                }
            };
            for w in side.marks.windows(2) {
                let (last, next) = (w[0], w[1]);
                let (f, g) = (off(&last), off(&next));
                if s.period().is_some_and(|p| (g - f).abs() > 0.5 * p) {
                    continue;
                }
                if (f >= 0.0) != (g >= 0.0) {
                    out.push(step(last, next));
                } else if last.rate * next.rate < 0.0
                    && (last.rate < 0.0) == (f >= 0.0)
                    && f.abs().min(g.abs()) < (last.rate - next.rate).abs() * (next.t - last.t)
                {
                    // The span turns back towards the line. Look for a point past
                    // it, and count both crossings if there is one.
                    let (mut a, mut b) = (last, next);
                    for _ in 0..60 {
                        let m = self.mark(s, side, 0.5 * (a.t + b.t))?;
                        if (off(&m) >= 0.0) != (f >= 0.0) {
                            out.extend([step(last, m), step(m, next)]);
                            break;
                        }
                        if m.rate * last.rate > 0.0 {
                            a = m;
                        } else {
                            b = m;
                        }
                        // The rate falls to zero in between, so little is left.
                        let most = a.rate.abs().max(b.rate.abs()) * (b.t - a.t);
                        if off(&a).abs().min(off(&b).abs()) > 2.0 * most {
                            break;
                        }
                    }
                }
            }
        }
        Ok(out)
    }

    /// Exactly where a step crosses the line `u = u0`.
    pub(crate) fn rung(
        &self,
        s: &Surface,
        outline: &Outline,
        u0: f64,
        step: &Step,
    ) -> Result<Rung> {
        let off = |m: &Mark| s.u_delta(m.u, u0);
        let side = &outline.sides[step.coedge];
        let [a, b] = &step.ends;
        // Newton's method, kept between the ends.
        let (fa, fb) = (off(a), off(b));
        let (mut v, mut lo, mut hi) = (a.v, a.t, b.t);
        let mut t = b.t - fb * (b.t - a.t) / (fb - fa);
        let mut last = hi - lo;
        if !(t > lo && t < hi) {
            t = 0.5 * (lo + hi);
        }
        for _ in 0..80 {
            let m = self.mark(s, side, t)?;
            let f = off(&m);
            v = m.v;
            if (f >= 0.0) == (fa >= 0.0) {
                lo = t;
            } else {
                hi = t;
            }
            let least = 1e-14 * (1.0 + hi.abs());
            let step = f / m.rate;
            if f == 0.0 || hi - lo < least || step.abs() < 0.1 * least {
                break;
            }
            // Steps that do not shrink fast give way to halving.
            let newton = step.abs() < 0.5 * last && t - step > lo && t - step < hi;
            last = if newton { step.abs() } else { 0.5 * (hi - lo) };
            t = if newton { t - step } else { 0.5 * (lo + hi) };
        }
        Ok(Rung {
            v,
            up: step.up,
            coedge: step.coedge,
        })
    }

    /// The outline of a face, worked out once.
    pub(crate) fn outline_of(&self, f: &Face) -> Result<Arc<Outline>> {
        if let Some(o) = f.outline.0.get() {
            return Ok(o.clone());
        }
        let coedges: Vec<Coedge> = f.loops.iter().flatten().copied().collect();
        let s = &self.surfaces[f.surface].shape;
        let made = Arc::new(self.outline(s, f.sense, &coedges)?);
        Ok(f.outline.0.get_or_init(|| made).clone())
    }

    /// The `v` of a cone's tip, if the face runs to it.
    pub(crate) fn tip_of(&self, f: &Face) -> Result<Option<f64>> {
        let s = &self.surfaces[f.surface].shape;
        let Some(tip) = s.tip().filter(|_| !self.meets_tip(f)) else {
            return Ok(None);
        };
        let mut turns = 0.0;
        for side in &self.outline_of(f)?.sides {
            for w in side.marks.windows(2) {
                turns += side.way * s.u_delta(w[1].u, w[0].u);
            }
        }
        Ok((turns.abs() > 0.5 * TAU).then_some(tip))
    }

    /// The `v` of each point to which the surface runs and that the face covers without
    /// having an edge there.
    pub(crate) fn tips_of(&self, f: &Face) -> Result<Vec<f64>> {
        let s = &self.surfaces[f.surface].shape;
        let (from, Some(to)) = s.v_range() else {
            return Ok(self.tip_of(f)?.into_iter().collect());
        };
        if !s.is_ball() {
            return Ok(vec![]);
        }
        let mut turns = 0.0;
        for side in &self.outline_of(f)?.sides {
            for w in side.marks.windows(2) {
                turns += side.way * s.u_delta(w[1].u, w[0].u);
            }
        }
        // Each loop around takes the face away or brings it back.
        let far = f.base as u8 as f64 + turns / TAU > 0.5;
        let all = [(from, f.base), (to, far)];
        Ok(all.into_iter().filter(|x| x.1).map(|x| x.0).collect())
    }

    /// The faces of each separate body: its outer shell, then its cavities.
    #[allow(clippy::type_complexity)]
    pub(crate) fn shells(&self) -> Result<Vec<(Vec<usize>, Vec<Vec<usize>>)>> {
        let mut group: Vec<usize> = (0..self.faces.len()).collect();
        let mut seen: Vec<Option<usize>> = vec![None; self.edges.len()];
        for (i, f) in self.faces.iter().enumerate() {
            for c in f.loops.iter().flatten() {
                let Some(j) = seen[c.edge].replace(i) else {
                    continue;
                };
                let (from, to) = (group[j], group[i]);
                let same = group.iter_mut().filter(|g| **g == from);
                same.for_each(|g| *g = to);
            }
        }
        let mut ids = group.clone();
        ids.sort();
        ids.dedup();
        let members = |id: usize| (0..group.len()).filter(|&i| group[i] == id).collect();
        let shells: Vec<Vec<usize>> = ids.into_iter().map(members).collect();
        if let [_] = shells[..] {
            return Ok(vec![(shells.into_iter().next().unwrap(), vec![])]);
        }
        // A cavity encloses its space the wrong way round.
        let part = |of: &Vec<usize>, flip: f64| Solid {
            history: None,
            faces: of
                .iter()
                .map(|&i| {
                    let mut f = self.faces[i].clone();
                    f.sense *= flip;
                    f
                })
                .collect(),
            ..self.clone()
        };
        let mut outer = Vec::new();
        let mut inner = Vec::new();
        for shell in shells {
            let volume = part(&shell, 1.0).measure_plain()?.volume.value;
            if volume > 0.0 {
                outer.push((volume, shell));
            } else {
                inner.push(shell);
            }
        }
        // A cavity belongs to the smallest shell around it.
        outer.sort_by(|a, b| a.0.total_cmp(&b.0));
        let bodies: Vec<Solid> = outer.iter().map(|o| part(&o.1, 1.0)).collect();
        let mut out: Vec<_> = outer.into_iter().map(|o| (o.1, vec![])).collect();
        let _fit = fit::from(&[self]);
        let tol = Tolerance::for_size(self.bounds.diagonal());
        for shell in inner {
            let f = &self.faces[shell[0]];
            let p = match f.loops.iter().flatten().next() {
                Some(c) => {
                    self.sample(&self.edges[c.edge], self.edges[c.edge].range.0)?
                        .p
                }
                None => self.surfaces[f.surface].shape.base_point(),
            };
            let mut home = None;
            for (i, b) in bodies.iter().enumerate() {
                if home.is_none() && b.locate(&p, tol)? == Place::Inside {
                    home = Some(i);
                }
            }
            let home = home.ok_or(Error::Inconsistent("a cavity is outside the solid"))?;
            out[home].1.push(shell);
        }
        Ok(out)
    }

    /// Where a point of the surface of face `i` lies relative to that face.
    pub(crate) fn place_on_face(&self, i: usize, p: &P, tol: Tolerance) -> Result<Place> {
        let f = &self.faces[i];
        if !f.bounds.touches_ball(p, tol.clear) {
            return Ok(Place::Outside);
        }
        let coedges: Vec<Coedge> = f.loops.iter().flatten().copied().collect();
        for c in &coedges {
            if let Some((_, d)) = self.nearest_on(&self.edges[c.edge], p, tol.clear)? {
                if d <= tol.on {
                    return Ok(Place::Edge(c.edge));
                }
                let what = "a point almost meets an edge";
                return Err(Error::Touching { what, at: *p });
            }
        }
        Ok(if self.is_within(f, p)? {
            Place::Face(i)
        } else {
            Place::Outside
        })
    }

    /// Whether a face covers a point of its surface that is not on its edges.
    pub(crate) fn is_within(&self, f: &Face, p: &P) -> Result<bool> {
        let s = &self.surfaces[f.surface].shape;
        let q = s.project(p);
        let outline = self.outline_of(f)?;
        let mut sum = 0.0;
        for step in self.steps(s, &outline, q.u)? {
            let below = step.within.1 < q.v
                || step.within.0 < q.v && self.rung(s, &outline, q.u, &step)?.v < q.v;
            sum += if below { step.up } else { 0.0 };
        }
        match sum + outline.base_at(f.base, q.u) {
            0.0 => Ok(false),
            1.0 => Ok(true),
            _ => Err(Error::Inconsistent("face boundary does not nest")),
        }
    }

    /// Whether face `i` might come within `r` of `c`.
    pub(crate) fn reaches(&self, i: usize, c: &P, r: f64) -> Result<bool> {
        Ok(self.reach(i, c, r)? != Reach::No)
    }

    fn reach(&self, i: usize, c: &P, r: f64) -> Result<Reach> {
        self.comes_near(i, c, r, |e| Ok(self.nearest_on(e, c, 3.0 * r)?.is_some()))
    }

    /// The same, where what takes long to tell counts as close.
    pub(crate) fn may_reach(&self, i: usize, c: &P, r: f64) -> bool {
        !matches!(self.comes_near(i, c, r, |_| Ok(true)), Ok(Reach::No))
    }

    fn comes_near(
        &self,
        i: usize,
        c: &P,
        r: f64,
        look: impl Fn(&Edge) -> Result<bool>,
    ) -> Result<Reach> {
        let f = &self.faces[i];
        let s = &self.surfaces[f.surface].shape;
        if !f.bounds.touches_ball(c, r) {
            return Ok(Reach::No);
        }
        let q = s.project(c);
        if q.distance.abs() > r {
            return Ok(Reach::No);
        }
        for co in f.loops.iter().flatten() {
            let e = &self.edges[co.edge];
            if !e.curve.surrounds(c, 3.0 * r) {
                continue;
            }
            let near = match e.curve.is_near(e.range, c, 3.0 * r) {
                Some(near) => near,
                None => look(e)?,
            };
            if near {
                return Ok(Reach::Near);
            }
        }
        // No edge is close, so the whole neighbourhood is in or out together.
        let foot = along(c, -q.distance, &q.normal);
        let within = f.bounds.touches_ball(&foot, r) && self.is_within(f, &foot)?;
        Ok(if within { Reach::Inner } else { Reach::No })
    }

    /// Whether face `i` might come within `pad` of a stretch of a curve. Boxes
    /// say little about long edges and faces with holes, so this looks closer.
    pub(crate) fn passes(&self, i: usize, c: &Curve, range: (f64, f64), pad: f64) -> bool {
        let mut open = vec![(range, 0)];
        while let Some(((lo, hi), depth)) = open.pop() {
            let part = c.bounds((lo, hi));
            if part.overlap(&self.faces[i].bounds, pad).is_none() {
                continue;
            }
            let r = 0.5 * part.diagonal() + pad;
            if !self.may_reach(i, &part.center(), r) {
                continue;
            }
            if depth == 5 {
                return true;
            }
            let mid = 0.5 * (lo + hi);
            open.extend([((lo, mid), depth + 1), ((mid, hi), depth + 1)]);
        }
        false
    }

    /// Where a point lies relative to the solid.
    pub fn locate(&self, p: &P, tol: Tolerance) -> Result<Place> {
        if !self.bounds.touches_ball(p, tol.clear) {
            return Ok(Place::Outside);
        }
        for (i, f) in self.faces.iter().enumerate() {
            if !f.bounds.touches_ball(p, tol.clear) {
                continue;
            }
            let d = self.surfaces[f.surface].shape.project(p).distance.abs();
            if d > tol.clear {
                continue;
            }
            let place = self.place_on_face(i, p, tol)?;
            if place != Place::Outside {
                if d <= tol.on {
                    return Ok(place);
                }
                let what = "a point almost meets a face";
                return Err(Error::Touching { what, at: *p });
            }
        }
        let size = self.bounds.diagonal();
        let length = size + dist(p, &self.bounds.center());
        // Directions with no special relation to common part axes.
        let mut state = 0.5_f64;
        let mut next = || {
            state = (state + 0.618_033_988_749_894_9).fract();
            2.0 * state - 1.0
        };
        for _ in 0..12 {
            let dir = unit(&[next(), next() + 0.013, next() - 0.007]);
            if let Some(inside) = self.probe(&Line { from: *p, dir }, length, tol)? {
                return Ok(if inside {
                    Place::Inside
                } else {
                    Place::Outside
                });
            }
        }
        let what = "no clean probe direction";
        Err(Error::Touching { what, at: *p })
    }

    /// Count exits along one ray. `None` if the ray is not decisive.
    fn probe(&self, ray: &Line, length: f64, tol: Tolerance) -> Result<Option<bool>> {
        let mut first: Option<(f64, bool)> = None;
        let mut count = 0;
        for (i, f) in self.faces.iter().enumerate() {
            if !f.bounds.meets_ray(&ray.from, &ray.dir, tol.clear) {
                continue;
            }
            let s = &self.surfaces[f.surface].shape;
            for mut h in crossings(ray, (0.0, length), s, &f.bounds, length)? {
                if !h.clean && h.t == 0.0 {
                    // It starts next to the surface, and leaves it or goes through
                    // right away.
                    let foot = s.project(&ray.from);
                    let slope = dot(&ray.dir, &foot.normal);
                    if slope.abs() > 0.1 {
                        if foot.distance * slope > 0.0 {
                            continue;
                        }
                        h.t = (foot.distance / slope).abs();
                        h.at = crate::intersect::Path::at(ray, h.t)?;
                        h.clean = true;
                    }
                }
                match self.place_on_face(i, &h.at.p, tol) {
                    Ok(Place::Outside) => continue,
                    Ok(Place::Face(_)) if h.clean => {}
                    Ok(_) | Err(Error::Touching { .. }) => return Ok(None),
                    Err(e) => return Err(e),
                }
                count += 1;
                let leaving = f.sense * dot(&ray.dir, &s.project(&h.at.p).normal) > 0.0;
                if first.is_none_or(|(t, _)| h.t < t) {
                    first = Some((h.t, leaving));
                }
            }
        }
        let inside = count % 2 == 1;
        Ok((first.is_some_and(|(_, leaving)| leaving) == inside).then_some(inside))
    }

    /// Rotate about `axis` through the world origin, then translate.
    pub fn moved(&self, axis: P, angle: Var, by: [Var; 3]) -> Solid {
        self.placed(&Placement::rotation(&unit(&axis).map(Var::cst), &angle, by))
    }

    /// The solid after a placement.
    pub fn placed(&self, m: &Placement) -> Solid {
        let v = m.value();
        let enclose = |b: &Bounds| {
            let mut out = Bounds::empty();
            b.corners()
                .iter()
                .for_each(|c| out.include(&v.point(c), 0.0));
            out
        };
        let mut out = self.clone();
        for s in &mut out.surfaces {
            s.source = s.source.placed(m);
            s.shape = s.source.value();
        }
        out.vertices.iter_mut().for_each(|x| x.p = v.point(&x.p));
        for e in &mut out.edges {
            let mut c = (*e.curve).clone();
            for n in &mut c.nodes {
                n.p = v.point(&n.p);
                n.tangent = v.turned(&n.tangent);
                n.t *= v.scale;
            }
            c.tolerance *= v.scale;
            if m.mirror {
                c.sign = -c.sign;
            }
            e.range = (e.range.0 * v.scale, e.range.1 * v.scale);
            e.curve = Arc::new(c);
        }
        for f in &mut out.faces {
            f.bounds = enclose(&f.bounds);
            if m.mirror {
                // The face must stay on the left as seen from outside.
                for l in &mut f.loops {
                    l.reverse();
                    l.iter_mut().for_each(|c| c.forward = !c.forward);
                }
            }
        }
        out.bounds = enclose(&self.bounds);
        out.history = self.history.as_ref().map(|h| Arc::new(h.placed(m)));
        out
    }

    /// The same solid with a suffix on every surface name, for a further copy.
    pub fn renamed(mut self, suffix: &str) -> Solid {
        self.surfaces.iter_mut().for_each(|s| s.name += suffix);
        self
    }

    /// How a vertex moves with each design parameter. `None` where the vertex
    /// would split, because more than three surfaces meet there and part.
    pub fn vertex_rate(&self, i: usize) -> Result<Vec<Option<P>>> {
        let v = &self.vertices[i];
        let count = self.parameters();
        let feet = v.on.iter().map(|&s| self.normal_rate_in(s, &v.p, count));
        let feet: Vec<_> = feet.collect();
        let junction = norm(&cross(&feet[0].0, &feet[1].0)) < 1e-6;
        (0..count)
            .map(|k| {
                if junction {
                    return self.junction_rate(v, k);
                }
                let rhs = [feet[0].1[k], feet[1].1[k], feet[2].1[k]];
                let what = "surfaces do not fix a vertex";
                let w = solve3(&[feet[0].0, feet[1].0, feet[2].0], rhs)
                    .ok_or(Error::Touching { what, at: v.p })?;
                let agree =
                    |f: &(P, Vec<f64>)| (dot(&f.0, &w) - f.1[k]).abs() <= 1e-9 * (1.0 + norm(&w));
                Ok((feet.iter().all(agree)
                    && !self.kinks.iter().any(|q| q.parameter == k && q.volume))
                .then_some(w))
            })
            .collect()
    }

    /// How the point where two surfaces touch moves. `None` where they part or
    /// overlap instead, or another surface there moves differently.
    fn junction_rate(&self, v: &Vertex, k: usize) -> Result<Option<P>> {
        let [a, b] = [v.on[0], v.on[1]];
        let rate = |s: usize, p: &P| self.normal_rate(s, p).1[k];
        let normal = |s: usize, p: &P| self.surfaces[s].shape.project(p).normal;
        let n = normal(a, &v.p);
        let flip = dot(&n, &normal(b, &v.p)).signum();
        let apart = |p: &P| rate(b, p) - flip * rate(a, p);
        if apart(&v.p).abs() > 1e-9 {
            return Ok(None);
        }
        let side = if n[0].abs() < 0.6 {
            [1.0, 0.0, 0.0]
        } else {
            [0.0, 1.0, 0.0]
        };
        let u = unit(&cross(&n, &side));
        let w = cross(&n, &u);
        // The normals stay equal. Differentiate that along the tangent plane.
        let size = self.bounds.diagonal();
        let h = 1e-3 * size;
        let slope = |t: &P, f: &dyn Fn(&P) -> f64| {
            let at = |j: f64| f(&along(&v.p, j * h, t));
            (at(-2.0) - 8.0 * at(-1.0) + 8.0 * at(1.0) - at(2.0)) / (12.0 * h)
        };
        let row = |t: &P| -> (P, f64) {
            let lean = |p: &P| dot(&normal(b, p), t) - flip * dot(&normal(a, p), t);
            let turn = [&u, &w].map(|x| slope(x, &lean));
            let row = add(&scale(&u, &turn[0]), &scale(&w, &turn[1]));
            (scale(&row, &size), size * slope(t, &apart))
        };
        let ((ru, su), (rw, sw)) = (row(&u), row(&w));
        let what = "surfaces do not fix a vertex";
        let moved = solve3(&[n, ru, rw], [rate(a, &v.p), su, sw])
            .ok_or(Error::Touching { what, at: v.p })?;
        let agree = |&s: &usize| {
            let (n, r) = self.normal_rate(s, &v.p);
            (dot(&n, &moved) - r[k]).abs() <= 1e-9 * (1.0 + norm(&moved))
        };
        let split = self.kinks.iter().any(|q| q.parameter == k && q.volume);
        Ok((v.on.iter().all(agree) && !split).then_some(moved))
    }

    /// Record the parameters that part two surfaces at a junction. The edges
    /// there then reconnect, and area changes at an unbounded rate.
    pub(crate) fn note_split(&mut self, vertex: usize) {
        let v = &self.vertices[vertex];
        let normal = |i: usize| self.surfaces[v.on[i]].shape.project(&v.p).normal;
        if norm(&cross(&normal(0), &normal(1))) > 1e-6 {
            return;
        }
        let [(na, ra), (nb, rb)] = self.normal_rates([v.on[0], v.on[1]], &v.p);
        let flip = dot(&na, &nb).signum();
        let between = [0, 1].map(|i| self.surfaces[v.on[i]].name.clone());
        for (k, (a, b)) in ra.iter().zip(&rb).enumerate() {
            let known = self.kinks.iter().any(|q| q.parameter == k);
            if !known && (b - flip * a).abs() > 1e-9 {
                self.kinks.push(Kink {
                    parameter: k,
                    volume: false,
                    between: between.clone(),
                });
            }
        }
    }

    /// Number of design parameters.
    pub fn parameters(&self) -> usize {
        self.parameters_of(0..self.surfaces.len())
    }

    /// Number of design parameters that these surfaces know of.
    pub(crate) fn parameters_of(&self, surfaces: impl IntoIterator<Item = usize>) -> usize {
        let count = |s: usize| {
            let source = &self.surfaces[s].source;
            (0..source.size()).map(|i| source.param(i).d.len()).max()
        };
        // A parameter can part faces of which none is left.
        let parting = self.kinks.iter().map(|k| k.parameter + 1);
        let moving = surfaces.into_iter().filter_map(count);
        moving.chain(parting).max().unwrap_or(0)
    }

    /// The normal of a surface beside `p`, and how fast the surface moves along
    /// it with each design parameter.
    pub(crate) fn normal_rate(&self, s: usize, p: &P) -> (P, Vec<f64>) {
        self.normal_rate_in(s, p, self.parameters())
    }

    /// The same for a few surfaces, for as many parameters as they know of.
    pub(crate) fn normal_rates<const N: usize>(&self, on: [usize; N], p: &P) -> [(P, Vec<f64>); N] {
        let count = self.parameters_of(on);
        on.map(|s| self.normal_rate_in(s, p, count))
    }

    /// The same for one surface, for this many parameters.
    pub(crate) fn normal_rate_in(&self, s: usize, p: &P, count: usize) -> (P, Vec<f64>) {
        let rec = &self.surfaces[s];
        let q = rec.shape.project(p);
        let m = rec.shape.motion(q.u, q.v);
        let mut out = vec![0.0; count];
        for r in &m.rates {
            let w = dot(&q.normal, &r.p);
            rec.source
                .param(r.param)
                .d
                .iter()
                .zip(&mut out)
                .for_each(|(d, o)| *o += w * d);
        }
        (q.normal, out)
    }

    /// `V - E + F` corrected for holes in faces: 2 per outer shell, less 2 per
    /// through hole. Closed edges have no vertex and do not count.
    pub fn euler(&self) -> i64 {
        let open = self.edges.iter().filter(|e| e.ends.is_some()).count() as i64;
        let faces: i64 = self.faces.iter().map(|f| 2 - f.loops.len() as i64).sum();
        self.vertices.len() as i64 - open + faces
    }

    /// Check that the parts fit together into a closed surface.
    pub fn check(&self) -> Result<()> {
        self.check_new(|_| true)
    }

    /// `check`, where only some edges, given by index, are new. The others came
    /// unchanged from a solid that was checked.
    pub(crate) fn check_new(&self, new: impl Fn(usize) -> bool) -> Result<()> {
        let _fit = fit::from(&[self]);
        let size = self.bounds.diagonal();
        let mut uses = vec![[0; 2]; self.edges.len()];
        for f in &self.faces {
            for l in &f.loops {
                for (i, c) in l.iter().enumerate() {
                    let e = &self.edges[c.edge];
                    uses[c.edge][c.forward as usize] += 1;
                    if !e.between.contains(&f.surface) {
                        return Err(Error::Inconsistent("edge does not lie on its face"));
                    }
                    let next = l[(i + 1) % l.len()];
                    let end = e.ends.map(|v| v[c.forward as usize]);
                    let start = self.edges[next.edge]
                        .ends
                        .map(|v| v[!next.forward as usize]);
                    if end != start || (end.is_none() && l.len() != 1) {
                        return Err(Error::Inconsistent("loop is not connected"));
                    }
                }
            }
        }
        self.check_corners()?;
        if uses.iter().any(|u| *u != [1, 1]) {
            return Err(Error::Inconsistent("edge is not shared by two faces"));
        }
        for (_, e) in self.edges.iter().enumerate().filter(|e| new(e.0)) {
            for k in [0.1, 0.5, 0.8] {
                let p = self.sample(e, e.range.0 + k * (e.range.1 - e.range.0))?.p;
                let off = |s: usize| self.surfaces[s].shape.project(&p).distance.abs();
                if e.between.iter().any(|&s| off(s) > 10.0 * fit::now() * size) {
                    return Err(Error::Inconsistent("edge leaves its faces"));
                }
            }
            let (a, b) = (self.sample(e, e.range.0)?.p, self.sample(e, e.range.1)?.p);
            let ends = e.ends.map_or([a, a], |v| v.map(|i| self.vertices[i].p));
            if dist(&a, &ends[0]).max(dist(&b, &ends[1])) > 2.0 * fit::now() * size {
                return Err(Error::Inconsistent("edge misses its vertex"));
            }
        }
        for v in &self.vertices {
            let off = |s: &usize| self.surfaces[*s].shape.project(&v.p).distance.abs();
            if v.on.iter().map(off).any(|d| d > 2.0 * fit::now() * size) {
                return Err(Error::Inconsistent("vertex misses its surface"));
            }
        }
        Ok(())
    }

    /// The edge ends at each vertex, grouped into fans of faces. Two fans at
    /// one place mean that the solid touches itself there.
    fn fans(&self) -> Vec<Vec<Vec<(usize, usize)>>> {
        let mut fans: Vec<Vec<Vec<(usize, usize)>>> = vec![vec![]; self.vertices.len()];
        for l in self.faces.iter().flat_map(|f| &f.loops) {
            for (i, c) in l.iter().enumerate() {
                let Some(ends) = self.edges[c.edge].ends else {
                    continue;
                };
                let last = (c.edge, c.forward as usize);
                let next = &l[(i + 1) % l.len()];
                let next = (next.edge, !next.forward as usize);
                let at = &mut fans[ends[last.1]];
                let (hit, mut rest): (Vec<_>, Vec<_>) = std::mem::take(at)
                    .into_iter()
                    .partition(|f| f.contains(&last) || f.contains(&next));
                rest.push(hit.into_iter().flatten().chain([last, next]).collect());
                *at = rest;
            }
        }
        fans
    }

    /// Give each fan of faces its own vertex, where the solid touches itself.
    /// Returns those fans, with the vertex that they shared.
    pub(crate) fn part_corners(&mut self) -> Vec<(usize, Vec<(usize, usize)>)> {
        let mut parted = Vec::new();
        for (v, mut fans) in self.fans().into_iter().enumerate() {
            if fans.len() < 2 {
                continue;
            }
            for fan in &mut fans {
                fan.sort();
                fan.dedup();
                parted.push((v, fan.clone()));
            }
            for fan in fans.into_iter().skip(1) {
                let copy = self.vertices[v].clone();
                self.vertices.push(copy);
                for (edge, end) in fan {
                    let ends = self.edges[edge].ends.as_mut().unwrap();
                    ends[end] = self.vertices.len() - 1;
                }
            }
        }
        parted
    }

    /// Check that the faces around each vertex form one fan.
    fn check_corners(&self) -> Result<()> {
        for (v, f) in self.fans().iter().enumerate() {
            if f.len() != 1 {
                let what = "the solid touches itself at a point";
                let at = self.vertices[v].p;
                return Err(Error::Touching { what, at });
            }
        }
        Ok(())
    }

    /// A box around a planar face, from its edges.
    pub(crate) fn edge_bounds(&self, loops: &[Vec<Coedge>]) -> Bounds {
        let mut out = Bounds::empty();
        for c in loops.iter().flatten() {
            let nodes = &self.edges[c.edge].curve.nodes;
            for w in nodes.windows(2) {
                // The bulge of a span is well below a tenth of its chord.
                let bulge = if nodes.len() == 2 {
                    0.0
                } else {
                    0.1 * dist(&w[0].p, &w[1].p)
                };
                w.iter().for_each(|n| out.include(&n.p, bulge));
            }
        }
        out
    }

    /// The name of an edge: the two surfaces that define it.
    pub fn edge_name(&self, i: usize) -> String {
        let mut n = self.edges[i]
            .between
            .map(|s| self.surfaces[s].name.as_str());
        n.sort();
        n.join(" & ")
    }

    pub(crate) fn outward(&self, f: &Face, p: &P) -> P {
        let n = self.surfaces[f.surface].shape.project(p).normal;
        scale(&n, &f.sense)
    }

    /// Which way to walk an edge so that `inner` is on the left.
    pub(crate) fn walk(&self, e: &Edge, normal: &P, inner: &P) -> Result<bool> {
        let x = self.sample(e, e.range.0)?;
        Ok(dot(&cross(normal, &x.tangent), &sub(inner, &x.p)) > 0.0)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::cell::Cell;

    #[test]
    fn sign_changes_are_found_in_few_steps() {
        let count = Cell::new(0);
        let find = |f: &dyn Fn(f64) -> f64| {
            count.set(0);
            let g = |t: f64| {
                count.set(count.get() + 1);
                Ok(f(t))
            };
            crossing(g, (0.0, f(0.0)), (2.0, f(2.0))).unwrap()
        };
        for at in [0.1, 0.77, 1.9] {
            let bent = |t: f64| (t - at) * (1.0 + t * t);
            assert!((find(&bent) - at).abs() < 1e-13 && count.get() < 16);
            assert!((find(&|t| -bent(t)) - at).abs() < 1e-13);
            let jump = |t: f64| if t < at { -0.2 } else { 5.0 };
            assert!((find(&jump) - at).abs() < 1e-13 && count.get() < 150);
            let flat = |t: f64| (t - at).powi(5);
            assert!((find(&flat) - at).abs() < 1e-3);
        }
    }
}
