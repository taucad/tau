//! The curves of a STEP file.

use super::file::{Entity, File, Value};
use super::{fail, ReadResult};
use crate::spline::{Grid, MOST};
use crate::vec3::{add, along, cross, dist, dot, norm, scale, sub, unit, Bounds, P};
use std::f64::consts::{FRAC_PI_2, TAU};
use std::sync::Arc;

/// Reads points and directions, in millimetres and radians.
pub struct Space<'a> {
    pub file: &'a File<'a>,
    /// Millimetres in a unit of length, and radians in one of angle.
    pub length: f64,
    pub angle: f64,
    /// What is taken off every point, to stay close to the origin.
    pub center: P,
    /// Corners of facets are one if they are this close to each other.
    pub near: f64,
}

/// An origin with unit axes.
#[derive(Clone, Copy, Debug)]
pub struct Axes {
    pub at: P,
    pub x: P,
    pub y: P,
    pub z: P,
}

/// A spline curve: a net with one row of poles.
#[derive(Clone, Debug)]
pub struct Thread {
    pub grid: Grid,
    pub poles: Vec<P>,
}

#[derive(Clone, Debug)]
pub enum Shape {
    Line {
        at: P,
        way: P,
    },
    /// `at + cos t x + sin t y`
    Round {
        at: P,
        x: P,
        y: P,
    },
    /// `at + cosh t x + sinh t y`
    Hyperbola {
        at: P,
        x: P,
        y: P,
    },
    /// `at + t² x + t y`
    Parabola {
        at: P,
        x: P,
        y: P,
    },
    Spline(Arc<Thread>),
}

/// A stretch of a curve, from one parameter to another that can be smaller.
#[derive(Clone, Debug)]
pub struct Path {
    pub shape: Shape,
    pub from: f64,
    pub to: f64,
}

impl Space<'_> {
    pub fn get(&self, id: u64) -> ReadResult<Entity> {
        self.file.get(id)
    }

    fn triple(&self, id: u64) -> ReadResult<P> {
        let e = self.get(id)?;
        let all = e.values().get(1).unwrap_or(&Value::Nothing).numbers(id)?;
        let part = |i: usize| all.get(i).copied().unwrap_or(0.0);
        Ok([part(0), part(1), part(2)])
    }

    pub fn point(&self, id: u64) -> ReadResult<P> {
        if !self.file.kind(id).eq_ignore_ascii_case("CARTESIAN_POINT") {
            return fail(Some(id), "a point is not given by its coordinates");
        }
        Ok(sub(&scale(&self.triple(id)?, &self.length), &self.center))
    }

    pub fn direction(&self, id: u64) -> ReadResult<P> {
        let d = self.triple(id)?;
        if norm(&d) < 1e-300 {
            return fail(Some(id), "a direction has no length");
        }
        Ok(unit(&d))
    }

    /// A vector with its length.
    pub fn vector(&self, id: u64) -> ReadResult<P> {
        let e = self.get(id)?;
        let size = e.number(2)? * self.length;
        Ok(scale(&self.direction(e.link(1)?)?, &size))
    }

    pub fn vertex(&self, id: u64) -> ReadResult<P> {
        let e = self.get(id)?;
        e.part("VERTEX_POINT")?;
        self.point(e.link(1)?)
    }

    pub fn axes(&self, id: u64) -> ReadResult<Axes> {
        let e = self.get(id)?;
        let given = |i: usize| match e.values().get(i) {
            Some(Value::Ref(id)) => self.direction(*id).map(Some),
            _ => Ok(None),
        };
        let z = given(2)?.unwrap_or([0.0, 0.0, 1.0]);
        let square = |x: &P| {
            let x = along(x, -dot(x, &z), &z);
            (norm(&x) > 1e-6).then(|| unit(&x))
        };
        let x = given(3)?.as_ref().and_then(square);
        let x = x.or_else(|| square(&[1.0, 0.0, 0.0]));
        let x = x.or_else(|| square(&[0.0, 1.0, 0.0])).unwrap();
        Ok(Axes {
            at: self.point(e.link(1)?)?,
            x,
            y: cross(&z, &x),
            z,
        })
    }

    /// Full knots from their values and repeats, for this many poles.
    pub fn knots(
        &self,
        of: u64,
        [repeats, knots]: [&Value; 2],
        fit: usize,
    ) -> ReadResult<Vec<f64>> {
        let (repeats, knots) = (repeats.numbers(of)?, knots.numbers(of)?);
        let each = repeats.iter().zip(&knots);
        let all: Vec<f64> = each.flat_map(|(n, t)| vec![*t; *n as usize]).collect();
        if repeats.len() != knots.len() || all.len() != fit || !all.is_sorted() {
            return fail(Some(of), "the knots of a spline do not fit its poles");
        }
        Ok(all)
    }

    /// The curve under trims and under what else a file wraps around it, and whether it
    /// runs the same way.
    pub fn curve(&self, id: u64) -> ReadResult<(Shape, bool)> {
        let e = self.get(id)?;
        let conic = |a: f64, b: f64| -> ReadResult<(P, P, P)> {
            let f = self.axes(e.link(1)?)?;
            Ok((f.at, scale(&f.x, &a), scale(&f.y, &b)))
        };
        let size = |i: usize| Ok(e.number(i)? * self.length);
        let shape = match e.name() {
            "LINE" => Shape::Line {
                at: self.point(e.link(1)?)?,
                way: unit(&self.vector(e.link(2)?)?),
            },
            "CIRCLE" => {
                let (at, x, y) = conic(size(2)?, size(2)?)?;
                Shape::Round { at, x, y }
            }
            "ELLIPSE" => {
                let (at, x, y) = conic(size(2)?, size(3)?)?;
                Shape::Round { at, x, y }
            }
            "HYPERBOLA" => {
                let (at, x, y) = conic(size(2)?, size(3)?)?;
                Shape::Hyperbola { at, x, y }
            }
            "PARABOLA" => {
                let (at, x, y) = conic(size(2)?, 2.0 * size(2)?)?;
                Shape::Parabola { at, x, y }
            }
            "POLYLINE" => {
                let poles = e.links(1)?;
                let poles: Vec<P> = poles
                    .into_iter()
                    .map(|p| self.point(p))
                    .collect::<ReadResult<_>>()?;
                if let [a, b] = poles[..] {
                    let way = unit(&sub(&b, &a));
                    return Ok((Shape::Line { at: a, way }, true));
                }
                let ends = 0..poles.len() + 2;
                let knot = |i: usize| i.clamp(1, poles.len()) as f64;
                Shape::Spline(Arc::new(Thread::new(
                    1,
                    ends.map(knot).collect(),
                    poles,
                    None,
                )))
            }
            "SURFACE_CURVE" | "SEAM_CURVE" | "INTERSECTION_CURVE" => return self.curve(e.link(1)?),
            "TRIMMED_CURVE" => {
                let (shape, same) = self.curve(e.link(1)?)?;
                return Ok((shape, same == e.yes(4)));
            }
            _ if e.has("B_SPLINE_CURVE") || e.name().contains("_CURVE") => self.spline(&e)?,
            other => return fail(Some(id), format!("curves of type {other} cannot be read")),
        };
        Ok((shape, true))
    }

    fn spline(&self, e: &Entity) -> ReadResult<Shape> {
        // Of several types, each has its own values. A single one has them in a row.
        let (basic, knots) = if e.has("B_SPLINE_CURVE") {
            let own = |name: &str| e.part(name).unwrap_or(&[]);
            (e.part("B_SPLINE_CURVE")?, own("B_SPLINE_CURVE_WITH_KNOTS"))
        } else {
            let all = &e.values()[1..];
            (all, all.get(5..).unwrap_or(&[]))
        };
        let [degree, poles, ..] = basic else {
            return fail(Some(e.id), "a spline lacks its poles");
        };
        let degree = degree.number(e.id)? as usize;
        let poles = poles.links(e.id)?;
        let poles: Vec<P> = poles
            .into_iter()
            .map(|p| self.point(p))
            .collect::<ReadResult<_>>()?;
        let knots = match knots {
            [repeats, knots, ..] => self.knots(e.id, [repeats, knots], poles.len() + degree + 1)?,
            _ => plain_knots(e, degree, poles.len())?,
        };
        let weights = match e.part("RATIONAL_B_SPLINE_CURVE") {
            Ok(w) => Some(w.first().unwrap_or(&Value::Nothing).numbers(e.id)?),
            _ => None,
        };
        check_net(e.id, [&knots], [degree], poles.len(), weights.as_deref())?;
        Ok(Shape::Spline(Arc::new(Thread::new(
            degree, knots, poles, weights,
        ))))
    }

    /// The stretch of an edge's curve between its corners. `same` says whether it runs
    /// the way of the curve. `None` if it is a line from a corner to itself.
    pub fn stretch(
        &self,
        id: u64,
        [p, q]: [P; 2],
        ring: bool,
        same: bool,
    ) -> ReadResult<Option<Path>> {
        let (shape, way) = self.curve(id)?;
        if ring && matches!(shape, Shape::Line { .. }) {
            return Ok(None);
        }
        let same = same == way;
        let from = shape.find(&p);
        let mut to = if ring { from } else { shape.find(&q) };
        if let Some(turn) = shape.period() {
            // Rounding can leave the end just before the start.
            let lap = if same { to - from } else { from - to }.rem_euclid(turn);
            let near = |lap: f64| lap < 1e-9 * turn;
            let lap = match lap {
                _ if ring => turn,
                lap if near(turn - lap) && dist(&p, &q) < 1e-3 * shape.reach() => lap - turn,
                lap => lap,
            };
            to = if same { from + lap } else { from - lap };
        }
        if from == to {
            return fail(Some(id), "an edge has no length");
        }
        Ok(Some(Path { shape, from, to }))
    }
}

/// The knots of a type that does not list them.
pub fn plain_knots(e: &Entity, degree: usize, count: usize) -> ReadResult<Vec<f64>> {
    let is = |part: &str| e.records.iter().any(|r| r.0.starts_with(part));
    let all = 0..count + degree + 1;
    let inner = |i: usize| i.clamp(degree, count) as f64;
    if is("UNIFORM_") {
        Ok(all.map(|i| i as f64).collect())
    } else if is("QUASI_UNIFORM_") {
        Ok(all.map(inner).collect())
    } else if is("BEZIER_") && degree > 0 && (count - 1).is_multiple_of(degree) {
        let piece = |i: usize| (i.clamp(1, count) - 1) / degree;
        Ok(all.map(|i| piece(i) as f64).collect())
    } else {
        fail(
            Some(e.id),
            format!("curves and surfaces of type {} cannot be read", e.name()),
        )
    }
}

pub fn check_net<const N: usize>(
    id: u64,
    knots: [&[f64]; N],
    degree: [usize; N],
    poles: usize,
    weights: Option<&[f64]>,
) -> ReadResult<()> {
    for (all, p) in knots.iter().zip(degree) {
        let sound = (1..=MOST).contains(&p) && all.len() > 2 * p + 1 && {
            let inner = &all[p..all.len() - p];
            // A knot repeated any more would tear the spline apart.
            let torn = |w: &[f64]| w[0] == w[p];
            inner[0] < inner[inner.len() - 1] && !all[1..all.len() - 1].windows(p + 1).any(torn)
        };
        if !sound {
            return fail(Some(id), "the knots of a spline do not fit its degree");
        }
    }
    if weights.is_some_and(|w| w.len() != poles || w.iter().any(|w| *w <= 0.0)) {
        return fail(
            Some(id),
            "the weights of a spline must be positive, one for each pole",
        );
    }
    Ok(())
}

impl Thread {
    pub fn new(degree: usize, knots: Vec<f64>, poles: Vec<P>, weights: Option<Vec<f64>>) -> Self {
        let mut grid = Grid::uniform([1, 1], [2, 2]);
        grid.degree[0] = degree;
        grid.knots[0] = knots;
        // The second row is never reached.
        let twice = |w: Vec<f64>| Arc::new([w.clone(), w].concat());
        let weights = weights.filter(|w| w.iter().any(|x| *x != w[0]));
        grid.weights = weights.map(twice);
        Thread { grid, poles }
    }

    pub fn ends(&self) -> (f64, f64) {
        let g = &self.grid;
        (g.knots[0][g.degree[0]], g.knots[0][g.count(0)])
    }

    /// Point, first and second derivative.
    fn at(&self, t: f64) -> [P; 3] {
        let mut out = [[0.0; 3]; 3];
        for (i, w) in self.grid.weights2(t, 0.0) {
            if let Some(p) = self.poles.get(i) {
                for (o, k) in out.iter_mut().zip([0, 1, 3]) {
                    *o = along(o, w[k], p);
                }
            }
        }
        out
    }

    fn closed(&self) -> bool {
        let (a, b) = self.ends();
        dist(&self.at(a)[0], &self.at(b)[0]) < 1e-6 * self.reach()
    }

    fn reach(&self) -> f64 {
        let mut b = Bounds::empty();
        self.poles.iter().for_each(|p| b.include(p, 0.0));
        b.diagonal()
    }

    /// The parameter of the nearest point.
    fn find(&self, q: &P) -> f64 {
        let breaks = self.grid.breaks(0);
        let parts = 2 * self.grid.degree[0] + 2;
        let pairs = breaks.windows(2);
        let inner = pairs
            .flat_map(|w| (0..parts).map(move |k| w[0] + (w[1] - w[0]) * k as f64 / parts as f64));
        let ts: Vec<f64> = inner.chain(breaks.last().copied()).collect();
        let off: Vec<f64> = ts.iter().map(|t| dist(&self.at(*t)[0], q)).collect();
        let mut best = (f64::INFINITY, ts[0]);
        for i in 0..ts.len() {
            let (lo, hi) = (i.saturating_sub(1), (i + 1).min(ts.len() - 1));
            if off[i] > off[lo]
                || off[i] > off[hi]
                || off[i] > best.0 + dist(&self.at(ts[lo])[0], &self.at(ts[hi])[0])
            {
                continue;
            }
            let mut t = ts[i];
            for _ in 0..30 {
                let [p, d, dd] = self.at(t);
                let w = sub(&p, q);
                let bend = dot(&d, &d) + dot(&w, &dd);
                let bend = if bend > 0.0 { bend } else { dot(&d, &d) };
                let next = (t - dot(&w, &d) / bend).clamp(ts[lo], ts[hi]);
                let done =
                    !next.is_finite() || (next - t).abs() < 1e-15 * (ts[ts.len() - 1] - ts[0]);
                if done {
                    break;
                }
                t = next;
            }
            for t in [t, ts[i]] {
                let d = dist(&self.at(t)[0], q);
                if d < best.0 {
                    best = (d, t);
                }
            }
        }
        best.1
    }
}

impl Shape {
    fn at(&self, t: f64) -> (P, P) {
        let mix = |at: &P, x: &P, y: &P, [a, b]: [f64; 2]| along(&along(at, a, x), b, y);
        let zero = [0.0; 3];
        match self {
            Shape::Line { at, way } => (along(at, t, way), *way),
            Shape::Round { at, x, y } => {
                let (s, c) = t.sin_cos();
                (mix(at, x, y, [c, s]), mix(&zero, x, y, [-s, c]))
            }
            Shape::Hyperbola { at, x, y } => {
                let (s, c) = (t.sinh(), t.cosh());
                (mix(at, x, y, [c, s]), mix(&zero, x, y, [s, c]))
            }
            Shape::Parabola { at, x, y } => {
                (mix(at, x, y, [t * t, t]), mix(&zero, x, y, [2.0 * t, 1.0]))
            }
            Shape::Spline(s) => {
                let (lo, hi) = s.ends();
                // Rounding must not carry an end around to the start.
                let past = (lo - t).max(t - hi) > 1e-9 * (hi - lo);
                let t = if past {
                    lo + (t - lo).rem_euclid(hi - lo)
                } else {
                    t.clamp(lo, hi)
                };
                let [p, d, _] = s.at(t);
                (p, d)
            }
        }
    }

    fn find(&self, p: &P) -> f64 {
        let part = |at: &P, x: &P| dot(&sub(p, at), x) / dot(x, x);
        match self {
            Shape::Line { at, way } => part(at, way),
            Shape::Round { at, x, y } => part(at, y).atan2(part(at, x)),
            Shape::Hyperbola { at, y, .. } => part(at, y).asinh(),
            Shape::Parabola { at, y, .. } => part(at, y),
            Shape::Spline(s) => s.find(p),
        }
    }

    fn period(&self) -> Option<f64> {
        match self {
            Shape::Round { .. } => Some(TAU),
            Shape::Spline(s) if s.closed() => Some(s.ends().1 - s.ends().0),
            _ => None,
        }
    }

    /// About its size, if it has one.
    fn reach(&self) -> f64 {
        match self {
            Shape::Round { x, y, .. } => norm(x) + norm(y),
            Shape::Spline(s) => s.reach(),
            _ => f64::INFINITY,
        }
    }

    /// The curve as a spline, over a range of its parameter. Straight and round pieces
    /// are exact too. `None` for all of a curve that does not end.
    pub fn thread(&self, range: Option<(f64, f64)>) -> Option<Thread> {
        let (from, to, most) = match self {
            Shape::Spline(s) => return Some((**s).clone()),
            Shape::Round { .. } => {
                let (a, b) = range.unwrap_or((0.0, TAU));
                (a, b, FRAC_PI_2)
            }
            _ => (range?.0, range?.1, 1.0),
        };
        if let Shape::Line { .. } = self {
            let ends = [self.at(from).0, self.at(to).0];
            return Some(Thread::new(
                1,
                vec![from, from, to, to],
                ends.to_vec(),
                None,
            ));
        }
        let n = ((to - from).abs() / most - 1e-9).ceil().max(1.0);
        let step = (to - from) / n;
        let (at, x, y) = match self {
            Shape::Round { at, x, y }
            | Shape::Hyperbola { at, x, y }
            | Shape::Parabola { at, x, y } => (at, x, y),
            _ => unreachable!("handled above"),
        };
        let (mut poles, mut weights) = (vec![self.at(from).0], vec![1.0]);
        let mut knots = vec![from; 3];
        for k in 0..n as usize {
            let (a, b) = (from + k as f64 * step, from + (k + 1) as f64 * step);
            let mid = 0.5 * (a + b);
            // Where the tangents at both ends meet.
            let (c, s, w) = match self {
                Shape::Round { .. } => {
                    let w = (0.5 * step).cos();
                    (mid.cos() / w, mid.sin() / w, w)
                }
                Shape::Hyperbola { .. } => {
                    let w = (0.5 * step).cosh();
                    (mid.cosh() / w, mid.sinh() / w, w)
                }
                _ => (a * b, mid, 1.0),
            };
            let end = if k + 1 == n as usize && range.is_none() {
                from
            } else {
                b
            };
            poles.extend([along(&along(at, c, x), s, y), self.at(end).0]);
            weights.extend([w, 1.0]);
            knots.extend([b; 2]);
        }
        knots.push(to);
        Some(Thread::new(2, knots, poles, Some(weights)))
    }
}

impl Path {
    /// The straight way from one point to another.
    pub fn line([a, b]: [P; 2]) -> Self {
        Path {
            shape: Shape::Line {
                at: a,
                way: sub(&b, &a),
            },
            from: 0.0,
            to: 1.0,
        }
    }

    /// The point and the direction at a share of the way.
    pub fn at(&self, share: f64) -> (P, P) {
        let (p, d) = self.shape.at(self.from + share * (self.to - self.from));
        let d = scale(&d, &(self.to - self.from).signum());
        (p, unit(&d))
    }

    /// Shares at which the curve is less smooth than elsewhere.
    pub fn breaks(&self) -> Vec<f64> {
        let Shape::Spline(s) = &self.shape else {
            return vec![];
        };
        let (lo, hi) = s.ends();
        let knots = s.grid.breaks(0).into_iter();
        let turns = knots.flat_map(|t| [t - (hi - lo), t, t + (hi - lo)]);
        let mut out: Vec<f64> = turns
            .map(|t| (t - self.from) / (self.to - self.from))
            .collect();
        out.retain(|k| *k > 1e-6 && *k < 1.0 - 1e-6);
        out.sort_by(f64::total_cmp);
        out.dedup_by(|b, a| *b - *a < 1e-9);
        out
    }

    /// A few points along the way, ends included, with their directions.
    pub fn samples(&self, count: usize) -> Vec<(P, P)> {
        (0..=count)
            .map(|k| self.at(k as f64 / count as f64))
            .collect()
    }

    /// The centre and the axis, if this is part of a circle.
    pub fn circle(&self) -> Option<(P, P)> {
        let Shape::Round { at, x, y } = &self.shape else {
            return None;
        };
        let round = (norm(x) - norm(y)).abs() < 1e-12 * norm(x);
        round.then(|| (*at, unit(&cross(x, y))))
    }
}

/// The same curve moved.
pub fn moved(t: &Thread, by: &P) -> Vec<P> {
    t.poles.iter().map(|p| add(p, by)).collect()
}
