//! A number that changes smoothly along a line.

use crate::error::{Error, Result};
use crate::scalar::{Real, Var};

/// The curve through given values with the least bending: a cubic spline, or a
/// straight line through two values. It carries the derivatives of all of them.
#[derive(Clone, Debug, PartialEq)]
pub struct Law {
    /// Places from `0` to `1`, in order.
    at: Vec<Var>,
    values: Vec<Var>,
    /// Second derivatives at the places.
    bends: Vec<Var>,
    closed: bool,
}

impl Law {
    /// Through values at places from `0` to `1`. Around a closed line the first
    /// and the last value are the same, and the law passes them smoothly.
    pub fn new(points: &[(Var, Var)], closed: bool) -> Result<Law> {
        Law::level(points, closed, [false; 2])
    }

    /// The same, but it starts, or ends, without a slope.
    pub fn level(points: &[(Var, Var)], closed: bool, level: [bool; 2]) -> Result<Law> {
        let bad = |what| Err(Error::InvalidInput(what));
        let last = points.len().wrapping_sub(1);
        if points.len() < 2 || points[0].0.v != 0.0 || points[last].0.v != 1.0 {
            return bad("a law needs values from 0 to 1");
        }
        if points.windows(2).any(|w| w[1].0.v - w[0].0.v < 1e-3) {
            return bad("the places of a law must be in order and apart");
        }
        if points.iter().any(|p| !p.1.v.is_finite()) {
            return bad("the values of a law must be finite");
        }
        if closed && points[0].1 != points[last].1 {
            return bad("around a closed line a law must end as it starts");
        }
        let (at, values): (Vec<Var>, Vec<Var>) = points.iter().cloned().unzip();
        let bends = bends(&at, &values, closed, level);
        Ok(Law {
            at,
            values,
            bends,
            closed,
        })
    }

    /// The largest given value.
    pub fn largest(&self) -> &Var {
        let by = |a: &&Var, b: &&Var| a.v.total_cmp(&b.v);
        self.values.iter().max_by(by).unwrap()
    }

    /// The places where its pieces join, with those one round before and after.
    pub fn joints(&self) -> impl Iterator<Item = f64> + '_ {
        let rounds = if self.closed { -1..=1 } else { 0..=0 };
        rounds.flat_map(|k| self.at.iter().map(move |t| t.v + k as f64))
    }

    /// The least value from `0` to `1`.
    pub fn least(&self) -> f64 {
        let steps = 16 * (self.at.len() - 1);
        let at = |i: usize| self.value(i as f64 / steps as f64);
        (0..=steps).map(at).fold(f64::INFINITY, f64::min)
    }

    /// The value at a place. An open law goes on straight past its ends.
    pub fn value(&self, t: f64) -> f64 {
        self.through(&t, |v| v.v)
    }

    /// `value`, with its derivatives and those of the place.
    pub fn eval(&self, t: &Var) -> Var {
        self.through(t, Var::clone)
    }

    fn through<T: Real>(&self, t: &T, get: impl Fn(&Var) -> T) -> T {
        let last = self.at.len() - 1;
        let laps = if self.closed { t.val().floor() } else { 0.0 };
        let t = &(t.clone() - T::cst(laps));
        let k = self.at.partition_point(|a| a.v <= t.val()).clamp(1, last) - 1;
        let [a, b] = [k, k + 1].map(|i| get(&self.at[i]));
        let [p, q] = [k, k + 1].map(|i| get(&self.values[i]));
        let [m, n] = [k, k + 1].map(|i| get(&self.bends[i]));
        let h = b.clone() - a.clone();
        let sixth = T::cst(1.0 / 6.0);
        let end = t.val().clamp(self.at[0].v, self.at[last].v);
        let past = end != t.val();
        let x = match past {
            true => T::cst((end == self.at[last].v) as u8 as f64),
            false => (t.clone() - a.clone()) / h.clone(),
        };
        let y = T::cst(1.0) - x.clone();
        let cube = |x: &T| x.clone() * x.clone() * x.clone() - x.clone();
        let bow = (cube(&y) * m.clone() + cube(&x) * n.clone()) * h.clone() * h.clone();
        let value = y.clone() * p.clone() + x.clone() * q.clone() + bow * sixth.clone();
        if !past {
            return value;
        }
        let steep = |x: &T| T::cst(3.0) * x.clone() * x.clone() - T::cst(1.0);
        let slope = (q - p) / h.clone() + (steep(&x) * n - steep(&y) * m) * h * sixth;
        let end = if end == self.at[last].v { b } else { a };
        value + slope * (t.clone() - end)
    }
}

/// The second derivatives of the spline. They are the same at both ends of a closed
/// line. At the ends of an open one they are zero, or else the slope is.
fn bends(at: &[Var], values: &[Var], closed: bool, level: [bool; 2]) -> Vec<Var> {
    let last = at.len() - 1;
    let zero = || Var::from(0.0);
    let two = Var::from(2.0);
    let gap: Vec<Var> = at.windows(2).map(|w| w[1].clone() - w[0].clone()).collect();
    let slope = |i: usize| (values[i + 1].clone() - values[i].clone()) / gap[i].clone();
    // One row for each unknown. The rows have a dominant diagonal, so they are
    // solved without exchanging any.
    let count = if closed { last } else { last + 1 };
    let mut rows = vec![vec![zero(); count + 1]; count];
    for (r, row) in rows.iter_mut().enumerate() {
        let six = Var::from(6.0);
        if !closed && (r == 0 || r == last) {
            let end = (r == last) as usize;
            let (beside, k) = [(1, 0), (last.wrapping_sub(1), last.wrapping_sub(1))][end];
            row[r] = Var::from(1.0);
            if level[end] {
                row[r] = two.clone() * gap[k].clone();
                row[beside] = gap[k].clone();
                row[count] = six * slope(k) * Var::from([1.0, -1.0][end]);
            }
            continue;
        }
        let before = if r == 0 { last - 1 } else { r - 1 };
        let around = [
            (before, gap[before].clone()),
            (r, two.clone() * (gap[before].clone() + gap[r].clone())),
            (r + 1, gap[r].clone()),
        ];
        for (i, w) in around {
            let i = if closed { i % last } else { i };
            row[i] = row[i].clone() + w;
        }
        row[count] = six * (slope(r) - slope(before));
    }
    for i in 0..count {
        let pivot = rows[i].clone();
        for (k, row) in rows.iter_mut().enumerate() {
            if k == i || row[i].v == 0.0 && row[i].d.iter().all(|d| *d == 0.0) {
                continue;
            }
            let share = row[i].clone() / pivot[i].clone();
            for (x, p) in row.iter_mut().zip(&pivot).skip(i) {
                *x = x.clone() - share.clone() * p.clone();
            }
        }
    }
    let found = |i: usize| rows[i][count].clone() / rows[i][i].clone();
    (0..=last)
        .map(|i| found(if closed { i % last } else { i }))
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    fn law(places: &[f64], values: &[f64], closed: bool) -> Law {
        let all: Vec<f64> = [places, values].concat();
        let all = Var::parameters(&all);
        let (at, values) = all.split_at(places.len());
        let mut points: Vec<_> = at.iter().cloned().zip(values.iter().cloned()).collect();
        if closed {
            points.last_mut().unwrap().1 = points[0].1.clone();
        }
        Law::new(&points, closed).unwrap()
    }

    #[test]
    fn two_values_make_a_line() {
        let l = law(&[0.0, 1.0], &[2.0, 5.0], false);
        for t in [-0.5, 0.0, 0.3, 1.0, 1.4] {
            assert!((l.value(t) - (2.0 + 3.0 * t)).abs() < 1e-14, "{t}");
        }
    }

    #[test]
    fn a_level_end_has_no_slope() {
        let points = [(0.0, 2.0), (0.3, 3.0), (1.0, 1.0)].map(|(t, v)| (t.into(), v.into()));
        for level in [[true, false], [false, true], [true, true]] {
            let l = Law::level(&points, false, level).unwrap();
            for (end, flat) in [0.0, 1.0].into_iter().zip(level) {
                let slope = (l.value(end + 1e-6) - l.value(end - 1e-6)) / 2e-6;
                assert_eq!(slope.abs() < 1e-4, flat, "{end}: {slope}");
            }
            for (t, v) in &points {
                assert!((l.value(t.v) - v.v).abs() < 1e-14);
            }
        }
    }

    #[test]
    fn values_are_met_smoothly_and_rates_match() {
        let (at, v) = ([0.0, 0.2, 0.7, 1.0], [2.0, 3.0, 1.5, 2.0]);
        for closed in [false, true] {
            let l = law(&at, &v, closed);
            for (t, v) in at.iter().zip(&v) {
                assert!((l.value(*t) - v).abs() < 1e-13);
            }
            let h = 1e-4;
            let bend = |t: f64| (l.value(t + h) + l.value(t - h) - 2.0 * l.value(t)) / (h * h);
            for t in [0.2, 0.7] {
                assert!((bend(t - h) - bend(t + h)).abs() < 0.1, "{closed} {t}");
            }
            if closed {
                assert!((l.value(h) - v[0] + l.value(1.0 - h) - v[0]).abs() < 1e-5);
            }
            // The first and last place are fixed.
            for k in [1, 2, 4, 5, 6, 7] {
                if closed && k == 7 {
                    continue;
                }
                for t in [-0.1, 0.1, 0.5, 0.9, 1.1] {
                    let shifted = |by: f64| {
                        let (mut at, mut v) = (at, v);
                        if k < 4 {
                            at[k] += by;
                        } else {
                            v[k - 4] += by;
                        }
                        law(&at, &v, closed).value(t)
                    };
                    let slope = (shifted(1e-5) - shifted(-1e-5)) / 2e-5;
                    let own = l.eval(&t.into()).d.get(k).copied().unwrap_or(0.0);
                    assert!(
                        (own - slope).abs() < 1e-7,
                        "{closed} {k} {t}: {own} {slope}"
                    );
                }
            }
        }
    }

    #[test]
    fn bad_laws_are_refused() {
        let make = |p: &[(f64, f64)], closed| {
            let p: Vec<(Var, Var)> = p.iter().map(|x| (x.0.into(), x.1.into())).collect();
            Law::new(&p, closed).is_err()
        };
        assert!(make(&[(0.0, 1.0)], false));
        assert!(make(&[(0.0, 1.0), (0.9, 1.0)], false));
        assert!(make(
            &[(0.0, 1.0), (0.6, 1.0), (0.5, 1.0), (1.0, 1.0)],
            false
        ));
        assert!(make(&[(0.0, 1.0), (1.0, 2.0)], true));
    }
}
