//! The surface on which the edge between two walls moves when both are offset.
//!
//! Where walls cross, their offsets say where the new edge is. Where they are tangent, it
//! moves along their normal. An edge can do both, such as that of a loft from a square to a
//! circle, so the surface between its old and its new place is fitted here.

use crate::curve::settle;
use crate::error::{Error, Result};
use crate::offset::{fitted, moved};
use crate::scalar::Var;
use crate::solid::{Edge, Solid, SurfaceRecord};
use crate::surface::Surface;
use crate::vec3::{add, along, cross, dist, dot, norm, scale, solve3, sub, unit, P, V3};

/// Degree along the edge. Across it the surface is straight.
const DEGREE: usize = 7;

/// Below this angle the walls count as tangent, and a series says where the edge goes.
const TANGENT: f64 = 1e-5;

/// Below this one rates come from further along the edge.
const UNSURE: f64 = 1e-3;

/// A place on the edge.
struct Spot {
    p: P,
    /// The way of the edge, the outward normals and the angle from the first to the second
    /// around that way.
    way: P,
    n: [P; 2],
    angle: f64,
}

struct Mitre<'a> {
    walls: [&'a SurfaceRecord; 2],
    /// Whether the outward normals are those of the surfaces.
    sense: [f64; 2],
    /// The surfaces that define the edge.
    on: [&'a Surface; 2],
    /// Points along the edge, by the coordinate `axis` of the first wall.
    path: Vec<(f64, P, P)>,
    axis: usize,
    size: f64,
}

impl Mitre<'_> {
    fn place(&self, p: &P) -> f64 {
        let q = self.walls[0].shape.project(p);
        [q.u, q.v][self.axis]
    }

    /// The place on the edge with a given coordinate, also a little beyond its ends.
    fn spot(&self, t: f64) -> Result<Spot> {
        let lost = |at: P| Error::Touching {
            what: "an edge does not run on beside its walls",
            at,
        };
        let k = self
            .path
            .partition_point(|x| x.0 < t)
            .clamp(1, self.path.len() - 1);
        let [a, b] = [&self.path[k - 1], &self.path[k]];
        let part = (t - a.0) / (b.0 - a.0);
        let mut p = along(&a.1, part, &sub(&b.1, &a.1));
        let mut way = unit(&along(&a.2, part.clamp(0.0, 1.0), &sub(&b.2, &a.2)));
        let slope = (b.0 - a.0) / dist(&a.1, &b.1);
        for _ in 0..40 {
            p = settle(self.on[0], self.on[1], p, &p, &way).ok_or_else(|| lost(p))?;
            let n = self.on.map(|s| s.project(&p).normal);
            let next = unit(&cross(&n[0], &n[1]));
            way = scale(&next, &dot(&next, &way).signum());
            let off = t - self.place(&p);
            if off.abs() < 1e-14 * (1.0 + t.abs()) {
                break;
            }
            // How fast the coordinate changes along the edge here.
            let h = 1e-5 * self.size;
            let [more, less] = [h, -h].map(|h| self.place(&along(&p, h, &way)));
            let rate = (more - less) / (2.0 * h);
            if (rate / slope) < 0.05 {
                return Err(lost(p));
            }
            if off.abs() < 1e-13 * slope.abs() * self.size {
                break;
            }
            p = along(&p, off / rate, &way);
        }
        let n = [0, 1].map(|i| {
            let q = self.walls[i].shape.project(&p);
            scale(&q.normal, &self.sense[i])
        });
        if (0..2).any(|i| self.walls[i].shape.project(&p).distance.abs() > 1e-9 * self.size) {
            return Err(lost(p));
        }
        let angle = dot(&cross(&n[0], &n[1]), &way).atan2(dot(&n[0], &n[1]));
        if angle.abs() > 2.6 {
            return Err(lost(p));
        }
        Ok(Spot { p, way, n, angle })
    }

    /// Where the edge is once both walls have moved outwards this far.
    fn moved(&self, x: &Spot, by: f64) -> Result<P> {
        // Towards the second normal, along the first wall.
        let side = cross(&x.way, &x.n[0]);
        if x.angle.abs() < TANGENT {
            let h = 1e-3 * self.size;
            let bend = [0, 1].map(|i| {
                let side = cross(&x.way, &x.n[i]);
                let off = [h, -h].map(|h| {
                    let q = self.walls[i].shape.project(&along(&x.p, h, &side));
                    q.distance * self.sense[i]
                });
                let bend = (off[0] + off[1]) / (h * h);
                bend / (1.0 + bend * by)
            });
            // The part of the angle that the way to the new edge has turned by.
            let [a, b] = bend.map(|k| k * by);
            let (square, half) = (b - a, 1.0 - b);
            let root = (half * half + square * half).max(0.0).sqrt();
            let part = half / (half + root);
            let out = along(&x.p, by, &x.n[0]);
            return Ok(along(&out, part * x.angle * by, &side));
        }
        let mut q = along(&x.p, by / (1.0 + x.angle.cos()), &add(&x.n[0], &x.n[1]));
        let mut last = f64::INFINITY;
        for _ in 0..25 {
            let at = [0, 1].map(|i| self.walls[i].shape.project(&q));
            let off = [0, 1].map(|i| by - self.sense[i] * at[i].distance);
            let n = [0, 1].map(|i| scale(&at[i].normal, &self.sense[i]));
            let apart = scale(&sub(&n[1], &n[0]), &(1.0 / x.angle));
            let rhs = [off[0], (off[1] - off[0]) / x.angle, 0.0];
            let step = solve3(&[n[0], apart, x.way], rhs);
            let step = step.ok_or(Error::Tangent { at: q })?;
            q = add(&q, &step);
            let long = norm(&step);
            if long < 1e-15 * self.size || (long < 1e-10 * self.size && long >= 0.5 * last) {
                return Ok(q);
            }
            last = long;
        }
        Err(Error::Tangent { at: q })
    }

    /// How the edge at `spot` moves with each parameter after the offset `by`, across
    /// its own way.
    fn rates(&self, x: &Spot, by: &Var) -> Result<Vec<P>> {
        let q = self.moved(x, by.v)?;
        let zero = Var::from(0.0);
        // How fast each wall moves out at its nearest point.
        let mut speeds: [Vec<f64>; 2] = Default::default();
        let mut n = x.n;
        for i in 0..2 {
            let foot = self.walls[i].shape.project(&q);
            n[i] = scale(&foot.normal, &self.sense[i]);
            let v = moved(self.walls[i], foot.u, foot.v, &zero);
            let count = v.iter().map(|x| x.d.len()).max().unwrap().max(by.d.len());
            speeds[i] = (0..count)
                .map(|k| {
                    let get = |d: &Vec<f64>| d.get(k).copied().unwrap_or(0.0);
                    (0..3).map(|j| get(&v[j].d) * n[i][j]).sum::<f64>() + get(&by.d)
                })
                .collect();
        }
        let count = speeds[0].len().max(speeds[1].len());
        speeds.iter_mut().for_each(|s| s.resize(count, 0.0));
        let apart = scale(&sub(&n[1], &n[0]), &(1.0 / x.angle));
        (0..count)
            .map(|k| {
                let [a, b] = [speeds[0][k], speeds[1][k]];
                solve3(&[n[0], apart, x.way], [a, (b - a) / x.angle, 0.0])
                    .ok_or(Error::Tangent { at: q })
            })
            .collect()
    }
}

impl Solid {
    /// The surface from an edge to where it goes when the walls beside it move outwards by
    /// the same distance.
    pub(crate) fn mitre(&self, e: &Edge, faces: [usize; 2], by: &Var) -> Result<Surface<Var>> {
        let size = self.bounds.diagonal();
        let walls = faces.map(|f| &self.surfaces[self.faces[f].surface]);
        let sense = faces.map(|f| self.faces[f].sense);
        let on = e.on.map(|s| &self.surfaces[s].shape);
        let mut best: Option<(f64, Mitre)> = None;
        for turned in [false, true] {
            let [i, j] = if turned { [1, 0] } else { [0, 1] };
            for axis in 0..2 {
                let mut m = Mitre {
                    walls: [walls[i], walls[j]],
                    sense: [sense[i], sense[j]],
                    on,
                    path: vec![],
                    axis,
                    size,
                };
                for k in 0..=32 {
                    let x =
                        self.sample(e, e.range.0 + k as f64 / 32.0 * (e.range.1 - e.range.0))?;
                    m.path.push((m.place(&x.p), x.p, x.tangent));
                }
                if m.path[0].0 > m.path[32].0 {
                    m.path.reverse();
                    m.path.iter_mut().for_each(|x| x.2 = scale(&x.2, &-1.0));
                }
                // The slowest progress along the edge, as a share of the average.
                let mean = (m.path[32].0 - m.path[0].0) / 32.0;
                let step = |w: &[(f64, P, P)]| (w[1].0 - w[0].0) / mean;
                let slow = m.path.windows(2).map(step).fold(f64::INFINITY, f64::min);
                if mean > 0.0 && slow > 0.1 && best.as_ref().is_none_or(|b| slow > 1.01 * b.0) {
                    best = Some((slow, m));
                }
            }
        }
        let middle = self.sample(e, 0.5 * (e.range.0 + e.range.1))?.p;
        let Some((_, m)) = best else {
            let what = "an edge does not run on beside its walls";
            return Err(Error::Touching { what, at: middle });
        };
        // The new edge can end beyond the old one, as far as the walls go on.
        let (mut lo, mut hi) = (m.path[0].0, m.path[32].0);
        let long = hi - lo;
        let pace = long / (e.range.1 - e.range.0).abs();
        let more = 2.0 * by.v.abs() * pace;
        let covers = |w: &SurfaceRecord, p: &P| {
            let Some(net) = &w.shape.net else {
                return true;
            };
            let q = w.shape.project(p);
            [q.u, q.v].into_iter().enumerate().all(|(k, t)| {
                let (a, b) = net.grid.reach(k);
                (t > a && t < b) || net.grid.closed[k]
            })
        };
        let ends = |t: f64| -> bool {
            let Ok(x) = m.spot(t) else {
                return false;
            };
            let Ok(q) = m.moved(&x, by.v) else {
                return false;
            };
            (m.walls.iter()).all(|w| covers(w, &x.p) && covers(w, &q))
        };
        for (end, side) in [(&mut lo, -1.0), (&mut hi, 1.0)] {
            let from = *end;
            let mut far = more;
            for _ in 0..8 {
                if ends(from + side * far) {
                    *end = from + side * far;
                    break;
                }
                far *= 0.7;
            }
        }
        let mut knots = vec![(lo, 1)];
        let inside = |t: f64| t > lo + 1e-9 * long && t < hi - 1e-9 * long;
        let mut inner = vec![0.5 * (lo + hi)];
        if let Some(net) = &m.walls[0].shape.net {
            inner.extend(net.grid.kinks(m.axis).into_iter().map(|x| x.0));
        }
        inner.sort_by(f64::total_cmp);
        inner.dedup_by(|a, b| (*a - *b).abs() < 1e-9 * long);
        knots.extend(
            inner
                .into_iter()
                .filter(|t| inside(*t))
                .map(|t| (t, DEGREE)),
        );
        knots.push((hi, 1));
        let failed = std::cell::RefCell::new(None);
        let note = |e: Error| {
            failed.borrow_mut().get_or_insert(e);
        };
        let target = |t: f64, part: f64| -> P {
            let at = m.spot(t).and_then(|x| Ok((x.p, m.moved(&x, by.v)?)));
            match at {
                Ok((p, q)) => along(&p, part, &sub(&q, &p)),
                Err(e) => {
                    note(e);
                    [0.0; 3]
                }
            }
        };
        let rates = |t: f64, by: &Var| -> Result<Vec<P>> {
            let x = m.spot(t)?;
            if x.angle.abs() >= UNSURE {
                return m.rates(&x, by);
            }
            // From points on both sides, or two on one side at an end.
            let sure = |t: f64| -> Result<Option<Vec<P>>> {
                if t < lo || t > hi {
                    return Ok(None);
                }
                let x = m.spot(t)?;
                (x.angle.abs() >= UNSURE)
                    .then(|| m.rates(&x, by))
                    .transpose()
            };
            let mix = |a: Vec<P>, b: Vec<P>, [v, w]: [f64; 2]| {
                a.iter()
                    .zip(&b)
                    .map(|(a, b)| add(&scale(a, &v), &scale(b, &w)))
                    .collect()
            };
            for h in [1e-3, 4e-3, 0.016, 0.05] {
                let h = h * long;
                let [a, b] = [sure(t - h)?, sure(t + h)?];
                if let (Some(a), Some(b)) = (a, b) {
                    return Ok(mix(a, b, [0.5, 0.5]));
                }
                for h in [h, -h] {
                    if let (Some(a), Some(b)) = (sure(t + h)?, sure(t + 2.0 * h)?) {
                        return Ok(mix(a, b, [2.0, -1.0]));
                    }
                }
            }
            // Tangent all around. The way that the edge moves within the walls does not
            // change the part.
            let speeds = moved(m.walls[0], 0.0, 0.0, &Var::from(0.0));
            let count = speeds
                .iter()
                .map(|x| x.d.len())
                .max()
                .unwrap()
                .max(by.d.len());
            Ok(vec![[0.0; 3]; count])
        };
        let zero = Var::from(0.0);
        let sample = |t: f64, part: f64| -> V3<Var> {
            let p = target(t, part);
            let [a, b] = [&zero, by].map(|by| {
                rates(t, by).unwrap_or_else(|e| {
                    note(e);
                    vec![]
                })
            });
            let get = |r: &Vec<P>, k: usize, i: usize| r.get(k).map_or(0.0, |r| r[i]);
            let mean = |k: usize, i: usize| (1.0 - part) * get(&a, k, i) + part * get(&b, k, i);
            let rate = |i: usize| (0..a.len().max(b.len())).map(|k| mean(k, i)).collect();
            std::array::from_fn(|i| Var::with_rates(p[i], rate(i)))
        };
        let across = vec![(-0.5, 1), (1.5, 1)];
        let made = fitted(
            [knots, across],
            [DEGREE, 1],
            [false; 2],
            [const { None }; 2],
            &sample,
            &target,
            size,
        )?;
        if let Some(e) = failed.into_inner() {
            return Err(e);
        }
        made.ok_or(Error::Touching {
            what: "the edge between two walls bends too sharply for this offset",
            at: middle,
        })
    }
}
