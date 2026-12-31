//! Profiles of one sketch share corners and circles. When their numbers are rounded one
//! by one, those no longer agree. This puts them back together.

use crate::sketch::Side;
use std::f64::consts::TAU;

type Q = [f64; 2];

fn off(a: Q, b: Q) -> f64 {
    (a[0] - b[0]).hypot(a[1] - b[1])
}

/// Signed area and length of a ring.
fn measure(ring: &[Side]) -> Q {
    let value = |p: &[crate::scalar::Var; 2]| [p[0].v, p[1].v];
    let (mut area, mut length) = (0.0, 0.0);
    for (i, side) in ring.iter().enumerate() {
        let (a, b) = (value(&side.start), value(&ring[(i + 1) % ring.len()].start));
        if let Ok(Some(curve)) = side.flat(b) {
            area += 0.5 * curve.area();
            length += curve.length();
            continue;
        }
        area += 0.5 * (a[0] * b[1] - a[1] * b[0]);
        length += off(a, b);
        if let Some((c, ccw)) = &side.arc {
            let (c, way) = (value(c), if *ccw { 1.0 } else { -1.0 });
            let angle = |p: Q| (p[1] - c[1]).atan2(p[0] - c[0]);
            let turn = ((angle(b) - angle(a)) * way).rem_euclid(TAU);
            let (turn, r) = (if ring.len() == 1 { TAU } else { turn }, off(a, c));
            area += 0.5 * way * r * r * (turn - turn.sin());
            length += r * turn;
        }
    }
    [area, length]
}

/// A circle that arcs share.
#[derive(Clone, Copy)]
struct Circle {
    c: Q,
    r: f64,
}

impl Circle {
    fn off(&self, p: Q) -> f64 {
        (off(p, self.c) - self.r).abs()
    }

    fn nearest(&self, p: Q) -> Q {
        let k = self.r / off(p, self.c);
        [0, 1].map(|i| self.c[i] + (p[i] - self.c[i]) * k)
    }
}

/// An arc as it was drawn.
struct Arc {
    /// Ring and side.
    at: (usize, usize),
    drawn: Circle,
    from: f64,
    sweep: f64,
}

impl Arc {
    fn at(&self, k: f64) -> Q {
        let (sin, cos) = (self.from + k * self.sweep).sin_cos();
        let Circle { c, r } = self.drawn;
        [c[0] + r * cos, c[1] + r * sin]
    }

    /// Whether its angles include the direction of `p`.
    fn faces(&self, p: Q) -> bool {
        let at = (p[1] - self.drawn.c[1]).atan2(p[0] - self.drawn.c[0]);
        ((at - self.from) * self.sweep.signum()).rem_euclid(TAU) <= self.sweep.abs()
    }
}

/// What a corner has to lie on.
#[derive(Clone, Copy, PartialEq)]
enum On {
    Circle(usize),
    /// The line between two corners.
    Line(usize, usize),
}

/// The point beside `p` that lies on everything a corner has to lie on, or as near
/// to that as the directions allow.
fn settle(mut p: Q, on: &[On], circles: &[Circle], corners: &[Q]) -> Q {
    for _ in 0..4 {
        let mut a = [0.0; 3];
        let mut b = [0.0; 2];
        for x in on {
            // The way to the nearest point, and its direction.
            let (n, d) = match *x {
                On::Circle(c) => {
                    let Circle { c, r } = circles[c];
                    let l = off(p, c);
                    ([(p[0] - c[0]) / l, (p[1] - c[1]) / l], r - l)
                }
                On::Line(i, j) => {
                    let (s, e) = (corners[i], corners[j]);
                    let l = off(s, e);
                    let n = [(e[1] - s[1]) / l, (s[0] - e[0]) / l];
                    (n, (s[0] - p[0]) * n[0] + (s[1] - p[1]) * n[1])
                }
            };
            a = [a[0] + n[0] * n[0], a[1] + n[0] * n[1], a[2] + n[1] * n[1]];
            b = [b[0] + n[0] * d, b[1] + n[1] * d];
        }
        // Move along the two main directions, but not along one that hardly counts.
        let (mean, half) = (0.5 * (a[0] + a[2]), (0.5 * (a[0] - a[2])).hypot(a[1]));
        let (sin, cos) = (0.5 * a[1].atan2(0.5 * (a[0] - a[2]))).sin_cos();
        for (w, size) in [([cos, sin], mean + half), ([-sin, cos], mean - half)] {
            if size > 1e-8 {
                let step = (b[0] * w[0] + b[1] * w[1]) / size;
                p = [p[0] + step * w[0], p[1] + step * w[1]];
            }
        }
    }
    p
}

/// Move the corners and centres of a sketch's profiles, each a list of rings, so that
/// what almost agrees agrees.
///
/// Nothing moves by more than a few times the fit that `with_fit` allows at the moment,
/// so by default the profiles stay as they are. Only the values move. The derivatives
/// stay those of the numbers that were drawn. A profile that encloses nothing comes
/// back without rings.
pub fn align(profiles: &[Vec<Vec<Side>>], within: f64) -> Vec<Vec<Vec<Side>>> {
    let mut out = profiles.to_vec();
    if within <= 0.0 {
        return out;
    }
    let mut rings: Vec<&mut Vec<Side>> = out.iter_mut().flatten().collect();
    let value = |p: &[crate::scalar::Var; 2]| [p[0].v, p[1].v];
    let starts: Vec<Vec<Q>> = (rings.iter())
        .map(|r| r.iter().map(|s| value(&s.start)).collect())
        .collect();
    let all = || starts.iter().flatten();
    let reach = |i: usize| {
        let ends = all().fold([f64::INFINITY, -f64::INFINITY], |e, p| {
            [e[0].min(p[i]), e[1].max(p[i])]
        });
        ends[1] - ends[0]
    };
    let drawn_sizes: Vec<Q> = rings.iter().map(|r| measure(r)).collect();
    let near = within * reach(0).max(0.0).hypot(reach(1).max(0.0));

    let mut arcs = Vec::new();
    for (r, ring) in rings.iter().enumerate() {
        for (i, side) in ring.iter().enumerate() {
            let Some((c, ccw)) = &side.arc else { continue };
            let (a, b, c) = (starts[r][i], starts[r][(i + 1) % ring.len()], value(c));
            let angle = |p: Q| (p[1] - c[1]).atan2(p[0] - c[0]);
            let way = if *ccw { 1.0 } else { -1.0 };
            let turn = ((angle(b) - angle(a)) * way).rem_euclid(TAU);
            arcs.push(Arc {
                at: (r, i),
                drawn: Circle { c, r: off(a, c) },
                from: angle(a),
                sweep: way * if ring.len() == 1 { TAU } else { turn },
            });
        }
    }
    // The longest arc knows its circle best.
    let length = |a: &Arc| a.drawn.r * a.sweep.abs();
    arcs.sort_by(|a, b| length(b).total_cmp(&length(a)));
    let mut circles: Vec<Circle> = Vec::new();
    let mut uses = Vec::new();
    for a in &arcs {
        let mid = a.at(0.5);
        let fits = |c: &Circle| {
            // A short arc lies as well on a circle that bends the other way.
            let to = |q: Q| [q[0] - mid[0], q[1] - mid[1]];
            let (p, q) = (to(a.drawn.c), to(c.c));
            p[0] * q[0] + p[1] * q[1] > 0.0 && (0..=8).all(|k| c.off(a.at(k as f64 / 8.0)) <= near)
        };
        uses.push(circles.iter().position(fits).unwrap_or(circles.len()));
        if uses[uses.len() - 1] == circles.len() {
            circles.push(a.drawn);
        }
    }

    // Corners of all rings that are one point. A circle alone has none.
    let mut corners: Vec<Q> = Vec::new();
    let mut corner: Vec<Vec<usize>> = Vec::new();
    for ring in &starts {
        corner.push(vec![]);
        for p in ring.iter().filter(|_| ring.len() > 1) {
            let known = corners.iter().position(|q| off(*p, *q) <= near);
            corner
                .last_mut()
                .unwrap()
                .push(known.unwrap_or(corners.len()));
            if known.is_none() {
                corners.push(*p);
            }
        }
    }
    let mut on: Vec<Vec<On>> = vec![vec![]; corners.len()];
    let add = |on: &mut Vec<On>, x: On| {
        if !on.contains(&x) {
            on.push(x)
        }
    };
    for (a, &c) in arcs.iter().zip(&uses) {
        let (ring, i) = (&corner[a.at.0], a.at.1);
        for &k in [ring.get(i), ring.get((i + 1) % ring.len().max(1))]
            .iter()
            .flatten()
        {
            add(&mut on[*k], On::Circle(c));
        }
        for (k, p) in corners.iter().enumerate() {
            if circles[c].off(*p) <= near && a.faces(*p) {
                add(&mut on[k], On::Circle(c));
            }
        }
    }
    for (r, ring) in rings.iter().enumerate() {
        for i in (0..ring.len()).filter(|&i| ring[i].is_straight()) {
            let ends = [corner[r][i], corner[r][(i + 1) % ring.len()]];
            let [a, b] = ends.map(|k| corners[k]);
            let l = off(a, b);
            let way = [(b[0] - a[0]) / l, (b[1] - a[1]) / l];
            for (k, p) in corners.iter().enumerate() {
                let d = [p[0] - a[0], p[1] - a[1]];
                let along = d[0] * way[0] + d[1] * way[1];
                let aside = d[0] * way[1] - d[1] * way[0];
                if !ends.contains(&k) && aside.abs() <= near && along > 0.0 && along < l {
                    add(&mut on[k], On::Line(ends[0], ends[1]));
                }
            }
        }
    }
    let drawn = corners.clone();
    for _ in 0..50 {
        let mut moved = 0.0_f64;
        for k in 0..corners.len() {
            let p = settle(corners[k], &on[k], &circles, &corners);
            if off(p, drawn[k]) <= 5.0 * near {
                moved = moved.max(off(p, corners[k]));
                corners[k] = p;
            }
        }
        if moved < 1e-7 * near {
            break;
        }
    }

    let shift = |x: &mut [crate::scalar::Var; 2], to: Q| {
        x[0].v = to[0];
        x[1].v = to[1];
    };
    for (r, ring) in rings.iter_mut().enumerate() {
        for (i, k) in corner[r].iter().enumerate() {
            shift(&mut ring[i].start, corners[*k]);
        }
    }
    for (a, &c) in arcs.iter().zip(&uses) {
        let side = &mut rings[a.at.0][a.at.1];
        if corner[a.at.0].is_empty() {
            shift(&mut side.start, circles[c].nearest(starts[a.at.0][a.at.1]));
        }
        let ends = [a.at.1, a.at.1 + 1].map(|i| {
            let ring = &corner[a.at.0];
            ring.get(i % ring.len().max(1)).map(|k| corners[*k])
        });
        let mut c = circles[c].c;
        if let [Some(p), Some(q)] = ends {
            // Where no corner lies on all that it should, the arc keeps to its ends.
            let d = [q[0] - p[0], q[1] - p[1]];
            let l = d[0] * d[0] + d[1] * d[1];
            if (off(p, c) - off(q, c)).abs() > 1e-4 * near && l > 0.0 {
                let to = [0, 1].map(|i| 0.5 * (p[i] + q[i]) - c[i]);
                let t = (to[0] * d[0] + to[1] * d[1]) / l;
                c = [c[0] + t * d[0], c[1] + t * d[1]];
            }
        }
        if let Some((center, _)) = &mut side.arc {
            shift(center, c);
        }
    }
    // Sides that have shrunk to a point go.
    let long: Vec<(usize, usize)> = arcs
        .iter()
        .filter(|a| a.sweep.abs() > 1.0)
        .map(|a| a.at)
        .collect();
    for (r, ring) in rings.iter_mut().enumerate() {
        let n = corner[r].len();
        let mut i = 0;
        ring.retain(|side| {
            i += 1;
            // A curve can return to where it starts.
            side.spline.is_some()
                || n < 2
                || corner[r][i - 1] != corner[r][i % n]
                || long.contains(&(r, i - 1))
        });
    }
    // Corners that change places turn a short arc into nearly a full circle.
    let kept = |(ring, [area, length]): (&&mut Vec<Side>, &Q)| {
        (measure(ring)[0] - area).abs() <= 10.0 * near * length
    };
    if !rings.iter().zip(&drawn_sizes).all(kept) {
        return profiles.to_vec();
    }
    // A ring that only goes there and back encloses nothing. Without its outer
    // ring a profile has nothing left.
    let empty = |ring: &Vec<Side>| {
        let [area, length] = measure(ring);
        area.abs() <= 1e-3 * near * length
    };
    for profile in &mut out {
        if profile.first().is_some_and(empty) {
            profile.clear();
        }
        profile.retain(|ring| !empty(ring));
    }
    out
}
