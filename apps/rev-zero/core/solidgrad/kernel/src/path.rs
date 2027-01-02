// Changed for Rev0, as README.md beside `src` says.
//! Paths in space, and the frame that travels along them.
//!
//! A path is a row of straight lines, arcs and smooth curves. The frame on it turns
//! with the path but never about it, so an outline that rides on it is not twisted by
//! the path itself. How far a plain turn from the start of a stretch would twist is an
//! integral over the stretch, which carries derivatives like everything else.

use crate::error::{Error, Result};
use crate::scalar::{Real, Var};
use crate::sketch::direction;
use crate::vec3::{add, cross, dot, norm, scale, sub, P, V3};
use std::f64::consts::{PI, TAU};

/// One step of a path, from where the last one ended.
#[derive(Clone, Debug)]
pub enum Step {
    /// A straight line. The corner where it ends is rounded with the radius, if there
    /// is one and a line follows.
    Line { to: V3<Var>, round: Option<Var> },
    /// A circular arc through a point or, without one, straight on from the last step.
    Arc {
        through: Option<V3<Var>>,
        to: V3<Var>,
    },
    /// A smooth curve through all the points. It sets off in the direction `start` and
    /// arrives in the direction `end`. Without them it follows its neighbours, and
    /// where there are none it ends without bending.
    Curve {
        points: Vec<V3<Var>>,
        start: Option<V3<Var>>,
        end: Option<V3<Var>>,
    },
}

/// A path through space.
#[derive(Clone, Debug)]
pub struct SweepPath {
    pub start: V3<Var>,
    pub steps: Vec<Step>,
    /// Whether the path returns to its start and goes on smoothly there.
    pub closed: bool,
}

const BROKEN: Error = Error::InvalidInput("a path stops or turns back on itself");

/// The shape of a stretch, over `0` to `1`.
#[derive(Clone, Debug)]
pub(crate) enum Way<T> {
    Line {
        from: V3<T>,
        by: V3<T>,
    },
    /// From `centre + radius x`, turning towards `y`.
    Arc {
        centre: V3<T>,
        x: V3<T>,
        y: V3<T>,
        radius: T,
        angle: T,
    },
    /// Four Bézier points.
    Cubic([V3<T>; 4]),
}

fn weigh<T: Real, const N: usize>(points: &[V3<T>; 4], w: [T; N], first: usize) -> V3<T> {
    let mut out: V3<T> = std::array::from_fn(|_| T::cst(0.0));
    for (p, w) in points[first..].iter().zip(&w) {
        out = add(&out, &scale(p, w));
    }
    out
}

impl<T: Real> Way<T> {
    /// Position and its first two derivatives.
    fn at(&self, s: f64) -> [V3<T>; 3] {
        let k = |v: f64| T::cst(v);
        let none = || std::array::from_fn(|_| T::cst(0.0));
        match self {
            Way::Line { from, by } => [add(from, &scale(by, &k(s))), by.clone(), none()],
            Way::Arc {
                centre,
                x,
                y,
                radius,
                angle,
            } => {
                let (sin, cos) = (angle.clone() * k(s)).sin_cos();
                let out = add(&scale(x, &cos), &scale(y, &sin));
                let on = sub(&scale(y, &cos), &scale(x, &sin));
                let speed = radius.clone() * angle.clone();
                [
                    add(centre, &scale(&out, radius)),
                    scale(&on, &speed),
                    scale(&out, &(-(speed * angle.clone()))),
                ]
            }
            Way::Cubic(b) => {
                let r = 1.0 - s;
                let first = [
                    -3.0 * r * r,
                    3.0 * r * r - 6.0 * r * s,
                    6.0 * r * s - 3.0 * s * s,
                    3.0 * s * s,
                ];
                let second = [6.0 * r, 6.0 * s - 12.0 * r, 6.0 * r - 12.0 * s, 6.0 * s];
                let value = [r * r * r, 3.0 * r * r * s, 3.0 * r * s * s, s * s * s];
                [value, first, second].map(|w| weigh(b, w.map(k), 0))
            }
        }
    }

    fn map<U>(&self, f: &impl Fn(&T) -> U) -> Way<U> {
        let v = |a: &V3<T>| [f(&a[0]), f(&a[1]), f(&a[2])];
        match self {
            Way::Line { from, by } => Way::Line {
                from: v(from),
                by: v(by),
            },
            Way::Arc {
                centre,
                x,
                y,
                radius,
                angle,
            } => Way::Arc {
                centre: v(centre),
                x: v(x),
                y: v(y),
                radius: f(radius),
                angle: f(angle),
            },
            Way::Cubic(b) => Way::Cubic([v(&b[0]), v(&b[1]), v(&b[2]), v(&b[3])]),
        }
    }

    fn halves(&self) -> [Way<T>; 2] {
        let Way::Cubic([a, b, c, d]) = self else {
            unreachable!("only a cubic is divided")
        };
        let mid = |p: &V3<T>, q: &V3<T>| scale(&add(p, q), &T::cst(0.5));
        let (ab, bc, cd) = (mid(a, b), mid(b, c), mid(c, d));
        let (l, r) = (mid(&ab, &bc), mid(&bc, &cd));
        let m = mid(&l, &r);
        [
            Way::Cubic([a.clone(), ab, l, m.clone()]),
            Way::Cubic([m, r, cd, d.clone()]),
        ]
    }
}

fn unit_of<T: Real>(v: &V3<T>) -> V3<T> {
    scale(v, &(T::cst(1.0) / dot(v, v).sqrt()))
}

/// The smallest turn that takes direction `a` to `b`, on a vector across `a`.
fn swung<T: Real>(v: &V3<T>, a: &V3<T>, b: &V3<T>) -> V3<T> {
    let share = dot(v, b) / (T::cst(1.0) + dot(a, b));
    sub(v, &scale(&add(a, b), &share))
}

const GAUSS: [(f64, f64); 8] = [
    (0.0950125098376374, 0.1894506104550685),
    (0.2816035507792589, 0.1826034150449236),
    (0.4580167776572274, 0.1691565193950025),
    (0.6178762444026438, 0.1495959888165767),
    (0.755404408355003, 0.1246289712555339),
    (0.8656312023878318, 0.0951585116824928),
    (0.9445750230732326, 0.0622535239386479),
    (0.9894009349916499, 0.0271524594117541),
];

/// Integrate over `0` to `s`.
fn integral<T: Real>(s: f64, f: impl Fn(f64) -> T) -> T {
    let mut sum = T::cst(0.0);
    for (x, w) in GAUSS {
        for x in [-x, x] {
            sum = sum + f(0.5 * s * (1.0 + x)) * T::cst(0.5 * s * w);
        }
    }
    sum
}

/// A stretch with the frame at its start.
#[derive(Clone, Debug)]
pub(crate) struct Span<T> {
    pub way: Way<T>,
    pub x: V3<T>,
    pub y: V3<T>,
    /// Length of the path before this stretch, and of the stretch.
    pub before: T,
    pub length: T,
    /// How far along the path the points on `x` and `y` move out at the start and at
    /// the end, where the outline is cut slanted at a corner.
    pub lean: [[T; 2]; 2],
}

/// A place on a path: the point, its direction, and two axes across it.
#[derive(Clone, Debug)]
pub(crate) struct Spot<T> {
    pub p: V3<T>,
    pub t: V3<T>,
    pub x: V3<T>,
    pub y: V3<T>,
}

impl<T: Real> Span<T> {
    pub fn heading(&self, s: f64) -> V3<T> {
        unit_of(&self.way.at(s)[1])
    }

    pub fn run(&self, s: f64) -> T {
        match &self.way {
            Way::Cubic(_) => integral(s, |s| {
                let d = &self.way.at(s)[1];
                dot(d, d).sqrt()
            }),
            _ => self.length.clone() * T::cst(s),
        }
    }

    /// The angle by which the smallest turn from the start twists the frame.
    fn twist(&self, s: f64) -> T {
        let from = self.heading(0.0);
        integral(s, |s| {
            let [_, d, e] = self.way.at(s);
            let speed = dot(&d, &d);
            let bend = dot(&from, &cross(&d, &e)) / speed.clone();
            bend / (T::cst(1.0) + dot(&from, &d) / speed.sqrt())
        })
    }

    /// The frame at a share `s` of the stretch, not yet slanted.
    pub fn spot(&self, s: f64) -> Spot<T> {
        let [p, d, _] = self.way.at(s);
        let t = unit_of(&d);
        let [x, y] = match &self.way {
            Way::Line { .. } => [self.x.clone(), self.y.clone()],
            Way::Arc { x, y, angle, .. } => {
                let (sin, cos) = (angle.clone() * T::cst(s)).sin_cos();
                let z = cross(x, y);
                [&self.x, &self.y].map(|v| {
                    let (a, b, c) = (dot(v, x), dot(v, y), dot(v, &z));
                    let along = a.clone() * cos.clone() - b.clone() * sin.clone();
                    let ahead = a * sin.clone() + b * cos.clone();
                    add(&add(&scale(x, &along), &scale(y, &ahead)), &scale(&z, &c))
                })
            }
            Way::Cubic(_) => {
                let from = self.heading(0.0);
                let [x, y] = [&self.x, &self.y].map(|v| swung(v, &from, &t));
                turned(&x, &y, &self.twist(s))
            }
        };
        Spot { p, t, x, y }
    }
}

/// Both axes, turned from the first towards the second.
fn turned<T: Real>(x: &V3<T>, y: &V3<T>, angle: &T) -> [V3<T>; 2] {
    let (sin, cos) = angle.clone().sin_cos();
    [
        add(&scale(x, &cos), &scale(y, &sin)),
        sub(&scale(y, &cos), &scale(x, &sin)),
    ]
}

/// Slopes at points of a cubic with two continuous derivatives. `steps` are the
/// parameter lengths between the points. A closed curve lists its first point again.
fn slopes<T: Real>(
    points: &[V3<T>],
    steps: &[T],
    ends: [Option<V3<T>>; 2],
    closed: bool,
) -> Vec<V3<T>> {
    let k = |v: f64| T::cst(v);
    let m = points.len();
    let n = if closed { m - 1 } else { m };
    // Rows of the system: the columns that are not zero, and the right side.
    let mut rows: Vec<Vec<Option<T>>> = vec![vec![None; n]; n];
    let mut rhs: Vec<V3<T>> = Vec::new();
    let put = |row: &mut Vec<Option<T>>, j: usize, v: T| {
        row[j] = Some(match row[j].take() {
            None => v,
            Some(w) => w + v,
        });
    };
    let chord = |i: usize| sub(&points[i + 1], &points[i]);
    for (i, row) in rows.iter_mut().enumerate() {
        let first = !closed && i == 0;
        let last = !closed && i == n - 1;
        if first || last {
            let end = if first { &ends[0] } else { &ends[1] };
            match end {
                Some(d) => {
                    put(row, i, k(1.0));
                    rhs.push(d.clone());
                }
                None => {
                    let (j, side) = if first { (1, 0) } else { (n - 2, n - 2) };
                    put(row, i, k(2.0));
                    put(row, j, k(1.0));
                    rhs.push(scale(&chord(side), &(k(3.0) / steps[side].clone())));
                }
            }
            continue;
        }
        let (a, b) = ((i + n - 1) % n, i);
        let (p, q) = (k(1.0) / steps[a].clone(), k(1.0) / steps[b].clone());
        put(row, a, p.clone());
        put(row, i, k(2.0) * (p.clone() + q.clone()));
        put(row, (i + 1) % n, q.clone());
        let pull = |i: usize, w: T| scale(&chord(i), &(k(3.0) * w.clone() * w));
        rhs.push(add(&pull(a, p), &pull(b, q)));
    }
    // The diagonal dominates, so no rows need to change places.
    for i in 0..n {
        let lead = rows[i][i].clone().expect("the diagonal is never empty");
        let pivot: Vec<(usize, T)> = (i + 1..n)
            .filter_map(|j| rows[i][j].clone().map(|v| (j, v)))
            .collect();
        for r in i + 1..n {
            let Some(v) = rows[r][i].take() else { continue };
            let share = v / lead.clone();
            for (j, w) in &pivot {
                put(&mut rows[r], *j, -(share.clone() * w.clone()));
            }
            rhs[r] = sub(&rhs[r], &scale(&rhs[i], &share));
        }
    }
    for i in (0..n).rev() {
        let mut sum = rhs[i].clone();
        for j in i + 1..n {
            if let Some(w) = &rows[i][j] {
                sum = sub(&sum, &scale(&rhs[j], w));
            }
        }
        let lead = rows[i][i].clone().expect("the diagonal is never empty");
        rhs[i] = scale(&sum, &(k(1.0) / lead));
    }
    if closed {
        rhs.push(rhs[0].clone());
    }
    rhs
}

/// Bézier points between neighbouring points with these slopes.
fn beziers<T: Real>(points: &[V3<T>], steps: &[T], slopes: &[V3<T>]) -> Vec<[V3<T>; 4]> {
    let third = |h: &T| h.clone() * T::cst(1.0 / 3.0);
    (0..steps.len())
        .map(|i| {
            let h = third(&steps[i]);
            let (p, q) = (&points[i], &points[i + 1]);
            [
                p.clone(),
                add(p, &scale(&slopes[i], &h)),
                sub(q, &scale(&slopes[i + 1], &h)),
                q.clone(),
            ]
        })
        .collect()
}

/// The size of the outline along the path: a smooth function through given sizes at
/// shares of the length.
#[derive(Clone, Debug)]
pub(crate) struct Sizes<T> {
    pub at: Vec<T>,
    curve: Vec<[V3<T>; 4]>,
}

impl<T: Real> Sizes<T> {
    /// A `closed` path ends with the size that it starts with, and runs on smoothly.
    fn new(sizes: &[[T; 2]], closed: bool) -> Self {
        let zero = || T::cst(0.0);
        let points: Vec<V3<T>> = sizes
            .iter()
            .map(|s| [s[1].clone(), zero(), zero()])
            .collect();
        let steps: Vec<T> = sizes
            .windows(2)
            .map(|w| w[1][0].clone() - w[0][0].clone())
            .collect();
        let slopes = slopes(&points, &steps, [None, None], closed);
        Sizes {
            at: sizes.iter().map(|s| s[0].clone()).collect(),
            curve: beziers(&points, &steps, &slopes),
        }
    }

    /// A closed path goes on after its whole length.
    pub fn get(&self, share: &T) -> T {
        let n = self.curve.len();
        let mut share = share.clone();
        if share.val() > 1.0 + 1e-9 {
            share = share - T::cst(1.0);
        }
        let i = (1..n)
            .find(|&i| share.val() < self.at[i].val())
            .unwrap_or(n)
            - 1;
        let long = self.at[i + 1].clone() - self.at[i].clone();
        let s = (share.clone() - self.at[i].clone()) / long;
        let r = T::cst(1.0) - s.clone();
        let [a, b, c, d] = [0, 1, 2, 3].map(|k| self.curve[i][k][0].clone());
        let three = || T::cst(3.0);
        let (rr, ss) = (r.clone() * r.clone(), s.clone() * s.clone());
        rr.clone() * r.clone() * a
            + three() * rr * s.clone() * b
            + three() * r * ss.clone() * c
            + ss * s * d
    }
}

/// A path with its frame, and what happens to an outline along it.
#[derive(Clone, Debug)]
pub(crate) struct Track<T> {
    /// Stretches in a row, grouped into those that a face can follow in one.
    pub layers: Vec<Vec<Span<T>>>,
    /// Whether there is a corner at the start of each layer.
    pub corners: Vec<bool>,
    /// The layers that start at a corner beside an arc or a curve. There the outline is
    /// not slanted, and the two sides have to be joined.
    pub cuts: Vec<usize>,
    pub total: T,
    /// Turn about the path from start to end.
    pub twist: Option<T>,
    /// The angle from the axes at the start of a closed path to those that come back
    /// without that turn.
    pub off: T,
    pub sizes: Option<Sizes<T>>,
}

/// Where the outline is at some point of the way. A point `(a, b)` of it is at
/// `o + a x + b y`.
#[derive(Clone, Debug)]
pub(crate) struct Station<T> {
    pub o: V3<T>,
    pub x: V3<T>,
    pub y: V3<T>,
}

impl<T: Real> Station<T> {
    pub fn place(&self, p: &[T; 2]) -> V3<T> {
        let across = add(&scale(&self.x, &p[0]), &scale(&self.y, &p[1]));
        add(&self.o, &across)
    }
}

impl<T: Real> Track<T> {
    /// Whether the outline keeps its size and is not turned about the path.
    pub fn steady(&self) -> bool {
        self.twist.is_none() && self.sizes.is_none()
    }

    /// The span at `v` and the place in it.
    pub fn locate(&self, layer: usize, v: f64) -> (&Span<T>, f64) {
        let spans = &self.layers[layer];
        // As `breaks` has them, without making all of them for one place.
        let n = spans.len();
        let at = |i: usize| i as f64 / n as f64;
        let mut i = ((v * n as f64) as usize).min(n - 1);
        while i > 0 && v < at(i) {
            i -= 1;
        }
        while i + 1 < n && v >= at(i + 1) {
            i += 1;
        }
        let s = (v - at(i)) / (at(i + 1) - at(i));
        (&spans[i], s)
    }

    /// Where in a layer its spans start and end, from `0` to `1`. They are spaced
    /// evenly. If this followed their lengths, a point at a fixed place in the layer
    /// would slide along the path when a parameter changes one of them.
    pub fn breaks(&self, layer: usize) -> Vec<f64> {
        let n = self.layers[layer].len();
        (0..=n).map(|i| i as f64 / n as f64).collect()
    }

    fn share(&self, span: &Span<T>, s: f64) -> T {
        (span.before.clone() + span.run(s)) / self.total.clone()
    }

    pub fn station(&self, layer: usize, v: f64) -> Station<T> {
        let (span, s) = self.locate(layer, v);
        let Spot { p, t, x, y } = span.spot(s);
        let lean = |k: usize| {
            span.lean[0][k].clone() * T::cst(1.0 - s) + span.lean[1][k].clone() * T::cst(s)
        };
        let mut axes = [x, y];
        if let Way::Line { .. } = span.way {
            let [x, y] = axes;
            axes = [add(&x, &scale(&t, &lean(0))), add(&y, &scale(&t, &lean(1)))];
        }
        if !self.steady() {
            let share = self.share(span, s);
            if let Some(all) = &self.twist {
                axes = turned(&axes[0], &axes[1], &(all.clone() * share.clone()));
            }
            if let Some(sizes) = &self.sizes {
                let k = sizes.get(&share);
                axes = axes.map(|a| scale(&a, &k));
            }
        }
        let [x, y] = axes;
        Station { o: p, x, y }
    }
}

impl Track<Var> {
    /// The layers from one to before another. Those past the end of a closed path go on
    /// from there.
    pub fn part(&self, from: usize, to: usize) -> Track<Var> {
        let n = self.layers.len();
        let mut layers = self.layers[from.min(n)..to.min(n)].to_vec();
        for l in from.max(n)..to {
            let mut spans = self.layers[l - n].clone();
            for span in &mut spans {
                let [x, y] = turned(&span.x, &span.y, &self.off);
                (span.x, span.y) = (x, y);
                span.before = span.before.clone() + self.total.clone();
            }
            layers.push(spans);
        }
        Track {
            layers,
            corners: (from..to).map(|l| self.corners[l % n]).collect(),
            cuts: vec![],
            ..self.clone()
        }
    }

    /// The same track without derivatives.
    pub fn value(&self) -> Track<f64> {
        let f = |v: &Var| v.v;
        let v3 = |a: &V3<Var>| [a[0].v, a[1].v, a[2].v];
        let span = |s: &Span<Var>| Span {
            way: s.way.map(&f),
            x: v3(&s.x),
            y: v3(&s.y),
            before: s.before.v,
            length: s.length.v,
            lean: [0, 1].map(|i| [s.lean[i][0].v, s.lean[i][1].v]),
        };
        Track {
            layers: (self.layers.iter())
                .map(|l| l.iter().map(span).collect())
                .collect(),
            corners: self.corners.clone(),
            cuts: self.cuts.clone(),
            total: self.total.v,
            off: self.off.v,
            twist: self.twist.as_ref().map(f),
            sizes: self.sizes.as_ref().map(|s| Sizes {
                at: s.at.iter().map(f).collect(),
                curve: (s.curve.iter())
                    .map(|b| [v3(&b[0]), v3(&b[1]), v3(&b[2]), v3(&b[3])])
                    .collect(),
            }),
        }
    }
}

/// Whether a value and its rates vanish.
pub(crate) fn vanishes(v: &Var, tol: f64) -> bool {
    v.v.abs() <= tol && v.d.iter().all(|d| d.abs() <= 1e-10)
}

fn plain(p: &V3<Var>) -> P {
    p.clone().map(|v| v.v)
}

/// The arc from `a` through `m` to `b`.
fn arc_through(a: &V3<Var>, m: &V3<Var>, b: &V3<Var>) -> Result<Way<Var>> {
    let (u, w) = (sub(m, a), sub(b, a));
    let n = cross(&u, &w);
    let (uu, ww, nn) = (dot(&u, &u), dot(&w, &w), dot(&n, &n));
    if nn.v.is_nan() || nn.v <= 1e-18 * uu.v * ww.v || ww.v <= 1e-18 * uu.v {
        return Err(Error::InvalidInput(
            "an arc needs three different points that are not in line",
        ));
    }
    let lever = sub(&scale(&w, &uu), &scale(&u, &ww));
    let to = scale(&cross(&lever, &n), &(Var::from(0.5) / nn));
    around(a, &to, &n, b)
}

/// The arc from `a` to `b` about the centre that is `to` from `a`, turning
/// counter-clockwise about `axis`.
fn around(a: &V3<Var>, to: &V3<Var>, axis: &V3<Var>, b: &V3<Var>) -> Result<Way<Var>> {
    let centre = add(a, to);
    let radius = dot(to, to).sqrt();
    let x = scale(to, &(Var::from(-1.0) / radius.clone()));
    let y = direction(&cross(axis, &x))?;
    let end = sub(b, &centre);
    let mut angle = dot(&end, &y).atan2(dot(&end, &x));
    if angle.v <= 0.0 {
        angle.v += TAU;
    }
    Ok(Way::Arc {
        centre,
        x,
        y,
        radius,
        angle,
    })
}

/// The arc that goes on from `a` in the direction `t` and ends at `b`.
fn arc_onwards(a: &V3<Var>, t: &V3<Var>, b: &V3<Var>) -> Result<Way<Var>> {
    let w = sub(b, a);
    let side = sub(&w, &scale(t, &dot(&w, t)));
    let (ww, ss) = (dot(&w, &w), dot(&side, &side));
    if ss.v.is_nan() || ss.v <= 1e-18 * ww.v || ww.v == 0.0 {
        return Err(Error::InvalidInput(
            "an arc that goes straight on cannot reach its end",
        ));
    }
    let to = scale(&side, &(ww * Var::from(0.5) / ss));
    let axis = cross(t, &to);
    around(a, &to, &axis, b)
}

/// Whether two arcs are part of one circle and go the same way around it, whatever the
/// parameters are.
pub(crate) fn one_circle(a: &Way<Var>, b: &Way<Var>) -> bool {
    let (
        Way::Arc {
            centre: c,
            x,
            y,
            radius: r,
            ..
        },
        Way::Arc {
            centre: d,
            x: u,
            y: v,
            radius: q,
            ..
        },
    ) = (a, b)
    else {
        return false;
    };
    let size = r.v.abs();
    let same = |a: &V3<Var>, b: &V3<Var>, tol: f64| sub(a, b).iter().all(|v| vanishes(v, tol));
    same(c, d, 1e-10 * size)
        && vanishes(&(r.clone() - q.clone()), 1e-10 * size)
        && same(&cross(x, y), &cross(u, v), 1e-10)
}

impl SweepPath {
    /// The stretches of each step, in a row. Steps that go on along one line or circle
    /// are one.
    fn ways(&self) -> Result<Vec<Vec<Way<Var>>>> {
        let numbers = |p: &V3<Var>| p.iter().all(|v| v.v.is_finite());
        let mut at = self.start.clone();
        let mut fine = numbers(&at);
        // Lines and arcs first, since curves can follow them.
        let mut known: Vec<Option<Way<Var>>> = Vec::new();
        let mut from: Vec<V3<Var>> = Vec::new();
        for (i, step) in self.steps.iter().enumerate() {
            from.push(at.clone());
            let ahead = |known: &[Option<Way<Var>>]| match known.last() {
                Some(Some(w)) => direction(&w.at(1.0)[1]),
                _ => Err(Error::InvalidInput(
                    "an arc without a middle point has to follow a line or an arc",
                )),
            };
            let (way, to) = match step {
                Step::Line { to, .. } => {
                    let by = sub(to, &at);
                    if norm(&plain(&by)) == 0.0 {
                        return Err(BROKEN);
                    }
                    let from = at.clone();
                    (Some(Way::Line { from, by }), to)
                }
                Step::Arc {
                    through: Some(m),
                    to,
                } => {
                    fine &= numbers(m);
                    (Some(arc_through(&at, m, to)?), to)
                }
                Step::Arc { through: None, to } => {
                    (Some(arc_onwards(&at, &ahead(&known[..i])?, to)?), to)
                }
                Step::Curve { points, .. } => {
                    fine &= points.iter().all(numbers);
                    let last = points.last();
                    (
                        None,
                        last.ok_or(Error::InvalidInput("a curve needs points"))?,
                    )
                }
            };
            fine &= numbers(to);
            if !fine {
                return Err(Error::InvalidInput("a point of a path is not finite"));
            }
            known.push(way);
            at = to.clone();
        }
        let n = self.steps.len();
        if n == 0 {
            return Err(Error::InvalidInput("a path needs a step"));
        }
        if self.closed {
            let gap = sub(&at, &self.start);
            let size = from
                .iter()
                .map(|p| norm(&plain(&sub(p, &at))))
                .fold(0.0, f64::max);
            if !gap.iter().all(|v| vanishes(v, 1e-9 * size)) {
                return Err(Error::InvalidInput(
                    "a closed path has to end where it starts",
                ));
            }
        }
        self.round_corners(&mut known)?;
        let mut out: Vec<Vec<Way<Var>>> = Vec::new();
        for i in 0..n {
            let Step::Curve { points, start, end } = &self.steps[i] else {
                out.push(vec![known[2 * i].clone().unwrap()]);
                out.extend(known[2 * i + 1].clone().map(|w| vec![w]));
                continue;
            };
            let mut all = vec![from[i].clone()];
            all.extend(points.iter().cloned());
            let steps = (all.windows(2))
                .map(|w| {
                    let d = sub(&w[1], &w[0]);
                    let long = dot(&d, &d).sqrt();
                    if long.v > 0.0 {
                        Ok(long)
                    } else {
                        Err(BROKEN)
                    }
                })
                .collect::<Result<Vec<Var>>>()?;
            let ring = self.closed && n == 1 && start.is_none() && end.is_none();
            if ring && all.len() < 4 {
                return Err(Error::InvalidInput(
                    "a closed curve needs at least three different points",
                ));
            }
            // A neighbour that is a line or an arc gives its direction.
            let beside = |j: Option<usize>, s: f64| match j.map(|j| &known[j]) {
                Some(Some(w)) => direction(&w.at(s)[1]).map(Some),
                _ => Ok(None),
            };
            let wrap = self.closed && n > 1;
            let before = if i > 0 {
                let j = 2 * (i - 1);
                Some(if known[j + 1].is_some() { j + 1 } else { j })
            } else {
                wrap.then_some(2 * (n - 1))
            };
            let after = if i + 1 < n {
                Some(2 * (i + 1))
            } else {
                wrap.then_some(0)
            };
            let ends = [
                match start {
                    Some(d) => Some(direction(d)?),
                    None => beside(before, 1.0)?,
                },
                match end {
                    Some(d) => Some(direction(d)?),
                    None => beside(after, 0.0)?,
                },
            ];
            let slopes = slopes(&all, &steps, ends, ring);
            let cubics = beziers(&all, &steps, &slopes);
            let mut spans = Vec::new();
            for b in cubics {
                refine(Way::Cubic(b), 0, &mut spans)?;
            }
            out.push(spans);
        }
        // Join what goes on along the same line or circle.
        let mut i = 0;
        while i + 1 < out.len() {
            let joined = match (&out[i][0], &out[i + 1][0]) {
                (Way::Line { from, by }, Way::Line { by: next, .. }) => {
                    let (a, b) = (direction(by)?, direction(next)?);
                    let straight = sub(&a, &b).iter().all(|v| vanishes(v, 1e-12));
                    straight.then(|| Way::Line {
                        from: from.clone(),
                        by: add(by, next),
                    })
                }
                (a, b) if one_circle(a, b) => match (a.clone(), b) {
                    (
                        Way::Arc {
                            centre,
                            x,
                            y,
                            radius,
                            angle,
                        },
                        Way::Arc { angle: more, .. },
                    ) if angle.v + more.v < TAU - 1e-6 => Some(Way::Arc {
                        centre,
                        x,
                        y,
                        radius,
                        angle: angle + more.clone(),
                    }),
                    _ => None,
                },
                _ => None,
            };
            match joined {
                Some(w) => {
                    out[i] = vec![w];
                    out.remove(i + 1);
                }
                None => i += 1,
            }
        }
        Ok(out)
    }

    /// Put an arc into each corner that asks for one. Afterwards each step has two
    /// places, the second for the arc that follows it.
    fn round_corners(&self, known: &mut Vec<Option<Way<Var>>>) -> Result<()> {
        let n = self.steps.len();
        let mut out: Vec<Option<Way<Var>>> = Vec::new();
        for w in known.drain(..) {
            out.extend([w, None]);
        }
        for i in 0..n {
            let Step::Line { round: Some(r), to } = &self.steps[i] else {
                continue;
            };
            let next = if i + 1 < n {
                i + 1
            } else if self.closed && n > 1 {
                0
            } else {
                continue;
            };
            let Some(Way::Line { by: after, from }) = out[2 * next].clone() else {
                continue;
            };
            let Some(Way::Line { by, from: first }) = out[2 * i].clone() else {
                unreachable!("this step is a line")
            };
            if !(r.v >= 0.0 && r.v.is_finite()) {
                return Err(Error::InvalidInput("a corner needs a positive radius"));
            }
            let (a, b) = (direction(&by)?, direction(&after)?);
            let side = sub(&b, &scale(&a, &dot(&a, &b)));
            let sin = norm(&plain(&side));
            if r.v == 0.0 || sin < 1e-9 && dot(&a, &b).v > 0.0 {
                continue;
            }
            if sin < 1e-9 {
                return Err(BROKEN);
            }
            let sin = dot(&side, &side).sqrt();
            let cos = dot(&a, &b);
            let back = r.clone() * sin.clone() / (Var::from(1.0) + cos.clone());
            let inward = direction(&side)?;
            let foot = sub(to, &scale(&a, &back));
            out[2 * i] = Some(Way::Line {
                by: sub(&foot, &first),
                from: first,
            });
            let start = add(&from, &scale(&b, &back));
            out[2 * next] = Some(Way::Line {
                by: sub(&add(&from, &after), &start),
                from: start,
            });
            out[2 * i + 1] = Some(Way::Arc {
                centre: add(&foot, &scale(&inward, r)),
                x: scale(&inward, &(-1.0).into()),
                y: a,
                radius: r.clone(),
                angle: sin.atan2(cos),
            });
        }
        // The lines have to be long enough for the arcs at their ends.
        let old = self.steps.iter().scan(self.start.clone(), |at, s| {
            let from = at.clone();
            *at = match s {
                Step::Line { to, .. } | Step::Arc { to, .. } => to.clone(),
                Step::Curve { points, .. } => points.last().unwrap().clone(),
            };
            Some(sub(at, &from))
        });
        let old: Vec<V3<Var>> = old.collect();
        for (i, whole) in old.iter().enumerate() {
            if let Some(Way::Line { by, .. }) = &out[2 * i] {
                let (by, whole) = (plain(by), plain(whole));
                if dot(&by, &whole) <= 1e-9 * dot(&whole, &whole) {
                    return Err(Error::InvalidInput(
                        "a line of a path is too short for the rounds at its ends",
                    ));
                }
            }
        }
        *known = out;
        Ok(())
    }

    /// The path with its frame, which starts out with `x` as nearly as it can.
    pub(crate) fn track(
        &self,
        first: impl Fn(&V3<Var>) -> Result<[V3<Var>; 2]>,
        twist: &Var,
        sizes: &[[Var; 2]],
    ) -> Result<(Track<Var>, Vec<usize>)> {
        let mut layers = self.ways()?;
        if self.closed && layers.len() < 3 {
            layers = divided(layers);
        }
        let zero = || Var::from(0.0);
        let mut corners = vec![false; layers.len()];
        // Parameters that open a corner where the path is smooth now.
        let mut parting: Vec<usize> = Vec::new();
        let mut out: Vec<Vec<Span<Var>>> = Vec::new();
        let begin = direction(&layers[0][0].at(0.0)[1])?;
        let start = first(&begin)?;
        let mut frame = start.clone();
        let mut heading = begin.clone();
        let mut before = zero();
        let mut meet = |t: &V3<Var>, u: &V3<Var>| -> Result<bool> {
            let turn = cross(t, u);
            let off = norm(&plain(&turn));
            if dot(t, u).v < -0.99 {
                return Err(BROKEN);
            }
            if off > 1e-9 {
                return Ok(true);
            }
            for v in &turn {
                let moves = v.d.iter().enumerate().filter(|(_, d)| d.abs() > 1e-9);
                parting.extend(moves.map(|(k, _)| k));
            }
            Ok(false)
        };
        let is_line = |l: &[Way<Var>]| matches!(l, [Way::Line { .. }]);
        for (i, ways) in layers.iter().enumerate() {
            let t = direction(&ways[0].at(0.0)[1])?;
            if i > 0 {
                corners[i] = meet(&heading, &t)?;
            }
            let mut spans = Vec::new();
            for way in ways {
                let t = direction(&way.at(0.0)[1])?;
                let [x, y] = [&frame[0], &frame[1]].map(|v| swung(v, &heading, &t));
                let mut span = Span {
                    way: way.clone(),
                    x,
                    y,
                    before: before.clone(),
                    length: zero(),
                    lean: [[zero(), zero()], [zero(), zero()]],
                };
                span.length = match way {
                    Way::Line { by, .. } => dot(by, by).sqrt(),
                    Way::Arc { radius, angle, .. } => radius.clone() * angle.clone(),
                    Way::Cubic(_) => span.run(1.0),
                };
                before = before + span.length.clone();
                let end = span.spot(1.0);
                frame = [end.x, end.y];
                heading = end.t;
                spans.push(span);
            }
            out.push(spans);
        }
        let mut spin = (!vanishes(twist, 0.0)).then(|| twist.clone());
        let mut around = zero();
        if self.closed {
            if let [first, .., last] = sizes {
                if !vanishes(
                    &(first[1].clone() - last[1].clone()),
                    1e-12 * first[1].v.abs(),
                ) {
                    return Err(Error::InvalidInput(
                        "along a closed path the last size has to be the first one",
                    ));
                }
            }
            corners[0] = meet(&heading, &begin)?;
            // Spread what the frame is off after one round.
            let x = swung(&frame[0], &heading, &begin);
            let off = dot(&x, &start[1]).atan2(dot(&x, &start[0]));
            let whole = twist.clone() - off.clone();
            around = off;
            spin = (!vanishes(&whole, 1e-11)).then_some(whole);
        }
        let n = out.len();
        let mut cuts = Vec::new();
        for i in (0..n).filter(|&i| corners[i]) {
            let j = (i + n - 1) % n;
            if is_line(&layers[j]) && is_line(&layers[i]) {
                slant(&mut out, j, i)?;
            } else {
                cuts.push(i);
            }
        }
        for s in sizes {
            if !(s[1].v > 0.0 && s[1].v.is_finite()) {
                return Err(Error::InvalidInput("an outline needs a positive size"));
            }
        }
        let ordered = sizes.windows(2).all(|w| w[1][0].v - w[0][0].v > 1e-6);
        let whole = match (sizes.first(), sizes.last()) {
            (Some(a), Some(b)) => {
                sizes.len() > 1
                    && vanishes(&a[0], 0.0)
                    && vanishes(&(b[0].clone() - 1.0.into()), 0.0)
            }
            _ => true,
        };
        if !(ordered && whole) {
            return Err(Error::InvalidInput(
                "sizes have to be given in order along the whole path",
            ));
        }
        let same = |s: &[Var; 2]| vanishes(&(s[1].clone() - 1.0.into()), 0.0);
        parting.sort();
        parting.dedup();
        let track = Track {
            layers: out,
            corners,
            cuts,
            total: before,
            off: around,
            twist: spin,
            sizes: (!sizes.iter().all(same)).then(|| Sizes::new(sizes, self.closed)),
        };
        Ok((track, parting))
    }

    /// The direction in which the path sets off.
    pub(crate) fn heading(&self) -> Result<V3<Var>> {
        direction(&self.ways()?[0][0].at(0.0)[1])
    }

    /// The circle that the whole path is, if it is one whatever the parameters are.
    pub(crate) fn circle(&self) -> Result<Option<Way<Var>>> {
        if !self.closed || !self.steps.iter().all(|s| matches!(s, Step::Arc { .. })) {
            return Ok(None);
        }
        let ways = self.ways()?;
        let one = ways.iter().all(|w| one_circle(&ways[0][0], &w[0]));
        Ok(one.then(|| ways[0][0].clone()))
    }
}

/// Slant the outline at the corner between two lines, so that both sides meet there.
fn slant(layers: &mut [Vec<Span<Var>>], before: usize, after: usize) -> Result<()> {
    let (a, b) = (
        layers[before][0].heading(1.0),
        layers[after][0].heading(0.0),
    );
    let across = direction(&add(&a, &b))?;
    for (l, end, t) in [(before, 1, &a), (after, 0, &b)] {
        let span = &mut layers[l][0];
        let lean = |v: &V3<Var>| -(dot(v, &across) / dot(t, &across));
        span.lean[end] = [lean(&span.x), lean(&span.y)];
    }
    Ok(())
}

/// Divide a cubic until its frame and its length can be integrated exactly.
fn refine(way: Way<Var>, depth: usize, out: &mut Vec<Way<Var>>) -> Result<()> {
    let zero = || [0.0; 3];
    let span = Span {
        way: way.map(&|v: &Var| v.v),
        x: zero(),
        y: zero(),
        before: 0.0,
        length: 0.0,
        lean: [[0.0; 2]; 2],
    };
    let Way::Cubic(b) = &span.way else {
        unreachable!("only a cubic is divided")
    };
    let net: f64 = b.windows(2).map(|w| norm(&sub(&w[1], &w[0]))).sum();
    let from = span.heading(0.0);
    let mut good = true;
    for k in 0..=16 {
        let [_, d, _] = span.way.at(k as f64 / 16.0);
        let speed = norm(&d);
        // The path must not stop, or its direction is lost.
        if speed.is_nan() || speed <= 1e-6 * net && depth > 12 {
            return Err(BROKEN);
        }
        good &= speed > 1e-6 * net && dot(&d, &from) > (0.3 * PI).cos() * speed;
    }
    good = good && {
        let [a, b] = span.way.halves().map(|way| Span {
            way,
            ..span.clone()
        });
        // A panel is good if two half panels give the same.
        let long = span.run(1.0);
        let halves = a.run(1.0) + b.run(1.0);
        let two = {
            let f = |s: f64| {
                let [_, d, e] = span.way.at(s);
                let speed = norm(&d);
                let bend = dot(&from, &cross(&d, &e)) / (speed * speed);
                bend / (1.0 + dot(&from, &d) / speed)
            };
            integral(0.5, f) + integral(0.5, |s| f(0.5 + s))
        };
        (long - halves).abs() < 1e-13 * long && (span.twist(1.0) - two).abs() < 1e-13
    };
    if good {
        out.push(way);
        return Ok(());
    }
    if depth == 16 {
        return Err(BROKEN);
    }
    let [a, b] = way.halves();
    refine(a, depth + 1, out)?;
    refine(b, depth + 1, out)
}

/// More layers for a closed path, so that no face meets itself.
fn divided(layers: Vec<Vec<Way<Var>>>) -> Vec<Vec<Way<Var>>> {
    let mut out = Vec::new();
    for spans in layers {
        if spans.len() >= 3 {
            let n = spans.len();
            for k in 0..3 {
                out.push(spans[k * n / 3..(k + 1) * n / 3].to_vec());
            }
        } else {
            out.push(spans);
        }
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::vec3::{along, dist, unit};

    fn end_of(way: &Way<Var>) -> V3<Var> {
        way.at(1.0)[0].clone()
    }
    fn fixed(p: P) -> V3<Var> {
        p.map(Var::from)
    }

    fn wavy() -> SweepPath {
        let points = [[4.0, 1.0, 2.0], [7.0, -1.0, 5.0], [6.0, 3.0, 9.0]];
        SweepPath {
            start: fixed([0.0; 3]),
            steps: vec![Step::Curve {
                points: points.map(fixed).to_vec(),
                start: Some(fixed([1.0, 0.0, 0.0])),
                end: None,
            }],
            closed: false,
        }
    }

    /// The frame against one carried along in many small reflections.
    #[test]
    fn the_frame_does_not_turn_about_the_path() {
        let first = |_: &V3<Var>| Ok([fixed([0.0, 1.0, 0.0]), fixed([0.0, 0.0, 1.0])]);
        let (track, _) = wavy().track(first, &0.0.into(), &[]).unwrap();
        let track = track.value();
        let mut last = track.layers[0][0].spot(0.0);
        let steps = 4000;
        let mut worst: f64 = 0.0;
        let mut length = 0.0;
        for span in &track.layers[0] {
            for k in 1..=steps {
                let next = span.spot(k as f64 / steps as f64);
                let v = sub(&next.p, &last.p);
                let back = |a: &P, v: &P| along(a, -2.0 * dot(a, v) / dot(v, v), v);
                length += norm(&v);
                let (x, t) = (back(&last.x, &v), back(&last.t, &v));
                let x = back(&x, &sub(&next.t, &t));
                worst = worst.max(dist(&x, &next.x));
                assert!(dot(&next.x, &next.t).abs() < 1e-13);
                assert!(dist(&cross(&next.x, &next.y), &next.t) < 1e-12);
                last = next;
            }
        }
        assert!(worst < 1e-11, "{worst}");
        assert!((length / track.total - 1.0).abs() < 1e-7);
    }

    #[test]
    fn arcs_go_through_their_points() {
        let [a, m, b] = [[1.0, 0.0, 0.0], [0.0, 1.0, 0.5], [-1.0, 0.0, 2.0]];
        let way = arc_through(&fixed(a), &fixed(m), &fixed(b)).unwrap();
        let near = (0..=20_000)
            .map(|k| dist(&plain(&way.at(k as f64 / 2e4)[0]), &m))
            .fold(f64::INFINITY, f64::min);
        assert!(near < 1e-4);
        assert!(dist(&plain(&end_of(&way)), &b) < 1e-14);
        let t = [0.6, 0.0, 0.8];
        let way = arc_onwards(&fixed(a), &fixed(t), &fixed(b)).unwrap();
        assert!(dist(&unit(&plain(&way.at(0.0)[1])), &t) < 1e-14);
        assert!(dist(&plain(&end_of(&way)), &b) < 1e-14);
    }
}
