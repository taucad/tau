//! Closed profiles of lines and arcs, and the prisms extruded from them.

use crate::affine::Affine;
use crate::boolean::{boolean, Op};
use crate::curve::Curve;
use crate::error::{Error, Result};
use crate::fit;
use crate::flat::{sides_meet, Bit, Flat};
use crate::primitive::{face, record, CURVE_TOL};
use crate::scalar::{Real, Var};
use crate::solid::{Coedge, Edge, Solid, Vertex};
use crate::spline::Grid;
use crate::strand::{paced, ruled, weave, End, Strand};
use crate::surface::{Kind, Surface, IDENTITY};
use crate::vec3::{add, cross, dist, dot, norm, scale, Bounds, P, V3};
use std::f64::consts::TAU;
use std::sync::Arc;

/// Sides that miss each other by no more than this share of the size touch.
/// Sketches are often stored with six digits.
const ROUND: f64 = 5e-6;

/// A point of the sketch plane.
pub type Point2 = [Var; 2];

/// One side of a profile, from `start` to the start of the next side. It is straight
/// if it is neither an arc nor a spline.
#[derive(Clone, Debug)]
pub struct Side {
    pub start: Point2,
    /// The centre of an arc and whether it runs counterclockwise.
    pub arc: Option<(Point2, bool)>,
    pub spline: Option<Spline>,
}

/// The course of a freeform side.
#[derive(Clone, Debug)]
pub struct Spline {
    pub degree: usize,
    /// Knots, each with its number of repeats. The first and the last end the side,
    /// however often they are repeated.
    pub knots: Vec<(f64, usize)>,
    /// The poles between those at the ends of the side.
    pub poles: Vec<Point2>,
}

impl Side {
    pub fn line(start: Point2) -> Self {
        Side {
            start,
            arc: None,
            spline: None,
        }
    }

    /// An arc around `center`, counterclockwise if `ccw`.
    pub fn arc(start: Point2, center: Point2, ccw: bool) -> Self {
        Side {
            arc: Some((center, ccw)),
            ..Side::line(start)
        }
    }

    /// A Bézier curve with these control points between its ends.
    pub fn bezier(start: Point2, controls: Vec<Point2>) -> Self {
        Side {
            spline: Some(Spline {
                degree: controls.len() + 1,
                knots: vec![(0.0, 1), (1.0, 1)],
                poles: controls,
            }),
            ..Side::line(start)
        }
    }

    /// A smooth curve through some points, from the first to the last. It leaves and
    /// arrives in the given directions, or else without bending there.
    pub fn through(points: &[Point2], ways: [Option<Point2>; 2]) -> Result<Self> {
        if points.len() < 2 {
            return Err(Error::InvalidInput("a smooth curve needs more points"));
        }
        let (at, total) = pace(points)?;
        let end = |way: &Option<Point2>| -> Result<End<2>> {
            let Some(way) = way else { return Ok(End::Free) };
            let len = len2(way);
            if !(len.v.is_finite() && len.v > 1e-12) {
                return Err(Error::InvalidInput("a direction has no length"));
            }
            let speed = total.clone() / len;
            Ok(End::Along(vec![way.clone().map(|x| x * speed.clone())]))
        };
        let rows: Vec<Vec<Point2>> = points.iter().map(|p| vec![p.clone()]).collect();
        let made = weave(&rows, &at, [end(&ways[0])?, end(&ways[1])?], false);
        Ok(Strand {
            degree: 3,
            knots: made.knots,
            closed: false,
            poles: made.rows.concat(),
        }
        .side())
    }

    /// A smooth closed curve through some points, which is a whole profile.
    pub fn around(points: &[Point2]) -> Result<Self> {
        if points.len() < 3 {
            return Err(Error::InvalidInput("a smooth curve needs more points"));
        }
        let (at, _) = pace(&[points, &points[..1]].concat())?;
        let rows: Vec<Vec<Point2>> = points.iter().map(|p| vec![p.clone()]).collect();
        let made = weave(&rows, &at, [End::Free, End::Free], true);
        let closed = Strand {
            degree: 3,
            knots: made.knots,
            closed: true,
            poles: made.rows.concat(),
        };
        Ok(closed.opened().side())
    }

    /// Every number that places the side.
    pub(crate) fn numbers(&self) -> impl Iterator<Item = &Var> {
        let arc = self.arc.iter().flat_map(|a| &a.0);
        let poles = self.spline.iter().flat_map(|s| s.poles.iter().flatten());
        self.start.iter().chain(arc).chain(poles)
    }

    pub(crate) fn is_straight(&self) -> bool {
        self.arc.is_none() && self.spline.is_none()
    }

    /// The same side seen in another frame. `keeps` tells whether that keeps the sense
    /// of turns.
    pub(crate) fn seen(&self, f: impl Fn(&Point2) -> Point2, keeps: bool) -> Side {
        Side {
            start: f(&self.start),
            arc: (self.arc.as_ref()).map(|(c, ccw)| (f(c), *ccw == keeps)),
            spline: self.spline.as_ref().map(|s| Spline {
                poles: s.poles.iter().map(&f).collect(),
                ..s.clone()
            }),
        }
    }

    /// The side walked backwards from `end`.
    pub(crate) fn back(&self, end: &Point2) -> Side {
        Side {
            start: end.clone(),
            arc: self.arc.clone().map(|(c, ccw)| (c, !ccw)),
            spline: self.spline.as_ref().map(|s| {
                let (a, b) = (s.knots[0].0, s.knots[s.knots.len() - 1].0);
                Spline {
                    degree: s.degree,
                    knots: s.knots.iter().rev().map(|x| (a + b - x.0, x.1)).collect(),
                    poles: s.poles.iter().rev().cloned().collect(),
                }
            }),
        }
    }

    /// The side up to `next` in plain numbers, where the profile is about `size` wide.
    /// `whole` means that it is all of the profile.
    pub(crate) fn shape(&self, next: &Point2, whole: bool, size: f64) -> Result<Shape> {
        let (a, b) = (val2(&self.start), val2(next));
        let arc = match &self.arc {
            None => None,
            Some((c, ccw)) => {
                let c = val2(c);
                let r = (a[0] - c[0]).hypot(a[1] - c[1]);
                let q = (b[0] - c[0]).hypot(b[1] - c[1]);
                if (r - q).abs() > 1e-8 * size || r < 1e-6 * size {
                    return Err(Error::InvalidInput("an arc's ends are not on one circle"));
                }
                let from = (a[1] - c[1]).atan2(a[0] - c[0]);
                let to = (b[1] - c[1]).atan2(b[0] - c[0]);
                let way = if *ccw { 1.0 } else { -1.0 };
                let mut sweep = ((to - from) * way).rem_euclid(TAU);
                if whole {
                    sweep = TAU;
                }
                if sweep * r < 1e-9 * size {
                    return Err(Error::InvalidInput("an arc has no length"));
                }
                Some((c, r, from, way * sweep))
            }
        };
        let spline = self.flat(b)?;
        if self.is_straight() && (b[0] - a[0]).hypot(b[1] - a[1]) < 1e-7 * size {
            return Err(Error::InvalidInput("a profile side is too short"));
        }
        Ok(Shape { a, b, arc, spline })
    }

    /// Whether the knots and poles of a spline belong together.
    fn fits(s: &Spline) -> bool {
        let rising = s.knots.windows(2).all(|w| w[0].0 < w[1].0);
        let n = s.knots.len();
        let inner = || s.knots[1..n.max(2) - 1].iter().map(|x| x.1);
        let finite = s.knots.iter().all(|x| x.0.is_finite());
        s.degree > 0
            && n > 1
            && rising
            && finite
            && inner().all(|m| m > 0 && m <= s.degree)
            && s.poles.len() + 1 == s.degree + inner().sum::<usize>()
    }

    /// A spline whose first or last poles lie on its end slows down to a stop there, though
    /// it has no corner. This is the same course at an even speed, for a spline that does so.
    fn flowing(&self, next: &Point2, size: f64) -> Option<Spline> {
        let s = self.spline.as_ref().filter(|s| Self::fits(s))?;
        let p = s.degree;
        let poles: Vec<&Point2> = (std::iter::once(&self.start).chain(&s.poles))
            .chain([next])
            .collect();
        let count = |all: &mut dyn Iterator<Item = &&Point2>, end: &Point2| {
            all.take_while(|q| same(q, end, 1e-12 * size)).count()
        };
        // How many poles lie on each end. A corner of the course is left for others to find.
        let still = [
            count(&mut poles.iter(), &self.start),
            count(&mut poles.iter().rev(), next),
        ];
        if still == [1, 1] || still.iter().any(|n| *n > p) {
            return None;
        }
        let grid = Grid::between([p, 1], [&s.knots[..], &[(0.0, 1), (1.0, 1)]], [false; 2]);
        let mut parts: Vec<(f64, Vec<Point2>)> = (s.knots.windows(2))
            .map(|w| {
                let mut part = vec![[Var::from(0.0), Var::from(0.0)]; p + 1];
                for (i, q) in poles.iter().enumerate() {
                    let own: Vec<[f64; 1]> =
                        (0..poles.len()).map(|k| [(k == i) as u8 as f64]).collect();
                    let shares = grid.controls(0, w[0].0, w[1].0, &own);
                    for (to, [share]) in part.iter_mut().zip(shares).filter(|x| x.1 != [0.0]) {
                        *to = std::array::from_fn(|k| {
                            to[k].clone() + q[k].clone() * Var::from(share)
                        });
                    }
                }
                (w[1].0 - w[0].0, part)
            })
            .collect();
        for (end, n) in still.into_iter().enumerate().filter(|x| x.1 > 1) {
            let turned = |parts: &mut Vec<(f64, Vec<Point2>)>| {
                parts.reverse();
                parts.iter_mut().for_each(|p| p.1.reverse());
            };
            if end == 0 {
                turned(&mut parts);
            }
            let (wide, last) = parts.pop().expect("a spline has a part");
            parts.extend(even(wide, last, n, 5e-10 * size));
            if end == 0 {
                turned(&mut parts);
            }
        }
        let mut at = s.knots[0].0;
        let mut knots = vec![(at, 1)];
        let mut inner = Vec::new();
        for (wide, part) in &parts {
            at += wide;
            knots.push((at, p));
            inner.extend(part[1..].iter().cloned());
        }
        inner.pop();
        Some(Spline {
            degree: p,
            knots,
            poles: inner,
        })
    }

    /// The freeform course of the side in plain numbers.
    pub(crate) fn flat(&self, end: [f64; 2]) -> Result<Option<Arc<Flat>>> {
        let Some(s) = &self.spline else {
            return Ok(None);
        };
        let n = s.knots.len();
        let inner = || s.knots[1..n.max(2) - 1].iter().map(|x| x.1);
        if !Self::fits(s) {
            return Err(Error::InvalidInput(
                "the poles of a spline do not fit its knots",
            ));
        }
        let mut poles = vec![val2(&self.start)];
        poles.extend(s.poles.iter().map(val2));
        poles.push(end);
        // Where a knot is repeated in full, only the poles beside it keep the side smooth.
        let mut k = 0;
        for repeats in inner() {
            k += repeats;
            if repeats < s.degree {
                continue;
            }
            let whole = |k: usize| match k {
                0 => self.start.clone(),
                k => s.poles.get(k - 1).cloned().unwrap_or(end.map(Var::from)),
            };
            let (d, e) = (
                sub2(&whole(k), &whole(k - 1)),
                sub2(&whole(k + 1), &whole(k)),
            );
            let across = d[0].clone() * e[1].clone() - d[1].clone() * e[0].clone();
            let l = len2(&d).v * len2(&e).v;
            let ahead = d[0].v * e[0].v + d[1].v * e[1].v > 0.0;
            if !ahead || across.v.abs() > 1e-9 * l || across.d.iter().any(|x| x.abs() > 1e-8 * l) {
                let what = "a spline side has a corner; make two sides of it";
                return Err(Error::InvalidInput(what));
            }
        }
        let flat = Flat::new(s.degree, &s.knots, poles);
        let flat = flat.ok_or(Error::InvalidInput("a spline side has a cusp"))?;
        Ok(Some(Arc::new(flat)))
    }
}

/// Parts of a Bézier curve over a range this `wide` whose last `still` control points
/// coincide, so that it stops at its end. There it is `end + a * s^still + b * s^(still + 1)`
/// at a distance `s` before the end. Halving it again and again keeps every part at a fairly
/// even speed. The rest, where `b` moves it by less than `off`, is replaced by a parabola.
fn even(wide: f64, mut left: Vec<Point2>, still: usize, off: f64) -> Vec<(f64, Vec<Point2>)> {
    let p = left.len() - 1;
    let mix = |a: &Point2, b: &Point2, t: f64| -> Point2 {
        std::array::from_fn(|k| a[k].clone() * Var::from(1.0 - t) + b[k].clone() * Var::from(t))
    };
    let mut out: Vec<(f64, Vec<Point2>)> = Vec::new();
    let add = |out: &mut Vec<(f64, Vec<Point2>)>, part: Vec<Point2>| {
        let step = |a: &Point2, b: &Point2| len2(&sub2(b, a)).v;
        // Go on at the speed at which the last part ends.
        let wide = out.last().map_or(0.5 * wide, |(wide, last)| {
            wide * step(&part[0], &part[1]) / step(&last[p - 1], &last[p])
        });
        out.push((wide, part));
    };
    for _ in 0..40 {
        let mut low = vec![left[0].clone()];
        for n in (1..=p).rev() {
            for i in 0..n {
                left[i] = mix(&left[i], &left[i + 1], 0.5);
            }
            low.push(left[0].clone());
        }
        add(&mut out, low);
        // Where it would arrive going on straight.
        let ahead = mix(&left[0], &left[1], p as f64 / still as f64);
        if len2(&sub2(&ahead, &left[p])).v <= off {
            let mut rest = vec![left[0].clone(), mix(&left[0], &ahead, 0.5), left[p].clone()];
            while rest.len() <= p {
                let n = rest.len();
                let raised = (1..n).map(|i| mix(&rest[i], &rest[i - 1], i as f64 / n as f64));
                rest = (std::iter::once(rest[0].clone()).chain(raised))
                    .chain([rest[n - 1].clone()])
                    .collect();
            }
            add(&mut out, rest);
            return out;
        }
    }
    out
}

/// Parameters from 0 to 1 that grow with the distance between points, and all of it.
fn pace(points: &[Point2]) -> Result<(Vec<Var>, Var)> {
    let steps = points.windows(2).map(|w| sub2(&w[1], &w[0]));
    let lengths: Vec<Var> = steps.map(|d| len2(&d)).collect();
    let total = lengths.iter().fold(Var::from(0.0), |s, l| s + l.clone());
    Ok((paced(&lengths)?, total))
}

/// The plane a sketch is drawn on. The axes are made orthonormal.
#[derive(Clone, Debug)]
pub struct Frame {
    pub origin: V3<Var>,
    pub x: V3<Var>,
    pub y: V3<Var>,
}

impl Frame {
    /// The xy plane.
    pub fn ground() -> Self {
        let axis = |k: usize| std::array::from_fn(|i| Var::from((i == k) as u8 as f64));
        Frame {
            origin: axis(3),
            x: axis(0),
            y: axis(1),
        }
    }

    pub(crate) fn square(&self) -> Result<Self> {
        let (x, y) = (direction(&self.x)?, &self.y);
        let along = dot(&x, y);
        let y = direction(&add(y, &scale(&x, &-along)))?;
        Ok(Frame {
            origin: self.origin.clone(),
            x,
            y,
        })
    }

    pub(crate) fn place(&self, p: &Point2) -> V3<Var> {
        let shift = add(&scale(&self.x, &p[0]), &scale(&self.y, &p[1]));
        add(&self.origin, &shift)
    }

    pub(crate) fn turn(&self, d: &Point2) -> V3<Var> {
        add(&scale(&self.x, &d[0]), &scale(&self.y, &d[1]))
    }
}

/// A unit vector with its derivatives.
pub(crate) fn direction(v: &V3<Var>) -> Result<V3<Var>> {
    let len = dot(v, v).sqrt();
    if !(len.v.is_finite() && len.v > 1e-12) {
        return Err(Error::InvalidInput("a direction has no length"));
    }
    Ok(scale(v, &(Var::from(1.0) / len)))
}

fn sub2(a: &Point2, b: &Point2) -> Point2 {
    [0, 1].map(|i| a[i].clone() - b[i].clone())
}
fn len2(a: &Point2) -> Var {
    (a[0].clone() * a[0].clone() + a[1].clone() * a[1].clone()).sqrt()
}
pub(crate) fn val2(a: &Point2) -> [f64; 2] {
    [a[0].v, a[1].v]
}
fn same(a: &Point2, b: &Point2, tol: f64) -> bool {
    sub2(a, b)
        .iter()
        .all(|d| d.v.abs() <= tol && d.d.iter().all(|x| x.abs() <= 1e-12))
}

/// A side with plain numbers, for checks.
#[derive(Clone)]
pub(crate) struct Shape {
    pub a: [f64; 2],
    pub b: [f64; 2],
    /// Centre, radius, start angle and signed sweep.
    pub arc: Option<([f64; 2], f64, f64, f64)>,
    pub spline: Option<Arc<Flat>>,
}

impl Shape {
    /// Direction of travel at the start or end.
    pub fn heading(&self, end: bool) -> [f64; 2] {
        if let Some(s) = &self.spline {
            return s.heading(if end { 1.0 } else { 0.0 });
        }
        match self.arc {
            None => {
                let d = [self.b[0] - self.a[0], self.b[1] - self.a[1]];
                let n = d[0].hypot(d[1]);
                [d[0] / n, d[1] / n]
            }
            Some((_, _, from, sweep)) => {
                let (s, c) = (from + if end { sweep } else { 0.0 }).sin_cos();
                [-s * sweep.signum(), c * sweep.signum()]
            }
        }
    }

    /// The point after a share of the side, and the direction there.
    pub fn along(&self, share: f64) -> ([f64; 2], [f64; 2]) {
        if let Some(s) = &self.spline {
            return (s.at(share).0, s.heading(share));
        }
        let Some((c, r, from, sweep)) = self.arc else {
            let mix = |k: usize| self.a[k] + share * (self.b[k] - self.a[k]);
            return ([mix(0), mix(1)], self.heading(false));
        };
        let (sin, cos) = (from + share * sweep).sin_cos();
        let way = sweep.signum();
        ([c[0] + r * cos, c[1] + r * sin], [-sin * way, cos * way])
    }

    /// Twice the area swept from the origin.
    pub(crate) fn area(&self) -> f64 {
        if let Some(s) = &self.spline {
            return s.area();
        }
        let chord = self.a[0] * self.b[1] - self.a[1] * self.b[0];
        match self.arc {
            None => chord,
            Some((_, r, _, sweep)) => chord + r * r * (sweep - sweep.sin()),
        }
    }

    /// The corners of a box around the side, with room to spare around an arc.
    pub fn bounds(&self) -> [[f64; 2]; 2] {
        if let Some(s) = &self.spline {
            return s.bounds();
        }
        match self.arc {
            None => [
                [0, 1].map(|i| self.a[i].min(self.b[i])),
                [0, 1].map(|i| self.a[i].max(self.b[i])),
            ],
            Some((c, r, ..)) => [c.map(|x| x - r), c.map(|x| x + r)],
        }
    }

    /// Whether a point of this side's line or circle belongs to the side.
    pub fn holds(&self, p: [f64; 2], slack: f64) -> bool {
        if let Some(s) = &self.spline {
            return s.distance(p) <= slack;
        }
        match self.arc {
            None => {
                let d = self.heading(false);
                let along = (p[0] - self.a[0]) * d[0] + (p[1] - self.a[1]) * d[1];
                let len = (self.b[0] - self.a[0]).hypot(self.b[1] - self.a[1]);
                along >= -slack && along <= len + slack
            }
            Some((c, r, from, sweep)) => {
                let at = (p[1] - c[1]).atan2(p[0] - c[0]);
                let turn = ((at - from) * sweep.signum()).rem_euclid(TAU);
                turn <= sweep.abs() + slack / r || turn >= TAU - slack / r
            }
        }
    }

    /// Distance of a point from the line or circle that this side lies on.
    fn off(&self, p: [f64; 2]) -> f64 {
        if let Some(s) = &self.spline {
            return s.distance(p);
        }
        match self.arc {
            None => {
                let d = self.heading(false);
                ((p[0] - self.a[0]) * d[1] - (p[1] - self.a[1]) * d[0]).abs()
            }
            Some((c, r, ..)) => ((p[0] - c[0]).hypot(p[1] - c[1]) - r).abs(),
        }
    }

    /// Whether a point lies on the side.
    pub(crate) fn passes(&self, p: [f64; 2], slack: f64) -> bool {
        if self.spline.is_some() {
            return self.holds(p, slack);
        }
        let off = match self.arc {
            None => {
                let d = self.heading(false);
                (p[0] - self.a[0]) * d[1] - (p[1] - self.a[1]) * d[0]
            }
            Some((c, r, _, _)) => (p[0] - c[0]).hypot(p[1] - c[1]) - r,
        };
        off.abs() <= slack && self.holds(p, slack)
    }

    pub fn middle(&self) -> [f64; 2] {
        if self.spline.is_some() {
            return self.along(0.5).0;
        }
        match self.arc {
            None => [0, 1].map(|k| 0.5 * (self.a[k] + self.b[k])),
            Some((c, r, from, sweep)) => {
                let (sin, cos) = (from + 0.5 * sweep).sin_cos();
                [c[0] + r * cos, c[1] + r * sin]
            }
        }
    }

    /// Parts of the side that never turn back.
    fn bits(&self) -> Vec<Bit> {
        match (&self.spline, self.arc) {
            (Some(s), _) => s.bits().to_vec(),
            (None, Some(arc)) => Bit::arcs(arc),
            (None, None) => vec![Bit::line(self.a, self.b)],
        }
    }

    /// Cut a line or an arc in two at a point on it.
    pub(crate) fn split(&self, p: [f64; 2]) -> [Shape; 2] {
        let arc = self.arc.map(|(c, r, from, sweep)| {
            let at = (p[1] - c[1]).atan2(p[0] - c[0]);
            let turn = ((at - from) * sweep.signum()).rem_euclid(TAU);
            // A corner at the start can round to just below a full turn.
            let turn = if turn > sweep.abs() { 0.0 } else { turn };
            let turn = turn * sweep.signum();
            [(c, r, from, turn), (c, r, from + turn, sweep - turn)]
        });
        [
            Shape {
                a: self.a,
                b: p,
                arc: arc.map(|a| a[0]),
                spline: None,
            },
            Shape {
                a: p,
                b: self.b,
                arc: arc.map(|a| a[1]),
                spline: None,
            },
        ]
    }

    pub(crate) fn length(&self) -> f64 {
        if let Some(s) = &self.spline {
            return s.length();
        }
        match self.arc {
            None => (self.b[0] - self.a[0]).hypot(self.b[1] - self.a[1]),
            Some((_, r, _, sweep)) => r * sweep.abs(),
        }
    }

    /// How far two sides part between two points where they meet.
    fn parting(&self, o: &Shape, p: [f64; 2], q: [f64; 2]) -> f64 {
        let half = [0.5 * (p[0] + q[0]), 0.5 * (p[1] + q[1])];
        self.off(half).max(o.off(half))
    }

    /// Where a side turns back into the next one, a tip can be too sharp for the drawing,
    /// and the two cross again next to it. A disc in which that happens, and how far
    /// they pass each other there. `None` if it is more than rounding.
    fn tip(&self, next: &Shape, size: f64) -> Option<(([f64; 2], f64), f64)> {
        const COUNT: usize = 200;
        let c = self.b;
        let (u, v) = (self.heading(true), next.heading(false));
        if u[0] * v[0] + u[1] * v[1] > -1.0 + 1e-6 {
            return None;
        }
        let way = |p: [f64; 2]| [p[0] - c[0], p[1] - c[1]];
        // The point of a side this far from the corner.
        let at = |s: &Shape, end: bool, far: f64| {
            let share = |t: f64| if end { 1.0 - t } else { t };
            let away = |t: f64| {
                let d = way(s.along(share(t)).0);
                (d[0].hypot(d[1]), d)
            };
            let (mut lo, mut hi) = (0.0, 0.5);
            if away(hi).0 < far {
                return None;
            }
            for _ in 0..60 {
                let mid = 0.5 * (lo + hi);
                if away(mid).0 < far {
                    lo = mid;
                } else {
                    hi = mid;
                }
            }
            Some(away(hi).1)
        };
        // Which side the first one is on, and how far off, out to where they part.
        let (mut widest, mut lens, mut reach) = (0.0_f64, 0.0, 0.0);
        let mut side = 0.0;
        for k in 1..=COUNT {
            let far = 0.05 * size * 1e-6_f64.powf(1.0 - k as f64 / COUNT as f64);
            let (Some(p), Some(q)) = (at(self, true, far), at(next, false, far)) else {
                break;
            };
            let apart = (p[0] - q[0]).hypot(p[1] - q[1]);
            if apart > ROUND * size {
                break;
            }
            let now = (p[0] * q[1] - p[1] * q[0]).signum();
            if side * now < 0.0 {
                lens = widest;
            }
            (side, widest, reach) = (now, widest.max(apart), far);
        }
        (reach > 0.0).then_some(((c, reach), lens))
    }

    /// Around a point where this side comes to one of another ring: a disc in which they
    /// lie side by side, and how far this one is on the wrong side of the other there.
    /// `None` if it really crosses.
    fn dip(
        &self,
        ring: &Ring,
        other: &Shape,
        p: [f64; 2],
        size: f64,
    ) -> Option<(([f64; 2], f64), f64)> {
        const COUNT: usize = 400;
        let gap = |a: [f64; 2], b: [f64; 2]| (a[0] - b[0]).hypot(a[1] - b[1]);
        let at = |k: usize| self.along(k as f64 / COUNT as f64).0;
        let off = |p: [f64; 2]| other.off(p);
        let close = |k: usize| off(at(k)) <= ROUND * size;
        let near = (0..=COUNT).min_by(|a, b| gap(at(*a), p).total_cmp(&gap(at(*b), p)))?;
        let (mut lo, mut hi) = (near.saturating_sub(1), (near + 1).min(COUNT));
        while lo > 0 && close(lo) {
            lo -= 1;
        }
        while hi < COUNT && close(hi) {
            hi += 1;
        }
        // Where the ring as a whole lies is seen away from here.
        let within = ring.contains(at((near + COUNT / 2) % COUNT));
        let wrong = |p: [f64; 2]| ring.contains(p) != within;
        if hi - lo > COUNT / 8 || wrong(at(lo)) || wrong(at(hi)) {
            return None;
        }
        let part = |k: usize| lo as f64 + (hi - lo) as f64 * k as f64 / 64.0;
        let points = (0..=64).map(|k| self.along(part(k) / COUNT as f64).0);
        let past = points.filter(|p| wrong(*p)).map(off).fold(0.0, f64::max);
        let mid = self.along(part(32) / COUNT as f64).0;
        let reach = gap(at(lo), mid).max(gap(at(hi), mid));
        (past <= ROUND * size).then_some(((mid, 1.01 * reach), past))
    }

    /// Common points of the lines or circles that two sides lie on.
    fn crossings(&self, o: &Shape) -> Vec<[f64; 2]> {
        let on_line = |line: &Shape, c: [f64; 2], r: f64| -> Vec<[f64; 2]> {
            let d = line.heading(false);
            let w = [c[0] - line.a[0], c[1] - line.a[1]];
            let (t, off) = (w[0] * d[0] + w[1] * d[1], w[0] * d[1] - w[1] * d[0]);
            let h = r * r - off * off;
            if h < -1e-9 * r * r {
                return vec![];
            }
            let h = h.max(0.0).sqrt();
            [t - h, t + h]
                .map(|t| [line.a[0] + t * d[0], line.a[1] + t * d[1]])
                .to_vec()
        };
        match (self.arc, o.arc) {
            (None, None) => {
                let (d, e) = (self.heading(false), o.heading(false));
                let det = d[0] * e[1] - d[1] * e[0];
                let w = [o.a[0] - self.a[0], o.a[1] - self.a[1]];
                if det.abs() < 1e-12 {
                    // Parallel sides overlap if an end of one is on the other.
                    let on = |s: &Shape, p: [f64; 2]| {
                        let d = s.heading(false);
                        ((p[0] - s.a[0]) * d[1] - (p[1] - s.a[1]) * d[0]).abs() < 1e-9
                    };
                    let mut out: Vec<_> = [o.a, o.b].into_iter().filter(|p| on(self, *p)).collect();
                    out.extend([self.a, self.b].into_iter().filter(|p| on(o, *p)));
                    return out;
                }
                let t = (w[0] * e[1] - w[1] * e[0]) / det;
                vec![[self.a[0] + t * d[0], self.a[1] + t * d[1]]]
            }
            (None, Some((c, r, ..))) => on_line(self, c, r),
            (Some((c, r, ..)), None) => on_line(o, c, r),
            (Some((c, r, ..)), Some((e, q, ..))) => {
                let w = [e[0] - c[0], e[1] - c[1]];
                let d = w[0].hypot(w[1]);
                if d < 1e-12 * r {
                    let ends = |s: &Shape| [s.a, s.b];
                    return if (r - q).abs() < 1e-9 * r {
                        ends(self).into_iter().chain(ends(o)).collect()
                    } else {
                        vec![]
                    };
                }
                let t = (d * d + r * r - q * q) / (2.0 * d);
                let h = r * r - t * t;
                if h < -1e-9 * r * r {
                    return vec![];
                }
                let h = h.max(0.0).sqrt();
                let foot = [c[0] + t * w[0] / d, c[1] + t * w[1] / d];
                let side = [-w[1] / d * h, w[0] / d * h];
                vec![
                    [foot[0] + side[0], foot[1] + side[1]],
                    [foot[0] - side[0], foot[1] - side[1]],
                ]
            }
        }
    }
}

/// The point near `p` that two sides have in common, with its derivatives.
fn common(
    a: &Side,
    ends: [&Point2; 2],
    b: &Side,
    others: [&Point2; 2],
    p: [f64; 2],
) -> Result<Point2> {
    // How far `p` is off a line or circle, and which way is off.
    let off = |s: &Side, ends: [&Point2; 2]| -> ([f64; 2], Var) {
        let from = |c: &Point2| [0, 1].map(|k| Var::from(p[k]) - c[k].clone());
        match &s.arc {
            Some((c, _)) => {
                let (w, r) = (from(c), len2(&sub2(ends[0], c)));
                let len = len2(&w);
                ([w[0].v / len.v, w[1].v / len.v], len - r)
            }
            None => {
                let d = sub2(ends[1], ends[0]);
                let (w, len) = (from(ends[0]), len2(&d));
                let gap = (w[0].clone() * d[1].clone() - w[1].clone() * d[0].clone()) / len.clone();
                ([d[1].v / len.v, -d[0].v / len.v], gap)
            }
        }
    };
    let ((m, f), (n, g)) = (off(a, ends), off(b, others));
    let det = m[0] * n[1] - m[1] * n[0];
    if det.abs() < 1e-9 {
        return Err(Error::InvalidInput("the sides of a profile cross or touch"));
    }
    let share = |x: f64, y: f64| f.clone() * Var::from(x / det) + g.clone() * Var::from(y / det);
    Ok([
        Var::from(p[0]) - share(n[1], -m[1]),
        Var::from(p[1]) - share(-n[0], m[0]),
    ])
}

/// A closed profile, cleaned: sides that continue each other are one side.
#[derive(Clone)]
pub(crate) struct Ring {
    pub sides: Vec<Side>,
    pub shapes: Vec<Shape>,
}

impl Ring {
    pub fn new(mut sides: Vec<Side>, size: f64) -> Result<Self> {
        let tol = 1e-9 * size;
        for side in &sides {
            if side.numbers().any(|v| !v.v.is_finite()) {
                return Err(Error::InvalidInput("a profile point is not finite"));
            }
        }
        for i in 0..sides.len() {
            let next = sides[(i + 1) % sides.len()].start.clone();
            if let Some(s) = sides[i].flowing(&next, size) {
                sides[i].spline = Some(s);
            }
        }
        if let [Side { start, .. }] = &sides[..] {
            // A loop that comes back at an angle has a corner, so it needs two sides.
            let start = start.clone();
            sides[0].flat(val2(&start))?;
            if let Some(whole) = sides[0].open_spline(&start) {
                if !whole.returns()[0] {
                    sides = whole.halved();
                }
            }
        }
        // Drop sides without length, except a full circle on its own.
        if sides.len() > 1 {
            let n = sides.len();
            let next: Vec<Point2> = (0..n).map(|i| sides[(i + 1) % n].start.clone()).collect();
            let mut i = 0;
            sides.retain(|s| {
                i += 1;
                !s.is_straight() || !same(&s.start, &next[i - 1], tol)
            });
        }
        let mut k = 0;
        while sides.len() > 1 && k < sides.len() {
            let n = sides.len();
            let (a, b) = (&sides[k], &sides[(k + 1) % n]);
            let one = match (&a.arc, &b.arc) {
                _ if a.spline.is_some() || b.spline.is_some() => false,
                (Some((c, x)), Some((e, y))) => x == y && same(c, e, tol),
                (None, None) => {
                    let end = &sides[(k + 2) % n].start;
                    let (d, e) = (sub2(&b.start, &a.start), sub2(end, &a.start));
                    let off = d[0].clone() * e[1].clone() - d[1].clone() * e[0].clone();
                    let along = d[0].v * (e[0].v - d[0].v) + d[1].v * (e[1].v - d[1].v);
                    n > 3
                        && along > 0.0
                        && off.v.abs() <= tol * size
                        && off.d.iter().all(|x| x.abs() <= 1e-9 * size)
                }
                _ => false,
            };
            if one {
                sides.remove((k + 1) % n);
                k = 0;
            } else {
                k += 1;
            }
        }
        let n = sides.len();
        let mut shapes = Vec::new();
        for (i, s) in sides.iter().enumerate() {
            let shape = s.shape(&sides[(i + 1) % n].start, n == 1, size)?;
            shapes.push(shape);
        }
        if sides.is_empty() || (sides.len() < 3 && sides.iter().all(Side::is_straight)) {
            return Err(Error::InvalidInput("a profile encloses no area"));
        }
        Ok(Ring { sides, shapes })
    }

    /// The same ring with a spline that is a whole loop in two halves.
    pub fn with_ends(self, size: f64) -> Result<Self> {
        let whole = match &self.sides[..] {
            [one] => one.open_spline(&one.start),
            _ => None,
        };
        match whole {
            Some(whole) => Ring::new(whole.halved(), size),
            None => Ok(self),
        }
    }

    /// Where a line runs into an arc almost along it, rounding can make them cross again
    /// next to their corner. What lies between the two crossings is then inside out. The
    /// other crossing becomes the corner, so every side stays on its line or circle.
    fn trimmed(self, size: f64) -> Result<Self> {
        let gap = |a: [f64; 2], b: [f64; 2]| (a[0] - b[0]).hypot(a[1] - b[1]);
        let n = self.shapes.len();
        let mut sides = self.sides.clone();
        for i in (0..n).filter(|_| n > 1) {
            let j = (i + 1) % n;
            let (a, b) = (&self.shapes[i], &self.shapes[j]);
            if a.spline.is_some() || b.spline.is_some() {
                continue;
            }
            let again = a.crossings(b).into_iter().find(|p| {
                let d = gap(*p, a.b);
                let lens = a.parting(b, a.b, *p) / size;
                // Two arcs that make a whole ring meet at its other corner too.
                let inner =
                    |s: &Shape| s.holds(*p, 0.0) && gap(*p, s.a).min(gap(*p, s.b)) > 1e-5 * size;
                (1e-5 * size..0.05 * size).contains(&d)
                    && lens <= ROUND
                    && inner(a)
                    && inner(b)
                    && (lens <= fit::now() || fit::loosen(lens))
            });
            if let Some(p) = again {
                let ends = |k: usize| [&self.sides[k].start, &self.sides[(k + 1) % n].start];
                sides[j].start = common(&self.sides[i], ends(i), &self.sides[j], ends(j), p)?;
            }
        }
        let area = self.area();
        let out = Ring::new(sides, size)?;
        // What went is no wider than rounding. An arc must not go round the other way.
        if (out.area() - area).abs() > 10.0 * ROUND * size * size {
            return Err(Error::InvalidInput("the sides of a profile cross or touch"));
        }
        Ok(out)
    }

    pub fn area(&self) -> f64 {
        0.5 * self.shapes.iter().map(Shape::area).sum::<f64>()
    }

    /// The same ring walked the other way.
    pub fn reversed(self, size: f64) -> Result<Self> {
        let n = self.sides.len();
        let sides = (0..n)
            .rev()
            .map(|i| self.sides[i].back(&self.sides[(i + 1) % n].start))
            .collect();
        Ring::new(sides, size)
    }

    /// A point on this ring that none of the others passes through, if there is one.
    pub(crate) fn free_point<'a>(
        &self,
        others: impl Iterator<Item = &'a Ring>,
        size: f64,
    ) -> [f64; 2] {
        let others: Vec<&Ring> = others.collect();
        let free = |p: &[f64; 2]| {
            let shapes = others.iter().flat_map(|r| &r.shapes);
            !shapes.into_iter().any(|s| s.passes(*p, 1e-5 * size))
        };
        let quarters = (self.shapes.iter()).flat_map(|s| [0.25, 0.75].map(|k| s.along(k).0));
        let middles = self.shapes.iter().map(Shape::middle);
        middles
            .chain(quarters)
            .find(free)
            .unwrap_or_else(|| self.shapes[0].middle())
    }

    /// Whether a point lies inside, by the total angle the ring turns around it.
    pub(crate) fn contains(&self, p: [f64; 2]) -> bool {
        let past = |s: &Shape| {
            let [lo, hi] = s.bounds();
            [lo[0] > p[0], lo[1] > p[1], hi[0] < p[0], hi[1] < p[1]]
        };
        let sides: Vec<[bool; 4]> = self.shapes.iter().map(past).collect();
        if (0..4).any(|k| sides.iter().all(|s| s[k])) {
            return false;
        }
        let mut turn = 0.0;
        for s in &self.shapes {
            if let Some(s) = &s.spline {
                turn += s.around(p);
                continue;
            }
            let steps = if s.arc.is_some() { 64 } else { 1 };
            let at = |k: usize| match s.arc {
                Some((c, r, from, sweep)) if k > 0 && k < steps => {
                    let (sin, cos) = (from + sweep * k as f64 / steps as f64).sin_cos();
                    [c[0] + r * cos, c[1] + r * sin]
                }
                _ if k == 0 => s.a,
                _ => s.b,
            };
            for k in 0..steps {
                let (a, b) = (at(k), at(k + 1));
                let (a, b) = ([a[0] - p[0], a[1] - p[1]], [b[0] - p[0], b[1] - p[1]]);
                let across = a[0] * b[1] - a[1] * b[0];
                turn += across.atan2(a[0] * b[0] + a[1] * b[1]);
                // Between an arc and its chord, the arc passes on the other side.
                if let Some((c, r, _, sweep)) = s.arc {
                    if (p[0] - c[0]).hypot(p[1] - c[1]) < r && across * sweep < 0.0 {
                        turn += TAU * sweep.signum();
                    }
                }
            }
        }
        turn.abs() > 0.5 * TAU
    }
}

/// Two sides that touch without crossing, away from a corner they share.
pub(crate) struct Touch {
    /// Ring and side of each.
    at: [(usize, usize); 2],
    p: [f64; 2],
}

/// Find where sides touch, and refuse those that cross.
pub(crate) fn touches(rings: &[&Ring], size: f64) -> Result<Vec<Touch>> {
    let clear = 1e-7 * size;
    let round = ROUND * size;
    let gap = |a: [f64; 2], b: [f64; 2]| (a[0] - b[0]).hypot(a[1] - b[1]);
    let runs_along = |a: &Ring, b: &Ring| {
        let holds = |p| b.shapes.iter().any(|s| s.passes(p, clear));
        (a.shapes.iter()).all(|s| holds(s.a) && holds(s.middle()))
    };
    for (i, a) in rings.iter().enumerate() {
        if rings[i + 1..].iter().any(|b| runs_along(a, b)) {
            return Err(Error::InvalidInput("a profile has the same loop twice"));
        }
    }
    for ring in rings {
        for s in ring.shapes.iter().filter_map(|s| s.spline.as_ref()) {
            if s.meets_itself(ring.shapes.len() == 1, clear).is_some() {
                return Err(Error::InvalidInput("the sides of a profile cross or touch"));
            }
        }
    }
    let mut out = Vec::new();
    let all: Vec<(usize, usize, &Shape)> = rings
        .iter()
        .enumerate()
        .flat_map(|(r, ring)| ring.shapes.iter().enumerate().map(move |(i, s)| (r, i, s)))
        .collect();
    let boxes: Vec<[[f64; 2]; 2]> = all.iter().map(|x| x.2.bounds()).collect();
    for (k, &(r, i, a)) in all.iter().enumerate() {
        for (&(q, j, b), other) in all.iter().zip(&boxes).skip(k + 1) {
            let [lo, hi] = &boxes[k];
            let apart = |i: usize| lo[i].max(other[0][i]) - hi[i].min(other[1][i]);
            if apart(0).max(apart(1)) > 1e-5 * size {
                continue;
            }
            let n = rings[r].shapes.len();
            if a.spline.is_some() || b.spline.is_some() {
                // Whether one leads into the other.
                let leads = [(i + 1) % n == j, (j + 1) % n == i].map(|x| x && r == q);
                let mut known: Vec<([f64; 2], f64)> = Vec::new();
                while let Some(p) = sides_meet(&a.bits(), &b.bits(), leads, clear, &known) {
                    let refused = Error::InvalidInput("the sides of a profile cross or touch");
                    if known.len() > 20 {
                        return Err(refused);
                    }
                    let tips = [(leads[0], a, b), (leads[1], b, a)].into_iter();
                    let tip = tips.filter(|t| t.0).find_map(|(_, a, b)| {
                        let (disc, lens) = a.tip(b, size)?;
                        (gap(p, disc.0) <= disc.1).then_some((disc, lens))
                    });
                    let found = tip.or_else(|| (r != q).then(|| a.dip(rings[q], b, p, size))?);
                    let (disc, lens) = found.ok_or(refused.clone())?;
                    // A hole is cut out later just as it is drawn.
                    let allowed = match tip {
                        Some(_) => lens <= fit::now() * size || fit::loosen(lens / size),
                        None => fit::allows(lens / size),
                    };
                    if !allowed {
                        return Err(refused);
                    }
                    if tip.is_none() {
                        out.push(Touch {
                            at: [(r, i), (q, j)],
                            p,
                        });
                    }
                    known.push(disc);
                }
                continue;
            }
            let meet = a.crossings(b);
            for &p in &meet {
                if !a.holds(p, clear) || !b.holds(p, clear) {
                    continue;
                }
                // A line that runs into an arc can cross it again next to the
                // corner because of rounding.
                let near = |c: [f64; 2]| {
                    let d = gap(c, p);
                    let lens = a.parting(b, c, p);
                    let again = d < 0.05 * size && lens <= round;
                    d < 1e-5 * size || again && fit::loosen(lens / size)
                };
                // Two sides alone share both corners.
                let shared = [(i + 1 == j, a.b), ((j + 1) % n == i, a.a)];
                let shared = shared.iter().filter(|x| r == q && x.0).map(|x| x.1);
                if (shared.min_by(|x, y| gap(*x, p).total_cmp(&gap(*y, p)))).is_some_and(near) {
                    continue;
                }
                let corner = [a.a, a.b, b.a, b.b]
                    .into_iter()
                    .find(|c| gap(*c, p) <= round);
                let lens = match meet[..] {
                    [p, q] => a.parting(b, p, q),
                    _ => f64::INFINITY,
                };
                let p = match corner {
                    Some(c) => c,
                    None if lens <= round && fit::loosen(lens / size) => {
                        let other = meet[(p == meet[0]) as usize];
                        [0, 1].map(|k| 0.5 * (p[k] + other[k]))
                    }
                    None => {
                        return Err(Error::InvalidInput("the sides of a profile cross or touch"))
                    }
                };
                let known = |t: &Touch| gap(t.p, p) < 1e-5 * size;
                if !out.iter().any(known) {
                    out.push(Touch {
                        at: [(r, i), (q, j)],
                        p,
                    });
                }
            }
        }
    }
    Ok(out)
}

/// Refuse sides that cross or touch away from the corner they share.
pub(crate) fn check_rings(rings: &[Ring], size: f64) -> Result<()> {
    let rings: Vec<&Ring> = rings.iter().collect();
    if !touches(&rings, size)?.is_empty() {
        return Err(Error::InvalidInput("the sides of a profile cross or touch"));
    }
    check_holes(&rings, size)
}

/// Refuse holes outside the first ring or inside each other.
fn check_holes(rings: &[&Ring], size: f64) -> Result<()> {
    for (i, ring) in rings.iter().enumerate().skip(1) {
        let others = rings.iter().enumerate().filter(|(j, _)| *j != i);
        let p = ring.free_point(others.map(|o| *o.1), size);
        let inside = |r: &&Ring| r.contains(p);
        if !inside(&rings[0])
            || rings[1..]
                .iter()
                .enumerate()
                .any(|(j, r)| j + 1 != i && inside(r))
        {
            return Err(Error::InvalidInput("a hole is not inside the profile"));
        }
    }
    Ok(())
}

/// Part of a circle where a round wall and a cap meet, from `p` to `q`.
pub(crate) fn arc_edge(
    a: &Surface,
    b: &Surface,
    p: P,
    q: Option<P>,
    along: P,
) -> Result<(Curve, (f64, f64))> {
    let mut room = Bounds::empty();
    room.include(&p, 4.0 * a.a.max(a.b));
    let mut circle = Curve::trace(a, b, p, &room, CURVE_TOL * a.a)?;
    if !circle.closed {
        return Err(Error::Inconsistent("a rim did not close"));
    }
    if dot(&circle.nodes[0].tangent, &along) < 0.0 {
        circle = circle.reversed();
    }
    let len = circle.length();
    let Some(q) = q else {
        return Ok((circle, (0.0, len)));
    };
    let found = circle.nearest(a, b, &q, 1e-6 * a.a)?;
    let t = found.ok_or(Error::Inconsistent("an arc missed its end"))?.0;
    Ok((circle, (0.0, if t <= 0.0 { t + len } else { t })))
}

/// Extrude the area between the first ring and the holes in it.
pub fn extrude(
    feature: &str,
    frame: &Frame,
    rings: &[Vec<Side>],
    along: &V3<Var>,
) -> Result<Solid> {
    let _fit = fit::at_least(fit::FINEST);
    let mut frame = frame.square()?;
    let up = cross(&frame.x, &frame.y);
    let rise = dot(&up, along);
    let depth = norm(&along.clone().map(|v| v.v));
    let mut along = along.clone();
    let mut extent: f64 = 0.0;
    for s in rings.iter().flatten() {
        extent = extent.max(s.start[0].v.abs()).max(s.start[1].v.abs());
        let poles = s.spline.iter().flat_map(|s| s.poles.iter().flatten());
        extent = poles.fold(extent, |e, v| e.max(v.v.abs()));
    }
    let size = extent + depth;
    if !(depth.is_finite() && rise.v.abs() > 1e-9 * size) {
        return Err(Error::InvalidInput("an extrusion encloses no volume"));
    }
    if rise.v < 0.0 {
        // Start from the other end so that the prism always rises.
        frame.origin = add(&frame.origin, &along);
        along = along.map(|v| -v);
    }
    let leans = norm(&cross(&up, &along).map(|v| v.v)) > 1e-12 * depth
        || cross(&up, &along)
            .iter()
            .any(|v| v.d.iter().any(|d| d.abs() > 1e-12));
    let mut clean = Vec::new();
    for (i, r) in rings.iter().enumerate() {
        let ring = Ring::new(r.clone(), size)?.trimmed(size)?;
        let ccw = ring.area() > 0.0;
        clean.push(if ccw == (i == 0) {
            ring
        } else {
            ring.reversed(size)?
        });
    }
    let first = clean
        .first()
        .ok_or(Error::InvalidInput("a profile has no sides"))?;
    if first.area().abs() < 1e-12 * size * size {
        return Err(Error::InvalidInput("a profile encloses no area"));
    }
    if leans && rings.iter().flatten().any(|s| s.arc.is_some()) {
        // Build an upright solid at the world origin and tilt it.
        let rise = dot(&up, &along);
        let square = [0.0.into(), 0.0.into(), rise.clone()];
        let upright = extrude(feature, &Frame::ground(), rings, &square)?;
        return upright.mapped(&Affine {
            axes: [frame.x, frame.y, along.map(|v| v / rise.clone())],
            shift: frame.origin,
        });
    }
    let mut loops: Vec<Loop> = clean
        .into_iter()
        .enumerate()
        .map(|(r, ring)| Loop::new(r, ring))
        .collect();
    let prism = |loops: &[Loop]| prism(feature, &frame, &up, &along, loops);
    // Take loops that touch themselves apart.
    let touching = loop {
        let rings: Vec<&Ring> = loops.iter().map(|l| &l.ring).collect();
        let found = touches(&rings, size)?;
        let Some(t) = found.iter().find(|t| t.at[0].0 == t.at[1].0) else {
            break found;
        };
        if loops.len() > 1000 {
            return Err(Error::InvalidInput("the sides of a profile cross or touch"));
        }
        let whole = loops.remove(t.at[0].0);
        loops.extend(whole.split([t.at[0].1, t.at[1].1], t.p, 1e-7 * size));
    };
    if touching.is_empty() && loops.iter().filter(|l| l.ring.area() > 0.0).count() == 1 {
        loops.sort_by_key(|l| l.ring.area() < 0.0);
        let rings: Vec<&Ring> = loops.iter().map(|l| &l.ring).collect();
        check_holes(&rings, size)?;
        return prism(&loops);
    }
    // Holes that touch something are cut out one by one.
    let hole = |l: &Loop| l.ring.area() < 0.0;
    for (i, h) in loops.iter().enumerate().filter(|(_, l)| hole(l)) {
        let others = || loops.iter().enumerate().filter(|(j, _)| *j != i);
        let p = h.ring.free_point(others().map(|(_, l)| &l.ring), size);
        let around = |l: &Loop| l.ring.contains(p);
        if !others().any(|(_, l)| !hole(l) && around(l))
            || others().any(|(_, l)| hole(l) && around(l))
        {
            return Err(Error::InvalidInput("a hole is not inside the profile"));
        }
    }
    let mut out: Option<Solid> = None;
    for part in loops.iter().filter(|l| !hole(l)) {
        let part = prism(std::slice::from_ref(part))?;
        out = Some(match out {
            None => part,
            Some(all) => boolean(&all, &part, Op::Union)?,
        });
    }
    let mut out = out.ok_or(Error::InvalidInput("a profile encloses no area"))?;
    for h in loops.into_iter().filter(hole) {
        out = boolean(&out, &prism(&[h.flipped()])?, Op::Difference)?;
    }
    Ok(out)
}

/// A simple closed loop, with what each side is part of.
struct Loop {
    ring: Ring,
    walls: Vec<Wall>,
}

/// The whole side that a piece of a loop comes from.
#[derive(Clone)]
struct Wall {
    name: String,
    corner: String,
    ends: [Point2; 2],
}

impl Loop {
    fn new(r: usize, ring: Ring) -> Self {
        let n = ring.sides.len();
        let walls = (0..n)
            .map(|i| Wall {
                name: if r == 0 {
                    format!("side{i}")
                } else {
                    format!("hole{r}-side{i}")
                },
                corner: format!("corner{i}"),
                ends: [i, (i + 1) % n].map(|i| ring.sides[i].start.clone()),
            })
            .collect();
        Loop { ring, walls }
    }

    /// The same loop as the outline of a solid.
    fn flipped(mut self) -> Self {
        let n = self.ring.sides.len();
        self.ring = Ring {
            sides: (0..n)
                .rev()
                .map(|i| self.ring.sides[i].back(&self.ring.sides[(i + 1) % n].start))
                .collect(),
            shapes: self
                .ring
                .shapes
                .iter()
                .rev()
                .map(|s| Shape {
                    a: s.b,
                    b: s.a,
                    arc: s
                        .arc
                        .map(|(c, r, from, sweep)| (c, r, from + sweep, -sweep)),
                    spline: s.spline.as_ref().map(|s| Arc::new(s.reversed())),
                })
                .collect(),
        };
        self.walls.reverse();
        for w in &mut self.walls {
            w.ends.reverse();
        }
        self
    }

    /// Two loops from one that touches itself at `p` on sides `i` and `j`.
    fn split(self, [i, j]: [usize; 2], p: [f64; 2], short: f64) -> [Loop; 2] {
        let n = self.ring.sides.len();
        let at = |i: usize| self.ring.shapes[i].split(p);
        let run = |from: usize, to: usize| {
            let mut out = Loop {
                ring: Ring {
                    sides: vec![],
                    shapes: vec![],
                },
                walls: vec![],
            };
            let mut k = from;
            loop {
                let shape = if k == from {
                    at(k)[1].clone()
                } else if k == to {
                    at(k)[0].clone()
                } else {
                    self.ring.shapes[k].clone()
                };
                if shape.length() > short {
                    let start = if k == from {
                        p.map(Var::from)
                    } else {
                        self.ring.sides[k].start.clone()
                    };
                    out.ring.sides.push(Side {
                        start,
                        ..self.ring.sides[k].clone()
                    });
                    out.ring.shapes.push(shape);
                    out.walls.push(self.walls[k].clone());
                }
                if k == to {
                    return out;
                }
                k = (k + 1) % n;
            }
        };
        [run(i, j), run(j, i)]
    }
}

/// Extrude an outline with holes inside it.
fn prism(
    feature: &str,
    frame: &Frame,
    up: &V3<Var>,
    along: &V3<Var>,
    loops: &[Loop],
) -> Result<Solid> {
    let zero = || Var::from(0.0);
    let plane = |origin: V3<Var>, x: V3<Var>, z: V3<Var>| Surface {
        kind: Kind::Plane,
        origin,
        y: cross(&z, &x),
        x,
        z,
        a: zero(),
        b: zero(),
        cut: 0.0,
        home: 0.0,
        tilt: IDENTITY,
        c: 0.0.into(),
        span: None,
        net: None,
    };
    let down = up.clone().map(|v| -v);
    let top = add(&frame.origin, along);
    let mut out = Solid {
        surfaces: vec![
            record(
                feature,
                "start",
                plane(frame.origin.clone(), frame.x.clone(), down),
            ),
            record(feature, "end", plane(top, frame.x.clone(), up.clone())),
        ],
        vertices: vec![],
        edges: vec![],
        faces: vec![],
        bounds: Bounds::empty(),
        kinks: vec![],
        history: None,
        fit: fit::now(),
        near_misses: fit::missed(),
    };
    let numbers = loops
        .iter()
        .flat_map(|l| &l.ring.sides)
        .flat_map(Side::numbers);
    let extent = numbers.fold(norm(&along.clone().map(|v| v.v)), |e, v| e.max(v.v.abs()));
    let mut caps = [vec![], vec![]];
    for Loop { ring, walls: made } in loops {
        let n = ring.sides.len();
        // Where this ring's walls, corners and edges start in the solid's lists.
        let walls = out.surfaces.len();
        let mut senses = Vec::new();
        let mut strands = Vec::new();
        for (i, side) in ring.sides.iter().enumerate() {
            let [from, to] = &made[i].ends;
            let at = frame.place(from);
            let strand = (side.spline.is_some())
                .then(|| frame.lift(&side.strand(to, &ring.shapes[i], n == 1)));
            strands.push(strand);
            let wall = match &side.arc {
                None if side.spline.is_some() => {
                    senses.push(1.0);
                    let low = strands[i].as_ref().unwrap();
                    ruled(low, &low.mapped(|p| add(p, along)))
                }
                None => {
                    let x = direction(&frame.turn(&sub2(to, from)))?;
                    let z = direction(&cross(&x, along))?;
                    senses.push(1.0);
                    plane(at, x, z)
                }
                Some((c, ccw)) => {
                    senses.push(if *ccw { 1.0 } else { -1.0 });
                    Surface {
                        kind: Kind::Cylinder,
                        origin: frame.place(c),
                        x: frame.x.clone(),
                        y: frame.y.clone(),
                        z: up.clone(),
                        a: len2(&sub2(from, c)),
                        b: zero(),
                        cut: 0.0,
                        home: 0.0,
                        tilt: IDENTITY,
                        c: 0.0.into(),
                        span: None,
                        net: None,
                    }
                }
            };
            out.surfaces.push(record(feature, &made[i].name, wall));
        }
        let corners = out.vertices.len();
        let uprights = out.edges.len();
        for i in (0..n).filter(|_| n > 1) {
            let (before, after) = (walls + (i + n - 1) % n, walls + i);
            let (h, k) = (
                ring.shapes[(i + n - 1) % n].heading(true),
                ring.shapes[i].heading(false),
            );
            let mut on = [before, after];
            let foot = frame.place(&ring.sides[i].start);
            if (h[0] * k[1] - h[1] * k[0]).abs() < 1e-3 {
                // The walls are tangent, so a plane across them fixes the edge.
                let t = frame.turn(&k.map(Var::from));
                let across = plane(foot.clone(), direction(along)?, t);
                on = [after, out.surfaces.len()];
                out.surfaces.push(record(feature, &made[i].corner, across));
            }
            let ends = [foot.clone(), add(&foot, along)].map(|p| p.map(|v| v.v));
            let [a, b] = on.map(|s| &out.surfaces[s].shape);
            let curve = Curve::line(a, b, ends[0], ends[1]);
            for (cap, p) in ends.into_iter().enumerate() {
                let on = vec![on[0], on[1], cap];
                out.vertices.push(Vertex { p, on });
                out.bounds.include(&p, 0.0);
            }
            out.edges.push(Edge {
                on,
                between: [before, after],
                range: (0.0, curve.length()),
                curve: Arc::new(curve),
                ends: Some([corners + 2 * i, corners + 2 * i + 1]),
            });
        }
        let rims = out.edges.len();
        for i in 0..n {
            for cap in 0..2 {
                let on = [walls + i, cap];
                let [a, b] = on.map(|s| &out.surfaces[s].shape);
                let ends = [i, (i + 1) % n].map(|k| corners + 2 * k + cap);
                let (curve, range) = match &ring.sides[i].arc {
                    None if strands[i].is_some() => {
                        let low = strands[i].as_ref().unwrap();
                        let up = scale(&along.clone().map(|v| v.v), &(cap as f64));
                        let at = |t: f64| {
                            let (p, way) = low.sample(t);
                            Ok((add(&p, &up), way))
                        };
                        let curve = low.edge(a, b, &at, CURVE_TOL * extent)?;
                        let len = curve.length();
                        (curve, (0.0, len))
                    }
                    None => {
                        let line =
                            Curve::line(a, b, out.vertices[ends[0]].p, out.vertices[ends[1]].p);
                        let len = line.length();
                        (line, (0.0, len))
                    }
                    Some(_) => {
                        let lift = if cap == 0 { zero() } else { Var::from(1.0) };
                        let start = frame.place(&ring.sides[i].start);
                        let p = add(&start, &scale(along, &lift)).map(|v| v.v);
                        let h = ring.shapes[i].heading(false);
                        let way = frame.turn(&h.map(Var::from)).map(|v| v.v);
                        let q = (n > 1).then(|| out.vertices[ends[1]].p);
                        arc_edge(a, b, p, q, way)?
                    }
                };
                for s in curve.nodes.windows(2) {
                    let bulge = if curve.nodes.len() == 2 {
                        0.0
                    } else {
                        0.1 * dist(&s[0].p, &s[1].p)
                    };
                    s.iter().for_each(|n| out.bounds.include(&n.p, bulge));
                }
                out.edges.push(Edge {
                    on,
                    between: on,
                    range,
                    curve: Arc::new(curve),
                    ends: (n > 1).then_some(ends),
                });
            }
        }
        let go = |edge: usize, forward: bool| Coedge { edge, forward };
        for (i, &sense) in senses.iter().enumerate() {
            let (low, high) = (rims + 2 * i, rims + 2 * i + 1);
            let loops = if n == 1 {
                vec![vec![go(low, true)], vec![go(high, false)]]
            } else {
                let next = uprights + (i + 1) % n;
                vec![vec![
                    go(low, true),
                    go(next, true),
                    go(high, false),
                    go(uprights + i, false),
                ]]
            };
            let bounds = out.edge_bounds(&loops);
            out.faces.push(crate::solid::Face {
                sense,
                ..face(walls + i, loops, bounds)
            });
        }
        caps[0].push((0..n).rev().map(|i| go(rims + 2 * i, false)).collect());
        caps[1].push((0..n).map(|i| go(rims + 2 * i + 1, true)).collect());
    }
    for (i, loops) in caps.into_iter().enumerate() {
        let bounds = out.edge_bounds(&loops);
        out.faces.insert(i, face(i, loops, bounds));
    }
    out.check()?;
    Ok(out)
}

/// The sides of a polygon.
pub fn polygon(points: &[Point2]) -> Vec<Side> {
    points.iter().map(|p| Side::line(p.clone())).collect()
}
