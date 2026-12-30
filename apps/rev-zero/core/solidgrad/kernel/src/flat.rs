//! Freeform sides of a profile with plain numbers, for checks.
//!
//! A side is divided into bits that never turn back. All questions are settled by the
//! control points around a bit, so no crossing is overlooked between samples.

use crate::spline::Grid;
use std::f64::consts::PI;

type Q = [f64; 2];

fn sub(a: Q, b: Q) -> Q {
    [a[0] - b[0], a[1] - b[1]]
}
fn mean(a: Q, b: Q) -> Q {
    [0.5 * (a[0] + b[0]), 0.5 * (a[1] + b[1])]
}
fn dot(a: Q, b: Q) -> f64 {
    a[0] * b[0] + a[1] * b[1]
}
fn cross(a: Q, b: Q) -> f64 {
    a[0] * b[1] - a[1] * b[0]
}
fn len(a: Q) -> f64 {
    a[0].hypot(a[1])
}

/// Part of a side, inside the hull of its control points and with directions between
/// those of its control polygon.
#[derive(Clone, Debug)]
pub(crate) struct Bit {
    net: Vec<Q>,
    /// Centre, radius, start angle and signed sweep, if it is part of a circle.
    arc: Option<(Q, f64, f64, f64)>,
}

impl Bit {
    pub fn line(a: Q, b: Q) -> Self {
        Bit {
            net: vec![a, b],
            arc: None,
        }
    }

    /// Bits of an arc that turn by less than a right angle.
    pub fn arcs((c, r, from, sweep): (Q, f64, f64, f64)) -> Vec<Self> {
        let n = (sweep.abs() / 1.0).ceil().max(1.0);
        (0..n as usize)
            .map(|k| Bit::arc((c, r, from + sweep * k as f64 / n, sweep / n)))
            .collect()
    }

    fn arc((c, r, from, sweep): (Q, f64, f64, f64)) -> Self {
        let at = |t: f64, r: f64| [c[0] + r * t.cos(), c[1] + r * t.sin()];
        let tip = at(from + 0.5 * sweep, r / (0.5 * sweep).cos());
        Bit {
            net: vec![at(from, r), tip, at(from + sweep, r)],
            arc: Some((c, r, from, sweep)),
        }
    }

    fn halves(&self) -> [Bit; 2] {
        if let Some((c, r, from, sweep)) = self.arc {
            let half = 0.5 * sweep;
            return [
                Bit::arc((c, r, from, half)),
                Bit::arc((c, r, from + half, half)),
            ];
        }
        let mut c = self.net.clone();
        let mut low = vec![c[0]];
        for left in (1..c.len()).rev() {
            for i in 0..left {
                c[i] = mean(c[i], c[i + 1]);
            }
            low.push(c[0]);
        }
        [low, c].map(|net| Bit { net, arc: None })
    }

    fn ends(&self) -> [Q; 2] {
        [self.net[0], self.net[self.net.len() - 1]]
    }

    fn span(&self, way: Q) -> [f64; 2] {
        let far = |e: [f64; 2], p: &Q| [e[0].min(dot(*p, way)), e[1].max(dot(*p, way))];
        self.net.iter().fold([f64::INFINITY, -f64::INFINITY], far)
    }

    fn size(&self) -> f64 {
        let [x, y] = [[1.0, 0.0], [0.0, 1.0]].map(|w| self.span(w));
        (x[1] - x[0]).max(y[1] - y[0])
    }

    fn steps(&self) -> impl Iterator<Item = Q> + '_ {
        let steps = self.net.windows(2).map(|w| sub(w[1], w[0]));
        steps.filter(|d| *d != [0.0; 2])
    }

    /// Whether a line separates two bits by more than `clear`.
    fn apart(&self, o: &Bit, clear: f64) -> bool {
        let square = |b: &Bit| {
            let [p, q] = b.ends();
            let d = sub(q, p);
            [d[1], -d[0]]
        };
        let ways = [[1.0, 0.0], [0.0, 1.0], square(self), square(o)];
        ways.into_iter().any(|w| {
            let l = len(w);
            if l == 0.0 {
                return false;
            }
            let ([a, b], [c, d]) = (self.span(w), o.span(w));
            (c - b).max(a - d) > clear * l
        })
    }

    /// Distance to the nearest point.
    fn distance(&self, p: Q, best: &mut f64, depth: usize) {
        let away = |i: usize| {
            let mut w = [0.0; 2];
            w[i] = 1.0;
            let [a, b] = self.span(w);
            (a - p[i]).max(p[i] - b).max(0.0)
        };
        if away(0).hypot(away(1)) >= *best {
            return;
        }
        let [a, b] = self.ends();
        *best = best.min(len(sub(p, a))).min(len(sub(p, b)));
        let d = sub(b, a);
        let l = len(d);
        // How far the bit strays from its chord.
        let off = |q: &Q| cross(d, sub(*q, a)).abs() / l;
        let thick = self.net.iter().map(off).fold(0.0, f64::max);
        if l > 0.0 && thick <= 1e-4 * l && forward(&[self]) {
            // Nearly straight, so follow it to the point where `p` lies square to it.
            let mut near = self.clone();
            // As many halves as there are digits.
            for _ in 0..52 {
                let [x, y] = near.halves();
                let n = x.net.len();
                let (m, way) = (x.net[n - 1], sub(x.net[n - 1], x.net[n - 2]));
                near = if dot(sub(p, m), way) > 0.0 { y } else { x };
            }
            *best = best.min(len(sub(p, near.ends()[0])));
            return;
        }
        if depth < 52 {
            let halves = self.halves();
            halves.iter().for_each(|h| h.distance(p, best, depth + 1));
        }
    }

    /// The angle by which the bit turns around a point.
    fn around(&self, p: Q, depth: usize) -> f64 {
        let seen: Vec<Q> = self.net.iter().map(|q| sub(*q, p)).collect();
        if depth == 60 || fits(&seen) {
            let (a, b) = (seen[0], seen[seen.len() - 1]);
            return cross(a, b).atan2(dot(a, b));
        }
        let halves = self.halves();
        halves.iter().map(|h| h.around(p, depth + 1)).sum()
    }
}

/// Whether all directions lie well within a half turn.
fn fits(ways: &[Q]) -> bool {
    let unit = |w: Q| {
        let l = len(w);
        [w[0] / l, w[1] / l]
    };
    let add = |s: Q, w: &Q| [s[0] + unit(*w)[0], s[1] + unit(*w)[1]];
    let sum = ways.iter().fold([0.0; 2], add);
    if len(sum) < 1e-6 {
        return false;
    }
    let turn = |w: &Q| cross(sum, *w).atan2(dot(sum, *w));
    let far = |e: [f64; 2], w: &Q| [e[0].min(turn(w)), e[1].max(turn(w))];
    let [lo, hi] = ways.iter().fold([f64::INFINITY, -f64::INFINITY], far);
    hi - lo < PI - 1e-4
}

/// Whether bits that follow each other all go forward in some direction. They then
/// have nothing in common but the points where one leads into the next.
fn forward(bits: &[&Bit]) -> bool {
    let steps: Vec<Q> = bits.iter().flat_map(|b| b.steps()).collect();
    fits(&steps)
}

/// Where two bits come closer than `clear`, outside the discs `known`, each given by its
/// centre and radius. If the first bit leads into the second, that point does not count.
fn meet(a: &Bit, b: &Bit, joint: bool, clear: f64, known: &[(Q, f64)]) -> Option<Q> {
    if joint && forward(&[a, b]) || !joint && a.apart(b, clear) {
        return None;
    }
    let inside = |b: &Bit, (c, r): &(Q, f64)| b.net.iter().all(|p| len(sub(*p, *c)) <= *r);
    if known.iter().any(|k| inside(a, k) && inside(b, k)) {
        return None;
    }
    let sizes = [a.size(), b.size()];
    if sizes[0].max(sizes[1]) < 0.1 * clear {
        return Some(a.ends()[1]);
    }
    if joint {
        let ([p, q], [r, s]) = (a.halves(), b.halves());
        return meet(&q, &r, true, clear, known)
            .or_else(|| meet(&p, &r, false, clear, known))
            .or_else(|| meet(&p, &s, false, clear, known))
            .or_else(|| meet(&q, &s, false, clear, known));
    }
    if sizes[0] > sizes[1] {
        let halves = a.halves();
        halves.iter().find_map(|h| meet(h, b, false, clear, known))
    } else {
        let halves = b.halves();
        halves.iter().find_map(|h| meet(a, h, false, clear, known))
    }
}

/// Where two sides meet away from the corners at which one leads into the other:
/// whether the first leads into the second, and the second into the first. What lies
/// inside the discs `known` does not count.
pub(crate) fn sides_meet(
    a: &[Bit],
    b: &[Bit],
    leads: [bool; 2],
    clear: f64,
    known: &[(Q, f64)],
) -> Option<Q> {
    for (i, p) in a.iter().enumerate() {
        for (j, q) in b.iter().enumerate() {
            let found = if leads[0] && i + 1 == a.len() && j == 0 {
                meet(p, q, true, clear, known)
            } else if leads[1] && j + 1 == b.len() && i == 0 {
                meet(q, p, true, clear, known)
            } else {
                meet(p, q, false, clear, known)
            };
            if found.is_some() {
                return found;
            }
        }
    }
    None
}

/// A freeform side.
#[derive(Debug)]
pub(crate) struct Flat {
    grid: Grid,
    poles: Vec<Q>,
    bits: Vec<Bit>,
}

impl Flat {
    /// `None` if the side stops somewhere on its way.
    pub fn new(degree: usize, knots: &[(f64, usize)], poles: Vec<Q>) -> Option<Self> {
        let grid = Grid::between([degree, 1], [knots, &[(0.0, 1), (1.0, 1)]], [false; 2]);
        let breaks = grid.breaks(0);
        let whole = |w: &[f64]| Bit {
            net: grid.controls(0, w[0], w[1], &poles),
            arc: None,
        };
        // Halve what turns too far, last to first.
        let mut todo: Vec<(Bit, usize)> = breaks.windows(2).map(|w| (whole(w), 0)).collect();
        todo.reverse();
        // Also two halves at least, so that a loop has distinct ends.
        if todo.len() == 1 {
            let [a, b] = todo[0].0.halves();
            todo = vec![(b, 1), (a, 1)];
        }
        let mut bits = Vec::new();
        while let Some((bit, depth)) = todo.pop() {
            // A pole on its neighbour can stop the curve at its end.
            let n = bit.net.len();
            let stops = bit.net[0] == bit.net[1] || bit.net[n - 1] == bit.net[n - 2];
            if stops {
                return None;
            }
            if forward(&[&bit]) {
                bits.push(bit);
            } else if depth == 40 {
                return None;
            } else {
                let [a, b] = bit.halves();
                todo.extend([(b, depth + 1), (a, depth + 1)]);
            }
        }
        Some(Flat { grid, poles, bits })
    }

    /// The side walked backwards.
    pub fn reversed(&self) -> Self {
        let mut poles = self.poles.clone();
        poles.reverse();
        let mut bits = self.bits.clone();
        bits.reverse();
        bits.iter_mut().for_each(|b| b.net.reverse());
        Flat {
            grid: self.grid.reversed(),
            poles,
            bits,
        }
    }

    pub fn bits(&self) -> &[Bit] {
        &self.bits
    }

    /// The point and the derivative at a share of the knots.
    pub fn at(&self, share: f64) -> (Q, Q) {
        let breaks = self.grid.breaks(0);
        let (a, b) = (breaks[0], breaks[breaks.len() - 1]);
        let (first, row) = self.grid.row(0, a + share * (b - a));
        let sum = |k: usize| {
            let part = |s: Q, (w, p): (&[f64; 3], &Q)| [s[0] + w[k] * p[0], s[1] + w[k] * p[1]];
            row.iter().zip(&self.poles[first..]).fold([0.0; 2], part)
        };
        (sum(0), sum(1).map(|x| x * (b - a)))
    }

    pub fn heading(&self, share: f64) -> Q {
        let (_, d) = self.at(share);
        let l = len(d);
        d.map(|x| x / l)
    }

    /// The corners of a box around the side.
    pub fn bounds(&self) -> [Q; 2] {
        let spans = [[1.0, 0.0], [0.0, 1.0]].map(|w| {
            let far = |e: [f64; 2], b: &Bit| {
                let [lo, hi] = b.span(w);
                [e[0].min(lo), e[1].max(hi)]
            };
            self.bits.iter().fold([f64::INFINITY, -f64::INFINITY], far)
        });
        [[spans[0][0], spans[1][0]], [spans[0][1], spans[1][1]]]
    }

    /// The least value of a coordinate on the side, to within `slack`.
    pub fn least(&self, k: usize, slack: f64) -> f64 {
        let mut way = [0.0; 2];
        way[k] = 1.0;
        let mut best = f64::INFINITY;
        let mut todo = self.bits.clone();
        while let Some(b) = todo.pop() {
            best = best.min(b.ends()[0][k]).min(b.ends()[1][k]);
            if b.span(way)[0] < best - slack {
                todo.extend(b.halves());
            }
        }
        best
    }

    /// Whether a coordinate is positive all the way between the ends of the side, where it
    /// may be zero.
    pub fn stays_above(&self, k: usize) -> bool {
        let n = self.bits.len();
        let bits = self.bits.iter().enumerate();
        let mut todo: Vec<_> = bits
            .map(|(i, b)| (b.clone(), i == 0, i + 1 == n, 0))
            .collect();
        while let Some((bit, first, last, depth)) = todo.pop() {
            let end = bit.net.len() - 1;
            let inner = bit.net[first as usize..=end - last as usize].iter();
            if inner.into_iter().all(|q| q[k] > 0.0) {
                continue;
            }
            if depth == 40 {
                return false;
            }
            let [a, b] = bit.halves();
            todo.extend([(a, first, false, depth + 1), (b, false, last, depth + 1)]);
        }
        true
    }

    /// Twice the area swept from the origin.
    pub fn area(&self) -> f64 {
        // `x dy - y dx` has a degree one less than twice that of the side.
        let rule = crate::measure::gauss(self.grid.degree[0]);
        let breaks = self.grid.breaks(0);
        let (a, b) = (breaks[0], breaks[breaks.len() - 1]);
        let part = |w: &[f64]| -> f64 {
            let [lo, hi] = [w[0], w[1]].map(|t| (t - a) / (b - a));
            let term = |(x, k): &(f64, f64)| {
                let (p, d) = self.at(0.5 * (lo + hi) + 0.5 * (hi - lo) * x);
                0.5 * (hi - lo) * k * cross(p, d)
            };
            rule.iter().map(term).sum()
        };
        breaks.windows(2).map(part).sum()
    }

    /// A length that is at most that of the side.
    pub fn length(&self) -> f64 {
        let chord = |b: &Bit| len(sub(b.ends()[1], b.ends()[0]));
        self.bits.iter().map(chord).sum()
    }

    pub fn distance(&self, p: Q) -> f64 {
        let mut best = f64::INFINITY;
        self.bits.iter().for_each(|b| b.distance(p, &mut best, 0));
        best
    }

    /// The angle by which the side turns around a point.
    pub fn around(&self, p: Q) -> f64 {
        self.bits.iter().map(|b| b.around(p, 0)).sum()
    }

    /// Where the side meets itself. If it is a whole loop, its end leads into its start.
    pub fn meets_itself(&self, whole: bool, clear: f64) -> Option<Q> {
        let n = self.bits.len();
        for i in 0..n {
            for j in i + 1..n {
                let (a, b) = (&self.bits[i], &self.bits[j]);
                let around = whole && i == 0 && j + 1 == n;
                let found = match (j == i + 1, around) {
                    // Two bits that share both ends.
                    (true, true) => {
                        let ([p, q], [r, s]) = (a.halves(), b.halves());
                        sides_meet(&[p, q], &[r, s], [true, true], clear, &[])
                    }
                    (true, false) => meet(a, b, true, clear, &[]),
                    (false, true) => meet(b, a, true, clear, &[]),
                    _ => meet(a, b, false, clear, &[]),
                };
                if found.is_some() {
                    return found;
                }
            }
        }
        None
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn bezier(poles: &[Q]) -> Flat {
        Flat::new(poles.len() - 1, &[(0.0, 1), (1.0, 1)], poles.to_vec()).unwrap()
    }

    #[test]
    fn loops_and_cusps_are_found() {
        let clear = 1e-6;
        let bump = bezier(&[[0.0, 0.0], [1.0, 2.0], [2.0, 2.0], [3.0, 0.0]]);
        assert!(bump.meets_itself(false, clear).is_none());
        let knot = bezier(&[[0.0, 0.0], [4.0, 3.0], [-1.0, 3.0], [3.0, 0.0]]);
        assert!(knot.meets_itself(false, clear).is_some());
        let cusp = [[0.0, 0.0], [2.0, 2.0], [0.0, 2.0], [2.0, 0.0]];
        assert!(Flat::new(3, &[(0.0, 1), (1.0, 1)], cusp.to_vec()).is_none());
    }

    #[test]
    fn a_near_miss_is_told_from_a_touch() {
        // The parabola `y = x (4 - x) / 4` has its top at 1.
        let arch = bezier(&[[0.0, 0.0], [2.0, 2.0], [4.0, 0.0]]);
        let bar = |y: f64| [Bit::line([-1.0, y], [5.0, y])];
        let meets = |y: f64| sides_meet(arch.bits(), &bar(y), [false; 2], 1e-7, &[]).is_some();
        assert!(meets(0.5) && meets(1.0) && meets(1.0 + 5e-8));
        assert!(!meets(1.0 + 3e-7) && !meets(1.1));
        assert!((arch.distance([2.0, 1.5]) - 0.5).abs() < 1e-12);
        assert!((arch.around([2.0, 0.5]) + PI).abs() < 1.0);
        assert!((arch.area() - -16.0 / 3.0).abs() < 1e-12);
    }
}
