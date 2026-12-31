//! Surfaces that touch without crossing.
//!
//! Two surfaces that touch along a line cannot define it, and neither can an
//! edge and a surface that it grazes define the point where they touch. Both
//! are defined with one more surface that stands square to the contact. It
//! moves with the design parameters as the contact does.

use crate::curve::{Curve, Junction, Sample};
use crate::error::{Error, Result};
use crate::fit;
use crate::intersect::{Bound, Path};
use crate::scalar::Var;
use crate::solid::{Solid, SurfaceRecord};
use crate::surface::Surface;
use crate::vec3::{add, along, cross, dist, dot, norm, scale, solve3, sub, unit, Bounds, P, V3};
use std::f64::consts::{PI, TAU};

/// Reads one number from a sample: a value and its rates.
type Read<'a> = &'a dyn Fn(&(f64, Vec<f64>)) -> f64;

/// The widest strip along a contact line in which two surfaces may be closer than
/// the fit, as a share of the size.
const STRIP: f64 = 1e-2;

/// Two surfaces near a point where their normals agree.
struct Gap {
    normal: P,
    /// The direction in which the gap opens, and how fast its slope grows.
    across: P,
    growth: f64,
    /// The same along the contact.
    drift: f64,
}

/// `1` if the normals of two surfaces agree at a point, `-1` if they oppose.
fn facing(a: &Surface, b: &Surface, x: &P) -> f64 {
    dot(&a.project(x).normal, &b.project(x).normal).signum()
}

/// The slope of the gap between two surfaces.
fn lean(a: &Surface, b: &Surface, flip: f64, x: &P) -> P {
    along(&b.project(x).normal, -flip, &a.project(x).normal)
}

fn gap(a: &Surface, b: &Surface, x: &P, h: f64) -> Gap {
    let known = [a, b].map(|s| s.project(x));
    let n = known[0].normal;
    let flip = dot(&n, &known[1].normal).signum();
    let side = if n[0].abs() < 0.6 {
        [1.0, 0.0, 0.0]
    } else {
        [0.0, 1.0, 0.0]
    };
    let u = unit(&cross(&n, &side));
    let v = cross(&n, &u);
    let turning = |t: &P| {
        let [p, q] = [h, -h].map(|h| {
            let x = along(x, h, t);
            let normal = |s: &Surface, near| s.project_near(&x, Some(near)).normal;
            along(&normal(b, &known[1]), -flip, &normal(a, &known[0]))
        });
        scale(&sub(&p, &q), &(0.5 / h))
    };
    let (hu, hv) = (turning(&u), turning(&v));
    let (p, q, r) = (
        dot(&hu, &u),
        0.5 * (dot(&hu, &v) + dot(&hv, &u)),
        dot(&hv, &v),
    );
    let (mean, half) = (0.5 * (p + r), (0.5 * (p - r)).hypot(q));
    let angle = 0.5 * q.atan2(0.5 * (p - r));
    let main = along(&scale(&u, &angle.cos()), angle.sin(), &v);
    let (high, low) = (mean + half, mean - half);
    let first = high.abs() > low.abs();
    Gap {
        normal: n,
        across: if first { main } else { cross(&n, &main) },
        growth: if first { high } else { low },
        drift: if first { low } else { high },
    }
}

/// Whether two surfaces part clearly to the sides of a line where they touch.
/// `growth` says how fast the slope of the gap grows, and `most` how fast it could.
pub(crate) fn parts(growth: f64, most: f64, size: f64) -> bool {
    // In a strip along the line they are closer than the fit.
    let strip = (2.0 * fit::now() * size / growth).sqrt();
    growth >= 1e-3 * most || strip < STRIP * size
}

/// The point where two surfaces touch beside `x`, moving across the contact
/// only. `None` unless they touch along a line there.
fn settle(a: &Surface, b: &Surface, x: P, size: f64) -> Option<(P, Gap)> {
    foot(a, b, x, size).filter(|(at, _)| touches(a, b, at, size))
}

/// The point on `a` beside `x` where the normals of two surfaces agree, moving
/// across the line of such points only. `None` unless there is a line of them.
fn foot(a: &Surface, b: &Surface, x: P, size: f64) -> Option<(P, Gap)> {
    foot_on(a, b, x, size, 1e-3)
}

/// The same where the normals may turn along the line by this share of how they turn
/// across it.
fn foot_on(a: &Surface, b: &Surface, mut x: P, size: f64, most_level: f64) -> Option<(P, Gap)> {
    let (start, h) = (x, 1e-4 * size);
    for _ in 0..20 {
        let g = gap(a, b, &x, h);
        let most = (a.normal_change(&x, h) + b.normal_change(&x, h)) / h;
        // Beside the line the normals also turn a little along it.
        let level = |share: f64| g.drift.abs() <= share * g.growth.abs();
        if !parts(g.growth.abs(), most, size) || !level(0.3) {
            return None;
        }
        let off = dot(&lean(a, b, facing(a, b, &x), &x), &g.across);
        let step = along(
            &scale(&g.across, &(-off / g.growth)),
            -a.project(&x).distance,
            &g.normal,
        );
        x = add(&x, &step);
        if dist(&x, &start) > 0.05 * size {
            return None;
        }
        // Rounding turns the normals by about this much.
        if norm(&step) < 1e-13 * size + 1e-15 / g.growth.abs() {
            return level(most_level).then_some((x, g));
        }
    }
    None
}

/// The point beside `x` where two surfaces that cross at a small angle touch as
/// far as the fit can tell.
pub(crate) fn beside(a: &Surface, b: &Surface, x: &P, size: f64) -> Option<P> {
    let sine = norm(&cross(&a.project(x).normal, &b.project(x).normal));
    if sine > 0.05 {
        return None;
    }
    settle(a, b, *x, size).map(|(at, _)| at)
}

/// A line along which two surfaces almost touch. On both sides of it the gap between
/// them opens like a parabola, so next to it they meet in two lines or in none.
///
/// Boxes that tell the two lines apart, or the two surfaces, would be as small as the
/// gap is flat. Along the line it takes few steps.
pub(crate) struct Valley {
    /// In order, a step apart. The first one is there again if the line closes.
    stops: Vec<Stop>,
    closed: bool,
    /// What is known between each stop and the next.
    held: Vec<Held>,
    /// How far to the sides it holds.
    pub wide: f64,
    pub step: f64,
}

#[derive(Clone, Copy)]
struct Stop {
    at: P,
    across: P,
    way: P,
    /// The gap, positive where the surfaces are apart, and its slope along `way`.
    gap: f64,
    slope: f64,
    /// How far from here the surfaces meet, if they do.
    half: f64,
}

/// What is known about how two surfaces meet along a piece of a valley.
#[derive(Clone, Copy, Debug, PartialEq)]
pub(crate) enum Held {
    /// The gap keeps its sign, so they meet in two lines or in none.
    Clear,
    /// They touch as far as the fit can tell.
    Touch,
    /// They may cross over in between.
    Open,
}

/// The widest place next to an almost contact that takes special care, as a share of
/// how far the surfaces keep their shape.
const VALLEY: f64 = 0.15;

impl Valley {
    /// The line beside `c`, as far as the surfaces stay close to touching.
    pub fn follow(a: &Surface, b: &Surface, c: &P, bounds: &Bounds, size: f64) -> Option<Valley> {
        let h = 1e-4 * size;
        let bend = |x: &P| (a.normal_change(x, h) + b.normal_change(x, h)) / h;
        let most = bend(c);
        let wide = (VALLEY / most).min(0.05 * size);
        let step = (0.05 / most).min(0.02 * size);
        let stop = |x: P| {
            let (at, g) = foot(a, b, x, size)?;
            let (pa, pb) = (a.project(&at), b.project(&at));
            let flip = dot(&pa.normal, &pb.normal).signum();
            let open = g.growth.signum();
            let gap = open * (pb.distance - flip * pa.distance);
            let half = (2.0 * gap.abs() / g.growth.abs()).sqrt();
            let way = cross(&g.normal, &g.across);
            let slope = open * dot(&lean(a, b, flip, &at), &way);
            let close = half < 0.5 * wide && bend(&at) < 1.5 * most;
            close.then_some(Stop {
                at,
                across: g.across,
                way,
                gap,
                slope,
                half,
            })
        };
        let first = stop(*c)?;
        if dist(&first.at, c) > wide {
            return None;
        }
        let mut stops = vec![first];
        let mut closed = false;
        for side in [1.0, -1.0] {
            if closed {
                break;
            }
            stops.reverse();
            let (mut at, mut way) = (first.at, scale(&first.way, &side));
            for k in 0..2000 {
                let Some(next) = stop(along(&at, step, &way)) else {
                    break;
                };
                if !(0.5 * step..1.5 * step).contains(&dist(&next.at, &at)) {
                    break;
                }
                way = scale(&next.way, &dot(&next.way, &way).signum());
                at = next.at;
                closed = k > 2 && dist(&at, &first.at) < 0.75 * step;
                // From the last one straight to the first.
                stops.push(if closed { first } else { next });
                if closed || !bounds.touches_ball(&at, step) {
                    break;
                }
            }
        }
        let on = fit::now() * size;
        let held = (stops.windows(2))
            .map(|w| {
                // The gap between two stops, from its slopes.
                let way = sub(&w[1].at, &w[0].at);
                let [from, to] = [w[0], w[1]].map(|s| s.slope * dot(&s.way, &way).signum());
                let far = norm(&way);
                let gap = |k: i32| {
                    let s = k as f64 / 8.0;
                    let r = 1.0 - s;
                    r * r * ((1.0 + 2.0 * s) * w[0].gap + s * far * from)
                        + s * s * ((1.0 + 2.0 * r) * w[1].gap - r * far * to)
                };
                let sign = w[0].gap.signum();
                if (0..=8).all(|k| gap(k) * sign > on) {
                    Held::Clear
                } else if (0..=8).all(|k| gap(k).abs() <= on) {
                    Held::Touch
                } else {
                    Held::Open
                }
            })
            .collect();
        Some(Valley {
            stops,
            closed,
            held,
            wide,
            step,
        })
    }

    /// Whether the line passes near a point.
    pub fn passes(&self, c: &P) -> bool {
        self.stops.windows(2).any(|w| {
            let (p, q) = (dist(c, &w[0].at), dist(c, &w[1].at));
            p + q < dist(&w[0].at, &w[1].at) + 2.0 * self.wide
        })
    }

    /// The piece of the line beside a point, and the point of it there, if the line
    /// tells all within `r`.
    fn piece(&self, a: &Surface, b: &Surface, c: &P, r: f64, size: f64) -> Option<(usize, P)> {
        if !self.passes(c) {
            return None;
        }
        let (x, _) = foot(a, b, *c, size).filter(|(x, _)| dist(x, c) + r < self.wide)?;
        let beside = |w: &[Stop]| {
            let far = dist(&w[0].at, &w[1].at);
            dist(&x, &w[0].at) + dist(&x, &w[1].at) < 1.002 * far
        };
        Some((self.stops.windows(2).position(beside)?, x))
    }

    /// What is known within `r` of a point, and the point of the line beside it.
    pub fn knows(&self, a: &Surface, b: &Surface, c: &P, r: f64, size: f64) -> Option<(Held, P)> {
        let (i, x) = self.piece(a, b, c, r, size)?;
        Some((self.held[i], x))
    }

    /// On which side of the line a point lies where the surfaces meet, `1` or `-1`.
    /// `None` unless they meet on both sides of it within `reach` along the line.
    pub fn side(&self, a: &Surface, b: &Surface, p: &P, reach: f64, size: f64) -> Option<f64> {
        if reach > self.step {
            return None;
        }
        let (w, x) = self.piece(a, b, p, 0.0, size)?;
        let meet = |i: usize| self.held.get(i) == Some(&Held::Clear) && self.stops[i].gap < 0.0;
        let last = self.held.len() - 1;
        let around = if self.closed {
            [(w + last) % (last + 1), w, (w + 1) % (last + 1)]
        } else {
            [w.checked_sub(1)?, w, w + 1]
        };
        if !around.into_iter().all(meet) {
            return None;
        }
        let way = sub(&self.stops[w + 1].at, &self.stops[w].at);
        let across = cross(&way, &a.project(&x).normal);
        Some(dot(&sub(p, &x), &across).signum())
    }

    /// Points close to the two lines in which the surfaces meet beside this one.
    pub fn sides(&self) -> impl Iterator<Item = (P, f64)> + '_ {
        let sure = |i: usize| {
            let mut beside = [i.checked_sub(1), Some(i)].into_iter().flatten();
            beside.any(|i| self.held.get(i) == Some(&Held::Clear))
        };
        let meet = (self.stops.iter().enumerate()).filter(move |(i, s)| s.gap < 0.0 && sure(*i));
        meet.flat_map(|(_, s)| [1.0, -1.0].map(|w| (along(&s.at, w * s.half, &s.across), s.half)))
    }
}

/// Whether two surfaces are tangent at a point.
fn touches(a: &Surface, b: &Surface, x: &P, size: f64) -> bool {
    let (pa, pb) = (a.project(x), b.project(x));
    pa.distance.abs().max(pb.distance.abs()) < fit::now() * size
        && norm(&cross(&pa.normal, &pb.normal)) < 1e-8
}

/// The line or circle through three points, as a surface that crosses it with
/// the normal `n` of the touching surfaces in it.
fn wall(points: [P; 3], n: &P, size: f64) -> Option<Surface> {
    let [x, y, z] = points;
    let (d, e) = (sub(&y, &x), sub(&z, &x));
    let c = cross(&d, &e);
    let bend = 2.0 * norm(&c) / (norm(&d) * norm(&e) * dist(&y, &z));
    if bend * size < 1e-6 {
        let way = unit(&sub(&y, &z));
        return Some(Surface::flat(x, &way, &unit(&cross(&way, n))));
    }
    let k = 0.5 / dot(&c, &c);
    let mid = add(
        &scale(&cross(&c, &d), &(k * dot(&e, &e))),
        &scale(&cross(&e, &c), &(k * dot(&d, &d))),
    );
    let center = add(&x, &mid);
    Some(Surface::ring(center, &unit(&c), &sub(&x, &center), n))
}

/// Where two surfaces touch along a line or a circle beside `at`: the curve,
/// and the extra surface that defines it together with `a`.
pub(crate) fn contact(
    a: &Surface,
    b: &Surface,
    at: &P,
    bounds: &Bounds,
    size: f64,
    tol: f64,
) -> Option<(Surface, Curve)> {
    // Close to a place where another curve crosses the line it is hard to see.
    let near = |step: f64| {
        let n = a.project(at).normal;
        let axis = (0..3)
            .min_by(|&i, &j| n[i].abs().total_cmp(&n[j].abs()))
            .unwrap();
        let u = unit(&cross(&n, &[0, 1, 2].map(|i| (i == axis) as u8 as f64)));
        let v = cross(&n, &u);
        (0..8).map(move |k| {
            let (sin, cos) = (k as f64 * 0.25 * PI).sin_cos();
            along(&along(at, step * cos, &u), step * sin, &v)
        })
    };
    let starts = [0.02, 0.05].into_iter().flat_map(|s| near(s * size));
    let starts = std::iter::once(*at).chain(starts);
    starts
        .into_iter()
        .find_map(|p| contact_from(a, b, p, bounds, size, tol))
}

fn contact_from(
    a: &Surface,
    b: &Surface,
    at: P,
    bounds: &Bounds,
    size: f64,
    tol: f64,
) -> Option<(Surface, Curve)> {
    let (x, g) = settle(a, b, at, size)?;
    let way = cross(&g.normal, &g.across);
    // A contact can run along a small circle.
    let around = |h: f64| {
        let beside = |h: f64| Some(settle(a, b, along(&x, h * size, &way), size)?.0);
        wall([x, beside(h)?, beside(-h)?], &g.normal, size)
    };
    let near = around(1e-2).or_else(|| around(1e-3))?;
    // Look further away for the exact shape.
    let far = |k: f64| Some(settle(a, b, near.stroll(&x, k, 0.3 * size), size)?.0);
    let wall = wall([x, far(1.0)?, far(-1.0)?], &g.normal, size)?;
    let curve = Curve::trace(a, &wall, x, bounds, tol).ok()?;
    if curve.nodes.len() < 2 {
        return None;
    }
    let len = curve.length();
    for k in 0..=16 {
        let p = curve.eval(a, &wall, len * k as f64 / 16.0).ok()?.p;
        if !touches(a, b, &p, size) {
            return None;
        }
    }
    Some((wall, curve))
}

/// A point beside `c` where two surfaces touch and part along one line no faster than the
/// fourth power. Either they meet nowhere else near it, or in two curves that both run
/// along that line there.
pub(crate) fn flat_junction(a: &Surface, b: &Surface, c: &P, size: f64) -> Option<Junction> {
    let flip = facing(a, b, c);
    // The gap along the line where the normals agree, and its slope.
    let look = |from: &P, way: &P, s: f64| {
        let (x, g) = foot_on(a, b, along(from, s, way), size, 0.1)?;
        let open = g.growth.signum();
        let gap = open * (b.project(&x).distance - flip * a.project(&x).distance);
        Some((x, gap, open * dot(&lean(a, b, flip, &x), way), g))
    };
    // The slope grows like the cube of the distance from the middle. Steps along the line
    // are even only when they start there.
    let (mut p, mut rate) = (*c, 0.0);
    for far in [5e-3, 5e-3, 5e-3, 2e-3] {
        let far = far * size;
        let (from, g) = foot_on(a, b, p, size, 0.1)?;
        let way = cross(&g.normal, &g.across);
        let mut middle = 0.0;
        for _ in 0..12 {
            let mut at = [0.0; 5];
            for (k, x) in at.iter_mut().enumerate() {
                *x = look(&from, &way, middle + (k as f64 - 2.0) * far)?.2;
            }
            let (first, second, third) = slopes(&at, far);
            let step = -second / third;
            middle += step;
            if middle.is_nan() || middle.abs() >= 0.05 * size {
                return None;
            }
            if step.abs() < 1e-10 * size {
                rate = third / 24.0;
                if first.abs() > 2e-2 * far * far * third.abs() {
                    return None;
                }
                break;
            }
        }
        p = look(&from, &way, middle)?.0;
    }
    let from = p;
    let way = {
        let g = foot_on(a, b, p, size, 0.1)?.1;
        cross(&g.normal, &g.across)
    };
    let (p, gap, _, g) = look(&from, &way, 0.0)?;
    if rate == 0.0 || gap.abs() > fit::now() * size {
        return None;
    }
    let mut reach = 0.05 * size;
    let ends = loop {
        // Both hold out to the ends, and there the gap is clearly not nothing.
        let ends = [-1.0, -0.5, 0.5, 1.0].map(|k| {
            let s = k * reach;
            let (x, gap, _, near) = look(&from, &way, s)?;
            let like = (gap / (rate * s.powi(4)) - 1.0).abs() < 0.3
                && (near.growth / g.growth - 1.0).abs() < 0.3;
            let half = (2.0 * gap.abs() / near.growth.abs()).sqrt();
            (like && half < 0.3 * s.abs()).then_some((x, near.across, half))
        });
        if let [Some(a), Some(_), Some(_), Some(b)] = ends {
            break [a, b];
        }
        reach *= 0.7;
        if reach < 1e-3 * size {
            return None;
        }
    };
    if rate.abs() * reach.powi(4) < 1e2 * fit::now() * size {
        return None;
    }
    let mut out = Junction {
        p,
        arms: vec![],
        ahead: vec![],
        reach,
    };
    if rate < 0.0 {
        for (x, across, half) in ends {
            let arm = scale(&way, &dot(&sub(&x, &p), &way).signum());
            for side in [1.0, -1.0] {
                let guess = along(&x, side * half, &across);
                out.ahead
                    .push(crate::curve::settle(a, b, guess, &guess, &arm)?);
                out.arms.push(arm);
            }
        }
    }
    Some(out)
}

/// Where two surfaces that touch along a line, given by `at`, stop parting to its sides
/// and a curve in which they cross runs through the line.
///
/// Beside such a place the gap is `x * x * (g * s / 2 + c * x / 6)`, `x` across the line and
/// `s` along it. The line has the length `whole` unless it closes.
pub(crate) fn crossings_of(
    [a, b]: [&Surface; 2],
    at: &dyn Fn(f64) -> Result<Sample>,
    (from, to): (f64, f64),
    whole: Option<f64>,
    size: f64,
) -> Result<Vec<Junction>> {
    const COUNT: usize = 48;
    let x = at(0.5 * (from + to))?.p;
    let flip = facing(a, b, &x);
    let bend =
        |x: &P| (a.normal_change(x, 1e-4 * size) + b.normal_change(x, 1e-4 * size)) / (1e-4 * size);
    // How the slope of the gap across the line changes: at once, and by how much more.
    let parting = |t: f64| -> Result<(f64, f64)> {
        let x = at(t)?;
        let across = unit(&cross(&a.project(&x.p).normal, &x.tangent));
        let h = (1e-2 * size).min(1e-2 / bend(&x.p));
        let look = |k: f64| dot(&lean(a, b, flip, &along(&x.p, k * h, &across)), &across);
        let [p, q, r] = [1.0, 2.0, 3.0].map(|k| (look(k), look(-k)));
        let odd = |v: (f64, f64)| v.0 - v.1;
        let even = |v: (f64, f64)| v.0 + v.1 - 2.0 * look(0.0);
        Ok((
            (45.0 * odd(p) - 9.0 * odd(q) + odd(r)) / (60.0 * h),
            (270.0 * even(p) - 27.0 * even(q) + 2.0 * even(r)) / (180.0 * h * h),
        ))
    };
    let mark = |k: usize| from + (to - from) * (k as f64 + 0.37) / COUNT as f64;
    let mut out = Vec::new();
    let mut last = (from, parting(from)?.0);
    for t in (0..COUNT).map(mark).chain([to]) {
        let next = (t, parting(t)?.0);
        let (before, after) = (last, next);
        last = next;
        let most = bend(&at(t)?.p);
        if before.1 * after.1 >= 0.0 || before.1.abs().max(after.1.abs()) < 1e-9 * most {
            continue;
        }
        let (mut lo, mut hi) = (before, after);
        for k in 0..60 {
            // Bisection and secants in turn.
            let share = if k % 2 == 0 {
                lo.1 / (lo.1 - hi.1)
            } else {
                0.5
            };
            let t = lo.0 + share * (hi.0 - lo.0);
            let mid = (t, parting(t)?.0);
            if mid.1 * lo.1 > 0.0 {
                lo = mid;
            } else {
                hi = mid;
            }
            if mid.1 == 0.0 || hi.0 - lo.0 < 1e-14 * size {
                break;
            }
        }
        let t = if lo.1.abs() < hi.1.abs() { lo.0 } else { hi.0 };
        let x = at(t)?;
        let h = (1e-2 * size).min(1e-2 / most);
        let near = [t - 2.0 * h, t + 2.0 * h];
        if whole.is_some_and(|l| near.iter().any(|t| !(0.0..=l).contains(t))) {
            return Err(Error::Tangent { at: x.p });
        }
        let near = [-2.0, -1.0, 1.0, 2.0].map(|k| parting(t + k * h));
        let [p, q, r, s] = near;
        let along_line = (p?.0 - 8.0 * q?.0 + 8.0 * r?.0 - s?.0) / (12.0 * h);
        let sideways = parting(t)?.1;
        if along_line.abs() < 1e-3 * most * most {
            return Err(Error::Tangent { at: x.p });
        }
        // The same holds as far as the gap over `x * x` stays close to its linear part.
        let steep = (0.5 * along_line).hypot(sideways / 6.0);
        let holds = |reach: f64| -> Result<bool> {
            for k in 0..96 {
                let far = reach * (1.0 - (k / 24) as f64 * 0.2);
                let (sin, cos) = ((k % 24) as f64 * TAU / 24.0 + 0.1).sin_cos();
                let (dx, ds) = (far * cos, far * sin);
                if whole.is_some_and(|l| !(0.0..=l).contains(&(t + ds))) {
                    continue;
                }
                let x = at(t + ds)?;
                let across = unit(&cross(&a.project(&x.p).normal, &x.tangent));
                let p = along(&x.p, dx, &across);
                let gap = b.project(&p).distance - flip * a.project(&p).distance;
                let left = gap / (dx * dx) - 0.5 * along_line * ds - sideways * dx / 6.0;
                if left.abs() > 0.2 * steep * far {
                    return Ok(false);
                }
            }
            Ok(true)
        };
        let mut reach = 0.05 * size;
        while !holds(reach)? {
            reach *= 0.7;
            if reach < 1e-4 * size {
                return Err(Error::Tangent { at: x.p });
            }
        }
        let across = unit(&cross(&a.project(&x.p).normal, &x.tangent));
        let arm = unit(&along(&across, -sideways / (3.0 * along_line), &x.tangent));
        out.push(Junction {
            p: x.p,
            arms: vec![arm, scale(&arm, &-1.0)],
            ahead: vec![],
            reach,
        });
    }
    Ok(out)
}

/// A surface that touches two others along `curve`, with derivatives. It moves
/// across the contact as the contact does.
pub(crate) fn follow_contact(
    table: &Solid,
    on: [usize; 2],
    wall: &Surface,
    curve: &Curve,
    size: f64,
) -> Result<Surface<Var>> {
    let [a, b] = on.map(|s| &table.surfaces[s].shape);
    let count = table.parameters();
    let mut rows = Vec::new();
    let mut moves = Vec::new();
    for i in 0..7 {
        let x = curve
            .eval(a, wall, curve.length() * (i as f64 + 0.4) / 7.0)?
            .p;
        let g = gap(a, b, &x, 1e-4 * size);
        let flip = facing(a, b, &x);
        let h = (1e-3 * size).min(1e-2 / g.growth.abs());
        // The normals stay equal. Differentiate that across the contact.
        let look = |j: f64| {
            let p = along(&x, j * h, &g.across);
            let (ra, rb) = (
                table.normal_rate(on[0], &p).1,
                table.normal_rate(on[1], &p).1,
            );
            let apart: Vec<f64> = rb.iter().zip(&ra).map(|(b, a)| b - flip * a).collect();
            (dot(&lean(a, b, flip, &p), &g.across), apart)
        };
        let at = [-2.0, -1.0, 1.0, 2.0].map(look);
        let slope =
            |f: Read| (f(&at[0]) - 8.0 * f(&at[1]) + 8.0 * f(&at[2]) - f(&at[3])) / (12.0 * h);
        let growth = slope(&|q| q.0);
        let q = wall.project(&x);
        let lined = dot(&q.normal, &g.across);
        let mut row = vec![0.0; wall.size()];
        for r in &wall.motion(q.u, q.v).rates {
            row[r.param] = dot(&q.normal, &r.p);
        }
        rows.push(row);
        moves.push(
            (0..count)
                .map(|k| lined * slope(&|q| q.1[k]) / growth)
                .collect(),
        );
    }
    Ok(wall.moving(&fit(rows, moves, count)))
}

/// The smallest rates of a surface's numbers that give it the wanted motion at
/// some points, for each design parameter.
fn fit(mut rows: Vec<Vec<f64>>, mut wanted: Vec<Vec<f64>>, count: usize) -> Vec<Vec<f64>> {
    let mut out = vec![vec![0.0; count]; rows[0].len()];
    let inner = |a: &[f64], b: &[f64]| -> f64 { a.iter().zip(b).map(|(x, y)| x * y).sum() };
    let start = rows.iter().map(|r| inner(r, r)).fold(0.0, f64::max);
    while let Some(i) = (0..rows.len())
        .max_by(|&i, &j| inner(&rows[i], &rows[i]).total_cmp(&inner(&rows[j], &rows[j])))
    {
        let (row, want) = (rows.swap_remove(i), wanted.swap_remove(i));
        let square = inner(&row, &row);
        if square < 1e-16 * start {
            break;
        }
        // What is left of the others is square to this one.
        for (r, w) in rows.iter_mut().zip(&mut wanted) {
            let share = inner(r, &row) / square;
            r.iter_mut().zip(&row).for_each(|(x, y)| *x -= share * y);
            w.iter_mut().zip(&want).for_each(|(x, y)| *x -= share * y);
        }
        for (o, x) in out.iter_mut().zip(&row) {
            o.iter_mut()
                .zip(&want)
                .for_each(|(o, w)| *o += x * w / square);
        }
    }
    out
}

/// The point beside `t` where a path runs along a surface.
pub(crate) fn graze(path: &Bound, t: f64, s: &Surface, size: f64) -> Result<Option<f64>> {
    let (c, start) = (path.curve, t);
    let slope = |t: f64| -> Result<f64> {
        let x = path.at(t)?;
        Ok(dot(&x.tangent, &s.project(&x.p).normal))
    };
    let mut t = t;
    let h = 1e-5 * size;
    for _ in 0..20 {
        if !c.closed && !(h..=c.length() - h).contains(&t) {
            return Ok(None);
        }
        let growth = (slope(t + h)? - slope(t - h)?) / (2.0 * h);
        let step = -slope(t)? / growth;
        if !step.is_finite() || (t + step - start).abs() > 1e-3 * size {
            return Ok(None);
        }
        t += step;
        if step.abs() < 1e-14 * size {
            break;
        }
    }
    // Where the gap grows with the fourth power, that only finds the neighbourhood. The
    // middle of it is where the third derivative vanishes.
    let far = 5e-3 * size;
    let mut middle = t;
    for _ in 0..8 {
        if !c.closed && !(2.0 * far..=c.length() - 2.0 * far).contains(&middle) {
            break;
        }
        let mut at = [0.0; 5];
        for (k, x) in at.iter_mut().enumerate() {
            *x = slope(middle + (k as f64 - 2.0) * far)?;
        }
        let (first, second, third) = slopes(&at, far);
        let step = -second / third;
        // It is one only if the second derivative is nothing beside the fourth.
        if !(first.abs() < 2e-2 * far * far * third.abs() && (middle + step - t).abs() < far) {
            break;
        }
        middle += step;
        if step.abs() < 1e-12 * size {
            return Ok(Some(middle));
        }
    }
    Ok(Some(t))
}

/// First, second and third derivative from values at -2 to 2 steps `h`.
fn slopes([p, q, x, r, s]: &[f64; 5], h: f64) -> (f64, f64, f64) {
    (
        (p - 8.0 * q + 8.0 * r - s) / (12.0 * h),
        (-p + 16.0 * q - 30.0 * x + 16.0 * r - s) / (12.0 * h * h),
        (s - 2.0 * r + 2.0 * q - p) / (2.0 * h * h * h),
    )
}

/// Three planes through the point `p` on its axis at which a surface ends. They stay
/// with it.
pub(crate) fn follow_tip(s: &SurfaceRecord, p: &P) -> [SurfaceRecord; 3] {
    let far = |q: &V3<Var>| dist(&q.clone().map(|x| x.v), p);
    let ends = s.source.ends().into_iter();
    let tip = ends.min_by(|a, b| far(a).total_cmp(&far(b)));
    let tip = tip.expect("the surface has such a point");
    let axis = |k: usize| [0, 1, 2].map(|i| (i == k) as u8 as f64);
    [0, 1, 2].map(|k| {
        let plane = Surface::flat(tip.clone().map(|x| x.v), &axis((k + 1) % 3), &axis(k));
        let mut source = plane.moving(&vec![vec![]; plane.size()]);
        source.origin = tip.clone();
        SurfaceRecord {
            shape: source.value(),
            source,
            name: format!("{} tip", s.name),
        }
    })
}

/// A plane across an edge where the edge grazes surface `s`. It follows that
/// point as the parameters change. `None` if the edge does not graze it.
pub(crate) fn stop(table: &Solid, on: [usize; 2], at: &P, s: usize) -> Option<SurfaceRecord> {
    let size = table.bounds.diagonal();
    let shape = |i: usize| &table.surfaces[i].shape;
    let [a, b] = on.map(shape);
    let normals = |x: &P| [on[0], on[1], s].map(|i| shape(i).project(x).normal);
    let [na, nb, ns] = normals(at);
    let across = cross(&na, &nb);
    if norm(&across) < 1e-3 {
        return None;
    }
    let way = unit(&across);
    if dot(&way, &ns).abs() > 1e-7 {
        return None;
    }
    let bend = (crate::curve::tangent_change(a, b, at, 1e-4 * size)
        + shape(s).normal_change(at, 1e-4 * size))
        / (1e-4 * size);
    let mut h = (1e-3 * size).min(1e-2 / bend);
    let count = table.parameters();
    // Along the edge: how steeply it meets the surface, and how fast the two
    // part there with each parameter.
    let look = |j: f64, h: f64| {
        let guess = along(at, j * h, &way);
        let x = crate::curve::settle(a, b, guess, &guess, &way)?;
        let [na, nb, ns] = normals(&x);
        let t = unit(&cross(&na, &nb));
        let [ra, rb, rs] = [on[0], on[1], s].map(|i| table.normal_rate(i, &x).1);
        let part = |k: usize| {
            let w = solve3(&[na, nb, t], [ra[k], rb[k], 0.0])?;
            Some(dot(&ns, &w) - rs[k])
        };
        let speed = 1.0 / dot(&t, &way);
        let part = (0..count).map(part).collect::<Option<Vec<f64>>>()?;
        Some((dot(&t, &ns) * speed, part))
    };
    let at_steps = [look(-2.0, h)?, look(-1.0, h)?, look(1.0, h)?, look(2.0, h)?];
    let slope = |f: Read| {
        let [p, q, r, s] = &at_steps;
        (f(p) - 8.0 * f(q) + 8.0 * f(r) - f(s)) / (12.0 * h)
    };
    let mut growth = slope(&|q| q.0);
    let mut moves: Vec<f64> = (0..count).map(|k| slope(&|q| q.1[k])).collect();
    // The vertex is known, so the two may part slowly as long as they clearly do.
    let strip = (2.0 * fit::now() * size / growth.abs()).sqrt();
    if !parts(growth.abs(), bend, size) && strip > 0.01 * size {
        // The gap may grow with the fourth power. Its third derivative is zero there.
        h *= 5.0;
        let at_steps = [
            look(-2.0, h)?,
            look(-1.0, h)?,
            look(0.0, h)?,
            look(1.0, h)?,
            look(2.0, h)?,
        ];
        let third = |f: Read| slopes(&at_steps.each_ref().map(f), h).2;
        growth = third(&|q| q.0);
        moves = (0..count).map(|k| third(&|q| q.1[k])).collect();
        if growth.abs() < 1e-3 * bend.powi(3) {
            return None;
        }
    }
    let side = if way[0].abs() < 0.6 {
        [1.0, 0.0, 0.0]
    } else {
        [0.0, 1.0, 0.0]
    };
    let plane = Surface::flat(*at, &unit(&cross(&way, &side)), &way);
    let mut rates = vec![vec![0.0; count]; plane.size()];
    for (row, &w) in rates.iter_mut().zip(&way) {
        for (rate, m) in row.iter_mut().zip(&moves) {
            *rate = -m / growth * w;
        }
    }
    Some(SurfaceRecord {
        source: plane.moving(&rates),
        shape: plane,
        name: format!(
            "{} | {}",
            table.surfaces[on[0]].name, table.surfaces[s].name
        ),
    })
}
