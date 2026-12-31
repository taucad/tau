//! How fast the faces that lie on a sheet sweep out volume and area.
//!
//! Which face gets ahead can change from place to place within one part of a
//! sheet, so the order is asked for at every point. The faces' speeds are smooth,
//! and two faces swap where their speeds agree, so what is integrated has bends
//! but no jumps. Lines are cut at the bends, and steps are halved until the
//! result stands still.

use super::*;

/// What is integrated for each way: every output, then the space between faces
/// that were one or were not there before. If that is not zero, area jumps.
const TERMS: usize = OUTPUTS + 1;

/// The faces of a leaf's part of a sheet, each once, with speeds along the
/// sheet's normal for each way.
type Speeds = Vec<(usize, Vec<f64>)>;

impl Work<'_> {
    /// Integrate the rates of the faces over all parts of a sheet, apart from
    /// what happens to area at their edges.
    pub(super) fn sweep(
        &self,
        m: &Mosaic,
        center: &P,
        gains: &mut [Row],
        known: &mut [[bool; 2]],
    ) -> Result<()> {
        let ends = |k: usize| m.kinds[k].iter().any(|b| matches!(b, Beside::Ends(..)));
        let shape = &m.chart;
        let (base, top) = start(shape);
        let mut total = vec![0.0; self.ways * TERMS];
        let mut settled = true;
        let units = self.units();
        // Lines that begin beside a part of the sheet stay where its faces are known.
        let mut bases = vec![base; m.kinds.len()];
        if top.is_none() && shape.tip().is_none() {
            bases.fill(f64::INFINITY);
            for s in &m.seams {
                let (from, to) = s.edge.range;
                for t in [from, 0.5 * (from + to), to] {
                    let v = shape.project(&self.table.sample(&s.edge, t)?.p).v;
                    s.beside.iter().for_each(|&k| bases[k] = bases[k].min(v));
                }
            }
        }
        let mut add = |sum: (Vec<f64>, bool)| {
            total.iter_mut().zip(sum.0).for_each(|(t, s)| *t += s);
            settled &= sum.1;
        };
        for s in &m.seams {
            let [a, b] = s.beside;
            let parts: Vec<(usize, f64)> = [(a, -1.0), (b, 1.0)]
                .into_iter()
                .filter(|(k, _)| a != b && ends(*k))
                .collect();
            if parts.is_empty() {
                continue;
            }
            let spans = self.table.spans_on(&s.edge, shape)?;
            add(halving(&spans, &units, &mut |t| {
                let at = self.table.sample(&s.edge, t)?;
                let q = shape.project(&at.p);
                let (su, sv) = shape.tangents(q.u, q.v);
                let du = at.speed * u_rate(&su, &sv, &at.tangent);
                let mut out = vec![0.0; self.ways * TERMS];
                for part in &parts {
                    let reach = (bases[part.0], q.v);
                    let one = self.column(m, &[*part], center, q.u, reach)?;
                    out.iter_mut().zip(one).for_each(|(o, x)| *o += du * x);
                }
                Ok(out)
            })?);
        }
        for (range, kind) in m.tops.iter().filter(|t| ends(t.1)) {
            let count = ((range.1 - range.0) / 1.6).ceil();
            let at = |i: usize| range.0 + (range.1 - range.0) * i as f64 / count;
            let spans: Vec<f64> = (0..=count as usize).map(at).collect();
            let reach = (base, top.unwrap_or(base));
            add(halving(&spans, &units, &mut |u| {
                self.column(m, &[(*kind, 1.0)], center, u, reach)
            })?);
        }
        for (k, row) in total.chunks(TERMS).enumerate() {
            (0..OUTPUTS).for_each(|o| gains[k][o] += row[o]);
            let parts = row[OUTPUTS].abs() > 1e-9 * units[k * TERMS + OUTPUTS];
            let fine = settled && row.iter().all(|x| x.is_finite());
            known[k] = [known[k][0] && fine, known[k][1] && fine && !parts];
        }
        Ok(())
    }

    /// The size of a large rate of each term.
    fn units(&self) -> Vec<f64> {
        let size = self.size;
        let mut one = [size * size; TERMS];
        one[1] = size;
        one[2..5].fill(size.powi(3));
        one[5..OUTPUTS].fill(size.powi(4));
        let drives = |k: usize| {
            let rates = self.drive.iter().flatten().map(move |r| r[k].abs());
            1.0 + rates.fold(0.0, f64::max)
        };
        let way = |k: usize| one.map(|x| x * drives(k));
        (0..self.ways).flat_map(way).collect()
    }

    /// Integrate over a line of constant `u` as if it lay in each of these parts,
    /// with a weight for each.
    fn column(
        &self,
        m: &Mosaic,
        parts: &[(usize, f64)],
        center: &P,
        u: f64,
        reach: (f64, f64),
    ) -> Result<Vec<f64>> {
        let shape = &m.chart;
        let mut used: Vec<usize> = Vec::new();
        for (kind, _) in parts {
            for b in &m.kinds[*kind] {
                if let Beside::Ends(s, _) = b {
                    if !used.contains(s) {
                        used.push(*s);
                    }
                }
            }
        }
        // Whether the normal is to the left of the coordinates' directions.
        let v = 0.5 * (reach.0 + reach.1);
        let (su, sv) = shape.tangents(u, v);
        let facing = dot(&cross(&su, &sv), &shape.project(&shape.point(u, v)).normal).signum();
        let speeds = |v: f64| -> Speeds {
            let p = shape.point(u, v);
            let (su, sv) = shape.tangents(u, v);
            let up = cross(&su, &sv);
            let along = |s: &usize| {
                let (m, rates) = self.speed(*s, &p);
                let flip = facing * dot(&up, &m).signum();
                (*s, rates.into_iter().map(|r| flip * r).collect())
            };
            used.iter().map(along).collect()
        };
        let orders = |at: &Speeds| -> Vec<Order> {
            let kinds = parts.iter().map(|p| &m.kinds[p.0]);
            let all = kinds.flat_map(|kind| (0..self.ways).map(|k| order(kind, at, k)));
            all.collect()
        };
        let mut out = vec![0.0; self.ways * TERMS];
        let rule = gauss(shape.v_order());
        let simple = used.len() < 2;
        for w in strip(&shape.kinks(1), reach.0, reach.1).windows(2) {
            let mut breaks = vec![w[0], w[1]];
            if !simple {
                breaks = self.swaps((w[0], w[1]), shape, &speeds, &orders);
            }
            for w in breaks.windows(2) {
                let half = 0.5 * (w[1] - w[0]);
                for (y, wy) in &rule {
                    let v = w[0] + half * (1.0 + y);
                    let (su, sv) = shape.tangents(u, v);
                    let area = cross(&su, &sv);
                    let p = shape.point(u, v);
                    let spread = spreading(shape, u, v) * facing;
                    let (x, at) = (sub(&p, center), speeds(v));
                    let orders = orders(&at);
                    for (i, (kind, sign)) in parts.iter().enumerate() {
                        let w = sign * half * wy * norm(&area);
                        for k in 0..self.ways {
                            let l = self.layers(&m.kinds[*kind], &orders[i * self.ways + k]);
                            let out = &mut out[k * TERMS..][..TERMS];
                            layer(&l, &at, k, w, &x, spread, out);
                        }
                    }
                }
            }
        }
        Ok(out)
    }

    /// Where along a line of constant `u` two faces swap, with both ends.
    fn swaps(
        &self,
        ends: (f64, f64),
        shape: &Surface,
        speeds: &dyn Fn(f64) -> Speeds,
        orders: &dyn Fn(&Speeds) -> Vec<Order>,
    ) -> Vec<f64> {
        let at = |k: f64| ends.0 + k * (ends.1 - ends.0);
        // Faces may only hinge at the ends, so stay just inside.
        let looks = if shape.is_ruled() { 2 } else { 12 };
        let mut places: Vec<f64> = (0..=looks)
            .map(|i| 1e-6 + (1.0 - 2e-6) * i as f64 / looks as f64)
            .collect();
        if looks > 2 {
            // Two faces can also swap and swap back between two looks.
            let seen: Vec<Speeds> = places.iter().map(|k| speeds(at(*k))).collect();
            let mut more = Vec::new();
            for way in 0..self.ways {
                for i in 0..seen[0].len() {
                    for j in 0..i {
                        let apart = |s: &Speeds| s[i].1[way] - s[j].1[way];
                        for t in 1..looks {
                            let [a, b, c] = [t - 1, t, t + 1].map(|t| apart(&seen[t]));
                            let turns = (a - b) * b.signum() > 0.0 && (c - b) * b.signum() > 0.0;
                            let bend = a - 2.0 * b + c;
                            if !turns || a * b <= 0.0 || b * c <= 0.0 {
                                continue;
                            }
                            let shift = 0.5 * (a - c) / bend;
                            let least = b - 0.125 * (a - c).powi(2) / bend;
                            if least * b < 0.05 * b * b {
                                let step = places[1] - places[0];
                                more.push(places[t] + shift * step);
                            }
                        }
                    }
                }
            }
            places.extend(more);
            places.sort_by(f64::total_cmp);
        }
        let mut out = vec![ends.0];
        let mut last = orders(&speeds(at(places[0])));
        for w in places.windows(2) {
            let next = orders(&speeds(at(w[1])));
            let mut from = w[0];
            // A few swaps may lie between two looks.
            for _ in 0..8 {
                if last == next {
                    break;
                }
                let (mut a, mut b) = (from, w[1]);
                let mut beyond = next.clone();
                while b - a > 1e-13 {
                    let mid = 0.5 * (a + b);
                    let here = orders(&speeds(at(mid)));
                    if here == last {
                        a = mid;
                    } else {
                        b = mid;
                        beyond = here;
                    }
                }
                out.push(at(b));
                from = b;
                last = beyond;
            }
            last = next;
        }
        out.push(ends.1);
        out
    }
}

/// Where a line of constant `u` starts, and where it ends if it does. A cone is
/// measured from its tip, where a part can end without a seam.
pub(super) fn start(shape: &Surface) -> (f64, Option<f64>) {
    let (base, top) = shape.v_range();
    (shape.tip().unwrap_or(base), top)
}

/// The leaves that end in a part of a sheet, ordered by speed.
fn order(kind: &[Beside], at: &Speeds, way: usize) -> Order {
    let speed = |i: usize| match kind[i] {
        Beside::Ends(s, _) => at.iter().find(|x| x.0 == s).map(|x| x.1[way]),
        _ => None,
    };
    let mut out: Order = Vec::new();
    for i in 0..kind.len() {
        let Some(own) = speed(i) else { continue };
        let before = |g: &Vec<usize>| {
            let other = speed(g[0]).unwrap_or(f64::NAN);
            if differ(other, own) {
                other.total_cmp(&own)
            } else {
                std::cmp::Ordering::Equal
            }
        };
        match out.binary_search_by(before) {
            Ok(at) => out[at].push(i),
            Err(at) => out.insert(at, vec![i]),
        }
    }
    out
}

/// Add what the faces of the result sweep out at a point.
fn layer(l: &Layers, at: &Speeds, k: usize, w: f64, x: &P, spread: f64, out: &mut [f64]) {
    let speed = |f: usize| at.iter().find(|x| x.0 == f).map_or(f64::NAN, |x| x.1[k]);
    let mut swept = 0.0;
    for (f, below) in &l.faces {
        swept += if *below { speed(*f) } else { -speed(*f) };
    }
    swept *= w;
    out[0] += swept;
    if let [(f, _)] = l.faces[..] {
        out[1] += w * speed(f) * spread;
    }
    for i in 0..3 {
        out[2 + i] += x[i] * swept;
    }
    for (o, [i, j]) in PAIRS.into_iter().enumerate() {
        out[5 + o] += x[i] * x[j] * swept;
    }
    if let (true, Some(a), Some(b)) = (l.jumps, l.faces.first(), l.faces.last()) {
        out[OUTPUTS] += w * (speed(b.0) - speed(a.0)).abs();
    }
}

/// Integrate several terms, and split each span until none of them moves by more
/// than rounding of its unit. Also says whether the result is good to nine digits,
/// as rounding can keep it from standing still.
pub(super) fn halving(
    spans: &[f64],
    units: &[f64],
    f: &mut dyn FnMut(f64) -> Result<Vec<f64>>,
) -> Result<(Vec<f64>, bool)> {
    const DEEPEST: usize = 30;
    const MOST: usize = 2000;
    let rule = gauss(8);
    let mut part = |a: f64, b: f64| -> Result<Vec<f64>> {
        let mut out = vec![0.0; units.len()];
        for (x, w) in &rule {
            let y = f(0.5 * (a + b) + 0.5 * (b - a) * x)?;
            let w = 0.5 * (b - a) * w;
            out.iter_mut().zip(y).for_each(|(o, y)| *o += w * y);
        }
        Ok(out)
    };
    let mut total = vec![0.0; units.len()];
    let mut open = vec![0.0; units.len()];
    let mut count = 0;
    for w in spans.windows(2) {
        let mut todo = vec![(w[0], w[1], part(w[0], w[1])?, 0)];
        while let Some((a, b, whole, depth)) = todo.pop() {
            count += 1;
            // Not halfway, where a bend may lie for reasons of symmetry and go unseen.
            let mid = a + 0.4634 * (b - a);
            let (left, right) = (part(a, mid)?, part(mid, b)?);
            let sum: Vec<f64> = left.iter().zip(&right).map(|(l, r)| l + r).collect();
            let moved = |i: usize| (sum[i] - whole[i]).abs() / units[i];
            // The error left is far below the last change, but for bends that happen
            // to lie where it shows least.
            let near = (0..sum.len()).all(|i| moved(i) < 1e-13 || moved(i).is_nan());
            if near || depth == DEEPEST || count > MOST {
                if !near {
                    (0..sum.len()).for_each(|i| open[i] += moved(i));
                }
                total.iter_mut().zip(sum).for_each(|(t, s)| *t += s);
            } else {
                todo.push((a, mid, left, depth + 1));
                todo.push((mid, b, right, depth + 1));
            }
        }
    }
    let settled = open.iter().all(|x| *x < 1e-9 || x.is_nan());
    Ok((total, settled))
}
