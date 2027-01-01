// Changed for Rev0, as README.md beside `src` says.
//! Rolling-ball fillets and chamfers.
//!
//! The centre of a ball that rolls along an edge and touches both faces moves
//! on the curve where those faces, offset by the radius, meet. Every point of
//! the fillet follows from a point of that path. A fillet between planes is a
//! cylinder. Any other is a freeform surface through sampled sections, whose
//! poles carry the exact derivatives of the samples.

use crate::ball;
use crate::boolean::{boolean, Op};
use crate::curve::{meet, settle, Curve, Feet, Junction, Sample};
use crate::error::{Error, Result};
use crate::intersect::{between, intersect_where, junction, Near};
use crate::law::Law;
use crate::measure::{gauss, slopes};
use crate::primitive::{face, record, CURVE_TOL};
use crate::scalar::{Real, Var};
use crate::sketch::{direction, extrude, Frame, Side};
use crate::solid::{Coedge, Edge, Face, Solid, SurfaceRecord, Vertex};
use crate::spline::Grid;
use crate::spread;
use crate::stop;
use crate::surface::{u_rate, Kind, Surface, IDENTITY};
use crate::vec3::{add, along, cross, dist, dot, norm, scale, solve3, sub, unit, Bounds, P, V3};
use std::cell::RefCell;
use std::collections::hash_map::Entry;
use std::collections::HashMap;
use std::f64::consts::TAU;
use std::sync::Arc;

mod roll;

/// The cross-section of a blend.
#[derive(Clone, Debug, PartialEq)]
pub enum Shape {
    /// A fillet of this radius.
    Round(Var),
    /// A chamfer that starts at this distance from the edge on both faces.
    Flat(Var),
    /// Between the flat strip from one contact of a fillet of this radius to
    /// the other, at `0`, and that fillet, at `1`.
    Between(Var, Var),
    /// A chamfer that starts at the first distance from the edge on the faces
    /// whose surface has this name, and at the second on the others.
    Uneven([Var; 2], String),
    /// A fillet whose radius changes along each line of edges that continue each
    /// other smoothly. It has these values at shares of the line's length, counted
    /// from the end nearest to a point, and follows a `Law` between them.
    Varying(Vec<(Var, Var)>, P),
}

impl Shape {
    /// The size, or the largest one.
    fn size(&self) -> &Var {
        let larger = |a: &&Var, b: &&Var| a.v.total_cmp(&b.v);
        match self {
            Shape::Round(r) | Shape::Flat(r) | Shape::Between(r, _) => r,
            Shape::Uneven(by, _) => by.iter().max_by(larger).unwrap(),
            Shape::Varying(radii, _) => {
                let radii = radii.iter().map(|x| &x.1);
                radii.max_by(larger).expect("checked before use")
            }
        }
    }
    /// Refuse sizes that make no blend.
    fn check(&self) -> Result<()> {
        let good = |r: &Var| r.v.is_finite() && r.v > 0.0;
        let fine = match self {
            Shape::Uneven(by, _) => by.iter().all(good),
            Shape::Varying(radii, _) => !radii.is_empty() && radii.iter().all(|x| good(&x.1)),
            _ => good(self.size()),
        };
        match fine {
            true => Ok(()),
            false => Err(Error::InvalidInput("a blend needs a positive size")),
        }
    }
    /// The number of design parameters it depends on.
    fn parameters(&self) -> usize {
        let count = |x: &Var| x.d.len();
        match self {
            Shape::Round(r) | Shape::Flat(r) => count(r),
            Shape::Between(r, x) => count(r).max(count(x)),
            Shape::Uneven([a, b], _) => count(a).max(count(b)),
            Shape::Varying(radii, _) => {
                let all = radii.iter().map(|(t, r)| count(t).max(count(r)));
                all.max().unwrap_or(0)
            }
        }
    }
    /// Radius of the one ball that rolls along the whole edge.
    fn ball(&self) -> Option<&Var> {
        match self {
            Shape::Round(r) | Shape::Between(r, _) => Some(r),
            Shape::Flat(_) | Shape::Uneven(..) | Shape::Varying(..) => None,
        }
    }
    /// How far the section bulges towards the ball. `None` for straight.
    fn bulge(&self) -> Option<Var> {
        match self {
            Shape::Round(_) | Shape::Varying(..) => Some(1.0.into()),
            Shape::Between(_, x) if x.v == 0.0 && x.d.iter().all(|d| *d == 0.0) => None,
            Shape::Between(_, x) => Some(x.clone()),
            Shape::Flat(_) | Shape::Uneven(..) => None,
        }
    }
}

/// Edges whose faces meet at a smaller sine than this are smooth.
const SMOOTH: f64 = 1e-3;
/// Degree of a freeform blend.
const DEGREE: usize = 7;

fn plain(p: &V3<Var>) -> P {
    p.clone().map(|v| v.v)
}
fn fixed(p: &P) -> V3<Var> {
    p.map(Var::from)
}
fn with_rates(p: &P, rates: &[P]) -> V3<Var> {
    std::array::from_fn(|i| Var::with_rates(p[i], rates.iter().map(|r| r[i]).collect()))
}
fn rate(v: &Var, k: usize) -> f64 {
    v.d.get(k).copied().unwrap_or(0.0)
}

/// Whether a vector is zero and stays so.
fn still(v: &V3<Var>, size: f64) -> bool {
    let zero = |x: &f64| x.abs() < 1e-12 * size;
    v.iter().all(|x| zero(&x.v) && x.d.iter().all(zero))
}

/// A plane through `origin` with unit normal `z`.
fn plane(origin: V3<Var>, z: V3<Var>) -> Result<Surface<Var>> {
    let n = plain(&z);
    let side = if n[0].abs() < 0.6 {
        [1.0, 0.0, 0.0]
    } else {
        [0.0, 1.0, 0.0]
    };
    let x = direction(&cross(&fixed(&side), &z))?;
    Ok(framed(Kind::Plane, origin, x, z, 0.0.into()))
}

fn framed(kind: Kind, origin: V3<Var>, x: V3<Var>, z: V3<Var>, a: Var) -> Surface<Var> {
    Surface {
        kind,
        origin,
        y: cross(&z, &x),
        x,
        z,
        a,
        b: 0.0.into(),
        c: 0.0.into(),
        span: None,
        cut: 0.0,
        home: 0.0,
        tilt: IDENTITY,
        net: None,
    }
}

impl Solid {
    /// The unit normal of a surface beside a point that moves by its rates.
    fn normal_var(&self, s: usize, q: &V3<Var>, count: usize) -> V3<Var> {
        let record = &self.surfaces[s];
        let at = plain(q);
        let foot = record.shape.project(&at);
        let m = record.shape.motion(foot.u, foot.v);
        let n = record.shape.normal_motion(foot.u, foot.v);
        let flip = dot(&n.n, &foot.normal).signum();
        let d = foot.distance * flip;
        // How the point beside the foot moves with the foot.
        let (a, b) = (along(&m.su, d, &n.nu), along(&m.sv, d, &n.nv));
        let (aa, ab, bb) = (dot(&a, &a), dot(&a, &b), dot(&b, &b));
        let det = aa * bb - ab * ab;
        let mut moved = vec![[0.0; 3]; count];
        let mut turned = vec![[0.0; 3]; count];
        for r in &m.rates {
            for (k, w) in record.source.param(r.param).d.iter().enumerate() {
                moved[k] = along(&moved[k], *w, &r.p);
            }
        }
        for (p, r) in &n.rates {
            for (k, w) in record.source.param(*p).d.iter().enumerate() {
                turned[k] = along(&turned[k], *w, r);
            }
        }
        let rates: Vec<P> = (0..count)
            .map(|k| {
                let dq: P = std::array::from_fn(|i| rate(&q[i], k));
                let left = along(&sub(&dq, &moved[k]), -d, &turned[k]);
                let (f, g) = (dot(&left, &a), dot(&left, &b));
                let (du, dv) = ((f * bb - g * ab) / det, (g * aa - f * ab) / det);
                let dn = along(&along(&turned[k], du, &n.nu), dv, &n.nv);
                scale(&dn, &flip)
            })
            .collect();
        with_rates(&foot.normal, &rates)
    }

    /// The point at which three surfaces keep these signed distances.
    fn common_var(&self, on: [(usize, Var); 3], p: &P, count: usize) -> Result<V3<Var>> {
        let feet = [0, 1, 2].map(|i| self.normal_rate_in(on[i].0, p, count));
        let rates = (0..count)
            .map(|k| {
                let rhs = [0, 1, 2].map(|i| feet[i].1[k] + rate(&on[i].1, k));
                solve3(&[feet[0].0, feet[1].0, feet[2].0], rhs).ok_or(Error::Tangent { at: *p })
            })
            .collect::<Result<Vec<_>>>()?;
        Ok(with_rates(p, &rates))
    }
}

/// The centre of a ball of radius `r` that touches two walls, level with a point of
/// their common edge. The ball grows out of the edge, so it is the right one of several.
/// The walls' distances count positive on the ball's side after multiplying with `side`.
fn grown_ball(walls: [&Surface; 2], side: [f64; 2], edge: &Sample, r: f64) -> Option<P> {
    let foot = |i: usize, c: &P| {
        let q = walls[i].project(c);
        (scale(&q.normal, &side[i]), side[i] * q.distance)
    };
    let solve = |mut c: P, r: f64| -> Option<P> {
        let from = c;
        for _ in 0..30 {
            let [a, b] = [foot(0, &c), foot(1, &c)];
            let level = -dot(&edge.tangent, &sub(&c, &edge.p));
            let step = solve3(&[a.0, b.0, edge.tangent], [r - a.1, r - b.1, level])?;
            c = add(&c, &step);
            if dist(&c, &from) > 0.5 * (r + dist(&c, &edge.p)) {
                return None;
            }
            if norm(&step) < 1e-13 * (r + norm(&c)) {
                return Some(c);
            }
        }
        None
    };
    // How the centre moves while the ball grows.
    let speed = |c: &P| solve3(&[foot(0, c).0, foot(1, c).0, edge.tangent], [1.0, 1.0, 0.0]);
    let (mut c, mut at, mut step) = (edge.p, 0.0, 1e-3 * r);
    while at < r {
        let next = (at + step).min(r);
        let found = speed(&c).and_then(|v| solve(along(&c, next - at, &v), next));
        match found {
            Some(p) => {
                (c, at) = (p, next);
                step *= 1.5;
            }
            None if step < 1e-9 * r => return None,
            None => step *= 0.25,
        }
    }
    Some(c)
}

/// A curve measured by its true length.
struct Path {
    curve: Curve,
    on: [Surface; 2],
    /// Length up to each node.
    marks: Vec<f64>,
}

impl Path {
    fn new(curve: Curve, on: [Surface; 2]) -> Result<Self> {
        let mut out = Path {
            curve,
            on,
            marks: vec![0.0],
        };
        let mut feet = None;
        for i in 1..out.curve.nodes.len() {
            let (a, b) = (out.curve.nodes[i - 1].t, out.curve.nodes[i].t);
            let next = out.marks[i - 1] + out.length_between(a, b, 8, &mut feet)?;
            out.marks.push(next);
        }
        Ok(out)
    }
    /// The length from `a` to `b`, by `count` points. The closest points at the last one
    /// are left in `feet`.
    fn length_between(&self, a: f64, b: f64, count: usize, feet: &mut Feet) -> Result<f64> {
        let half = 0.5 * (b - a);
        let mut sum = 0.0;
        for (x, w) in gauss(count) {
            sum += w * half * self.eval_next(a + half * (1.0 + x), feet)?.speed;
        }
        Ok(sum)
    }
    fn eval_next(&self, t: f64, feet: &mut Feet) -> Result<Sample> {
        self.curve.eval_next(&self.on[0], &self.on[1], t, feet)
    }
    fn eval(&self, t: f64) -> Result<Sample> {
        self.curve.eval(&self.on[0], &self.on[1], t)
    }
    fn length(&self) -> f64 {
        *self.marks.last().unwrap()
    }
    /// The curve parameter at a length, and the point there.
    fn at(&self, s: f64) -> Result<Sample> {
        let total = self.length();
        let s = if self.curve.closed {
            s.rem_euclid(total)
        } else {
            s
        };
        let last = self.marks.len() - 1;
        let i = self.marks.partition_point(|m| *m <= s).clamp(1, last) - 1;
        let (a, b) = (self.curve.nodes[i].t, self.curve.nodes[i + 1].t);
        let share = (s - self.marks[i]) / (self.marks[i + 1] - self.marks[i]);
        let mut t = a + share * (b - a);
        let mut feet = None;
        // The length up to where the last step started. What a short step adds to it takes
        // few points.
        let (mut from, mut length, mut count) = (a, self.marks[i], 8);
        for _ in 0..6 {
            length += self.length_between(from, t, count, &mut feet)?;
            let step = (length - s) / self.eval_next(t, &mut feet)?.speed;
            from = t;
            t -= step;
            if step.abs() < 1e-13 * total {
                break;
            }
            count = if step.abs() < 1e-2 * (b - a) { 3 } else { 8 };
        }
        self.eval_next(t, &mut feet)
    }
    /// The length at which the curve passes nearest to a point.
    fn nearest(&self, p: &P) -> Result<f64> {
        let nodes = &self.curve.nodes;
        let mut best = (f64::INFINITY, 0.0, 0.0);
        for i in 1..nodes.len() {
            for k in 0..=4 {
                let share = k as f64 / 4.0;
                let t = nodes[i - 1].t + share * (nodes[i].t - nodes[i - 1].t);
                let d = dist(&self.eval(t)?.p, p);
                if d < best.0 {
                    let len = self.marks[i] - self.marks[i - 1];
                    best = (d, self.marks[i - 1] + share * len, len);
                }
            }
        }
        let limit = |s: f64| match self.curve.closed {
            true => s,
            false => s.clamp(0.0, self.length()),
        };
        // How far along the curve the point still is. It changes sign where the
        // point is nearest.
        let ahead = |s: f64| -> Result<f64> {
            let x = self.at(s)?;
            Ok(dot(&sub(p, &x.p), &x.tangent))
        };
        let here = ahead(best.1)?;
        let way = here.signum();
        let (mut a, mut b) = ((best.1, here), (best.1, here));
        for k in 1..=4 {
            if b.1 * way <= 0.0 {
                break;
            }
            let s = limit(best.1 + way * 0.25 * k as f64 * best.2);
            (a, b) = (b, (s, ahead(s)?));
        }
        if b.1 * way > 0.0 {
            // An open curve that ends before it.
            return Ok(b.0);
        }
        for _ in 0..60 {
            if (b.0 - a.0).abs() < 1e-13 * self.length() || b.1 == 0.0 {
                break;
            }
            // A secant step, or a halving where that does not help.
            let mut m = b.0 - b.1 * (b.0 - a.0) / (b.1 - a.1);
            let (lo, hi) = (a.0.min(b.0), a.0.max(b.0));
            if !(m > lo && m < hi) {
                m = 0.5 * (lo + hi);
            }
            let next = (m, ahead(m)?);
            if next.1 * b.1 < 0.0 {
                a = b;
            } else {
                a.1 *= 0.5;
            }
            let step = (next.0 - b.0).abs();
            b = next;
            if step < 1e-14 * self.length() {
                break;
            }
        }
        let s = b.0;
        Ok(s)
    }
}

/// The path of a ball's centre through `seed`, along two surfaces and in the
/// direction `way`. It goes on past the box `own` by a few times `wide`, or up to one of
/// the `stops`.
fn rolling_path(
    on: [Surface; 2],
    seed: P,
    way: &P,
    own: Bounds,
    wide: f64,
    closed: bool,
    stops: &[Junction],
) -> Result<Option<Path>> {
    let [a, b] = &on;
    let mut found = None;
    // A line costs nothing to follow, and may meet a wall at a small angle.
    let line = on.iter().all(|s| s.kind == Kind::Plane);
    let pads = [12.0, 3.0, 1.5, 0.75, 0.3, 0.1];
    for pad in &pads[!line as usize..] {
        let mut room = own;
        for p in [own.lo, own.hi, seed] {
            room.include(&p, pad * wide);
        }
        let tol = CURVE_TOL * room.diagonal();
        if let Ok(c) = Curve::trace_between(a, b, seed, &room, tol, stops) {
            if c.closed || !closed {
                found = Some(c);
                break;
            }
        }
    }
    let Some(mut curve) = found else {
        return Ok(None);
    };
    let Some(near) = curve.nearest(a, b, &seed, 1e-6 * wide)? else {
        return Ok(None);
    };
    if dot(&curve.eval(a, b, near.0)?.tangent, way) < 0.0 {
        curve = curve.reversed();
    }
    Path::new(curve, on).map(Some)
}

/// How far the length up to a point of a path grows with each parameter.
struct Sliding {
    /// Whether points keep their share of a closed path.
    closed: bool,
    marks: Vec<f64>,
    /// Growth of the length up to each mark.
    gained: Vec<Vec<f64>>,
    /// Growth per length at Gauss points between the marks.
    density: Vec<Vec<Vec<f64>>>,
}

impl Sliding {
    /// The rates along the path of the point at a length `s`.
    fn at(&self, s: f64) -> Vec<f64> {
        let whole = *self.marks.last().unwrap();
        let even = if self.closed { s / whole } else { 0.0 };
        let all = self.gained.last().unwrap();
        let gained = self.gained_at(s);
        gained.iter().zip(all).map(|(g, a)| even * a - g).collect()
    }

    /// How far the length up to `s` grows.
    fn gained_at(&self, s: f64) -> Vec<f64> {
        let (whole, last) = (*self.marks.last().unwrap(), self.density.len());
        let laps = (s / whole).floor().clamp(-1.0, 1.0);
        // The end of an open path is not the start of another lap.
        let laps = if s == whole { 0.0 } else { laps };
        let rest = s - laps * whole;
        let i = self.marks.partition_point(|m| *m <= rest).clamp(1, last) - 1;
        let half = 0.5 * (self.marks[i + 1] - self.marks[i]);
        let part = 0.5 * (rest - self.marks[i]);
        let rule = gauss(8);
        let mut out = self.gained[i].clone();
        let all = &self.gained[last];
        for (sum, a) in out.iter_mut().zip(all) {
            *sum += laps * a;
        }
        for (x, w) in &rule {
            // The density between its Gauss points, by the polynomial there.
            let x = part * (1.0 + x) / half - 1.0;
            for (j, g) in self.density[i].iter().enumerate() {
                let others = rule.iter().enumerate().filter(|(k, _)| *k != j);
                let share: f64 = others.map(|(_, y)| (x - y.0) / (rule[j].0 - y.0)).product();
                for (sum, g) in out.iter_mut().zip(g) {
                    *sum += part * w * share * g;
                }
            }
        }
        out
    }
}

/// A blend, and surfaces across it at both of its sides.
type Fitted = (Surface<Var>, [Surface<Var>; 2]);

/// The blend across an edge at one place.
struct Section {
    /// Where the blend leaves each face.
    ends: [V3<Var>; 2],
    /// Outward normals of the faces.
    out: [V3<Var>; 2],
    /// Centre and radius of the ball.
    ball: Option<(V3<Var>, Var)>,
    /// Direction from the centre to the middle of the arc, and the one across it. Only
    /// where the arc narrows to a point at an end.
    frame: Option<[V3<Var>; 2]>,
}

/// How the radius of a ball changes along one edge.
struct Growth {
    law: Law,
    /// The place on the path where the edge starts, or where the ball leaves a corner.
    base: f64,
    /// Place in the law there, and its change along the edge.
    from: Var,
    pace: Var,
    sliding: Sliding,
    /// Rates of that place along the path.
    start: Vec<f64>,
    /// How far the path can be followed before the ball gets too small.
    room: (f64, f64),
}

/// Places along a path from which to go on to a place nearby.
struct Nearby([f64; 8]);

impl Nearby {
    /// Each place with its weight in the value at `s`, and in the slope there.
    fn weights(&self, s: f64) -> impl Iterator<Item = (f64, f64, f64)> + '_ {
        (0..8).map(move |i| {
            let others = || (0..8).filter(move |j| *j != i);
            let gap = |j: usize| self.0[i] - self.0[j];
            let part = |skip: usize| -> f64 {
                let rest = others().filter(|j| *j != skip);
                rest.map(|j| (s - self.0[j]) / gap(j)).product()
            };
            let slope = others().map(|j| part(j) / gap(j)).sum();
            (self.0[i], part(i), slope)
        })
    }
}

/// An edge to be blended.
struct Rail<'a> {
    solid: &'a Solid,
    edge: usize,
    /// The surfaces beside it: first that of the face to its left.
    walls: [usize; 2],
    sense: [f64; 2],
    /// Whether a wall is a tube of the ball's radius around an edge that the ball
    /// rolls on. The ball's centre is on the tube and it touches the edge inside.
    tube: [bool; 2],
    /// `1` where the solid sticks out at the edge, else `-1`.
    convex: f64,
    shape: &'a Shape,
    growth: Option<Growth>,
    path: Path,
    /// Where the path ends because the walls are tangent there, at the start and at the
    /// end. The blend narrows to a point.
    pins: [Option<P>; 2],
    /// Parameters that part the walls there. The blend then changes in another way.
    parted: Vec<bool>,
    /// Where the edge itself starts and ends along the path.
    core: (f64, f64),
    closed: bool,
    /// Number of design parameters.
    count: usize,
}

impl<'a> Rail<'a> {
    fn new(solid: &'a Solid, edge: usize, shape: &'a Shape) -> Result<Self> {
        let e = &solid.edges[edge];
        let mut walls = [usize::MAX; 2];
        let mut sense = [0.0; 2];
        for f in &solid.faces {
            for c in f.loops.iter().flatten().filter(|c| c.edge == edge) {
                let side = !c.forward as usize;
                (walls[side], sense[side]) = (f.surface, f.sense);
            }
        }
        let mid = solid.sample(e, 0.5 * (e.range.0 + e.range.1))?;
        let normal = |i: usize| {
            let n = solid.surfaces[walls[i]].shape.project(&mid.p).normal;
            scale(&n, &sense[i])
        };
        let n = [normal(0), normal(1)];
        if norm(&cross(&n[0], &n[1])) < SMOOTH {
            let what = "an edge between smoothly joined faces cannot be blended";
            return Err(Error::Touching { what, at: mid.p });
        }
        let convex = -dot(&cross(&n[0], &mid.tangent), &n[1]).signum();
        let (on, guess) = match shape.ball() {
            Some(r) => {
                let off = |i: usize| {
                    let s = &solid.surfaces[walls[i]].shape;
                    s.offset(&(-sense[i] * convex * r.v))
                };
                let reach = -convex * r.v / (1.0 + dot(&n[0], &n[1]));
                let guess = along(&mid.p, reach, &add(&n[0], &n[1]));
                ([off(0)?, off(1)?], guess)
            }
            None => (walls.map(|s| solid.surfaces[s].shape.clone()), mid.p),
        };
        let (size, count) = (shape.size().v, solid.parameters().max(shape.parameters()));
        if let Shape::Uneven(_, first) = shape {
            let on = walls.map(|s| solid.surfaces[s].name == *first);
            if on[0] == on[1] {
                let what = "a chamfer of two lengths needs one face that is beside each edge";
                return Err(Error::Touching { what, at: mid.p });
            }
        }
        let closed = e.ends.is_none();
        let what = "the blend is too large for its edge";
        let lost = || Error::Touching { what, at: mid.p };
        let direct = settle(&on[0], &on[1], guess, &guess, &mid.tangent);
        let seed = match direct.filter(|p| dist(p, &guess) <= 2.0 * size) {
            Some(p) => p,
            None => {
                let inward = sense.map(|s| -convex * s);
                let shapes = walls.map(|s| &solid.surfaces[s].shape);
                grown_ball(shapes, inward, &mid, size)
                    .filter(|_| shape.ball().is_some())
                    .ok_or_else(lost)?
            }
        };
        let own = solid.edge_bounds(&[vec![Coedge {
            edge,
            forward: true,
        }]]);
        // In a narrow wedge the ball is far from the edge.
        let wide = size.max(0.5 * dist(&seed, &mid.p));
        let mut stops: [Option<Junction>; 2] = [None, None];
        let mut parted = vec![false; count];
        if let (Shape::Round(r), Some(v)) = (shape, e.ends) {
            for (stop, v) in stops.iter_mut().zip(v) {
                let p = solid.vertices[v].p;
                let feet = walls.map(|w| solid.normal_rate_in(w, &p, count));
                let n = [0, 1].map(|i| scale(&feet[i].0, &sense[i]));
                if norm(&cross(&n[0], &n[1])) > 1e-6 || dot(&n[0], &n[1]) < 0.0 {
                    continue;
                }
                let centre = along(&p, -convex * r.v, &n[0]);
                let size = solid.bounds.diagonal();
                *stop = Some(junction(&on[0], &on[1], centre, size)?.ok_or_else(lost)?);
                for (k, parted) in parted.iter_mut().enumerate() {
                    let [a, b] = [0, 1].map(|i| sense[i] * feet[i].1[k]);
                    *parted |= (a - b).abs() > 1e-9 * (1.0 + a.abs());
                }
            }
        }
        let pins = [0, 1].map(|k| stops[k].as_ref().map(|j| j.p));
        let stops: Vec<Junction> = stops.into_iter().flatten().collect();
        let path = rolling_path(on, seed, &mid.tangent, own, wide, closed, &stops)?;
        let path = path.ok_or_else(lost)?;
        if [0, 1]
            .iter()
            .any(|k| pins[*k].is_some() != path.curve.pinned[*k])
        {
            return Err(lost());
        }
        let mut core = (0.0, path.length());
        if let Some(v) = e.ends {
            let [p, q] = v.map(|v| solid.vertices[v].p);
            if pins[0].is_none() {
                core.0 = path.nearest(&p)?;
            }
            if pins[1].is_none() {
                core.1 = path.nearest(&q)?;
            }
            if path.curve.closed && core.1 < core.0 {
                core.1 += path.length();
            }
        }
        Ok(Rail {
            solid,
            edge,
            walls,
            sense,
            tube: [false; 2],
            convex,
            shape,
            growth: None,
            pins,
            parted,
            path,
            core,
            closed,
            count,
        })
    }

    /// The path of a ball on two walls from one place to another, both beside `near`.
    fn between(faces: [&Face; 2], ends: [P; 2], near: &Rail<'a>) -> Result<Self> {
        let solid = near.solid;
        let walls = faces.map(|f| f.surface);
        let sense = faces.map(|f| f.sense);
        let r = near.shape.size().v;
        let off = |i: usize| {
            let s = &solid.surfaces[walls[i]].shape;
            s.offset(&(-sense[i] * near.convex * r))
        };
        let way = unit(&sub(&ends[1], &ends[0]));
        let mut own = Bounds::empty();
        ends.iter().for_each(|p| own.include(p, 0.0));
        let what = "the blend is too large for its edge";
        let lost = Error::Touching { what, at: ends[0] };
        let path =
            rolling_path([off(0)?, off(1)?], ends[0], &way, own, r, false, &[])?.ok_or(lost)?;
        let core = (path.nearest(&ends[0])?, path.nearest(&ends[1])?);
        Ok(Rail {
            walls,
            sense,
            path,
            core,
            growth: None,
            pins: [None; 2],
            parted: vec![],
            closed: false,
            ..*near
        })
    }

    fn out(&self, i: usize, q: &V3<Var>) -> V3<Var> {
        let n = self.solid.normal_var(self.walls[i], q, self.count);
        scale(&n, &self.sense[i].into())
    }

    /// Signed distance of a rolling ball's centre from each wall's surface.
    fn offsets(&self) -> [Var; 2] {
        let Some(r) = self.shape.ball() else {
            return [0.0.into(), 0.0.into()];
        };
        [0, 1].map(|i| match self.tube[i] {
            true => 0.0.into(),
            false => r.clone() * Var::from(-self.sense[i] * self.convex),
        })
    }

    /// How far a blend starts from the edge on a face, if it is straight across.
    fn length_on(&self, side: usize) -> &Var {
        match self.shape {
            Shape::Uneven(by, first) => {
                let name = &self.solid.surfaces[self.walls[side]].name;
                &by[(name != first) as usize]
            }
            shape => shape.size(),
        }
    }

    /// The radius of the ball at a length.
    fn radius(&self, s: f64) -> f64 {
        match &self.growth {
            None => self.shape.size().v,
            Some(g) => {
                let r = g.law.value(g.from.v + g.pace.v * (s - g.base));
                r.max(1e-3 * self.shape.size().v)
            }
        }
    }

    /// `radius`, for a point of the path with these rates.
    fn radius_at(&self, s: f64, x: &Sample, rates: &[P]) -> Var {
        let Some(g) = &self.growth else {
            return self.shape.size().clone();
        };
        // The length from the start of the edge grows as its two ends move
        // apart, and with the part between them.
        let part = [s, g.base].map(|s| g.sliding.gained_at(s));
        let along = (0..self.count).map(|k| {
            let moved = dot(&rates[k], &x.tangent) - g.start[k];
            part[0][k] - part[1][k] + moved
        });
        let far = Var::with_rates(s - g.base, along.collect());
        g.law.eval(&(g.from.clone() + g.pace.clone() * far))
    }

    /// The centre of the ball at a length, and its radius.
    fn ball(&self, s: f64) -> Result<Option<(P, f64)>> {
        let p = self.path.at(s)?;
        if let Some(r) = self.shape.ball() {
            return Ok(Some((p.p, r.v)));
        }
        if self.growth.is_none() {
            return Ok(None);
        }
        let r = self.radius(s);
        Ok(Some((self.ball_beside(&p.p, &p.tangent, r)?, r)))
    }

    /// The centre of a ball that touches both walls, level with a point of the edge.
    fn ball_beside(&self, from: &P, way: &P, r: f64) -> Result<P> {
        let foot = |i: usize, p: &P| {
            let q = self.solid.surfaces[self.walls[i]].shape.project(p);
            let sense = self.sense[i];
            (scale(&q.normal, &sense), sense * q.distance)
        };
        let n = [foot(0, from).0, foot(1, from).0];
        let reach = -self.convex * r / (1.0 + dot(&n[0], &n[1]));
        let mut c = along(from, reach, &add(&n[0], &n[1]));
        let size = self.path.length().max(norm(&c));
        let lost = Error::Touching {
            what: "the blend is too large for its edge",
            at: *from,
        };
        for _ in 0..40 {
            let [a, b] = [foot(0, &c), foot(1, &c)];
            let gap = |d: f64| -self.convex * r - d;
            let level = -dot(way, &sub(&c, from));
            let Some(step) = solve3(&[a.0, b.0, *way], [gap(a.1), gap(b.1), level]) else {
                return Err(lost);
            };
            c = add(&c, &step);
            if norm(&step) < 1e-14 * size {
                return Ok(c);
            }
        }
        let off = [0, 1].map(|i| (foot(i, &c).1 + self.convex * r).abs());
        match off[0].max(off[1]) < 1e-12 * size {
            true => Ok(c),
            false => Err(lost),
        }
    }

    /// `ball_beside`, with its derivatives.
    fn ball_beside_var(&self, from: &V3<Var>, r: &Var) -> Result<V3<Var>> {
        let out = [self.out(0, from), self.out(1, from)];
        let way = direction(&cross(&out[0], &out[1]))?;
        let (p, z) = (plain(from), plain(&way));
        let c = self.ball_beside(&p, &z, r.v)?;
        let feet = self
            .walls
            .map(|w| self.solid.normal_rate_in(w, &c, self.count));
        let w = sub(&c, &p);
        let rates = (0..self.count)
            .map(|k| {
                let grown = |i: usize| -self.sense[i] * self.convex * rate(r, k);
                let moved: P = std::array::from_fn(|i| rate(&from[i], k));
                let turned: P = std::array::from_fn(|i| rate(&way[i], k));
                let level = dot(&z, &moved) - dot(&w, &turned);
                let rhs = [feet[0].1[k] + grown(0), feet[1].1[k] + grown(1), level];
                solve3(&[feet[0].0, feet[1].0, z], rhs).ok_or(Error::Tangent { at: c })
            })
            .collect::<Result<Vec<_>>>()?;
        Ok(with_rates(&c, &rates))
    }

    fn section(&self, s: f64) -> Result<Section> {
        let x = self.path.at(s)?;
        self.section_at(s, &x, &self.sideways(&x)?)
    }

    /// The section whose plane keeps going through a point that moves, and the
    /// direction of the path there.
    fn section_through(&self, s: f64, by: &V3<Var>) -> Result<(Section, V3<Var>)> {
        let x = self.path.at(s)?;
        let still = self.sideways(&x)?;
        // How far the point leaves the plane, when the section slides or not.
        let look = |slide: &[f64]| -> Result<(Section, V3<Var>, Vec<f64>)> {
            let rates: Vec<P> = still
                .iter()
                .zip(slide)
                .map(|(r, w)| along(r, *w, &x.tangent))
                .collect();
            let section = self.section_at(s, &x, &rates)?;
            let way = direction(&cross(&section.out[0], &section.out[1]))?;
            let z = plain(&way);
            let middle = match &section.ball {
                Some((centre, _)) => centre.clone(),
                None => with_rates(&x.p, &rates),
            };
            let gone = sub(&plain(&middle), &plain(by));
            let off = (0..self.count).map(|k| {
                let turned: P = std::array::from_fn(|i| rate(&way[i], k));
                let moved: P = std::array::from_fn(|i| rate(&by[i], k));
                let own: P = std::array::from_fn(|i| rate(&middle[i], k));
                dot(&turned, &gone) + dot(&z, &sub(&own, &moved))
            });
            let off = off.collect();
            Ok((section, way, off))
        };
        let (a, b) = (
            look(&vec![0.0; self.count])?.2,
            look(&vec![1.0; self.count])?.2,
        );
        let slide: Vec<f64> = a.iter().zip(&b).map(|(a, b)| a / (a - b)).collect();
        let (section, way, _) = look(&slide)?;
        Ok((section, way))
    }

    /// Whether a point of the path is close to an end where the walls are tangent. Then
    /// its place along the path, and other places that tell what holds there.
    fn beside_pin(&self, p: &P) -> Result<Option<(f64, Nearby)>> {
        let len = self.path.length();
        let step = 5e-3 * len;
        for (k, pin) in self.pins.iter().enumerate() {
            if pin.is_some_and(|q| dist(&q, p) < 0.99 * step) {
                let (end, way) = [(0.0, 1.0), (len, -1.0)][k];
                let places = std::array::from_fn(|j| end + way * step * (1 + j) as f64);
                return Ok(Some((self.path.nearest(p)?, Nearby(places))));
            }
        }
        Ok(None)
    }

    /// The direction from the ball's centre to the middle of its arc, and the direction
    /// across it. They stay smooth where the arc narrows to a point.
    fn frame(&self, x: &Sample, rates: &[P], out: &[V3<Var>; 2]) -> Result<[V3<Var>; 2]> {
        let middle = direction(&add(&out[0], &out[1]))?;
        let Some((s, near)) = self.beside_pin(&x.p)? else {
            return Ok([middle, direction(&sub(&out[1], &out[0]))?]);
        };
        let still = self.sideways(x)?;
        let mut side = [0.0; 3];
        let mut moved = vec![[0.0; 3]; self.count];
        for (at, w, slope) in near.weights(s) {
            let Some([_, b]) = self.section(at)?.frame else {
                return Err(Error::Inconsistent("a section has no frame"));
            };
            side = along(&side, w, &plain(&b));
            for (k, m) in moved.iter_mut().enumerate() {
                let slid = dot(&sub(&rates[k], &still[k]), &x.tangent);
                let own: P = std::array::from_fn(|i| rate(&b[i], k));
                *m = along(&along(m, w, &own), slope * slid, &plain(&b));
            }
        }
        Ok([middle, with_rates(&side, &moved)])
    }

    /// Rates of a point of the path that moves square to it.
    fn sideways(&self, x: &Sample) -> Result<Vec<P>> {
        if let Some((s, near)) = self.beside_pin(&x.p)? {
            // The walls are nearly parallel. Take the rates from further along.
            let mut out = vec![[0.0; 3]; self.count];
            for (at, w, _) in near.weights(s) {
                let rates = self.sideways(&self.path.at(at)?)?;
                (out.iter_mut().zip(&rates)).for_each(|(o, r)| *o = along(o, w, r));
            }
            return Ok(out);
        }
        let feet = self
            .walls
            .map(|k| self.solid.normal_rate_in(k, &x.p, self.count));
        let shift = self.offsets();
        (0..self.count)
            .map(|k| {
                if self.parted.get(k) == Some(&true) {
                    return Ok([0.0; 3]);
                }
                let rhs = [0, 1].map(|i| feet[i].1[k] + rate(&shift[i], k));
                solve3(&[feet[0].0, feet[1].0, x.tangent], [rhs[0], rhs[1], 0.0])
                    .ok_or(Error::Tangent { at: x.p })
            })
            .collect()
    }

    /// The centre of the ball that rests on all walls at an end of the edge, if two other
    /// blends end there and all other edges stay clear.
    fn resting(&self, end: usize, rails: &[Rail], r: &Var) -> Result<Option<V3<Var>>> {
        let solid = self.solid;
        let Some(ends) = solid.edges[self.edge].ends else {
            return Ok(None);
        };
        let v = ends[end];
        let here = |e: &usize| solid.edges[*e].ends.is_some_and(|w| w.contains(&v));
        let blended = rails.iter().filter(|r| here(&r.edge)).count();
        if blended != 3 || (0..solid.edges.len()).filter(here).count() != 3 {
            return Ok(None);
        }
        let around = solid.faces.iter().filter(|f| {
            let mut all = f.loops.iter().flatten();
            all.any(|c| here(&c.edge))
        });
        let on: Vec<(usize, Var)> = around
            .map(|f| (f.surface, r.clone() * Var::from(-f.sense * self.convex)))
            .collect();
        let Ok(on) = <[(usize, Var); 3]>::try_from(on) else {
            return Ok(None);
        };
        let p = solid.vertices[v].p;
        let what = "the ball does not fit at a corner";
        let lost = || Error::Touching { what, at: p };
        let normals = [0, 1, 2].map(|i| solid.surfaces[on[i].0].shape.project(&p).normal);
        let step = solve3(&normals, [0, 1, 2].map(|i| on[i].1.v)).ok_or_else(lost)?;
        let mut walls = Vec::new();
        for (s, by) in &on {
            walls.push(solid.surfaces[*s].shape.offset(&by.v)?);
        }
        let near = meet([0, 1, 2].map(|i| &walls[i]), add(&p, &step))?;
        if dist(&near, &p) > 3.0 * norm(&step) {
            return Err(lost());
        }
        solid.common_var(on, &near, self.count).map(Some)
    }

    /// How fast the place of the path beside a point moves along the path.
    fn foot_rate(&self, s: f64, to: &V3<Var>) -> Result<Vec<f64>> {
        let x = self.path.at(s)?;
        let w = sub(&plain(to), &x.p);
        let h = 1e-3 * self.path.length();
        // The tangent turns along the path, and at a place as the path moves.
        let mut bend = [0.0; 3];
        let mut turned = vec![[0.0; 3]; self.count];
        for (k, share) in [(-2.0, 1.0), (-1.0, -8.0), (1.0, 8.0), (2.0, -1.0)] {
            let y = self.path.at(s + k * h)?;
            bend = along(&bend, share / (12.0 * h), &y.tangent);
            for (t, moved) in turned.iter_mut().zip(self.sideways(&y)?) {
                *t = along(t, share / (12.0 * h), &moved);
            }
        }
        let still = 1.0 - dot(&w, &bend);
        let own = |k: usize| dot(&std::array::from_fn(|i| rate(&to[i], k)), &x.tangent);
        let gone = turned.iter().enumerate().map(|(k, t)| own(k) + dot(&w, t));
        Ok(gone.map(|d| d / still).collect())
    }

    /// How points at fixed shares of the path's length move along it, relative
    /// to the first one. An open path also stretches evenly, which is left out.
    fn sliding(&self) -> Result<Sliding> {
        let rule = gauss(8);
        let slope = slopes(&rule);
        let mut out = Sliding {
            closed: self.path.curve.closed && self.closed,
            marks: self.path.marks.clone(),
            gained: vec![vec![0.0; self.count]],
            density: vec![],
        };
        for w in self.path.marks.windows(2) {
            let half = 0.5 * (w[1] - w[0]);
            let at = rule
                .iter()
                .map(|(x, _)| self.path.at(w[0] + half * (1.0 + x)))
                .collect::<Result<Vec<_>>>()?;
            let mut sum = out.gained.last().unwrap().clone();
            let mut density = Vec::new();
            for (i, x) in at.iter().enumerate() {
                let mut bend = [0.0; 3];
                for (d, y) in slope[i].iter().zip(&at) {
                    // Relative to this tangent, so that a line has none.
                    bend = along(&bend, d / half, &sub(&y.tangent, &x.tangent));
                }
                let growth: Vec<f64> = if norm(&bend) * self.path.length() > 1e-12 {
                    let rates = self.sideways(x)?;
                    rates.iter().map(|r| -dot(&bend, r)).collect()
                } else {
                    vec![0.0; self.count]
                };
                for (sum, g) in sum.iter_mut().zip(&growth) {
                    *sum += half * rule[i].1 * g;
                }
                density.push(growth);
            }
            out.gained.push(sum);
            out.density.push(density);
        }
        Ok(out)
    }

    /// The section at a length, where the point of the path has these rates.
    fn section_at(&self, s: f64, x: &Sample, rates: &[P]) -> Result<Section> {
        let mut middle = with_rates(&x.p, rates);
        if matches!(self.shape, Shape::Flat(_) | Shape::Uneven(..)) {
            let way = direction(&cross(&self.out(0, &middle), &self.out(1, &middle)))?;
            let ends = [
                self.setback(0, &middle, &way, self.length_on(0))?,
                self.setback(1, &middle, &way, self.length_on(1))?,
            ];
            let out = [0, 1].map(|i| self.out(i, &ends[i]));
            return Ok(Section {
                ends,
                out,
                ball: None,
                frame: None,
            });
        }
        let r = self.radius_at(s, x, rates);
        if self.growth.is_some() {
            middle = self.ball_beside_var(&middle, &r)?;
        }
        let out = [self.out(0, &middle), self.out(1, &middle)];
        let by = r.clone() * Var::from(self.convex);
        let ends = [0, 1].map(|i| add(&middle, &scale(&out[i], &by)));
        let ball = Some((middle, r));
        let frame = match self.pins {
            [None, None] => None,
            _ => Some(self.frame(x, rates, &out)?),
        };
        Ok(Section {
            ends,
            out,
            ball,
            frame,
        })
    }

    /// Where a chamfer starts on a face: at this distance from a point of the
    /// edge, square to the edge.
    fn setback(&self, side: usize, at: &V3<Var>, way: &V3<Var>, d: &Var) -> Result<V3<Var>> {
        let from = plain(at);
        let p = self.set_back(side, &from, &plain(way), d.v)?;
        let (n, rates) = self.solid.normal_rate_in(self.walls[side], &p, self.count);
        let w = sub(&p, &from);
        let rows = [n, plain(way), scale(&w, &(1.0 / d.v))];
        let rates = (0..self.count)
            .map(|k| {
                let moved: P = std::array::from_fn(|i| rate(&at[i], k));
                let turned: P = std::array::from_fn(|i| rate(&way[i], k));
                let level = dot(&rows[1], &moved) - dot(&w, &turned);
                let far = rate(d, k) + dot(&rows[2], &moved);
                solve3(&rows, [rates[k], level, far]).ok_or(Error::Tangent { at: p })
            })
            .collect::<Result<Vec<_>>>()?;
        Ok(with_rates(&p, &rates))
    }

    /// `setback` without derivatives. The edge may run either way.
    fn set_back(&self, side: usize, from: &P, way: &P, d: f64) -> Result<P> {
        let shape = &self.solid.surfaces[self.walls[side]].shape;
        let out = |k: usize| {
            let wall = &self.solid.surfaces[self.walls[k]].shape;
            scale(&wall.project(from).normal, &self.sense[k])
        };
        // Into the face: against the other normal at an edge that sticks out.
        let mine = out(side);
        let across = unit(&cross(&mine, way));
        let sign = -self.convex * dot(&across, &out(1 - side)).signum();
        let mut p = along(from, sign * d, &across);
        for _ in 0..30 {
            let foot = shape.project(&p);
            let w = sub(&p, from);
            let rows = [foot.normal, *way, scale(&w, &(1.0 / norm(&w)))];
            let rhs = [-foot.distance, -dot(way, &w), d - norm(&w)];
            let step = solve3(&rows, rhs).ok_or(Error::Tangent { at: p })?;
            p = add(&p, &step);
            if norm(&step) < 1e-14 * self.path.length().max(norm(&p)) {
                break;
            }
        }
        Ok(p)
    }

    /// A point across the blend, from `0` on the first face to `1`.
    fn across(&self, x: &Section, v: f64) -> V3<Var> {
        let [a, b] = &x.ends;
        let chord = add(a, &scale(&sub(b, a), &v.into()));
        let (Some((c, r)), Some(bulge)) = (&x.ball, self.shape.bulge()) else {
            return chord;
        };
        let [a, b] = &x.out;
        if let Some([middle, side]) = &x.frame {
            let half = dot(b, side).atan2(dot(b, middle));
            let arc = self.on_circle(x, half * Var::from(2.0 * v - 1.0));
            return arc.unwrap_or(chord);
        }
        let cos = dot(a, b);
        let part = sub(b, &scale(a, &cos));
        let sin = dot(&part, &part).sqrt();
        let side = scale(&part, &(Var::from(1.0) / sin.clone()));
        let (s, k) = (sin.atan2(cos) * Var::from(v)).sin_cos();
        let r = r.clone() * Var::from(self.convex);
        let arc = add(c, &scale(&add(&scale(a, &k), &scale(&side, &s)), &r));
        match self.shape {
            Shape::Between(..) => add(&chord, &scale(&sub(&arc, &chord), &bulge)),
            _ => arc,
        }
    }

    /// A point of the ball's circle, by the angle from the middle of its arc.
    fn on_circle(&self, x: &Section, angle: Var) -> Option<V3<Var>> {
        let ((c, r), [middle, side]) = (x.ball.as_ref()?, x.frame.as_ref()?);
        let (s, k) = angle.sin_cos();
        let r = r.clone() * Var::from(self.convex);
        Some(add(
            c,
            &scale(&add(&scale(middle, &k), &scale(side, &s)), &r),
        ))
    }

    /// The point where the blend leaves a face, and its direction there.
    fn contact(&self, side: usize, s: f64) -> Result<P> {
        let out = |p: &P| {
            let q = self.solid.surfaces[self.walls[side]].shape.project(p);
            scale(&q.normal, &self.sense[side])
        };
        match self.ball(s)? {
            Some((c, r)) => Ok(along(&c, self.convex * r, &out(&c))),
            None => {
                let x = self.path.at(s)?;
                self.set_back(side, &x.p, &x.tangent, self.length_on(side).v)
            }
        }
    }

    /// The point across the blend at a length, without its derivatives.
    fn spot(&self, s: f64, v: f64) -> Result<P> {
        Ok(self.spots(s, [v])?[0])
    }

    /// The same at several places across.
    fn spots<const N: usize>(&self, s: f64, across: [f64; N]) -> Result<[P; N]> {
        let (Some((c, r)), Some(bulge)) = (self.ball(s)?, self.shape.bulge()) else {
            let (a, b) = (self.contact(0, s)?, self.contact(1, s)?);
            return Ok(across.map(|v| along(&scale(&a, &(1.0 - v)), v, &b)));
        };
        let [a, b] = [0, 1].map(|i| {
            let n = self.solid.surfaces[self.walls[i]].shape.project(&c).normal;
            scale(&n, &self.sense[i])
        });
        let cos = dot(&a, &b);
        let side = along(&b, -cos, &a);
        let whole = norm(&side).atan2(cos);
        let ends = [&a, &b].map(|n| along(&c, self.convex * r, n));
        Ok(across.map(|v| {
            let turn = v * whole;
            let n = along(&scale(&a, &turn.cos()), turn.sin(), &unit(&side));
            let arc = along(&c, self.convex * r, &n);
            match self.shape {
                Shape::Between(..) => {
                    let chord = along(&scale(&ends[0], &(1.0 - v)), v, &ends[1]);
                    along(&scale(&arc, &bulge.v), 1.0 - bulge.v, &chord)
                }
                _ => arc,
            }
        }))
    }

    /// The length at which the blend meets a wall at a place across, searched near what is
    /// known at the places beside it. Where the wall is almost along the blend, places in
    /// between are found first.
    fn run_out(
        &self,
        wall: &Surface,
        v: f64,
        wide: f64,
        known: &RefCell<Vec<(f64, f64)>>,
        depth: usize,
    ) -> Result<f64> {
        let size = self.solid.bounds.diagonal();
        let beside = || {
            let known = known.borrow();
            let i = known.partition_point(|x| x.0 < v).clamp(1, known.len() - 1);
            (i, known[i - 1], known[i])
        };
        let (i, from, to) = beside();
        let guess = from.1 + (v - from.0) / (to.0 - from.0) * (to.1 - from.1);
        let far = (to.1 - from.1).abs() + 2.0 * (to.0 - from.0) * wide + 1e-3 * size;
        let gap = |s: f64| Ok::<f64, Error>(wall.project(&self.spot(s, v)?).distance);
        let find = || {
            let (mut a, mut b) = (guess, guess + 1e-4 * size);
            let (mut fa, mut fb) = (gap(a)?, gap(b)?);
            for _ in 0..40 {
                let step = fb * (b - a) / (fb - fa);
                // At the limit of rounding a step from two gaps means nothing.
                let settled = fb.abs() < 1e-12 * size && fb.abs() >= 0.5 * fa.abs();
                if !step.is_finite() || fb.abs() < 1e-15 * size || settled {
                    break;
                }
                (a, fa) = (b, fb);
                b -= step;
                self.inside(b)?;
                fb = gap(b)?;
            }
            if fb.abs() > 1e-10 * size || (b - guess).abs() > far {
                let what = "a blend does not end cleanly on the next face";
                let at = self.spot(b, v)?;
                return Err(Error::Touching { what, at });
            }
            Ok(b)
        };
        let found = match find() {
            Err(Error::Touching { .. }) if depth > 0 => {
                let near = if v - from.0 < to.0 - v { from.0 } else { to.0 };
                self.run_out(wall, 0.5 * (v + near), wide, known, depth - 1)?;
                return self.run_out(wall, v, wide, known, depth - 1);
            }
            found => found?,
        };
        if v > from.0 && v < to.0 {
            known.borrow_mut().insert(i, (v, found));
        }
        Ok(found)
    }

    /// Where the blend meets another surface, by the place across the blend.
    /// The curve starts and ends at these lengths.
    fn runs_into(
        &self,
        blend: &Surface,
        wall: &Surface,
        ends: [f64; 2],
        tol: f64,
    ) -> Result<Curve> {
        // Lengths found so far, in order of the place across.
        let known = RefCell::new(vec![(0.0, ends[0]), (1.0, ends[1])]);
        let wide = dist(&self.spot(ends[0], 0.0)?, &self.spot(ends[1], 1.0)?);
        let place = |v: f64| -> Result<P> {
            let s = self.run_out(wall, v, wide, &known, 8)?;
            self.spot(s, v)
        };
        let at = |v: f64| {
            let p = place(v)?;
            let h = if v < 0.5 { 1e-4 } else { -1e-4 };
            Ok((p, unit(&scale(&sub(&place(v + h)?, &p), &h))))
        };
        let spans = [0.0, 0.25, 0.5, 0.75, 1.0];
        let made = Curve::fitted(blend, wall, &at, &spans, false, tol);
        if made.is_ok() || self.shape.bulge().is_some() {
            return made;
        }
        // Where a round wall is almost straight ahead, a chamfer first gets wider and has
        // no single place for each length across. Follow the curve instead.
        let [p, q] = [self.spot(ends[0], 0.0)?, self.spot(ends[1], 1.0)?];
        let mut room = Bounds::empty();
        [p, q].iter().for_each(|x| room.include(x, wide));
        let size = self.solid.bounds.diagonal();
        let whole = Curve::trace(blend, wall, p, &room, tol)?;
        let near = |x: &P| whole.nearest(blend, wall, x, 1e-9 * size);
        let (Some((from, _)), Some((to, _))) = (near(&p)?, near(&q)?) else {
            return made;
        };
        if whole.closed {
            return made;
        }
        let at = |v: f64| {
            let x = whole.eval(blend, wall, from + v * (to - from))?;
            Ok((x.p, scale(&x.tangent, &(to - from).signum())))
        };
        Curve::fitted(blend, wall, &at, &spans, false, tol)
    }

    /// The length nearest to `start` at which a contact point lies on an edge
    /// of the face that it runs along.
    fn reach(&self, side: usize, start: f64, edge: usize) -> Result<f64> {
        let solid = self.solid;
        let e = &solid.edges[edge];
        let wall = self.walls[side];
        let at = self.contact(side, start)?;
        // The surface that crosses the face at that edge.
        let target = match e.on.iter().position(|s| *s == wall) {
            Some(k) => e.on[1 - k],
            None => {
                let n = solid.surfaces[wall].shape.project(&at).normal;
                let level = |s: usize| dot(&solid.surfaces[s].shape.project(&at).normal, &n).abs();
                e.on[(level(e.on[1]) < level(e.on[0])) as usize]
            }
        };
        let within = 1e-8 * solid.bounds.diagonal();
        let found = self.crossing(side, start, target, |p| {
            Ok(solid.nearest_on(e, p, within)?.is_some())
        })?;
        found.ok_or(Error::Touching {
            what: "a blend is larger than the face beside it",
            at,
        })
    }

    /// The length nearest to `start` at which a contact point lies on a
    /// surface, at a place that counts.
    fn crossing(
        &self,
        side: usize,
        start: f64,
        target: usize,
        counts: impl Fn(&P) -> Result<bool>,
    ) -> Result<Option<f64>> {
        let target = &self.solid.surfaces[target].shape;
        self.meets(side, start, target, counts)
    }

    fn meets(
        &self,
        side: usize,
        start: f64,
        target: &Surface,
        counts: impl Fn(&P) -> Result<bool>,
    ) -> Result<Option<f64>> {
        let gap = |s: f64| -> Result<f64> { Ok(target.project(&self.contact(side, s)?).distance) };
        let r = self.shape.size();
        let size = self.solid.bounds.diagonal();
        let limit = |s: f64| match self.path.curve.closed {
            true => s,
            false => s.clamp(0.0, self.path.length()),
        };
        let mut best: Option<f64> = None;
        for way in [1.0, -1.0] {
            let step = 0.125 * r.v;
            let mut last = (start, gap(start)?);
            if last.1 == 0.0 && counts(&self.contact(side, start)?)? {
                return Ok(Some(start));
            }
            let mut far = 0.0;
            for k in 1.. {
                // Slowly longer steps where the end is far away, as on a sharp tip.
                far += step * (1 << (k / 48).min(5)) as f64;
                let s = limit(start + way * far);
                if s == last.0 || far > self.path.length() {
                    break;
                }
                let next = (s, gap(s)?);
                if next.1 * last.1 <= 0.0 {
                    let (mut a, mut b) = (last, next);
                    for _ in 0..60 {
                        if b.1 == 0.0 {
                            break;
                        }
                        // A secant step, or a halving where that does not help.
                        let mut m = b.0 - b.1 * (b.0 - a.0) / (b.1 - a.1);
                        let (lo, hi) = (a.0.min(b.0), a.0.max(b.0));
                        if !(m > lo && m < hi) {
                            m = 0.5 * (lo + hi);
                        }
                        let f = gap(m)?;
                        if f * b.1 < 0.0 {
                            a = b;
                        } else {
                            a.1 *= 0.5;
                        }
                        b = (m, f);
                        if f.abs() < 1e-15 * size || (a.0 - b.0).abs() < 1e-15 * size {
                            break;
                        }
                    }
                    let found = self.contact(side, b.0)?;
                    let nearer = best.is_none_or(|x| (b.0 - start).abs() < (x - start).abs());
                    if nearer && counts(&found)? {
                        best = Some(b.0);
                    }
                    break;
                }
                last = next;
            }
        }
        Ok(best)
    }

    /// Where a contact curve passes a corner that points into its face, and so
    /// misses the edge there, but meets the surface `wall` of the face that
    /// the blend runs into.
    fn past(
        &self,
        side: usize,
        start: f64,
        wall: usize,
        v: usize,
        edge: usize,
    ) -> Result<Option<f64>> {
        let solid = self.solid;
        let e = &solid.edges[edge];
        let corner = solid.vertices[v].p;
        let first = e.ends.is_some_and(|x| x[0] == v);
        let t = if first { e.range.0 } else { e.range.1 };
        let way = scale(
            &solid.sample(e, t)?.tangent,
            &if first { 1.0 } else { -1.0 },
        );
        let tip = solid.surfaces[self.walls[side]].shape.is_tip(&corner);
        self.crossing(side, start, wall, |p| {
            Ok(tip || dot(&unit(&sub(p, &corner)), &way) < -0.5)
        })
    }

    fn inside(&self, s: f64) -> Result<()> {
        let slack = 1e-9 * self.path.length();
        if !self.path.curve.closed && (s < -slack || s > self.path.length() + slack) {
            let what = "a blend is too large to end here";
            let at = self.contact(0, s.clamp(0.0, self.path.length()))?;
            return Err(Error::Touching { what, at });
        }
        Ok(())
    }
}

/// Where the contact curves of two rails cross on the face they share.
fn cross_contacts(a: (&Rail, usize, f64), b: (&Rail, usize, f64)) -> Result<(f64, f64)> {
    let ((ra, ia, mut s), (rb, ib, mut t)) = (a, b);
    let h = 1e-5 * ra.path.length().min(rb.path.length());
    let mut last = f64::INFINITY;
    for _ in 0..40 {
        let (p, q) = (ra.contact(ia, s)?, rb.contact(ib, t)?);
        let u = scale(&sub(&ra.contact(ia, s + h)?, &p), &(1.0 / h));
        let v = scale(&sub(&rb.contact(ib, t + h)?, &q), &(1.0 / h));
        let w = sub(&q, &p);
        let (uu, uv, vv) = (dot(&u, &u), dot(&u, &v), dot(&v, &v));
        let det = uu * vv - uv * uv;
        if det < 1e-9 * uu * vv {
            return Err(Error::Tangent { at: p });
        }
        let ds = (dot(&w, &u) * vv - dot(&w, &v) * uv) / det;
        let dt = (dot(&w, &u) * uv - dot(&w, &v) * uu) / det;
        s += ds;
        t += dt;
        let step = ds.abs().max(dt.abs());
        if step < 1e-14 * ra.path.length() || (step < 1e-11 && step >= 0.5 * last) {
            break;
        }
        last = step;
    }
    ra.inside(s)?;
    rb.inside(t)?;
    let (p, q) = (ra.contact(ia, s)?, rb.contact(ib, t)?);
    if dist(&p, &q) > 1e-9 * ra.path.length().max(norm(&p)) {
        let what = "blends do not meet at a corner";
        return Err(Error::Touching { what, at: p });
    }
    Ok((s, t))
}

/// A surface through a grid of points, `samples[j][i]` at `u_i` and `v_j`.
pub(crate) fn through(grid: Grid, samples: &[Vec<V3<Var>>]) -> Surface<Var> {
    let mu = grid.fit(0);
    through_along(grid, &mu, samples)
}

/// `through`, where the poles along `u` are known already for values at the nodes.
fn through_along(grid: Grid, mu: &[Vec<f64>], samples: &[Vec<V3<Var>>]) -> Surface<Var> {
    let mv = grid.fit(1);
    let mix = |weights: &[f64], points: &mut dyn Iterator<Item = &V3<Var>>| -> V3<Var> {
        let mut sum: V3<Var> = std::array::from_fn(|_| 0.0.into());
        for (w, p) in weights.iter().zip(points) {
            for k in 0..3 {
                sum[k].v += w * p[k].v;
                if sum[k].d.len() < p[k].d.len() {
                    sum[k].d.resize(p[k].d.len(), 0.0);
                }
                for (s, d) in sum[k].d.iter_mut().zip(&p[k].d) {
                    *s += w * d;
                }
            }
        }
        sum
    };
    let rows: Vec<Vec<V3<Var>>> = samples
        .iter()
        .map(|row| mu.iter().map(|w| mix(w, &mut row.iter())).collect())
        .collect();
    let mut poles = Vec::new();
    for j in 0..grid.count(1) {
        for i in 0..grid.count(0) {
            let (w, i) = (&mv[j % mv.len()], i % mu.len());
            poles.push(mix(w, &mut rows.iter().map(|r| &r[i])));
        }
    }
    Surface::spline(Arc::new(grid), poles)
}

/// The surfaces that belong to one rail.
struct Made {
    blend: SurfaceRecord,
    /// Across each contact curve, square to the face.
    fences: [SurfaceRecord; 2],
    bounds: Bounds,
    /// `1` if the blend's normal points out of the solid.
    sense: f64,
}

impl Rail<'_> {
    /// Surfaces for the stretch from `lo` to `hi`.
    fn surfaces(&self, lo: f64, hi: f64) -> Result<Made> {
        let size = self.shape.size().v;
        let middle = self.section(0.5 * (lo + hi))?;
        let mut bounds = Bounds::empty();
        let steps = 24;
        for i in 0..=steps {
            let x = self.section(lo + (hi - lo) * i as f64 / steps as f64)?;
            let pad = 0.02 * size + 0.02 * (hi - lo) / steps as f64;
            for v in 0..=8 {
                bounds.include(&plain(&self.across(&x, v as f64 / 8.0)), pad);
            }
        }
        let [a, b] = &middle.out;
        let way = direction(&cross(a, b))?;
        let pinned = self.pins.iter().any(Option::is_some);
        let (blend, fences) = if pinned {
            self.freeform(lo, hi, size)?
        } else if let Some(made) = self.turned(&middle)? {
            made
        } else if self.straight(&way) && self.plain() {
            let fences = [0, 1].map(|i| {
                let z = cross(&middle.out[i], &way);
                framed(
                    Kind::Plane,
                    middle.ends[i].clone(),
                    way.clone(),
                    z,
                    0.0.into(),
                )
            });
            let blend = match (self.shape, &middle.ball) {
                (Shape::Round(r), Some((c, _))) => {
                    framed(Kind::Cylinder, c.clone(), a.clone(), way, r.clone())
                }
                _ => {
                    let x = direction(&sub(&middle.ends[1], &middle.ends[0]))?;
                    let z = cross(&x, &way);
                    framed(Kind::Plane, middle.ends[0].clone(), x, z, 0.0.into())
                }
            };
            // An arc lies in the triangle of its ends and the point where
            // their tangents meet.
            let mut tight = Bounds::empty();
            for s in [lo, hi] {
                let x = self.section(s)?;
                let ends = [0, 1].map(|i| plain(&x.ends[i]));
                ends.iter().for_each(|p| tight.include(p, 1e-6 * size));
                if let (Shape::Round(_), Some((c, _))) = (self.shape, &x.ball) {
                    let arms = [0, 1].map(|i| sub(&ends[i], &plain(c)));
                    let share = 1.0 / (1.0 + dot(&unit(&arms[0]), &unit(&arms[1])));
                    let tip = along(&plain(c), share, &add(&arms[0], &arms[1]));
                    tight.include(&tip, 1e-6 * size);
                }
            }
            bounds = tight;
            (blend, fences)
        } else {
            self.freeform(lo, hi, size)?
        };
        let centre = plain(&self.across(&middle, 0.5));
        let outward = {
            let [a, b] = &middle.out;
            add(&plain(a), &plain(b))
        };
        let blend = record("", "", blend);
        let normal = blend.shape.project(&centre).normal;
        Ok(Made {
            blend,
            fences: fences.map(|f| record("", "", f)),
            bounds,
            sense: dot(&normal, &outward).signum(),
        })
    }

    /// A point of a flat wall, and its normal out of the solid.
    fn wall_plane(&self, side: usize) -> (P, P) {
        let s = &self.solid.surfaces[self.walls[side]].shape;
        (s.origin, scale(&s.z, &self.sense[side]))
    }

    /// Whether a point lies between the edge and the blend, in what the blend takes off
    /// or fills in.
    fn covers(&self, p: &P) -> Result<bool> {
        let s = self.path.nearest(p)?;
        if !self.closed && (s <= self.core.0 || s >= self.core.1) {
            return Ok(false);
        }
        let near = 1e-7 * self.solid.bounds.diagonal();
        // On the inner side of both walls, seen from the edge.
        for side in 0..2 {
            let q = self.solid.surfaces[self.walls[side]].shape.project(p);
            if self.convex * self.sense[side] * q.distance > near {
                return Ok(false);
            }
        }
        let x = self.path.at(s)?;
        let [a, b] = [self.contact(0, s)?, self.contact(1, s)?];
        let chord = unit(&cross(&sub(&b, &a), &x.tangent));
        let touch = [a, b];
        let [m, n] = [0, 1].map(|side| {
            let q = self.solid.surfaces[self.walls[side]]
                .shape
                .project(&touch[side]);
            scale(&q.normal, &(self.convex * self.sense[side]))
        });
        let to_edge = dot(&add(&m, &n), &chord).signum();
        let beyond = to_edge * dot(&sub(p, &a), &chord);
        Ok(match self.shape {
            // Past the chord there is only what is outside the ball.
            Shape::Round(_) | Shape::Varying(..) => {
                let outside = |(c, r): (P, f64)| dist(p, &c) > r + near;
                beyond > near && self.ball(s)?.is_some_and(outside)
            }
            _ => beyond > near,
        })
    }

    /// What lies between a straight edge and its blend, as a solid that goes past both
    /// ends of the edge by `longer` times its width.
    fn bar(&self, feature: &str, longer: f64) -> Result<Option<Solid>> {
        let round = match self.shape {
            Shape::Round(_) => true,
            Shape::Flat(_) | Shape::Uneven(..) => false,
            _ => return Ok(None),
        };
        let x = self.section(0.5 * (self.core.0 + self.core.1))?;
        let [a, b] = &x.out;
        let way = direction(&cross(a, b))?;
        // From the first contact along its face to the edge.
        let u = direction(&cross(&way, a))?;
        let across = sub(&x.ends[1], &x.ends[0]);
        let t = dot(&across, b) / dot(&u, b);
        let v = cross(&way, &u);
        let place = |p: &V3<Var>| {
            let d = sub(p, &x.ends[0]);
            [dot(&d, &u), dot(&d, &v)]
        };
        let zero = || Var::from(0.0);
        let far = place(&x.ends[1]);
        let width = t.v.abs().max(norm(&plain(&across)));
        let arc = match (&x.ball, round) {
            (Some((c, _)), true) => {
                let c = place(c);
                let turn = (far[0].v - c[0].v) * -c[1].v + (far[1].v - c[1].v) * c[0].v;
                Some((c, turn > 0.0))
            }
            _ => None,
        };
        let ring = vec![
            Side::line([zero(), zero()]),
            Side::line([t, zero()]),
            Side {
                arc,
                ..Side::line(far)
            },
        ];
        let half = 0.5 * (self.core.1 - self.core.0) + longer * width;
        let frame = Frame {
            origin: add(&x.ends[0], &scale(&way, &(-half).into())),
            x: u,
            y: v,
        };
        let length = scale(&way, &(2.0 * half).into());
        Ok(Some(extrude(feature, &frame, &[ring], &length)?))
    }

    /// Whether the section is an arc or a line, rather than something between.
    fn plain(&self) -> bool {
        let level = !matches!(self.shape, Shape::Between(..) | Shape::Varying(..));
        level || self.shape.bulge().is_none()
    }

    /// Whether both walls run straight along a direction, whatever the design
    /// parameters.
    fn straight(&self, way: &V3<Var>) -> bool {
        self.walls.iter().all(|w| {
            let s = &self.solid.surfaces[*w].source;
            match s.kind {
                Kind::Plane => true,
                Kind::Cylinder => still(&cross(&s.z, way), 1.0),
                _ => false,
            }
        })
    }

    /// The line around which both walls are turned, whatever the design
    /// parameters: a point, a direction square to it, and its own.
    fn axis(&self) -> Option<[V3<Var>; 3]> {
        let walls = self.walls.map(|w| &self.solid.surfaces[w].source);
        roll::turning_axis(walls, self.solid.bounds.diagonal())
    }

    /// Surfaces for a blend between walls turned around one axis.
    fn turned(&self, x: &Section) -> Result<Option<Fitted>> {
        let Some([origin, side, z]) = self.axis().filter(|_| self.plain()) else {
            return Ok(None);
        };
        // Distance from the axis, and height along it.
        let place = |p: &V3<Var>| {
            let w = sub(p, &origin);
            let h = dot(&w, &z);
            let across = sub(&w, &scale(&z, &h));
            (dot(&across, &across).sqrt(), h)
        };
        let around = |kind, height: Var, a: Var, b: Var| Surface {
            b,
            ..framed(
                kind,
                add(&origin, &scale(&z, &height)),
                side.clone(),
                z.clone(),
                a,
            )
        };
        let ends = [0, 1].map(|i| place(&x.ends[i]));
        let blend = match (self.shape, &x.ball) {
            (Shape::Round(r), Some((c, _))) => {
                let (far, height) = place(c);
                // A tube that reaches over the axis would cover it twice.
                if far.v < 1.05 * r.v {
                    return Ok(None);
                }
                around(Kind::Torus, height, far, r.clone())
            }
            _ => {
                let [(a, h), (b, k)] = ends.clone();
                let (out, up) = (b - a.clone(), k - h.clone());
                if up.v.abs() < 1e-3 * out.v.abs() || out.v.abs() < 1e-3 * up.v.abs() {
                    return Ok(None);
                }
                let flip = Var::from(up.v.signum());
                let angle = (out * flip.clone()).atan2(up * flip);
                around(Kind::Cone, h, a, angle)
            }
        };
        let fences = [0, 1].map(|i| {
            let (far, height) = ends[i].clone();
            if dot(&x.out[i], &z).v.abs() > 0.7 {
                around(Kind::Cylinder, height, far, 0.0.into())
            } else {
                around(Kind::Plane, height, 0.0.into(), 0.0.into())
            }
        });
        Ok(Some((blend, fences)))
    }

    fn freeform(&self, lo: f64, hi: f64, size: f64) -> Result<Fitted> {
        // Go on a little past the ends, where the path allows it.
        let (from, to) = if self.closed {
            (0.0, self.path.length())
        } else {
            let spare = 0.5 * size;
            if self.path.curve.closed {
                (lo - spare, hi + spare)
            } else {
                ((lo - spare).max(0.0), (hi + spare).min(self.path.length()))
            }
        };
        let (from, to) = match &self.growth {
            None => (from, to),
            Some(g) if g.room.0 < lo && g.room.1 > hi => (from.max(g.room.0), to.min(g.room.1)),
            Some(_) => {
                let what = "the radius of a blend gets too small at its end";
                let at = self.contact(0, 0.5 * (lo + hi))?;
                return Err(Error::Touching { what, at });
            }
        };
        let widest = {
            let mut angle: f64 = 0.0;
            for k in 0..=8 {
                let x = self.section(from + (to - from) * k as f64 / 8.0)?;
                let [a, b] = [0, 1].map(|i| plain(&x.out[i]));
                angle = angle.max(norm(&cross(&a, &b)).atan2(dot(&a, &b)));
            }
            angle
        };
        let (rise, tall) = match self.shape.bulge() {
            Some(_) => (DEGREE, DEGREE + (widest / 0.35).ceil() as usize),
            None => (1, 2),
        };
        // Where the arc narrows to a point, a wider one keeps the surface smooth.
        let pinned = self.pins.iter().any(Option::is_some);
        let wide = 0.5 * widest + 0.25;
        let tall = tall + if pinned { 2 } else { 0 };
        let place = |x: &Section, v: f64| {
            let past = self.on_circle(x, ((2.0 * v - 1.0) * wide).into());
            past.unwrap_or_else(|| self.across(x, v))
        };
        let turn = if self.closed { TAU } else { 1.0 };
        let at = |u: f64| from + (to - from) * u / turn;
        let whole = self.solid.bounds.diagonal();
        let kinks = self.kinks(from, to)?;
        let mut knots = vec![(0.0, 1)];
        for (s, repeats) in kinks.into_iter().chain([(to, 1)]) {
            let (a, b) = (knots.last().unwrap().0, turn * (s - from) / (to - from));
            let parts = ((b - a) / turn * if self.closed { 16.0 } else { 4.0 }).ceil();
            for k in 1..parts as usize {
                knots.push((a + (b - a) * k as f64 / parts, 1));
            }
            knots.push((b, repeats));
        }
        // Points of the surface keep their share of its length, so that their
        // rates are those of the surface that is made for other parameters.
        let sliding = match self.count {
            0 => None,
            _ => Some(self.sliding()?),
        };
        let slid = |s: f64| -> Result<Section> {
            let x = self.path.at(s)?;
            let mut rates = self.sideways(&x)?;
            let by = sliding.iter().flat_map(|sliding| sliding.at(s));
            for (r, by) in rates.iter_mut().zip(by) {
                *r = along(r, by, &x.tangent);
            }
            self.section_at(s, &x, &rates)
        };
        // What is known already at a place, by the bits of its number.
        let mut known: HashMap<u64, Section> = HashMap::new();
        let mut spots: HashMap<u64, [P; 4]> = HashMap::new();
        loop {
            let grid = Grid::along(DEGREE, &knots, self.closed, [rise, tall]);
            let nodes = grid.nodes(0);
            for u in &nodes {
                stop::check()?;
                if let Entry::Vacant(e) = known.entry(u.to_bits()) {
                    e.insert(slid(at(*u))?);
                }
            }
            let sections: Vec<&Section> = nodes.iter().map(|u| &known[&u.to_bits()]).collect();
            let samples: Vec<Vec<V3<Var>>> = grid
                .nodes(1)
                .iter()
                .map(|v| sections.iter().map(|x| place(x, *v)).collect())
                .collect();
            let poles = grid.fit(0);
            let blend = through_along(grid, &poles, &samples);
            // Compare with the true shape between the samples.
            let net = blend.net.as_ref().unwrap();
            let point = |u: f64, v: f64| {
                let add =
                    |sum: P, (i, w): (usize, [f64; 3])| along(&sum, w[0], &plain(&net.poles[i]));
                net.grid.weights(u, v).into_iter().fold([0.0; 3], add)
            };
            // Rates need directions to be right as well, and those are less exact.
            let near = if self.count > 0 { 1e-12 } else { 1e-11 };
            let mut next = vec![knots[0]];
            let mut worst: f64 = 0.0;
            for w in knots.windows(2) {
                let (a, b) = (w[0].0, w[1].0);
                let mut off: f64 = 0.0;
                for share in [0.23, 0.5, 0.77] {
                    let u = a + share * (b - a);
                    let across = [0.0, 0.31, 0.77, 1.0];
                    let spots = match spots.entry(u.to_bits()) {
                        Entry::Occupied(e) => *e.get(),
                        Entry::Vacant(e) => {
                            let own = if pinned {
                                let x = self.section(at(u))?;
                                across.map(|v| plain(&place(&x, v)))
                            } else {
                                self.spots(at(u), across)?
                            };
                            *e.insert(own)
                        }
                    };
                    for (p, v) in spots.iter().zip(across) {
                        off = off.max(dist(p, &point(u, v)));
                    }
                }
                if off > near * whole {
                    next.push((0.5 * (a + b), 1));
                }
                next.push(w[1]);
                worst = worst.max(off);
            }
            let enough = next.len() > 400 && worst < 1e-9 * whole;
            if next.len() > knots.len() && !enough {
                if next.len() > 1500 {
                    let what = "a blend bends too sharply";
                    let at = self.contact(0, 0.5 * (lo + hi))?;
                    return Err(Error::Touching { what, at });
                }
                knots = next;
                continue;
            }
            let fence = |i: usize| {
                let grid = Grid::along(DEGREE, &knots, self.closed, [1, 2]);
                let row = |way: f64| {
                    let by = Var::from(way * size);
                    let point = |x: &&Section| add(&x.ends[i], &scale(&x.out[i], &by));
                    sections.iter().map(point).collect::<Vec<_>>()
                };
                through_along(grid, &poles, &[row(-1.0), row(1.0)])
            };
            return Ok((blend, [fence(0), fence(1)]));
        }
    }

    /// Where the path crosses knots of a freeform wall, with the repeats that
    /// the knots of the blend need there.
    fn kinks(&self, from: f64, to: f64) -> Result<Vec<(f64, usize)>> {
        let mut out: Vec<(f64, usize)> = Vec::new();
        if let Some(g) = &self.growth {
            // Rates have one derivative less than the law.
            let at = |t: f64| g.base + (t - g.from.v) / g.pace.v;
            out.extend(g.law.joints().map(|t| (at(t), DEGREE - 1)));
        }
        for w in self.walls {
            let shape = &self.solid.surfaces[w].shape;
            let Some(net) = &shape.net else { continue };
            for k in 0..2 {
                let period = (k == 0).then(|| shape.period()).flatten();
                for (knot, smooth) in net.grid.kinks(k) {
                    let past = |s: f64| -> Result<f64> {
                        let foot = shape.project(&self.path.at(s)?.p);
                        let t = [foot.u, foot.v][k] - knot;
                        Ok(period.map_or(t, |p| t - p * (t / p).round()))
                    };
                    let steps = 64;
                    let at = |i: usize| from + (to - from) * i as f64 / steps as f64;
                    let mut last = past(at(0))?;
                    for i in 1..=steps {
                        let next = past(at(i))?;
                        let jump = period.is_some_and(|p| (next - last).abs() > 0.5 * p);
                        if (next > 0.0) != (last > 0.0) && !jump {
                            let (mut a, mut b) = (at(i - 1), at(i));
                            for _ in 0..45 {
                                let m = 0.5 * (a + b);
                                if (past(m)? > 0.0) == (last > 0.0) {
                                    a = m;
                                } else {
                                    b = m;
                                }
                            }
                            out.push((0.5 * (a + b), (DEGREE + 1 - smooth).min(DEGREE)));
                        }
                        last = next;
                    }
                }
            }
        }
        out.sort_by(|a, b| a.0.total_cmp(&b.0));
        let slack = 1e-6 * (to - from);
        out.retain(|x| x.0 > from + slack && x.0 < to - slack);
        out.dedup_by(|b, a| {
            let same = b.0 - a.0 < slack;
            if same {
                a.1 = a.1.max(b.1);
            }
            same
        });
        Ok(out)
    }
}

/// A place where a loop passes a vertex, coming in on one edge and leaving on
/// another.
#[derive(Clone, Copy)]
struct Corner {
    face: usize,
    ring: usize,
    index: usize,
    came: Coedge,
    goes: Coedge,
}

/// A place where the ball touches three walls or more at a corner where many meet.
struct Knot {
    /// Its walls, in order around the corner, as places in the list of corners.
    walls: Vec<usize>,
    /// The blend between each wall and the next one, with the end there.
    sides: Vec<(usize, usize)>,
    /// Where two blends meet on each wall: the one that a walk around the wall comes
    /// along, then the one that it goes on with.
    tips: Vec<[Tip; 2]>,
}

impl Knot {
    fn here(&self) -> Vec<(usize, usize)> {
        self.sides.clone()
    }

    /// The blends between places of the ball that a walk around wall `i` passes, with the
    /// side that this wall is on. The first `edges` blends are those along edges.
    fn links(knots: &[Knot], edges: usize, i: usize) -> Vec<(usize, usize)> {
        let mut out = Vec::new();
        let on = |k: &Knot| k.walls.iter().position(|w| *w == i).map(|p| k.tips[p]);
        let mut now = knots.iter().filter_map(on).find(|t| t[0].0 < edges);
        while let Some([_, (rail, side, end)]) = now.filter(|t| t[1].0 >= edges) {
            out.push((rail, side));
            let next = |t: &[Tip; 2]| t[0] == (rail, side, 1 - end);
            now = knots.iter().filter_map(on).find(next);
        }
        out
    }

    /// The places of the ball at a vertex, and the rails between them. A ball that touches
    /// three of the walls belongs there if it does not cut into the others. There are two
    /// places less than walls, but some can be the same.
    fn all<'a>(
        solid: &'a Solid,
        v: usize,
        around: &[Corner],
        tip: &dyn Fn(&Coedge, bool) -> Option<Tip>,
        rails: &mut Vec<Rail<'a>>,
        lengths: &mut HashMap<Tip, f64>,
    ) -> Result<Vec<Knot>> {
        let n = around.len();
        let at = solid.vertices[v].p;
        let size = solid.bounds.diagonal();
        let mut order = vec![0];
        while order.len() < n {
            let last = around[order[order.len() - 1]].goes.edge;
            let next = (0..n).find(|k| around[*k].came.edge == last && !order.contains(k));
            let Some(next) = next else {
                return refuse("faces meet at a corner more than once", at);
            };
            order.push(next);
        }
        let shape = rails[0].shape;
        // The two blends on wall `i`, coming and going.
        let old = |i: usize| -> [Tip; 2] {
            let c = &around[i];
            [tip(&c.came, true).unwrap(), tip(&c.goes, false).unwrap()]
        };
        let Shape::Round(r) = shape else {
            if matches!(shape, Shape::Varying(..)) {
                let what = "blends whose radius varies cannot meet where more than three edges do";
                return refuse(what, at);
            }
            let tips: Vec<[Tip; 2]> = order.iter().map(|i| old(*i)).collect();
            return Ok(vec![Knot {
                sides: tips.iter().map(|t| (t[1].0, t[1].2)).collect(),
                walls: order,
                tips,
            }]);
        };
        // From here on a wall is its place in this order.
        let faces: Vec<&Face> = order
            .iter()
            .map(|i| &solid.faces[around[*i].face])
            .collect();
        let convex = rails[old(0)[0].0].convex;
        let by = |f: &Face| -f.sense * convex * r.v;
        let shapes: Vec<Surface> = (faces.iter())
            .map(|f| solid.surfaces[f.surface].shape.offset(&by(f)))
            .collect::<Result<_>>()?;
        let normals: Vec<P> = faces.iter().map(|f| solid.outward(f, &at)).collect();
        let mut found: Vec<(P, Vec<usize>)> = Vec::new();
        for (i, j, k) in
            (0..n).flat_map(|i| (i + 1..n).flat_map(move |j| (j + 1..n).map(move |k| (i, j, k))))
        {
            let three = [i, j, k];
            let Some(step) = solve3(&three.map(|w| normals[w]), [-convex * r.v; 3]) else {
                continue;
            };
            let Ok(c) = meet(three.map(|w| &shapes[w]), add(&at, &step)) else {
                continue;
            };
            // How far the ball is from each wall.
            let gap = |w: usize| -convex * faces[w].sense * (shapes[w].project(&c).distance);
            let gaps: Vec<f64> = (0..n).map(gap).collect();
            if gaps.iter().any(|g| *g < -1e-9 * size) {
                continue;
            }
            if gaps.iter().any(|g| *g > 1e-9 * size && *g < 1e-6 * size) {
                return refuse("a ball almost touches a further wall at a corner", at);
            }
            let walls: Vec<usize> = (0..n).filter(|w| gaps[*w] <= 1e-9 * size).collect();
            if !found.iter().any(|(_, w)| *w == walls) {
                found.push((c, walls));
            }
        }
        if found.iter().map(|(_, w)| w.len() - 2).sum::<usize>() != n - 2 {
            return refuse("the blends at a corner do not close", at);
        }
        let mut knots: Vec<Knot> = Vec::new();
        for (_, walls) in &found {
            let none = (usize::MAX, 0);
            knots.push(Knot {
                sides: vec![none; walls.len()],
                walls: walls.clone(),
                tips: vec![[(usize::MAX, 0, 0); 2]; walls.len()],
            });
        }
        for a in 0..found.len() {
            let count = found[a].1.len();
            for k in 0..count {
                let next = (k + 1) % count;
                let [i, j] = [k, next].map(|k| found[a].1[k]);
                if j == (i + 1) % n {
                    // An edge of the solid ends here.
                    let [t, u] = [old(order[i])[1], old(order[j])[0]];
                    knots[a].sides[k] = (t.0, t.2);
                    knots[a].tips[k][1] = t;
                    knots[a].tips[next][0] = u;
                    let s = rails[t.0].path.nearest(&found[a].0)?;
                    lengths.insert(t, s);
                    lengths.insert(u, s);
                    continue;
                }
                let place = |w: &Vec<usize>, x: usize| w.iter().position(|y| *y == x);
                let other = (0..found.len()).find(|&b| {
                    b != a && place(&found[b].1, i).is_some() && place(&found[b].1, j).is_some()
                });
                let Some(b) = other else {
                    return refuse("the blends at a corner do not close", at);
                };
                if b < a {
                    continue;
                }
                let rail = rails.len();
                let ends = [found[a].0, found[b].0];
                let new = Rail::between([faces[i], faces[j]], ends, &rails[old(0)[0].0])?;
                for (end, s) in [new.core.0, new.core.1].into_iter().enumerate() {
                    lengths.insert((rail, 0, end), s);
                    lengths.insert((rail, 1, end), s);
                }
                rails.push(new);
                knots[a].sides[k] = (rail, 0);
                knots[a].tips[k][1] = (rail, 0, 0);
                knots[a].tips[next][0] = (rail, 1, 0);
                let [p, q] = [j, i].map(|w| place(&found[b].1, w).unwrap());
                if q != (p + 1) % found[b].1.len() {
                    return refuse("the blends at a corner do not close", at);
                }
                knots[b].sides[p] = (rail, 1);
                knots[b].tips[p][1] = (rail, 1, 1);
                knots[b].tips[q][0] = (rail, 0, 1);
            }
        }
        for k in &mut knots {
            k.walls.iter_mut().for_each(|w| *w = order[*w]);
        }
        Ok(knots)
    }
}

/// An edge between a rail's two contact curves, by its end vertices.
#[derive(Clone, Copy)]
struct Cap {
    edge: usize,
    from: usize,
    to: usize,
}

impl Cap {
    fn walk(&self, from: usize) -> Coedge {
        Coedge {
            edge: self.edge,
            forward: self.from == from,
        }
    }
}

/// One end of a rail: its index, the face's side, and `0` or `1`.
type Tip = (usize, usize, usize);

/// The result of blending some edges, with where the others went.
struct Stage {
    solid: Solid,
    kept: Vec<Option<usize>>,
    /// Edges made where a blend runs out on a face, by the old vertex.
    caps: Vec<(usize, usize)>,
}

fn refuse<T>(what: &'static str, at: P) -> Result<T> {
    Err(Error::Touching { what, at })
}

/// An arc on a cylinder whose radius is that of the ball. The ball stands still
/// there and only turns, so the blend is a part of the ball.
struct Pivot {
    edge: usize,
    /// The flat face, and the cylinder.
    flat: usize,
    pipe: usize,
    /// The blended edges that come before and after it, with the end there.
    beside: [(usize, usize); 2],
}

impl Solid {
    fn pivot(&self, edge: usize, edges: &[usize], shape: &Shape) -> Result<Option<Pivot>> {
        let (Shape::Round(r), Some(ends)) = (shape, self.edges[edge].ends) else {
            return Ok(None);
        };
        let kind = |s: usize| self.surfaces[s].source.kind;
        let between = self.edges[edge].between;
        let (flat, pipe) = match between.map(kind) {
            [Kind::Plane, Kind::Cylinder] => (between[0], between[1]),
            [Kind::Cylinder, Kind::Plane] => (between[1], between[0]),
            _ => return Ok(None),
        };
        let [a, b] = [flat, pipe].map(|s| &self.surfaces[s].source);
        let left = b.a.clone() - r.clone();
        let same = |x: &Var| x.v.abs() < 1e-12 * r.v && x.d.iter().all(|d| d.abs() < 1e-12);
        let level = still(&cross(&a.z, &b.z), 1.0);
        // The ball must be on the axis, not on the far side of the wall.
        let sense = |s: usize| self.faces.iter().find(|f| f.surface == s).map(|f| f.sense);
        let within = self.sticks_out(edge)? == (sense(pipe) == Some(1.0));
        if !same(&left) || !level || !within {
            return Ok(None);
        }
        let next = |v: usize| {
            let mut found = edges.iter().enumerate().filter(|(_, e)| **e != edge);
            found.find_map(|(i, e)| {
                let k = self.edges[*e].ends?.iter().position(|w| *w == v)?;
                Some((i, k))
            })
        };
        Ok(match ends.map(next) {
            [Some(p), Some(q)] if p.0 != q.0 => Some(Pivot {
                edge,
                flat,
                pipe,
                beside: [p, q],
            }),
            _ => None,
        })
    }
}

/// Work out how the radius changes along each rail, if it does.
fn vary(solid: &Solid, rails: &mut [Rail]) -> Result<()> {
    let Some((Shape::Varying(radii, start), count)) = rails.first().map(|r| (r.shape, r.count))
    else {
        return Ok(());
    };
    // Follow each line of edges from its start.
    let mut left: Vec<usize> = (0..rails.len()).collect();
    while let Some(&first) = left.first() {
        // The rail that goes on at an end of another, and the end it starts at.
        let next = |(i, end): (usize, usize)| -> Result<Option<(usize, usize)>> {
            let way = |(i, end): (usize, usize)| -> Result<Option<(usize, P)>> {
                let e = &solid.edges[rails[i].edge];
                let Some(v) = e.ends else { return Ok(None) };
                let t = [e.range.0, e.range.1][end];
                Ok(Some((v[end], solid.sample(e, t)?.tangent)))
            };
            let Some((v, z)) = way((i, end))? else {
                return Ok(None);
            };
            for other in (0..rails.len()).flat_map(|j| [(j, 0), (j, 1)]) {
                if other == (i, end) {
                    continue;
                }
                if let Some((w, y)) = way(other)? {
                    if w == v && norm(&cross(&z, &y)) < SMOOTH {
                        return Ok(Some(other));
                    }
                }
            }
            Ok(None)
        };
        let place = |(i, end): (usize, usize)| {
            let v = solid.edges[rails[i].edge].ends;
            v.map(|v| solid.vertices[v[end]].p)
        };
        // Each rail with the end that comes first.
        let mut line = vec![(first, 0)];
        let whole = rails[first].closed;
        let mut closed = whole;
        while let Some((j, end)) = next((line[line.len() - 1].0, 1 - line[line.len() - 1].1))? {
            if j == first {
                closed = true;
                break;
            }
            line.push((j, end));
        }
        if !closed {
            while let Some((j, end)) = next(line[0])? {
                line.insert(0, (j, 1 - end));
            }
        }
        left.retain(|i| line.iter().all(|x| x.0 != *i));
        let turned = |line: &[(usize, usize)]| -> Vec<(usize, usize)> {
            line.iter().rev().map(|(i, end)| (*i, 1 - end)).collect()
        };
        let far = |x: (usize, usize)| {
            let lost = Error::Inconsistent("a line of edges has no end");
            Ok::<f64, Error>(dist(&place(x).ok_or(lost)?, start))
        };
        if whole {
            // Around an edge without ends, the law starts beside the given point.
            let s = rails[first].path.nearest(start)?;
            rails[first].core = (s, s + rails[first].path.length());
        } else if closed {
            let all = line.iter().map(|x| far(*x)).collect::<Result<Vec<_>>>()?;
            let least = (0..all.len()).min_by(|a, b| all[*a].total_cmp(&all[*b]));
            line.rotate_left(least.unwrap());
        } else {
            let (a, (j, end)) = (far(line[0])?, line[line.len() - 1]);
            let b = far((j, 1 - end))?;
            let same = |(a, b): (&(Var, Var), &(Var, Var))| a.1 == b.1 && a.0.v + b.0.v == 1.0;
            let even = radii.iter().zip(radii.iter().rev()).all(same);
            if (a - b).abs() < 1e-9 * solid.bounds.diagonal() && !even {
                let what = "the start of a varying radius is as near to one end as to the other";
                return refuse(what, place(line[0]).unwrap());
            }
            if b < a {
                line = turned(&line);
            }
        }
        // Where three blends meet, the ball rests on three walls. The radius changes from
        // there on, at first slowly, so that the blend leaves the ball smoothly.
        let mut rests: [Option<V3<Var>>; 2] = [None, None];
        if !closed {
            let ends = [
                line[0],
                (line[line.len() - 1].0, 1 - line[line.len() - 1].1),
            ];
            for (k, (i, end)) in ends.into_iter().enumerate() {
                let r = &radii[k * (radii.len() - 1)].1;
                rests[k] = rails[i].resting(end, rails, r)?;
            }
        }
        let law = Law::level(radii, closed, [0, 1].map(|k| rests[k].is_some()))?;
        if law.least() <= 1e-3 * law.largest().v {
            let what = "a varying radius gets too small between its values";
            return refuse(what, rails[first].path.at(rails[first].core.0)?.p);
        }
        // The length of each rail and of all before it.
        let mut parts = Vec::new();
        let mut total = Var::from(0.0);
        for (n, &(i, first)) in line.iter().enumerate() {
            let r = &rails[i];
            let sliding = r.sliding()?;
            // The places where the edge starts and ends, and their rates along the path.
            let mut marks: Vec<(f64, Vec<f64>)> = Vec::new();
            if whole {
                let start = r.foot_rate(r.core.0, &start.map(Var::from))?;
                marks = vec![(r.core.0, start.clone()), (r.core.1, start)];
            }
            let ends = solid.edges[r.edge].ends.into_iter().flatten();
            for (end, (v, s)) in ends.zip([r.core.0, r.core.1]).enumerate() {
                let outer = [n == 0 && end == first, n + 1 == line.len() && end != first];
                if let Some(k) = outer
                    .iter()
                    .position(|o| *o)
                    .filter(|k| rests[*k].is_some())
                {
                    let centre = rests[k].as_ref().unwrap();
                    let step = 0.125 * r.shape.size().v;
                    let s = r.path.beside(s, &plain(centre), step)?;
                    marks.push((s, r.foot_rate(s, centre)?));
                    continue;
                }
                let v = &solid.vertices[v];
                let on = [0, 1, 2].map(|k| (v.on[k], Var::from(0.0)));
                let p = solid.common_var(on, &v.p, count)?;
                let z = r.path.at(s)?.tangent;
                let along = |k: usize| (0..3).map(|i| rate(&p[i], k) * z[i]).sum::<f64>();
                marks.push((s, (0..count).map(along).collect()));
            }
            let [(from, start), (to, stop)] = &marks[..] else {
                return Err(Error::Inconsistent("an edge has two ends"));
            };
            if to - from < 1e-6 * r.path.length() {
                let what = "the blends at both ends of an edge run into each other";
                return refuse(what, r.path.at(*from)?.p);
            }
            let gained = [from, to].map(|s| sliding.gained_at(*s));
            let grown = |k: usize| gained[1][k] - gained[0][k] + stop[k] - start[k];
            let length = Var::with_rates(to - from, (0..count).map(grown).collect());
            parts.push((
                sliding,
                (*from, start.clone()),
                length.clone(),
                total.clone(),
            ));
            total = total + length;
        }
        for (&(i, end), (sliding, (base, start), length, before)) in line.iter().zip(parts) {
            let rail = &mut rails[i];
            let pace = Var::from(1.0 - 2.0 * end as f64) / total.clone();
            let first = if end == 0 { before } else { before + length };
            let from = first / total.clone();
            // Straight on past the ends of the law, down to a part of its radius there.
            let mut room = [0.0, rail.path.length()];
            for t in [0.0, 1.0] {
                let r = law.value(t);
                let down = r - law.value(t + (2.0 * t - 1.0) * 1e-3);
                let last = t + (2.0 * t - 1.0) * 1e-3 * 0.7 * r / down;
                if down > 0.0 {
                    let s = base + (last - from.v) / pace.v;
                    let up = (t == 1.0) == (pace.v > 0.0);
                    room[up as usize] = match up {
                        true => room[1].min(s),
                        false => room[0].max(s),
                    };
                }
            }
            if closed || rail.path.curve.closed {
                room = [f64::NEG_INFINITY, f64::INFINITY];
            }
            rail.growth = Some(Growth {
                law: law.clone(),
                base,
                from,
                pace,
                sliding,
                start,
                room: (room[0], room[1]),
            });
        }
    }
    Ok(())
}

const NOT_YET: &str = "blends meet in a way that is not supported yet";

/// A wall that turns away from the end of an edge by less than this angle goes on from the
/// wall beside the edge. A blend then runs on along it. Beyond that it is a wall that the
/// blend ends at.
const SHALLOW: f64 = 0.1;

/// The ends of rails around a corner patch, and the walls between them.
type Patch = (Vec<(usize, usize)>, Vec<usize>);

/// Three chamfers leave no facet at a corner if the largest reaches past where the other
/// two meet.
const NO_FACET: &str = "chamfers at a corner do not all meet";

/// Blend edges that all stick out or all go in, each with its own shape.
fn stage(solid: &Solid, edges: &[usize], shapes: &[&Shape], feature: &str) -> Result<Stage> {
    let mut pivots: Vec<Pivot> = Vec::new();
    for (&e, shape) in edges.iter().zip(shapes) {
        pivots.extend(solid.pivot(e, edges, shape)?);
    }
    let turns = |e: usize| pivots.iter().position(|p| p.edge == e);
    let all = edges;
    let edges: Vec<usize> = all
        .iter()
        .copied()
        .filter(|e| turns(*e).is_none())
        .collect();
    for p in &mut pivots {
        for b in &mut p.beside {
            let place = edges.iter().position(|e| *e == all[b.0]);
            let Some(i) = place else {
                let at = solid.vertices[solid.edges[p.edge].ends.unwrap()[0]].p;
                return refuse(NOT_YET, at);
            };
            b.0 = i;
        }
    }
    let turns = |e: usize| pivots.iter().position(|p| p.edge == e);
    let edges = &edges[..];
    let mut rails = (all.iter().zip(shapes))
        .filter(|(e, _)| turns(**e).is_none())
        .map(|(&e, shape)| Rail::new(solid, e, shape))
        .collect::<Result<Vec<_>>>()?;
    vary(solid, &mut rails)?;
    let largest = shapes.iter().map(|s| s.size().v).fold(0.0, f64::max);
    let rail_of: HashMap<usize, usize> = edges.iter().enumerate().map(|(i, e)| (*e, i)).collect();
    let mut corners: Vec<Vec<Corner>> = vec![vec![]; solid.vertices.len()];
    for (i, f) in solid.faces.iter().enumerate() {
        for (ring, l) in f.loops.iter().enumerate() {
            for (index, &came) in l.iter().enumerate() {
                let goes = l[(index + 1) % l.len()];
                if let Some(v) = solid.edges[came.edge].ends {
                    corners[v[came.forward as usize]].push(Corner {
                        face: i,
                        ring,
                        index,
                        came,
                        goes,
                    });
                }
            }
        }
    }
    // The tip that a coedge arrives at, or starts from.
    let tip = |c: &Coedge, arrives: bool| -> Option<Tip> {
        let rail = *rail_of.get(&c.edge)?;
        Some((rail, !c.forward as usize, (c.forward == arrives) as usize))
    };

    // The rails at a vertex, and which of their ends is there.
    let ends_at = |around: &[Corner]| -> Vec<(usize, usize)> {
        let tips = around
            .iter()
            .flat_map(|c| [tip(&c.came, true), tip(&c.goes, false)]);
        let mut here: Vec<(usize, usize)> = tips.flatten().map(|t| (t.0, t.2)).collect();
        here.sort();
        here.dedup();
        here
    };

    // Vertices where all walls are tangent. Every blend there narrows to that point.
    let mut points = vec![false; solid.vertices.len()];
    for (v, around) in corners.iter().enumerate() {
        let tips = around
            .iter()
            .flat_map(|c| [tip(&c.came, true), tip(&c.goes, false)]);
        let pins: Vec<bool> = tips
            .flatten()
            .map(|t| rails[t.0].pins[t.2].is_some())
            .collect();
        points[v] = pins.contains(&true);
        if points[v] && pins.contains(&false) {
            return refuse(NOT_YET, solid.vertices[v].p);
        }
    }

    // Corners where more than three blends meet, by vertex. Between the places of the
    // ball there, it rolls on two walls that share no edge.
    let mut knots: HashMap<usize, Vec<Knot>> = HashMap::new();
    let mut lengths: HashMap<Tip, f64> = HashMap::new();
    for (v, around) in corners.iter().enumerate() {
        let all = |c: &Corner| tip(&c.came, true).is_some() && tip(&c.goes, false).is_some();
        if around.len() > 3 && !points[v] && around.iter().all(all) {
            let made = Knot::all(solid, v, around, &tip, &mut rails, &mut lengths)?;
            knots.insert(v, made);
        }
    }
    let rails = rails;
    let begin = |t: &Tip| [rails[t.0].core.0, rails[t.0].core.1][t.2];

    // The corner of the one face that a blend runs into at a vertex.
    let into = |around: &[Corner]| -> Option<Corner> {
        let mut free = around
            .iter()
            .filter(|c| tip(&c.came, true).is_none() && tip(&c.goes, false).is_none());
        let one = free.next().copied();
        one.filter(|_| free.next().is_none() && around.len() == 3)
    };

    // Edges that go on from an old vertex to where a blend passes it.
    let mut spurs: HashMap<Tip, usize> = HashMap::new();
    // First find how far along its path each contact curve runs.
    let mut smooth: Vec<bool> = vec![false; solid.vertices.len()];
    for (v, around) in corners.iter().enumerate() {
        let at = solid.vertices[v].p;
        if points[v] {
            for c in around {
                let both = [tip(&c.came, true), tip(&c.goes, false)];
                lengths.extend(both.into_iter().flatten().map(|t| (t, begin(&t))));
            }
            continue;
        }
        let here = ends_at(around);
        if let [a, b] = here[..] {
            let way = |(rail, end): (usize, usize)| {
                let e = &solid.edges[edges[rail]];
                let at = [e.range.0, e.range.1][end];
                solid.sample(e, at).map(|x| x.tangent)
            };
            smooth[v] = a.0 != b.0 && norm(&cross(&way(a)?, &way(b)?)) < SMOOTH;
        }
        for c in around {
            match (tip(&c.came, true), tip(&c.goes, false)) {
                (Some(a), _) if lengths.contains_key(&a) => {}
                (Some(a), Some(b)) if !smooth[v] => {
                    if a.0 == b.0 {
                        return refuse("an edge meets itself at a corner", at);
                    }
                    let near = |t: &Tip| (&rails[t.0], t.1, begin(t));
                    let (s, t) = cross_contacts(near(&a), near(&b))?;
                    lengths.insert(a, s);
                    lengths.insert(b, t);
                }
                (Some(t), None) | (None, Some(t)) => {
                    let other = if tip(&c.came, true).is_some() {
                        c.goes.edge
                    } else {
                        c.came.edge
                    };
                    if turns(other).is_some() {
                        continue;
                    }
                    let rail = &rails[t.0];
                    let reached = match rail.reach(t.1, begin(&t), other) {
                        Err(e) if !matches!(e, Error::Touching { .. }) => return Err(e),
                        reached => reached,
                    };
                    // Far away, the edge counts only if it goes on almost straight there.
                    // Otherwise the next wall cuts the blend off before.
                    let next = into(around).map(|c| &solid.faces[c.face]);
                    let far = |s: &f64| (s - begin(&t)).abs() > 6.0 * rail.shape.size().v;
                    let straight = |f: &Face| {
                        let n = |s: usize| solid.surfaces[s].shape.project(&at).normal;
                        let (own, side) = (rail.walls[1 - t.1], 1 - t.1);
                        f.sense * rail.sense[side] * dot(&n(f.surface), &n(own)) > SHALLOW.cos()
                    };
                    let past = match next {
                        Some(f) if reached.as_ref().map_or(true, |s| far(s) && !straight(f)) => {
                            rail.past(t.1, begin(&t), f.surface, v, other)?
                        }
                        _ => None,
                    };
                    let s = match past {
                        Some(s) => {
                            spurs.insert(t, 0);
                            s
                        }
                        None => reached?,
                    };
                    lengths.insert(t, s);
                }
                _ => {}
            }
        }
        for (i, end) in pivots.iter().flat_map(|p| p.beside) {
            if solid.edges[edges[i]].ends.unwrap()[end] == v {
                // The side with an edge to stop at tells where the ball turns.
                let known = [0, 1].map(|side| lengths.get(&(i, side, end)).copied());
                let Some(s) = known[0].or(known[1]) else {
                    return refuse(NOT_YET, at);
                };
                lengths.insert((i, 0, end), s);
                lengths.insert((i, 1, end), s);
            }
        }
        if smooth[v] && around.len() == 4 {
            // The walls on both sides end here, so the ball has to leave them together.
            for (rail, end) in here {
                let [a, b] = [0, 1].map(|side| lengths.get(&(rail, side, end)));
                let size = solid.bounds.diagonal();
                if !matches!((a, b), (Some(a), Some(b)) if (a - b).abs() < 1e-8 * size) {
                    return refuse(NOT_YET, at);
                }
            }
        } else if smooth[v] {
            // Both rails pass here, and each has one side with an edge to stop
            // at. The other side stops at the same place.
            for c in around {
                let (Some(a), Some(b)) = (tip(&c.came, true), tip(&c.goes, false)) else {
                    continue;
                };
                for t in [a, b] {
                    let Some(&s) = lengths.get(&(t.0, 1 - t.1, t.2)) else {
                        return refuse(NOT_YET, at);
                    };
                    lengths.insert(t, s);
                }
            }
        }
    }

    let mut out = solid.clone();
    out.history = None;
    out.faces.clear();
    out.edges.clear();
    out.vertices.clear();
    let mut kept: Vec<Option<usize>> = vec![None; solid.edges.len()];
    for (i, e) in solid.edges.iter().enumerate() {
        if !rail_of.contains_key(&i) && turns(i).is_none() {
            kept[i] = Some(out.edges.len());
            out.edges.push(e.clone());
        }
    }
    // The vertices that stay keep their place.
    let mut stays: Vec<Option<usize>> = vec![None; solid.vertices.len()];
    for (v, around) in corners.iter().enumerate() {
        let mut here = around
            .iter()
            .flat_map(|c| [tip(&c.came, true), tip(&c.goes, false)])
            .flatten()
            .peekable();
        if points[v] || here.peek().is_none() || here.any(|t| spurs.contains_key(&t)) {
            stays[v] = Some(out.vertices.len());
            out.vertices.push(solid.vertices[v].clone());
        }
    }
    let put = |out: &mut Solid, role: String, s: Surface<Var>| -> usize {
        out.surfaces.push(record(feature, &role, s));
        out.surfaces.len() - 1
    };
    // Surfaces of each rail: the blend, then a fence on each side.
    let mut made: Vec<([usize; 3], f64, Bounds)> = Vec::new();
    let mut spans = Vec::new();
    for (i, r) in rails.iter().enumerate() {
        let mut span = r.core;
        if !r.closed {
            let all = [0, 1].map(|end| [0, 1].map(|side| lengths[&(i, side, end)]));
            for (side, (a, b)) in all[0].iter().zip(all[1]).enumerate() {
                if b - a < 1e-7 * r.path.length() {
                    let at = r.contact(side, r.core.0)?;
                    return refuse("the blends at both ends of an edge run into each other", at);
                }
            }
            span = (all[0][0].min(all[0][1]), all[1][0].max(all[1][1]));
        }
        spans.push((r, span));
    }
    let surfaces = spread::each(&spans, |(r, span)| r.surfaces(span.0, span.1));
    for (i, (r, m)) in rails.iter().zip(surfaces).enumerate() {
        let m = m?;
        let name = match edges.get(i) {
            Some(e) => solid.edge_name(*e),
            None => {
                let [a, b] = r.walls.map(|w| solid.surfaces[w].name.as_str());
                format!("{a} & {b}")
            }
        };
        let [f, g] = m.fences;
        let on = [("blend", m.blend), ("fence0", f), ("fence1", g)].map(|(role, s)| {
            let name = format!("{feature}/{role}({name})");
            out.surfaces.push(SurfaceRecord { name, ..s });
            out.surfaces.len() - 1
        });
        out.bounds = out.bounds.union(&m.bounds);
        made.push((on, m.sense, m.bounds));
    }

    // New vertices, by tip. The ends of edges that stay are cut back to them.
    let size = solid.bounds.diagonal();
    let mut tips: HashMap<Tip, usize> = HashMap::new();
    let mut cut: HashMap<(usize, usize), usize> = HashMap::new();
    // Where two blends stop at different places of an edge that stays, by the old
    // vertex: first the one that stops nearer to it.
    let mut uneven: HashMap<usize, [Tip; 2]> = HashMap::new();
    let fences: Vec<[usize; 2]> = made.iter().map(|m| [m.0[1], m.0[2]]).collect();
    let mut cross_plane: HashMap<usize, usize> = HashMap::new();
    let point = |out: &mut Solid, on: Vec<usize>, near: P| -> Result<usize> {
        let s = [0, 1, 2].map(|k| &out.surfaces[on[k]].shape);
        let p = meet(s, near)?;
        if dist(&p, &near) > 1e-6 * size {
            return Err(Error::Inconsistent("a blend's corner moved"));
        }
        out.vertices.push(Vertex { p, on });
        Ok(out.vertices.len() - 1)
    };
    for (v, around) in corners.iter().enumerate() {
        if let (true, Some(id)) = (points[v], stays[v]) {
            for c in around {
                let both = [tip(&c.came, true), tip(&c.goes, false)];
                for t in both.into_iter().flatten() {
                    tips.insert(t, id);
                    // Walls that part leave no place for the ball between them.
                    let rail = &rails[t.0];
                    for (k, _) in rail.parted.iter().enumerate().filter(|p| *p.1) {
                        if !out.kinks.iter().any(|q| q.parameter == k && q.volume) {
                            out.kinks.push(crate::solid::Kink {
                                parameter: k,
                                volume: true,
                                between: rail.walls.map(|s| solid.surfaces[s].name.clone()),
                            });
                        }
                    }
                }
            }
            continue;
        }
        let fence = |t: &Tip| fences[t.0][t.1];
        let mut first: Option<Tip> = None;
        for c in around {
            let (a, b) = (tip(&c.came, true), tip(&c.goes, false));
            let (t, g) = match (a, b) {
                (Some(t), None) => (t, c.goes),
                (None, Some(t)) => (t, c.came),
                _ => continue,
            };
            if turns(g.edge).is_some() {
                continue;
            }
            let near = rails[t.0].contact(t.1, lengths[&t])?;
            if let Some(spur) = spurs.get_mut(&t) {
                let wall = solid.faces[into(around).unwrap().face].surface;
                let side = solid.faces[c.face].surface;
                let id = point(&mut out, vec![wall, side, fence(&t), made[t.0].0[0]], near)?;
                tips.insert(t, id);
                let ends = [stays[v].unwrap(), id];
                let (on, curve, range) = joint(&out, [wall, side], ends, &out.bounds, size)?;
                *spur = out.edges.len();
                out.edges.push(Edge {
                    on,
                    between: on,
                    range,
                    curve: Arc::new(curve),
                    ends: Some(ends),
                });
                continue;
            }
            let [x, y] = solid.edges[g.edge].on;
            let on = vec![x, y, fence(&t), solid.faces[c.face].surface, made[t.0].0[0]];
            let id = point(&mut out, on, near)?;
            tips.insert(t, id);
            // The edge that stays is met from both of its faces.
            let end = if a.is_some() {
                !g.forward as usize
            } else {
                g.forward as usize
            };
            if let Some(&twin) = cut.get(&(g.edge, end)) {
                let apart = dist(&out.vertices[twin].p, &out.vertices[id].p);
                if apart > 1e-8 * size {
                    let at = solid.vertices[v].p;
                    let Some(other) = first.filter(|_| around.len() == 3 && !smooth[v]) else {
                        return refuse("blends of different width meet at a corner", at);
                    };
                    let far = |v: usize| dist(&out.vertices[v].p, &at);
                    if far(id) > far(twin) {
                        cut.insert((g.edge, end), id);
                        uneven.insert(v, [other, t]);
                    } else {
                        uneven.insert(v, [t, other]);
                    }
                    continue;
                }
                let extra = out.vertices.pop().unwrap().on;
                for s in extra {
                    if !out.vertices[twin].on.contains(&s) {
                        out.vertices[twin].on.push(s);
                    }
                }
                tips.insert(t, twin);
            } else {
                cut.insert((g.edge, end), id);
                first = Some(t);
            }
        }
        if let Some([short, long]) = uneven.get(&v) {
            // The nearer one runs into the other before it gets to the edge.
            let corner = solid.vertices[v].p;
            let old = out.vertices[tips[short]].p;
            let rail = &rails[short.0];
            let blend = made[long.0].0[0];
            let further = |p: &P| Ok(dist(p, &corner) > dist(&old, &corner));
            let wall = &out.surfaces[blend].shape;
            let Some(s) = rail.meets(short.1, lengths[short], wall, further)? else {
                return refuse("blends of different width meet at a corner", corner);
            };
            lengths.insert(*short, s);
            let [a, b] = [0, 1].map(|end| lengths[&(short.0, short.1, end)]);
            let near = rail.contact(short.1, s)?;
            if b - a < 1e-7 * rail.path.length() {
                return refuse(
                    "the blends at both ends of an edge run into each other",
                    near,
                );
            }
            let on = vec![rail.walls[short.1], fence(short), blend, made[short.0].0[0]];
            let id = point(&mut out, on, near)?;
            out.vertices[tips[short]] = out.vertices.pop().unwrap();
            made[long.0]
                .2
                .include(&out.vertices[tips[short]].p, 1e-6 * size);
            debug_assert_eq!(id, out.vertices.len());
        }
        if smooth[v] {
            let (rail, end) = ends_at(around)[0];
            let t = (rail, 0, end);
            // It moves with the corner on the edge that both blends stop at.
            let stop = around.iter().find_map(|c| {
                let sides = (tip(&c.came, true), tip(&c.goes, false));
                match sides {
                    (Some(t), None) | (None, Some(t)) => Some(tips[&t]),
                    _ => None,
                }
            });
            let stop = &out.vertices[stop.unwrap()];
            let on = [0, 1, 2].map(|k| (stop.on[k], Var::from(0.0)));
            let origin = out.common_var(on, &stop.p, rails[0].count)?;
            let (_, z) = rails[t.0].section_through(lengths[&t], &origin)?;
            let id = put(&mut out, format!("join{v}"), plane(origin, z)?);
            cross_plane.insert(v, id);
        }
        let met: Vec<[Tip; 2]> = match knots.get(&v) {
            Some(all) => all.iter().flat_map(|k| k.tips.clone()).collect(),
            None => {
                let both = |c: &Corner| Some([tip(&c.came, true)?, tip(&c.goes, false)?]);
                around.iter().filter_map(both).collect()
            }
        };
        for [a, b] in met {
            let near = rails[a.0].contact(a.1, lengths[&a])?;
            let across = cross_plane.get(&v).copied().unwrap_or(fence(&b));
            let (p, q) = (made[a.0].0[0], made[b.0].0[0]);
            let on = vec![rails[a.0].walls[a.1], fence(&a), across, p, q];
            let id = point(&mut out, on, near)?;
            tips.insert(a, id);
            tips.insert(b, id);
        }
    }
    // Where the ball turns, it touches the flat face at one point.
    let side_on = |i: usize, s: usize| (rails[i].walls[1] == s) as usize;
    for p in &pivots {
        let [a, b] = p.beside.map(|(i, end)| (i, side_on(i, p.flat), end));
        let fence = |t: &Tip| made[t.0].0[1 + t.1];
        let near = rails[a.0].contact(a.1, lengths[&a])?;
        let on = vec![p.flat, fence(&a), fence(&b), made[a.0].0[0], made[b.0].0[0]];
        let id = point(&mut out, on, near)?;
        tips.insert(a, id);
        tips.insert(b, id);
    }
    for (&(edge, end), &v) in &cut {
        let id = kept[edge].unwrap();
        let p = out.vertices[v].p;
        let Some((t, _)) = solid.nearest_on(&solid.edges[edge], &p, 1e-7 * size)? else {
            return refuse("a blend is larger than the face beside it", p);
        };
        let mut range = [out.edges[id].range.0, out.edges[id].range.1];
        range[end] = t;
        out.edges[id].range = (range[0], range[1]);
        let mut both = out.edges[id].ends.unwrap();
        both[end] = v;
        out.edges[id].ends = Some(both);
    }
    for (i, e) in solid.edges.iter().enumerate() {
        let (Some(id), Some(old)) = (kept[i], e.ends) else {
            continue;
        };
        let mut both = out.edges[id].ends.unwrap();
        for end in 0..2 {
            if !cut.contains_key(&(i, end)) {
                both[end] = stays[old[end]].ok_or(Error::Inconsistent("a corner was lost"))?;
            }
        }
        out.edges[id].ends = Some(both);
        let (a, b) = out.edges[id].range;
        if b - a < 1e-7 * size {
            return refuse("a blend uses up the edge beside it", solid.sample(e, a)?.p);
        }
    }

    // Contact curves.
    let mut contacts: Vec<[usize; 2]> = Vec::new();
    for (i, r) in rails.iter().enumerate() {
        let mut ids = [0; 2];
        for side in 0..2 {
            let on = [r.walls[side], made[i].0[1 + side]];
            let [a, b] = on.map(|s| &out.surfaces[s].shape);
            let tol = CURVE_TOL * size;
            let vertices = (!r.closed).then(|| [0, 1].map(|end| tips[&(i, side, end)]));
            let (from, to) = match vertices {
                Some(_) => (lengths[&(i, side, 0)], lengths[&(i, side, 1)]),
                None => (0.0, r.path.length()),
            };
            let curve = match vertices {
                Some(v) if a.kind == Kind::Plane && b.kind == Kind::Plane => {
                    let [p, q] = v.map(|v| out.vertices[v].p);
                    Curve::line(a, b, p, q)
                }
                _ => {
                    let at = |s: f64| Ok((r.contact(side, s)?, r.path.at(s)?.tangent));
                    let steps = 8;
                    let spans: Vec<f64> = (0..=steps)
                        .map(|k| from + (to - from) * k as f64 / steps as f64)
                        .collect();
                    Curve::fitted(a, b, &at, &spans, r.closed, tol)?
                }
            };
            ids[side] = out.edges.len();
            out.edges.push(Edge {
                on,
                between: [r.walls[side], made[i].0[0]],
                range: (0.0, curve.length()),
                curve: Arc::new(curve),
                ends: vertices,
            });
        }
        contacts.push(ids);
    }

    // What closes each blend at its ends, by vertex.
    let mut caps: HashMap<(usize, usize), Cap> = HashMap::new();
    // The edge a blend has with the face beside it, before it meets a narrower blend.
    let mut notches: HashMap<(usize, usize), Cap> = HashMap::new();
    let mut run_outs = Vec::new();
    let mut inserts: HashMap<(usize, usize, usize), Vec<Coedge>> = HashMap::new();
    let mut extra_faces: Vec<Face> = Vec::new();
    // Where the blend of one edge meets that of the next. All of them are looked for at once.
    let mut meetings = Vec::new();
    for (v, around) in corners.iter().enumerate() {
        let here = ends_at(around);
        let skip = points[v] || cross_plane.contains_key(&v) || knots.contains_key(&v);
        if let (false, [(i, end), (j, _)]) = (skip, &here[..]) {
            let side = uneven.get(&v).map_or(0, |u| (u[0].0 != *i) as usize);
            let (r, end) = [(i, end), (j, &here[1].1)][side];
            let ends = [0, 1].map(|k| tips.get(&(*r, k, *end)).copied());
            if let [Some(p), Some(q)] = ends {
                let room = made[*i].2.union(&made[*j].2);
                meetings.push((v, [made[*i].0[0], made[*j].0[0]], [p, q], room));
            }
        }
    }
    let joints = spread::each(&meetings, |(_, pair, ends, room)| {
        joint(&out, *pair, *ends, room, size)
    });
    let mut joints: HashMap<usize, _> = meetings.iter().map(|m| m.0).zip(joints).collect();
    for (v, around) in corners.iter().enumerate() {
        let at = solid.vertices[v].p;
        let here = ends_at(around);
        let ends = |p: &Pivot| solid.edges[p.edge].ends.unwrap().contains(&v);
        if here.is_empty() || points[v] || pivots.iter().any(ends) {
            continue;
        }
        let many = knots.get(&v);
        let passes = smooth[v] && around.len() == 4;
        if many.is_none() && !passes && (around.len() != 3 || here.len() > 3) {
            return refuse(NOT_YET, at);
        }
        for (i, c) in around.iter().enumerate().filter(|_| many.is_some()) {
            // Where the ball rolls between two of its places, it touches this wall.
            let side = |&(rail, side): &(usize, usize)| Coedge {
                edge: contacts[rail][side],
                forward: side == 0,
            };
            let links = Knot::links(many.unwrap(), edges.len(), i);
            inserts.insert((c.face, c.ring, c.index), links.iter().map(side).collect());
        }
        // Three blends or more end on one patch.
        let mut patches: Vec<Patch> = Vec::new();
        match many {
            Some(all) => patches.extend(all.iter().map(|k| (k.here(), k.walls.clone()))),
            None if here.len() == 3 => patches.push((here.clone(), vec![0, 1, 2])),
            None => {}
        }
        let between = |k: usize| {
            let (r, end) = here[k];
            [0, 1].map(|side| tips[&(r, side, end)])
        };
        let arc = |out: &Solid, (i, end): (usize, usize), on: [usize; 2]| -> Result<Curve> {
            let r = &rails[i];
            let s = 0.5 * (lengths[&(i, 0, end)] + lengths[&(i, 1, end)]);
            let x = r.section(s)?;
            let [a, b] = on.map(|s| &out.surfaces[s].shape);
            let at = |v: f64| {
                let p = plain(&r.across(&x, v));
                let ahead = plain(&r.across(&x, v + 1e-3));
                Ok((p, unit(&sub(&ahead, &p))))
            };
            let spans = [0.0, 0.25, 0.5, 0.75, 1.0];
            Curve::fitted(a, b, &at, &spans, false, CURVE_TOL * size)
        };
        let push =
            |out: &mut Solid, on: [usize; 2], between: [usize; 2], c: Curve, v: [usize; 2]| {
                out.edges.push(Edge {
                    on,
                    between,
                    range: (0.0, c.length()),
                    curve: Arc::new(c),
                    ends: Some(v),
                });
                Cap {
                    edge: out.edges.len() - 1,
                    from: v[0],
                    to: v[1],
                }
            };
        match here.len() {
            1 => {
                let (r, end) = here[0];
                let c = into(around).ok_or(Error::Touching { what: NOT_YET, at })?;
                let wall = solid.faces[c.face].surface;
                let blend = made[r].0[0];
                let ends = between(0);
                let on = [blend, wall];
                let [a, b] = on.map(|s| &out.surfaces[s].shape);
                let curve = if a.kind == Kind::Plane && b.kind == Kind::Plane {
                    let [p, q] = ends.map(|v| out.vertices[v].p);
                    Curve::line(a, b, p, q)
                } else {
                    let stops = [0, 1].map(|side| lengths[&(r, side, end)]);
                    rails[r].runs_into(a, b, stops, CURVE_TOL * size)?
                };
                let cap = push(&mut out, on, on, curve, ends);
                caps.insert((r, end), cap);
                run_outs.push((v, cap.edge));
                let mut way = vec![];
                let mut came = cut.get(&(c.came.edge, c.came.forward as usize)).copied();
                for d in around.iter().filter(|d| d.face != c.face) {
                    let (t, leaves) = match (tip(&d.came, true), tip(&d.goes, false)) {
                        (Some(t), None) => (t, true),
                        (None, Some(t)) => (t, false),
                        _ => return refuse(NOT_YET, at),
                    };
                    let Some(&edge) = spurs.get(&t) else { continue };
                    // The blend's side walks the spur against the face it runs into.
                    let spur = |forward| Coedge { edge, forward };
                    inserts.insert((d.face, d.ring, d.index), vec![spur(!leaves)]);
                    way.push((spur(leaves), leaves));
                    if leaves {
                        came = Some(tips[&t]);
                    }
                }
                let came = came.ok_or(Error::Inconsistent("a corner was lost"))?;
                let mut walk: Vec<Coedge> = Vec::new();
                walk.extend(way.iter().filter(|w| w.1).map(|w| w.0));
                walk.push(cap.walk(came));
                walk.extend(way.iter().filter(|w| !w.1).map(|w| w.0));
                inserts.insert((c.face, c.ring, c.index), walk);
            }
            2 => {
                let [(i, a), (j, b)] = [here[0], here[1]];
                let pair = [made[i].0[0], made[j].0[0]];
                let short = uneven.get(&v).map(|u| u[0]);
                let ends = between(short.map_or(0, |t| (t.0 != i) as usize));
                let cap = if let Some(&across) = cross_plane.get(&v) {
                    let on = [pair[0], across];
                    let c = arc(&out, here[0], on)?;
                    push(&mut out, on, pair, c, ends)
                } else {
                    let found = joints.remove(&v);
                    let (on, c, range) =
                        found.ok_or(Error::Inconsistent("a corner was lost"))??;
                    let cap = push(&mut out, on, pair, c, ends);
                    out.edges[cap.edge].range = range;
                    cap
                };
                caps.insert((i, a), cap);
                caps.insert((j, b), cap);
                if let Some([short, long]) = uneven.get(&v) {
                    let on = [made[long.0].0[0], rails[short.0].walls[short.1]];
                    let ends = [long, short].map(|t| tips[t]);
                    let (on, c, range) = joint(&out, on, ends, &made[long.0].2, size)?;
                    let notch = push(&mut out, on, on, c, ends);
                    out.edges[notch.edge].range = range;
                    notches.insert((long.0, long.2), notch);
                    for c in around {
                        let from = match (tip(&c.came, true), tip(&c.goes, false)) {
                            (Some(t), None) if t == *short => notch.to,
                            (None, Some(t)) if t == *short => notch.from,
                            _ => continue,
                        };
                        inserts.insert((c.face, c.ring, c.index), vec![notch.walk(from)]);
                    }
                }
            }
            _ => {}
        }
        for (n, (here, walls)) in patches.iter().enumerate() {
            let shape = rails[here[0].0].shape;
            let round = match shape {
                Shape::Round(r) => Some(r.clone()),
                _ if shape.bulge().is_none() => None,
                Shape::Varying(radii, _) => {
                    // All three have to end with the same ball.
                    let ball = |&(i, end): &(usize, usize)| {
                        let g = rails[i].growth.as_ref()?;
                        let low = (g.pace.v > 0.0) == (end == 0);
                        let r = &radii[if low { 0 } else { radii.len() - 1 }].1;
                        Some(r.clone())
                    };
                    let all: Option<Vec<Var>> = here.iter().map(ball).collect();
                    let all = all.ok_or(Error::Inconsistent("a radius is not known"))?;
                    if all.iter().any(|r| r.v != all[0].v) {
                        let what = "three fillets need the same radius where they meet";
                        return refuse(what, at);
                    }
                    for k in 0..rails[0].count {
                        if all.iter().any(|r| rate(r, k) != rate(&all[0], k)) {
                            let between = rails[here[0].0].walls;
                            out.kinks.push(crate::solid::Kink {
                                parameter: k,
                                volume: true,
                                between: between.map(|s| solid.surfaces[s].name.clone()),
                            });
                        }
                    }
                    Some(all[0].clone())
                }
                _ => {
                    let what = "a corner between three blends must be flat or round";
                    return refuse(what, at);
                }
            };
            let patch = match &round {
                Some(r) => {
                    let on: Vec<(usize, Var)> = walls
                        .iter()
                        .map(|c| {
                            let f = &solid.faces[around[*c].face];
                            let by = -f.sense * rails[here[0].0].convex;
                            (f.surface, r.clone() * Var::from(by))
                        })
                        .collect();
                    let near = rails[here[0].0].section(lengths[&(here[0].0, 0, here[0].1)])?;
                    let near = plain(&near.ball.unwrap().0);
                    let first = [0, 1, 2].map(|k| on[k].clone());
                    let centre = solid.common_var(first, &near, rails[0].count)?;
                    // The ball only stays on a further wall if that moves with it.
                    for (wall, by) in &on[3..] {
                        let (n, moved) = solid.normal_rate_in(*wall, &near, rails[0].count);
                        for (k, moved) in moved.iter().enumerate() {
                            let own: P = std::array::from_fn(|i| rate(&centre[i], k));
                            let gap = dot(&n, &own) - moved - rate(by, k);
                            if gap.abs() > 1e-9 * (1.0 + norm(&own)) {
                                let between = [on[0].0, *wall];
                                out.kinks.push(crate::solid::Kink {
                                    parameter: k,
                                    volume: true,
                                    between: between.map(|s| solid.surfaces[s].name.clone()),
                                });
                            }
                        }
                    }
                    // A frame that turns with the solid.
                    let (i, end) = here[0];
                    let at = lengths[&(i, 0, end)];
                    let (way, z) = rails[i].section_through(at, &centre)?;
                    let x = way.out[0].clone();
                    framed(Kind::Sphere, centre, x, z, r.clone())
                }
                None => {
                    let p: Vec<V3<Var>> = around
                        .iter()
                        .map(|c| {
                            let t = tip(&c.came, true).unwrap();
                            let v = &out.vertices[tips[&t]];
                            let on = [0, 1, 2].map(|k| (v.on[k], Var::from(0.0)));
                            out.common_var(on, &v.p, rails[0].count)
                        })
                        .collect::<Result<_>>()?;
                    let z = direction(&cross(&sub(&p[1], &p[0]), &sub(&p[2], &p[0])))?;
                    for q in &p[3..] {
                        let off = dot(&sub(q, &p[0]), &z);
                        if off.v.abs() > 1e-9 * size {
                            let what = "chamfers at a corner do not end on one flat facet";
                            return refuse(what, at);
                        }
                        for (k, r) in off.d.iter().enumerate() {
                            if r.abs() > 1e-9 {
                                out.kinks.push(crate::solid::Kink {
                                    parameter: k,
                                    volume: true,
                                    between: [0, 1].map(|i| {
                                        let f = &solid.faces[around[i].face];
                                        solid.surfaces[f.surface].name.clone()
                                    }),
                                });
                            }
                        }
                    }
                    let mean = around.iter().fold([0.0; 3], |sum, c| {
                        let f = &solid.faces[c.face];
                        add(&sum, &solid.outward(f, &at))
                    });
                    let flip = dot(&plain(&z), &mean).signum();
                    for &(i, end) in here {
                        let r = &rails[i];
                        let way = r.path.at([r.core.0, r.core.1][end])?.tangent;
                        let away = 1.0 - 2.0 * end as f64;
                        if r.convex * away * flip * dot(&way, &plain(&z)) > -1e-9 {
                            return refuse(NO_FACET, at);
                        }
                    }
                    plane(p[0].clone(), scale(&z, &flip.into()))?
                }
            };
            let sense = match round {
                Some(_) => rails[here[0].0].convex,
                None => 1.0,
            };
            let (middle, centre) = (patch.origin.clone(), plain(&patch.origin));
            let place = match n {
                0 => v.to_string(),
                _ => format!("{v}-{n}"),
            };
            let patch = put(&mut out, format!("corner{place}"), patch);
            let mut ring = Vec::new();
            for (k, &(i, end)) in here.iter().enumerate() {
                let blend = made[i].0[0];
                let vertices = [0, 1].map(|side| tips[&(i, side, end)]);
                let cap = match round {
                    Some(_) => {
                        let at = lengths[&(i, 0, end)];
                        let (_, z) = rails[i].section_through(at, &middle)?;
                        let on = [
                            blend,
                            put(
                                &mut out,
                                format!("turn{place}-{k}"),
                                plane(middle.clone(), z)?,
                            ),
                        ];
                        let c = arc(&out, (i, end), on)?;
                        push(&mut out, on, [blend, patch], c, vertices)
                    }
                    None => {
                        let [a, b] = [blend, patch].map(|s| &out.surfaces[s].shape);
                        let c = if a.kind == Kind::Plane {
                            let [p, q] = vertices.map(|v| out.vertices[v].p);
                            Curve::line(a, b, p, q)
                        } else {
                            let stops = [0, 1].map(|side| lengths[&(i, side, end)]);
                            rails[i].runs_into(a, b, stops, CURVE_TOL * size)?
                        };
                        push(&mut out, [blend, patch], [blend, patch], c, vertices)
                    }
                };
                caps.insert((i, end), cap);
                // The blend walks its end cap from the second side.
                let from = if end == 1 { cap.from } else { cap.to };
                ring.push(cap.walk(from));
            }
            // Put the arcs in walking order.
            let start =
                |out: &Solid, c: &Coedge| out.edges[c.edge].ends.unwrap()[!c.forward as usize];
            let stop =
                |out: &Solid, c: &Coedge| out.edges[c.edge].ends.unwrap()[c.forward as usize];
            for k in 1..ring.len() {
                let last = stop(&out, &ring[k - 1]);
                let next = (k..ring.len()).find(|&j| start(&out, &ring[j]) == last);
                let next = next.ok_or(Error::Inconsistent("a corner is not closed"))?;
                ring.swap(k, next);
            }
            let loops = vec![ring];
            let bounds = match round {
                Some(r) => {
                    let at = |k: usize| out.vertices[start(&out, &loops[0][k])].p;
                    let part = |k: usize| [at(0), at(k), at(k + 1)];
                    (1..loops[0].len() - 1)
                        .map(|k| ball::cap_bounds(&centre, r.v, part(k)))
                        .fold(Bounds::empty(), |a, b| a.union(&b))
                }
                None => out.edge_bounds(&loops),
            };
            extra_faces.push(Face {
                sense,
                ..face(patch, loops, bounds)
            });
        }
    }

    // A part of the ball where it turns.
    let mut rims: Vec<Coedge> = Vec::new();
    for (k, p) in pivots.iter().enumerate() {
        let Shape::Round(r) = rails[p.beside[0].0].shape else {
            return Err(Error::Inconsistent("only a ball turns"));
        };
        let convex = rails[p.beside[0].0].convex;
        let [flat, pipe] = [p.flat, p.pipe].map(|s| &solid.surfaces[s].source);
        let sense = {
            let i = p.beside[0].0;
            rails[i].sense[side_on(i, p.flat)]
        };
        let drop = dot(&sub(&flat.origin, &pipe.origin), &flat.z);
        let deep = drop - r.clone() * Var::from(sense * convex);
        let centre = add(&pipe.origin, &scale(&flat.z, &deep));
        let ball = framed(
            Kind::Sphere,
            centre.clone(),
            pipe.x.clone(),
            pipe.z.clone(),
            r.clone(),
        );
        let ball = put(&mut out, format!("pivot{k}"), ball);
        let mut ring = Vec::new();
        let mut far = [0; 2];
        for (j, &(i, end)) in p.beside.iter().enumerate() {
            let at = lengths[&(i, 0, end)];
            let (x, z) = rails[i].section_through(at, &centre)?;
            let turn = put(&mut out, format!("turn{k}-{j}"), plane(centre.clone(), z)?);
            let on = [made[i].0[0], turn];
            let curve = {
                let [a, b] = on.map(|s| &out.surfaces[s].shape);
                let at = |v: f64| {
                    let p = plain(&rails[i].across(&x, v));
                    let ahead = plain(&rails[i].across(&x, v + 1e-3));
                    Ok((p, unit(&sub(&ahead, &p))))
                };
                let spans = [0.0, 0.25, 0.5, 0.75, 1.0];
                Curve::fitted(a, b, &at, &spans, false, CURVE_TOL * size)?
            };
            let v = [0, 1].map(|side| tips[&(i, side, end)]);
            far[j] = v[1 - side_on(i, p.flat)];
            out.edges.push(Edge {
                on,
                between: [made[i].0[0], ball],
                range: (0.0, curve.length()),
                curve: Arc::new(curve),
                ends: Some(v),
            });
            let cap = Cap {
                edge: out.edges.len() - 1,
                from: v[0],
                to: v[1],
            };
            caps.insert((i, end), cap);
            ring.push(cap.walk(if end == 1 { cap.from } else { cap.to }));
        }
        // Where the ball leaves the cylinder: the old arc, moved along the axis.
        let i = p.beside[0].0;
        let on = [p.pipe, made[i].0[1 + 1 - side_on(i, p.flat)]];
        let old = &solid.edges[p.edge];
        let shift = {
            let p = solid.sample(old, old.range.0)?.p;
            sub(&out.vertices[far[0]].p, &p)
        };
        let curve = {
            let [a, b] = on.map(|s| &out.surfaces[s].shape);
            let at = |t: f64| {
                let x = solid.sample(old, t)?;
                Ok((add(&x.p, &shift), x.tangent))
            };
            let (from, to) = old.range;
            let spans: Vec<f64> = (0..=4)
                .map(|k| from + (to - from) * k as f64 / 4.0)
                .collect();
            Curve::fitted(a, b, &at, &spans, false, CURVE_TOL * size)?
        };
        let arc = out.edges.len();
        out.edges.push(Edge {
            on,
            between: [p.pipe, ball],
            range: (0.0, curve.length()),
            curve: Arc::new(curve),
            ends: Some(far),
        });
        let faces = solid.faces.iter().filter(|f| f.surface == p.pipe);
        let walked = faces.flat_map(|f| f.loops.iter().flatten());
        let walked = walked.copied().find(|c| c.edge == p.edge);
        let forward = walked
            .ok_or(Error::Inconsistent("an arc was lost"))?
            .forward;
        let rim = |forward| Coedge { edge: arc, forward };
        rims.push(rim(forward));
        ring.push(rim(!forward));
        let start = |c: &Coedge| out.edges[c.edge].ends.unwrap()[!c.forward as usize];
        let stop = |c: &Coedge| out.edges[c.edge].ends.unwrap()[c.forward as usize];
        if stop(&ring[0]) != start(&ring[1]) {
            ring.swap(1, 2);
        }
        let at = [0, 1, 2].map(|k| out.vertices[start(&ring[k])].p);
        let bounds = ball::cap_bounds(&plain(&centre), r.v, at);
        extra_faces.push(Face {
            sense: convex,
            ..face(ball, vec![ring], bounds)
        });
    }

    // Faces: the old ones along their new edges, then the blends.
    for (i, f) in solid.faces.iter().enumerate() {
        let mut loops = Vec::new();
        for (ring, l) in f.loops.iter().enumerate() {
            let mut walk = Vec::new();
            for (index, c) in l.iter().enumerate() {
                if let Some(k) = turns(c.edge) {
                    if f.surface == pivots[k].pipe {
                        walk.push(rims[k]);
                    }
                    continue;
                }
                let edge = match rail_of.get(&c.edge) {
                    Some(&r) => contacts[r][!c.forward as usize],
                    None => kept[c.edge].unwrap(),
                };
                walk.push(Coedge {
                    edge,
                    forward: c.forward,
                });
                walk.extend(inserts.get(&(i, ring, index)).into_iter().flatten());
            }
            loops.push(walk);
        }
        let mut new = Face {
            loops,
            outline: Default::default(),
            ..f.clone()
        };
        // Past a corner that points into the face beside it, a face grows.
        let spur = |c: &Coedge| spurs.values().any(|e| *e == c.edge);
        if new.loops.iter().flatten().any(spur) {
            let more = out.edge_bounds(&new.loops);
            let pad = match out.surfaces[f.surface].shape.kind {
                Kind::Plane => 0.0,
                _ => 2.0 * largest,
            };
            for p in [more.lo, more.hi] {
                new.bounds.include(&p, pad);
            }
        }
        if new.loops != f.loops || !rails.is_empty() {
            new.base = out.base_of(&new)?;
        }
        out.faces.push(new);
    }
    for (i, r) in rails.iter().enumerate() {
        let (on, sense, bounds) = &made[i];
        let go = |side: usize, forward: bool| Coedge {
            edge: contacts[i][side],
            forward,
        };
        let loops = if r.closed {
            vec![vec![go(1, true)], vec![go(0, false)]]
        } else {
            // A blend that narrows to a point has nothing to close there.
            let across = |end: usize, from: usize| {
                let Some(cap) = caps.get(&(i, end)) else {
                    return vec![];
                };
                match notches.get(&(i, end)) {
                    None => vec![cap.walk(from)],
                    Some(n) if n.from == from => vec![n.walk(from), cap.walk(n.to)],
                    Some(n) => vec![cap.walk(from), n.walk(n.to)],
                }
            };
            let mut walk = vec![go(1, true)];
            walk.extend(across(1, tips[&(i, 1, 1)]));
            walk.push(go(0, false));
            walk.extend(across(0, tips[&(i, 0, 0)]));
            vec![walk]
        };
        let new = Face {
            sense: *sense,
            ..face(on[0], loops, *bounds)
        };
        out.faces.push(new);
    }
    out.faces.extend(extra_faces);
    // A hole or a pocket that no edge of a blend runs into may still lie inside one.
    let mut widths = Vec::new();
    for r in &rails[..edges.len()] {
        let e = &solid.edges[r.edge];
        let at = solid.sample(e, 0.5 * (e.range.0 + e.range.1))?.p;
        let s = r.path.nearest(&at)?;
        let [a, b] = [r.contact(0, s)?, r.contact(1, s)?];
        widths.push(2.0 * dist(&at, &a).max(dist(&at, &b)));
    }
    let touched = |e: usize| kept[e].is_none() || (0..2).any(|k| cut.contains_key(&(e, k)));
    for f in &solid.faces {
        for l in &f.loops {
            if l.iter().any(|c| touched(c.edge)) {
                continue;
            }
            let e = &solid.edges[l[0].edge];
            let p = solid.sample(e, 0.5 * (e.range.0 + e.range.1))?.p;
            for ((r, m), width) in rails.iter().zip(&made).zip(&widths) {
                if m.2.touches_ball(&p, *width) && r.covers(&p)? {
                    return refuse("a blend covers another part of the solid", p);
                }
            }
        }
    }
    crate::boolean::compact(&mut out);
    out.clear_poles()?;
    out.check()?;
    out.check_apart()?;
    Ok(Stage {
        solid: out,
        kept,
        caps: run_outs,
    })
}

/// The curve where two surfaces meet, from one vertex to another. They may be
/// tangent at either.
#[allow(clippy::type_complexity)]
pub(crate) fn joint(
    solid: &Solid,
    on: [usize; 2],
    ends: [usize; 2],
    room: &Bounds,
    size: f64,
) -> Result<([usize; 2], Curve, (f64, f64))> {
    let [a, b] = on.map(|s| &solid.surfaces[s].shape);
    let [p, q] = ends.map(|v| solid.vertices[v].p);
    let len = dist(&p, &q);
    let lost = Error::Touching {
        what: "a blend does not end cleanly on the next face",
        at: p,
    };
    let straight = (1..8).all(|k| {
        let x = along(&p, k as f64 / 8.0, &sub(&q, &p));
        [a, b]
            .iter()
            .all(|s| s.project(&x).distance.abs() < 1e-13 * size)
    });
    if straight {
        let line = Curve::line(a, b, p, q);
        let range = (0.0, line.length());
        return Ok((on, line, range));
    }
    let middle = scale(&add(&p, &q), &0.5);
    let matters = |c: &P, r: f64, _: bool| {
        // Where a freeform blend runs out, far past its edges, nothing is wanted.
        let used = r > 1e-3 * len || !a.runs_out(c) && !b.runs_out(c);
        let within = used && dist(c, &middle) < 0.75 * len + r;
        Ok(if within { Near::More } else { Near::Nothing })
    };
    let around = |pad: f64| {
        let mut near = Bounds::empty();
        near.include(&p, pad * len);
        near.include(&q, pad * len);
        near.overlap(room, 0.2 * len).unwrap_or(near)
    };
    let search = |pad: f64| {
        let near = around(pad);
        intersect_where(a, b, &near, size, CURVE_TOL * size, vec![], matters)
    };
    let part = |curve: Curve| -> Result<Option<([usize; 2], Curve, (f64, f64))>> {
        let place = |x: &P| curve.nearest(a, b, x, 1e-7 * size);
        let (Some((s, _)), Some((t, _))) = (place(&p)?, place(&q)?) else {
            return Ok(None);
        };
        let (curve, s, t) = if s <= t && !curve.closed || s < t && t - s < 0.5 * curve.length() {
            (curve, s, t)
        } else {
            let end = curve.length();
            let (mut s, mut t) = (s, t);
            let mut curve = curve;
            if !curve.closed || (t - s).rem_euclid(end) > 0.5 * end {
                curve = curve.reversed();
                (s, t) = (end - s, end - t);
            }
            if t < s {
                t += end;
            }
            (curve, s, t)
        };
        Ok(Some((on, curve, (s, t))))
    };
    // Mostly the curve can be followed from one end to the other. It is the one that is
    // asked for if it stays as close to both as that one has to.
    let direct = between(a, b, [p, q], &around(0.6), size, CURVE_TOL * size);
    let close = |c: &Curve, (s, t): (f64, f64)| {
        t - s < 1.5 * len
            && (c.nodes.iter()).all(|n| n.t < s || n.t > t || dist(&n.p, &middle) < 0.75 * len)
    };
    if let Some(Ok(Some(found))) = direct.map(part) {
        if close(&found.1, found.2) {
            return Ok(found);
        }
    }
    // The surfaces may touch at a place beside the curve that is asked for.
    let (curves, _) = match search(0.6) {
        Err(Error::Tangent { .. }) => search(0.3)?,
        found => found?,
    };
    for curve in curves {
        if let Some(found) = part(curve)? {
            return Ok(found);
        }
    }
    Err(lost)
}

impl Solid {
    /// Whether a face contains the start of its surface's `v`, told from the
    /// way its lowest edges face.
    pub(crate) fn base_of(&self, f: &Face) -> Result<bool> {
        let s = &self.surfaces[f.surface].shape;
        if !s.has_base() || f.loops.is_empty() {
            return Ok(f.base);
        }
        let outline = self.outline_of(f)?;
        if let Some(base) = outline.base_by_wraps()? {
            return Ok(base);
        }
        // Look along the line of `u` that the face's edges cross most squarely.
        // An edge that runs along such a line cannot tell its two sides.
        let mut best = (0.0, 0.0);
        for c in f.loops.iter().flatten() {
            let e = &self.edges[c.edge];
            for k in [0.31, 0.57, 0.83] {
                let x = self.sample(e, e.range.0 + k * (e.range.1 - e.range.0))?;
                let q = s.project(&x.p);
                let (su, sv) = s.tangents(q.u, q.v);
                let square = (u_rate(&su, &sv, &x.tangent) * norm(&su)).abs();
                if square > best.0 {
                    best = (square, q.u);
                }
            }
        }
        let rungs = self.rungs(s, &outline, best.1)?;
        let Some(first) = rungs.first().filter(|_| best.0 > 1e-6) else {
            return Err(Error::Inconsistent("a face has no edge across it"));
        };
        let covered = (first.up < 0.0) as u8 as f64;
        Ok(covered - outline.base_at(false, best.1) > 0.5)
    }

    /// Blend these edges, given by index. Edges that continue them smoothly are
    /// blended too.
    pub fn blended(&self, feature: &str, edges: &[usize], shape: &Shape) -> Result<Solid> {
        Ok(self.blended_kept(feature, edges, shape)?.0)
    }

    /// `blended`, and where the edges went that are still there.
    fn blended_kept(
        &self,
        feature: &str,
        edges: &[usize],
        shape: &Shape,
    ) -> Result<(Solid, Vec<Option<usize>>)> {
        shape.check()?;
        if edges.iter().any(|e| *e >= self.edges.len()) {
            return Err(Error::InvalidInput("there is no such edge"));
        }
        let _fit = crate::fit::from(&[self]);
        let mut solid = self.clone();
        let mut left = self.continued(edges)?;
        let mut round = 0;
        let mut kept: Vec<Option<usize>> = (0..self.edges.len()).map(Some).collect();
        while !left.is_empty() {
            let now = solid.first_blends(&left, shape)?;
            if now.len() < left.len() && matches!(shape, Shape::Varying(..)) {
                let e = &solid.edges[now[0]];
                let what = "a radius cannot vary where edges that stick out meet edges that go in";
                return refuse(what, solid.sample(e, e.range.0)?.p);
            }
            let name = format!("{feature}/{round}");
            let step = match stage(&solid, &now, &vec![shape; now.len()], &name) {
                // A blend may end on more than one face, or go past one.
                Err(e) => solid.blended_apart(&now, shape, &name).map_err(|_| e)?,
                step => step?,
            };
            let mut next: Vec<usize> = Vec::new();
            for e in left.iter().filter(|e| !now.contains(e)) {
                let Some(kept) = step.kept[*e] else {
                    let what = "a blend uses up an edge to be blended";
                    let e = &solid.edges[*e];
                    return refuse(what, solid.sample(e, 0.5 * (e.range.0 + e.range.1))?.p);
                };
                next.push(kept);
            }
            // An edge that a blend made between two edges still to be blended
            // continues them.
            for (v, cap) in &step.caps {
                let meets = |e: &&usize| solid.edges[**e].ends.is_some_and(|w| w.contains(v));
                let waiting = left.iter().filter(|e| !now.contains(e)).filter(meets);
                if waiting.count() == 2 {
                    next.push(*cap);
                }
            }
            for k in &mut kept {
                *k = k.and_then(|e| step.kept[e]);
            }
            solid = step.solid;
            left = next;
            round += 1;
        }
        Ok((solid, kept))
    }

    /// Blends where some have to go past the end of their walls. Those that do not, and
    /// share no corner with the others, are made as usual.
    fn blended_apart(&self, edges: &[usize], shape: &Shape, feature: &str) -> Result<Stage> {
        let mut groups: Vec<Vec<usize>> = Vec::new();
        for &edge in edges {
            let ends = |e: usize| self.edges[e].ends.into_iter().flatten();
            let joins = |g: &Vec<usize>| {
                g.iter()
                    .any(|e| ends(*e).any(|v| ends(edge).any(|w| v == w)))
            };
            let (with, mut apart): (Vec<_>, Vec<_>) = groups.into_iter().partition(joins);
            apart.push(with.into_iter().flatten().chain([edge]).collect());
            groups = apart;
        }
        let names: Vec<Vec<String>> = (groups.iter())
            .map(|g| g.iter().map(|e| self.edge_name(*e)).collect())
            .collect();
        let same = |edges: &[usize]| stage(self, edges, &vec![shape; edges.len()], feature);
        let mut start = Stage {
            solid: self.clone(),
            kept: (0..self.edges.len()).map(Some).collect(),
            caps: vec![],
        };
        let mut hard = edges.to_vec();
        if groups.len() > 1 {
            let (easy, rest): (Vec<_>, Vec<_>) = groups.into_iter().partition(|g| same(g).is_ok());
            let easy = easy.concat();
            if let (false, Ok(done)) = (easy.is_empty(), same(&easy)) {
                (start, hard) = (done, rest.concat());
            }
        }
        hard.sort();
        let made = match start.solid.cut_by_bars(self, &hard, shape, feature) {
            Ok(Some(made)) => made,
            _ => self.rolled(&start.solid, &hard, shape, feature)?,
        };
        // Past the end of a wall a blend goes on where nothing is left to blend. Two that
        // run into each other there would leave a ridge that neither of them has. They may
        // just meet on the wall between them.
        let near = 1e-7 * self.bounds.diagonal();
        let mut walls: Vec<usize> = (edges.iter())
            .flat_map(|e| self.edges[*e].between)
            .collect();
        walls.sort_unstable();
        walls.dedup();
        for e in &made.edges {
            let of = e.between.map(|w| &made.surfaces[w].name);
            let own = |g: &Vec<String>, w: &String| g.iter().any(|n| w.contains(n));
            if !of.iter().all(|w| w.starts_with(feature))
                || names.iter().any(|g| of.iter().all(|w| own(g, w)))
            {
                continue;
            }
            let p = made.sample(e, 0.5 * (e.range.0 + e.range.1))?.p;
            let on = |w: &usize| self.surfaces[*w].shape.project(&p).distance.abs() < 0.01 * near;
            if !walls.iter().any(on) {
                return refuse("two blends run into each other", p);
            }
        }
        // Where the edges went that are still there, and those at the ends of blends.
        let mut names: HashMap<String, Vec<usize>> = HashMap::new();
        for i in 0..made.edges.len() {
            names.entry(made.edge_name(i)).or_default().push(i);
        }
        let mut kept = vec![None; self.edges.len()];
        for (i, e) in self.edges.iter().enumerate() {
            let mut found = Vec::new();
            for &j in names.get(&self.edge_name(i)).into_iter().flatten() {
                let n = &made.edges[j];
                let p = made.sample(n, 0.5 * (n.range.0 + n.range.1))?.p;
                let on = self.nearest_on(e, &p, near)?;
                if on.is_some_and(|(_, d)| d < near) {
                    found.push(j);
                }
            }
            if let [j] = found[..] {
                kept[i] = Some(j);
            }
        }
        let mut caps = start.caps;
        for (_, cap) in &mut caps {
            // These edges are new in the first step.
            let name = start.solid.edge_name(*cap);
            match names.get(&name).map(Vec::as_slice) {
                Some([j]) => *cap = *j,
                _ => return refuse(NOT_YET, self.sample(&self.edges[edges[0]], 0.0)?.p),
            }
        }
        for &edge in &hard {
            for v in self.edges[edge].ends.into_iter().flatten() {
                let p = self.vertices[v].p;
                let mut best: Option<(f64, usize)> = None;
                for w in self.vertices[v].on.iter() {
                    if self.edges[edge].between.contains(w) {
                        continue;
                    }
                    let wall = &self.surfaces[*w].name;
                    for (j, e) in made.edges.iter().enumerate() {
                        let [a, b] = e.between.map(|s| &made.surfaces[s].name);
                        let blend = |n: &String| n.starts_with(feature);
                        if !(a == wall && blend(b) || b == wall && blend(a)) {
                            continue;
                        }
                        let d = made.sample(e, 0.5 * (e.range.0 + e.range.1))?.p;
                        let d = dist(&d, &p);
                        if d < 4.0 * shape.size().v && best.is_none_or(|b| d < b.0) {
                            best = Some((d, j));
                        }
                    }
                }
                caps.extend(best.map(|b| (v, b.1)));
            }
        }
        Ok(Stage {
            solid: made,
            kept,
            caps,
        })
    }

    /// Blend straight edges between flat faces by taking off, or filling in, what lies
    /// between each edge and its blend. The ends may run over any faces. `None` if the
    /// result has other new faces than the blends.
    fn cut_by_bars(
        &self,
        part: &Solid,
        edges: &[usize],
        shape: &Shape,
        feature: &str,
    ) -> Result<Option<Solid>> {
        let mut solid = self.clone();
        for (k, &edge) in edges.iter().enumerate() {
            let e = &part.edges[edge];
            let alone = |v: usize| {
                let here = |x: &&usize| part.edges[**x].ends.is_some_and(|w| w.contains(&v));
                edges.iter().filter(here).count() == 1
            };
            let flat = |s: &usize| part.surfaces[*s].shape.kind == Kind::Plane;
            if !e.between.iter().all(flat) || !e.ends.is_some_and(|v| v.into_iter().all(alone)) {
                return Ok(None);
            }
            let rail = Rail::new(part, edge, shape)?;
            let op = match rail.convex > 0.0 {
                true => Op::Difference,
                false => Op::Union,
            };
            let mut done = None;
            for longer in [2.0, 6.0, 20.0] {
                let name = format!("{feature}/{k}");
                let Some(bar) = rail.bar(&name, longer)? else {
                    return Ok(None);
                };
                let made = boolean(&solid, &bar, op)?;
                let new = |f: &Face| made.surfaces[f.surface].name.strip_prefix(&name);
                let roles: Vec<&str> = made.faces.iter().filter_map(new).collect();
                if roles.iter().any(|r| *r == "/start" || *r == "/end") {
                    continue;
                }
                let against = |s: &Solid| {
                    let walls = [0, 1].map(|i| rail.wall_plane(i));
                    let back = |f: &&Face| walls.iter().any(|w| s.lies_against(f, w));
                    s.faces.iter().filter(back).count()
                };
                let piece = match op {
                    Op::Union => boolean(&bar, &solid, Op::Difference)?,
                    _ => boolean(&bar, &solid, Op::Intersection)?,
                };
                let only = roles.iter().all(|r| *r == "/side2");
                // The blend has to touch both walls somewhere, and leave an edge there.
                let x = rail.section(0.5 * (rail.core.0 + rail.core.1))?;
                let way = unit(&cross(&plain(&x.out[0]), &plain(&x.out[1])));
                let touches = x.ends.iter().map(|q| piece.has_edge_along(&plain(q), &way));
                let touches = touches.collect::<Result<Vec<_>>>()?;
                if touches != [true, true] {
                    return Ok(None);
                }
                if !only || against(&made) > against(&solid) || piece.lumps() != 1 {
                    return Ok(None);
                }
                done = Some(made);
                break;
            }
            let Some(made) = done else {
                return Ok(None);
            };
            solid = made;
        }
        Ok(Some(solid))
    }

    /// Whether some edge runs along this line.
    fn has_edge_along(&self, q: &P, way: &P) -> Result<bool> {
        let near = 1e-7 * self.bounds.diagonal();
        for e in &self.edges {
            let mut on = true;
            for part in [0.0, 0.5, 1.0] {
                let t = e.range.0 + part * (e.range.1 - e.range.0);
                let d = sub(&self.sample(e, t)?.p, q);
                on &= norm(&cross(&d, way)) < near;
                if !on {
                    break;
                }
            }
            if on {
                return Ok(true);
            }
        }
        Ok(false)
    }

    /// Whether a face lies in this plane and looks the other way.
    fn lies_against(&self, f: &Face, plane: &(P, P)) -> bool {
        let s = &self.surfaces[f.surface].shape;
        let near = 1e-7 * self.bounds.diagonal();
        s.kind == Kind::Plane
            && f.sense * dot(&s.z, &plane.1) < -1.0 + 1e-9
            && dot(&sub(&s.origin, &plane.0), &plane.1).abs() < near
    }

    /// Number of parts that share no edge with each other.
    fn lumps(&self) -> usize {
        let mut of: Vec<usize> = (0..self.faces.len()).collect();
        let mut first: HashMap<usize, usize> = HashMap::new();
        fn root(of: &[usize], mut i: usize) -> usize {
            while of[i] != i {
                i = of[i];
            }
            i
        }
        for (i, f) in self.faces.iter().enumerate() {
            for c in f.loops.iter().flatten() {
                let j = *first.entry(c.edge).or_insert(i);
                let (a, b) = (root(&of, i), root(&of, j));
                of[a] = b;
            }
        }
        (0..of.len()).filter(|i| of[*i] == *i).count()
    }

    /// Blend several sets of edges, each with a shape of its own. Sets may
    /// share a corner of three edges in these ways. If two edges are blended and
    /// the third stays sharp, the two blends run into each other. If all three
    /// are and two have the same ball, the largest goes first and the others roll
    /// along it. Three chamfers of any size end on one facet.
    pub fn blended_each(&self, feature: &str, sets: &[(Vec<usize>, Shape)]) -> Result<Solid> {
        sets.iter().try_for_each(|(_, shape)| shape.check())?;
        // Sets of the same shape are one.
        let mut all: Vec<(Vec<usize>, Shape)> = Vec::new();
        for (edges, shape) in sets {
            match all.iter_mut().find(|x| x.1 == *shape) {
                Some(same) => same.0.extend(edges),
                None => all.push((edges.clone(), shape.clone())),
            }
        }
        let sets = &all[..];
        let _fit = crate::fit::from(&[self]);
        let mut order: Vec<usize> = (0..sets.len()).collect();
        order.sort_by(|a, b| sets[*b].1.size().v.total_cmp(&sets[*a].1.size().v));
        let mut at: Vec<Vec<(usize, usize)>> = vec![vec![]; self.vertices.len()];
        for (k, (edges, _)) in sets.iter().enumerate() {
            for e in self.continued(edges)? {
                for v in self.edges[e].ends.into_iter().flatten() {
                    at[v].push((k, e));
                }
            }
        }
        let mut into = false;
        let mut faceted = false;
        let straight = |s: &Shape| s.bulge().is_none();
        for (v, here) in at.iter().enumerate() {
            let Some(&(first, _)) = here.first() else {
                continue;
            };
            if here.iter().all(|x| x.0 == first) {
                continue;
            }
            let p = self.vertices[v].p;
            let not_yet = "blends of these sizes cannot share a corner yet";
            let degree = |v: &usize| {
                let ends = self.edges.iter().filter_map(|e| e.ends);
                ends.flatten().filter(|w| w == v).count()
            };
            let convex = here
                .iter()
                .map(|x| self.sticks_out(x.1))
                .collect::<Result<Vec<_>>>()?;
            if degree(&v) != 3 || convex.iter().any(|c| *c != convex[0]) {
                return refuse(not_yet, p);
            }
            if here.len() == 2 {
                into = true;
                continue;
            }
            if here.iter().all(|x| straight(&sets[x.0].1)) {
                faceted = true;
                continue;
            }
            // Two edges with the same ball, and one with a larger or a smaller one.
            let mut sizes: Vec<(f64, usize)> =
                here.iter().map(|x| (sets[x.0].1.size().v, x.0)).collect();
            sizes.sort_by(|a, b| b.0.total_cmp(&a.0));
            let round = here.iter().all(|x| matches!(sets[x.0].1, Shape::Round(_)));
            let equal = |i: usize, j: usize| sizes[i].1 == sizes[j].1;
            if !round || !(equal(0, 1) || equal(1, 2)) || sizes[0].0 <= sizes[2].0 {
                let what = "fillets of three sizes at a corner have no single shape";
                return refuse(what, p);
            }
        }
        if faceted {
            // All chamfers at once. The facet at a corner goes through three points where
            // two of them meet on a wall.
            let (mut edges, mut shapes) = (vec![], vec![]);
            for (own, shape) in sets {
                for e in self.continued(own)? {
                    if !straight(shape) || self.sticks_out(e)? != self.sticks_out(own[0])? {
                        let what = "blends of these sizes cannot share a corner yet";
                        return refuse(what, self.sample(&self.edges[e], self.edges[e].range.0)?.p);
                    }
                    edges.push(e);
                    shapes.push(shape);
                }
            }
            match stage(self, &edges, &shapes, feature) {
                Err(Error::Touching { what: NO_FACET, .. }) => into = true,
                made => return Ok(made?.solid),
            }
        }
        if !into {
            let mut solid = self.clone();
            let mut kept: Vec<Option<usize>> = (0..self.edges.len()).map(Some).collect();
            for k in order {
                let (edges, shape) = &sets[k];
                let lost = Error::InvalidInput("a larger blend uses up an edge to be blended");
                let edges: Option<Vec<usize>> = edges.iter().map(|e| kept[*e]).collect();
                let name = format!("{feature}/{k}");
                let (next, moved) = solid.blended_kept(&name, &edges.ok_or(lost)?, shape)?;
                solid = next;
                for e in &mut kept {
                    *e = e.and_then(|e| moved[e]);
                }
            }
            return Ok(solid);
        }
        // Blends that run into each other each take off, or fill in, their own.
        let mut out: Option<(Solid, bool)> = None;
        for (k, (edges, shape)) in sets.iter().enumerate() {
            for e in edges {
                let convex = self.sticks_out(*e)?;
                if out.as_ref().is_some_and(|x| x.1 != convex) {
                    let what = "blends of these sizes cannot share a corner yet";
                    return refuse(
                        what,
                        self.sample(&self.edges[*e], self.edges[*e].range.0)?.p,
                    );
                }
                if out.is_none() {
                    out = Some((self.clone(), convex));
                }
            }
            let one = self.blended(&format!("{feature}/{k}"), edges, shape)?;
            if let Some((all, convex)) = &mut out {
                let op = if *convex { Op::Intersection } else { Op::Union };
                *all = if k == 0 { one } else { boolean(all, &one, op)? };
            }
        }
        out.map(|x| x.0)
            .ok_or(Error::InvalidInput("there is no such edge"))
    }

    /// These edges with all that continue them smoothly, in order. An edge that sticks out
    /// does not go on in one that goes in.
    fn continued(&self, edges: &[usize]) -> Result<Vec<usize>> {
        let mut out = edges.to_vec();
        out.sort();
        out.dedup();
        let mut tips: Vec<Vec<(usize, P)>> = vec![vec![]; self.vertices.len()];
        for i in self.sharp_edges()? {
            let e = &self.edges[i];
            for (k, v) in e.ends.into_iter().flatten().enumerate() {
                let t = [e.range.0, e.range.1][k];
                tips[v].push((i, self.sample(e, t)?.tangent));
            }
        }
        let mut next = 0;
        while let Some(&i) = out.get(next) {
            next += 1;
            for v in self.edges[i].ends.into_iter().flatten() {
                let Some(&(_, way)) = tips[v].iter().find(|t| t.0 == i) else {
                    continue;
                };
                for (j, other) in &tips[v] {
                    if !out.contains(j)
                        && norm(&cross(&way, other)) < SMOOTH
                        && self.sticks_out(i)? == self.sticks_out(*j)?
                    {
                        out.push(*j);
                    }
                }
            }
        }
        out.sort();
        Ok(out)
    }

    /// Of the edges still to be blended, those to do first. Where edges that
    /// stick out meet edges that go in, the single one goes before the others.
    fn first_blends(&self, left: &[usize], shape: &Shape) -> Result<Vec<usize>> {
        let convex: HashMap<usize, bool> = left
            .iter()
            .map(|&e| Ok((e, self.sticks_out(e)?)))
            .collect::<Result<_>>()?;
        let _ = shape;
        let mut waits: Vec<usize> = Vec::new();
        for v in 0..self.vertices.len() {
            let at = |e: &&usize| self.edges[**e].ends.is_some_and(|w| w.contains(&v));
            let here: Vec<usize> = left.iter().filter(at).copied().collect();
            let (out, into): (Vec<usize>, Vec<usize>) = here.iter().partition(|e| convex[e]);
            if out.is_empty() || into.is_empty() {
                continue;
            }
            let later = if out.len() > into.len() { out } else { into };
            waits.extend(later);
        }
        // An edge that meets a waiting one of its own kind waits with it.
        loop {
            let ends = |e: usize| self.edges[e].ends;
            let more: Vec<usize> = left
                .iter()
                .copied()
                .filter(|e| !waits.contains(e))
                .filter(|&e| {
                    waits.iter().any(|&w| {
                        convex[&w] == convex[&e]
                            && ends(e).is_some_and(|x| {
                                ends(w).is_some_and(|y| x.iter().any(|v| y.contains(v)))
                            })
                    })
                })
                .collect();
            if more.is_empty() {
                break;
            }
            waits.extend(more);
        }
        let now: Vec<usize> = left
            .iter()
            .copied()
            .filter(|e| !waits.contains(e))
            .collect();
        if now.is_empty() {
            let at = self
                .sample(&self.edges[left[0]], self.edges[left[0]].range.0)?
                .p;
            return refuse("blends that stick out and go in meet all around", at);
        }
        Ok(now)
    }

    /// Edges where faces meet at an angle.
    pub fn sharp_edges(&self) -> Result<Vec<usize>> {
        let mut out = Vec::new();
        for (i, e) in self.edges.iter().enumerate() {
            let mut sharp = false;
            for k in [0.25, 0.5, 0.75] {
                let t = e.range.0 + k * (e.range.1 - e.range.0);
                let p = self.sample(e, t)?.p;
                let n = e.between.map(|s| self.surfaces[s].shape.project(&p).normal);
                sharp |= norm(&cross(&n[0], &n[1])) > SMOOTH;
            }
            if sharp {
                out.push(i);
            }
        }
        Ok(out)
    }

    /// The sharp edge that passes nearest to a point.
    pub fn edge_near(&self, p: &P) -> Result<usize> {
        let near = self
            .sharp_edges()?
            .into_iter()
            .map(|i| Ok((self.distance_to_edge(i, p)?, i)))
            .collect::<Result<Vec<_>>>()?;
        self.nearest(near, "two edges are equally near to the point")
    }

    /// The least entry, which must be the only one.
    pub fn nearest(&self, mut near: Vec<(f64, usize)>, tie: &'static str) -> Result<usize> {
        near.sort_by(|a, b| a.0.total_cmp(&b.0));
        match near[..] {
            [] => Err(Error::InvalidInput("the solid has nothing to choose from")),
            [a, b, ..] if b.0 - a.0 < 1e-9 * self.bounds.diagonal() => {
                Err(Error::InvalidInput(tie))
            }
            [a, ..] => Ok(a.1),
        }
    }

    /// The straight sharp edges within an angle of a direction, either way.
    pub fn edges_along(&self, way: &P, angle: f64) -> Result<Vec<usize>> {
        let way = unit(way);
        let mut out = Vec::new();
        for i in self.sharp_edges()? {
            let e = &self.edges[i];
            let at = |k: f64| {
                let t = e.range.0 + k * (e.range.1 - e.range.0);
                Ok(self.sample(e, t)?.tangent)
            };
            let (a, b, c) = (at(0.0)?, at(0.5)?, at(1.0)?);
            let straight = dist(&a, &b).max(dist(&b, &c)) < 1e-9;
            if straight && norm(&cross(&b, &way)).atan2(dot(&b, &way).abs()) <= angle {
                out.push(i);
            }
        }
        Ok(out)
    }

    /// How far a point is from an edge.
    pub fn distance_to_edge(&self, i: usize, p: &P) -> Result<f64> {
        let e = &self.edges[i];
        let (lo, hi) = e.range;
        let far = |t: f64| Ok(dist(&self.sample(e, t)?.p, p));
        let steps = 16;
        let step = (hi - lo) / steps as f64;
        let mut near = (f64::INFINITY, lo);
        for k in 0..=steps {
            let t = lo + step * k as f64;
            let d = far(t)?;
            if d < near.0 {
                near = (d, t);
            }
        }
        // Narrow the bracket around the best sample.
        let (mut a, mut b) = ((near.1 - step).max(lo), (near.1 + step).min(hi));
        for _ in 0..40 {
            let (x, y) = (a + (b - a) / 3.0, b - (b - a) / 3.0);
            if far(x)? < far(y)? {
                b = y;
            } else {
                a = x;
            }
        }
        Ok(far(0.5 * (a + b))?.min(near.0))
    }

    pub(crate) fn sticks_out(&self, edge: usize) -> Result<bool> {
        let e = &self.edges[edge];
        let mid = self.sample(e, 0.5 * (e.range.0 + e.range.1))?;
        let mut n = [[0.0; 3]; 2];
        for f in &self.faces {
            for c in f.loops.iter().flatten().filter(|c| c.edge == edge) {
                n[!c.forward as usize] = self.outward(f, &mid.p);
            }
        }
        Ok(dot(&cross(&n[0], &mid.tangent), &n[1]) < 0.0)
    }
}
