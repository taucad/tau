// Changed for Rev0, as README.md beside `src` says.
//! Bounded intersection of any two surfaces, and of a path with a surface.
//!
//! A signed distance changes by at most the distance travelled. That one fact
//! discards space that cannot hold an intersection.

use crate::curve::{crosses_cleanly, tangent_change, Curve, Junction, Lookup, Sample, LEAST_SINE};
use crate::error::{Error, Result};
use crate::fit;
use crate::stop;
use crate::surface::{Kind, Projection, Surface};
use crate::touch::{self, Held, Valley};
use crate::vec3::{add, along, cross, dist, dot, norm, scale, solve3, sub, unit, Bounds, P};
use std::cell::RefCell;
use std::collections::HashMap;
use std::f64::consts::TAU;

/// Smallest box or interval examined, relative to the model size.
const FLOOR: f64 = 1e-6;
/// The same in a slice across parallel surfaces, which only has two directions.
const THIN: f64 = 1e-9;
/// How many boxes of a slice may be smaller than `FLOOR`. A place where two surfaces
/// nearly touch takes few, but surfaces that run side by side take no end of them.
const MOST_TINY: usize = 1000;
/// How many boxes may lie next to a place where two surfaces touch. The end of a known
/// contact line takes few, but a whole line takes no end of them.
const MOST_TOUCHING: usize = 2000;
/// Padding for rounding in otherwise exact bounds, relative to the model size.
const ROUNDING: f64 = 1e-12;

/// How small a box or interval can get near `c`, relative to the model size. Beside a
/// point that a surface runs to, all looks alike at every size, and a miss shows only in
/// boxes smaller than itself.
fn floor_at(s: &Surface, c: &P, size: f64) -> f64 {
    if s.is_point(c, 1e-4 * size) {
        1e-5 * FLOOR
    } else {
        FLOOR
    }
}

/// Whether a gap between nearly parallel surfaces stays open within `r` of `c`.
/// The difference of the two distances vanishes wherever the surfaces meet, and
/// changes slowly where the normals agree.
fn apart(a: &Surface, b: &Surface, c: &P, r: f64) -> bool {
    let (pa, pb) = (a.project(c), b.project(c));
    let flip = dot(&pa.normal, &pb.normal).signum();
    let gap = (pa.distance - flip * pb.distance).abs();
    let turn = dist(&pa.normal, &scale(&pb.normal, &flip));
    if gap > r * (turn + a.normal_change(c, r) + b.normal_change(c, r)) {
        return true;
    }
    // Two of a kind that are almost one: their normals change together.
    let shift = sub(&b.origin, &a.origin);
    let shift = match (a.kind, b.kind) {
        (Kind::Sphere, Kind::Sphere) => norm(&shift),
        (Kind::Cylinder, Kind::Cylinder) if norm(&cross(&a.z, &b.z)) < 1e-13 => {
            norm(&cross(&shift, &a.z))
        }
        _ => return false,
    };
    // Distance from the nearer axis or centre.
    let from = (pa.distance + a.a).min(pb.distance + b.a) - r;
    flip > 0.0 && from > 0.0 && gap > r * shift / from
}

/// The nearest point of both surfaces, moving only along their normals.
fn drop_onto(a: &Surface, b: &Surface, mut x: P, limit: f64) -> Option<P> {
    let start = x;
    for _ in 0..30 {
        let (pa, pb) = (a.project(&x), b.project(&x));
        // Along the first surface towards the second. This keeps its digits where
        // the two are nearly parallel.
        let turn = cross(&pa.normal, &pb.normal);
        let sine = norm(&turn);
        if sine < LEAST_SINE {
            return None;
        }
        let side = unit(&cross(&turn, &pa.normal));
        let far = (dot(&pa.normal, &pb.normal) * pa.distance - pb.distance) / sine;
        let step = along(&scale(&pa.normal, &-pa.distance), far, &side);
        x = add(&x, &step);
        if dist(&x, &start) > limit {
            return None;
        }
        // Rounding moves the point more the flatter the surfaces cross, and the wider
        // the circles are that the point is measured from.
        let far = dist(&x, &a.origin).max(dist(&x, &b.origin));
        if norm(&step) < 1e-14 * (1.0 + norm(&x) + far) / sine {
            return Some(x);
        }
    }
    None
}

/// What there is to find around a point.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Near {
    Nothing,
    /// Only a contact line that is known.
    Known,
    More,
}

/// Every branch of the intersection of `a` and `b` that enters `bounds`.
/// Open branches run past the boundary.
pub fn intersect(
    a: &Surface,
    b: &Surface,
    bounds: &Bounds,
    size: f64,
    tol: f64,
) -> Result<Vec<Curve>> {
    Ok(intersect_where(a, b, bounds, size, tol, vec![], |_, _, _| Ok(Near::More))?.0)
}

/// Whether the normals of two surfaces may agree somewhere within `r` of `c`, as they do at
/// a junction. Each turns by no more than its bound on the way there.
fn may_hold_junction(a: &Surface, b: &Surface, feet: [&Projection; 2], c: &P, r: f64) -> bool {
    let [na, nb] = feet.map(|foot| foot.normal);
    let flip = dot(&na, &nb).signum();
    let turn = dist(&na, &scale(&nb, &flip));
    turn <= 1e-9 + a.normal_change(c, r) + b.normal_change(c, r)
}

/// Find the junction of two surfaces near `x`, if there is one.
///
/// On the first surface, the distance to the second is stationary where the
/// normals agree. The surfaces are tangent if that distance is also zero.
pub(crate) fn junction(a: &Surface, b: &Surface, mut x: P, size: f64) -> Result<Option<Junction>> {
    let start = x;
    let h = 1e-4 * size;
    let flip = dot(&a.project(&x).normal, &b.project(&x).normal).signum();
    // Both surfaces are asked about points close to the last one, so start from there.
    let feet = |x: &P, near: Option<&[Projection; 2]>| {
        let of = |s: &Surface, i: usize| s.project_near(x, near.map(|n| &n[i]));
        [of(a, 0), of(b, 1)]
    };
    let lean = |at: &[Projection; 2]| add(&at[1].normal, &scale(&at[0].normal, &-flip));
    let frame = |n: P| {
        let side = if n[0].abs() < 0.6 {
            [1.0, 0.0, 0.0]
        } else {
            [0.0, 1.0, 0.0]
        };
        let u = unit(&cross(&n, &side));
        (n, u, cross(&n, &u))
    };
    // Rate of `lean` as the point moves along `t`.
    let turning = |x: &P, at: &[Projection; 2], t: &P| {
        let [back, ahead] = [-h, h].map(|h| lean(&feet(&along(x, h, t), Some(at))));
        scale(&sub(&ahead, &back), &(0.5 / h))
    };
    let mut at = feet(&x, None);
    let mut last = f64::INFINITY;
    for _ in 0..12 {
        let (n, u, v) = frame(at[0].normal);
        let (off, d) = (lean(&at), at[0].distance);
        let (hu, hv) = (turning(&x, &at, &u), turning(&x, &at, &v));
        let row = |t: &P| add(&scale(&u, &dot(&hu, t)), &scale(&v, &dot(&hv, t)));
        let rhs = [-d, -dot(&off, &u), -dot(&off, &v)];
        // Rows have the size of a curvature, so scale them to compare.
        let rows = [n, scale(&row(&u), &size), scale(&row(&v), &size)];
        let Some(step) = solve3(&rows, [rhs[0], size * rhs[1], size * rhs[2]]) else {
            return Ok(None);
        };
        x = add(&x, &step);
        last = norm(&step);
        if dist(&x, &start) > 0.05 * size {
            return Ok(None);
        }
        at = feet(&x, Some(&at));
        if last < 1e-13 * size {
            break;
        }
    }
    if last > 1e-10 * size {
        return Ok(None);
    }
    let gap = at[1].distance.abs();
    if gap > fit::clear() * size {
        return Ok(None);
    }
    if gap > fit::now() * size {
        return Err(Error::Tangent { at: x });
    }
    // The gap between the surfaces is a quadratic form in the tangent plane.
    let (_, u, v) = frame(at[0].normal);
    let (hu, hv) = (turning(&x, &at, &u), turning(&x, &at, &v));
    let (p, q, r) = (
        dot(&hu, &u),
        0.5 * (dot(&hu, &v) + dot(&hv, &u)),
        dot(&hv, &v),
    );
    let (mean, half) = (0.5 * (p + r), (0.5 * (p - r)).hypot(q));
    let (high, low) = (mean + half, mean - half);
    let most = (a.normal_change(&x, h) + b.normal_change(&x, h)) / h;
    let least = high.abs().min(low.abs());
    if least < 1e-3 * most {
        return Ok(None);
    }
    let mut arms = Vec::new();
    if high > 0.0 && low < 0.0 {
        let angle = 0.5 * q.atan2(0.5 * (p - r));
        let main = along(&scale(&u, &angle.cos()), angle.sin(), &v);
        let other = along(&scale(&u, &-angle.sin()), angle.cos(), &v);
        let (s, t) = ((-low).sqrt(), high.sqrt());
        for (i, j) in [(1.0, 1.0), (-1.0, 1.0), (-1.0, -1.0), (1.0, -1.0)] {
            arms.push(unit(&along(&scale(&main, &(i * s)), j * t, &other)));
        }
    }
    Ok(Some(Junction {
        p: x,
        arms,
        ahead: vec![],
        reach: 0.2 * least / (most * most),
    }))
}

/// Where a surface runs to a point on another one, there is no normal to go by. Each
/// curve leaves along a line of the first surface that leaves along the second.
fn tips(a: &Surface, b: &Surface, size: f64) -> Vec<Junction> {
    let same = |p: &P, q: &P| dist(p, q) <= 1e-6 * size;
    let mut out: Vec<Junction> = Vec::new();
    for (a, b) in [(a, b), (b, a)] {
        for tip in a.points() {
            let on = b.project(&tip).distance.abs() <= fit::now() * size;
            if on && !out.iter().any(|j| same(&j.p, &tip)) {
                out.extend(tip_junction(a, b, tip, size));
            }
        }
    }
    out
}

fn tip_junction(a: &Surface, b: &Surface, p: P, size: f64) -> Option<Junction> {
    let points = b.points();
    let other = points.iter().find(|q| dist(q, &p) <= 1e-6 * size);
    let normal = b.project(&p).normal;
    // How fast the line of `a` at `u` leaves `b`.
    let rise = |u: f64| -> Option<f64> {
        let way = a.leaving(&p, u)?;
        let Some(q) = other else {
            return Some(dot(&way, &normal));
        };
        let at = |step: f64| b.project(&along(q, step, &way)).distance / step;
        let step = 1e-5 * size;
        Some(2.0 * at(0.5 * step) - at(step))
    };
    const COUNT: usize = 180;
    let at = |k: usize| TAU * (k as f64 + 0.5) / COUNT as f64;
    let rises = (0..=COUNT)
        .map(|k| rise(at(k)))
        .collect::<Option<Vec<f64>>>()?;
    // Wherever they are this clear of each other or cross at this slope, they still do
    // so a little away from the tip.
    let steep = |w: &[f64]| {
        let (mean, slope) = (0.5 * (w[0] + w[1]), (w[1] - w[0]) * COUNT as f64 / TAU);
        mean.hypot(slope)
    };
    let least = rises.windows(2).map(steep).fold(1.0, f64::min);
    if least < 1e-3 {
        return None;
    }
    let mut arms = Vec::new();
    for (k, w) in rises.windows(2).enumerate() {
        if (w[0] > 0.0) == (w[1] > 0.0) {
            continue;
        }
        let (mut lo, mut hi) = (at(k), at(k + 1));
        for _ in 0..60 {
            let mid = 0.5 * (lo + hi);
            if (rise(mid)? > 0.0) == (w[0] > 0.0) {
                lo = mid;
            } else {
                hi = mid;
            }
        }
        arms.push(a.leaving(&p, 0.5 * (lo + hi))?);
    }
    let bends = |s: &Surface, tip: bool, r: f64| match tip {
        true => s.sway(&p, r),
        false => s.normal_change(&p, r),
    };
    let mut reach = 0.05 * size;
    while bends(a, true, reach) + bends(b, other.is_some(), reach) > 0.2 * least {
        reach *= 0.5;
        if reach < 1e-5 * size {
            return None;
        }
    }
    Some(Junction {
        p,
        arms,
        ahead: vec![],
        reach,
    })
}

/// Whether a ball is beside a tip of `a`, where that stands on `b` and all else
/// of `a` near it lies to one side of `b`.
fn on_tip(a: &Surface, b: &Surface, c: &P, r: f64, size: f64) -> bool {
    a.points().iter().any(|tip| {
        let far = dist(c, tip) + r;
        if far > 1e-3 * size {
            return false;
        }
        let foot = b.project(tip);
        foot.distance.abs() <= fit::now() * size
            && a.clearance(tip, &foot.normal, far) > 1e-3 + b.normal_change(tip, far)
    })
}

/// The part of the line through `p` along `way` that lies in a box.
fn clip(bounds: &Bounds, p: &P, way: &P) -> Option<(f64, f64)> {
    let mut span = (f64::NEG_INFINITY, f64::INFINITY);
    for i in 0..3 {
        if way[i].abs() < 1e-15 {
            if p[i] < bounds.lo[i] || p[i] > bounds.hi[i] {
                return None;
            }
            continue;
        }
        let ends = [bounds.lo[i], bounds.hi[i]].map(|x| (x - p[i]) / way[i]);
        span.0 = span.0.max(ends[0].min(ends[1]));
        span.1 = span.1.min(ends[0].max(ends[1]));
    }
    (span.0 <= span.1).then_some(span)
}

/// A point on each stretch of a line, given as chords, that lies in a box.
fn stretches(line: &[[P; 2]], bounds: &Bounds) -> Vec<P> {
    let mut out = Vec::new();
    // Where the last chord ended, if that was in the box.
    let mut last = None;
    for [from, to] in line {
        let len = dist(from, to);
        let way = unit(&sub(to, from));
        let part = clip(bounds, from, &way).map(|(lo, hi)| (lo.max(0.0), hi.min(len)));
        let part = part.filter(|(lo, hi)| lo <= hi);
        if let Some((lo, hi)) = part.filter(|p| last != Some(*from) || p.0 > 0.0) {
            out.push(along(from, 0.5 * (lo + hi), &way));
        }
        last = part.filter(|p| p.1 >= len).map(|_| *to);
    }
    out
}

/// How many times to look closer along a line at what may be a known contact, or nothing.
const CLOSER: usize = 50;

/// Whether anything along the line through `c` matters within `r` of it.
fn line_matters(
    c: &P,
    way: &P,
    r: f64,
    bounds: &Bounds,
    size: f64,
    matters: &impl Fn(&P, f64, bool) -> Result<Near>,
) -> Result<bool> {
    let far = |t: f64| along(c, t, way);
    let margin = [0, 1, 2].map(|i| (bounds.lo[i] - r, bounds.hi[i] + r));
    let wide = Bounds {
        lo: margin.map(|m| m.0),
        hi: margin.map(|m| m.1),
    };
    let mut open: Vec<(f64, f64)> = clip(&wide, c, way).into_iter().collect();
    let mut closer = 0;
    while let Some((lo, hi)) = open.pop() {
        let (t, reach) = (0.5 * (lo + hi), 0.5 * (hi - lo));
        if matters(&far(t), reach.hypot(r), false)? != Near::More {
            continue;
        }
        if reach <= r.max(1e-3 * size) {
            // Unless a known contact line runs along all of it that the faces reach.
            let mut known = false;
            for t in [lo, t, hi] {
                match matters(&far(t), r, false)? {
                    Near::More => return Ok(true),
                    Near::Known => known = true,
                    Near::Nothing => {}
                }
            }
            if known {
                continue;
            }
            // Looking closer may show that nothing is there. Next to a long line that the
            // faces just miss, there would be no end to it.
            if reach <= r || closer == CLOSER {
                return Ok(true);
            }
            closer += 1;
        }
        open.extend([(lo, t), (t, hi)]);
    }
    Ok(false)
}

/// Points on the lines where two surfaces meet that both slide along `way`.
/// One slice across it shows them all.
fn slice(
    a: &Surface,
    b: &Surface,
    way: &P,
    bounds: &Bounds,
    size: f64,
    matters: &impl Fn(&P, f64, bool) -> Result<Near>,
) -> Result<Vec<P>> {
    let side = if way[0].abs() < 0.6 {
        [1.0, 0.0, 0.0]
    } else {
        [0.0, 1.0, 0.0]
    };
    let x = unit(&cross(&side, way));
    let y = cross(way, &x);
    let mid = bounds.center();
    let mut half = [0.0_f64; 2];
    for c in bounds.corners() {
        let d = along(&c, -1.0, &mid);
        half = [
            half[0].max(dot(&d, &x).abs()),
            half[1].max(dot(&d, &y).abs()),
        ];
    }
    let mut out = Vec::new();
    let mut tiny = 0;
    let mut stack = vec![([0.0; 2], half)];
    while let Some((at, half)) = stack.pop() {
        let c = along(&along(&mid, at[0], &x), at[1], &y);
        let r = half[0].hypot(half[1]);
        let reach = r + ROUNDING * size;
        let (pa, pb) = (a.project(&c), b.project(&c));
        if pa.distance.abs() > reach || pb.distance.abs() > reach || apart(a, b, &c, reach) {
            continue;
        }
        if crosses_cleanly(a, b, &c, 3.0 * r) {
            let found = drop_onto(a, b, c, 3.0 * r).filter(|q| dist(q, &c) <= 2.0 * r);
            if let Some(q) = found {
                if let Some((lo, hi)) = clip(bounds, &q, way) {
                    out.push(along(&q, 0.5 * (lo + hi), way));
                }
            }
            continue;
        }
        // The faces cannot be told apart much closer than this. Look at them
        // again only before giving up.
        let depth = (size / r).log2();
        let look = r > 2e-4 * size && depth.rem_euclid(3.0) < 1.0;
        tiny += (r < FLOOR * size) as usize;
        let last = r < THIN * size || tiny > MOST_TINY;
        let look = look || last || (0.5..1.0).contains(&(r / (FLOOR * size)));
        if look && !line_matters(&c, way, r, bounds, size, matters)? {
            continue;
        }
        if r < FLOOR * size {
            // Where they touch, rounding alone makes them cross next to it.
            let gap = |x: &P| a.project(x).distance.abs().max(b.project(x).distance.abs());
            let at = touch::beside(a, b, &c, size).filter(|x| gap(x) <= ROUNDING * size);
            if let Some(at) = at {
                return Err(Error::Tangent { at });
            }
        }
        if last {
            let inside = clip(bounds, &c, way).map(|(lo, hi)| 0.5 * (lo + hi));
            let at = along(&c, inside.unwrap_or(0.0), way);
            return Err(Error::Tangent { at });
        }
        let i = (half[1] > half[0]) as usize;
        let mut half = half;
        half[i] *= 0.5;
        for s in [-1.0, 1.0] {
            let mut at = at;
            at[i] += s * half[i];
            stack.push((at, half));
        }
    }
    Ok(out)
}

/// A line, or an ellipse from its centre and two half axes.
enum Conic {
    Line { from: P, dir: P },
    Ellipse { center: P, axes: [P; 2] },
}

impl Conic {
    /// A point on each stretch inside `bounds`.
    fn enter(&self, bounds: &Bounds) -> Vec<P> {
        match self {
            Conic::Line { from, dir } => {
                let (mut lo, mut hi) = (f64::NEG_INFINITY, f64::INFINITY);
                for i in 0..3 {
                    if dir[i] == 0.0 {
                        if from[i] < bounds.lo[i] || from[i] > bounds.hi[i] {
                            return vec![];
                        }
                        continue;
                    }
                    let a = (bounds.lo[i] - from[i]) / dir[i];
                    let b = (bounds.hi[i] - from[i]) / dir[i];
                    (lo, hi) = (lo.max(a.min(b)), hi.min(a.max(b)));
                }
                if lo > hi {
                    return vec![];
                }
                vec![along(from, 0.5 * (lo + hi), dir)]
            }
            Conic::Ellipse { center, axes } => {
                let at = |t: f64| {
                    let (sin, cos) = t.sin_cos();
                    along(&along(center, cos, &axes[0]), sin, &axes[1])
                };
                // Where it crosses the planes of the box.
                let mut stops = vec![0.0];
                for i in 0..3 {
                    let (x, y) = (axes[0][i], axes[1][i]);
                    for side in [bounds.lo[i], bounds.hi[i]] {
                        let share = (side - center[i]) / x.hypot(y);
                        if share.abs() <= 1.0 {
                            let (mid, half) = (y.atan2(x), share.acos());
                            stops.extend([mid - half, mid + half].map(|t| t.rem_euclid(TAU)));
                        }
                    }
                }
                stops.sort_by(f64::total_cmp);
                stops.push(TAU);
                let middles = stops.windows(2).map(|w| at(0.5 * (w[0] + w[1])));
                middles.filter(|p| bounds.contains(p)).collect()
            }
        }
    }
}

/// The intersection of two planes, cylinders or spheres where it is a line or
/// an ellipse that they clearly cross in. `None` for all else.
fn conics(a: &Surface, b: &Surface, size: f64) -> Option<Vec<Conic>> {
    // Closer than this to being tangent takes a careful look.
    let (least, gap) = (1e-3 * size, (10.0 * fit::now()).max(1e-6) * size);
    let (a, b) = if b.kind == Kind::Plane {
        (b, a)
    } else {
        (a, b)
    };
    let offset = sub(&b.origin, &a.origin);
    let lines = |points: Vec<P>, dir: P| {
        let line = |from| Conic::Line { from, dir };
        Some(points.into_iter().map(line).collect())
    };
    match (a.kind, b.kind) {
        (Kind::Plane, Kind::Plane) => {
            let dir = cross(&a.z, &b.z);
            let sine = norm(&dir);
            // Rounding moves the line by this much more than it moves the planes.
            if sine * fit::now() < 1e-14 {
                return None;
            }
            let dir = scale(&dir, &(1.0 / sine));
            let across = cross(&a.z, &dir);
            let step = dot(&offset, &b.z) / dot(&across, &b.z);
            lines(vec![along(&a.origin, step, &across)], dir)
        }
        (Kind::Plane, Kind::Cylinder) => {
            let (height, slope) = (dot(&offset, &a.z), dot(&a.z, &b.z));
            if slope.abs() < 1e-13 {
                let half = b.a * b.a - height * height;
                if height.abs() > b.a + gap {
                    return Some(vec![]);
                }
                let half = half.max(0.0).sqrt();
                if half < least.max(1e-3 * b.a) {
                    return None;
                }
                let foot = along(&b.origin, -height, &a.z);
                let side = cross(&a.z, &b.z);
                let points = [-half, half].map(|h| along(&foot, h, &side));
                return lines(points.to_vec(), b.z);
            }
            if slope.abs() < 0.1 {
                return None;
            }
            // Slide the circle around the axis along it, onto the plane.
            let drop = |v: &P| along(v, -dot(v, &a.z) / slope, &b.z);
            Some(vec![Conic::Ellipse {
                center: along(&b.origin, -height / slope, &b.z),
                axes: [&b.x, &b.y].map(|v| scale(&drop(v), &b.a)),
            }])
        }
        (Kind::Plane, Kind::Sphere) => {
            let height = dot(&offset, &a.z);
            if height.abs() > b.a + gap {
                return Some(vec![]);
            }
            let radius = (b.a * b.a - height * height).max(0.0).sqrt();
            if radius < least.max(1e-3 * b.a) {
                return None;
            }
            Some(vec![Conic::Ellipse {
                center: along(&b.origin, -height, &a.z),
                axes: [&a.x, &a.y].map(|v| scale(v, &radius)),
            }])
        }
        (Kind::Cylinder, Kind::Cylinder) => {
            if norm(&cross(&a.z, &b.z)) > 1e-13 {
                return None;
            }
            let way = along(&offset, -dot(&offset, &a.z), &a.z);
            let far = norm(&way);
            if far > a.a + b.a + gap || far < (a.a - b.a).abs() - gap {
                return Some(vec![]);
            }
            let ahead = 0.5 * (far * far + a.a * a.a - b.a * b.a) / far;
            let half = (a.a * a.a - ahead * ahead).max(0.0).sqrt();
            let sine = half * far / (a.a * b.a);
            // How far they pass each other between the two lines. This also
            // turns away cylinders around one axis.
            let deep = (a.a + b.a - far).min(far - (a.a - b.a).abs());
            let clear = half >= least && sine >= 1e-3 || deep > 2.0 * fit::now() * size;
            if !(clear && sine > 1e-6) {
                return None;
            }
            let way = scale(&way, &(1.0 / far));
            let side = cross(&a.z, &way);
            let foot = along(&a.origin, ahead, &way);
            let points = [-half, half].map(|h| along(&foot, h, &side));
            lines(points.to_vec(), a.z)
        }
        _ => None,
    }
}

/// `intersect`, but what lies inside balls that do not `matter` is ignored. Also
/// returns the junctions of the curves, and points where the surfaces only touch. Some
/// `junctions` may be known before.
///
/// `matters` may say `More` without looking closely, unless its last argument is true.
pub fn intersect_where(
    a: &Surface,
    b: &Surface,
    bounds: &Bounds,
    size: f64,
    tol: f64,
    mut junctions: Vec<Junction>,
    matters: impl Fn(&P, f64, bool) -> Result<Near>,
) -> Result<(Vec<Curve>, Vec<Junction>)> {
    let mut seeds: Vec<P> = Vec::new();
    // Each box with the size of the last one around it where a junction was looked for.
    let mut stack = vec![(*bounds, f64::INFINITY)];
    let mut stuck: Vec<P> = Vec::new();
    // Surfaces that both slide along a line meet in lines like it.
    let across = Some(unit(&cross(&a.z, &b.z)));
    let mut ways = [a.run(), b.run(), across].into_iter().flatten();
    let way = ways.find(|z| a.slides(z) && b.slides(z));
    if let Some(known) = conics(a, b, size) {
        stack.clear();
        for p in known.iter().flat_map(|c| c.enter(bounds)) {
            // Take out what rounding leaves. That is more the flatter they cross.
            let sine = norm(&cross(&a.project(&p).normal, &b.project(&p).normal));
            let left = 1e-9_f64.max(1e-15 / sine) * size;
            seeds.push(drop_onto(a, b, p, left).ok_or(Error::Tangent { at: p })?);
        }
    } else if let Some(way) = &way {
        seeds = slice(a, b, way, bounds, size, &matters)?;
        stack.clear();
    } else if let Some(line) = a
        .cut_across(b, 1e-4 * size)
        .or(b.cut_across(a, 1e-4 * size))
    {
        stack.clear();
        for p in stretches(&line, bounds) {
            let q = drop_onto(a, b, p, 1e-2 * size).ok_or(Error::Tangent { at: p })?;
            if !a.runs_out(&q) && !b.runs_out(&q) {
                seeds.push(q);
            }
        }
    }
    if let Some(way) = way.filter(|_| !seeds.is_empty()) {
        // Next to a known contact line there is nothing more to find.
        let r = 0.002 * size / 512.0;
        let mut kept = Vec::new();
        // A freeform surface may go on past its end to where they cross.
        let used = |q: &P| {
            let (lo, hi) = clip(bounds, q, &way).unwrap_or((0.0, 0.0));
            let on = (0..=8).map(|k| along(q, lo + (hi - lo) * k as f64 / 8.0, &way));
            let mut on = std::iter::once(*q).chain(on);
            on.find(|p| !a.runs_out(p) && !b.runs_out(p))
        };
        for q in seeds.iter().filter_map(used) {
            if line_matters(&q, &way, r, bounds, size, &matters)? {
                // Two lines this close to each other are one contact.
                if let Some(at) = touch::beside(a, b, &q, size) {
                    return Err(Error::Tangent { at });
                }
                kept.push(q);
            }
        }
        seeds = kept;
    }
    let near = |j: &Junction| !stack.is_empty() && bounds.touches_ball(&j.p, j.reach);
    let points: Vec<Junction> = tips(a, b, size).into_iter().filter(near).collect();
    junctions.extend(points.iter().filter(|j| !j.arms.is_empty()).cloned());
    let floor = |c: &P| {
        size * [a, b]
            .map(|s| floor_at(s, c, size))
            .into_iter()
            .fold(FLOOR, f64::min)
    };
    let mut valleys: Vec<Valley> = Vec::new();
    // Boxes that found none. Smaller ones may lie closer to it.
    let mut plain: Vec<(P, f64)> = Vec::new();
    // Where a junction at which the surfaces part slowly was looked for.
    let mut flat: Vec<P> = Vec::new();
    let mut touching = 0;
    while let Some((cell, mut sought)) = stack.pop() {
        stop::check()?;
        let c = cell.center();
        let r = 0.5 * cell.diagonal();
        let reach = r + ROUNDING * size;
        let (pa, pb) = (a.project(&c), b.project(&c));
        if pa.distance.abs() > reach || pb.distance.abs() > reach || apart(a, b, &c, reach) {
            continue;
        }
        let mut known = junctions.iter().chain(&points);
        if known.any(|j| dist(&j.p, &c) + r < j.reach) {
            continue;
        }
        if crosses_cleanly(a, b, &c, 3.0 * r) {
            // One arc at most. If it enters the cell it passes within 2r.
            let Some(q) = drop_onto(a, b, c, 3.0 * r).filter(|q| dist(q, &c) <= 2.0 * r) else {
                continue;
            };
            if bounds.contains(&q) {
                let wanted = matters(&c, r, true)? != Near::Nothing;
                if wanted && !a.runs_out(&q) && !b.runs_out(&q) {
                    seeds.push(q);
                }
                continue;
            }
            if r < FLOOR * size {
                continue;
            }
        } else {
            if r < 0.002 * size {
                // From inside a box that led nowhere the search mostly ends at the same
                // place, so look again only once the box is much smaller, or the last one.
                let again = 4.0 * r < sought || r < floor(&c);
                // The box that holds it may count as crossed cleanly, and then only those
                // around it look. They have to see that far.
                let found = match again && may_hold_junction(a, b, [&pa, &pb], &c, 4.0 * r) {
                    true => junction(a, b, c, size)?,
                    false => None,
                };
                if again {
                    sought = r;
                }
                if let Some(j) = found {
                    let known = junctions.iter().any(|k| dist(&k.p, &j.p) < 1e-7 * size);
                    if !known && bounds.contains(&j.p) {
                        junctions.push(j);
                        // Look at this cell again with the junction known.
                        stack.push((cell, sought));
                        continue;
                    }
                }
            }
            if on_tip(a, b, &c, r, size) || on_tip(b, a, &c, r, size) {
                continue;
            }
            if matters(&c, r, false)? != Near::More {
                continue;
            }
            if stuck.iter().any(|p| dist(p, &c) < 0.01 * size) {
                continue;
            }
            if r < 0.01 * size {
                let known = valleys.iter().any(|v| v.passes(&c))
                    || plain
                        .iter()
                        .any(|(p, big)| dist(p, &c) < 2.0 * big && r > 0.6 * big);
                if !known {
                    // Without a curve to each side where it says so, it is not to be trusted.
                    let follow = || {
                        let new = Valley::follow(a, b, &c, bounds, size)?;
                        let sides = new.sides().into_iter();
                        let beside = sides.map(|(p, half)| drop_onto(a, b, p, half));
                        Some((beside.collect::<Option<Vec<P>>>()?, new))
                    };
                    if let Some((beside, new)) = follow() {
                        for q in beside {
                            let wanted = bounds.contains(&q)
                                && matters(&q, new.step, true)? != Near::Nothing;
                            if wanted && !a.runs_out(&q) && !b.runs_out(&q) {
                                seeds.push(q);
                            }
                        }
                        valleys.push(new);
                    } else {
                        plain.push((c, r));
                    }
                }
                if r < 0.002 * size {
                    let seen = flat.iter().any(|p| dist(p, &c) < 0.02 * size);
                    if !seen {
                        flat.push(c);
                        if let Some(j) = touch::flat_junction(a, b, &c, size) {
                            if bounds.contains(&j.p) {
                                junctions.push(j);
                                stack.push((cell, sought));
                                continue;
                            }
                        }
                    }
                }
                let mut done = false;
                for (held, x) in valleys.iter().filter_map(|v| v.knows(a, b, &c, r, size)) {
                    done |= match held {
                        Held::Clear => true,
                        Held::Touch if matters(&x, ROUNDING * size, false)? != Near::More => true,
                        Held::Touch => {
                            // A contact line that is not known yet, or the end of one.
                            touching += 1;
                            if touching > MOST_TOUCHING {
                                return Err(Error::Tangent { at: x });
                            }
                            false
                        }
                        Held::Open => false,
                    };
                }
                if done {
                    continue;
                }
            }
            if r < floor(&c) {
                // Where a contact line ends or crosses another curve, nothing tells
                // its direction. Look for a clearer place on it.
                if touch::beside(a, b, &c, size).is_some() {
                    return Err(Error::Tangent { at: c });
                }
                stuck.push(c);
                continue;
            }
        }
        stack.extend(cell.split().into_iter().map(|part| (part, sought)));
    }
    if let Some(at) = stuck.first() {
        return Err(Error::Tangent { at: *at });
    }
    let mut found: Vec<Curve> = Vec::new();
    for j in &junctions {
        for (k, arm) in j.arms.iter().enumerate() {
            let ahead = j.ahead.get(k);
            let ends_here = |c: &Curve| {
                if let Some(ahead) = ahead {
                    let ends = [0, c.nodes.len() - 1].map(|i| dist(&c.nodes[i].p, &j.p));
                    return ends.iter().any(|d| *d < 1e-7 * size)
                        && matches!(c.nearest(a, b, ahead, 1e-7 * size), Ok(Some(_)));
                }
                let (s, e) = (&c.nodes[0], &c.nodes[c.nodes.len() - 1]);
                let same = |p: &P, d: P| dist(p, &j.p) < 1e-7 * size && dot(&d, arm) > 1.0 - 1e-6;
                same(&s.p, s.tangent) || same(&e.p, scale(&e.tangent, &-1.0))
            };
            if !found.iter().any(ends_here) {
                found.push(Curve::arm(
                    a,
                    b,
                    j,
                    *arm,
                    ahead.copied(),
                    bounds,
                    tol,
                    &junctions,
                    &valleys,
                )?);
            }
        }
    }
    // Seeds that no curve so far passes through start a new one.
    let mut checked = 0;
    let mut started = None;
    loop {
        for curve in &found[checked..] {
            let known = Lookup::new(curve);
            let mut left = Vec::new();
            for q in seeds {
                if !known.holds(a, b, &q, fit::now() * size)? {
                    left.push(q);
                }
            }
            seeds = left;
        }
        checked = found.len();
        let Some(q) = seeds.first() else {
            return Ok((found, junctions));
        };
        // The last curve started here, and does not come through.
        if started == Some(*q) {
            return Err(Error::Tangent { at: *q });
        }
        started = Some(*q);
        let straight = way.and_then(|way| {
            let (lo, hi) = clip(bounds, q, &way)?;
            // A freeform surface goes on for less than that past its end.
            let holds = |s: &Surface, p: &P| {
                s.project(p).distance.abs() <= fit::now() * size && !s.runs_out(p)
            };
            let past = |t: f64, side: f64| {
                let both = |t: f64| {
                    let p = along(q, t, &way);
                    (holds(a, &p) && holds(b, &p)).then_some(p)
                };
                let further = (0..40).find_map(|k| both(t + side * 0.1 * size * 0.5_f64.powi(k)));
                // A low wall ends before the bounds do.
                let (mut on, mut off) = (both(0.0)?, (0.0, t));
                for _ in 0..if further.is_some() { 0 } else { 40 } {
                    let mid = 0.5 * (off.0 + off.1);
                    match both(mid) {
                        Some(p) => (on, off.0) = (p, mid),
                        None => off.1 = mid,
                    }
                }
                Some(further.unwrap_or(on))
            };
            Some(Curve::line(a, b, past(lo, -1.0)?, past(hi, 1.0)?))
        });
        found.push(match straight {
            Some(curve) => curve,
            None => Curve::trace_along(a, b, *q, bounds, tol, &[], &valleys)?,
        });
    }
}

/// The curve along which two surfaces meet from `p` to `q`, both known to be on it. This
/// only follows the one, where `intersect_where` has to look everywhere. There is none
/// where that does not get there without doubt.
pub(crate) fn between(
    a: &Surface,
    b: &Surface,
    [p, q]: [P; 2],
    bounds: &Bounds,
    size: f64,
    tol: f64,
) -> Option<Curve> {
    let near = |x: &P, y: &P| dist(x, y) < 1e-7 * size;
    let tips = [a, b].into_iter().flat_map(Surface::points);
    if tips.into_iter().any(|t| near(&t, &p) || near(&t, &q)) {
        return None;
    }
    let mut met = Vec::new();
    for x in [p, q] {
        met.extend(junction(a, b, x, size).ok()?.filter(|j| near(&j.p, &x)));
    }
    let way = unit(&sub(&q, &p));
    let Some(j) = met.first() else {
        let middle = scale(&add(&p, &q), &0.5);
        let seed = drop_onto(a, b, middle, 0.25 * dist(&p, &q))?;
        return Curve::trace_along(a, b, seed, bounds, tol, &[], &[]).ok();
    };
    let way = scale(&way, &if near(&j.p, &p) { 1.0 } else { -1.0 });
    let ahead = |x: &&P| dot(x, &way);
    let arm = j.arms.iter().max_by(|x, y| ahead(x).total_cmp(&ahead(y)))?;
    Curve::arm(a, b, j, *arm, None, bounds, tol, &met, &[]).ok()
}

/// Something that can be cut by a surface.
pub trait Path {
    fn at(&self, t: f64) -> Result<Sample>;
    /// Largest turn of the tangent within `r` of `c`.
    fn turn(&self, c: &P, r: f64) -> f64;
    /// The surfaces that the path runs on.
    fn walls(&self) -> Option<[&Surface; 2]> {
        None
    }
}

/// A straight probe.
pub struct Line {
    pub from: P,
    pub dir: P,
}

impl Path for Line {
    fn at(&self, t: f64) -> Result<Sample> {
        Ok(Sample {
            p: along(&self.from, t, &self.dir),
            tangent: self.dir,
            speed: 1.0,
        })
    }
    fn turn(&self, _: &P, _: f64) -> f64 {
        0.0
    }
}

/// A curve together with its surfaces.
pub struct Bound<'a> {
    pub curve: &'a Curve,
    pub a: &'a Surface,
    pub b: &'a Surface,
    /// Places on it that were asked for, by the bits of their number. One curve is compared
    /// with many surfaces, and halved at the same places each time.
    seen: RefCell<HashMap<u64, Sample>>,
}

impl<'a> Bound<'a> {
    pub fn new(curve: &'a Curve, a: &'a Surface, b: &'a Surface) -> Self {
        let seen = RefCell::default();
        Bound { curve, a, b, seen }
    }
}

impl Path for Bound<'_> {
    fn at(&self, t: f64) -> Result<Sample> {
        if let Some(known) = self.seen.borrow().get(&t.to_bits()) {
            return Ok(*known);
        }
        let new = self.curve.eval(self.a, self.b, t)?;
        self.seen.borrow_mut().insert(t.to_bits(), new);
        Ok(new)
    }
    fn turn(&self, c: &P, r: f64) -> f64 {
        if self.curve.is_straight() {
            return 0.0;
        }
        tangent_change(self.a, self.b, c, r)
    }
    fn walls(&self) -> Option<[&Surface; 2]> {
        Some([self.a, self.b])
    }
}

/// A place where a path meets a surface.
#[derive(Clone, Copy, Debug)]
pub struct Hit {
    pub t: f64,
    pub at: Sample,
    /// False when the path is tangent there or ends on the surface.
    pub clean: bool,
}

/// All places where `path` meets `s` for `t0 <= t <= t1` inside `bounds`.
pub fn crossings(
    path: &impl Path,
    (t0, t1): (f64, f64),
    s: &Surface,
    bounds: &Bounds,
    size: f64,
) -> Result<Vec<Hit>> {
    let near = (10.0 * fit::now())
        .min(1e-8)
        .min(fit::clear())
        .max(fit::now())
        * size;
    let mut hits: Vec<Hit> = Vec::new();
    let mut stack = vec![(t0, t1)];
    while let Some((lo, hi)) = stack.pop() {
        stop::check()?;
        let mid = 0.5 * (lo + hi);
        let at = path.at(mid)?;
        // Arc length exceeds stored length slightly on curved spans.
        let r = 0.55 * (hi - lo) + near;
        if !bounds.touches_ball(&at.p, r) {
            continue;
        }
        let foot = s.project(&at.p);
        if foot.distance.abs() > r {
            continue;
        }
        let slope = dot(&at.tangent, &foot.normal).abs();
        let (turn, sway) = (path.turn(&at.p, r), s.normal_change(&at.p, r));
        let bend = turn + sway;
        // How far the slope may change. A path on a wall that is nearly parallel
        // to the surface hardly changes its slope, however much it turns, and
        // neither does one along a cylinder.
        let mut drift = bend.min(turn + (turn + s.sways(&at.tangent)) * sway);
        for wall in path.walls().into_iter().flatten() {
            let n = wall.project(&at.p).normal;
            let way = dot(&n, &foot.normal).signum();
            let apart = norm(&sub(&foot.normal, &scale(&n, &way)));
            drift = drift.min(turn * apart + s.parting_change(wall, &at.p, r));
        }
        if foot.distance.abs() > r * (slope + drift) + near {
            // The path stays on one side, however close it passes.
            continue;
        }
        // A path that bends along with the surface keeps its slope much better
        // than that. What is left goes with the square of the bends.
        let least = 4.0 * bend * bend;
        let mut steady = slope > drift;
        if !steady && bend < 0.05 && slope > least {
            let way = dot(&at.tangent, &foot.normal).signum();
            steady = true;
            for k in [0.0, 0.25, 0.75, 1.0] {
                let x = path.at(lo + k * (hi - lo))?;
                steady &= way * dot(&x.tangent, &s.project(&x.p).normal) > least;
            }
        }
        if !steady {
            // Smaller parts tell no more where the gap stays the same, once they are
            // small enough to tell whether they are in the bounds.
            let vary = r * (slope + drift);
            let level =
                foot.distance.abs() + vary <= near && vary <= 1e-3 * near && hi - lo < 1e-3 * size;
            if level || hi - lo < floor_at(s, &at.p, size) * size {
                hits.push(Hit {
                    t: mid,
                    at,
                    clean: false,
                });
                continue;
            }
            stack.extend([(lo, mid), (mid, hi)]);
            continue;
        }
        let value = |t: f64| -> Result<(f64, Sample)> {
            let x = path.at(t)?;
            Ok((s.project(&x.p).distance, x))
        };
        let ((mut fa, xa), (mut fb, xb)) = (value(lo)?, value(hi)?);
        let ends = [(lo, t0, fa, xa), (hi, t1, fb, xb)];
        if let Some(e) = ends.iter().find(|e| e.1 == e.0 && e.2.abs() <= near) {
            hits.push(Hit {
                t: e.0,
                at: e.3,
                clean: false,
            });
            continue;
        }
        // Half-open, so a root shared by two intervals is counted once.
        if (fa >= 0.0) == (fb >= 0.0) {
            continue;
        }
        let (mut a, mut b) = (lo, hi);
        for i in 0..100 {
            let mut t = b - fb * (b - a) / (fb - fa);
            if i % 3 == 2 || !(t > a && t < b) {
                t = 0.5 * (a + b);
            }
            let f = value(t)?.0;
            if (f >= 0.0) == (fa >= 0.0) {
                (a, fa) = (t, f);
            } else {
                (b, fb) = (t, f);
            }
            if f == 0.0 || b - a < 1e-15 * (1.0 + b.abs()) {
                break;
            }
        }
        let t = if fa.abs() < fb.abs() { a } else { b };
        hits.push(Hit {
            t,
            at: path.at(t)?,
            clean: true,
        });
    }
    hits.sort_by(|a, b| a.t.total_cmp(&b.t));
    Ok(hits)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::cell::Cell;

    #[test]
    fn a_long_line_beside_a_face_is_not_searched_without_end() {
        // Something runs along the whole line, out of reach of the narrow search.
        let looks = Cell::new(0);
        let beside = |_: &P, r: f64, _: bool| {
            looks.set(looks.get() + 1);
            assert!(looks.get() < 10_000, "no end to it");
            Ok(if r > 1e-7 { Near::More } else { Near::Nothing })
        };
        let bounds = Bounds {
            lo: [-1.0; 3],
            hi: [1.0; 3],
        };
        let along = [0.0, 0.0, 1.0];
        let found = line_matters(&[0.0; 3], &along, 1e-9, &bounds, 1.0, &beside);
        assert!(found.unwrap());
    }
}
