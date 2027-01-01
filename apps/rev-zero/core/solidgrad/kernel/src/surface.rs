//! Surfaces. Everything outside this file uses only the shared interface.

use crate::curve::Sample;
use crate::error::{Error, Result};
use crate::scalar::{Jet, Real, Var};
use crate::slip::Shifted;
use crate::spline::{Grid, Tree};
use crate::vec3::{add, along, cross, dist, dot, norm, scale, sub, unit, Bounds, P, V3};
use std::f64::consts::{FRAC_PI_2, PI, TAU};
use std::sync::Arc;

/// Numbers that define a surface with a frame: the frame and three dimensions.
const FRAME: usize = 15;

/// Axes that were not turned.
pub(crate) const IDENTITY: [P; 3] = [[1.0, 0.0, 0.0], [0.0, 1.0, 0.0], [0.0, 0.0, 1.0]];

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Kind {
    Plane,
    /// Radius `a`.
    Cylinder,
    /// Radius `a` at `v = 0`, half-angle `b`. `v` is slant length.
    Cone,
    /// Radius `a`.
    Sphere,
    /// A tube of radius `b` around a circle of radius `a`. `u` goes around the
    /// axis, and `v` around the tube from its outermost point.
    Torus,
    /// A tube of radius `b` around a helix of radius `a` that climbs `c` per
    /// radian of `u`. `v` goes around the tube from its outermost point.
    Helix,
    /// Shaped by its net of poles. The frame is not used.
    Spline,
}

/// The poles of a freeform surface.
#[derive(Clone, Debug)]
pub struct Net<T = f64> {
    pub grid: Arc<Grid>,
    pub poles: Vec<V3<T>>,
    /// Present on plain numbers only.
    tree: Option<Arc<Tree>>,
}

/// A surface in the right-handed frame `x, y, z` at `origin`.
#[derive(Clone, Debug)]
pub struct Surface<T = f64> {
    pub kind: Kind,
    pub origin: V3<T>,
    pub x: V3<T>,
    pub y: V3<T>,
    pub z: V3<T>,
    pub a: T,
    pub b: T,
    /// Climb per radian of a helix.
    pub c: T,
    /// The stretch of the helix that is used.
    pub span: Option<Span>,
    /// Where `v` starts on a tube, which closes in that direction too.
    pub cut: f64,
    /// The `u` on that line of the point that says whether a face covers it.
    pub home: f64,
    /// How the axes were turned to keep the poles away from edges. Rows are
    /// the present axes in the frame the surface was made with.
    pub tilt: [P; 3],
    pub net: Option<Net<T>>,
}

/// A stretch of a helix, somewhat longer than the part that carries a face.
/// The tube is closed by half a ball at each end.
#[derive(Clone, Copy, Debug)]
pub struct Span {
    pub lo: f64,
    pub hi: f64,
    /// Points closer to the helix than this have one nearest point on it.
    pub reach: f64,
}

/// The closest point of a surface.
#[derive(Clone, Copy, Debug)]
pub struct Projection {
    pub u: f64,
    pub v: f64,
    /// Signed distance, positive on the side the normal points to.
    pub distance: f64,
    pub normal: P,
}

/// Position and tangents, with how they change with the surface parameters.
pub struct Motion {
    pub p: P,
    pub su: P,
    pub sv: P,
    /// Only the parameters that matter at this point.
    pub rates: Vec<Rate>,
}

/// Derivatives of position and tangents in one surface parameter.
pub struct Rate {
    pub param: usize,
    pub p: P,
    pub su: P,
    pub sv: P,
}

/// A change of place: turn or mirror, then scale, then shift.
#[derive(Clone, Debug)]
pub struct Placement<T = Var> {
    /// Rows of an orthogonal matrix.
    pub turn: [V3<T>; 3],
    /// Whether that matrix is a mirror image rather than a rotation.
    pub mirror: bool,
    /// Positive.
    pub scale: T,
    pub shift: V3<T>,
}

impl<T: Real> Placement<T> {
    pub fn turned(&self, v: &V3<T>) -> V3<T> {
        [0, 1, 2].map(|i| dot(&self.turn[i], v))
    }
    pub fn point(&self, p: &V3<T>) -> V3<T> {
        add(&scale(&self.turned(p), &self.scale), &self.shift)
    }
    pub fn value(&self) -> Placement<f64> {
        let plain = |v: &V3<T>| [0, 1, 2].map(|i| v[i].val());
        Placement {
            turn: [0, 1, 2].map(|i| plain(&self.turn[i])),
            mirror: self.mirror,
            scale: self.scale.val(),
            shift: plain(&self.shift),
        }
    }
}

impl<T: Real> Surface<T> {
    fn map(&self, u: T, v: T) -> V3<T> {
        let [i, j, k] = shape(self.kind, [&self.a, &self.b, &self.c], u, v);
        let plane = add(&scale(&self.x, &i), &scale(&self.y, &j));
        add(&self.origin, &add(&plane, &scale(&self.z, &k)))
    }

    /// A freeform surface from its poles.
    pub fn spline(grid: Arc<Grid>, poles: Vec<V3<T>>) -> Self {
        let zero = || std::array::from_fn(|_| T::cst(0.0));
        Surface {
            kind: Kind::Spline,
            origin: poles[0].clone(),
            x: zero(),
            y: zero(),
            z: zero(),
            a: T::cst(0.0),
            b: T::cst(0.0),
            c: T::cst(0.0),
            span: None,
            cut: 0.0,
            home: 0.0,
            tilt: IDENTITY,
            net: Some(Net {
                grid,
                poles,
                tree: None,
            }),
        }
    }

    /// A freeform surface with other `ends` in both directions, as far as it is open.
    pub(crate) fn extended(&self, ends: [[f64; 2]; 2]) -> Option<Self> {
        let net = self.net.as_ref()?;
        let (mut grid, mut poles) = ((*net.grid).clone(), net.poles.clone());
        for (k, ends) in ends.into_iter().enumerate() {
            if !grid.closed[k] && ends != grid.domain(k) {
                (grid, poles) = grid.extended(k, ends, &poles)?;
            }
        }
        let plain: Vec<P> = (poles.iter())
            .map(|p| [0, 1, 2].map(|i| p[i].val()))
            .collect();
        let mut out = Surface::spline(Arc::new(grid.going_forward(&plain)), poles);
        (out.cut, out.home) = (self.cut, self.home);
        Some(out)
    }

    /// The surface at a signed distance along its normal. That of a freeform
    /// surface serves only to measure distances.
    pub fn offset(&self, by: &T) -> Result<Self> {
        let mut out = self.clone();
        match self.kind {
            Kind::Plane => out.origin = add(&self.origin, &scale(&self.z, by)),
            Kind::Cylinder | Kind::Sphere | Kind::Spline => out.a = self.a.clone() + by.clone(),
            Kind::Cone => {
                let (sin, cos) = self.b.clone().sin_cos();
                if sin.val().abs() < 0.1 {
                    out.a = self.a.clone() + by.clone() / cos;
                } else {
                    // It is the same cone, moved along its axis.
                    let shift = scale(&self.z, &(by.clone() / sin));
                    out.origin = sub(&self.origin, &shift);
                }
            }
            Kind::Torus | Kind::Helix => out.b = self.b.clone() + by.clone(),
        }
        let radius = match self.kind {
            Kind::Cylinder | Kind::Sphere => out.a.val(),
            Kind::Torus | Kind::Helix => out.b.val(),
            _ => 1.0,
        };
        if radius <= 0.0 {
            return Err(Error::InvalidInput(
                "an offset or a blend is as large as a radius beside it",
            ));
        }
        Ok(out)
    }

    /// The points on its axis at which the surface ends: the tip of a cone, those where
    /// a ring crosses the axis, and those to which a freeform surface runs.
    pub(crate) fn ends(&self) -> Vec<V3<T>> {
        if let Some(n) = &self.net {
            let last = n.poles.len() - 1;
            let ends = [0, last].into_iter().zip(n.grid.pinched);
            return ends.filter(|e| e.1).map(|e| n.poles[e.0].clone()).collect();
        }
        let up = |high: T| add(&self.origin, &scale(&self.z, &high));
        let (a, b) = (self.a.clone(), self.b.clone());
        match self.kind {
            Kind::Cone if b.val() != 0.0 => {
                let (sin, cos) = b.sin_cos();
                vec![up(-(a * cos / sin))]
            }
            Kind::Torus if self.meets_axis() => {
                let square = b.clone() * b - a.clone() * a;
                // Rounding must not take it below zero.
                let less = T::cst(square.val().min(0.0));
                let high = (square - less).sqrt();
                vec![up(-high.clone()), up(high)]
            }
            _ => vec![],
        }
    }

    /// Whether the tube of a ring is no thinner than its hole. One as wide as the hole
    /// touches the axis in a point, give or take rounding.
    pub(crate) fn meets_axis(&self) -> bool {
        self.kind == Kind::Torus && self.a.val().abs() <= self.b.val() * (1.0 + 1e-9)
    }

    /// Every number that defines the surface.
    pub fn params(&self) -> Vec<T> {
        match &self.net {
            Some(n) => n.poles.iter().flatten().cloned().collect(),
            None => self.frame().to_vec(),
        }
    }

    /// The surface after a placement. Its normal keeps its side.
    pub fn placed(&self, m: &Placement<T>) -> Self {
        if let Some(n) = &self.net {
            let mut poles: Vec<V3<T>> = n.poles.iter().map(|p| m.point(p)).collect();
            if !m.mirror {
                return Surface {
                    cut: self.cut,
                    home: self.home,
                    ..Self::spline(n.grid.clone(), poles)
                };
            }
            // A mirror turns the normal around. So does walking `u` backwards.
            poles
                .chunks_mut(n.grid.count(0))
                .for_each(|row| row.reverse());
            return Surface {
                cut: self.cut,
                home: TAU - self.home,
                ..Self::spline(Arc::new(n.grid.reversed()), poles)
            };
        }
        let y = m.turned(&self.y);
        Surface {
            origin: m.point(&self.origin),
            x: m.turned(&self.x),
            y: if m.mirror { y.map(|v| -v) } else { y },
            z: m.turned(&self.z),
            a: self.a.clone() * m.scale.clone(),
            // A mirror image winds the other way, so `u` runs backwards.
            c: self.c.clone() * m.scale.clone() * T::cst(if m.mirror { -1.0 } else { 1.0 }),
            span: self.span.map(|s| Span {
                lo: if m.mirror { -s.hi } else { s.lo },
                hi: if m.mirror { -s.lo } else { s.hi },
                reach: s.reach * m.scale.val(),
            }),
            b: match self.kind {
                Kind::Torus | Kind::Helix => self.b.clone() * m.scale.clone(),
                _ => self.b.clone(),
            },
            ..self.clone()
        }
    }

    fn frame(&self) -> [T; FRAME] {
        std::array::from_fn(|i| self.framed(i).clone())
    }

    fn framed(&self, i: usize) -> &T {
        match i {
            12 => &self.a,
            13 => &self.b,
            14 => &self.c,
            _ => &[&self.origin, &self.x, &self.y, &self.z][i / 3][i % 3],
        }
    }

    /// One of the `params`.
    pub fn param(&self, i: usize) -> &T {
        match &self.net {
            Some(n) => &n.poles[i / 3][i % 3],
            None => self.framed(i),
        }
    }

    /// How many `params` there are.
    pub fn size(&self) -> usize {
        self.net.as_ref().map_or(FRAME, |n| 3 * n.poles.len())
    }

    fn from_frame(kind: Kind, p: [T; FRAME]) -> Self {
        let v = |k: usize| std::array::from_fn(|i| p[3 * k + i].clone());
        Surface {
            kind,
            origin: v(0),
            x: v(1),
            y: v(2),
            z: v(3),
            a: p[12].clone(),
            b: p[13].clone(),
            c: p[14].clone(),
            span: None,
            cut: 0.0,
            home: 0.0,
            tilt: IDENTITY,
            net: None,
        }
    }

    /// The same shape with its coordinates turned by a constant rotation. Rows
    /// of `r` are the new axes in the old frame. Only a sphere allows this.
    pub fn turned(&self, r: &[P; 3]) -> Self {
        let axis = |w: &P| {
            let part = |a: &V3<T>, k: f64| scale(a, &T::cst(k));
            add(
                &add(&part(&self.x, w[0]), &part(&self.y, w[1])),
                &part(&self.z, w[2]),
            )
        };
        Surface {
            x: axis(&r[0]),
            y: axis(&r[1]),
            z: axis(&r[2]),
            tilt: r.map(|w| {
                let [a, b, c] = [0, 1, 2].map(|k| scale(&self.tilt[k], &w[k]));
                add(&add(&a, &b), &c)
            }),
            ..self.clone()
        }
    }

    /// The same cone, ring or freeform surface with `v` running the other way.
    pub(crate) fn upside_down(&self) -> Self {
        if let Some(n) = &self.net {
            let poles = n.poles.iter().rev().cloned().collect();
            return Self::spline(Arc::new(n.grid.turned_round()), poles);
        }
        let back = |v: &V3<T>| v.clone().map(|x| -x);
        Surface {
            y: back(&self.y),
            z: back(&self.z),
            b: match self.kind {
                Kind::Cone => -self.b.clone(),
                _ => self.b.clone(),
            },
            ..self.clone()
        }
    }

    pub fn value(&self) -> Surface<f64> {
        if let Some(n) = &self.net {
            let poles: Vec<P> = n
                .poles
                .iter()
                .map(|p| [0, 1, 2].map(|i| p[i].val()))
                .collect();
            let tree = Tree::new((*n.grid).clone(), poles.clone());
            let mut out = Surface::spline(n.grid.clone(), poles);
            out.net.as_mut().unwrap().tree = Some(Arc::new(tree));
            (out.cut, out.home) = (self.cut, self.home);
            return out;
        }
        Surface {
            cut: self.cut,
            home: self.home,
            span: self.span,
            ..Surface::from_frame(self.kind, self.frame().map(|p| p.val()))
        }
    }
}

/// The defining map of every surface with a frame, in that frame. Values and
/// all derivatives come from this function.
fn shape<T: Real>(kind: Kind, [a, b, climb]: [&T; 3], u: T, v: T) -> V3<T> {
    match kind {
        Kind::Plane => [u, v, T::cst(0.0)],
        Kind::Cylinder => {
            let (s, c) = u.sin_cos();
            [c * a.clone(), s * a.clone(), v]
        }
        Kind::Cone => {
            let (s, c) = u.sin_cos();
            let (sb, cb) = b.clone().sin_cos();
            let r = a.clone() + v.clone() * sb;
            [c * r.clone(), s * r, v * cb]
        }
        Kind::Sphere => {
            let (s, c) = u.sin_cos();
            let (sv, cv) = v.sin_cos();
            let r = cv * a.clone();
            [c * r.clone(), s * r, sv * a.clone()]
        }
        Kind::Torus => {
            let (s, c) = u.sin_cos();
            let (sv, cv) = v.sin_cos();
            let r = a.clone() + cv * b.clone();
            [c * r.clone(), s * r, sv * b.clone()]
        }
        Kind::Helix => {
            let (s, c) = u.clone().sin_cos();
            let (sv, cv) = v.sin_cos();
            let r = a.clone() + cv * b.clone();
            let long = (a.clone() * a.clone() + climb.clone() * climb.clone()).sqrt();
            // Across the tube, square to the helix and to its radius.
            let side = sv * b.clone() / long;
            let back = side.clone() * climb.clone();
            [
                c.clone() * r.clone() + s.clone() * back.clone(),
                s * r - c * back,
                u * climb.clone() + side * a.clone(),
            ]
        }
        Kind::Spline => unreachable!("a freeform surface is evaluated from its net"),
    }
}

/// How fast `u` changes when moving along `t` in the tangent plane.
pub fn u_rate(su: &P, sv: &P, t: &P) -> f64 {
    let (a, b, c) = (dot(su, su), dot(su, sv), dot(sv, sv));
    (dot(su, t) * c - dot(sv, t) * b) / (a * c - b * b)
}

/// How far a unit vector can turn when its foot moves `r` at distance `d`
/// from the centre it points away from.
fn turn(r: f64, d: f64) -> f64 {
    if r < d {
        2.0 * (0.5 * (r / d).asin()).sin()
    } else {
        2.0
    }
}

impl Surface<f64> {
    /// The net and its search tree, for a freeform surface.
    fn freeform(&self) -> Option<(&Net, &Tree)> {
        let n = self.net.as_ref()?;
        Some((n, n.tree.as_ref().expect("a plain surface has its tree")))
    }

    pub fn point(&self, u: f64, v: f64) -> P {
        match self.freeform() {
            Some((n, _)) => {
                let w = n.grid.weights(u, v);
                let sum = |s: P, (i, w): &(usize, [f64; 3])| along(&s, w[0], &n.poles[*i]);
                w.iter().fold([0.0; 3], sum)
            }
            None => self.map(u, v),
        }
    }

    /// A plane through `origin` with unit normal `z` and unit `x` in it.
    pub(crate) fn flat(origin: P, x: &P, z: &P) -> Self {
        Self::framed_by(Kind::Plane, origin, x, z, [0.0; 3])
    }

    /// The surface that `n` sweeps when it turns about `axis` through `center`
    /// with its foot at `foot`, given from there.
    pub(crate) fn ring(center: P, axis: &P, foot: &P, n: &P) -> Self {
        let radius = norm(foot);
        let x = scale(foot, &(1.0 / radius));
        let (out, up) = (dot(n, &x), dot(n, axis));
        // Say it with the tip, if there is one, on either side.
        let (out, up) = if up < 0.0 { (-out, -up) } else { (out, up) };
        let kind = if up < 1e-9 {
            Kind::Plane
        } else if out.abs() < 1e-9 {
            Kind::Cylinder
        } else {
            Kind::Cone
        };
        let b = if kind == Kind::Cone {
            out.atan2(up)
        } else {
            0.0
        };
        Self::framed_by(kind, center, &x, axis, [radius, b, 0.0])
    }

    pub(crate) fn framed_by(kind: Kind, origin: P, x: &P, z: &P, size: [f64; 3]) -> Self {
        let y = cross(z, x);
        let p = [origin, *x, y, *z, size].concat();
        Self::from_frame(kind, std::array::from_fn(|i| p[i]))
    }

    /// The point reached by moving about `far` from `p` around the axis, or
    /// straight on if the surface is flat. A flat ring has a size.
    pub(crate) fn stroll(&self, p: &P, way: f64, far: f64) -> P {
        if self.kind == Kind::Plane && self.a == 0.0 {
            return along(p, way * far, &self.x);
        }
        let w = sub(p, &self.origin);
        let (sin, cos) = (way * TAU / 3.0).sin_cos();
        let turned = add(&scale(&w, &cos), &scale(&cross(&self.z, &w), &sin));
        let up = dot(&w, &self.z) * (1.0 - cos);
        add(&self.origin, &along(&turned, up, &self.z))
    }

    /// The surface with something added to each of its numbers. A helix keeps them.
    pub(crate) fn shifted(&self, by: &dyn Fn(usize) -> f64) -> Shifted {
        if let Some(net) = &self.net {
            let pole = |(i, p): (usize, &P)| [0, 1, 2].map(|k| p[k] + by(3 * i + k));
            return Shifted::Net(net.poles.iter().enumerate().map(pole).collect());
        }
        if self.kind == Kind::Helix {
            return Shifted::Plain(self.clone());
        }
        let p = self.frame();
        Shifted::Plain(Surface::from_frame(
            self.kind,
            std::array::from_fn(|i| p[i] + by(i)),
        ))
    }

    /// The same surface with these rates for each of its numbers.
    pub(crate) fn moving(&self, rates: &[Vec<f64>]) -> Surface<Var> {
        let p = self.frame();
        let part = |i: usize| Var::with_rates(p[i], rates[i].clone());
        Surface::from_frame(self.kind, std::array::from_fn(part))
    }

    /// Whether a freeform surface is clearly farther than `least` from `p`. Quicker than
    /// its closest point.
    pub(crate) fn is_beyond(&self, p: &P, least: f64) -> bool {
        let far = |tree: &Tree| tree.gap(p) > least + self.a.abs();
        self.freeform().is_some_and(|(_, tree)| far(tree))
    }

    /// The closest point of the surface. Far from a freeform surface the
    /// distance can be only a lower bound.
    pub fn project(&self, q: &P) -> Projection {
        self.project_near(q, None)
    }

    /// `project` for a point close to one whose projection is known. That only saves time.
    pub(crate) fn project_near(&self, q: &P, known: Option<&Projection>) -> Projection {
        if let Some((_, tree)) = self.freeform() {
            let f = match known {
                Some(p) => tree.foot_near(q, [p.u, p.v]),
                None => tree.foot(q),
            };
            return Projection {
                u: f.u,
                v: self.past_cut(f.v),
                distance: f.distance - self.a,
                normal: f.normal,
            };
        }
        let w = sub(q, &self.origin);
        let (i, j, k) = (dot(&w, &self.x), dot(&w, &self.y), dot(&w, &self.z));
        let rho = i.hypot(j);
        let (c, s) = if rho > 0.0 {
            (i / rho, j / rho)
        } else {
            (1.0, 0.0)
        };
        let (u, v, distance, n) = match self.kind {
            Kind::Plane => (i, j, k, [0.0, 0.0, 1.0]),
            Kind::Cylinder => (j.atan2(i), k, rho - self.a, [c, s, 0.0]),
            Kind::Cone => {
                let (sb, cb) = self.b.sin_cos();
                let r = rho - self.a;
                let n = [c * cb, s * cb, -sb];
                (j.atan2(i), r * sb + k * cb, r * cb - k * sb, n)
            }
            Kind::Sphere => {
                let d = norm(&w);
                let n = if d > 0.0 {
                    [i / d, j / d, k / d]
                } else {
                    [1.0, 0.0, 0.0]
                };
                (j.atan2(i), k.atan2(rho), d - self.a, n)
            }
            Kind::Torus => {
                let out = rho - self.a;
                let d = out.hypot(k);
                let (cv, sv) = if d > 0.0 {
                    (out / d, k / d)
                } else {
                    (1.0, 0.0)
                };
                let v = match self.pole() {
                    Some(pole) => sv.atan2(cv).clamp(-pole, pole),
                    None => self.past_cut(sv.atan2(cv)),
                };
                (j.atan2(i), v, d - self.b, [c * cv, s * cv, sv])
            }
            Kind::Helix => {
                let u = self.along_helix(i, j, k);
                let (s, c) = u.sin_cos();
                let off = [i - self.a * c, j - self.a * s, k - self.c * u];
                let d = norm(&off);
                let long = self.a.hypot(self.c);
                let out = off[0] * c + off[1] * s;
                let side = (off[2] * self.a - (off[1] * c - off[0] * s) * self.c) / long;
                let v = self.past_cut(side.atan2(out));
                let n = if d > 0.0 {
                    off.map(|x| x / d)
                } else {
                    [c, s, 0.0]
                };
                (u, v, d - self.b, n)
            }
            Kind::Spline => unreachable!("handled above"),
        };
        let normal =
            std::array::from_fn(|m| n[0] * self.x[m] + n[1] * self.y[m] + n[2] * self.z[m]);
        Projection {
            u,
            v,
            distance,
            normal,
        }
    }

    /// The place `v` around a tube, counted from where that starts.
    fn past_cut(&self, v: f64) -> f64 {
        if self.is_tube() {
            self.cut + (v - self.cut).rem_euclid(TAU)
        } else {
            v
        }
    }

    /// Whether the point nearest to `q` lies far out in the margin by which a
    /// freeform surface or a helix continues past its edges.
    pub fn runs_out(&self, q: &P) -> bool {
        if let Some(span) = self.span {
            let u = self.project(q).u;
            return u <= span.lo || u >= span.hi;
        }
        self.freeform().is_some_and(|(n, tree)| {
            let f = tree.foot(q);
            [f.u, f.v]
                .iter()
                .enumerate()
                .any(|(k, &t)| n.grid.runs_out(k, t))
        })
    }

    /// Whether every one of these points lies beside a part of the surface that can be
    /// used, or at its edge.
    pub(crate) fn covers(&self, points: &[P]) -> bool {
        points.iter().all(|p| {
            // Far from the surface, its closest point is not certain.
            let sure = self.freeform().is_none_or(|(_, tree)| tree.foot(p).sure);
            sure && !self.runs_out(p)
        })
    }

    /// Points in every piece of a freeform surface, within the range of these points on
    /// it. Without any, points all over it.
    pub(crate) fn inside(&self, around: &[P]) -> Vec<P> {
        let Some((n, tree)) = self.freeform() else {
            return vec![];
        };
        let feet: Vec<[f64; 2]> = (around.iter())
            .map(|p| tree.foot(p))
            .map(|f| [f.u, f.v])
            .collect();
        let [us, vs] = [0, 1].map(|k| {
            let breaks = n.grid.breaks(k);
            let mut range = (breaks[0], breaks[breaks.len() - 1]);
            if !n.grid.closed[k] && !feet.is_empty() {
                let (lo, hi) = (feet.iter().map(|f| f[k]))
                    .fold((range.1, range.0), |(a, b), t| (a.min(t), b.max(t)));
                range = (range.0.max(lo), range.1.min(hi));
            }
            let count = n.grid.degree[k].min(3) + 1;
            let mut out = Vec::new();
            for w in breaks.windows(2) {
                let (lo, hi) = (w[0].max(range.0), w[1].min(range.1));
                if lo < hi {
                    let at = |i: usize| lo + (hi - lo) * (i as f64 + 0.5) / count as f64;
                    out.extend((0..count).map(at));
                }
            }
            out
        });
        (us.iter())
            .flat_map(|u| vs.iter().map(|v| self.point(*u, *v)))
            .collect()
    }

    /// Where a freeform surface has to start and end, in both directions, for it to
    /// cover these points. Its outer pieces go on as far as that.
    pub(crate) fn reaching(&self, points: &[P]) -> Option<[[f64; 2]; 2]> {
        let mut now = self.clone();
        for _ in 0..8 {
            let (n, tree) = now.freeform()?;
            let old = [0, 1].map(|k| n.grid.domain(k));
            let mut ends = old;
            for p in points {
                let f = tree.foot(p);
                if now.covers(&[*p]) {
                    continue;
                }
                // Go on straight from there to the place beside the point.
                let (su, sv) = tree.tangents(f.u, f.v);
                let off = sub(p, &now.point(f.u, f.v));
                let (uu, uv, vv) = (dot(&su, &su), dot(&su, &sv), dot(&sv, &sv));
                let (ou, ov) = (dot(&su, &off), dot(&sv, &off));
                let det = uu * vv - uv * uv;
                let to = [
                    f.u + (vv * ou - uv * ov) / det,
                    f.v + (uu * ov - uv * ou) / det,
                ];
                for (k, t) in to.into_iter().enumerate() {
                    if t.is_finite() && n.grid.runs_out(k, t) {
                        ends[k] = [ends[k][0].min(t), ends[k][1].max(t)];
                    }
                }
            }
            if ends == old {
                return now.covers(points).then_some(ends);
            }
            now = now.extended(ends)?.value();
        }
        None
    }

    /// A freeform surface that follows a helical tube to about ten digits, for
    /// systems without such tubes.
    pub fn fitted(&self) -> Option<Net> {
        const N: usize = 7;
        let span = self.span?;
        let pieces = |lo: f64, hi: f64| -> Vec<f64> {
            let n = ((hi - lo) / 0.78).ceil();
            (0..=n as usize)
                .map(|k| lo + (hi - lo) * k as f64 / n)
                .collect()
        };
        let us = pieces(span.lo, span.hi);
        let vs = pieces(self.cut, self.cut + TAU);
        // Interpolate at points that lie closer together near the ends.
        let node = |k: usize| 0.5 - 0.5 * (std::f64::consts::PI * k as f64 / N as f64).cos();
        let mut rows = [[0.0; 2 * N + 2]; N + 1];
        for (k, row) in rows.iter_mut().enumerate() {
            let t = node(k);
            let mut choose = 1.0;
            for (i, x) in row[..=N].iter_mut().enumerate() {
                *x = choose * t.powi(i as i32) * (1.0 - t).powi((N - i) as i32);
                choose *= (N - i) as f64 / (i + 1) as f64;
            }
            row[N + 1 + k] = 1.0;
        }
        for i in 0..=N {
            let best = (i..=N).max_by(|&a, &b| rows[a][i].abs().total_cmp(&rows[b][i].abs()))?;
            rows.swap(i, best);
            let lead = rows[i][i];
            rows[i].iter_mut().for_each(|x| *x /= lead);
            let pivot = rows[i];
            for (_, row) in rows.iter_mut().enumerate().filter(|(k, _)| *k != i) {
                let share = row[i];
                row.iter_mut()
                    .zip(&pivot)
                    .for_each(|(x, p)| *x -= share * p);
            }
        }
        let weights = |i: usize| -> Vec<f64> { rows[i][N + 1..].to_vec() };
        let count = [us.len(), vs.len()].map(|n| (n - 1) * N + 1);
        let mut poles = vec![[0.0; 3]; count[0] * count[1]];
        for (j, v) in vs.windows(2).enumerate() {
            for (i, u) in us.windows(2).enumerate() {
                let at = |a: usize, b: usize| {
                    let along = |w: &[f64], k: usize| w[0] + (w[1] - w[0]) * node(k);
                    self.point(along(u, a), along(v, b))
                };
                let seen: Vec<Vec<P>> = (0..=N)
                    .map(|b| (0..=N).map(|a| at(a, b)).collect())
                    .collect();
                for b in 0..=N {
                    for a in 0..=N {
                        let (wa, wb) = (weights(a), weights(b));
                        let mut pole = [0.0; 3];
                        for (row, y) in seen.iter().zip(&wb) {
                            for (p, x) in row.iter().zip(&wa) {
                                pole = crate::vec3::along(&pole, x * y, p);
                            }
                        }
                        poles[(j * N + b) * count[0] + i * N + a] = pole;
                    }
                }
            }
        }
        // The tube closes exactly.
        let last = (count[1] - 1) * count[0];
        poles.copy_within(0..count[0], last);
        Some(Net {
            grid: Arc::new(Grid::pieces(N, [&us, &vs])),
            poles,
            tree: None,
        })
    }

    /// The `u` of the point of the helix nearest to a point in its frame.
    fn along_helix(&self, i: f64, j: f64, k: f64) -> f64 {
        let (lo, hi) = self.u_ends();
        let pull = i.hypot(j) * self.a;
        let square = self.c * self.c;
        // Turns further along are never closer than the one at this height.
        let level = if square > 0.0 { k / self.c } else { lo };
        let lo = (level - 0.5 * TAU).clamp(lo, (hi - TAU).max(lo));
        let hi = hi.min(lo + TAU);
        let angle = j.atan2(i);
        let angle = angle + TAU * ((lo - angle) / TAU).ceil();
        let climb = |u: f64| self.c * (self.c * u - k);
        let gap = |u: f64| -2.0 * pull * (u - angle).cos() + (self.c * u - k).powi(2);
        let slope = |u: f64| pull * (u - angle).sin() + climb(u);
        // The gap has one minimum on each stretch where it is convex.
        let half = if square >= pull {
            TAU
        } else {
            (-square / pull).acos()
        };
        let mut best = (f64::INFINITY, lo);
        for middle in [angle - TAU, angle, angle + TAU] {
            let (mut a, mut b) = ((middle - half).max(lo), (middle + half).min(hi));
            if a > b {
                continue;
            }
            let u = if slope(a) >= 0.0 {
                a
            } else if slope(b) <= 0.0 {
                b
            } else {
                let mut u = middle.clamp(a, b);
                for _ in 0..80 {
                    let f = slope(u);
                    if f > 0.0 {
                        b = u;
                    } else {
                        a = u;
                    }
                    let step = f / (pull * (u - angle).cos() + square);
                    let next = u - step;
                    let last = u;
                    u = if next > a && next < b {
                        next
                    } else {
                        0.5 * (a + b)
                    };
                    if (u - last).abs() < 1e-15 * (1.0 + u.abs()) {
                        break;
                    }
                }
                u
            };
            if gap(u) < best.0 {
                best = (gap(u), u);
            }
        }
        best.1
    }

    /// Whether the surface stays the same when it slides along this unit vector.
    pub(crate) fn slides(&self, way: &P) -> bool {
        match self.kind {
            Kind::Plane => dot(&self.z, way).abs() < 1e-12,
            _ => self.run().is_some_and(|z| norm(&cross(&z, way)) < 1e-12),
        }
    }

    /// The direction in which straight lines make up the surface, if they all share one.
    /// A freeform surface has such lines if its two rows of poles are the same row twice.
    pub(crate) fn run(&self) -> Option<P> {
        if self.kind == Kind::Cylinder {
            return Some(self.z);
        }
        let (n, _) = self.freeform()?;
        let wide = n.poles.len() / 2;
        if n.grid.degree[1] != 1 || n.grid.count(1) != 2 {
            return None;
        }
        let (from, to) = n.poles.split_at(wide);
        let far = sub(&to[0], &from[0]);
        let same = |(p, q): (&P, &P)| dist(&sub(q, p), &far) <= 1e-14 * (norm(p) + norm(q));
        from.iter().zip(to).all(same).then(|| unit(&far))
    }

    /// The line in which a plane cuts the straight lines that make up a freeform surface,
    /// as chords no farther from it than `within`. `None` unless the plane clearly
    /// crosses those lines.
    pub(crate) fn cut_across(&self, plane: &Surface, within: f64) -> Option<Vec<[P; 2]>> {
        let (n, _) = self.freeform()?;
        let way = self.run()?;
        let slope = dot(&way, &plane.z);
        if plane.kind != Kind::Plane || slope.abs() < 0.1 {
            return None;
        }
        // Up to where the surface counts as running out.
        let ends = [0, 1].map(|k| {
            let ([a, b], (lo, hi)) = (n.grid.domain(k), n.grid.reach(k));
            [0.5 * (a + lo), 0.5 * (b + hi)]
        });
        let [low, high] = ends[1];
        // The point beside `u`, and how far along the straight line it is, from 0 to 1.
        let at = |u: f64| {
            let p = self.point(u, low);
            let far = -plane.project(&p).distance / slope;
            (
                along(&p, far, &way),
                far / dot(&sub(&self.point(u, high), &p), &way),
            )
        };
        let mut stops = n.grid.breaks(0);
        stops.insert(0, ends[0][0]);
        stops.push(ends[0][1]);
        let mut out = Vec::new();
        for w in stops.windows(2).filter(|w| w[0] < w[1]) {
            let mut parts = 4;
            let line = loop {
                let step = 0.5 * (w[1] - w[0]) / parts as f64;
                let p: Vec<(P, f64)> = (0..=2 * parts)
                    .map(|k| at(w[0] + k as f64 * step))
                    .collect();
                let off = |w: &[(P, f64)]| dist(&w[1].0, &scale(&add(&w[0].0, &w[2].0), &0.5));
                if parts >= 1 << 12 || p.windows(3).step_by(2).all(|w| off(w) <= within) {
                    break p;
                }
                parts *= 2;
            };
            for w in line.windows(2) {
                let ((p, s), (q, t)) = (w[0], w[1]);
                // The part between the ends of the straight lines.
                let share = |x: f64| ((x - s) / (t - s)).clamp(0.0, 1.0);
                let (from, to) = match s == t {
                    true => (0.0, (0.0..=1.0).contains(&s) as u8 as f64),
                    false => (share(0.0).min(share(1.0)), share(0.0).max(share(1.0))),
                };
                if from < to {
                    let way = sub(&q, &p);
                    let end = if to == 1.0 { q } else { along(&p, to, &way) };
                    out.push([along(&p, from, &way), end]);
                }
            }
        }
        Some(out)
    }

    /// Largest change of the projected normal within distance `r` of `q`.
    pub fn normal_change(&self, q: &P, r: f64) -> f64 {
        if let Some((_, tree)) = self.freeform() {
            return tree.normal_change(q, r);
        }
        let w = sub(q, &self.origin);
        let rho = dot(&w, &self.x).hypot(dot(&w, &self.y));
        match self.kind {
            Kind::Plane => 0.0,
            Kind::Cylinder => turn(r, rho),
            Kind::Cone => self.b.cos() * turn(r, rho),
            Kind::Sphere => turn(r, norm(&w)),
            // Around the axis, then around the tube.
            Kind::Torus => {
                let d = (rho - self.a).hypot(dot(&w, &self.z));
                (turn(r, rho) + turn(r, d)).min(2.0)
            }
            Kind::Helix => {
                let d = self.project(q).distance + self.b;
                if d + r >= self.span.map_or(f64::INFINITY, |s| s.reach) {
                    return 2.0;
                }
                let bend = self.a / (self.a * self.a + self.c * self.c);
                (turn(r, d) + bend * r / (1.0 - bend * (d + r))).min(2.0)
            }
            Kind::Spline => unreachable!("handled above"),
        }
    }

    /// How much of a change of the normal can be along `way`. The normal of a
    /// cylinder has no part along its axis.
    pub fn sways(&self, way: &P) -> f64 {
        match self.kind {
            Kind::Plane => 0.0,
            Kind::Cylinder => norm(&cross(&self.z, way)),
            _ => 1.0,
        }
    }

    /// Largest change within `r` of `c` of the difference between the normals of
    /// two surfaces, taken to face the same way. It is small for surfaces that
    /// nearly coincide, however much each of them bends.
    pub fn parting_change(&self, other: &Surface, c: &P, r: f64) -> f64 {
        let each = self.normal_change(c, r) + other.normal_change(c, r);
        // The normal of a round surface turns by `(1 - zz - nn) / rho` for its
        // axis `z`, if it has one, and its normal `n`.
        let round = |s: &Surface| {
            let w = sub(c, &s.origin);
            match s.kind {
                Kind::Cylinder => Some((dot(&w, &s.x).hypot(dot(&w, &s.y)), Some(s.z))),
                Kind::Sphere => Some((norm(&w), None)),
                _ => None,
            }
        };
        let (Some((ra, za)), Some((rb, zb))) = (round(self), round(other)) else {
            return each;
        };
        let tilt = match (za, zb) {
            // The axes may point either way.
            (Some(a), Some(b)) => dist(&a, &scale(&b, &dot(&a, &b).signum())),
            (None, None) => 0.0,
            _ => return each,
        };
        let least = ra.min(rb) - r;
        if least <= 0.0 {
            return each;
        }
        // The difference at `c` bounds that turn, which bounds how far the
        // difference can grow, which adds to the turn again.
        let here = dist(&self.project(c).normal, &other.project(c).normal);
        if here > 1.0 {
            // They bend away from each other.
            return each;
        }
        let rate = ((ra - rb).abs() + r * here) / (least * least) + 2.0 * (tilt + here) / least;
        let again = (r / least) * (r / least) + 2.0 * r / least;
        if again >= 1.0 {
            return each;
        }
        each.min(r * rate / (1.0 - again))
    }

    /// Period of `u`, when the surface closes on itself.
    pub fn period(&self) -> Option<f64> {
        match self.kind {
            Kind::Plane | Kind::Helix => None,
            Kind::Spline => self.net.as_ref()?.grid.closed[0].then_some(TAU),
            _ => Some(TAU),
        }
    }

    /// The `v` at which a ring meets its own axis, if its tube is no thinner than its
    /// hole. Such a ring runs from pole to pole like a ball. With a centre beyond
    /// the axis it is the part near the axis, else the part away from it.
    pub fn pole(&self) -> Option<f64> {
        self.meets_axis()
            .then(|| (-self.a / self.b).clamp(-1.0, 1.0).acos())
    }

    /// The direction on a ball that stands for a point of a surface from pole to
    /// pole. On a sphere it is the normal.
    pub(crate) fn on_globe(&self, p: &P) -> P {
        let Some(pole) = self.pole() else {
            return unit(&sub(p, &self.origin));
        };
        let q = self.project(p);
        let (sin, cos) = (q.v * FRAC_PI_2 / pole).sin_cos();
        let (su, cu) = q.u.sin_cos();
        let flat = along(&scale(&self.x, &(cos * cu)), cos * su, &self.y);
        along(&flat, sin, &self.z)
    }

    /// The coordinates that a direction stands for, on a surface with poles
    /// that is not a sphere.
    pub(crate) fn off_globe(&self, dir: &P, pole: f64) -> [f64; 2] {
        let [x, y, z] = [self.x, self.y, self.z].map(|w| dot(&w, dir));
        [y.atan2(x), z.atan2(x.hypot(y)) * pole / FRAC_PI_2]
    }

    /// How far around a line where two surfaces touch they meet nowhere else, if
    /// that is known without looking at how they bend.
    pub(crate) fn touches_once(&self, o: &Surface) -> Option<f64> {
        let round = self.kind == Kind::Cylinder && o.kind == Kind::Cylinder;
        // Two circles that touch have no other point in common.
        let along = round && norm(&cross(&self.z, &o.z)) < 1e-13;
        along.then(|| self.a.min(o.a))
    }

    /// Where integration in `v` starts, and the far end if `v` is bounded.
    pub fn v_range(&self) -> (f64, Option<f64>) {
        if let Some(pole) = self.pole() {
            return (-pole, Some(pole));
        }
        match self.kind {
            Kind::Sphere => (-FRAC_PI_2, Some(FRAC_PI_2)),
            Kind::Torus | Kind::Helix => (self.cut, Some(self.cut + TAU)),
            Kind::Spline if self.is_tube() => (self.cut, Some(self.cut + TAU)),
            Kind::Spline => {
                let all = self.breaks(1);
                (all[0], self.is_ball().then(|| all[all.len() - 1]))
            }
            _ => (0.0, None),
        }
    }

    /// The same surface with its poles, or the place where `v` starts over, moved
    /// away from curves on it that pass through these points.
    pub(crate) fn clear_of(&self, along: &[Sample]) -> Surface {
        let mut out = self.clone();
        if self.kind == Kind::Sphere {
            let near = |z: &P| {
                let beside = along.iter();
                let beside = beside.map(|s| dot(&unit(&sub(&s.p, &self.origin)), z).abs());
                beside.fold(0.0, f64::max)
            };
            // Evenly spread over half a ball.
            let ways = (0..60).map(|i| {
                let (h, turn) = ((i as f64 + 0.5) / 60.0, 2.4 * i as f64);
                let r = (1.0 - h * h).sqrt();
                [r * turn.cos(), r * turn.sin(), h]
            });
            out.z = ways
                .min_by(|a, b| near(a).total_cmp(&near(b)))
                .unwrap_or(self.z);
            let side = [0, 1, 2].map(|i| (out.z[i].abs() < 0.6) as u8 as f64);
            out.x = unit(&cross(&out.z, &side));
            out.y = cross(&out.z, &out.x);
        } else if self.is_tube() {
            // Curves may cross the start of `v`, but not run along it.
            let places: Vec<(f64, f64)> = along
                .iter()
                .map(|s| {
                    let q = self.project(&s.p);
                    let across = dot(&unit(&self.tangents(q.u, q.v).1), &s.tangent);
                    (q.v, across.abs())
                })
                .collect();
            let clear = |cut: &f64| {
                let room = places.iter().map(|(v, across)| {
                    let d = (v - cut).rem_euclid(TAU);
                    d.min(TAU - d) + across
                });
                room.fold(f64::INFINITY, f64::min)
            };
            let cuts = (0..24).map(|i| self.cut + TAU * i as f64 / 24.0);
            let best = cuts.max_by(|a, b| clear(a).total_cmp(&clear(b)));
            out.cut = best.unwrap_or(self.cut);
        }
        out
    }

    /// A `v` some way from this one, by `step` where `v` is a length, that stays clear
    /// of any point the surface runs to.
    pub(crate) fn inward(&self, v: f64, step: f64) -> f64 {
        match self.kind {
            Kind::Sphere | Kind::Torus | Kind::Helix => v - 0.1 * v.signum(),
            Kind::Cone => v + step * (v - self.tip().unwrap_or(0.0)).signum(),
            _ => v + step,
        }
    }

    /// Whether `v` returns to its start.
    pub fn is_tube(&self) -> bool {
        let closed = |n: &Net| n.grid.closed == [true; 2];
        self.net.as_ref().is_some_and(closed)
            || matches!(self.kind, Kind::Torus | Kind::Helix) && self.pole().is_none()
    }

    /// Whether this is a freeform surface that goes around from one point to another,
    /// as a ball does from pole to pole.
    pub(crate) fn is_ball(&self) -> bool {
        self.net
            .as_ref()
            .is_some_and(|n| n.grid.pinched == [true; 2])
    }

    /// Whether every line along `v` is straight.
    pub fn is_ruled(&self) -> bool {
        matches!(self.kind, Kind::Plane | Kind::Cylinder | Kind::Cone)
    }

    /// How much `u` changes from one side of a freeform surface to the other.
    pub(crate) fn u_width(&self) -> f64 {
        let all = self.breaks(0);
        all[all.len() - 1] - all[0]
    }

    /// `u` brought into one turn, if `u` repeats.
    pub fn u_turn(&self, u: f64) -> f64 {
        self.period().map_or(u, |p| u.rem_euclid(p))
    }

    /// The `u` over which to look for faces of a tube.
    pub fn u_ends(&self) -> (f64, f64) {
        self.span.map_or((0.0, TAU), |s| (s.lo, s.hi))
    }

    /// Points at which the surface has no normal, because it runs there from all sides.
    pub(crate) fn points(&self) -> Vec<P> {
        match self.freeform() {
            Some((_, tree)) => tree
                .ends()
                .filter(|e| e.normal.is_none())
                .map(|e| e.p)
                .collect(),
            None => self.ends(),
        }
    }

    /// Whether the surface runs to its axis at a point.
    pub(crate) fn is_point(&self, p: &P, within: f64) -> bool {
        self.points().iter().any(|q| dist(p, q) <= within)
    }

    /// How far the surface stays to one side of a plane through one of its `points` with
    /// this normal, as a share of the distance to that point. Not positive if it crosses
    /// the plane. It holds up to about `far` from the point.
    pub(crate) fn clearance(&self, point: &P, normal: &P, far: f64) -> f64 {
        if let Some((_, tree)) = self.freeform() {
            return tree.clearance(point, normal, far);
        }
        // How far the axis stays from lying in the plane, less how wide the tip opens.
        let (wide, bend) = match self.pole() {
            Some(pole) => (pole.sin(), far / self.b),
            None => (self.b.sin().abs(), 0.0),
        };
        dot(normal, &self.z).abs() - wide - bend
    }

    /// For one of its `points`: a point of the surface about `step` away from it. `turn`
    /// goes around the point.
    pub(crate) fn beside_point(&self, p: &P, turn: f64, step: f64) -> Option<P> {
        if let Some((_, tree)) = self.freeform() {
            let u = self.around(turn);
            let mut ends = tree.ends().filter(|e| e.normal.is_none());
            let end = ends.find(|e| dist(&e.p, p) < 1e-3 * step)?;
            let far = step / norm(&self.tangents(u, end.v).1);
            return Some(self.point(u, end.v + end.way * far));
        }
        let near = |v: f64| dist(&self.point(0.0, v), p) < 1e-3 * step;
        if let Some(pole) = self.pole() {
            let v = [-pole, pole].into_iter().find(|v| near(*v))?;
            return Some(self.point(turn, v - v.signum() * step / self.b));
        }
        let v = self.tip().filter(|v| near(*v))?;
        Some(self.point(turn, v + self.b.signum() * step))
    }

    /// For a point where the surface runs to its axis: the direction in which the
    /// surface leaves it at `u`.
    pub(crate) fn leaving(&self, p: &P, u: f64) -> Option<P> {
        let (v, way) = self.end_at(p)?;
        Some(scale(&unit(&self.tangents(self.around(u), v).1), &way))
    }

    /// How far the lines along which the surface leaves such a point turn within `r` of
    /// it, at most.
    pub(crate) fn sway(&self, p: &P, r: f64) -> f64 {
        if self.net.is_none() {
            return self.pole().map_or(0.0, |_| r / self.b);
        }
        let Some((v, way)) = self.end_at(p) else {
            return f64::INFINITY;
        };
        let mut most: f64 = 0.0;
        for k in 0..64 {
            let u = self.around(TAU * k as f64 / 64.0);
            let first = self.tangents(u, v).1;
            for part in [0.25, 0.5, 0.75, 1.0] {
                let there = self.tangents(u, v + way * part * r / norm(&first)).1;
                most = most.max(dist(&unit(&there), &unit(&first)));
            }
        }
        // It is only looked at in some places.
        2.0 * most
    }

    /// The `v` of such a point, and which way the surface lies from there.
    fn end_at(&self, p: &P) -> Option<(f64, f64)> {
        if let Some((_, tree)) = self.freeform() {
            let mut ends = tree.ends().filter(|e| e.normal.is_none());
            let near = 1e-6 * tree.bounds().diagonal();
            return ends.find(|e| dist(&e.p, p) < near).map(|e| (e.v, e.way));
        }
        let near = |v: &f64| dist(&self.point(0.0, *v), p) < 1e-6 * (self.a.abs() + self.b.abs());
        match self.pole() {
            Some(pole) => {
                let v = [-pole, pole].into_iter().find(near)?;
                Some((v, -v.signum()))
            }
            None => Some((self.tip().filter(near)?, self.b.signum())),
        }
    }

    /// The `u` that stands for this angle.
    fn around(&self, turn: f64) -> f64 {
        let Some((net, _)) = self.freeform() else {
            return turn;
        };
        let all = net.grid.breaks(0);
        let (a, b) = (all[0], all[all.len() - 1]);
        a + (b - a) * (turn / TAU).rem_euclid(1.0)
    }

    /// The `v` of the tip, if the surface runs to one point and ends there.
    pub fn tip(&self) -> Option<f64> {
        if let Some((_, tree)) = self.freeform() {
            let one = !self.is_ball();
            return tree.ends().next().filter(|_| one).map(|e| e.v);
        }
        let cone = self.kind == Kind::Cone && self.b != 0.0;
        cone.then(|| -self.a / self.b.sin())
    }

    /// Whether the surface meets its axis in points at which it has no normal.
    pub(crate) fn runs_to_tip(&self) -> bool {
        self.tip().is_some() || self.pole().is_some()
    }

    /// The `v` of the point to which the surface runs and where a face can have a corner.
    pub(crate) fn apex(&self) -> Option<f64> {
        self.tip().or(self.pole())
    }

    /// Whether a point is the tip, where every `u` is the same point.
    pub(crate) fn is_tip(&self, p: &P) -> bool {
        let size = match self.freeform() {
            Some((_, tree)) => tree.bounds().diagonal() + norm(p),
            None => self.a.abs() + norm(&self.origin),
        };
        self.runs_to_tip() && self.chart_scale(p) < 1e-9 * size
    }

    /// The ends of a freeform surface that are round there. Its coordinates turn around
    /// such a point like those of a ball around its poles.
    pub(crate) fn round_ends(&self) -> Vec<P> {
        let ends = self
            .freeform()
            .into_iter()
            .flat_map(|(_, tree)| tree.ends());
        ends.filter(|e| e.normal.is_some()).map(|e| e.p).collect()
    }

    /// Whether a point is a tip where the surface has no normal.
    pub(crate) fn is_sharp(&self, p: &P) -> bool {
        self.is_tip(p) && !self.points().is_empty()
    }

    /// Whether `v` starts at a point or line that a face can contain.
    pub fn has_base(&self) -> bool {
        match self.kind {
            Kind::Sphere | Kind::Torus | Kind::Helix => true,
            Kind::Cone => self.b > 0.0,
            Kind::Spline => {
                let grid = &self.net.as_ref().unwrap().grid;
                grid.closed[0] && (grid.closed[1] || grid.pinched[0])
            }
            _ => false,
        }
    }

    /// A point where `v` starts, for a surface with a base.
    pub fn base_point(&self) -> P {
        self.point(self.home, self.tip().unwrap_or(self.v_range().0))
    }

    /// A point that lies on a face where `v` starts in it. That is the base point,
    /// but where `v` also ends there, a point beside it.
    pub(crate) fn base_side(&self) -> P {
        match self.pole() {
            Some(pole) if PI - pole < 1e-3 => self.point(self.home, 1e-3 - pole),
            _ => self.base_point(),
        }
    }

    /// Parameters where the surface is not smooth to all orders.
    pub fn breaks(&self, k: usize) -> Vec<f64> {
        self.net.as_ref().map_or(vec![], |n| n.grid.breaks(k))
    }

    /// Of those between the ends, the ones where even low derivatives jump.
    pub fn kinks(&self, k: usize) -> Vec<f64> {
        let all = self.net.as_ref().map_or(vec![], |n| n.grid.kinks(k));
        let place = |t: f64| if k == 1 { self.past_cut(t) } else { t };
        let mut all: Vec<f64> = all.into_iter().map(|x| place(x.0)).collect();
        all.sort_by(f64::total_cmp);
        all
    }

    /// Lines between which the surface is easy to integrate: its kinks, and enough of the
    /// other knots that few lie between them.
    pub(crate) fn strips(&self, k: usize) -> Vec<f64> {
        const MOST: usize = 3;
        let kinks = self.kinks(k);
        let all = self.breaks(k);
        let (mut out, mut passed) = (kinks.clone(), 0);
        for t in all.iter().skip(1).rev().skip(1).rev() {
            let t = if k == 1 { self.past_cut(*t) } else { *t };
            passed += 1;
            if kinks.contains(&t) {
                passed = 0;
            } else if passed == MOST {
                out.push(t);
                passed = 0;
            }
        }
        out.sort_by(f64::total_cmp);
        out
    }

    /// How far a point can move along the surface before `v` changes by one, at least.
    /// Only a tube has this.
    pub(crate) fn girth(&self) -> f64 {
        self.freeform().map_or(self.b, |(_, tree)| tree.girth())
    }

    /// The unit normal at a parameter. At a tip it is the limit along `v`.
    pub(crate) fn upright(&self, u: f64, v: f64) -> P {
        match self.freeform() {
            Some((_, tree)) => tree.normal(u, v),
            None => self.framed_motion(u, v, false).n,
        }
    }

    /// A box around the whole surface, if it is freeform.
    pub fn extent(&self) -> Option<Bounds> {
        self.freeform().map(|(_, tree)| tree.bounds())
    }

    /// A box around what lies over these ranges of `u` and `v`.
    pub(crate) fn room_over(&self, rect: [(f64, f64); 2]) -> Bounds {
        if let Some((_, tree)) = self.freeform() {
            return tree.bounds_over(rect);
        }
        const PARTS: usize = 8;
        let step = rect.map(|(a, b)| (b - a) / PARTS as f64);
        // An arc leaves its chord by no more than this.
        let sag = |r: f64, turn: f64| r * (1.0 - (0.5 * turn).cos());
        let round = !matches!(self.kind, Kind::Plane | Kind::Cylinder | Kind::Cone);
        let mut out = Bounds::empty();
        for i in 0..=PARTS {
            for j in 0..=PARTS {
                let [u, v] = [(0, i), (1, j)].map(|(k, n)| rect[k].0 + n as f64 * step[k]);
                let p = self.point(u, v);
                let w = sub(&p, &self.origin);
                let rho = dot(&w, &self.x).hypot(dot(&w, &self.y));
                let tube = if self.kind == Kind::Sphere {
                    self.a
                } else {
                    self.b
                };
                let more = if round { sag(tube, step[1]) } else { 0.0 };
                let bulge = if self.kind == Kind::Plane {
                    0.0
                } else {
                    sag(rho + more, step[0])
                };
                out.include(&p, bulge + more);
            }
        }
        out
    }

    /// Gauss points that integrate this surface's moments in `v`.
    pub fn v_order(&self) -> usize {
        match self.kind {
            Kind::Sphere => 24,
            Kind::Torus | Kind::Helix => 24,
            // Straight lines of one length, along which all is a cubic at most.
            _ if self.run().is_some() => 2,
            Kind::Plane => 2,
            Kind::Spline => 10,
            _ => 4,
        }
    }

    /// Distance over which `(u, v)` stays well behaved near `q`. It shrinks to
    /// zero where the coordinates have a pole.
    pub fn chart_scale(&self, q: &P) -> f64 {
        if let Some((_, tree)) = self.freeform() {
            return tree
                .ends()
                .map(|e| dist(&e.p, q))
                .fold(f64::INFINITY, f64::min);
        }
        if self.kind == Kind::Plane {
            return f64::INFINITY;
        }
        let w = sub(q, &self.origin);
        let rho = dot(&w, &self.x).hypot(dot(&w, &self.y));
        match self.kind {
            Kind::Torus | Kind::Helix => rho.min(self.b),
            _ => rho,
        }
    }

    /// `u_delta` for `v`, which only a tube repeats.
    pub fn v_delta(&self, a: f64, b: f64) -> f64 {
        if self.is_tube() {
            (a - b) - TAU * ((a - b) / TAU).round()
        } else {
            a - b
        }
    }

    /// Difference of two `u` values, taken the short way round.
    pub fn u_delta(&self, a: f64, b: f64) -> f64 {
        match self.period() {
            Some(t) => (a - b) - t * ((a - b) / t).round(),
            None => a - b,
        }
    }

    pub fn tangents(&self, u: f64, v: f64) -> (P, P) {
        if let Some((_, tree)) = self.freeform() {
            return tree.tangents(u, v);
        }
        let [a, b, c] = [self.a, self.b, self.c].map(Jet::<f64, 2>::cst);
        let p = shape(
            self.kind,
            [&a, &b, &c],
            Jet::variable(u, 0),
            Jet::variable(v, 1),
        );
        let col = |k: usize| -> P {
            std::array::from_fn(|m| {
                self.x[m] * p[0].d[k] + self.y[m] * p[1].d[k] + self.z[m] * p[2].d[k]
            })
        };
        (col(0), col(1))
    }

    /// `motion` of a surface whose parameters stay as they are.
    pub(crate) fn still(&self, u: f64, v: f64) -> Motion {
        let (p, su, sv) = match self.freeform() {
            Some((_, tree)) => tree.point(u, v),
            None => {
                let (su, sv) = self.tangents(u, v);
                (self.point(u, v), su, sv)
            }
        };
        let rates = Vec::new();
        Motion { p, su, sv, rates }
    }

    /// Visit the position derivatives in the same order as `motion`. Measuring
    /// normal speed needs neither the tangents nor their mixed derivatives.
    pub(crate) fn position_rates(&self, u: f64, v: f64, mut visit: impl FnMut(usize, P)) {
        if let Some((net, _)) = self.freeform() {
            for (i, [w, _, _]) in net.grid.weights(u, v) {
                for k in 0..3 {
                    visit(3 * i + k, axis(k, w));
                }
            }
            return;
        }
        type J = Jet<f64, 3>;
        let [a, b, c] = [
            J::variable(self.a, 0),
            J::variable(self.b, 1),
            J::variable(self.c, 2),
        ];
        let p = shape(self.kind, [&a, &b, &c], J::cst(u), J::cst(v));
        for k in 0..3 {
            visit(k, axis(k, 1.0));
        }
        for (i, component) in p.iter().enumerate() {
            for k in 0..3 {
                visit(3 * (i + 1) + k, axis(k, component.v));
            }
        }
        for k in 0..3 {
            visit(12 + k, self.in_frame(p.map(|x| x.d[k])));
        }
    }

    fn in_frame(&self, [i, j, k]: P) -> P {
        std::array::from_fn(|m| self.x[m] * i + self.y[m] * j + self.z[m] * k)
    }

    pub fn motion(&self, u: f64, v: f64) -> Motion {
        if let Some((n, _)) = self.freeform() {
            let mut out = Motion {
                p: [0.0; 3],
                su: [0.0; 3],
                sv: [0.0; 3],
                rates: Vec::new(),
            };
            let weights = n.grid.weights(u, v);
            out.rates.reserve_exact(3 * weights.len());
            for (i, [w, wu, wv]) in weights {
                let pole = &n.poles[i];
                out.p = along(&out.p, w, pole);
                out.su = along(&out.su, wu, pole);
                out.sv = along(&out.sv, wv, pole);
                for k in 0..3 {
                    out.rates.push(Rate {
                        param: 3 * i + k,
                        p: axis(k, w),
                        su: axis(k, wu),
                        sv: axis(k, wv),
                    });
                }
            }
            return out;
        }
        self.frame_motion(u, v, 0..FRAME)
    }

    /// Motion of a framed surface for a subset of its parameters.
    pub(crate) fn frame_motion(
        &self,
        u: f64,
        v: f64,
        params: impl ExactSizeIterator<Item = usize>,
    ) -> Motion {
        debug_assert!(self.net.is_none());
        type Inner = Jet<f64, 3>;
        let size = [(self.a, 0), (self.b, 1), (self.c, 2)];
        let [a, b, c] = size.map(|(x, k)| Jet::<Inner, 2>::from_inner(Inner::variable(x, k)));
        let p = shape(
            self.kind,
            [&a, &b, &c],
            Jet::variable(Inner::cst(u), 0),
            Jet::variable(Inner::cst(v), 1),
        );
        let turned = |f: &dyn Fn(usize) -> f64| self.in_frame([f(0), f(1), f(2)]);
        let mut rates = Vec::with_capacity(params.len());
        for k in params {
            // The position is linear in the origin and in each axis.
            let [p, su, sv] = match k {
                0..=2 => [axis(k, 1.0), [0.0; 3], [0.0; 3]],
                3..=11 => {
                    let p = &p[k / 3 - 1];
                    [p.v.v, p.d[0].v, p.d[1].v].map(|w| axis(k % 3, w))
                }
                _ => [
                    turned(&|i| p[i].v.d[k - 12]),
                    turned(&|i| p[i].d[0].d[k - 12]),
                    turned(&|i| p[i].d[1].d[k - 12]),
                ],
            };
            rates.push(Rate {
                param: k,
                p,
                su,
                sv,
            });
        }
        Motion {
            p: add(&self.origin, &turned(&|i| p[i].v.v)),
            su: turned(&|i| p[i].d[0].v),
            sv: turned(&|i| p[i].d[1].v),
            rates,
        }
    }
}

fn axis(k: usize, w: f64) -> P {
    std::array::from_fn(|m| if m == k { w } else { 0.0 })
}

/// How a unit normal changes with position and with each surface parameter.
pub(crate) struct NormalMotion {
    pub n: P,
    pub nu: P,
    pub nv: P,
    pub rates: Vec<(usize, P)>,
}

impl Surface<f64> {
    /// The unit normal at a parameter and its derivatives.
    pub(crate) fn normal_motion(&self, u: f64, v: f64) -> NormalMotion {
        self.normal_derivatives(u, v, true)
    }

    /// The normal and its derivatives along the surface, without parameter rates.
    pub(crate) fn normal_field(&self, u: f64, v: f64) -> NormalMotion {
        self.normal_derivatives(u, v, false)
    }

    fn normal_derivatives(&self, u: f64, v: f64, parameters: bool) -> NormalMotion {
        let zero = [0.0; 3];
        if let Some((net, tree)) = self.freeform() {
            if let Some(end) = tree.ends().find(|e| e.v == v) {
                return self.tip_motion(u, end.way, parameters);
            }
            let weights = net.grid.weights2(u, v);
            let mut s = [zero; 6];
            for (i, w) in &weights {
                for (s, w) in s.iter_mut().zip(w) {
                    *s = along(s, *w, &net.poles[*i]);
                }
            }
            let [_, su, sv, suu, suv, svv] = s;
            let big = cross(&su, &sv);
            let size = norm(&big);
            let n = scale(&big, &(1.0 / size));
            let turn = |du: &P, dv: &P| {
                let d = add(&cross(du, &sv), &cross(&su, dv));
                scale(&along(&d, -dot(&n, &d), &n), &(1.0 / size))
            };
            let mut rates = Vec::new();
            if parameters {
                for (i, w) in &weights {
                    for k in 0..3 {
                        rates.push((3 * i + k, turn(&axis(k, w[1]), &axis(k, w[2]))));
                    }
                }
            }
            return NormalMotion {
                n,
                nu: turn(&suu, &suv),
                nv: turn(&suv, &svv),
                rates,
            };
        }
        self.framed_motion(u, v, parameters)
    }

    /// `normal_motion` where a freeform surface runs to a point, for the `v` that lies in
    /// the direction `way` from there. The tangent along `u` is zero, and the
    /// normal follows from how it starts to grow.
    fn tip_motion(&self, u: f64, way: f64, parameters: bool) -> NormalMotion {
        let (net, tree) = self
            .freeform()
            .expect("only a freeform surface has such an end");
        let v = tree.ends().find(|e| e.way == way).unwrap().v;
        let weights = net.grid.weights2(u, v);
        let sum = |k: usize| {
            weights
                .iter()
                .fold([0.0; 3], |s, (i, w)| along(&s, w[k], &net.poles[*i]))
        };
        // The tangents along `v` and, for each step in `v`, along `u`.
        let (sv, grows) = (sum(2), scale(&sum(4), &way));
        let big = cross(&grows, &sv);
        let size = norm(&big);
        let n = scale(&big, &(1.0 / size));
        let turn = |du: &P, dv: &P| {
            let d = add(&cross(du, &sv), &cross(&grows, dv));
            scale(&along(&d, -dot(&n, &d), &n), &(1.0 / size))
        };
        let rates = if parameters {
            (weights.iter())
                .flat_map(|(i, w)| (0..3).map(move |k| (3 * i + k, k, *w)))
                .map(|(p, k, w)| (p, turn(&axis(k, way * w[4]), &axis(k, w[2]))))
                .collect()
        } else {
            Vec::new()
        };
        // It changes along the surface as it does a little further on.
        let all = net.grid.breaks(1);
        let beside = self.normal_field(u, v + way * 1e-6 * (all[all.len() - 1] - all[0]));
        NormalMotion {
            n,
            nu: beside.nu,
            nv: beside.nv,
            rates,
        }
    }

    fn framed_motion(&self, u: f64, v: f64, parameters: bool) -> NormalMotion {
        let (su, cu) = u.sin_cos();
        // Components along x, y and z, then their rates in u, v and b.
        let zero3 = [0.0; 3];
        let mut bends = vec![];
        let [c, du, dv, db] = match self.kind {
            Kind::Helix => {
                type J = Jet<f64, 4>;
                let at = [u, v, self.a, self.c];
                let mut i = 0;
                let [u, v, a, c] = at.map(|x| {
                    i += 1;
                    J::variable(x, i - 1)
                });
                let ((su, cu), (sv, cv)) = (u.sin_cos(), v.sin_cos());
                let side = sv / (a * a + c * c).sqrt();
                let n = [cu * cv + su * side * c, su * cv - cu * side * c, side * a];
                let rate = |k: usize| -> P { n.map(|x| x.d[k]) };
                if parameters {
                    bends = vec![(12, rate(2)), (14, rate(3))];
                }
                [n.map(|x| x.v), rate(0), rate(1), zero3]
            }
            Kind::Plane => [[0.0, 0.0, 1.0], zero3, zero3, zero3],
            Kind::Cylinder => [[cu, su, 0.0], [-su, cu, 0.0], zero3, zero3],
            Kind::Cone => {
                let (sb, cb) = self.b.sin_cos();
                [
                    [cu * cb, su * cb, -sb],
                    [-su * cb, cu * cb, 0.0],
                    zero3,
                    [-cu * sb, -su * sb, -cb],
                ]
            }
            // A tube has the normal of a ball at the same angles.
            Kind::Sphere | Kind::Torus => {
                let (sv, cv) = v.sin_cos();
                [
                    [cu * cv, su * cv, sv],
                    [-su * cv, cu * cv, 0.0],
                    [-cu * sv, -su * sv, cv],
                    zero3,
                ]
            }
            Kind::Spline => unreachable!("handled above"),
        };
        let mix = |c: &P| -> P {
            std::array::from_fn(|m| c[0] * self.x[m] + c[1] * self.y[m] + c[2] * self.z[m])
        };
        let mut rates = Vec::new();
        if parameters {
            for (i, w) in c.iter().enumerate() {
                rates.extend((0..3).map(|k| (3 * (i + 1) + k, axis(k, *w))));
            }
            rates.push((13, mix(&db)));
            rates.extend(bends.iter().map(|(k, d)| (*k, mix(d))));
        }
        NormalMotion {
            n: mix(&c),
            nu: mix(&du),
            nv: mix(&dv),
            rates,
        }
    }
}

impl Motion {
    pub fn area_vector(&self) -> P {
        cross(&self.su, &self.sv)
    }
}

impl<const N: usize> Jet<Jet<f64, N>, 2> {
    fn from_inner(v: Jet<f64, N>) -> Self {
        Jet {
            v,
            d: [Jet::cst(0.0); 2],
        }
    }
}

#[test]
fn partial_motion_matches_full_motion() {
    let frame = [
        2.0, -1.0, 0.5, 0.6, 0.8, 0.0, -0.8, 0.6, 0.0, 0.0, 0.0, 1.0, 2.0, 0.4, 0.3,
    ];
    let kinds = [
        Kind::Plane,
        Kind::Cylinder,
        Kind::Cone,
        Kind::Sphere,
        Kind::Torus,
        Kind::Helix,
    ];
    let grid = Grid::uniform([1, 1], [2, 2]);
    let poles = vec![[0., 0., 0.], [1., 0., 0.], [0., 1., 0.], [1., 1., 0.2]];
    let spline = Surface::spline(Arc::new(grid), poles).value();
    let framed = kinds.map(|kind| Surface::from_frame(kind, frame));
    let bits = |p: P| p.map(f64::to_bits);
    for s in framed.iter().chain([&spline]) {
        for (u, v) in [(0., 0.), (0.37, 0.61), (1., 1.)] {
            let full = s.motion(u, v);
            let expected: Vec<_> = full.rates.iter().map(|r| (r.param, bits(r.p))).collect();
            let mut found = Vec::new();
            s.position_rates(u, v, |i, p| found.push((i, bits(p))));
            assert_eq!(found, expected, "{:?} at ({u}, {v})", s.kind);
            let all = s.normal_motion(u, v);
            let field = s.normal_field(u, v);
            assert!(field.rates.is_empty());
            assert_eq!(
                [field.n, field.nu, field.nv].map(bits),
                [all.n, all.nu, all.nv].map(bits)
            );
            if s.net.is_none() {
                let subset = s.frame_motion(u, v, [1, 7, 12, 14].into_iter());
                for r in subset.rates {
                    let other = &full.rates[r.param];
                    assert_eq!(
                        [r.p, r.su, r.sv].map(bits),
                        [other.p, other.su, other.sv].map(bits)
                    );
                }
            }
        }
    }
}
