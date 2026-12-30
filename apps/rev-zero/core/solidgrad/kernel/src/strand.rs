//! Freeform curves by their poles, and the surfaces that run through several of them.
//!
//! Knots are plain numbers and only poles carry rates. Where a knot would move with a
//! dimension, it is written down where it is now and the poles beside it carry its share
//! of the motion. That needs one more repeat of the knot than the curve itself does.

use crate::curve::Curve;
use crate::error::{Error, Result};
use crate::measure::gauss;
use crate::scalar::{Real, Var};
use crate::sketch::{Frame, Point2, Shape, Side, Spline};
use crate::spline::Grid;
use crate::surface::Surface;
use crate::vec3::{P, V3};
use std::f64::consts::TAU;
use std::sync::Arc;

/// Degree of the curves that follow arcs, and the largest turn of one piece. They
/// stay within about `2e-11` of the radius.
const ARC: (usize, f64) = (7, TAU / 24.0);

/// Poles of one parameter value, in a row.
type Row<const N: usize> = Vec<[Var; N]>;

/// A curve with poles in `N` dimensions. It starts at the first knot and ends at the
/// last one, or returns to its start there if it is closed.
#[derive(Clone, Debug)]
pub struct Strand<const N: usize> {
    pub degree: usize,
    /// Each knot with its number of repeats. Those at open ends do not matter.
    pub knots: Vec<(f64, usize)>,
    pub closed: bool,
    /// Without the repeats that a closed `Grid` needs.
    pub poles: Vec<[Var; N]>,
}

/// `sum += k p`
fn gather<const N: usize>(sum: &mut [Var; N], k: f64, p: &[Var; N]) {
    for (s, p) in sum.iter_mut().zip(p) {
        s.v += k * p.v;
        if s.d.len() < p.d.len() {
            s.d.resize(p.d.len(), 0.0);
        }
        s.d.iter_mut().zip(&p.d).for_each(|(s, d)| *s += k * d);
    }
}

fn none<const N: usize>() -> [Var; N] {
    std::array::from_fn(|_| Var::from(0.0))
}

fn mix<const N: usize>(terms: &[(f64, &[Var; N])]) -> [Var; N] {
    let mut sum = none();
    terms.iter().for_each(|(k, p)| gather(&mut sum, *k, p));
    sum
}

/// `a p + b q`, where the factors have rates too.
fn blend<const N: usize>(a: &Var, p: &[Var; N], b: &Var, q: &[Var; N]) -> [Var; N] {
    std::array::from_fn(|k| a.clone() * p[k].clone() + b.clone() * q[k].clone())
}

/// A number's rates without its value.
fn drift(x: &Var) -> Var {
    Var {
        v: 0.0,
        ..x.clone()
    }
}

impl<const N: usize> Strand<N> {
    /// The knots as those of a surface, with nothing in the other direction.
    fn grid(&self) -> Grid {
        line_grid(self.degree, &self.knots, self.closed)
    }

    pub fn ends(&self) -> (f64, f64) {
        (self.knots[0].0, self.knots[self.knots.len() - 1].0)
    }

    /// The point at `t`, or a derivative of it.
    fn on(&self, grid: &Grid, t: f64, derivative: usize) -> [Var; N] {
        let (first, b) = grid.row(0, t);
        let n = self.poles.len();
        let term = |(i, w): (usize, &[f64; 3])| (w[derivative], &self.poles[(first + i) % n]);
        mix(&b.iter().enumerate().map(term).collect::<Vec<_>>())
    }

    pub fn at(&self, t: f64) -> [Var; N] {
        self.on(&self.grid(), t, 0)
    }

    /// The point at a parameter that has rates too.
    pub fn along(&self, t: &Var) -> [Var; N] {
        let grid = self.grid();
        let (mut p, slope) = (self.on(&grid, t.v, 0), self.on(&grid, t.v, 1));
        for (p, s) in p.iter_mut().zip(slope) {
            *p = p.clone() + drift(t) * Var::from(s.v);
        }
        p
    }

    /// Its length, and the sum of its points weighted by length.
    pub fn moments(&self) -> (Var, [Var; N]) {
        let grid = self.grid();
        let (mut long, mut sum) = (Var::from(0.0), none());
        for w in self.knots.windows(2) {
            for (x, weight) in gauss(8) {
                let half = 0.5 * (w[1].0 - w[0].0);
                let t = w[0].0 + half * (1.0 + x);
                let slope = self.on(&grid, t, 1);
                let speed = slope
                    .into_iter()
                    .fold(Var::from(0.0), |s, d| s + d.clone() * d);
                let part = speed.sqrt() * Var::from(weight * half);
                let p = self.on(&grid, t, 0);
                for (s, p) in sum.iter_mut().zip(p) {
                    *s = s.clone() + p * part.clone();
                }
                long = long + part;
            }
        }
        (long, sum)
    }

    /// Value of the point at `t` and the derivative there.
    pub fn sample(&self, t: f64) -> ([f64; N], [f64; N]) {
        let grid = self.grid();
        let plain = |k: usize| self.on(&grid, t, k).map(|x| x.v);
        (plain(0), plain(1))
    }

    /// The same poles somewhere else. The map must keep means.
    pub fn mapped<const M: usize>(&self, f: impl Fn(&[Var; N]) -> [Var; M]) -> Strand<M> {
        Strand {
            degree: self.degree,
            knots: self.knots.clone(),
            closed: self.closed,
            poles: self.poles.iter().map(f).collect(),
        }
    }

    pub fn reversed(&self) -> Self {
        let (a, b) = self.ends();
        let mut out = self.clone();
        out.knots = self
            .knots
            .iter()
            .rev()
            .map(|x| (a + b - x.0, x.1))
            .collect();
        out.poles.reverse();
        if self.closed {
            // Pole `i` belongs to the knots from `i - degree` to `i + 1`, counted with
            // their repeats, and the first knot comes first again.
            let n = self.poles.len();
            out.poles
                .rotate_right((self.degree + self.knots[0].1 - 1) % n);
        }
        out
    }

    /// The curve on other knots, which must allow all that it does.
    fn onto(&self, target: &Grid, solve: &[Vec<f64>]) -> Row<N> {
        let grid = self.grid();
        let nodes = target.nodes(0);
        let points: Row<N> = nodes.iter().map(|t| self.on(&grid, *t, 0)).collect();
        weigh(solve, &points)
    }

    /// The stretch from `from` to `to`, which may run past the end of a closed curve.
    /// It is written from 0 to 1, and is closed if it is a whole turn.
    pub fn part(&self, from: &Var, to: &Var) -> Strand<N> {
        let (lo, hi) = self.ends();
        let turn = hi - lo;
        let long = to.v - from.v;
        let closed = self.closed && (long - turn).abs() < 1e-12 * turn;
        let share = |t: f64| (t - from.v) / long;
        let mut knots = vec![(0.0, 1)];
        let laps: &[f64] = if self.closed {
            &[0.0, 1.0, 2.0]
        } else {
            &[0.0]
        };
        let last = self.knots.len() - 1;
        let still = [from, to].iter().all(|x| x.d.iter().all(|d| *d == 0.0));
        let moving = usize::from(!still);
        for lap in laps {
            // The end of a closed curve is its start in the next lap.
            for (i, (t, repeats)) in self.knots.iter().enumerate() {
                let inner = if self.closed {
                    i < last
                } else {
                    i > 0 && i < last
                };
                let at = share(t + lap * turn);
                if !inner {
                    continue;
                }
                let repeats = (repeats + moving).min(self.degree);
                if at.abs() < 1e-12 {
                    knots[0].1 = repeats;
                } else if at > 0.0 && at < 1.0 - 1e-12 {
                    knots.push((at, repeats));
                }
            }
        }
        knots.push((1.0, knots[0].1));
        let target = line_grid(self.degree, &knots, closed);
        let grid = self.grid();
        let point = |s: &f64| {
            let t = blend(
                &Var::from(1.0 - s),
                &[from.clone()],
                &Var::from(*s),
                &[to.clone()],
            );
            let mut at = t[0].v;
            if self.closed {
                at = lo + (at - lo).rem_euclid(turn);
            }
            let (mut p, slope) = (self.on(&grid, at, 0), self.on(&grid, at, 1));
            for (p, s) in p.iter_mut().zip(slope) {
                *p = p.clone() + drift(&t[0]) * Var::from(s.v);
            }
            p
        };
        let points: Row<N> = target.nodes(0).iter().map(point).collect();
        Strand {
            degree: self.degree,
            poles: weigh(&target.fit(0), &points),
            knots,
            closed,
        }
    }
}

pub(crate) fn values(poles: &[V3<Var>]) -> Vec<P> {
    poles.iter().map(|p| [0, 1, 2].map(|k| p[k].v)).collect()
}

fn line_grid(degree: usize, knots: &[(f64, usize)], closed: bool) -> Grid {
    Grid::between([degree, 1], [knots, &[(0.0, 1), (1.0, 1)]], [closed, false])
}

fn weigh<const N: usize>(rows: &[Vec<f64>], points: &[[Var; N]]) -> Row<N> {
    let one = |w: &Vec<f64>| {
        let used = w.iter().copied().zip(points).filter(|x| x.0 != 0.0);
        mix(&used.collect::<Vec<_>>())
    };
    rows.iter().map(one).collect()
}

/// An arc about `center` by an angle, of a circle or an ellipse. It starts at `center + x`
/// and would come to `center + y` after a right angle.
fn arc(center: &Point2, [x, y]: &[Point2; 2], sweep: &Var, closed: bool) -> Strand<2> {
    let (degree, most) = ARC;
    let parts = (sweep.v.abs() / most - 1e-9).ceil().max(1.0) as usize;
    let knots: Vec<(f64, usize)> = (0..=parts).map(|i| (i as f64 / parts as f64, 1)).collect();
    let grid = line_grid(degree, &knots, closed);
    let point = |t: &f64| -> Point2 {
        let (s, c) = (sweep.clone() * Var::from(*t)).sin_cos();
        [0, 1].map(|k| center[k].clone() + x[k].clone() * c.clone() + y[k].clone() * s.clone())
    };
    let points: Row<2> = grid.nodes(0).iter().map(point).collect();
    Strand {
        degree,
        poles: weigh(&grid.fit(0), &points),
        knots,
        closed,
    }
}

/// An ellipse by its centre, half axes and the angle of the first one.
#[derive(Clone, Debug)]
pub struct Ellipse {
    pub center: Point2,
    pub radii: [Var; 2],
    pub turn: Var,
}

impl Ellipse {
    /// Its half axes as vectors.
    fn axes(&self) -> Result<[Point2; 2]> {
        let [a, b] = self.radii.clone();
        if !(a.v > 0.0 && b.v > 0.0 && a.v.is_finite() && b.v.is_finite()) {
            return Err(Error::InvalidInput(
                "the radii of an ellipse must be positive",
            ));
        }
        let (s, c) = self.turn.clone().sin_cos();
        Ok([
            [a.clone() * c.clone(), a * s.clone()],
            [-(b.clone() * s), b * c],
        ])
    }

    /// The whole ellipse as a profile, counterclockwise.
    pub fn whole(&self) -> Result<Side> {
        let axes = self.axes()?;
        let [a, b] = &self.radii;
        if a.v == b.v && a.d == b.d {
            let start = [0, 1].map(|k| self.center[k].clone() + axes[0][k].clone());
            return Ok(Side::arc(start, self.center.clone(), true));
        }
        Ok(arc(&self.center, &axes, &TAU.into(), true).opened().side())
    }

    /// The arc between two of its points, counterclockwise if `ccw`.
    pub fn between(&self, start: &Point2, end: &Point2, ccw: bool) -> Result<Side> {
        let [x, y] = self.axes()?;
        // The angle at which the ellipse passes a point. Rounded points may be a little off.
        let angle = |p: &Point2| -> Result<Var> {
            let d = [0, 1].map(|k| p[k].clone() - self.center[k].clone());
            let along = |axis: &Point2, r: &Var| {
                let dot = d[0].clone() * axis[0].clone() + d[1].clone() * axis[1].clone();
                dot / (r.clone() * r.clone())
            };
            let (c, s) = (along(&x, &self.radii[0]), along(&y, &self.radii[1]));
            if (c.v.hypot(s.v) - 1.0).abs() > 1e-7 {
                return Err(Error::InvalidInput("an arc's ends are not on its ellipse"));
            }
            Ok(s.atan2(c))
        };
        let (from, to) = (angle(start)?, angle(end)?);
        let way = if ccw { 1.0 } else { -1.0 };
        let mut sweep = to - from.clone();
        sweep.v = way * (sweep.v * way).rem_euclid(TAU);
        if sweep.v.abs() < 1e-9 || sweep.v.abs() > TAU - 1e-9 {
            return Err(Error::InvalidInput("an arc of an ellipse has no length"));
        }
        let (s, c) = from.sin_cos();
        let first = [0, 1].map(|k| x[k].clone() * c.clone() + y[k].clone() * s.clone());
        let second = [0, 1].map(|k| y[k].clone() * c.clone() - x[k].clone() * s.clone());
        let mut made = arc(&self.center, &[first, second], &sweep, false);
        // End exactly at the two points, and shift the rest evenly in between.
        let last = made.poles.len() - 1;
        let miss = [(start, 0), (end, last)]
            .map(|(p, i)| [0, 1].map(|k| p[k].clone() - made.poles[i][k].clone()));
        let places = greville(made.degree, &made.knots);
        for (pole, t) in made.poles.iter_mut().zip(places) {
            for (k, x) in pole.iter_mut().enumerate() {
                let by =
                    miss[0][k].clone() * Var::from(1.0 - t) + miss[1][k].clone() * Var::from(t);
                *x = x.clone() + by;
            }
        }
        Ok(made.side())
    }
}

/// The parameters at which the poles of an open curve lie if it is a straight line.
fn greville(degree: usize, knots: &[(f64, usize)]) -> Vec<f64> {
    let last = knots.len() - 1;
    let all: Vec<f64> = (knots.iter().enumerate())
        .flat_map(|(i, x)| vec![x.0; if i == 0 || i == last { degree } else { x.1 }])
        .collect();
    let mean = |w: &[f64]| w.iter().sum::<f64>() / degree as f64;
    all.windows(degree).map(mean).collect()
}

impl Side {
    /// A freeform side as an open curve from 0 to 1.
    pub(crate) fn open_spline(&self, next: &Point2) -> Option<Strand<2>> {
        let s = self.spline.as_ref()?;
        let (a, b) = (s.knots[0].0, s.knots[s.knots.len() - 1].0);
        let mut poles = vec![self.start.clone()];
        poles.extend(s.poles.iter().cloned());
        poles.push(next.clone());
        Some(Strand {
            degree: s.degree,
            knots: s.knots.iter().map(|x| ((x.0 - a) / (b - a), x.1)).collect(),
            closed: false,
            poles,
        })
    }

    /// The side as a curve from 0 to 1. `next` is where it ends, and `shape` its values.
    /// A side that is a whole loop makes a closed curve.
    pub(crate) fn strand(&self, next: &Point2, shape: &Shape, whole: bool) -> Strand<2> {
        if let Some(open) = self.open_spline(next) {
            return if whole { open.joined() } else { open };
        }
        let Some((center, _)) = &self.arc else {
            return Strand {
                degree: 1,
                knots: vec![(0.0, 1), (1.0, 1)],
                closed: false,
                poles: vec![self.start.clone(), next.clone()],
            };
        };
        let (_, _, _, sweep) = shape.arc.expect("an arc has its values");
        let angle = |p: &Point2| {
            let [x, y] = [0, 1].map(|k| p[k].clone() - center[k].clone());
            y.atan2(x)
        };
        let moves = if whole {
            Var::from(0.0)
        } else {
            drift(&(angle(next) - angle(&self.start)))
        };
        let [x, y] = [0, 1].map(|k| self.start[k].clone() - center[k].clone());
        let arms = [[x.clone(), y.clone()], [-y, x]];
        arc(center, &arms, &(Var::from(sweep) + moves), whole)
    }
}

impl Strand<2> {
    /// Whether the end leads on into the start, and whether at the same speed, whatever
    /// the dimensions do.
    pub(crate) fn returns(&self) -> [bool; 2] {
        let grid = self.grid();
        let [a, b] = [self.ends().0, self.ends().1].map(|t| self.on(&grid, t, 1));
        let long = a[0].v.hypot(a[1].v);
        let none = |x: &Var| x.v.abs() < 1e-9 * long && x.d.iter().all(|d| d.abs() < 1e-9 * long);
        let across = a[0].clone() * b[1].clone() - a[1].clone() * b[0].clone();
        let along = a[0].v * b[0].v + a[1].v * b[1].v;
        let straight = none(&(across * Var::from(1.0 / long))) && along > 0.0;
        let gap = [0, 1].map(|k| a[k].clone() - b[k].clone());
        [straight, gap.iter().all(none)]
    }

    /// A curve that ends where it starts, as a closed one.
    fn joined(&self) -> Strand<2> {
        let mut knots = self.knots.clone();
        let repeats = self.degree - usize::from(self.degree > 1 && self.returns()[1]);
        let last = knots.len() - 1;
        (knots[0].1, knots[last].1) = (repeats, repeats);
        let target = line_grid(self.degree, &knots, true);
        Strand {
            degree: self.degree,
            poles: self.onto(&target, &target.fit(0)),
            knots,
            closed: true,
        }
    }

    /// A closed curve written as an open one.
    pub(crate) fn opened(&self) -> Strand<2> {
        let mut knots = self.knots.clone();
        let last = knots.len() - 1;
        (knots[0].1, knots[last].1) = (1, 1);
        let target = line_grid(self.degree, &knots, false);
        // The last node is the first point again.
        Strand {
            degree: self.degree,
            poles: self.onto(&target, &target.fit(0)),
            knots,
            closed: false,
        }
    }

    /// An open curve as two sides of a profile.
    pub(crate) fn halved(&self) -> Vec<Side> {
        let cuts = [0.0, 0.5, 1.0].map(Var::from);
        let half = |w: &[Var]| self.part(&w[0], &w[1]).side();
        cuts.windows(2).map(half).collect()
    }

    /// An open curve as a side of a profile.
    pub(crate) fn side(&self) -> Side {
        Side {
            start: self.poles[0].clone(),
            arc: None,
            spline: Some(Spline {
                degree: self.degree,
                knots: self.knots.clone(),
                poles: self.poles[1..self.poles.len() - 1].to_vec(),
            }),
        }
    }
}

/// Write curves on common knots. All must run from 0 to 1 and be closed or not alike.
pub(crate) fn shared<const N: usize>(strands: &[&Strand<N>]) -> Vec<Strand<N>> {
    let degree = strands.iter().map(|s| s.degree).max().unwrap_or(1);
    let closed = strands[0].closed;
    let mut knots: Vec<(f64, usize)> = Vec::new();
    for s in strands {
        for (t, repeats) in &s.knots {
            let repeats = degree - (s.degree - (*repeats).min(s.degree));
            match knots.iter_mut().find(|x| (x.0 - t).abs() < 1e-12) {
                Some(x) => x.1 = x.1.max(repeats),
                None => knots.push((*t, repeats)),
            }
        }
    }
    knots.sort_by(|a, b| a.0.total_cmp(&b.0));
    if closed {
        let last = knots.len() - 1;
        let repeats = knots[0].1.max(knots[last].1);
        (knots[0].1, knots[last].1) = (repeats, repeats);
    }
    let target = line_grid(degree, &knots, closed);
    let solve = target.fit(0);
    let same = |s: &Strand<N>| {
        let inner = |k: &[(f64, usize)]| k[1..k.len() - 1].to_vec();
        s.degree == degree
            && inner(&s.knots) == inner(&knots)
            && (!closed || s.knots[0].1 == knots[0].1)
    };
    let onto = |s: &&Strand<N>| Strand {
        degree,
        knots: knots.clone(),
        closed,
        poles: if same(s) {
            s.poles.clone()
        } else {
            s.onto(&target, &solve)
        },
    };
    strands.iter().map(onto).collect()
}

/// Rows of poles in one direction, with the knots there.
pub(crate) struct Woven<const N: usize> {
    pub knots: Vec<(f64, usize)>,
    pub rows: Vec<Row<N>>,
    /// The rows at each knot, and those a third of the way to its neighbours.
    on: Vec<Row<N>>,
    before: Vec<Row<N>>,
    after: Vec<Row<N>>,
}

impl<const N: usize> Woven<N> {
    /// The poles of the stretch from knot `i` to the next one alone.
    pub fn strip(&self, i: usize) -> Vec<Row<N>> {
        let rows = [
            &self.on[i],
            &self.after[i],
            &self.before[i + 1],
            &self.on[i + 1],
        ];
        rows.map(Clone::clone).to_vec()
    }
}

/// How to leave the first point of a curve and arrive at the last one.
#[derive(Clone)]
pub(crate) enum End<const N: usize> {
    /// Without bending.
    Free,
    /// With this derivative.
    Along(Row<N>),
}

/// The cubic through rows of points with two continuous derivatives, where `at` has the
/// parameter of each row. For a closed one `at` has one more, for the return to the
/// first row, and the ends do not matter.
pub(crate) fn weave<const N: usize>(
    points: &[Row<N>],
    at: &[Var],
    ends: [End<N>; 2],
    closed: bool,
) -> Woven<N> {
    let n = at.len() - 1;
    let width = points[0].len();
    let row = |i: usize| &points[i % points.len()];
    // Steps, and three times the slopes over them divided by the step.
    let h: Vec<Var> = at.windows(2).map(|w| w[1].clone() - w[0].clone()).collect();
    let back: Vec<Var> = h.iter().map(|h| Var::from(1.0) / h.clone()).collect();
    let pull: Vec<Row<N>> = (0..n)
        .map(|i| {
            let k = Var::from(3.0) * back[i].clone() * back[i].clone();
            let column = |j: usize| blend(&k, &row(i + 1)[j], &-k.clone(), &row(i)[j]);
            (0..width).map(column).collect()
        })
        .collect();
    let one = || Var::from(1.0);
    let two = || Var::from(2.0);
    let zeros = || vec![none(); width];
    // Tangents at all rows from those at the ends, by elimination from the start.
    let solve = |pull: Option<&[Row<N>]>, ends: [End<N>; 2]| -> Vec<Row<N>> {
        let mut factor: Vec<Var> = Vec::new();
        let mut rest: Vec<Row<N>> = Vec::new();
        let [first, last] = ends;
        let force = |i: usize| pull.map_or_else(zeros, |p| p[i].clone());
        match first {
            End::Along(d) => {
                factor.push(0.0.into());
                rest.push(d);
            }
            End::Free => {
                factor.push(Var::from(0.5));
                let k = Var::from(0.5) * h[0].clone();
                let scaled = |p: &[Var; N]| p.clone().map(|x| x * k.clone());
                rest.push(force(0).iter().map(scaled).collect());
            }
        }
        for i in 1..n {
            let (a, c) = (back[i - 1].clone(), back[i].clone());
            let lead = two() * (a.clone() + c.clone()) - a.clone() * factor[i - 1].clone();
            let k = one() / lead;
            let (p, q) = (force(i - 1), force(i));
            let column = |j: usize| -> [Var; N] {
                let all = blend(&one(), &p[j], &one(), &q[j]);
                blend(&k, &all, &-(k.clone() * a.clone()), &rest[i - 1][j])
            };
            let row = (0..width).map(column).collect();
            rest.push(row);
            factor.push(c * k);
        }
        let end = match last {
            End::Along(d) => d,
            End::Free => {
                // Half of the slope before the last row is what bending adds nothing to.
                let k = one() / (two() - factor[n - 1].clone());
                let f = force(n - 1);
                let column = |j: usize| {
                    blend(
                        &(k.clone() * h[n - 1].clone()),
                        &f[j],
                        &-k.clone(),
                        &rest[n - 1][j],
                    )
                };
                (0..width).map(column).collect()
            }
        };
        let mut out = vec![end];
        for i in (0..n).rev() {
            let next = &out[out.len() - 1];
            let column = |j: usize| blend(&one(), &rest[i][j], &-factor[i].clone(), &next[j]);
            let row = (0..width).map(column).collect();
            out.push(row);
        }
        out.reverse();
        out
    };
    let slopes = if closed {
        // Any tangent at the seam gives a curve. One of them makes it bend evenly there.
        let still = || End::Along(zeros());
        let unit = || End::Along(vec![std::array::from_fn(|_| one()); width]);
        let (free, held) = (
            solve(Some(&pull), [still(), still()]),
            solve(None, [unit(), unit()]),
        );
        let (a, c) = (back[n - 1].clone(), back[0].clone());
        let column = |j: usize| -> [Var; N] {
            std::array::from_fn(|k| {
                let part = |m: &Vec<Row<N>>| {
                    a.clone() * m[n - 1][j][k].clone() + c.clone() * m[1][j][k].clone()
                };
                let force = pull[n - 1][j][k].clone() + pull[0][j][k].clone();
                (force - part(&free)) / (two() * (a.clone() + c.clone()) + part(&held))
            })
        };
        let seam: Row<N> = (0..width).map(column).collect();
        solve(Some(&pull), [End::Along(seam.clone()), End::Along(seam)])
    } else {
        solve(Some(&pull), ends)
    };
    // Points and tangents at the knots where they are now.
    let step: Vec<f64> = h.iter().map(|h| h.v).collect();
    let still = |i: usize, j: usize| -> ([Var; N], [Var; N]) {
        let (p, m) = (&row(i)[j], &slopes[i][j]);
        let shift = drift(&at[i]);
        let k = i.min(n - 1);
        let (a, b, l) = (&row(k)[j], &row(k + 1)[j], step[k]);
        let (s, t) = (&slopes[k][j], &slopes[k + 1][j]);
        let sign = if i == k { 1.0 } else { -1.0 };
        let near = if i == k { (s, t) } else { (t, s) };
        let point = std::array::from_fn(|k| p[k].clone() - shift.clone() * m[k].v.into());
        let slope = std::array::from_fn(|k| {
            let bend =
                sign * (6.0 * (b[k].v - a[k].v) / l - 4.0 * near.0[k].v - 2.0 * near.1[k].v) / l;
            m[k].clone() - shift.clone() * bend.into()
        });
        (point, slope)
    };
    let mut minus = Vec::new();
    let mut plus = Vec::new();
    let mut on = Vec::new();
    for i in 0..=n {
        let before = step[(i + n - 1) % n] / 3.0;
        let after = step[i % n] / 3.0;
        let (mut a, mut b, mut c) = (vec![], vec![], vec![]);
        for j in 0..width {
            let (p, m) = still(i, j);
            a.push(mix(&[(1.0, &p), (-before, &m)]));
            b.push(mix(&[(1.0, &p), (after, &m)]));
            c.push(p);
        }
        minus.push(a);
        plus.push(b);
        on.push(c);
    }
    let knots = at.iter().map(|t| (t.v, 2)).collect();
    let mut rows = Vec::new();
    if closed {
        rows.push(plus[n - 1].clone());
        for i in 0..n {
            rows.push(minus[i].clone());
            if i < n - 1 {
                rows.push(plus[i].clone());
            }
        }
    } else {
        rows.push(on[0].clone());
        for i in 0..n {
            rows.push(plus[i].clone());
            rows.push(minus[i + 1].clone());
        }
        rows.push(on[n].clone());
    }
    Woven {
        knots,
        rows,
        on,
        before: minus,
        after: plus,
    }
}

/// Parameters from 0 to 1 that grow with these lengths.
pub(crate) fn paced(lengths: &[Var]) -> Result<Vec<Var>> {
    let mut sums = vec![Var::from(0.0)];
    for l in lengths {
        sums.push(sums[sums.len() - 1].clone() + l.clone());
    }
    let total = sums[sums.len() - 1].clone();
    if !(total.v > 0.0 && total.v.is_finite()) || lengths.iter().any(|l| l.v < 1e-9 * total.v) {
        return Err(Error::InvalidInput("points of a smooth curve coincide"));
    }
    let mut out: Vec<Var> = sums.into_iter().map(|s| s / total.clone()).collect();
    out[0] = 0.0.into();
    *out.last_mut().unwrap() = 1.0.into();
    Ok(out)
}

/// The surface over rows of poles, each on the knots and in the sense of `like`.
pub(crate) fn sheet(
    like: &Strand<3>,
    rows: Vec<Row<3>>,
    degree: usize,
    knots: &[(f64, usize)],
) -> Surface<Var> {
    let mut around = like.knots.clone();
    if like.closed {
        // Surfaces that close do so after a full turn.
        around.iter_mut().for_each(|x| x.0 *= TAU);
    }
    let grid = Grid::between(
        [like.degree, degree],
        [&around, knots],
        [like.closed, false],
    );
    let mut poles: Vec<V3<Var>> = Vec::new();
    for row in rows {
        let again = if like.closed { like.degree } else { 0 };
        let n = row.len();
        poles.extend((0..n + again).map(|i| row[i % n].clone()));
    }
    let grid = grid.going_forward(&values(&poles));
    Surface::spline(Arc::new(grid), poles)
}

/// The surface of straight lines between two curves on the same knots.
pub(crate) fn ruled(low: &Strand<3>, high: &Strand<3>) -> Surface<Var> {
    let rows = vec![low.poles.clone(), high.poles.clone()];
    sheet(low, rows, 1, &[(0.0, 1), (1.0, 1)])
}

impl<const N: usize> Strand<N> {
    /// The edge along this curve, or along another with the same bends, on two surfaces.
    pub(crate) fn edge(
        &self,
        a: &Surface,
        b: &Surface,
        at: &dyn Fn(f64) -> Result<([f64; 3], [f64; 3])>,
        tol: f64,
    ) -> Result<Curve> {
        let mut spans = vec![];
        for w in self.knots.windows(2) {
            spans.extend([w[0].0, 0.5 * (w[0].0 + w[1].0)]);
        }
        spans.push(self.ends().1);
        let unit = |t: f64| at(t).map(|(p, way)| (p, crate::vec3::unit(&way)));
        Curve::fitted(a, b, &unit, &spans, self.closed, tol)
    }
}

impl Frame {
    pub(crate) fn lift(&self, s: &Strand<2>) -> Strand<3> {
        s.mapped(|p| self.place(p))
    }
}
