//! Stretching and shearing a solid.
//!
//! A flat face stays flat and a freeform one keeps its net. Any other curved
//! face becomes freeform unless the map only scales it evenly. It is a profile turned around
//! an axis, and the map is applied to the poles of that. They come from
//! the original dimensions, so derivatives need no rule of their own.

use crate::curve::Curve;
use crate::error::{Error, Result};
use crate::primitive::CURVE_TOL;
use crate::scalar::{Real, Var};
use crate::solid::{Kink, Solid};
use crate::spline::Grid;
use crate::surface::{Kind, Surface};
use crate::vec3::{add, cross, dot, norm, scale, unit, Bounds, P, V3};
use std::f64::consts::TAU;
use std::sync::Arc;

/// Degree and number of poles around a circle. The error is about `1e-12`.
const AROUND: (usize, usize) = (7, 24);

/// A linear map followed by a shift.
#[derive(Clone, Debug)]
pub struct Affine {
    /// Where the three axes go.
    pub axes: [V3<Var>; 3],
    pub shift: V3<Var>,
}

impl Affine {
    fn turn(&self, v: &V3<Var>) -> V3<Var> {
        let [a, b, c] = [0, 1, 2].map(|k| scale(&self.axes[k], &v[k]));
        add(&a, &add(&b, &c))
    }
    fn point(&self, p: &V3<Var>) -> V3<Var> {
        add(&self.turn(p), &self.shift)
    }
    fn plain(&self, p: &P) -> P {
        let at = |k: usize| self.shift[k].v + (0..3).map(|i| self.axes[i][k].v * p[i]).sum::<f64>();
        [at(0), at(1), at(2)]
    }
    /// The direction square to the image of a plane with this normal.
    fn normal(&self, n: &V3<Var>) -> V3<Var> {
        let [x, y, z] = &self.axes;
        let columns = [cross(y, z), cross(z, x), cross(x, y)];
        let [a, b, c] = [0, 1, 2].map(|k| scale(&columns[k], &n[k]));
        add(&a, &add(&b, &c))
    }

    fn surface(&self, s: &Surface<Var>, v: (f64, f64)) -> Result<Surface<Var>> {
        let unit = |v: &V3<Var>| {
            let len = dot(v, v).sqrt();
            (v.clone().map(|x| x / len.clone()), len)
        };
        if let Some(n) = &s.net {
            let poles = n.poles.iter().map(|p| self.point(p)).collect();
            return Ok(Surface::spline(n.grid.clone(), poles));
        }
        if s.kind == Kind::Plane {
            let (z, _) = unit(&self.normal(&s.z));
            let (x, _) = unit(&self.turn(&s.x));
            return Ok(Surface {
                origin: self.point(&s.origin),
                y: cross(&z, &x),
                x,
                z,
                ..s.clone()
            });
        }
        let (x, a) = unit(&self.turn(&s.x));
        let (y, b) = unit(&self.turn(&s.y));
        let (z, c) = unit(&self.turn(&s.z));
        let zero = |v: &Var| v.v.abs() < 1e-14 && v.d.iter().all(|d| d.abs() < 1e-12);
        let same = |p: &Var, q: &Var| zero(&(p.clone() / q.clone() - Var::from(1.0)));
        let square = [dot(&x, &y), dot(&y, &z), dot(&x, &z)].iter().all(zero);
        let round = square && same(&a, &b);
        if round && (s.kind == Kind::Cylinder || same(&a, &c)) {
            return Ok(Surface {
                origin: self.point(&s.origin),
                x,
                y,
                z,
                a: s.a.clone() * a.clone(),
                b: match s.kind {
                    Kind::Torus => s.b.clone() * a,
                    _ => s.b.clone(),
                },
                ..s.clone()
            });
        }
        let profile = match s.kind {
            Kind::Sphere => return Ok(self.ball(s)),
            Kind::Torus if s.meets_axis() && s.a.v.abs() > (1.0 - 1e-9) * s.b.v => {
                let what = "a ring that only touches its axis can only be scaled evenly";
                return Err(Error::InvalidInput(what));
            }
            Kind::Torus => Profile::circle(&s.a, &s.b, s.meets_axis()),
            _ => Profile::line(s, v),
        };
        let place = |[x, y, h]: V3<Var>| {
            let side = add(&scale(&s.x, &x), &scale(&s.y, &y));
            self.point(&add(&s.origin, &add(&side, &scale(&s.z, &h))))
        };
        Ok(Surface {
            cut: s.cut,
            home: s.home,
            ..profile.spun(&place)
        })
    }

    fn ball(&self, s: &Surface<Var>) -> Surface<Var> {
        let long = |v: &V3<Var>| self.turn(&scale(v, &s.a));
        ball(
            &self.point(&s.origin),
            &[long(&s.x), long(&s.y), long(&s.z)],
        )
    }
}

/// A curve beside an axis, from its distances and heights. Turned around the axis it
/// makes any round surface.
pub(crate) struct Profile {
    pub degree: usize,
    /// Full knots. Those of a closed profile span one turn.
    pub knots: Vec<f64>,
    pub closed: bool,
    pub poles: Vec<[Var; 2]>,
}

impl Profile {
    /// The straight side of a cylinder or a cone over a range of `v`.
    fn line(s: &Surface<Var>, v: (f64, f64)) -> Profile {
        let tip = s.value().tip();
        let at = |v: f64| {
            let (sin, cos) = s.b.clone().sin_cos();
            match s.kind {
                Kind::Cylinder => [s.a.clone(), v.into()],
                // It stays on the axis as the cone changes.
                _ if tip == Some(v) => [0.0.into(), -(s.a.clone() * cos / sin)],
                _ => [s.a.clone() + Var::from(v) * sin, Var::from(v) * cos],
            }
        };
        Profile {
            degree: 1,
            knots: vec![0.0, 0.0, 1.0, 1.0],
            closed: false,
            poles: vec![at(v.0), at(v.1)],
        }
    }

    /// A circle at this distance from the axis. If it crosses the axis, the part on one
    /// side of that.
    fn circle(far: &Var, radius: &Var, crosses: bool) -> Profile {
        if !crosses {
            let (ring, angles, out) = Grid::ring(AROUND.0, AROUND.1);
            let pole = |t: &f64| {
                let (sin, cos) = t.sin_cos();
                let part = |k: f64| radius.clone() * Var::from(k * out);
                [far.clone() + part(cos), part(sin)]
            };
            return Profile {
                degree: AROUND.0,
                knots: ring.knots[0].clone(),
                closed: true,
                poles: angles.iter().map(pole).collect(),
            };
        }
        // Up to the angle, from the outermost point, at which it meets the axis.
        let high = (radius.clone() * radius.clone() - far.clone() * far.clone()).sqrt();
        let (half, ends) = (high.clone().atan2(-far.clone()), [-high.clone(), high]);
        let turns = 2.0 * half.v * AROUND.1 as f64 / TAU;
        // Rounding must not decide how many pieces there are.
        let count = (turns - 1e-6).ceil().max(1.0) as usize;
        let (p, step) = (AROUND.0, half.clone() * Var::from(2.0 / count as f64));
        let mut grid = Grid::uniform([1, 1], [2, 2]);
        grid.degree[0] = p;
        grid.knots[0] = (0..=count + 2 * p).map(|i| i as f64 - p as f64).collect();
        let steps: Vec<f64> = (0..count + p).map(|i| grid.greville(0, i)).collect();
        // Poles must lie this far out for the curve to follow the circle.
        let start = grid.row(0, 0.0).1;
        let mean = (start.iter().zip(&steps)).fold(Var::from(0.0), |sum, (w, t)| {
            sum + (step.clone() * Var::from(*t)).sin_cos().1 * Var::from(w[0])
        });
        let out = radius.clone() / mean;
        let free: Vec<[Var; 2]> = steps
            .iter()
            .map(|t| {
                let (sin, cos) = (step.clone() * Var::from(*t) - half.clone()).sin_cos();
                [far.clone() + out.clone() * cos, out.clone() * sin]
            })
            .collect();
        let (knots, mix) = grid.clamping();
        let mut poles: Vec<[Var; 2]> = mix
            .iter()
            .map(|row| {
                let zero = || Var::from(0.0);
                row.iter().zip(&free).fold([zero(), zero()], |sum, (w, p)| {
                    let [a, b] = sum;
                    let [x, y] = p.clone().map(|x| x * Var::from(*w));
                    [a + x, b + y]
                })
            })
            .collect();
        // It ends on the axis, whatever rounding says.
        let last = poles.len() - 1;
        for (i, high) in [0, last].into_iter().zip(ends) {
            poles[i] = [0.0.into(), high];
        }
        Profile {
            degree: p,
            knots,
            closed: false,
            poles,
        }
    }

    /// The surface it makes when it turns around the axis. `place` puts points that are
    /// given in the frame of the axis where they belong.
    pub fn spun(&self, place: &dyn Fn(V3<Var>) -> V3<Var>) -> Surface<Var> {
        let (ring, angles, out) = Grid::ring(AROUND.0, AROUND.1);
        let still = |p: &[Var; 2]| p[0].v == 0.0;
        let pinched = [0, self.poles.len() - 1].map(|i| !self.closed && still(&self.poles[i]));
        let grid = Grid {
            degree: [AROUND.0, self.degree],
            knots: [ring.knots[0].clone(), self.knots.clone()],
            closed: [true, self.closed],
            pinched,
            ..ring
        };
        let mut poles = Vec::new();
        for [r, h] in &self.poles {
            for t in &angles {
                let far = |k: f64| r.clone() * Var::from(k * out);
                poles.push(place([far(t.cos()), far(t.sin()), h.clone()]));
            }
        }
        let plain: Vec<P> = poles.iter().map(|p| p.each_ref().map(|x| x.v)).collect();
        Surface::spline(Arc::new(grid.going_forward(&plain)), poles)
    }
}

/// The image of the unit ball under the map that takes its axes to these.
fn ball(center: &V3<Var>, axes: &[V3<Var>; 3]) -> Surface<Var> {
    let half = Profile::circle(&0.0.into(), &1.0.into(), true);
    half.spun(&|p| {
        let part = |k: usize| scale(&axes[k], &p[k]);
        add(center, &add(&part(0), &add(&part(1), &part(2))))
    })
}

/// The center and the axes of a freeform surface that `ball` made. A map changes no
/// more than those.
pub(crate) fn axes_of(s: &Surface<Var>) -> Option<(V3<Var>, [V3<Var>; 3])> {
    let net = s.net.as_ref().filter(|n| n.grid.pinched == [true; 2])?;
    let (n, count) = (net.grid.count(0), AROUND.1);
    let rows = net.grid.count(1);
    if n != count + AROUND.0 || net.grid.degree != [AROUND.0; 2] {
        return None;
    }
    let half = Profile::circle(&0.0.into(), &1.0.into(), true);
    if half.poles.len() != rows {
        return None;
    }
    let mix = |parts: &mut dyn Iterator<Item = (usize, f64)>| {
        parts.fold([0.0, 0.0, 0.0].map(Var::from), |sum, (i, w)| {
            add(&sum, &scale(&net.poles[i], &w.into()))
        })
    };
    let last = net.poles.len() - 1;
    let center = mix(&mut [(0, 0.5), (last, 0.5)].into_iter());
    let up = mix(&mut [(0, -0.5), (last, 0.5)].into_iter());
    // The other two axes, from the widest ring.
    let row = rows / 2;
    let (_, angles, out) = Grid::ring(AROUND.0, count);
    let share = 2.0 / (count as f64 * out * half.poles[row][0].v);
    let ring = |of: &dyn Fn(f64) -> f64| {
        let all = angles[..count].iter().enumerate();
        mix(&mut all.map(|(i, t)| (row * n + i, share * of(*t))))
    };
    let axes = [ring(&f64::cos), ring(&f64::sin), up];
    let again = ball(&center, &axes);
    let made = again.net.as_ref().unwrap();
    let size = axes.iter().flatten().map(|x| x.v.abs()).fold(0.0, f64::max);
    let same = |a: &Var, b: &Var| {
        let gone = a.clone() - b.clone();
        let near = |d: &f64| d.abs() < 1e-9;
        gone.v.abs() < 1e-11 * (size + a.v.abs()) && gone.d.iter().all(near)
    };
    let mut pairs = net.poles.iter().flatten().zip(made.poles.iter().flatten());
    let knots = net.grid.knots.iter().zip(&made.grid.knots);
    let even = |(a, b): (&Vec<f64>, &Vec<f64>)| a.iter().zip(b).all(|(a, b)| (a - b).abs() < 1e-12);
    ({ knots }.all(even) && pairs.all(|(a, b)| same(a, b))).then_some((center, axes))
}

/// The same surface with its two points at other places. Rows of `r` are its new axes,
/// given in the present ones.
pub(crate) fn tilted(center: &V3<Var>, axes: &[V3<Var>; 3], r: &[P; 3]) -> Surface<Var> {
    let axis = |w: &P| {
        let part = |k: usize| scale(&axes[k], &w[k].into());
        add(&part(0), &add(&part(1), &part(2)))
    };
    ball(center, &[axis(&r[0]), axis(&r[1]), axis(&r[2])])
}

impl Solid {
    /// The solid after an affine map that keeps its handedness.
    pub fn mapped(&self, m: &Affine) -> Result<Solid> {
        let axes = m.axes.clone().map(|a| a.map(|v| v.v));
        let room = dot(&cross(&axes[0], &axes[1]), &axes[2]);
        let lengths: f64 = axes.iter().map(norm).product();
        if !lengths.is_finite() || room <= 1e-9 * lengths {
            return Err(Error::InvalidInput("a map must not flatten or mirror"));
        }
        let mut out = self.clone();
        for (i, record) in out.surfaces.iter_mut().enumerate() {
            let old = &self.surfaces[i].shape;
            // The stretch of the surface that its edges use.
            let (mut lo, mut hi) = (f64::INFINITY, f64::NEG_INFINITY);
            for e in self
                .edges
                .iter()
                .filter(|e| e.on.contains(&i) || e.between.contains(&i))
            {
                for t in Self::spans(e) {
                    let v = old.project(&self.sample(e, t)?.p).v;
                    (lo, hi) = (lo.min(v), hi.max(v));
                }
            }
            for f in self.faces.iter().filter(|f| f.surface == i) {
                if let Some(tip) = self.tip_of(f)? {
                    (lo, hi) = (lo.min(tip), hi.max(tip));
                }
            }
            if let Some(tip) = old.tip().filter(|_| old.net.is_none()) {
                // Start or end at a tip rather than just beside it.
                let (margin, near) = (0.11 * (hi - lo), 1e-9 * (hi - lo));
                if lo - margin < tip && tip < lo + near {
                    lo = tip;
                } else if hi - near < tip && tip < hi + margin {
                    hi = tip;
                } else if lo < tip && tip < hi {
                    let what =
                        "a cone with faces on both sides of its tip can only be scaled evenly";
                    if m.surface(&record.source, (lo, hi))?.kind == Kind::Spline {
                        return Err(Error::InvalidInput(what));
                    }
                }
            }
            record.source = m.surface(&record.source, (lo, hi))?;
            record.shape = record.source.value();
        }
        let enclose = |b: &Bounds| {
            let mut out = Bounds::empty();
            b.corners()
                .iter()
                .for_each(|c| out.include(&m.plain(c), 0.0));
            out
        };
        out.bounds = enclose(&self.bounds);
        let size = out.bounds.diagonal();
        out.vertices.iter_mut().for_each(|v| v.p = m.plain(&v.p));
        for (e, old) in out.edges.iter_mut().zip(&self.edges) {
            let [a, b] = e.on.map(|s| &out.surfaces[s].shape);
            let mut spans = Self::spans(old);
            if old.ends.is_none() {
                // A closed edge keeps its whole curve.
                spans = old.curve.nodes.iter().map(|n| n.t).collect();
            }
            let at = |t: f64| -> Result<(P, P)> {
                let s = self.sample(old, t)?;
                let tip = add(&s.p, &s.tangent);
                let way = crate::vec3::sub(&m.plain(&tip), &m.plain(&s.p));
                Ok((m.plain(&s.p), unit(&way)))
            };
            let curve = Curve::fitted(a, b, &at, &spans, old.ends.is_none(), CURVE_TOL * size)?;
            e.range = (0.0, curve.length());
            e.curve = Arc::new(curve);
        }
        for f in &mut out.faces {
            f.bounds = enclose(&f.bounds);
        }
        out.kinks = self.kinks.iter().map(Kink::clone).collect();
        out.history = None;
        out.clear_poles()?;
        out.check()?;
        Ok(out)
    }
}
