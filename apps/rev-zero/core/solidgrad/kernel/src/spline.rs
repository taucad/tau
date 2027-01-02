// Changed for Rev0, as README.md beside `src` says.
//! B-spline surfaces: evaluation, and a closest point found by elimination.
//!
//! The surface is divided into pieces. Each has a box that contains it, a cone
//! that contains its normals and a bound on its curvature, all taken from Bézier
//! control points. A query discards every piece whose box is too far away, so
//! the point returned is the closest on the whole surface and not only locally.

use crate::scalar::Real;
use crate::vec3::{add, along, cross, dist, dot, norm, scale, sub, unit, Bounds, P, V3};
use std::f64::consts::FRAC_PI_2;
use std::sync::{Arc, Mutex, OnceLock};

/// The highest degree of a surface.
pub(crate) const MOST: usize = 25;
/// How far a surface continues past its edges, as a share of its extent.
pub(crate) const MARGIN: f64 = 0.1;
/// Even a surface that turns back at its very edge goes on this far.
const LEAST_MARGIN: f64 = 1e-4;
/// Pieces are divided until their normals fit in a cone this narrow (radians).
const CONE: f64 = 0.15;
/// Pieces are also divided until their tangents turn less than this in all.
const FAN: f64 = 0.15;
/// And until they are thinner than this share of their radius of curvature.
const THICK: f64 = 0.1;
/// Points are too far for a sure answer beyond this share of the radius of
/// curvature, past which the closest point could change.
const FAR: f64 = 0.5;
/// The same share where the curvature on the side of the point is known more closely.
const FARTHEST: f64 = 0.95;
/// Parts of a piece in each direction to find that curvature.
const PARTS: usize = 4;
/// Where a surface folds, its normals turn however often a piece is halved. No surface that
/// bounds a solid needs this many pieces.
const PIECES: usize = 1 << 16;
/// A surface that runs to a point has a normal there if it leaves the point in a plane,
/// to within this share of the distance to the next poles.
const FLAT: f64 = 1e-8;

/// Degrees and knots of a surface. Poles are stored apart, row by row in `v`.
#[derive(Clone, Debug, PartialEq)]
pub struct Grid {
    pub degree: [usize; 2],
    /// Full knot vectors. End knots are repeated unless the surface is closed.
    pub knots: [Vec<f64>; 2],
    /// Whether the surface returns to its start after a full turn of `u`, and of `v`.
    /// The first poles are then repeated at the end of each row, and the first rows
    /// after the last.
    pub closed: [bool; 2],
    /// Whether the surface runs to a single point at the start and at the end of `v`.
    pub pinched: [bool; 2],
    /// How far the surface goes on past its open ends, as a share of its length, in each
    /// direction.
    pub margin: [f64; 2],
    /// How strongly each pole pulls, if they do not all pull alike. Positive.
    pub weights: Option<Arc<Vec<f64>>>,
}

/// Basis functions that are not zero at a parameter, with two derivatives. There is room
/// for `N`, one more than the degree at least.
struct Basis<const N: usize = { MOST + 1 }> {
    first: usize,
    count: usize,
    b: [[f64; 3]; N],
}

impl<const N: usize> Basis<N> {
    fn all(&self) -> &[[f64; 3]] {
        &self.b[..self.count]
    }
}

impl Grid {
    /// Uniform knots on `[0, 1]` with the surface reaching its end poles.
    pub fn uniform(degree: [usize; 2], count: [usize; 2]) -> Self {
        let knots = std::array::from_fn(|k| {
            let (p, n) = (degree[k], count[k]);
            let inner = (n - p) as f64;
            (0..n + p + 1)
                .map(|i| (i.saturating_sub(p) as f64 / inner).min(1.0))
                .collect()
        });
        Grid {
            degree,
            knots,
            closed: [false; 2],
            pinched: [false; 2],
            margin: [MARGIN; 2],
            weights: None,
        }
    }

    /// Bézier pieces between these knots, joined at their ends.
    pub fn pieces(degree: usize, breaks: [&[f64]; 2]) -> Self {
        let knots = breaks.map(|b| {
            let last = b.len() - 1;
            let repeat = |(i, t): (usize, &f64)| vec![*t; degree + (i == 0 || i == last) as usize];
            b.iter().enumerate().flat_map(repeat).collect()
        });
        Grid {
            degree: [degree; 2],
            knots,
            closed: [false; 2],
            pinched: [false; 2],
            margin: [MARGIN; 2],
            weights: None,
        }
    }

    /// A surface with these knots in `u`, and even ones in `v`.
    pub fn along(degree: usize, knots: &[(f64, usize)], closed: bool, across: [usize; 2]) -> Self {
        let ends = [(0.0, 1), (1.0, 1)];
        let mut out = Grid::between([degree, 1], [knots, &ends], [closed, false]);
        out.degree[1] = across[0];
        out.knots[1] = Grid::uniform([1, across[0]], [2, across[1]]).knots[1].clone();
        out
    }

    /// A surface with these knots, each with its number of repeats. The first
    /// and last end the surface, unless it is closed that way. Then the last is one
    /// turn past the first.
    pub fn between(degree: [usize; 2], knots: [&[(f64, usize)]; 2], closed: [bool; 2]) -> Self {
        let full = |k: usize| -> Vec<f64> {
            let (p, knots) = (degree[k], knots[k]);
            let last = knots.len() - 1;
            if !closed[k] {
                let repeat = |(i, x): (usize, &(f64, usize))| {
                    vec![x.0; if i == 0 || i == last { p + 1 } else { x.1 }]
                };
                return knots.iter().enumerate().flat_map(repeat).collect();
            }
            let turn = knots[last].0 - knots[0].0;
            let ring: Vec<f64> = knots[..last].iter().flat_map(|x| vec![x.0; x.1]).collect();
            let n = ring.len() as i64;
            (-(p as i64)..=n + p as i64)
                .map(|i| ring[i.rem_euclid(n) as usize] + turn * i.div_euclid(n) as f64)
                .collect()
        };
        Grid {
            degree,
            knots: [full(0), full(1)],
            closed,
            pinched: [false; 2],
            margin: [MARGIN; 2],
            weights: None,
        }
    }

    /// Knots within the domain where fewer than five derivatives agree, with
    /// the number that do.
    pub fn kinks(&self, k: usize) -> Vec<(f64, usize)> {
        let p = self.degree[k];
        let (lo, hi) = (self.knots[k][p], self.knots[k][self.count(k)]);
        let inner = |t: &f64| (*t > lo || self.closed[k]) && *t < hi;
        self.breaks(k)
            .into_iter()
            .filter(inner)
            .map(|t| {
                let repeats = self.knots[k].iter().filter(|x| **x == t).count();
                (t, p - repeats.min(p))
            })
            .filter(|x| x.1 < 5)
            .collect()
    }

    /// Parameters at which points determine the surface.
    pub fn nodes(&self, k: usize) -> Vec<f64> {
        let repeats = if self.closed[k] { self.degree[k] } else { 0 };
        (0..self.count(k) - repeats)
            .map(|i| self.wrap(k, self.greville(k, i)))
            .collect()
    }

    /// Weights that turn points at the `nodes` into poles, a row for each pole.
    pub fn fit(&self, k: usize) -> Vec<Vec<f64>> {
        let nodes = self.nodes(k);
        let n = nodes.len();
        let mut rows = vec![vec![0.0; 2 * n]; n];
        for (i, t) in nodes.iter().enumerate() {
            let b = self.basis(k, *t);
            for (j, w) in b.all().iter().enumerate() {
                rows[i][(b.first + j) % n] += w[0];
            }
            rows[i][n + i] = 1.0;
        }
        for i in 0..n {
            let size = |r: &usize| rows[*r][i].abs();
            let best = (i..n).max_by(|a, b| size(a).total_cmp(&size(b))).unwrap();
            rows.swap(i, best);
            let lead = rows[i][i];
            rows[i].iter_mut().for_each(|x| *x /= lead);
            let pivot = rows[i].clone();
            for (_, row) in rows.iter_mut().enumerate().filter(|(j, _)| *j != i) {
                let share = row[i];
                if share != 0.0 {
                    row.iter_mut()
                        .zip(&pivot)
                        .for_each(|(x, p)| *x -= share * p);
                }
            }
        }
        rows.into_iter().map(|r| r[n..].to_vec()).collect()
    }

    /// Rings of evenly spaced poles, closed around `u`, with straight lines
    /// between two rings. Also returns the angle of each pole of a ring, and
    /// how far out poles must lie for the surface to follow a unit circle.
    pub fn ring(degree: usize, count: usize) -> (Self, Vec<f64>, f64) {
        let h = std::f64::consts::TAU / count as f64;
        let around = (0..=count + 2 * degree).map(|i| (i as f64 - degree as f64) * h);
        let grid = Grid {
            degree: [degree, 1],
            knots: [around.collect(), vec![0.0, 0.0, 1.0, 1.0]],
            closed: [true, false],
            pinched: [false; 2],
            margin: [MARGIN; 2],
            weights: None,
        };
        let angles: Vec<f64> = (0..count + degree).map(|i| grid.greville(0, i)).collect();
        let start = grid.basis(0, 0.0);
        let near = start.all().iter().zip(&angles[start.first..]);
        let mean: f64 = near.map(|(b, t)| b[0] * t.cos()).sum();
        (grid, angles, 1.0 / mean)
    }

    /// Whether the weights stay positive over the margin too.
    pub(crate) fn pulls(&self) -> bool {
        let Some(w) = &self.weights else {
            return true;
        };
        let all: Vec<P> = w.iter().map(|w| [*w, 0.0, 0.0]).collect();
        let cells = [0, 1].map(|k| self.cells(k));
        cells[0].windows(2).all(|u| {
            cells[1].windows(2).all(|v| {
                let net = self.bezier([(u[0], u[1]), (v[0], v[1])], &all);
                net.iter().flatten().all(|w| w[0] > 0.0)
            })
        })
    }

    /// Bézier control points of the part over `rect`, row by row in `v`.
    fn bezier(&self, rect: [(f64, f64); 2], poles: &[P]) -> Vec<Vec<P>> {
        let g = self;
        let mid = rect.map(|(a, b)| 0.5 * (a + b));
        let spans = [0, 1].map(|k| g.span(k, mid[k]));
        // De Boor's recurrence with a different argument at each level. Its shares are the
        // same for every row and every column.
        let shares = [0, 1].map(|k| {
            let (p, s, knots) = (g.degree[k], spans[k], &g.knots[k]);
            let mut out = Vec::with_capacity(p * (p + 1));
            for d in 1..=p {
                for i in (d..=p).rev() {
                    let (lo, hi) = (knots[s + i - p], knots[s + i + 1 - d]);
                    let (from, to) = rect[k];
                    out.push([from, to].map(|t| (t - lo) / (hi - lo)));
                }
            }
            out
        });
        let mut c = vec![[0.0; 3]; g.degree[0].max(g.degree[1]) + 1];
        let mut blossom = |k: usize, points: &mut dyn Iterator<Item = P>, m: usize| -> P {
            let p = g.degree[k];
            let mut shares = shares[k].iter();
            c.iter_mut().zip(points).for_each(|(c, x)| *c = x);
            for d in 1..=p {
                for (i, w) in (d..=p).rev().zip(shares.by_ref()) {
                    let w = w[(d <= m) as usize];
                    c[i] = add(&scale(&c[i - 1], &(1.0 - w)), &scale(&c[i], &w));
                }
            }
            c[p]
        };
        let [p, q] = g.degree;
        let row = g.count(0);
        let mut rows = vec![[0.0; 3]; (p + 1) * (q + 1)];
        for (k, out) in rows.iter_mut().enumerate() {
            let (j, m) = (k / (p + 1), k % (p + 1));
            let at = (spans[1] - q + j) * row + spans[0] - p;
            *out = blossom(0, &mut poles[at..=at + p].iter().copied(), m);
        }
        (0..=q)
            .map(|m| {
                (0..=p)
                    .map(|i| {
                        let mut column = rows[i..].iter().step_by(p + 1).copied();
                        blossom(1, &mut column, m)
                    })
                    .collect()
            })
            .collect()
    }

    /// Distinct knots, with the ends of the margin for those of the domain.
    fn cells(&self, k: usize) -> Vec<f64> {
        let mut b = self.breaks(k);
        let n = b.len() - 1;
        (b[0], b[n]) = self.reach(k);
        b
    }

    /// `t` brought into the domain, if the surface is closed that way.
    fn wrap(&self, k: usize, t: f64) -> f64 {
        if !self.closed[k] {
            return t;
        }
        let (a, b) = self.reach(k);
        a + (t - a).rem_euclid(b - a)
    }

    /// The same grid walked backwards in `u`.
    pub fn reversed(&self) -> Self {
        let mut out = self.clone();
        let (a, b) = (self.knots[0][0], self.knots[0][self.knots[0].len() - 1]);
        out.knots[0] = self.knots[0].iter().rev().map(|t| a + b - t).collect();
        if let Some(w) = &mut out.weights {
            let rows = Arc::make_mut(w).chunks_mut(self.count(0));
            rows.for_each(|row| row.reverse());
        }
        out
    }

    /// The same grid walked backwards in `u` and in `v`. The poles go in reverse order.
    pub fn turned_round(&self) -> Self {
        let mut out = self.reversed();
        let all = &self.knots[1];
        let ends = all[0] + all[all.len() - 1];
        out.knots[1] = all.iter().rev().map(|t| ends - t).collect();
        out.pinched.reverse();
        if let Some(w) = &mut out.weights {
            let n = self.count(0);
            let rows: Vec<Vec<f64>> = w.chunks(n).rev().map(<[f64]>::to_vec).collect();
            *w = Arc::new(rows.concat());
        }
        out
    }

    /// `v` for `u`, with the poles to go along.
    fn swapped(&self, poles: &[P]) -> (Self, Vec<P>) {
        let [m, n] = [self.count(0), self.count(1)];
        let at: Vec<usize> = (0..m)
            .flat_map(|i| (0..n).map(move |j| j * m + i))
            .collect();
        let turned = |w: &Arc<Vec<f64>>| Arc::new(at.iter().map(|i| w[*i]).collect());
        let ([p, q], [a, b]) = (self.degree, self.closed);
        let out = Grid {
            degree: [q, p],
            knots: [self.knots[1].clone(), self.knots[0].clone()],
            closed: [b, a],
            margin: [self.margin[1], self.margin[0]],
            weights: self.weights.as_ref().map(turned),
            ..*self
        };
        (out, at.iter().map(|i| poles[*i]).collect())
    }

    /// The same surface with poles on all its sides, also if it is closed.
    pub fn opened(&self, poles: &[P]) -> (Self, Vec<P>) {
        let (out, poles) = self.opened_rows(poles);
        if !self.closed[1] {
            return (out, poles);
        }
        let (out, poles) = out.swapped(&poles);
        let (out, poles) = out.opened_rows(&poles);
        out.swapped(&poles)
    }

    /// Knots that end a curve in `u` where its domain does, and how its new poles follow
    /// from the old ones, a row for each.
    pub fn clamping(&self) -> (Vec<f64>, Vec<Vec<f64>>) {
        self.ending(self.domain(0))
    }

    /// The same with other ends. Beyond the old ones the outer pieces go on.
    fn ending(&self, ends: [f64; 2]) -> (Vec<f64>, Vec<Vec<f64>>) {
        let n = self.count(0);
        let (mut knots, mut rows) = (vec![], vec![vec![]; 0]);
        for at in (0..n).step_by(3) {
            // Three poles at a time move along an axis each.
            let lift = |i: usize| std::array::from_fn(|k| (i == at + k) as u8 as f64);
            let single = Grid {
                degree: [self.degree[0], 0],
                knots: [self.knots[0].clone(), vec![0.0, 1.0]],
                weights: None,
                ..*self
            };
            let (grid, made) = single.rows_ending(ends, &(0..n).map(lift).collect::<Vec<P>>());
            rows.resize(made.len(), vec![]);
            for (row, p) in rows.iter_mut().zip(&made) {
                row.extend(&p[..3.min(n - at)]);
            }
            [knots, _] = grid.knots;
        }
        (knots, rows)
    }

    /// The same surface with other `ends` in direction `k`, where it is open. Beyond the
    /// old ones its outer pieces go on. Nothing if they come to pull the wrong way.
    pub fn extended<T: Real>(
        &self,
        k: usize,
        ends: [f64; 2],
        poles: &[V3<T>],
    ) -> Option<(Self, Vec<V3<T>>)> {
        let (wide, high) = (self.count(0), self.count(1));
        let (knots, rows) = match k {
            0 => self.ending(ends),
            _ => {
                let any = vec![[0.0; 3]; wide * high];
                self.swapped(&any).0.ending(ends)
            }
        };
        let pull = |i: usize| self.weights.as_ref().map_or(1.0, |w| w[i]);
        let made = |line: usize, row: &[f64]| {
            let at = |i: usize| [line * wide + i, i * wide + line][k];
            let share = row
                .iter()
                .enumerate()
                .map(|(i, x)| (at(i), x * pull(at(i))));
            let share: Vec<(usize, f64)> = share.filter(|x| x.1 != 0.0).collect();
            let sum: f64 = share.iter().map(|x| x.1).sum();
            let zero = std::array::from_fn(|_| T::cst(0.0));
            let pole = share.iter().fold(zero, |p, (i, x)| {
                add(&p, &scale(&poles[*i], &T::cst(x / sum)))
            });
            (sum, pole)
        };
        let all: Vec<(f64, V3<T>)> = match k {
            0 => (0..high)
                .flat_map(|line| rows.iter().map(move |r| (line, r)))
                .map(|(line, r)| made(line, r))
                .collect(),
            _ => (rows.iter())
                .flat_map(|r| (0..wide).map(move |line| (line, r)))
                .map(|(line, r)| made(line, r))
                .collect(),
        };
        let (weights, poles): (Vec<f64>, Vec<_>) = all.into_iter().unzip();
        let mut out = self.clone();
        out.knots[k] = knots;
        out.weights = self.weights.as_ref().map(|_| Arc::new(weights));
        out.pulls().then_some((out, poles))
    }

    /// Where the surface starts and ends, without its margin.
    pub(crate) fn domain(&self, k: usize) -> [f64; 2] {
        [self.degree[k], self.count(k)].map(|i| self.knots[k][i])
    }

    /// The same surface with poles where its rows begin and end.
    fn opened_rows(&self, poles: &[P]) -> (Self, Vec<P>) {
        self.rows_ending(self.domain(0), poles)
    }

    /// The same surface with other `ends` in `u`. Beyond the old ones its outer pieces
    /// go on.
    fn rows_ending(&self, [from, to]: [f64; 2], poles: &[P]) -> (Self, Vec<P>) {
        let (p, n) = (self.degree[0], self.count(0));
        let old = &self.knots[0];
        let mut knots = vec![from; p + 1];
        knots.extend(old[p + 1..n].iter().filter(|t| **t > from && **t < to));
        knots.extend(vec![to; p + 1]);
        let pull = |i: usize| self.weights.as_ref().map_or(1.0, |w| w[i]);
        let heavy = |(i, q): (usize, &P)| [q[0] * pull(i), q[1] * pull(i), q[2] * pull(i), pull(i)];
        let all: Vec<[f64; 4]> = poles.iter().enumerate().map(heavy).collect();
        let mut made: Vec<[f64; 4]> = Vec::new();
        for row in all.chunks(n) {
            let first = made.len();
            for at in knots.windows(p + 2) {
                // De Boor's rule, with one of the new pole's own knots at each level.
                let k = old.partition_point(|t| *t <= at[0]).max(p + 1) - 1;
                let mut d = row[k - p..=k].to_vec();
                for r in 1..=p {
                    for j in (r..=p).rev() {
                        let i = k - p + j;
                        let w = (at[r] - old[i]) / (old[i + p - r + 1] - old[i]);
                        d[j] = std::array::from_fn(|c| (1.0 - w) * d[j - 1][c] + w * d[j][c]);
                    }
                }
                made.push(d[p]);
            }
            if self.closed[0] && [from, to] == self.domain(0) {
                *made.last_mut().unwrap() = made[first];
            }
        }
        let weights = made.iter().map(|q| q[3]).collect();
        let out = Grid {
            degree: self.degree,
            knots: [knots, self.knots[1].clone()],
            closed: [false, self.closed[1]],
            pinched: self.pinched,
            margin: self.margin,
            weights: self.weights.as_ref().map(|_| Arc::new(weights)),
        };
        let point = |q: &[f64; 4]| [q[0] / q[3], q[1] / q[3], q[2] / q[3]];
        (out, made.iter().map(point).collect())
    }

    pub fn count(&self, k: usize) -> usize {
        self.knots[k].len() - self.degree[k] - 1
    }

    /// Distinct knots within the domain, its ends included.
    pub fn breaks(&self, k: usize) -> Vec<f64> {
        let mut out = self.knots[k][self.degree[k]..=self.count(k)].to_vec();
        out.dedup();
        out
    }

    /// The domain with its margin. A polynomial piece cannot be trusted far
    /// beyond its own knots, so short pieces at the ends make for less margin.
    pub fn reach(&self, k: usize) -> (f64, f64) {
        let inside = &self.knots[k][self.degree[k]..=self.count(k)];
        let (a, b) = (inside[0], inside[inside.len() - 1]);
        if self.closed[k] {
            return (a, b);
        }
        let next = *inside.iter().find(|t| **t > a).unwrap();
        let last = *inside.iter().rfind(|t| **t < b).unwrap();
        let pad = |span: f64| (self.margin[k] * (b - a)).min(2.0 * span);
        // There is nothing beyond a point to which the surface runs.
        let ends = [0, 1].map(|i| k == 0 || !self.pinched[i]);
        let ends = ends.map(|open| open as u8 as f64);
        (a - ends[0] * pad(next - a), b + ends[1] * pad(b - last))
    }

    /// Whether a coordinate lies in the outer half of the margin.
    pub fn runs_out(&self, k: usize, t: f64) -> bool {
        if self.closed[k] {
            return false;
        }
        let breaks = self.breaks(k);
        let ((lo, hi), (a, b)) = (self.reach(k), (breaks[0], breaks[breaks.len() - 1]));
        t - lo < 0.48 * (a - lo) || hi - t < 0.48 * (hi - b)
    }

    /// The same grid with margins in which the surface with these poles still goes
    /// forward. A curve that starts slowly, because its first poles lie close together,
    /// turns back soon before its start. Its continuation would then cover the curve
    /// itself, and a point there would have two places.
    pub fn going_forward(mut self, poles: &[P]) -> Self {
        let wide = self.count(0);
        let at = |k: usize, line: usize, i: usize| match k {
            0 => poles[line * wide + i],
            _ => poles[i * wide + line],
        };
        for k in (0..2).filter(|k| !self.closed[*k]) {
            let lines = if k == 0 { self.count(1) } else { wide };
            let way = |line: usize, t: f64| {
                let (first, row) = self.row(k, t);
                let terms = row.iter().enumerate();
                terms.fold([0.0; 3], |sum, (i, w)| {
                    along(&sum, w[1], &at(k, line, first + i))
                })
            };
            let breaks = self.breaks(k);
            let (a, b) = (breaks[0], breaks[breaks.len() - 1]);
            let forward = |margin: f64| {
                (0..lines).all(|line| {
                    // Nothing goes on past a point.
                    let ends = [(a, a - b), (b, b - a)].into_iter().zip(self.pinched);
                    let mut ends = ends.filter(|e| k == 0 || !e.1).map(|e| e.0);
                    ends.all(|(end, out)| {
                        let start = way(line, end);
                        let least = 0.25 * dot(&start, &start);
                        (1..=8).all(|i| {
                            let t = end + margin * out * i as f64 / 8.0;
                            dot(&way(line, t), &start) >= least
                        })
                    })
                })
            };
            let mut margin = self.margin[k];
            while margin > LEAST_MARGIN && !forward(margin) {
                margin *= 0.5;
            }
            self.margin[k] = margin;
        }
        self
    }

    /// Average knots. Poles placed evenly by these give an evenly spaced map.
    pub fn greville(&self, k: usize, i: usize) -> f64 {
        let p = self.degree[k];
        self.knots[k][i + 1..=i + p].iter().sum::<f64>() / p as f64
    }

    /// Index of the knot interval that holds `t`. End intervals extend outwards.
    fn span(&self, k: usize, t: f64) -> usize {
        let (p, n) = (self.degree[k], self.count(k));
        self.knots[k][p + 1..n].partition_point(|x| *x <= t) + p
    }

    fn basis(&self, k: usize, t: f64) -> Basis {
        let t = self.wrap(k, t);
        let (s, knots) = (self.span(k, t), &self.knots[k]);
        self.basis_in(k, t, s, |d, i| {
            1.0 / (knots[s + 1 + i] - knots[s + 1 + i - d])
        })
    }

    /// The same for the span `s` that holds `t`. `inverse` gives one over the distance of
    /// the knots that function `i` of degree `d - 1` spans.
    #[inline(always)]
    fn basis_in<const N: usize>(
        &self,
        k: usize,
        t: f64,
        s: usize,
        inverse: impl Fn(usize, usize) -> f64,
    ) -> Basis<N> {
        let (p, knots) = (self.degree[k], &self.knots[k][..]);
        // Only the last two degrees need derivatives.
        let mut n = [0.0; N];
        n[0] = 1.0;
        let raise = |n: &mut [f64; N], d: usize| {
            let mut carry = 0.0;
            for i in 0..d {
                let x = n[i] * inverse(d, i);
                n[i] = carry + (knots[s + 1 + i] - t) * x;
                carry = (t - knots[s + 1 + i - d]) * x;
            }
            n[d] = carry;
        };
        // The derivative of functions of degree `d`, from those of one degree less.
        let slope = |n: &[f64; N], d: usize| {
            let mut out = [0.0; N];
            let mut carry = 0.0;
            for i in 0..d {
                let x = d as f64 * n[i] * inverse(d, i);
                out[i] = carry - x;
                carry = x;
            }
            out[d] = carry;
            out
        };
        let (mut first, mut second) = ([0.0; N], [0.0; N]);
        for d in 1..=p {
            if d + 1 == p {
                second = slope(&n, d);
            }
            if d == p {
                first = slope(&n, d);
                second = slope(&second, d);
            }
            raise(&mut n, d);
        }
        let mut b = [[0.0; 3]; N];
        for i in 0..=p {
            b[i] = [n[i], first[i], second[i]];
        }
        Basis {
            first: s - p,
            count: p + 1,
            b,
        }
    }

    /// The first pole that matters at `t` in one direction, and the weights of it and
    /// those after it in the point and in two derivatives.
    pub fn row(&self, k: usize, t: f64) -> (usize, Vec<[f64; 3]>) {
        let b = self.basis(k, t);
        (b.first, b.all().to_vec())
    }

    /// Bézier control points of a curve on the knots of one direction, for the stretch
    /// between two neighbouring knots.
    pub fn controls<const N: usize>(
        &self,
        k: usize,
        from: f64,
        to: f64,
        poles: &[[f64; N]],
    ) -> Vec<[f64; N]> {
        let (p, s, knots) = (
            self.degree[k],
            self.span(k, 0.5 * (from + to)),
            &self.knots[k],
        );
        let control = |m: usize| {
            // De Boor's recurrence with a different argument at each level.
            let mut c = poles[s - p..=s].to_vec();
            for d in 1..=p {
                let t = if d <= m { to } else { from };
                for i in (d..=p).rev() {
                    let (lo, hi) = (knots[s + i - p], knots[s + i + 1 - d]);
                    let w = (t - lo) / (hi - lo);
                    c[i] = std::array::from_fn(|x| (1.0 - w) * c[i - 1][x] + w * c[i][x]);
                }
            }
            c[p]
        };
        (0..=p).map(control).collect()
    }

    /// Each pole that matters at `(u, v)` with its weight in the position and
    /// in both tangents.
    pub fn weights(&self, u: f64, v: f64) -> Vec<(usize, [f64; 3])> {
        let first = |(i, w): (usize, [f64; 6])| (i, [w[0], w[1], w[2]]);
        self.weights2(u, v).into_iter().map(first).collect()
    }

    /// `weights`, followed by those for `uu`, `uv` and `vv`.
    pub fn weights2(&self, u: f64, v: f64) -> Vec<(usize, [f64; 6])> {
        let (a, b) = (self.basis(0, u), self.basis(1, v));
        let row = self.count(0);
        let mut out = Vec::with_capacity(a.count * b.count);
        for (j, y) in b.all().iter().enumerate() {
            for (i, x) in a.all().iter().enumerate() {
                let at = (b.first + j) * row + a.first + i;
                let w = |i: usize, j: usize| x[i] * y[j];
                let w = [w(0, 0), w(1, 0), w(0, 1), w(2, 0), w(1, 1), w(0, 2)];
                out.push((at, w));
            }
        }
        let Some(pull) = &self.weights else {
            return out;
        };
        let mut sum = [0.0; 6];
        for (i, w) in &mut out {
            for (w, s) in w.iter_mut().zip(&mut sum) {
                *w *= pull[*i];
                *s += *w;
            }
        }
        out.iter_mut().for_each(|(_, w)| *w = shares(w, &sum));
        out
    }
}

/// A quotient with its derivatives in `u`, `v`, `uu`, `uv` and `vv`, from those of
/// both parts.
fn shares(a: &[f64; 6], b: &[f64; 6]) -> [f64; 6] {
    let r = a[0] / b[0];
    let ru = (a[1] - r * b[1]) / b[0];
    let rv = (a[2] - r * b[2]) / b[0];
    let ruu = (a[3] - 2.0 * ru * b[1] - r * b[3]) / b[0];
    let ruv = (a[4] - ru * b[2] - rv * b[1] - r * b[4]) / b[0];
    let rvv = (a[5] - 2.0 * rv * b[2] - r * b[5]) / b[0];
    [r, ru, rv, ruu, ruv, rvv]
}

/// Position with first and second derivatives.
#[derive(Clone, Debug)]
struct Local {
    p: P,
    su: P,
    sv: P,
    suu: P,
    suv: P,
    svv: P,
}

#[derive(Clone, Debug)]
struct Piece {
    rect: [(f64, f64); 2],
    bounds: Bounds,
    /// A box that follows a leaf's own directions. A long slanted leaf fills little of
    /// `bounds`.
    slab: Option<([P; 3], Bounds)>,
    /// For one that starts at a point to which the surface runs: that point, and a cone
    /// from there that holds the piece, by its axis and half-angle.
    fan: Option<(P, P, f64)>,
    /// `slab` for its sides at the start and end of `u` and of `v`.
    sides: [Bounds; 4],
    axis: P,
    /// Half-angle of the normal cone, or more than a right angle if unknown.
    cone: f64,
    /// Largest curvature, but for what `wane` adds.
    curvature: f64,
    /// Next to a point where the surface has no normal, the curvature is at most this
    /// divided by the distance from it. For the points at the start and end of `v`.
    wane: [f64; 2],
    parts: Option<[usize; 2]>,
    /// The largest curvature towards the side of the normal, and to the other. Known more
    /// closely than `curvature`, and only worked out where that is not enough.
    bends: OnceLock<[f64; 2]>,
    /// The surface at the middle of a leaf, where searches start.
    middle: OnceLock<Local>,
}

/// A point to which a surface runs at the start or the end of `v`.
#[derive(Clone, Copy, Debug)]
pub struct Apex {
    pub p: P,
    pub v: f64,
    /// `1` if `v` grows away from here, else `-1`.
    pub way: f64,
    /// The normal, if the surface is as flat here as anywhere else. It is not at the
    /// tip of a cone.
    pub normal: Option<P>,
}

/// The closest point of a surface to a query.
#[derive(Clone, Copy, Debug)]
pub struct Foot {
    pub u: f64,
    pub v: f64,
    pub distance: f64,
    pub normal: P,
    /// False beyond the surface's rim or so far away that several points could
    /// compete. `distance` is then only a lower bound.
    pub sure: bool,
}

/// A surface prepared for queries.
#[derive(Debug)]
pub struct Tree {
    grid: Grid,
    /// Each times its weight, if there are weights.
    poles: Vec<P>,
    pieces: Vec<Piece>,
    /// The piece that holds all others.
    root: usize,
    /// Where the surface runs to a point.
    ends: [Option<Apex>; 2],
    /// The last answer, since callers often repeat a question.
    last: Mutex<Option<(P, Foot)>>,
    girth: OnceLock<f64>,
    /// `Grid::reach`.
    reach: [(f64, f64); 2],
    /// For each span one over the distances of its knots, as `Grid::basis_in` asks for them.
    inverse: [Vec<f64>; 2],
}

/// Bézier control points row by row.
type Net = Vec<Vec<P>>;

/// Rows for columns.
fn turned(net: &Net) -> Net {
    let column = |i: usize| net.iter().map(|r| r[i]).collect();
    (0..net[0].len()).map(column).collect()
}

/// The control points of the derivative along the rows.
fn slope(net: &Net) -> Net {
    let row = |r: &Vec<P>| {
        let n = r.len() as f64 - 1.0;
        let step = |w: &[P]| scale(&sub(&w[1], &w[0]), &n);
        r.windows(2).map(step).collect()
    };
    net.iter().map(row).collect()
}

/// The control points of a net times the first numbers of another.
fn product(a: &Net, b: &Net) -> Net {
    let choose = |n: usize, k: usize| (0..k).fold(1.0, |c, i| c * (n - i) as f64 / (i + 1) as f64);
    let share =
        |[m, n]: [usize; 2], [i, j]: [usize; 2]| choose(m, i) * choose(n, j) / choose(m + n, i + j);
    let ([m, n], [p, q]) = ([a.len() - 1, a[0].len() - 1], [b.len() - 1, b[0].len() - 1]);
    let mut out = vec![vec![[0.0; 3]; n + q + 1]; m + p + 1];
    for (i, k) in (0..=m).flat_map(|i| (0..=p).map(move |k| (i, k))) {
        let c = share([m, p], [i, k]);
        for (j, l) in (0..=n).flat_map(|j| (0..=q).map(move |l| (j, l))) {
            let at = &mut out[i + k][j + l];
            *at = along(at, c * share([n, q], [j, l]) * b[k][l][0], &a[i][j]);
        }
    }
    out
}

/// The control points of both tangents of a patch over the unit square. With
/// weights, a point is `net / pull`, and its tangents are given times `pull` squared.
/// That keeps them free of division and of where the patch is.
fn tangents(net: &Net, pull: Option<&Net>) -> [Net; 2] {
    let Some(pull) = pull else {
        return [slope(net), turned(&slope(&turned(net)))];
    };
    let middle = scale(&net[0][0], &(1.0 / pull[0][0][0]));
    let shift = |(r, w): (&Vec<P>, &Vec<P>)| {
        r.iter()
            .zip(w)
            .map(|(p, w)| along(p, -w[0], &middle))
            .collect()
    };
    let net: Net = net.iter().zip(pull).map(shift).collect();
    let along_rows = |net: &Net, pull: &Net| -> Net {
        let mut out = product(&slope(net), pull);
        let less = product(net, &slope(pull));
        for (a, b) in out.iter_mut().flatten().zip(less.iter().flatten()) {
            *a = sub(a, b);
        }
        out
    };
    [
        along_rows(&net, pull),
        turned(&along_rows(&turned(&net), &turned(pull))),
    ]
}

/// The control points of a net divided by `v`, or by `1 - v`, for one that is zero where
/// that is. Only its other rows are looked at.
fn lowered(net: &Net, end: usize) -> Net {
    let m = net.len() - 1;
    let row = |j: usize| {
        let share = m as f64 / if end == 0 { j } else { m - j } as f64;
        net[j].iter().map(|x| scale(x, &share)).collect()
    };
    (1 - end..=m - end).map(row).collect()
}

/// Control points of both halves of a Bézier curve.
fn halves(mut c: Vec<P>) -> (Vec<P>, Vec<P>) {
    let mut low = vec![c[0]];
    for left in (1..c.len()).rev() {
        for i in 0..left {
            c[i] = scale(&add(&c[i], &c[i + 1]), &0.5);
        }
        low.push(c[0]);
    }
    // What is left ends each round of means, last to first.
    (low, c)
}

/// How far a point is from a box.
fn off(b: &Bounds, q: &P) -> f64 {
    let d: P = std::array::from_fn(|i| (b.lo[i] - q[i]).max(q[i] - b.hi[i]).max(0.0));
    norm(&d)
}

impl Piece {
    /// How far a point is from the piece, at least.
    fn gap(&self, q: &P) -> f64 {
        let own = self
            .slab
            .as_ref()
            .map_or(0.0, |(to, b)| off(b, &to.map(|t| dot(&t, q))));
        let beside = self.fan.map_or(0.0, |(tip, axis, half)| {
            let w = sub(q, &tip);
            let far = norm(&w);
            let past = norm(&cross(&w, &axis)).atan2(dot(&w, &axis)) - half;
            if past > 0.0 {
                far * past.min(FRAC_PI_2).sin()
            } else {
                0.0
            }
        });
        off(&self.bounds, q).max(own).max(beside)
    }

    /// A cone that holds the normals of two pieces.
    fn hull(&self, other: &Piece) -> (P, f64) {
        let axis = unit(&add(&self.axis, &other.axis));
        let wide = |p: &Piece| p.cone + dot(&p.axis, &axis).clamp(-1.0, 1.0).acos();
        (axis, wide(self).max(wide(other)))
    }
}

impl Tree {
    pub fn new(grid: Grid, mut poles: Vec<P>) -> Self {
        // Weights are divided like poles.
        let pull: Option<Vec<P>> =
            (grid.weights.as_ref()).map(|all| all.iter().map(|w| [*w, 0.0, 0.0]).collect());
        for (p, w) in poles.iter_mut().zip(pull.iter().flatten()) {
            *p = scale(p, &w[0]);
        }
        let reach = [0, 1].map(|k| grid.reach(k));
        let inverse = [0, 1].map(|k| {
            let (p, knots) = (grid.degree[k], &grid.knots[k]);
            let steps: Vec<_> = (1..=p).flat_map(|d| (0..d).map(move |i| (d, i))).collect();
            let of = |s: usize| {
                let far = move |(d, i): &(usize, usize)| knots[s + 1 + i] - knots[s + 1 + i - d];
                steps.iter().map(move |at| 1.0 / far(at))
            };
            (p..grid.count(k)).flat_map(of).collect()
        });
        let mut tree = Tree {
            grid,
            reach,
            inverse,
            poles,
            pieces: vec![],
            root: 0,
            ends: [None; 2],
            last: Mutex::new(None),
            girth: OnceLock::new(),
        };
        tree.ends = [0, 1].map(|end| tree.grid.pinched[end].then(|| tree.apex(end)));
        let cells = [0, 1].map(|k| tree.grid.cells(k));
        let mut rows = Vec::new();
        for v in cells[1].windows(2) {
            let row = cells[0]
                .windows(2)
                .map(|u| {
                    let rect = [(u[0], u[1]), (v[0], v[1])];
                    let net = tree.grid.bezier(rect, &tree.poles);
                    let pull = pull.as_ref().map(|w| tree.grid.bezier(rect, w));
                    let ways = tangents(&net, pull.as_ref());
                    tree.divide(rect, net, pull, ways, 0)
                })
                .collect();
            rows.push(tree.gather(row, 0));
        }
        tree.root = tree.gather(rows, 1);
        tree
    }

    /// The point at the start or end of `v`.
    fn apex(&self, end: usize) -> Apex {
        let (n, rows) = (self.grid.count(0), self.grid.count(1));
        let row = |j: usize| -> Vec<P> {
            let j = if end == 0 { j } else { rows - 1 - j };
            let pull = |i: usize| self.grid.weights.as_ref().map_or(1.0, |w| w[i]);
            let at = (j * n)..(j * n + n);
            at.map(|i| scale(&self.poles[i], &(1.0 / pull(i))))
                .collect()
        };
        let p = row(0)[0];
        let (from, to) = self.grid.reach(1);
        let (v, way) = [(from, 1.0), (to, -1.0)][end];
        // The surface leaves the point towards the poles next to it.
        let away: Vec<P> = row(1).iter().map(|q| sub(q, &p)).collect();
        let most = |of: &dyn Fn(&P) -> f64| -> P {
            let best = away.iter().max_by(|a, b| of(a).total_cmp(&of(b)));
            *best.unwrap()
        };
        let long = most(&norm);
        let up = cross(&long, &most(&|d| norm(&cross(&long, d))));
        let size = dot(&long, &long);
        let flat = norm(&up) > 1e-6 * size && {
            let n = unit(&up);
            away.iter().all(|d| dot(d, &n).abs() <= FLAT * size.sqrt())
        };
        let normal = flat.then(|| {
            let turns = away.windows(2).map(|w| cross(&sub(&w[1], &w[0]), &w[0]));
            let turn = turns.fold([0.0; 3], |s, t| add(&s, &t));
            scale(&unit(&up), &(dot(&turn, &up) * way).signum())
        });
        Apex { p, v, way, normal }
    }

    /// The points to which the surface runs.
    pub fn ends(&self) -> impl Iterator<Item = &Apex> {
        self.ends.iter().flatten()
    }

    /// How far the surface stays to one side of a plane through a point to which it runs,
    /// as a share of the distance from there, up to about `far` from it.
    pub(crate) fn clearance(&self, point: &P, normal: &P, far: f64) -> f64 {
        let Some(end) = self.ends().find(|e| e.p == *point) else {
            return 0.0;
        };
        let (n, rows) = (self.grid.count(0), self.grid.count(1));
        let breaks = self.grid.breaks(1);
        let first = if end.way > 0.0 {
            (breaks[0], breaks[1])
        } else {
            (breaks[breaks.len() - 2], breaks[breaks.len() - 1])
        };
        // Nothing else of it may come near.
        let mut todo = vec![self.root];
        while let Some(i) = todo.pop() {
            let piece = &self.pieces[i];
            let (lo, hi) = piece.rect[1];
            if lo >= first.0 && hi <= first.1 || piece.gap(point) > far {
                continue;
            }
            match piece.parts {
                Some(parts) => todo.extend(parts),
                None => return 0.0,
            }
        }
        // The first strip lies between these poles.
        let row = |j: usize| if end.way > 0.0 { j } else { rows - 1 - j };
        let poles = (1..=self.grid.degree[1]).flat_map(|j| (0..n).map(move |i| (j, i)));
        let heights = poles.map(|(j, i)| {
            let at = row(j) * n + i;
            let pull = self.grid.weights.as_ref().map_or(1.0, |w| w[at]);
            dot(
                &unit(&sub(&scale(&self.poles[at], &(1.0 / pull)), point)),
                normal,
            )
        });
        let (lo, hi) = heights.fold((f64::INFINITY, f64::NEG_INFINITY), |(lo, hi), x| {
            (lo.min(x), hi.max(x))
        });
        lo.max(-hi)
    }

    /// Half the shortest tangent along `v` that some points see.
    pub(crate) fn girth(&self) -> f64 {
        *self.girth.get_or_init(|| {
            let looks = |k: usize| -> Vec<f64> {
                let all = self.grid.breaks(k);
                let inner = |w: &[f64]| [0.0, 0.25, 0.5, 0.75].map(|x| w[0] + x * (w[1] - w[0]));
                all.windows(2).flat_map(inner).collect()
            };
            let (us, vs) = (looks(0), looks(1));
            let long = |u: &f64| {
                vs.iter()
                    .map(|v| norm(&self.tangents(*u, *v).1))
                    .fold(f64::INFINITY, f64::min)
            };
            0.5 * us.iter().map(long).fold(f64::INFINITY, f64::min)
        })
    }

    /// Largest curvature of a piece within `range` of `q`.
    fn bend(&self, piece: &Piece, q: &P, range: f64) -> f64 {
        let near = |(wane, end): (&f64, &Option<Apex>)| match end {
            Some(end) if *wane > 0.0 => {
                let room = dist(q, &end.p) - range;
                if room > 0.0 {
                    wane / room
                } else {
                    f64::INFINITY
                }
            }
            _ => 0.0,
        };
        let near = piece.wane.iter().zip(&self.ends).map(near);
        near.fold(piece.curvature, f64::max)
    }

    /// Join neighbouring pieces in pairs until one holds them all.
    fn gather(&mut self, mut pieces: Vec<usize>, k: usize) -> usize {
        while pieces.len() > 1 {
            let pairs = pieces.chunks(2);
            pieces = pairs
                .map(|pair| {
                    let &[a, b] = pair else { return pair[0] };
                    let [p, q] = [a, b].map(|i| &self.pieces[i]);
                    let mut rect = p.rect;
                    rect[k].1 = q.rect[k].1;
                    let (axis, cone) = p.hull(q);
                    let piece = Piece {
                        rect,
                        bounds: p.bounds.union(&q.bounds),
                        slab: None,
                        fan: None,
                        sides: [Bounds::empty(); 4],
                        axis,
                        cone,
                        curvature: p.curvature.max(q.curvature),
                        wane: [0, 1].map(|i| p.wane[i].max(q.wane[i])),
                        parts: Some([a, b]),
                        bends: OnceLock::new(),
                        middle: OnceLock::new(),
                    };
                    self.pieces.push(piece);
                    self.pieces.len() - 1
                })
                .collect();
        }
        pieces[0]
    }

    pub fn bounds(&self) -> Bounds {
        self.pieces[self.root].bounds
    }

    /// A box around what lies over these ranges of `u` and `v`.
    pub(crate) fn bounds_over(&self, part: [(f64, f64); 2]) -> Bounds {
        let mut out = Bounds::empty();
        let mut todo = vec![self.root];
        while let Some(i) = todo.pop() {
            let p = &self.pieces[i];
            let apart = |k: usize| p.rect[k].1 < part[k].0 || p.rect[k].0 > part[k].1;
            match p.parts {
                _ if apart(0) || apart(1) => {}
                Some(parts) => todo.extend(parts),
                None => out = out.union(&p.bounds),
            }
        }
        out
    }

    /// `ways` holds both tangents as `tangents` gives them.
    fn divide(
        &mut self,
        rect: [(f64, f64); 2],
        whole: Net,
        pull: Option<Net>,
        ways: [Net; 2],
        depth: usize,
    ) -> usize {
        let weight = |i: usize| {
            pull.as_ref()
                .map_or(1.0, |w| w[i / w[0].len()][i % w[0].len()][0])
        };
        let points = || {
            whole
                .iter()
                .flatten()
                .enumerate()
                .map(|(i, p)| scale(p, &(1.0 / weight(i))))
        };
        let mut bounds = Bounds::empty();
        points().for_each(|p| bounds.include(&p, 0.0));
        let heaviest = pull
            .iter()
            .flatten()
            .flatten()
            .map(|w| w[0])
            .reduce(f64::max)
            .unwrap_or(1.0);
        // Next to a point to which the surface runs, the tangent along `u` shrinks with
        // the distance from it. Divided by that it goes on giving a direction.
        let (from, to) = self.grid.reach(1);
        let meets = [rect[1].0 == from, rect[1].1 == to];
        let near = |i: &usize| meets[*i] && self.ends[*i].is_some();
        let near: Vec<usize> = (0..2).filter(near).collect();
        let end = match near[..] {
            [end] => self.ends[end].map(|apex| (end, apex)),
            _ => None,
        };
        let held = |net: &Net| end.map_or_else(|| net.clone(), |(end, _)| lowered(net, end));
        let along_u = held(&ways[0]);
        let tangents = [&along_u, &ways[1]];
        let flat = |n: Net| -> Vec<P> { n.into_iter().flatten().collect() };
        let [duu, dvu] = tangents.map(|t| flat(slope(t)));
        let [duv, dvv] = tangents.map(|t| flat(slope(&turned(t))));
        let fan = |d: &Net| -> (P, f64, f64) {
            let d = || d.iter().flatten();
            let axis = unit(&d().fold([0.0; 3], |s, x| add(&s, x)));
            let least = d().map(|x| dot(x, &axis)).fold(f64::INFINITY, f64::min);
            let sine = |x: &P| norm(&cross(x, &axis)) / norm(x);
            let widest = d().map(sine).fold(0.0, f64::max);
            (axis, least, if least > 0.0 { widest } else { 1.0 })
        };
        let ((tu, a, wu), (tv, b, wv)) = (fan(tangents[0]), fan(tangents[1]));
        let axis = unit(&cross(&tu, &tv));
        let turn = wu.asin() + wv.asin();
        let (mut cone, mut curvature, mut wane) = (2.0, f64::INFINITY, [0.0; 2]);
        // The tangents cross at an angle at least this far from none and half a turn.
        let lean = (dot(&tu, &tv).abs().acos() - turn).max(0.0);
        // A plane that holds two directions which leave another plane by little
        // is tilted by little, however much they fan out inside it.
        let lift = |d: &Net| {
            let sine = |x: &P| dot(x, &axis).abs() / norm(x);
            d.iter().flatten().map(sine).fold(0.0, f64::max)
        };
        let spread = (lift(tangents[0]) + lift(tangents[1])) / lean.sin();
        if spread < 1.0 && a > 0.0 && b > 0.0 && near.len() < 2 {
            cone = spread.asin();
            // Along the normal, the slope of a tangent times a function is that
            // of the tangent alone, times the function.
            let most = |d: &[P]| {
                let along_normal = |x: &P| dot(x, &axis).abs() + spread * norm(x);
                d.iter().map(along_normal).fold(0.0, f64::max) * heaviest * heaviest
            };
            let most_norm = |d: &[P]| d.iter().map(norm).fold(0.0, f64::max);
            let (mut round, mut twist) = (most(&duu), most(&duv));
            if end.is_none() {
                twist = twist.min(most(&dvu));
            }
            if let Some((end, Some(up))) = end.map(|(end, apex)| (end, apex.normal)) {
                // The height over the plane that touches the point starts as a square, so
                // the slopes across it can be divided by the distance once more.
                let slopes = |net: &Net| -> Net {
                    let height = |x: &P| [dot(x, &up), 0.0, 0.0];
                    let all: Net = net.iter().map(|r| r.iter().map(height).collect()).collect();
                    match all.len() {
                        1 => vec![vec![[0.0; 3]; all[0].len()]],
                        _ => lowered(&all, end),
                    }
                };
                let [along_u, along_v] = tangents.map(slopes);
                let tilt = most_norm(&flat(along_u.clone())) / a + most_norm(&flat(along_v)) / b;
                let tilt = tilt / lean.sin();
                let rise = most_norm(&flat(slope(&along_u)));
                round = (rise + tilt * most_norm(&duu)) * heaviest * heaviest;
            }
            let (l, m, n) = (round / (a * a), twist / (a * b), most(&dvv) / (b * b));
            curvature = (l.max(n) + m) / (1.0 - lean.cos());
            if let Some((
                end,
                Apex {
                    p, normal: None, ..
                },
            )) = end
            {
                let shifted: Net = (whole.iter().enumerate())
                    .map(|(j, r)| {
                        let wide = r.len();
                        let part = |(i, x): (usize, &P)| along(x, -weight(j * wide + i), &p);
                        r.iter().enumerate().map(part).collect()
                    })
                    .collect();
                let weights = 0..whole.len() * whole[0].len();
                let lightest = weights.map(weight).fold(f64::INFINITY, f64::min);
                wane[end] = curvature * most_norm(&flat(lowered(&shifted, end))) / lightest;
                curvature = 0.0;
            }
        }
        // Along the longer side, across, and out.
        let [x, y] = tangents.map(|t| t.iter().flatten().map(norm).fold(0.0, f64::max));
        let ahead = if x > y { tu } else { tv };
        let ahead = unit(&along(&ahead, -dot(&ahead, &axis), &axis));
        let own = [ahead, cross(&axis, &ahead), axis];
        let mut sides = [Bounds::empty(); 4];
        let slab = (cone < 1.0).then(|| {
            let mut b = Bounds::empty();
            let (m, n) = (whole[0].len(), whole.len());
            for (i, p) in points().enumerate() {
                let p = own.map(|t| dot(&t, &p));
                b.include(&p, 0.0);
                let on = [i % m == 0, i % m == m - 1, i < m, i / m == n - 1];
                let on = sides.iter_mut().zip(on).filter(|s| s.1);
                on.for_each(|s| s.0.include(&p, 0.0));
            }
            (own, b)
        });
        let fan = end.and_then(|(end, apex)| {
            let wide = whole[0].len();
            let others = || {
                points()
                    .skip((1 - end) * wide)
                    .take((whole.len() - 1) * wide)
            };
            let away = || others().map(|p| sub(&p, &apex.p));
            let axis = unit(&away().fold([0.0; 3], |s, d| add(&s, &unit(&d))));
            let turn = |d: P| norm(&cross(&d, &axis)).atan2(dot(&d, &axis));
            let half = away().map(turn).fold(0.0, f64::max);
            // Rounding must not leave a pole outside.
            (half < 1.5).then_some((apex.p, axis, half + 1e-9))
        });
        let at = self.pieces.len();
        self.pieces.push(Piece {
            rect,
            bounds,
            slab,
            fan,
            sides,
            axis,
            cone,
            curvature,
            wane,
            parts: None,
            bends: OnceLock::new(),
            middle: OnceLock::new(),
        });
        // Even so, a thick box says little about where the piece is.
        let far = |b: &Bounds| (b.hi[0] - b.lo[0]).max(b.hi[1] - b.lo[1]);
        let long = slab.is_some_and(|(_, b)| {
            let bend = curvature.max(wane[0].max(wane[1]) / far(&b));
            (b.hi[2] - b.lo[2]) * bend > THICK
        });
        if (cone > CONE || turn > FAN || long) && depth < 24 && at < PIECES {
            // Split across the direction in which the tangents change most. What only
            // makes them longer does not matter, unless they shrink to nothing and turn back.
            let k = if near.len() == 2 {
                1
            } else if cone > CONE || turn > FAN {
                let turns = |d: &[P], t: &P, least: f64| {
                    let part = |d: &P| {
                        if least > 0.0 {
                            norm(&cross(d, t))
                        } else {
                            norm(d)
                        }
                    };
                    d.iter().map(part).fold(0.0, f64::max)
                };
                let bend = |du: &[P], dv: &[P]| turns(du, &tu, a) / x + turns(dv, &tv, b) / y;
                (bend(&duv, &dvv) > bend(&duu, &dvu)) as usize
            } else {
                let swell = |d: &[P]| d.iter().map(|d| dot(d, &axis).abs()).fold(0.0, f64::max);
                (swell(&dvv) > swell(&duu)) as usize
            };
            let mid = 0.5 * (rect[k].0 + rect[k].1);
            let (mut low, mut high) = (rect, rect);
            low[k].1 = mid;
            high[k].0 = mid;
            let part = |net: Net| -> (Net, Net) {
                if k == 0 {
                    return net.into_iter().map(halves).unzip();
                }
                let (a, b): (Vec<_>, Vec<_>) = turned(&net).into_iter().map(halves).unzip();
                (turned(&a), turned(&b))
            };
            let ((a, b), (wa, wb)) = (part(whole), pull.map(part).unzip());
            let [mut us, mut vs] = ways;
            // Tangents belong to the whole range of a piece.
            let own = if k == 0 { &mut us } else { &mut vs };
            own.iter_mut().flatten().for_each(|d| *d = scale(d, &0.5));
            let ((ua, ub), (va, vb)) = (part(us), part(vs));
            let parts = [
                self.divide(low, a, wa, [ua, va], depth + 1),
                self.divide(high, b, wb, [ub, vb], depth + 1),
            ];
            self.pieces[at].parts = Some(parts);
            // A wide cone may still follow from its parts.
            let [p, q] = parts.map(|i| &self.pieces[i]);
            let ((axis, cone), curvature) = (p.hull(q), p.curvature.max(q.curvature));
            let wane = [0, 1].map(|i| p.wane[i].max(q.wane[i]));
            let piece = &mut self.pieces[at];
            (piece.curvature, piece.wane) = (curvature, wane);
            if cone < piece.cone {
                (piece.cone, piece.axis) = (cone, axis);
            }
        }
        at
    }

    /// `Grid::basis`.
    #[inline(always)]
    fn basis<const N: usize>(&self, k: usize, t: f64) -> Basis<N> {
        let (t, p) = (self.wrap(k, t), self.grid.degree[k]);
        let s = self.grid.span(k, t);
        let size = p * (p + 1) / 2;
        let own = &self.inverse[k][(s - p) * size..][..size];
        (self.grid).basis_in(k, t, s, |d, i| own[d * (d - 1) / 2 + i])
    }

    /// `Grid::wrap`.
    fn wrap(&self, k: usize, t: f64) -> f64 {
        if !self.grid.closed[k] {
            return t;
        }
        let (a, b) = self.reach[k];
        a + (t - a).rem_euclid(b - a)
    }

    fn local(&self, u: f64, v: f64) -> Local {
        // Most of the work is here, and most degrees are low.
        match self.grid.degree {
            [..=3, ..=1] => self.local_in::<4, 2>(u, v),
            [..=3, ..=3] => self.local_in::<4, 4>(u, v),
            [..=7, ..=1] => self.local_in::<8, 2>(u, v),
            [..=7, ..=7] => self.local_in::<8, 8>(u, v),
            _ => self.local_in::<{ MOST + 1 }, { MOST + 1 }>(u, v),
        }
    }

    fn local_in<const N: usize, const M: usize>(&self, u: f64, v: f64) -> Local {
        let a = self.basis::<N>(0, u);
        let b = self.basis::<M>(1, v);
        let row = self.grid.count(0);
        let mut s = [[[0.0; 3]; 3]; 3];
        let mut pull = [[0.0; 3]; 3];
        // Next to a point to which the surface runs, measure from that point. Then the
        // tangents keep their digits however short they get.
        let (tip, still) = match self.ends {
            [None, None] => (None, 0),
            _ => {
                let last = self.grid.count(1) - 1;
                let from = [b.first == 0, b.first + b.count > last];
                let end = (0..2).find(|i| from[*i] && self.ends[*i].is_some());
                let tip = end.and_then(|i| self.ends[i].as_ref()).map(|e| e.p);
                (tip, end.map_or(0, |i| [0, last][i]))
            }
        };
        let heavy = |i: usize| self.grid.weights.as_ref().map_or(1.0, |w| w[i]);
        for (j, y) in b.all().iter().enumerate() {
            let at = (b.first + j) * row + a.first;
            let mut c = [[0.0; 3]; 3];
            let mut put = |x: &[f64; 3], p: &P| {
                for m in 0..3 {
                    for k in 0..3 {
                        c[m][k] += x[m] * p[k];
                    }
                }
            };
            let poles = a.all().iter().zip(&self.poles[at..]);
            match tip {
                None => poles.for_each(|(x, p)| put(x, p)),
                Some(tip) if still != b.first + j => {
                    for (i, (x, p)) in poles.enumerate() {
                        put(x, &along(p, -heavy(at + i), &tip));
                    }
                }
                _ => {}
            }
            for m in 0..3 {
                for n in 0..3 - m {
                    s[m][n] = along(&s[m][n], y[n], &c[m]);
                }
            }
            for (x, w) in a
                .all()
                .iter()
                .zip(self.grid.weights.iter().flat_map(|w| &w[at..]))
            {
                for m in 0..3 {
                    for n in 0..3 - m {
                        pull[m][n] += x[m] * y[n] * w;
                    }
                }
            }
        }
        if self.grid.weights.is_some() {
            const ORDER: [(usize, usize); 6] = [(0, 0), (1, 0), (0, 1), (2, 0), (1, 1), (0, 2)];
            let sum = ORDER.map(|(m, n)| pull[m][n]);
            for k in 0..3 {
                let part = shares(&ORDER.map(|(m, n)| s[m][n][k]), &sum);
                ORDER
                    .iter()
                    .zip(part)
                    .for_each(|((m, n), x)| s[*m][*n][k] = x);
            }
        }
        Local {
            p: tip.map_or(s[0][0], |tip| add(&s[0][0], &tip)),
            su: s[1][0],
            sv: s[0][1],
            suu: s[2][0],
            suv: s[1][1],
            svv: s[0][2],
        }
    }

    /// Bounds on how sharply a piece bends towards the side of its normal and away from it.
    fn bends(&self, piece: &Piece) -> [f64; 2] {
        // Beside a point to which the surface runs, it is not known.
        if piece.fan.is_some() || piece.wane != [0.0; 2] {
            return [f64::INFINITY; 2];
        }
        *piece.bends.get_or_init(|| {
            let mut out = [0.0_f64; 2];
            for k in 0..PARTS * PARTS {
                let part = |(a, b): (f64, f64), i: usize| {
                    let at = |i: usize| a + (b - a) * i as f64 / PARTS as f64;
                    (at(i), at(i + 1))
                };
                let [u, v] = piece.rect;
                let own = self.bends_over([part(u, k % PARTS), part(v, k / PARTS)]);
                out = [0, 1].map(|i| out[i].max(own[i]));
            }
            out.map(|k| k.min(piece.curvature))
        })
    }

    /// The same over a small rectangle of parameters.
    fn bends_over(&self, rect: [(f64, f64); 2]) -> [f64; 2] {
        let unknown = [f64::INFINITY; 2];
        if self.grid.weights.is_some() {
            return unknown;
        }
        let net = self.grid.bezier(rect, &self.poles);
        let ways = tangents(&net, None);
        let middle = ways
            .each_ref()
            .map(|d| unit(&d.iter().flatten().fold([0.0; 3], |sum, x| add(&sum, x))));
        let axis = unit(&cross(&middle[0], &middle[1]));
        // The shortest tangents, and the widest angles they make with the middle ones.
        let least = [0, 1].map(|k| {
            let ahead = |x: &P| dot(x, &middle[k]);
            ways[k]
                .iter()
                .flatten()
                .map(ahead)
                .fold(f64::INFINITY, f64::min)
        });
        if least[0] <= 0.0 || least[1] <= 0.0 {
            return unknown;
        }
        let most = |k: usize, to: &P| {
            let sine = |x: &P| norm(&cross(x, to)) / norm(x);
            ways[k].iter().flatten().map(sine).fold(0.0, f64::max)
        };
        let turn = most(0, &middle[0]).asin() + most(1, &middle[1]).asin();
        let lean = (dot(&middle[0], &middle[1]).abs().acos() - turn).max(0.0);
        let lift = |k: usize| {
            let sine = |x: &P| dot(x, &axis).abs() / norm(x);
            ways[k].iter().flatten().map(sine).fold(0.0, f64::max)
        };
        let spread = (lift(0) + lift(1)) / lean.sin();
        if spread.is_nan() || spread >= 1.0 {
            return unknown;
        }
        let across = |net: &Net| slope(&turned(net));
        let bent = |net: Net, side: f64| {
            let ahead = |x: &P| side * dot(x, &axis) + spread * norm(x);
            net.iter().flatten().map(ahead).fold(0.0, f64::max)
        };
        let [a, b] = least;
        [1.0, -1.0].map(|side| {
            let own =
                (bent(slope(&ways[0]), side) / (a * a)).max(bent(across(&ways[1]), side) / (b * b));
            let twist = bent(across(&ways[0]), 1.0).max(bent(across(&ways[0]), -1.0));
            (own + twist / (a * b)) / (1.0 - lean.cos())
        })
    }

    /// How far `v` is from the nearer point to which the surface runs, and that point.
    fn from_end(&self, v: f64) -> Option<(f64, &Apex)> {
        let all = self.ends().map(|e| ((v - e.v) * e.way, e));
        all.min_by(|a, b| a.0.total_cmp(&b.0))
    }

    /// The tangent along `u` divided by the distance in `v` from the point to which the
    /// surface runs. It still has a length at the point itself.
    fn sideways(s: &Local, far: f64, end: &Apex) -> P {
        if far > 0.0 {
            scale(&s.su, &(1.0 / far))
        } else {
            scale(&s.suv, &end.way)
        }
    }

    /// The unit normal at a parameter.
    pub fn normal(&self, u: f64, v: f64) -> P {
        let s = self.local(u, v);
        match self.from_end(v) {
            Some((far, end)) => unit(&cross(&Self::sideways(&s, far, end), &s.sv)),
            None => unit(&cross(&s.su, &s.sv)),
        }
    }

    /// Where the line from `q` meets the surface squarely, starting from
    /// `(u, v)`. `None` if that leaves the surface.
    fn drop(
        &self,
        q: &P,
        mut u: f64,
        mut v: f64,
        mut first: Option<Local>,
    ) -> Option<(f64, f64, f64, P)> {
        let reach = self.reach;
        let mut last = f64::INFINITY;
        // Whether the last step left nothing but rounding.
        let mut done = false;
        let mut sharp = false;
        // Where the last step started, how far that was from `q`, and the step.
        let mut before: Option<([f64; 2], f64, [f64; 2])> = None;
        // Shorter steps need more of them.
        let (mut left, mut halved) = (20, 0);
        while left > 0 {
            left -= 1;
            let mut s = first.take().unwrap_or_else(|| self.local(u, v));
            let w = sub(q, &s.p);
            let end = self.from_end(v);
            // Where the parameters run unevenly, a step can end farther away than it began.
            // Then go half as far.
            if let Some((at, far, by)) = before.as_mut().filter(|b| norm(&w) > (1.0 + 1e-6) * b.1) {
                if norm(&w) - *far > 1e-9 * (norm(&s.p) + norm(q) + 1.0) {
                    *by = by.map(|x| 0.5 * x);
                    halved += 1;
                    left += (halved <= 20) as usize;
                    let to =
                        [0, 1].map(|k| self.wrap(k, at[k] + by[k]).clamp(reach[k].0, reach[k].1));
                    [u, v] = to;
                    (done, sharp, last) = (false, false, f64::INFINITY);
                    continue;
                }
            }
            let mut bends = [dot(&w, &s.suu), dot(&w, &s.suv), dot(&w, &s.svv)];
            if let Some((far, end)) = &end {
                s.su = Self::sideways(&s, *far, end);
                // Only the part along the normal counts in the end, and only that stays
                // finite. Next to the point take it from a little further on.
                let n = unit(&cross(&s.su, &s.sv));
                let least = 1e-7 * (reach[1].1 - reach[1].0);
                let near = (*far < least).then(|| self.local(u, end.v + end.way * least));
                let (b, far) = (near.as_ref().unwrap_or(&s), far.max(least));
                let d = dot(&w, &n);
                let part = |x: &P, k: f64| d * dot(&n, x) / k;
                bends = [
                    part(&b.suu, far * far),
                    part(&b.suv, far),
                    part(&b.svv, 1.0),
                ];
            }
            let (f, g) = (dot(&w, &s.su), dot(&w, &s.sv));
            let first = [dot(&s.su, &s.su), dot(&s.su, &s.sv), dot(&s.sv, &s.sv)];
            if done {
                let n = unit(&cross(&s.su, &s.sv));
                return Some((u, v, dot(&w, &n), n));
            }
            let mut h = [0, 1, 2].map(|i| first[i] - bends[i]);
            let mut newton = end.is_none();
            // Far from the surface, drop the bending term to keep descending.
            if h[0] <= 0.0 || h[0] * h[2] - h[1] * h[1] <= 0.01 * first[0] * first[2] {
                h = first;
                newton = false;
            }
            let det = h[0] * h[2] - h[1] * h[1];
            let du = (f * h[2] - g * h[1]) / det;
            let dv = (g * h[0] - f * h[1]) / det;
            let step = norm(&add(&scale(&s.su, &du), &scale(&s.sv, &dv)));
            let size = norm(&s.p) + norm(q) + 1.0;
            let (mut du, mut dv) = (du, dv);
            if end.is_none() && step > 1e-9 * size {
                // At a side of the surface from which both the way down and the step lead
                // out, go along the side. Where that ends, the surface is left for good.
                let out = |k: usize, at: f64, slope: f64, by: f64| {
                    let open = !self.grid.closed[k];
                    open && (at == reach[k].0 && slope < 0.0 && by < 0.0
                        || at == reach[k].1 && slope > 0.0 && by > 0.0)
                };
                let (past_u, past_v) = (out(0, u, f, du), out(1, v, g, dv));
                if past_u || past_v {
                    du = if past_u { 0.0 } else { f / h[0] };
                    dv = if past_v { 0.0 } else { g / h[2] };
                    let left = norm(&add(&scale(&s.su, &du), &scale(&s.sv, &dv)));
                    if left <= 1e-12 * size {
                        return None;
                    }
                }
            }
            let old = (u, v);
            let du = end.map_or(du, |(far, end)| {
                // A step to the side turns further around the point the closer it is.
                let far = far + end.way * dv;
                let most = 0.25 * (reach[0].1 - reach[0].0);
                if far > 0.0 {
                    (du / far).clamp(-most, most)
                } else {
                    0.0
                }
            });
            before = end.is_none().then_some(([u, v], norm(&w), [du, dv]));
            let to = (self.wrap(0, u + du), self.wrap(1, v + dv));
            u = to.0.clamp(reach[0].0, reach[0].1);
            v = to.1.clamp(reach[1].0, reach[1].1);
            let free = (u, v) == to;
            if (u, v) == old && step > 1e-9 * size {
                return None;
            }
            if step <= 1e-15 * size || (step <= 1e-12 * size && step >= 0.5 * last) {
                let n = unit(&cross(&s.su, &s.sv));
                return Some((old.0, old.1, dot(&w, &n), n));
            }
            // Each of Newton's steps is about the square of the one before.
            let next = step * (step / last).powi(2);
            done = sharp && newton && free && step < 0.01 * last && next <= 1e-17 * size;
            sharp = newton;
            last = step;
        }
        None
    }

    /// Closest distance to the outer rim along the sides of a piece on it, and
    /// where on the rim that is. Leaves out sides farther than `within`.
    fn rim(&self, q: &P, piece: &Piece, within: f64) -> (f64, [f64; 2]) {
        let mut best = (f64::INFINITY, [0.5; 2]);
        for k in (0..2).filter(|k| !self.grid.closed[*k]) {
            let ends = self.reach[k];
            let sides = [(piece.rect[k].0, ends.0), (piece.rect[k].1, ends.1)];
            for (i, (side, end)) in sides.into_iter().enumerate() {
                if let (1, Some(apex)) = (k, self.ends[i]) {
                    // The surface goes on past the point if it is flat there.
                    let d = dist(&apex.p, q);
                    if side == end && apex.normal.is_none() && d < best.0 {
                        best = (d, [0.5 * (piece.rect[0].0 + piece.rect[0].1), end]);
                    }
                    continue;
                }
                let far = |(to, _): &([P; 3], Bounds)| {
                    off(&piece.sides[2 * k + i], &to.map(|t| dot(&t, q))) > within
                };
                if side != end || piece.slab.as_ref().is_some_and(far) {
                    continue;
                }
                let (lo, hi) = piece.rect[1 - k];
                let at = |t: f64| {
                    if k == 0 {
                        self.local(end, t)
                    } else {
                        self.local(t, end)
                    }
                };
                let mut t = 0.5 * (lo + hi);
                for _ in 0..8 {
                    let s = at(t);
                    let d = if k == 0 { s.sv } else { s.su };
                    t = (t + dot(&sub(q, &s.p), &d) / dot(&d, &d)).clamp(lo, hi);
                }
                let d = dist(&at(t).p, q);
                if d < best.0 {
                    best = (d, if k == 0 { [end, t] } else { [t, end] });
                }
            }
        }
        best
    }

    pub fn foot(&self, q: &P) -> Foot {
        // Other threads may ask about the same surface. None waits for that.
        if let Some((p, f)) = self.last.try_lock().ok().and_then(|last| *last) {
            if p == *q {
                return f;
            }
        }
        let f = self.search(q, None);
        if let Ok(mut last) = self.last.try_lock() {
            *last = Some((*q, f));
        }
        f
    }

    /// How far a point is from the surface, at least.
    pub(crate) fn gap(&self, q: &P) -> f64 {
        self.pieces[self.root].gap(q)
    }

    /// `foot` where the answer is likely close to these parameters.
    pub(crate) fn foot_near(&self, q: &P, start: [f64; 2]) -> Foot {
        // Not stored, because rounding depends on the start, and answers may not depend on
        // earlier questions.
        self.search(q, Some(start))
    }

    fn search(&self, q: &P, start: Option<[f64; 2]>) -> Foot {
        let mut best: Option<(f64, f64, f64, P)> = None;
        // Least distance that could not be settled.
        let mut open = f64::INFINITY;
        let mut near = f64::INFINITY;
        let rounding = 1e-15 * (norm(q) + 1.0);
        let mut todo = vec![(0.0, self.root)];
        let mut closest = (f64::INFINITY, 0.5, 0.5);
        while let Some((gap, i)) = todo.pop() {
            // A point found on the surface stays the closest, but for rounding.
            if gap > near.min(open) || near <= rounding {
                continue;
            }
            let piece = &self.pieces[i];
            let within = |rect: &[(f64, f64); 2], at: &[f64; 2]| {
                (0..2).all(|k| at[k] >= rect[k].0 && at[k] <= rect[k].1)
            };
            if let Some(parts) = piece.parts {
                let mut next = parts.map(|k| (self.pieces[k].gap(q), k));
                // Look first where the start is, or else in the closer one.
                let [a, b] = [0, 1].map(|i| {
                    let rect = &self.pieces[next[i].1].rect;
                    start.is_some_and(|at| within(rect, &at))
                });
                if a && !b || a == b && next[0].0 < next[1].0 {
                    next.swap(0, 1);
                }
                todo.extend(next);
                continue;
            }
            let [mut u, mut v] = piece.rect.map(|(a, b)| 0.5 * (a + b));
            let start = start.filter(|at| within(&piece.rect, at));
            if let Some(at) = start {
                [u, v] = at;
            }
            for end in self.ends().filter(|_| start.is_none()) {
                // From a point the pieces are as long as they can be, so start beside `q`.
                let (a, b) = piece.rect[1];
                if a == end.v || b == end.v {
                    let long = sub(&self.local(u, a + b - end.v).p, &end.p);
                    let share = dot(&sub(q, &end.p), &long) / dot(&long, &long);
                    v = end.v + end.way * (b - a) * share.clamp(0.01, 1.0);
                }
            }
            if gap < closest.0 {
                closest = (gap, u, v);
            }
            let first = || {
                let plain = start.is_none() && self.ends().next().is_none();
                plain.then(|| piece.middle.get_or_init(|| self.local(u, v)).clone())
            };
            let inside = |&(u, v, _, _): &(f64, f64, f64, P)| {
                let [a, b] = piece.rect;
                u >= a.0 && u <= a.1 && v >= b.0 && v <= b.1
            };
            // A foot found earlier in this piece is its only one if it is close
            // compared with how sharply the piece bends.
            let mut found = match best.filter(inside) {
                Some(f) => Some(f),
                None => self.drop(q, u, v, first()).or_else(|| {
                    // A start that did not help says nothing about the piece.
                    let [u, v] = piece.rect.map(|(a, b)| 0.5 * (a + b));
                    start.and_then(|_| self.drop(q, u, v, None))
                }),
            };
            if let Some(f) = found {
                if f.2.abs() < near {
                    near = f.2.abs();
                    best = found;
                }
            }
            let away = |f: &Option<(f64, f64, f64, P)>| f.map_or(gap, |f| f.2.abs().max(gap));
            let mut far = away(&found) * self.bend(piece, q, away(&found)) > FAR;
            if far && piece.curvature.is_finite() {
                // This far out, look from more than one place.
                let [(a, b), (c, d)] = piece.rect;
                let quarter = |k: usize| {
                    let share = |k: usize| 0.25 + 0.5 * (k % 2) as f64;
                    self.drop(q, a + share(k) * (b - a), c + share(k / 2) * (d - c), None)
                };
                let side = |f: &(f64, f64, f64, P)| self.bends(piece)[(f.2 < 0.0) as usize];
                let sure = |f: &(f64, f64, f64, P)| away(&Some(*f)) * side(f) <= FARTHEST;
                far = !found.as_ref().is_some_and(sure);
                if found.is_none() || !far && !found.as_ref().is_some_and(inside) {
                    let mut other = None;
                    for f in (0..4).filter_map(quarter) {
                        other = Some(f);
                        if inside(&f) {
                            break;
                        }
                    }
                    if let Some(f) = other.filter(|f| found.is_none() || inside(f)) {
                        (found, far) = (other, !sure(&f));
                        if f.2.abs() < near {
                            (near, best) = (f.2.abs(), other);
                        }
                    }
                }
            }
            if far {
                open = open.min(gap);
            } else if !found.as_ref().is_some_and(inside) {
                let (d, at) = self.rim(q, piece, near.min(open));
                if d < open {
                    open = d;
                    closest = (0.0, at[0], at[1]);
                }
            }
        }
        match best {
            Some((u, v, distance, normal)) if near <= open => Foot {
                u,
                v,
                distance,
                normal,
                sure: true,
            },
            _ => {
                let (u, v, normal) = match best {
                    Some((u, v, d, n)) if d.abs() < open => (u, v, n),
                    _ => (closest.1, closest.2, self.normal(closest.1, closest.2)),
                };
                let side = best.map_or(1.0, |f| f.2.signum());
                Foot {
                    u,
                    v,
                    distance: side * open.min(near),
                    normal,
                    sure: false,
                }
            }
        }
    }

    /// Bound on how far the normal at the closest point turns as the query
    /// moves by `r`. It is `2` unless one gently bent sheet is all there is.
    pub fn normal_change(&self, q: &P, r: f64) -> f64 {
        const UNKNOWN: f64 = 2.0;
        let foot = self.foot(q);
        if !foot.sure {
            return UNKNOWN;
        }
        let d = foot.distance.abs();
        let range = d + 2.0 * r;
        let mut curvature: f64 = 0.0;
        let mut within = Vec::new();
        let mut rect = [(foot.u, foot.u), (foot.v, foot.v)];
        // On a closed surface, count from the foot both ways.
        let turn = [0, 1].map(|k| {
            let ends = self.reach[k];
            (ends.1 - ends.0) * self.grid.closed[k] as u8 as f64
        });
        let beside = |p: &Piece| {
            [(0, foot.u), (1, foot.v)].map(|(k, from)| {
                let (a, b) = p.rect[k];
                let laps = if turn[k] > 0.0 {
                    turn[k] * ((from - 0.5 * (a + b)) / turn[k]).round()
                } else {
                    0.0
                };
                (a + laps, b + laps)
            })
        };
        let steep = |p: &Piece| p.cone + dot(&p.axis, &foot.normal).clamp(-1.0, 1.0).acos() > 1.0;
        let mut todo = vec![self.root];
        while let Some(i) = todo.pop() {
            let p = &self.pieces[i];
            if p.gap(q) > range {
                continue;
            }
            // Look closer unless all of the piece is in range.
            let whole = p.bounds.corners().iter().all(|c| dist(c, q) <= range);
            if let (true, Some(parts)) = (steep(p) || !whole, p.parts) {
                todo.extend(parts);
                continue;
            }
            if steep(p) {
                return UNKNOWN;
            }
            if self.rim(q, p, range).0 <= range {
                return UNKNOWN;
            }
            curvature = curvature.max(self.bend(p, q, range));
            within.push(i);
            for (r, s) in rect.iter_mut().zip(&beside(p)) {
                *r = (r.0.min(s.0), r.1.max(s.1));
            }
        }
        // How far the query can get to either side, and how much the normal then turns.
        let mut turned = curvature * r / (1.0 - curvature * (d + r));
        if curvature * (d + r) > FAR {
            let mut most = [0.0_f64; 2];
            for i in within {
                let bends = self.bends(&self.pieces[i]);
                most = [0, 1].map(|k| most[k].max(bends[k]));
            }
            if foot.distance < 0.0 {
                most.reverse();
            }
            let bend = [most[0] * (d + r), most[1] * (r - d).max(0.0)];
            if !(bend[0].max(bend[1]) <= FARTHEST) {
                return UNKNOWN;
            }
            turned = [0, 1]
                .map(|k| most[k] * r / (1.0 - bend[k]))
                .into_iter()
                .fold(0.0, f64::max);
        }
        // Everything between the parts found must face the same way too, or
        // they could be separate sheets.
        let mut todo = vec![self.root];
        while let Some(i) = todo.pop() {
            let p = &self.pieces[i];
            let misses = |a: (f64, f64), b: (f64, f64), by: f64| a.0 + by >= b.1 || a.1 + by <= b.0;
            let apart = (0..2).any(|k| {
                let laps = [-turn[k], 0.0, turn[k]];
                laps.iter().all(|by| misses(p.rect[k], rect[k], *by))
            });
            if apart || !steep(p) {
                continue;
            }
            match p.parts {
                Some(parts) => todo.extend(parts),
                None => return UNKNOWN,
            }
        }

        turned
    }

    /// Tangents at a parameter.
    pub fn tangents(&self, u: f64, v: f64) -> (P, P) {
        let (_, su, sv) = self.point(u, v);
        (su, sv)
    }

    /// The point at a parameter, with its tangents.
    pub(crate) fn point(&self, u: f64, v: f64) -> (P, P, P) {
        let s = self.local(u, v);
        (s.p, s.su, s.sv)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// The same net with uneven weights.
    fn weighted(amplitude: f64) -> Tree {
        let even = wavy(amplitude);
        let mut draw = draws(11);
        let weights = even.poles.iter().map(|_| 0.6 + draw()).collect();
        let grid = Grid {
            weights: Some(Arc::new(weights)),
            ..even.grid
        };
        Tree::new(grid, even.poles)
    }

    fn wavy(amplitude: f64) -> Tree {
        let grid = Grid::uniform([3, 3], [6, 5]);
        let mut poles = Vec::new();
        for j in 0..5 {
            for i in 0..6 {
                let (x, y) = (grid.greville(0, i), grid.greville(1, j));
                let wave = (1.3 * i as f64 + 0.4).sin() * (0.9 * j as f64 - 0.3).cos();
                poles.push([40.0 * x, 30.0 * y, 12.0 + amplitude * wave]);
            }
        }
        Tree::new(grid, poles)
    }

    fn draws(seed: u64) -> impl FnMut() -> f64 {
        let mut s = seed;
        move || {
            s = s
                .wrapping_mul(6364136223846793005)
                .wrapping_add(1442695040888963407);
            (s >> 11) as f64 / (1u64 << 53) as f64
        }
    }

    /// Against the nearest of many points of the surface.
    #[test]
    fn closest_points_are_closest() {
        let even = [0.0, 3.0, 12.0].map(|a| (a, wavy(a)));
        for (amplitude, tree) in even.into_iter().chain([(6.0, weighted(6.0))]) {
            let [a, b] = [0, 1].map(|k| tree.grid.reach(k));
            let n = 300;
            let mut cloud = Vec::new();
            for i in 0..=n {
                for j in 0..=n {
                    let t = |(a, b): (f64, f64), i: usize| a + (b - a) * i as f64 / n as f64;
                    cloud.push(tree.local(t(a, i), t(b, j)).p);
                }
            }
            // No point of the surface is further than this from the cloud.
            let steps = cloud.windows(2).chain(cloud.windows(n + 2));
            let near_steps = steps.filter(|w| w.len() > 2 || dist(&w[0], &w[1]) < 20.0);
            let spacing = near_steps
                .map(|w| dist(&w[0], &w[w.len() - 1]))
                .fold(0.0, f64::max);
            let mut draw = draws(7);
            let mut settled = 0;
            for _ in 0..1000 {
                let q = [
                    60.0 * draw() - 10.0,
                    50.0 * draw() - 10.0,
                    40.0 * draw() - 8.0,
                ];
                let f = tree.foot(&q);
                let near = cloud
                    .iter()
                    .map(|p| dist(p, &q))
                    .fold(f64::INFINITY, f64::min);
                assert!(f.distance.abs() <= near + 1e-12, "{q:?}: {f:?} but {near}");
                if f.sure {
                    settled += 1;
                    let most = f.distance.hypot(spacing);
                    assert!(near <= most, "{q:?}: {f:?} but {near}");
                    let p = tree.local(f.u, f.v).p;
                    assert!(dist(&along(&p, f.distance, &f.normal), &q) < 1e-11);
                }
            }
            println!(
                "amplitude {amplitude}: {settled} of 1000 settled, {} pieces",
                tree.pieces.len()
            );
        }
    }

    /// The bound on the normal's turn holds for nearby queries.
    /// A side that shrinks to a point halfway and opens again.
    #[test]
    fn a_collapsed_row_stays_small() {
        let grid = Grid::uniform([1, 1], [2, 2]);
        let [a, b] = [[-1.0, -1.0, 0.0], [1.0, -1.0, 0.0]];
        let up = |p: P| [-3.0 * p[0], -3.0 * p[1], 8.0];
        let tree = Tree::new(grid, vec![a, b, up(a), up(b)]);
        assert!(tree.pieces.len() < 5000, "{} pieces", tree.pieces.len());
    }

    /// A surface turned around the z axis: `outline` gives the radius and the height over
    /// `v`. It goes around by this much, or closes if that is all the way.
    fn turned_about(
        outline: &dyn Fn(f64) -> [f64; 2],
        (from, to): (f64, f64),
        turn: Option<f64>,
        closed: bool,
        pinched: [bool; 2],
    ) -> Tree {
        const N: usize = 7;
        let ring = std::f64::consts::TAU;
        let even = |a: f64, b: f64, n: usize| -> Vec<(f64, usize)> {
            (0..=n)
                .map(|i| (a + (b - a) * i as f64 / n as f64, 1))
                .collect()
        };
        let around = even(0.0, turn.unwrap_or(ring), 24);
        let up = even(from, to, 20);
        let mut grid = Grid::between([N, N], [&around, &up], [turn.is_none(), closed]);
        grid.pinched = pinched;
        let [mu, mv] = [0, 1].map(|k| (grid.nodes(k), grid.fit(k)));
        let mix = |(nodes, fit): &(Vec<f64>, Vec<Vec<f64>>), i: usize, f: &dyn Fn(f64) -> f64| {
            let row = &fit[i % fit.len()];
            nodes.iter().zip(row).map(|(t, w)| w * f(*t)).sum::<f64>()
        };
        let mut poles = Vec::new();
        for j in 0..grid.count(1) {
            let r = mix(&mv, j, &|v| outline(v)[0]);
            let r = if j == 0 && pinched[0] || j + 1 == grid.count(1) && pinched[1] {
                0.0
            } else {
                r
            };
            let h = mix(&mv, j, &|v| outline(v)[1]);
            for i in 0..grid.count(0) {
                poles.push([r * mix(&mu, i, &f64::cos), r * mix(&mu, i, &f64::sin), h]);
            }
        }
        Tree::new(grid, poles)
    }

    /// Balls, cones and rings from nets that run to a point or close both ways, against
    /// their formulas.
    #[test]
    fn nets_run_to_points() {
        let half = std::f64::consts::FRAC_PI_2;
        let ball = |v: f64| [5.0 * v.cos(), 5.0 * v.sin()];
        let cone = |v: f64| [0.6 * v, 0.8 * v];
        let ring = |v: f64| [5.0 + 2.0 * v.cos(), 2.0 * v.sin()];
        let whole = turned_about(&ball, (-half, half), None, false, [true; 2]);
        let part = turned_about(&ball, (0.2, half), Some(1.3), false, [false, true]);
        let tip = turned_about(&cone, (0.0, 9.0), None, false, [true, false]);
        let slice = turned_about(&cone, (0.0, 9.0), Some(1.3), false, [true, false]);
        let tube = turned_about(&ring, (0.0, 4.0 * half), None, true, [false; 2]);
        let far = |q: &P| (norm(q) - 5.0, unit(q));
        let off_cone = |q: &P| {
            let r = q[0].hypot(q[1]);
            let n = [0.8 * q[0] / r, 0.8 * q[1] / r, -0.6];
            (0.8 * r - 0.6 * q[2], n)
        };
        let off_ring = |q: &P| {
            let r = q[0].hypot(q[1]);
            let w = [q[0] * (1.0 - 5.0 / r), q[1] * (1.0 - 5.0 / r), q[2]];
            (norm(&w) - 2.0, unit(&w))
        };
        type Exact<'a> = &'a dyn Fn(&P) -> (f64, P);
        let all: [(&str, &Tree, Exact, usize); 5] = [
            ("ball", &whole, &far, 300),
            ("part of a ball", &part, &far, 40),
            ("cone", &tip, &off_cone, 100),
            ("part of a cone", &slice, &off_cone, 20),
            ("ring", &tube, &off_ring, 100),
        ];
        for (name, tree, exact, least) in all {
            println!("{name}: {} pieces", tree.pieces.len());
            assert!(tree.pieces.len() < 40_000);
            let mut draw = draws(5);
            let (mut settled, mut bounded) = (0, 0);
            let mut looks = Vec::new();
            for _ in 0..1000 {
                looks.push([0; 3].map(|_| 16.0 * draw() - 8.0));
            }
            // Beside and over the points themselves.
            for k in 0..200 {
                let r = 10.0_f64.powf(-12.0 * draw());
                let (sin, cos) = (6.0 * draw()).sin_cos();
                let h = [5.0, -5.0, 5.3, 4.8, 0.0, 0.1][k % 6];
                looks.push([r * cos, r * sin, h]);
            }
            for q in &looks {
                let f = tree.foot(q);
                let (d, n) = exact(q);
                if !f.sure {
                    // The distance is still no longer than that to a point of the net.
                    let near = dist(&tree.local(f.u, f.v).p, q);
                    assert!(f.distance.abs() <= near + 1e-10, "{name} {q:?}: {f:?}");
                    continue;
                }
                settled += 1;
                assert!(
                    (f.distance - d).abs() < 1e-9,
                    "{name} {q:?}: {f:?}, not {d}"
                );
                assert!(
                    dist(&f.normal, &n) < 1e-7 || d.abs() < 1e-9 && name.contains("cone"),
                    "{name} {q:?}: {f:?}, not {n:?}"
                );
                for r in [1.0, 0.1, 1e-3] {
                    let bound = tree.normal_change(q, r);
                    if bound >= 2.0 {
                        continue;
                    }
                    bounded += 1;
                    for _ in 0..4 {
                        let d = [0; 3].map(|_| draw() - 0.5);
                        let x = along(q, r / norm(&d), &d);
                        let g = tree.foot(&x);
                        let turn = dist(&f.normal, &g.normal);
                        assert!(
                            g.sure && turn <= bound + 1e-9,
                            "{name} {q:?} {r}: {turn} over {bound}"
                        );
                    }
                }
            }
            println!("{name}: {settled} settled, {bounded} bounded");
            assert!(settled > least && bounded > least);
        }
        // Over its poles the ball is as good as anywhere.
        let bound = whole.normal_change(&[0.0, 1e-9, 5.1], 0.1);
        assert!(bound < 0.05, "{bound}");
        assert!(tip.normal_change(&[0.0, 0.0, 0.0], 0.1) >= 2.0);
    }

    #[test]
    fn normals_turn_no_more_than_the_bound() {
        for tree in [wavy(6.0), weighted(6.0)] {
            turns_no_more(&tree);
        }
    }

    fn turns_no_more(tree: &Tree) {
        let mut draw = draws(3);
        let mut bounded = 0;
        for _ in 0..3000 {
            let q = [40.0 * draw(), 30.0 * draw(), 40.0 * draw() - 8.0];
            let r = 2.0 * draw() * draw();
            let bound = tree.normal_change(&q, r);
            if bound >= 2.0 {
                continue;
            }
            bounded += 1;
            let f = tree.foot(&q);
            for _ in 0..10 {
                let d = [draw() - 0.5, draw() - 0.5, draw() - 0.5];
                let g = tree.foot(&along(&q, r / norm(&d), &d));
                let turn = dist(&f.normal, &g.normal);
                assert!(
                    g.sure && turn <= bound + 1e-12,
                    "{q:?} {r}: {turn} over {bound}"
                );
                let moved = (f.distance - g.distance).abs();
                assert!(moved <= r + 1e-12);
            }
        }
        println!("{bounded} of 3000 bounded");
        assert!(bounded > 300);
    }

    /// Weights make an exact ball, and the bounds on how it bends are close.
    #[test]
    fn a_weighted_net_is_a_ball() {
        let c = std::f64::consts::FRAC_1_SQRT_2;
        // A quarter turn, by a quarter of the way up and stopping short of the pole.
        let arc = |to: f64| {
            let half = 0.5 * to;
            let far = 1.0 / half.cos();
            let at = |t: f64, r: f64| [r * t.cos(), r * t.sin()];
            ([at(0.0, 1.0), at(half, far), at(to, 1.0)], half.cos())
        };
        let ((around, w), (up, x)) = (arc(2.0 * c.acos()), arc(1.0));
        let (mut poles, mut weights) = (vec![], vec![]);
        for (j, q) in up.iter().enumerate() {
            for (i, p) in around.iter().enumerate() {
                poles.push([5.0 * p[0] * q[0], 5.0 * p[1] * q[0], 5.0 * q[1]]);
                weights.push([1.0, w, 1.0][i] * [1.0, x, 1.0][j]);
            }
        }
        let grid = Grid {
            weights: Some(Arc::new(weights)),
            ..Grid::uniform([2, 2], [3, 3])
        };
        let tree = Tree::new(grid.clone(), poles.clone());
        let leaves = tree.pieces.iter().filter(|p| p.parts.is_none());
        let worst = leaves.map(|p| p.curvature).fold(0.0, f64::max);
        assert!(worst >= 0.2 && worst < 0.5);
        for q in [[3.0, 2.0, 1.0], [4.0, 4.0, 2.5]] {
            let f = tree.foot(&q);
            assert!(f.sure && (f.distance - (norm(&q) - 5.0)).abs() < 1e-13);
            assert!(dist(&f.normal, &unit(&q)) < 1e-13);
            let sum = |s: P, (i, w): (usize, [f64; 6])| along(&s, w[3], &poles[i]);
            let bend = grid.weights2(f.u, f.v).into_iter().fold([0.0; 3], sum);
            assert!(dist(&bend, &tree.local(f.u, f.v).suu) < 1e-12);
        }
    }
}
