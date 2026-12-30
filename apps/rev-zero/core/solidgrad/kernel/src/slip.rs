//! How faces that touch along a line shift across it.
//!
//! Beside such a line the gap grows with the square of the distance. Two faces can stay
//! in touch as far as speeds tell and still run into each other or part, by the square
//! of how far the parameters move. The strip in which they change places is then as wide
//! as that motion is long, so area changes at once, and in the same way whichever way the
//! motion goes. Telling this takes second derivatives of what the surfaces are made from.

use crate::solid::SurfaceRecord;
use crate::surface::{Kind, Surface};
use crate::vec3::{along, cross, dot, norm, sub, unit, P};

/// The second derivatives of a height over the tangent plane: along the way across the
/// line, both that way and with the motion, and with the motion.
pub(crate) type Height = [f64; 3];

/// How a surface's numbers move along one way of moving the parameters.
struct Moving {
    rates: Vec<f64>,
    bends: Vec<f64>,
}

/// The heights of surfaces that are tangent at `p` over their plane there, with the
/// normal `n`. `None` if the parameters do not say how some of them moves.
pub(crate) fn heights(
    surfaces: &[&SurfaceRecord],
    way: &[f64],
    p: &P,
    [n, across]: [&P; 2],
    size: f64,
) -> Option<Vec<Height>> {
    let numbers = || {
        let all = surfaces.iter();
        all.flat_map(|s| (0..s.shape.size()).map(|i| s.source.param(i)))
    };
    let pace = |k: usize| way.get(k).copied().unwrap_or(0.0);
    let moves = |k: &usize| {
        let moved = |d: &Vec<f64>| d.get(*k).is_some_and(|d| *d != 0.0);
        pace(*k) != 0.0 && numbers().any(|x| moved(&x.d) || moved(&x.bend))
    };
    let used: Vec<usize> = (0..way.len()).filter(moves).collect();
    if used.len() > 1 && numbers().any(|x| x.mixed) {
        return None;
    }
    let height = |s: &&SurfaceRecord| {
        let numbers = (0..s.shape.size()).map(|i| s.source.param(i));
        let moving = Moving {
            rates: (numbers.clone())
                .map(|x| {
                    let rate = |&k: &usize| pace(k) * x.d.get(k).copied().unwrap_or(0.0);
                    used.iter().map(rate).sum()
                })
                .collect(),
            bends: numbers
                .map(|x| used.iter().map(|&k| pace(k).powi(2) * x.bent(k)).sum())
                .collect(),
        };
        moving.height(&s.shape, p, [n, across], size)
    };
    surfaces.iter().map(height).collect()
}

/// Half the width of the strip in which two faces change places, per length of motion
/// and squared. Not positive if they do not. `None` if they move and it is not clear that
/// they touch along a line only.
pub(crate) fn strip(a: &Height, b: &Height) -> Option<f64> {
    let [bend, slide, rise] = [0, 1, 2].map(|i| a[i] - b[i]);
    if slide == 0.0 && rise == 0.0 {
        return Some(0.0);
    }
    let most = a[0].abs().max(b[0].abs());
    if bend.abs() < 1e-3 * most || bend == 0.0 {
        return None;
    }
    let square = (slide * slide / bend - rise) / bend;
    // What is left where the two move as one.
    let parts = [a, b].map(|h| (h[1] / bend).powi(2) + (h[2] / bend).abs());
    let sure = square.abs() > 1e-7 * (parts[0] + parts[1]);
    Some(if sure { square } else { 0.0 })
}

impl Moving {
    fn height(&self, s: &Surface, p: &P, [n, across]: [&P; 2], size: f64) -> Option<Height> {
        if self.bends.iter().any(|b| !b.is_finite()) {
            return None;
        }
        let flip = -dot(&s.project(p).normal, n).signum();
        let h = 1e-5 * size;
        let bend = (s.normal_change(p, h) / h).max(1.0 / size);
        let step = 1e-2 / bend;
        // Lengths move at this pace, and directions turn at that pace by the size.
        let net = s.kind == Kind::Spline;
        let pace = (self.rates.iter().enumerate())
            .map(|(i, r)| {
                let turns = !net && ((3..12).contains(&i) || i == 13 && s.kind == Kind::Cone);
                r.abs() * if turns { size } else { 1.0 }
            })
            .fold(0.0, f64::max);
        let still = pace == 0.0 && self.bends.iter().all(|b| *b == 0.0);
        if !still && s.kind == Kind::Helix {
            return None;
        }
        let long = if pace > 0.0 { step / pace } else { step };
        // First and second derivatives from seven points in a row.
        const AT: [f64; 7] = [-3.0, -2.0, -1.0, 0.0, 1.0, 2.0, 3.0];
        const FIRST: [f64; 7] = [-1.0, 9.0, -45.0, 0.0, 45.0, -9.0, 1.0];
        const SECOND: [f64; 7] = [2.0, -27.0, 270.0, -490.0, 270.0, -27.0, 2.0];
        let first = |i: usize| FIRST[i] / 60.0;
        let second = |i: usize| SECOND[i] / 180.0;
        let mut out = [0.0; 3];
        for (j, e) in AT.iter().enumerate() {
            if still && *e != 0.0 {
                continue;
            }
            let e = e * long;
            let moved = s.shifted(&|i| e * (self.rates[i] + 0.5 * e * self.bends[i]));
            for (i, t) in AT.iter().enumerate() {
                let q = along(p, t * step, across);
                let up = flip * moved.distance(s, &q);
                if j == 3 {
                    out[0] += second(i) * up / (step * step);
                }
                if !still {
                    out[1] += first(i) * first(j) * up / (step * long);
                    if i == 3 {
                        out[2] += second(j) * up / (long * long);
                    }
                }
            }
        }
        // Along itself a surface moves without any of this, give or take rounding.
        for (x, unit) in out[1..].iter_mut().zip([pace * bend, pace * pace * bend]) {
            if x.abs() < 1e-9 * unit {
                *x = 0.0;
            }
        }
        Some(out)
    }
}

/// A surface with other numbers.
pub(crate) enum Shifted {
    Plain(Surface),
    /// Its poles.
    Net(Vec<P>),
}

impl Shifted {
    /// How far a point near the surface is from it. `s` is what it was made from.
    fn distance(&self, s: &Surface, q: &P) -> f64 {
        let poles = match self {
            Shifted::Plain(s) => return s.project(q).distance,
            Shifted::Net(poles) => poles,
        };
        let grid = &s.net.as_ref().expect("a freeform surface has poles").grid;
        let foot = s.project(q);
        let (mut u, mut v) = (foot.u, foot.v);
        let mut out = 0.0;
        for _ in 0..12 {
            let [mut x, mut su, mut sv] = [[0.0; 3]; 3];
            for (i, [w, wu, wv]) in grid.weights(u, v) {
                x = along(&x, w, &poles[i]);
                su = along(&su, wu, &poles[i]);
                sv = along(&sv, wv, &poles[i]);
            }
            let n = cross(&su, &sv);
            let off = sub(q, &x);
            let up = unit(&n);
            out = dot(&off, &up) * dot(&up, &foot.normal).signum() - s.a;
            let area = dot(&n, &n);
            let step = [
                dot(&cross(&off, &sv), &n) / area,
                dot(&cross(&su, &off), &n) / area,
            ];
            (u, v) = (u + step[0], v + step[1]);
            if norm(&su) * step[0].abs() + norm(&sv) * step[1].abs() < 1e-14 * norm(&off) {
                break;
            }
        }
        out
    }
}
