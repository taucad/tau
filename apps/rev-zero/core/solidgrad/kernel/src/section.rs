//! Where a plane cuts a solid.

use crate::boolean::{boolean, Op};
use crate::error::{Error, Result};
use crate::measure::{gauss, Quantity};
use crate::scalar::Var;
use crate::sketch::{extrude, polygon, Frame};
use crate::solid::{Coedge, Place, Solid, Tolerance};
use crate::surface::Kind;
use crate::vec3::{add, along, cross, dot, norm, scale, sub, unit, P, V3};

/// The flat area in which a plane cuts a solid.
#[derive(Clone, Debug)]
pub struct Section {
    /// A point of the plane, two unit directions along it, and its normal.
    pub origin: P,
    pub x: P,
    pub y: P,
    pub normal: P,
    pub area: Quantity,
    /// In the solid's own coordinates. Not a number if nothing is cut.
    pub centroid: [Quantity; 3],
    /// Integrals of `xx`, `yy` and `xy` about the centroid, along `x` and `y`.
    pub spread: [Quantity; 3],
    /// Closed lines around the area, without their first point again at the end.
    /// Seen against the normal, the area lies to their left.
    pub loops: Vec<Vec<P>>,
}

/// What is integrated: `1`, `x`, `y`, `xx`, `yy` and `xy`.
const PARTS: usize = 6;
type Row = [f64; PARTS];

const NAME: &str = "section";

fn plain(p: &V3<Var>) -> P {
    p.clone().map(|v| v.v)
}
fn rate(p: &V3<Var>, k: usize) -> P {
    std::array::from_fn(|i| p[i].d.get(k).copied().unwrap_or(0.0))
}

/// Sums around the boundary, with the rates of each for every parameter.
struct Sums {
    value: Row,
    rates: Vec<Row>,
    /// Parameters without a rate.
    lost: Vec<bool>,
}

impl Solid {
    /// Cut the solid by the plane of a frame. Curves in the outline are divided
    /// into pieces that turn by at most a full turn over `segments`.
    ///
    /// A plane on which a face of the solid lies is refused, because the area
    /// jumps there.
    pub fn section(&self, plane: &Frame, segments: usize) -> Result<Section> {
        let mut frame = plane.square()?;
        let normal = cross(&frame.x, &frame.y);
        let (origin, z) = (plain(&frame.origin), plain(&normal));
        let size = self.bounds.diagonal();
        let tol = Tolerance::for_size(size);
        for f in &self.faces {
            let s = &self.surfaces[f.surface].shape;
            let level = s.kind == Kind::Plane && norm(&cross(&s.z, &z)) < 1e-9;
            if level && dot(&sub(&s.origin, &origin), &z).abs() < tol.clear {
                let what = "a section cannot lie on a face of the solid";
                return Err(Error::Touching { what, at: s.origin });
            }
        }
        let count = [&frame.origin, &frame.x, &frame.y]
            .iter()
            .flat_map(|v| v.iter().map(|x| x.d.len()))
            .fold(self.parameters(), usize::max);
        let mut sums = Sums {
            value: [0.0; PARTS],
            rates: vec![[0.0; PARTS]; count],
            lost: vec![false; count],
        };
        self.kinks
            .iter()
            .for_each(|k| sums.lost[k.parameter] = true);
        // The centre of the solid, seen along the normal, is the middle of the block
        // below the plane. It is given in fixed coordinates of the plane.
        let away = sub(&self.bounds.center(), &origin);
        let height = dot(&away, &z);
        let mut middle = [0.0; 2];
        let mut loops = Vec::new();
        if height.abs() < 0.5 * size {
            middle = [dot(&away, &plain(&frame.x)), dot(&away, &plain(&frame.y))];
            let half = 0.6 * size;
            let corners = [(-1.0, -1.0), (1.0, -1.0), (1.0, 1.0), (-1.0, 1.0)];
            let corner = |(i, j): (f64, f64)| [Var::from(i * half), Var::from(j * half)];
            // Measure from the middle, so that numbers stay small.
            let [a, b] = middle.map(Var::from);
            let by = add(&scale(&frame.x, &a), &scale(&frame.y, &b));
            frame.origin = add(&frame.origin, &by);
            let deep = scale(&normal, &Var::from(-(height + half)));
            let block = extrude(NAME, &frame, &[polygon(&corners.map(corner))], &deep)?;
            let below = boolean(self, &block, Op::Intersection)?;
            loops = below.cut_at(self, &frame, &mut sums, segments)?;
        }
        let axes = [&frame.x, &frame.y];
        let v = sums.value;
        let (cx, cy) = (v[1] / v[0], v[2] / v[0]);
        let grown = |k: usize| -> [f64; PARTS] {
            let r = sums.rates[k];
            // Rates of the middle, then of the integrals about it.
            let (mx, my) = ((r[1] - cx * r[0]) / v[0], (r[2] - cy * r[0]) / v[0]);
            [
                r[0],
                mx,
                my,
                r[3] - cx * cx * r[0] - 2.0 * v[1] * mx,
                r[4] - cy * cy * r[0] - 2.0 * v[2] * my,
                r[5] - cx * cy * r[0] - v[2] * mx - v[1] * my,
            ]
        };
        let grown: Vec<Row> = (0..count).map(grown).collect();
        let quantity = |value: f64, rate: &dyn Fn(usize) -> f64| {
            let known = |k: usize| {
                let r = rate(k);
                (!sums.lost[k] && r.is_finite()).then_some(r)
            };
            Quantity::new(value, (0..count).map(known).collect())
        };
        let start = plain(&frame.origin);
        let [x, y] = axes.map(plain);
        let centre = along(&along(&start, cx, &x), cy, &y);
        let drift = |k: usize| -> P {
            let mut p = rate(&frame.origin, k);
            for (axis, c, g) in [(axes[0], cx, grown[k][1]), (axes[1], cy, grown[k][2])] {
                p = along(&along(&p, c, &rate(axis, k)), g, &plain(axis));
            }
            p
        };
        let drift: Vec<P> = (0..count).map(drift).collect();
        let about = [v[3] - cx * v[1], v[4] - cy * v[2], v[5] - cx * v[2]];
        // Nothing has no middle, but its area and spread are zero.
        let empty = loops.is_empty();
        let spread = |i: usize| if empty { 0.0 } else { about[i] };
        let spread_rate = |k: usize, i: usize| if empty { 0.0 } else { grown[k][3 + i] };
        Ok(Section {
            origin: along(&along(&start, -middle[0], &x), -middle[1], &y),
            x,
            y,
            normal: z,
            area: quantity(v[0], &|k| sums.rates[k][0]),
            centroid: [0, 1, 2].map(|i| quantity(centre[i], &|k| drift[k][i])),
            spread: [0, 1, 2].map(|i| quantity(spread(i), &|k| spread_rate(k, i))),
            loops,
        })
    }

    /// Add up the faces of this part of `whole` that lie in the plane of a frame,
    /// and return the lines around them.
    fn cut_at(
        &self,
        whole: &Solid,
        frame: &Frame,
        sums: &mut Sums,
        segments: usize,
    ) -> Result<Vec<Vec<P>>> {
        let count = sums.lost.len();
        let tol = Tolerance::for_size(self.bounds.diagonal());
        let [origin, x, y] = [&frame.origin, &frame.x, &frame.y].map(plain);
        let z = cross(&x, &y);
        let moving: Vec<[P; 3]> = (0..count)
            .map(|k| [&frame.origin, &frame.x, &frame.y].map(|v| rate(v, k)))
            .collect();
        let rule = gauss(8);
        let mut loops = Vec::new();
        let lid = |f: &&crate::solid::Face| {
            let s = &self.surfaces[f.surface];
            let level = s.shape.kind == Kind::Plane && f.sense * dot(&s.shape.z, &z) > 0.5;
            level && dot(&sub(&s.shape.origin, &origin), &z).abs() < tol.clear
        };
        for f in self.faces.iter().filter(lid) {
            for c in f.loops.iter().flatten() {
                let e = &self.edges[c.edge];
                let way = if c.forward { 1.0 } else { -1.0 };
                let wall = match e.between {
                    [a, b] if a == f.surface => b,
                    [a, _] => a,
                };
                let mid = self.sample(e, 0.5 * (e.range.0 + e.range.1))?;
                // Along an edge of the solid, its faces to both sides of the plane
                // move the line at different rates.
                let split = matches!(whole.locate(&mid.p, tol)?, Place::Edge(_));
                for w in self.spans_on(e, &self.surfaces[wall].shape)?.windows(2) {
                    let (t, half) = (0.5 * (w[0] + w[1]), 0.5 * (w[1] - w[0]));
                    for &(node, weight) in &rule {
                        let at = self.sample(e, t + half * node)?;
                        let ds = weight * half * at.speed;
                        let away = sub(&at.p, &origin);
                        let (u, v) = (dot(&away, &x), dot(&away, &y));
                        let out = cross(&scale(&at.tangent, &way), &z);
                        // Green's theorem, along `x`.
                        let dv = dot(&out, &x) * ds;
                        let half_square = u * u / 2.0;
                        let strips = [
                            u,
                            half_square,
                            u * v,
                            half_square * u * 2.0 / 3.0,
                            u * v * v,
                            half_square * v,
                        ];
                        for (sum, s) in sums.value.iter_mut().zip(strips) {
                            *sum += s * dv;
                        }
                        // How fast the wall moves out within the plane.
                        let (n, moved) = self.normal_rate_in(wall, &at.p, count);
                        let level = dot(&n, &out);
                        for k in 0..count {
                            let [o, dx, dy] = &moving[k];
                            let own = along(&along(o, u, dx), v, dy);
                            let gap = moved[k] - dot(&n, &own);
                            if split || level.abs() < 1e-6 {
                                sums.lost[k] |= gap.abs() > 1e-12 * (1.0 + moved[k].abs());
                                continue;
                            }
                            let swept = gap / level * ds;
                            let row = [1.0, u, v, u * u, v * v, u * v];
                            for (sum, s) in sums.rates[k].iter_mut().zip(row) {
                                *sum += s * swept;
                            }
                        }
                    }
                }
            }
            for ring in &f.loops {
                loops.push(self.line_around(ring, segments)?);
            }
        }
        Ok(loops)
    }

    /// Points along a loop.
    fn line_around(&self, ring: &[Coedge], segments: usize) -> Result<Vec<P>> {
        let turn = std::f64::consts::TAU / segments.max(3) as f64;
        let mut out = Vec::new();
        for c in ring {
            let e = &self.edges[c.edge];
            let mut line = Vec::new();
            for w in Solid::spans(e).windows(2) {
                let [a, b] = [w[0], w[1]].map(|t| self.sample(e, t));
                let (a, b) = (a?, b?);
                let mid = self.sample(e, 0.5 * (w[0] + w[1]))?;
                let angle = |p: &P, q: &P| norm(&cross(&unit(p), &unit(q))).atan2(dot(p, q));
                let bend = angle(&a.tangent, &mid.tangent) + angle(&mid.tangent, &b.tangent);
                let parts = (bend / turn - 1e-9).ceil().max(1.0) as usize;
                for i in 0..parts {
                    let t = w[0] + (w[1] - w[0]) * i as f64 / parts as f64;
                    line.push((self.sample(e, t)?, bend < 1e-9));
                }
            }
            let end = self.sample(e, e.range.1)?;
            // A straight stretch needs no points on the way.
            let mut kept: Vec<P> = Vec::new();
            for (i, (s, straight)) in line.iter().enumerate() {
                let before = i > 0 && line[i - 1].1;
                if !(before && *straight) {
                    kept.push(s.p);
                }
            }
            kept.push(end.p);
            if !c.forward {
                kept.reverse();
            }
            kept.pop();
            out.extend(kept);
        }
        Ok(out)
    }
}
