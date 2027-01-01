//! Volume, area and moments, with exact shape derivatives.
//!
//! Integrals over a face become integrals along its edges. The reverse pass
//! gathers one adjoint per surface parameter and applies the construction
//! derivatives once at the end.

use crate::error::{Error, Result};
use crate::fit;
use crate::scalar::Var;
use crate::solid::{Solid, SurfaceRecord};
use crate::surface::{u_rate, Motion, Surface};
use crate::vec3::{add, along, cross, dot, norm, scale, sub, P};
use std::f64::consts::TAU;

/// Volume, area, the first moments, then the second moments by `PAIRS`.
pub(crate) const OUTPUTS: usize = 11;
pub(crate) const PAIRS: [[usize; 2]; 6] = [[0, 0], [1, 1], [2, 2], [0, 1], [0, 2], [1, 2]];
pub(crate) type Row = [f64; OUTPUTS];
/// The largest gap between faces, as a share of their area, that can come from
/// rounding and integration.
const OPEN: f64 = 1e-7;

#[derive(Clone, Debug, PartialEq)]
pub struct Quantity {
    pub value: f64,
    /// Derivative for each design parameter. `None` where it does not exist,
    /// because growing and shrinking the parameter give different rates.
    pub gradient: Vec<Option<f64>>,
    /// The rate while each parameter shrinks, and the rate while it grows. Both
    /// are the derivative where that exists. `None` where even this rate does
    /// not exist, as when a gap opens and area jumps, or is not known.
    pub sides: Vec<[Option<f64>; 2]>,
}

impl Quantity {
    pub(crate) fn new(value: f64, gradient: Vec<Option<f64>>) -> Self {
        Quantity {
            value,
            sides: gradient.iter().map(|g| [*g; 2]).collect(),
            gradient,
        }
    }

    /// Take over both rates of a parameter, and the derivative if they agree
    /// within `least` or rounding.
    fn learn(&mut self, k: usize, sides: [Option<f64>; 2], least: f64) {
        self.sides[k] = [0, 1].map(|i| sides[i].or(self.gradient[k]));
        if let ([Some(a), Some(b)], None) = (sides, self.gradient[k]) {
            if (a - b).abs() <= 1e-10 * (a.abs() + b.abs()) + least {
                self.gradient[k] = Some(0.5 * (a + b));
                self.sides[k] = [self.gradient[k]; 2];
            }
        }
    }
}

#[derive(Clone, Debug, PartialEq)]
pub struct Measure {
    pub volume: Quantity,
    pub area: Quantity,
    pub centroid: [Quantity; 3],
    /// Integrals of `xx`, `yy`, `zz`, `xy`, `xz` and `yz` about the centroid.
    pub spread: [Quantity; 6],
}

impl Measure {
    /// The same quantities for the solid somewhere else.
    pub fn shifted(mut self, by: &[Var; 3]) -> Measure {
        for (c, x) in self.centroid.iter_mut().zip(by) {
            c.value += x.v;
            let count = c.gradient.len().max(x.d.len());
            c.gradient.resize(count, Some(0.0));
            c.sides.resize(count, [Some(0.0); 2]);
            for (g, d) in c.gradient.iter_mut().zip(&x.d) {
                *g = g.map(|g| g + d);
            }
            for (s, d) in c.sides.iter_mut().zip(&x.d) {
                *s = s.map(|g| g.map(|g| g + d));
            }
        }
        self
    }
}

/// Gauss-Legendre nodes and weights on `[-1, 1]`.
pub(crate) fn gauss(n: usize) -> Vec<(f64, f64)> {
    // Orders through 24 cover the integration rules used by the kernel.
    // A spline can request an arbitrary degree, so keep the cache bounded.
    use std::sync::OnceLock;
    type Rule = OnceLock<Vec<(f64, f64)>>;
    static RULES: [Rule; 25] = [const { OnceLock::new() }; 25];
    match RULES.get(n) {
        Some(slot) => slot.get_or_init(|| make_rule(n)).clone(),
        None => make_rule(n),
    }
}

fn make_rule(n: usize) -> Vec<(f64, f64)> {
    (0..n)
        .map(|i| {
            let mut x = (std::f64::consts::PI * (i as f64 + 0.75) / (n as f64 + 0.5)).cos();
            let mut slope = 1.0;
            for _ in 0..50 {
                let (mut p, mut q) = (1.0, 0.0);
                for k in 0..n {
                    let k = k as f64;
                    (p, q) = (((2.0 * k + 1.0) * x * p - k * q) / (k + 1.0), p);
                }
                slope = n as f64 * (x * p - q) / (x * x - 1.0);
                let step = p / slope;
                x -= step;
                if step.abs() < 1e-16 {
                    break;
                }
            }
            (x, 2.0 / ((1.0 - x * x) * slope * slope))
        })
        .collect()
}

/// Weights that turn values at Gauss points into the derivative at each.
pub(crate) fn slopes(rule: &[(f64, f64)]) -> Vec<Vec<f64>> {
    let x: Vec<f64> = rule.iter().map(|r| r.0).collect();
    let n = x.len();
    let bary = |i: usize| -> f64 { (0..n).filter(|&k| k != i).map(|k| x[i] - x[k]).product() };
    let products: Vec<_> = (0..n).map(bary).collect();
    let mut out = vec![vec![0.0; n]; n];
    for i in 0..n {
        for j in (0..n).filter(|&j| j != i) {
            out[i][j] = products[i] / products[j] / (x[i] - x[j]);
            out[i][i] -= out[i][j];
        }
    }
    out
}

/// A sum that keeps the rounding error of each addition.
#[derive(Clone, Copy, Default)]
struct Total {
    sum: f64,
    lost: f64,
}

impl Total {
    fn add(&mut self, x: f64) {
        let sum = self.sum + x;
        let kept = sum - self.sum;
        self.lost += (self.sum - (sum - kept)) + (x - kept);
        self.sum = sum;
    }
}

/// The way from `a` to `b`, stopping at every break between them.
pub(crate) fn strip(breaks: &[f64], a: f64, b: f64) -> Vec<f64> {
    let (lo, hi) = (a.min(b), a.max(b));
    let mut out = vec![lo];
    out.extend(breaks.iter().filter(|x| **x > lo && **x < hi));
    out.push(hi);
    if b < a {
        out.reverse();
    }
    out
}

/// Surface parameters whose adjoints may be read after integration.
enum Parameters {
    Fixed,
    Frame(Vec<usize>),
    All,
}

pub(crate) struct Sums {
    /// Moments are taken about this fixed point, near the solid, so that they
    /// lose no digits when the solid is far from the origin.
    pub center: P,
    value: [Total; OUTPUTS],
    /// The sum of the outward area vectors, which is zero for closed faces.
    open: [Total; 3],
    /// Which surfaces move with a design parameter. The others need no adjoint.
    moves: Vec<Parameters>,
    /// Per surface, per surface parameter. Area gained as edges slide is apart.
    pub adjoint: Vec<Vec<Row>>,
    /// Area gained as each edge slides, per parameter of its two surfaces.
    pub slides: Vec<[Vec<f64>; 2]>,
    /// The area of each face.
    pub areas: Vec<f64>,
    /// The centroid of each face, from `center`.
    pub middles: Vec<P>,
    /// The first moments of the area so far.
    lever: P,
}

impl Sums {
    /// Add `weight` times the integral over a part of the surface.
    fn add_part(
        &mut self,
        face: usize,
        s: &Surface,
        sense: f64,
        part: [(f64, f64); 2],
        weight: f64,
    ) {
        let turn = s.period().unwrap_or(f64::INFINITY);
        let [us, vs] = [0, 1].map(|k| {
            let (a, b) = part[k];
            let mut lines = s.strips(k);
            // A part can go on past the place where `u` starts again.
            let again: Vec<f64> = lines.iter().map(|t| t + turn).collect();
            lines.extend(again.into_iter().filter(|_| k == 0));
            strip(&lines, a, b)
        });
        let along = gauss(12);
        let across = gauss(s.v_order());
        for u in us.windows(2) {
            // Half a radian for surfaces that are round themselves.
            let least = if s.net.is_some() { f64::INFINITY } else { 0.5 };
            let count = ((u[1] - u[0]) / least).ceil().max(1.0);
            let half = 0.5 * (u[1] - u[0]) / count;
            for i in 0..count as usize {
                for &(x, wx) in &along {
                    let u = u[0] + half * (2.0 * i as f64 + 1.0 + x);
                    for v in vs.windows(2) {
                        let reach = 0.5 * (v[1] - v[0]);
                        for &(y, wy) in &across {
                            let v = v[0] + reach * (1.0 + y);
                            self.add_point(face, s, sense, u, v, weight * wx * half * wy * reach);
                        }
                    }
                }
            }
        }
    }

    /// `Surface::motion`, without rates where nobody asks for them.
    fn motion(&self, face: usize, s: &Surface, u: f64, v: f64) -> Motion {
        match &self.moves[face] {
            Parameters::Fixed => s.still(u, v),
            Parameters::Frame(indices) => s.frame_motion(u, v, indices.iter().copied()),
            Parameters::All => s.motion(u, v),
        }
    }

    /// Add `weight` times the face integrand at `(u, v)`.
    fn add_point(&mut self, face: usize, s: &Surface, sense: f64, u: f64, v: f64, weight: f64) {
        let m = self.motion(face, s, u, v);
        let n = m.area_vector();
        let size = norm(&n);
        if size == 0.0 {
            return;
        }
        let flux = scale(&n, &(weight * sense));
        let x = sub(&m.p, &self.center);
        self.value[0].add(dot(&x, &flux) / 3.0);
        self.value[1].add(weight * size);
        for (i, f) in flux.iter().enumerate() {
            self.open[i].add(*f);
            self.value[2 + i].add(0.5 * x[i] * x[i] * f);
        }
        for (k, [i, j]) in PAIRS.into_iter().enumerate() {
            let share = if i == j { 1.0 / 3.0 } else { 0.5 };
            self.value[5 + k].add(share * x[i] * x[i] * x[j] * flux[i]);
        }
        self.lever = along(&self.lever, weight * size, &x);
        let up = scale(&n, &(1.0 / size));
        for r in &m.rates {
            let row = &mut self.adjoint[face][r.param];
            let swept = dot(&r.p, &flux);
            row[0] += swept;
            let dn = add(&cross(&r.su, &m.sv), &cross(&m.su, &r.sv));
            row[1] += weight * dot(&up, &dn);
            for i in 0..3 {
                row[2 + i] += x[i] * swept;
            }
            for (k, [i, j]) in PAIRS.into_iter().enumerate() {
                row[5 + k] += x[i] * x[j] * swept;
            }
        }
    }
}

impl Solid {
    /// Volume, area and moments with their rates.
    pub fn measure(&self) -> Result<Measure> {
        let _fit = fit::from(&[self]);
        let sums = self.integrate()?;
        let mut out = self.finish(&sums);
        if out.volume.value < 0.0 {
            return Err(Error::Inconsistent("a solid is inside out"));
        }
        self.add_sides(&sums, &mut out);
        Ok(out)
    }

    /// Volume, area and moments, with no more about rates that part.
    pub(crate) fn measure_plain(&self) -> Result<Measure> {
        Ok(self.finish(&self.integrate()?))
    }

    pub(crate) fn integrate(&self) -> Result<Sums> {
        let _fit = fit::from(&[self]);
        // Faces that part can take others along, whose own numbers stay as they are.
        let moves = |s: &SurfaceRecord| {
            let indices = 0..s.source.size();
            let mut rates = indices.clone().flat_map(|i| &s.source.param(i).d);
            if !self.kinks.is_empty() {
                Parameters::All
            } else if !rates.any(|d| *d != 0.0) {
                Parameters::Fixed
            } else if self.history.is_some() || s.shape.net.is_some() {
                // A contact check may move the whole solid. Splines already
                // restrict the rates to poles with local support.
                Parameters::All
            } else {
                // Only finish() consumes these rows. Keep explicit zero rates
                // too, so non-finite contributions propagate as before.
                let needed = indices.filter(|&i| !s.source.param(i).d.is_empty());
                Parameters::Frame(needed.collect())
            }
        };
        let moves = self.surfaces.iter().map(moves).collect();
        let mut sums = Sums {
            center: self.bounds.center(),
            value: [Total::default(); OUTPUTS],
            open: [Total::default(); 3],
            moves,
            adjoint: self
                .surfaces
                .iter()
                .map(|s| vec![[0.0; OUTPUTS]; s.shape.size()])
                .collect(),
            slides: (self.edges.iter())
                .map(|e| e.on.map(|s| vec![0.0; self.surfaces[s].shape.size()]))
                .collect(),
            areas: vec![],
            middles: vec![],
            lever: [0.0; 3],
        };
        let along_edge = gauss(8);
        for f in &self.faces {
            sums.areas.push(-sums.value[1].sum);
            sums.middles.push(sums.lever);
            let s = &self.surfaces[f.surface].shape;
            let rule = gauss(s.v_order());
            let (mut base, top) = s.v_range();
            // Next to a tip where edges end, measure from the tip.
            let pointed = self.meets_tip(f);
            if pointed {
                base = s.tip().or(top).unwrap();
            }
            let breaks = s.strips(1);
            let mut turns = 0.0;
            for c in f.loops.iter().flatten() {
                let e = &self.edges[c.edge];
                let way = if c.forward { 1.0 } else { -1.0 };
                let side = e.on.iter().position(|on| *on == f.surface);
                let mut known = None;
                for w in self.spans_on(e, s)?.windows(2) {
                    let (mid, half) = (0.5 * (w[0] + w[1]), 0.5 * (w[1] - w[0]));
                    for &(x, wx) in &along_edge {
                        let at = self.sample_next(e, mid + half * x, &mut known)?;
                        let near = side.and_then(|i| known.as_ref().map(|k| &k[i]));
                        let q = s.project_near(&at.p, near);
                        let m = sums.motion(f.surface, s, q.u, q.v);
                        let ds = wx * half * at.speed;
                        let du = way * ds * u_rate(&m.su, &m.sv, &at.tangent);
                        turns += du * f.sense;
                        // Green's theorem: the strip between `base` and `v`.
                        for part in strip(&breaks, base, q.v).windows(2) {
                            let reach = 0.5 * (part[1] - part[0]);
                            for &(y, wy) in &rule {
                                let v = part[0] + reach * (1.0 + y);
                                let weight = -f.sense * du * wy * reach;
                                sums.add_point(f.surface, s, f.sense, q.u, v, weight);
                            }
                        }
                        self.trim_motion(
                            f.surface,
                            c.edge,
                            &at.p,
                            &m,
                            way * f.sense,
                            &at.tangent,
                            ds,
                            &mut sums,
                        );
                    }
                }
            }
            if s.is_tube() {
                // The whole tube, wherever the face passes over its start.
                let outline = self.outline_of(f)?;
                for part in outline.base_ranges(f.base) {
                    sums.add_part(f.surface, s, f.sense, [part, (base, top.unwrap())], 1.0);
                }
                continue;
            }
            // A cone that runs to its tip is closed by a point, not an edge.
            let tip = s.tip().filter(|_| !pointed && (turns / TAU).round() != 0.0);
            let closed = f.base && top.is_some();
            let turns = if pointed { 0.0 } else { turns };
            if let (Some(top), Some(period)) = (top.or(tip), s.period()) {
                let laps = (closed as u8 as f64 + turns / period).round();
                if s.net.is_some() {
                    if laps != 0.0 {
                        let all = [(0.0, period), (base, top)];
                        sums.add_part(f.surface, s, f.sense, all, laps);
                    }
                    continue;
                }
                let count = 32;
                let base = s.v_range().0;
                for i in 0..count {
                    let u = period * i as f64 / count as f64;
                    for &(y, wy) in &rule {
                        let reach = 0.5 * (top - base);
                        let weight = laps * wy * reach * period / count as f64;
                        sums.add_point(f.surface, s, f.sense, u, base + reach * (1.0 + y), weight);
                    }
                }
            }
        }
        let ends = sums.areas.iter().skip(1).map(|a| -a);
        let ends: Vec<f64> = ends.chain([sums.value[1].sum]).collect();
        (sums.areas.iter_mut().zip(ends)).for_each(|(a, end)| *a += end);
        let mut end = sums.lever;
        for (m, area) in sums.middles.iter_mut().zip(&sums.areas).rev() {
            end = std::mem::replace(m, scale(&sub(&end, m), &(1.0 / area)));
        }
        // A face that is covered in the wrong places leaves a gap.
        let open = norm(&sums.open.map(|t| t.sum + t.lost));
        let area = sums.value[1].sum;
        if open > OPEN.max(20.0 * fit::now()) * area {
            return Err(Error::Inconsistent("the faces of a solid leave a gap"));
        }
        Ok(sums)
    }

    /// Area gained as an edge slides across a face.
    #[allow(clippy::too_many_arguments)]
    fn trim_motion(
        &self,
        face: usize,
        edge: usize,
        p: &P,
        m: &Motion,
        way: f64,
        tangent: &P,
        ds: f64,
        sums: &mut Sums,
    ) {
        let on = self.edges[edge].on;
        let fixed = |s: usize| matches!(sums.moves[s], Parameters::Fixed);
        if [face, on[0], on[1]].into_iter().all(fixed) {
            return;
        }
        let n = self.surfaces[face].shape.project(p).normal;
        // `way` combines the walking direction and the face's sense, so this
        // points out of the face whichever side of the surface is outside.
        let out = scale(&cross(&n, tangent), &-way);
        for r in &m.rates {
            sums.adjoint[face][r.param][1] -= ds * dot(&out, &r.p);
        }
        // The edge moves so as to stay on both surfaces that define it.
        let feet = on.map(|s| self.surfaces[s].shape.project(p));
        let [a, b] = feet.map(|q| q.normal);
        let c = dot(&a, &b);
        let det = 1.0 - c * c;
        let (x, y) = (dot(&out, &a), dot(&out, &b));
        let share = [(x - c * y) / det, (y - c * x) / det];
        for i in 0..2 {
            if fixed(on[i]) {
                continue;
            }
            let q = feet[i];
            self.surfaces[on[i]]
                .shape
                .position_rates(q.u, q.v, |param, dp| {
                    let swept = dot(&q.normal, &dp);
                    sums.slides[edge][i][param] += ds * share[i] * swept;
                });
        }
    }

    fn finish(&self, sums: &Sums) -> Measure {
        let count = self.parameters();
        let mut grad = vec![[0.0; OUTPUTS]; count];
        for (s, adjoint) in self.surfaces.iter().zip(&sums.adjoint) {
            for (i, row) in adjoint.iter().enumerate() {
                let p = s.source.param(i);
                for (d, g) in p.d.iter().zip(&mut grad) {
                    (0..OUTPUTS).for_each(|o| g[o] += d * row[o]);
                }
            }
        }
        for (e, slides) in self.edges.iter().zip(&sums.slides) {
            for (s, slide) in e.on.iter().zip(slides) {
                for (i, w) in slide.iter().enumerate() {
                    let p = self.surfaces[*s].source.param(i);
                    p.d.iter().zip(&mut grad).for_each(|(d, g)| g[1] += d * w);
                }
            }
        }
        let value = sums.value.map(|t| t.sum + t.lost);
        let c = sums.middle();
        let grad: Vec<Row> = grad.iter().map(|g| sums.about_middle(g)).collect();
        let kinked = |i: usize, area: bool| {
            let hits = |k: &crate::solid::Kink| k.parameter == i && (k.volume || area);
            self.kinks.iter().any(hits)
        };
        let quantity = |value: f64, o: usize| {
            let rate = |i: usize| {
                let known = !kinked(i, o == 1) && grad[i][o].is_finite();
                known.then(|| grad[i][o])
            };
            Quantity::new(value, (0..count).map(rate).collect())
        };
        Measure {
            volume: quantity(value[0], 0),
            area: quantity(value[1], 1),
            centroid: [0, 1, 2].map(|i| quantity(sums.center[i] + c[i], 2 + i)),
            spread: [0, 1, 2, 3, 4, 5].map(|k| {
                let [i, j] = PAIRS[k];
                quantity(value[5 + k] - value[0] * c[i] * c[j], 5 + k)
            }),
        }
    }

    /// Fill in the rates to both sides of parameters that part faces.
    fn add_sides(&self, sums: &Sums, out: &mut Measure) {
        let mut parting: Vec<usize> = self.kinks.iter().map(|k| k.parameter).collect();
        parting.sort();
        parting.dedup();
        if parting.is_empty() {
            return;
        }
        let count = self.parameters();
        let ways: Vec<Vec<f64>> = parting
            .iter()
            .flat_map(|&k| [-1.0, 1.0].map(|way| axis(count, k, way)))
            .collect();
        // Without an answer the rates stay withheld.
        let Some(rates) = self.rates_along(sums, &ways) else {
            return;
        };
        let size = self.bounds.diagonal();
        for (&k, two) in parting.iter().zip(rates.chunks(2)) {
            let sides = |o: usize| [two[0][o].map(|r| -r), two[1][o]];
            let learn = |q: &mut Quantity, o: usize, unit: f64| {
                q.learn(k, sides(o), 1e-12 * unit);
            };
            learn(&mut out.volume, 0, size.powi(2));
            learn(&mut out.area, 1, size);
            for i in 0..3 {
                // Thin parts have little volume to divide by.
                let thin = (size.powi(3) / out.volume.value).clamp(1.0, 100.0);
                learn(&mut out.centroid[i], 2 + i, size * thin);
            }
            for i in 0..6 {
                learn(&mut out.spread[i], 5 + i, size.powi(4));
            }
        }
    }

    /// How fast each quantity starts to change when all parameters move at once
    /// at the rates `way`: volume, area, the centroid, then the spread. This is
    /// not linear in `way` where faces line up. `None` where no such rate exists
    /// or is known.
    pub fn slope(&self, way: &[f64]) -> Result<[Option<f64>; OUTPUTS]> {
        if way.len() < self.parameters() {
            return Err(Error::InvalidInput("a slope needs a rate per parameter"));
        }
        let sums = self.integrate()?;
        let m = self.finish(&sums);
        let mut all = vec![&m.volume, &m.area];
        all.extend(m.centroid.iter().chain(&m.spread));
        // Where nothing parts, each parameter adds its own share.
        let mut out = std::array::from_fn(|o| {
            let used = all[o].gradient.iter().zip(way).filter(|(_, w)| **w != 0.0);
            used.map(|(g, w)| g.map(|g| g * w)).sum()
        });
        if out.contains(&None) {
            let rates = self.rates_along(&sums, &[way.to_vec()]);
            for (o, rate) in out.iter_mut().zip(rates.into_iter().flatten().flatten()) {
                *o = o.or(rate);
            }
        }
        Ok(out)
    }
}

/// One parameter that moves alone.
fn axis(count: usize, k: usize, way: f64) -> Vec<f64> {
    (0..count).map(|i| if i == k { way } else { 0.0 }).collect()
}

impl Sums {
    /// The centroid, from `center`.
    fn middle(&self) -> P {
        let value = self.value.map(|t| t.sum + t.lost);
        [2, 3, 4].map(|o| value[o] / value[0])
    }

    /// Turn rates of the integrals into rates of the quantities reported.
    pub fn about_middle(&self, g: &Row) -> Row {
        let c = self.middle();
        let volume = self.value[0].sum + self.value[0].lost;
        let mut out = *g;
        for i in 0..3 {
            out[2 + i] = (g[2 + i] - c[i] * g[0]) / volume;
        }
        for (k, [i, j]) in PAIRS.into_iter().enumerate() {
            out[5 + k] = g[5 + k] - c[j] * g[2 + i] - c[i] * g[2 + j] + c[i] * c[j] * g[0];
        }
        out
    }
}

#[test]
fn quadrature_retains_orders_above_the_cache_bound() {
    for n in [2, 4, 8, 10, 12, 24, 29] {
        let rule = gauss(n);
        assert_eq!(rule, make_rule(n));
        let power = 2 * n as i32 - 2;
        let integral: f64 = rule.iter().map(|(x, w)| w * x.powi(power)).sum();
        assert!((integral - 2.0 / (power + 1) as f64).abs() < 1e-13);
    }
}
