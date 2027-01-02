// Changed for Rev0, as README.md beside `src` says.
//! The curve where two surfaces meet.

use crate::error::{Error, Result};
use crate::fit;
use crate::stop;
use crate::surface::{Projection, Surface};
use crate::touch::Valley;
use crate::vec3::{add, along, cross, dist, dot, norm, scale, solve3, sub, unit, Bounds, P};
use std::collections::HashMap;
use std::sync::{Mutex, OnceLock};

/// Position, unit tangent and speed along a path.
#[derive(Clone, Copy, Debug)]
pub struct Sample {
    pub p: P,
    pub tangent: P,
    pub speed: f64,
}

#[derive(Clone, Copy, Debug)]
pub struct Node {
    pub t: f64,
    pub p: P,
    pub tangent: P,
}

/// A cubic Hermite approximation with a measured tolerance. The curve itself is
/// the common zero of the two surfaces' signed distances, and `eval` returns
/// points of that curve.
#[derive(Clone, Debug)]
pub struct Curve {
    pub nodes: Vec<Node>,
    pub closed: bool,
    /// Direction relative to `normal_a × normal_b`.
    pub sign: f64,
    /// Largest measured gap between the stored curve and the surfaces' meet.
    pub tolerance: f64,
    /// Smallest sine of the angle between the surfaces at a node.
    pub min_sine: f64,
    /// Whether each end is a `Junction`. The surfaces are tangent there and
    /// cannot fix the curve's direction, so the stored node does.
    pub pinned: [bool; 2],
    /// Whether the first and last span only follow the surfaces to within the
    /// tolerance, because these pass a junction without quite meeting there.
    pub loose: [bool; 2],
    pub(crate) boxes: Boxes,
    pub(crate) smooth: Smooth,
}

/// Boxes around a curve and around each of its spans, kept once they are known. A
/// copy starts without them, since a curve is copied in order to change it.
#[derive(Debug, Default)]
pub(crate) struct Boxes(OnceLock<(Bounds, Vec<Bounds>)>);

/// Ranges of a curve, each with the parameters that divide it where one of the curve's own
/// surfaces is less smooth. Edges ask for them many times. A copy starts without them too.
#[derive(Debug, Default)]
pub(crate) struct Smooth(Mutex<Vec<Divided>>);

/// A range and the parameters that divide it.
type Divided = ((f64, f64), Vec<f64>);

impl Clone for Smooth {
    fn clone(&self) -> Self {
        Self::default()
    }
}

impl Smooth {
    pub fn over(
        &self,
        range: (f64, f64),
        find: impl FnOnce() -> Result<Vec<f64>>,
    ) -> Result<Vec<f64>> {
        let known = |all: &Vec<Divided>| {
            let own = all.iter().find(|x| x.0 == range);
            own.map(|x| x.1.clone())
        };
        if let Some(spans) = known(&self.0.lock().unwrap()) {
            return Ok(spans);
        }
        let spans = find()?;
        self.0.lock().unwrap().push((range, spans.clone()));
        Ok(spans)
    }
}

impl Clone for Boxes {
    fn clone(&self) -> Self {
        Boxes::default()
    }
}

/// A point where two surfaces are tangent. Their curves cross there, or the
/// surfaces touch only at that point and there are no curves.
#[derive(Clone, Debug)]
pub struct Junction {
    pub p: P,
    /// Unit directions of the curves that leave the point.
    pub arms: Vec<P>,
    /// Where curves leave in the same direction: a point further along each arm, or else
    /// nothing.
    pub ahead: Vec<P>,
    /// Within this distance the surfaces meet only along the arms.
    pub reach: f64,
}

/// Surfaces that cross at a smaller angle do not say where they meet, because
/// rounding moves that place by more than the finest fit.
pub(crate) const LEAST_SINE: f64 = 1e-8;

/// Move `x` onto both surfaces while keeping it in the plane through `through`
/// with normal `dir`.
pub fn settle(a: &Surface, b: &Surface, x: P, through: &P, dir: &P) -> Option<P> {
    settle_with_normals(a, b, x, through, dir, &mut None).map(|(x, _)| x)
}

/// `settle`, starting to look for the closest points at `known`.
fn settle_near(
    a: &Surface,
    b: &Surface,
    x: P,
    through: &P,
    dir: &P,
    known: &mut Feet,
) -> Option<P> {
    settle_with_normals(a, b, x, through, dir, known).map(|(x, _)| x)
}

/// The closest points of two surfaces, if they are known.
pub(crate) type Feet = Option<[Projection; 2]>;

/// `settle`, with the surfaces' normals at the point. Starts looking for the closest
/// points at `known` and leaves the last ones there.
fn settle_with_normals(
    a: &Surface,
    b: &Surface,
    mut x: P,
    through: &P,
    dir: &P,
    known: &mut Feet,
) -> Option<(P, [P; 2])> {
    let scale = 1.0 + norm(&sub(&x, &a.origin)) + norm(&sub(&x, &b.origin));
    let mut last = f64::INFINITY;
    for _ in 0..25 {
        let pa = a.project_near(&x, known.as_ref().map(|k| &k[0]));
        let pb = b.project_near(&x, known.as_ref().map(|k| &k[1]));
        let rhs = [-pa.distance, -pb.distance, dot(dir, &sub(through, &x))];
        let step = solve3(&[pa.normal, pb.normal, *dir], rhs)?;
        x = add(&x, &step);
        let len = norm(&step);
        // The last step is too short to turn the normals.
        let normals = [pa.normal, pb.normal];
        if len <= 1e-15 * scale {
            return Some((x, normals));
        }
        // Rounding keeps the steps from shrinking. Where the surfaces cross at a
        // small angle it moves the point further, along both of them. The point itself
        // is rounded by its distance from zero, however close the surfaces' origins are.
        let rounding = 2e-15 * (scale + norm(&x));
        let still = pa.distance.abs().max(pb.distance.abs()) <= rounding;
        let sine = || norm(&cross(&pa.normal, &pb.normal));
        if len >= 0.5 * last && (len <= 1e-12 * scale || still && sine() > LEAST_SINE) {
            return Some((x, normals));
        }
        last = len;
        *known = Some([pa, pb]);
    }
    let [a, b] = known.as_ref()?;
    (last <= 1e-12 * scale).then_some((x, [a.normal, b.normal]))
}

/// Polish the common point of three surfaces.
pub fn meet(s: [&Surface; 3], mut x: P) -> Result<P> {
    for _ in 0..6 {
        let q = s.map(|s| s.project(&x));
        let rows = [q[0].normal, q[1].normal, q[2].normal];
        let step = solve3(&rows, q.map(|q| -q.distance)).ok_or(Error::Tangent { at: x })?;
        x = add(&x, &step);
        if norm(&step) < 1e-15 * (1.0 + norm(&x)) {
            break;
        }
    }
    Ok(x)
}

/// Whether bounded normal change proves that the surfaces cross cleanly within
/// `r` of `c`. Then every plane slice across the curve holds at most one curve
/// point, so the ball contains one arc and no hidden loop.
pub fn crosses_cleanly(a: &Surface, b: &Surface, c: &P, r: f64) -> bool {
    let (na, nb) = (a.project(c).normal, b.project(c).normal);
    // The root of one less the cosine, which has no digits left at small angles.
    let smallest = norm(&cross(&na, &nb)) / (1.0 + dot(&na, &nb).abs()).sqrt();
    a.normal_change(c, r).hypot(b.normal_change(c, r)) < 0.3 * smallest
}

/// Largest change of the unit tangent within `r` of `c`.
pub fn tangent_change(a: &Surface, b: &Surface, c: &P, r: f64) -> f64 {
    let sine = norm(&cross(&a.project(c).normal, &b.project(c).normal));
    let (da, db) = (a.normal_change(c, r), b.normal_change(c, r));
    2.0 * (da + db + da * db) / sine.max(1e-300)
}

/// Tangent length that makes a span over a circular arc accurate to sixth order.
pub fn handle(a: &P, b: &P, chord: f64) -> f64 {
    let half = 0.5 * (1.0 + dot(a, b)).clamp(0.0, 2.0);
    2.0 * chord / (1.0 + half.sqrt())
}

fn hermite(a: &Node, b: &Node, s: f64) -> (P, P) {
    let chord = b.t - a.t;
    let len = handle(&a.tangent, &b.tangent, chord);
    let (s2, s3) = (s * s, s * s * s);
    let w = [2.0 * s3 - 3.0 * s2 + 1.0, s3 - 2.0 * s2 + s, s3 - s2];
    let d = [
        6.0 * s2 - 6.0 * s,
        3.0 * s2 - 4.0 * s + 1.0,
        3.0 * s2 - 2.0 * s,
    ];
    // Written relative to `b` so that the position weights sum to one.
    let mix = |h: [f64; 3]| -> P {
        std::array::from_fn(|i| {
            h[0] * (a.p[i] - b.p[i]) + len * (h[1] * a.tangent[i] + h[2] * b.tangent[i])
        })
    };
    (add(&b.p, &mix(w)), scale(&mix(d), &(1.0 / chord)))
}

/// Whether a span stays on both surfaces to within the tolerance.
fn follows(a: &Surface, b: &Surface, p: &Node, q: &Node, bounds: &Bounds) -> bool {
    let on = fit::now() * bounds.diagonal();
    (1..8).all(|k| {
        let x = hermite(p, q, k as f64 / 8.0).0;
        a.project(&x)
            .distance
            .abs()
            .max(b.project(&x).distance.abs())
            <= on
    })
}

impl Curve {
    /// The straight edge between two points of both surfaces.
    pub fn line(a: &Surface, b: &Surface, p: P, q: P) -> Curve {
        let tangent = unit(&sub(&q, &p));
        // The middle, since a surface has no normal at its tip.
        let middle = scale(&add(&p, &q), &0.5);
        let n = cross(&a.project(&middle).normal, &b.project(&middle).normal);
        Curve {
            nodes: vec![
                Node { t: 0.0, p, tangent },
                Node {
                    t: dist(&p, &q),
                    p: q,
                    tangent,
                },
            ],
            closed: false,
            sign: dot(&n, &tangent).signum(),
            tolerance: 0.0,
            min_sine: norm(&n),
            pinned: [p, q].map(|p| a.is_sharp(&p) || b.is_sharp(&p)),
            loose: [false; 2],
            boxes: Default::default(),
            smooth: Default::default(),
        }
    }

    /// A curve fitted to known points: `at` gives a point and a direction for
    /// each parameter in `spans`, and more points are added until it fits.
    pub fn fitted(
        a: &Surface,
        b: &Surface,
        at: &dyn Fn(f64) -> Result<(P, P)>,
        spans: &[f64],
        closed: bool,
        tol: f64,
    ) -> Result<Curve> {
        // Where a surface has no normal, the point and direction given must do.
        let tip = |p: &P| !closed && (a.is_sharp(p) || b.is_sharp(p));
        let last = spans[spans.len() - 1];
        let pinned = [tip(&at(spans[0])?.0), tip(&at(last)?.0)];
        let look = if pinned[0] {
            spans[0] + 1e-3 * (spans[1] - spans[0])
        } else {
            spans[0]
        };
        let (first, way) = at(look)?;
        let n = cross(&a.project(&first).normal, &b.project(&first).normal);
        let mut curve = Curve {
            nodes: vec![],
            closed,
            sign: dot(&n, &way).signum(),
            tolerance: 0.0,
            min_sine: f64::INFINITY,
            pinned,
            loose: [false; 2],
            boxes: Default::default(),
            smooth: Default::default(),
        };
        let mut known = None;
        let mut place = |curve: &Curve, t: f64| -> Result<(Node, f64)> {
            let (p, way) = at(t)?;
            if pinned[0] && t == spans[0] || pinned[1] && t == last {
                let node = Node {
                    t: 0.0,
                    p,
                    tangent: unit(&way),
                };
                return Ok((node, f64::INFINITY));
            }
            let p = settle_near(a, b, p, &p, &way, &mut known).ok_or(Error::Tangent { at: p })?;
            Ok(curve.node(a, b, p, 0.0, &known))
        };
        let (start, sine) = place(&curve, spans[0])?;
        curve.nodes.push(start);
        curve.min_sine = sine;
        for w in spans.windows(2) {
            let mut todo = vec![(w[0], w[1], 0)];
            while let Some((from, to, depth)) = todo.pop() {
                let last = *curve.nodes.last().unwrap();
                let (mut next, sine) = place(&curve, to)?;
                next.t = last.t + dist(&last.p, &next.p);
                let gap = curve.gap(a, b, &last, &next);
                if gap > tol {
                    if depth == 30 {
                        return Err(Error::Tangent { at: next.p });
                    }
                    let mid = 0.5 * (from + to);
                    todo.extend([(mid, to, depth + 1), (from, mid, depth + 1)]);
                    continue;
                }
                curve.nodes.push(next);
                curve.tolerance = curve.tolerance.max(gap);
                curve.min_sine = curve.min_sine.min(sine);
            }
        }
        if closed {
            // Both ends are one point.
            let (p, tangent) = (curve.nodes[0].p, curve.nodes[0].tangent);
            let end = curve.nodes.last_mut().unwrap();
            (end.p, end.tangent) = (p, tangent);
        }
        Ok(curve)
    }

    fn node(&self, a: &Surface, b: &Surface, p: P, t: f64, known: &Feet) -> (Node, f64) {
        let [near_a, near_b] = [0, 1].map(|i| known.as_ref().map(|k| &k[i]));
        let n = cross(
            &a.project_near(&p, near_a).normal,
            &b.project_near(&p, near_b).normal,
        );
        let sine = norm(&n);
        let tangent = scale(&n, &(self.sign / sine));
        (Node { t, p, tangent }, sine)
    }

    /// Follow the curve from `seed` until it closes or leaves `bounds`.
    pub fn trace(a: &Surface, b: &Surface, seed: P, bounds: &Bounds, tol: f64) -> Result<Curve> {
        Self::trace_between(a, b, seed, bounds, tol, &[])
    }

    /// The same, but the curve also ends at any of these junctions.
    pub fn trace_between(
        a: &Surface,
        b: &Surface,
        seed: P,
        bounds: &Bounds,
        tol: f64,
        stops: &[Junction],
    ) -> Result<Curve> {
        Self::trace_along(a, b, seed, bounds, tol, stops, &[])
    }

    /// `trace_between` past places where the surfaces almost touch along known lines.
    pub(crate) fn trace_along(
        a: &Surface,
        b: &Surface,
        seed: P,
        bounds: &Bounds,
        tol: f64,
        stops: &[Junction],
        valleys: &[Valley],
    ) -> Result<Curve> {
        let mut curve = Curve::start(1.0);
        let (first, sine) = curve.node(a, b, seed, 0.0, &None);
        curve.nodes.push(first);
        curve.min_sine = sine;
        curve.advance(a, b, 1.0, &seed, bounds, tol, stops, valleys)?;
        if !curve.closed {
            let ahead = std::mem::replace(&mut curve.nodes, vec![first]);
            // A ring that just leaves the bounds can do so between two nodes on one
            // way around, and closes where the other way ended.
            let end = ahead[ahead.len() - 1].p;
            curve.advance(a, b, -1.0, &end, bounds, tol, stops, valleys)?;
            curve.nodes.reverse();
            if curve.closed {
                // It starts and ends at the seed.
                let shift = ahead[ahead.len() - 1].t - curve.nodes[0].t;
                let back = curve.nodes[1..].iter().map(|n| Node {
                    t: n.t + shift,
                    ..*n
                });
                curve.nodes = ahead.iter().copied().chain(back).collect();
            } else {
                curve.nodes.extend_from_slice(&ahead[1..]);
            }
            if curve.nodes.len() < 2 {
                return Err(Error::Tangent { at: seed });
            }
            let start = curve.nodes[0].t;
            curve.nodes.iter_mut().for_each(|n| n.t -= start);
        }
        Ok(curve)
    }

    fn start(sign: f64) -> Curve {
        Curve {
            nodes: vec![],
            closed: false,
            sign,
            tolerance: 0.0,
            min_sine: f64::INFINITY,
            pinned: [false; 2],
            loose: [false; 2],
            boxes: Default::default(),
            smooth: Default::default(),
        }
    }

    /// Follow one arm of a junction until it leaves `bounds` or reaches a
    /// junction.
    #[allow(clippy::too_many_arguments)]
    pub(crate) fn arm(
        a: &Surface,
        b: &Surface,
        from: &Junction,
        dir: P,
        ahead: Option<P>,
        bounds: &Bounds,
        tol: f64,
        stops: &[Junction],
        valleys: &[Valley],
    ) -> Result<Curve> {
        if let Some(start) = ahead {
            // Follow it back to the junction first.
            let mut curve = Curve::start(1.0);
            let (first, _) = curve.node(a, b, start, 0.0, &None);
            if dot(&first.tangent, &sub(&from.p, &start)) < 0.0 {
                curve.sign = -1.0;
            }
            let (first, sine) = curve.node(a, b, start, 0.0, &None);
            curve.nodes.push(first);
            curve.min_sine = sine;
            let mut room = *bounds;
            room.include(&from.p, 2.0 * from.reach);
            let stop = std::slice::from_ref(from);
            curve.advance(a, b, 1.0, &start, &room, tol, stop, valleys)?;
            if !curve.pinned[1] {
                return Err(Error::Tangent { at: from.p });
            }
            let mut curve = curve.reversed();
            curve.advance(a, b, 1.0, &from.p, bounds, tol, stops, valleys)?;
            return Ok(curve);
        }
        let first = Node {
            t: 0.0,
            p: from.p,
            tangent: dir,
        };
        let ahead = along(&from.p, 1e-2 * from.reach, &dir);
        let n = cross(&a.project(&ahead).normal, &b.project(&ahead).normal);
        let mut curve = Curve {
            nodes: vec![first],
            closed: false,
            sign: dot(&n, &dir).signum(),
            tolerance: 0.0,
            min_sine: f64::INFINITY,
            pinned: [true, false],
            loose: [false; 2],
            boxes: Default::default(),
            smooth: Default::default(),
        };
        // Start inside the reach, where no other curve can be mistaken for it.
        let mut step = 0.5 * from.reach;
        loop {
            let guess = along(&from.p, step, &dir);
            if let Some(p) = settle(a, b, guess, &guess, &dir) {
                let (next, sine) = curve.node(a, b, p, dist(&p, &from.p), &None);
                let near = dist(&p, &guess) <= 0.2 * step;
                let gap = curve.gap(a, b, &first, &next);
                let loose = gap > tol && follows(a, b, &first, &next, bounds);
                if near && (gap <= tol || loose) {
                    curve.loose[0] = loose;
                    curve.nodes.push(next);
                    curve.tolerance = if loose { 0.0 } else { gap };
                    curve.min_sine = sine;
                    break;
                }
            }
            step *= 0.5;
            if step < 1e-3 * from.reach {
                return Err(Error::Tangent { at: from.p });
            }
        }
        curve.advance(a, b, 1.0, &from.p, bounds, tol, stops, valleys)?;
        Ok(curve)
    }

    /// Distance between a stored span and the curve. It is measured away from
    /// the midpoint too, where symmetric arcs can hide it.
    fn gap(&self, a: &Surface, b: &Surface, p: &Node, q: &Node) -> f64 {
        let dir = unit(&sub(&q.p, &p.p));
        let mut gap: f64 = 0.0;
        let mut known = None;
        for s in [0.25, 0.5, 0.75] {
            let (x, _) = hermite(p, q, s);
            gap = gap.max(
                settle_near(a, b, x, &x, &dir, &mut known).map_or(f64::INFINITY, |y| dist(&x, &y)),
            );
        }
        gap
    }

    /// Follow the curve from its last node until it comes to `end`, which closes it, or
    /// to a stop, or leaves `bounds`.
    #[allow(clippy::too_many_arguments)]
    fn advance(
        &mut self,
        a: &Surface,
        b: &Surface,
        way: f64,
        end: &P,
        bounds: &Bounds,
        tol: f64,
        stops: &[Junction],
        valleys: &[Valley],
    ) -> Result<()> {
        let size = bounds.diagonal();
        let pinned = self.pinned[0];
        let mut h = 0.25 * size;
        let mut known = None;
        // Past the margin of a freeform surface there is nothing to follow.
        let on = |p: &P| !a.runs_out(p) && !b.runs_out(p);
        // Rounding can leave a seed beside the bounds. The curve still passes it.
        let first = self.nodes.len();
        while self.nodes.last().is_some_and(|n| {
            on(&n.p) && (bounds.contains(&n.p) || first == 1 && self.nodes.len() == 1)
        }) {
            if self.nodes.len() > 100_000 {
                return Err(Error::Inconsistent("curve did not end"));
            }
            let from = *self.nodes.last().unwrap();
            let dir = scale(&from.tangent, &way);
            // Without known places where the surfaces nearly touch, rounding could lead
            // smaller steps across a point where they do.
            let least = if valleys.is_empty() { 1e-9 } else { 1e-11 };
            if h < least * size {
                return Err(Error::Tangent { at: from.p });
            }
            if let Some((next, gap)) = self.arrive(a, b, &from, way, stops) {
                let (p, q) = if way > 0.0 {
                    (&from, &next)
                } else {
                    (&next, &from)
                };
                let loose = gap > tol && follows(a, b, p, q, bounds);
                if gap <= tol || loose {
                    let end = (way > 0.0) as usize;
                    self.nodes.push(next);
                    self.pinned[end] = true;
                    self.loose[end] = loose;
                    if !loose {
                        self.tolerance = self.tolerance.max(gap);
                    }
                    return Ok(());
                }
            }
            let home = sub(end, &from.p);
            // Compare forward distance, or a bent step could pass the end. Go
            // home a little early, because a step that stops beside the end
            // cannot tell whether it is past it.
            let reach = 1.3 * h;
            let forward = dot(&home, &dir);
            let closing = !pinned
                && (self.nodes.len() > 3 || *end != self.nodes[0].p)
                && forward > 0.0
                && forward <= reach
                && norm(&home) <= 1.2 * reach;
            let step = if closing { norm(&home) } else { h };
            let middle = along(&from.p, 0.5 * step, &dir);
            // Beside a line where the surfaces almost touch, only a step to its other side
            // could end on another curve.
            let beside = |p: &P| valleys.iter().find_map(|v| v.side(a, b, p, step, size));
            let side = if crosses_cleanly(a, b, &middle, 0.75 * step) {
                None
            } else {
                let side = beside(&from.p);
                if side.is_none() {
                    h = 0.5 * step;
                    continue;
                }
                side
            };
            let guess = along(&from.p, step, &dir);
            let to = if closing {
                Some(*end)
            } else {
                settle_near(a, b, guess, &guess, &dir, &mut known)
            };
            let to = to.filter(|p| dist(p, &middle) <= 0.7 * step);
            let Some(to) = to.filter(|p| side.is_none() || beside(p) == side) else {
                h = 0.5 * step;
                continue;
            };
            let chord = dist(&from.p, &to);
            let (next, sine) = self.node(a, b, to, from.t + way * chord, &known);
            let (p, q) = if way > 0.0 {
                (from, next)
            } else {
                (next, from)
            };
            let gap = self.gap(a, b, &p, &q);
            if gap > tol {
                // A failed step home must bring the end out of reach, or the
                // same step would be tried again.
                let most = if closing { 0.7 } else { 0.9 };
                h = step * (0.9 * (tol / gap).powf(0.2)).clamp(0.2, most);
                continue;
            }
            self.nodes.push(next);
            self.tolerance = self.tolerance.max(gap);
            self.min_sine = self.min_sine.min(sine);
            if closing {
                self.closed = true;
                return Ok(());
            }
            h = (step * (0.9 * (tol / gap.max(1e-300)).powf(0.2)).clamp(0.5, 2.0)).min(0.25 * size);
        }
        Ok(())
    }

    /// The last span onto a junction that lies ahead within its reach.
    fn arrive(
        &self,
        a: &Surface,
        b: &Surface,
        from: &Node,
        way: f64,
        stops: &[Junction],
    ) -> Option<(Node, f64)> {
        for j in stops {
            let ahead = sub(&j.p, &from.p);
            let d = norm(&ahead);
            if d > j.reach || way * dot(&ahead, &from.tangent) < 0.5 * d {
                continue;
            }
            let along_arm = |x: &P| -dot(x, &ahead);
            let arm = j
                .arms
                .iter()
                .max_by(|x, y| along_arm(x).total_cmp(&along_arm(y)))?;
            let next = Node {
                t: from.t + way * d,
                p: j.p,
                tangent: scale(arm, &-way),
            };
            let (p, q) = if way > 0.0 {
                (from, &next)
            } else {
                (&next, from)
            };
            return Some((next, self.gap(a, b, p, q)));
        }
        None
    }

    pub fn length(&self) -> f64 {
        self.nodes.last().unwrap().t
    }

    /// Index of the span holding `t`, with `t` brought into range.
    fn span(&self, t: f64) -> (usize, f64) {
        let end = self.length();
        let t = if self.closed && !(0.0..=end).contains(&t) {
            t.rem_euclid(end)
        } else {
            t
        };
        let i = self.nodes.partition_point(|n| n.t <= t);
        (i.clamp(1, self.nodes.len() - 1) - 1, t)
    }

    /// How far the curve may be from the stored spans. This is generous, because
    /// the gap is only measured at a few places.
    fn slack(&self) -> f64 {
        10.0 * self.tolerance + 1e-9 * self.length()
    }

    /// A box around the part of a span over a range. A cubic lies within the
    /// hull of its Bezier points.
    fn hull(&self, w: &[Node], (from, to): (f64, f64)) -> Bounds {
        let mut out = Bounds::empty();
        for (t, way) in [(from, to - from), (to, from - to)] {
            let (x, dx) = hermite(&w[0], &w[1], (t - w[0].t) / (w[1].t - w[0].t));
            out.include(&x, self.slack());
            out.include(&along(&x, way / 3.0, &dx), self.slack());
        }
        out
    }

    /// Boxes around the whole curve and around each span.
    fn boxed(&self) -> &(Bounds, Vec<Bounds>) {
        self.boxes.0.get_or_init(|| {
            let pairs = self.nodes.windows(2);
            let spans: Vec<Bounds> = pairs.map(|w| self.hull(w, (w[0].t, w[1].t))).collect();
            let whole = spans.iter().fold(Bounds::empty(), |a, b| a.union(b));
            (whole, spans)
        })
    }

    /// Whether the box around the whole curve comes this close to `p`.
    pub(crate) fn surrounds(&self, p: &P, within: f64) -> bool {
        self.boxed().0.touches_ball(p, within)
    }

    /// A box around the part of the curve over `range`.
    pub(crate) fn bounds(&self, range: (f64, f64)) -> Bounds {
        let end = self.length();
        let (whole, spans) = self.boxed();
        if range.1 - range.0 >= end * (1.0 - 1e-9) {
            return *whole;
        }
        let mut out = Bounds::empty();
        for lap in [0.0, end] {
            let (from, to) = (range.0 - lap, range.1 - lap);
            let first = self.nodes.partition_point(|n| n.t < from).max(1) - 1;
            for (w, b) in self.nodes[first..].windows(2).zip(&spans[first..]) {
                if w[0].t > to {
                    break;
                }
                let part = (from.max(w[0].t), to.min(w[1].t));
                if part == (w[0].t, w[1].t) {
                    out = out.union(b);
                } else if part.0 <= part.1 {
                    out = out.union(&self.hull(w, part));
                }
            }
            if !self.closed {
                break;
            }
        }
        out
    }

    /// A point of the stored span at `t`, and how far the curve may be from it.
    pub(crate) fn roughly(&self, t: f64) -> (P, f64) {
        let (i, t) = self.span(t);
        let (m, n) = (&self.nodes[i], &self.nodes[i + 1]);
        (hermite(m, n, (t - m.t) / (n.t - m.t)).0, self.slack())
    }

    /// Whether the curve at `t` is clearly further than `within` from `p`.
    pub(crate) fn far(&self, t: f64, p: &P, within: f64) -> bool {
        let (x, slack) = self.roughly(t);
        dist(&x, p) > within + slack
    }

    /// Whether this is a straight line.
    pub(crate) fn is_straight(&self) -> bool {
        let [m, n] = &self.nodes[..] else {
            return false;
        };
        let way = unit(&sub(&n.p, &m.p));
        dist(&m.tangent, &way).max(dist(&n.tangent, &way)) < 1e-13
    }

    /// The point of the true curve at `t`.
    pub fn eval(&self, a: &Surface, b: &Surface, t: f64) -> Result<Sample> {
        self.eval_next(a, b, t, &mut None)
    }

    /// `eval`, with closest points as in `settle_with_normals`.
    pub(crate) fn eval_next(
        &self,
        a: &Surface,
        b: &Surface,
        t: f64,
        known: &mut Feet,
    ) -> Result<Sample> {
        stop::check()?;
        let (i, t) = self.span(t);
        let (m, n) = (&self.nodes[i], &self.nodes[i + 1]);
        let s = (t - m.t) / (n.t - m.t);
        let (x, dx) = hermite(m, n, s);
        // Next to a junction the stored curve is closer than the surfaces,
        // which are nearly parallel, can place the point.
        let start = i == 0 && (self.loose[0] || self.pinned[0] && s < 1e-4);
        let last = i + 2 == self.nodes.len();
        let end = last && (self.loose[1] || self.pinned[1] && s > 1.0 - 1e-4);
        let stored = |p: P| {
            let speed = norm(&dx);
            let tangent = scale(&dx, &(1.0 / speed));
            Ok(Sample { p, tangent, speed })
        };
        if start || end {
            return stored(x);
        }
        let dir = unit(&sub(&n.p, &m.p));
        let Some((p, [na, nb])) = settle_with_normals(a, b, x, &x, &dir, known) else {
            if i == 0 && self.pinned[0] || last && self.pinned[1] {
                return stored(x);
            }
            return Err(Error::Tangent { at: x });
        };
        let c = cross(&na, &nb);
        let tangent = scale(&c, &(self.sign / norm(&c)));
        let ahead = dot(&tangent, &dir);
        if ahead.is_nan() || ahead <= 0.0 {
            // Close to where the surfaces touch, rounding can turn it around.
            return stored(p);
        }
        let speed = dot(&dx, &dir) / ahead;
        Ok(Sample { p, tangent, speed })
    }

    /// Parameters where the stored spans meet, strictly inside `(t0, t1)`.
    pub fn breaks(&self, t0: f64, t1: f64) -> Vec<f64> {
        let end = self.length();
        let eps = 1e-12 * end;
        let mut out = Vec::new();
        let laps = if self.closed { 2 } else { 1 };
        for lap in 0..laps {
            for n in &self.nodes[(lap > 0) as usize..] {
                let t = n.t + lap as f64 * end;
                if t > t0 + eps && t < t1 - eps {
                    out.push(t);
                }
            }
        }
        out
    }

    /// The parameter and distance of the curve point beside `p`, when it is
    /// closer than `within`. Distances are accurate near zero.
    pub fn nearest(
        &self,
        a: &Surface,
        b: &Surface,
        p: &P,
        within: f64,
    ) -> Result<Option<(f64, f64)>> {
        let mut best: Option<(f64, f64)> = None;
        for (i, around) in self.boxed().1.iter().enumerate() {
            if !around.touches_ball(p, within) {
                continue;
            }
            if let Some(x) = self.nearest_in(i, a, b, p, within)? {
                if best.is_none_or(|b| x.1 < b.1) {
                    best = Some(x);
                }
            }
        }
        Ok(best)
    }

    /// `nearest` between two neighbouring nodes.
    fn nearest_in(
        &self,
        i: usize,
        a: &Surface,
        b: &Surface,
        p: &P,
        within: f64,
    ) -> Result<Option<(f64, f64)>> {
        let w = &self.nodes[i..i + 2];
        let chord = sub(&w[1].p, &w[0].p);
        let len = norm(&chord);
        let mut s = (dot(&sub(p, &w[0].p), &chord) / (len * len)).clamp(0.0, 1.0);
        if dist(p, &along(&w[0].p, s, &chord)) > 0.3 * len + within {
            return Ok(None);
        }
        let dir = scale(&chord, &(1.0 / len));
        for _ in 0..20 {
            let (x, dx) = hermite(&w[0], &w[1], s);
            let step = dot(&sub(p, &x), &dir) / (dot(&dx, &dir) * len);
            let next = (s + step).clamp(0.0, 1.0);
            let moved = (next - s).abs();
            s = next;
            if moved < 1e-15 {
                break;
            }
        }
        let t = w[0].t + s * (w[1].t - w[0].t);
        if self.far(t, p, within) {
            return Ok(None);
        }
        let d = dist(&self.eval(a, b, t)?.p, p);
        Ok((d <= within).then_some((t, d)))
    }

    /// Whether the curve over `range` comes within `within` of `p`, if that is
    /// clear from the chords of its spans.
    pub(crate) fn is_near(&self, range: (f64, f64), p: &P, within: f64) -> Option<bool> {
        let mut clear = Some(false);
        let laps = if self.closed { 2 } else { 1 };
        for (w, around) in self.nodes.windows(2).zip(&self.boxed().1) {
            if !around.touches_ball(p, within) {
                continue;
            }
            let chord = sub(&w[1].p, &w[0].p);
            let len = norm(&chord);
            // The span lies as close to its chord as its Bezier points.
            let side = |n: &Node| norm(&cross(&n.tangent, &chord)) / len;
            let third = handle(&w[0].tangent, &w[1].tangent, len) / 3.0;
            let off = side(&w[0]).max(side(&w[1])) * third + self.slack();
            let foot = dot(&sub(p, &w[0].p), &chord) / (len * len);
            for lap in 0..laps {
                let start = w[0].t + lap as f64 * self.length();
                let of = |t: f64| (t - start) / (w[1].t - w[0].t);
                let part = (of(range.0).max(0.0), of(range.1).min(1.0));
                if part.0 > part.1 {
                    continue;
                }
                let d = dist(p, &along(&w[0].p, foot.clamp(part.0, part.1), &chord));
                if d + 2.0 * off < within {
                    return Some(true);
                }
                if d < within + 2.0 * off {
                    clear = None;
                }
            }
        }
        clear
    }

    /// The same curve walked the other way.
    pub fn reversed(&self) -> Curve {
        let end = self.length();
        let flip = |n: &Node| Node {
            t: end - n.t,
            p: n.p,
            tangent: n.tangent.map(|x| -x),
        };
        Curve {
            nodes: self.nodes.iter().rev().map(flip).collect(),
            sign: -self.sign,
            pinned: [self.pinned[1], self.pinned[0]],
            loose: [self.loose[1], self.loose[0]],
            boxes: Default::default(),
            smooth: Default::default(),
            ..*self
        }
    }

    /// A curve through samples of an existing one, straightened if possible.
    pub fn through(like: &Curve, samples: &[Sample], closed: bool, pinned: [bool; 2]) -> Curve {
        let first = samples[0].tangent;
        let straight = samples.iter().all(|s| dist(&s.tangent, &first) < 1e-13);
        let last = samples.len() - 1;
        let mut t = 0.0;
        let mut nodes: Vec<Node> = Vec::new();
        for (i, s) in samples.iter().enumerate() {
            if straight && i != 0 && i != last {
                continue;
            }
            t += nodes.last().map_or(0.0, |n| dist(&n.p, &s.p));
            nodes.push(Node {
                t,
                p: s.p,
                tangent: s.tangent,
            });
        }
        Curve {
            nodes,
            closed,
            pinned,
            loose: [0, 1].map(|i| pinned[i] && like.loose[i]),
            boxes: Default::default(),
            smooth: Default::default(),
            ..*like
        }
    }
}

/// Finds quickly whether points lie on a curve of many nodes.
pub(crate) struct Lookup<'a> {
    curve: &'a Curve,
    pitch: f64,
    /// The spans that pass through each cube of space.
    cubes: HashMap<[i64; 3], Vec<usize>>,
}

impl<'a> Lookup<'a> {
    pub fn new(curve: &'a Curve) -> Self {
        let pairs = curve.nodes.windows(2);
        let whole: f64 = pairs.clone().map(|w| dist(&w[0].p, &w[1].p)).sum();
        let mut out = Lookup {
            curve,
            pitch: 2.0 * whole / pairs.len() as f64,
            cubes: HashMap::new(),
        };
        for (i, w) in pairs.enumerate() {
            let parts = (4.0 * dist(&w[0].p, &w[1].p) / out.pitch).ceil() as usize;
            for k in 0..=parts {
                let x = hermite(&w[0], &w[1], k as f64 / parts as f64).0;
                let spans = out.cubes.entry(out.cube(&x)).or_default();
                if spans.last() != Some(&i) {
                    spans.push(i);
                }
            }
        }
        out
    }

    fn cube(&self, p: &P) -> [i64; 3] {
        p.map(|x| (x / self.pitch).floor() as i64)
    }

    pub fn holds(&self, a: &Surface, b: &Surface, p: &P, within: f64) -> Result<bool> {
        let [i, j, k] = self.cube(p);
        for n in 0..27 {
            let next = [i + n / 9 - 1, j + n / 3 % 3 - 1, k + n % 3 - 1];
            for &span in self.cubes.get(&next).into_iter().flatten() {
                if self.curve.nearest_in(span, a, b, p, within)?.is_some() {
                    return Ok(true);
                }
            }
        }
        Ok(false)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::surface::Kind;

    #[test]
    fn walls_at_a_small_angle_settle_far_from_zero() {
        // Coordinates in the thousands are rounded by more than the distances from the planes'
        // own origins, which are next to the point.
        for i in 0..2000 {
            let turn = 0.37 * i as f64;
            let p = [2300.0 + turn.sin(), 680.0 + turn.cos(), 7.8];
            let wall = |angle: f64| {
                let normal = [angle.cos(), angle.sin(), 0.0];
                let from = add(&p, &[-normal[1], normal[0], 0.0]);
                Surface::framed_by(Kind::Plane, from, &[0.0, 0.0, 1.0], &normal, [0.0; 3])
            };
            let (a, b) = (wall(turn), wall(turn + 1e-5));
            let start = add(&p, &[1e-4, -2e-4, 0.0]);
            let x = settle(&a, &b, start, &p, &[0.0, 0.0, 1.0]).unwrap();
            let off = [&a, &b].map(|s| s.project(&x).distance.abs());
            assert!(off[0].max(off[1]) < 5e-12, "{i}: {off:?}");
        }
    }
}
