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

/// Data shared by every line integrated on the sheet.
struct SheetIntegral<'a> {
    shape: &'a Surface,
    center: &'a P,
    rule: Vec<(f64, f64)>,
    kinks: Vec<f64>,
}

/// Each part has a fixed set of leaves. With one or two ending leaves there
/// are at most three orders, including the tie. Resolve the Boolean tree for
/// each once. Larger stacks still use the general ordering at each point.
struct Part<'a> {
    kind: &'a [Beside],
    used: Vec<usize>,
    layers: Vec<Layers>,
}

#[derive(Clone, PartialEq)]
enum Rank {
    Known(usize),
    Other(Order),
}

impl Part<'_> {
    fn rank(&self, at: &Speeds, k: usize) -> Rank {
        match self.layers.len() {
            1 => Rank::Known(0),
            3 => {
                let (a, b) = (at[0].1[k], at[1].1[k]);
                // Same order as the three entries built in part().
                Rank::Known(match compare(a, b) {
                    std::cmp::Ordering::Equal => 0,
                    std::cmp::Ordering::Less => 1,
                    std::cmp::Ordering::Greater => 2,
                })
            }
            _ => Rank::Other(order(self.kind, at, k)),
        }
    }
}

impl Work<'_> {
    fn part<'a>(&self, kind: &'a [Beside]) -> Part<'a> {
        let mut used = Vec::new();
        let mut ends = Vec::new();
        for (i, b) in kind.iter().enumerate() {
            if let Beside::Ends(s, _) = b {
                ends.push(i);
                if !used.contains(s) {
                    used.push(*s);
                }
            }
        }
        let layers = match ends.as_slice() {
            [a] => vec![self.layers(kind, &[vec![*a]])],
            [a, b] if used.len() == 2 => vec![
                self.layers(kind, &[vec![*a, *b]]),
                self.layers(kind, &[vec![*a], vec![*b]]),
                self.layers(kind, &[vec![*b], vec![*a]]),
            ],
            _ => Vec::new(),
        };
        Part { kind, used, layers }
    }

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
        let competing = |k: usize| {
            m.kinds[k]
                .iter()
                .filter(|b| matches!(b, Beside::Ends(..)))
                .nth(1)
                .is_some()
        };
        let shape = &m.chart;
        let sheet = SheetIntegral {
            shape,
            center,
            rule: gauss(shape.v_order()),
            kinks: shape.kinks(1),
        };
        let regions: Vec<_> = m.kinds.iter().map(|kind| self.part(kind)).collect();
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
            let switches = parts.iter().any(|&(k, _)| competing(k));
            add(integrate(&spans, &units, switches, &mut |t| {
                let at = self.table.sample(&s.edge, t)?;
                let q = shape.project(&at.p);
                let (su, sv) = shape.tangents(q.u, q.v);
                let du = at.speed * u_rate(&su, &sv, &at.tangent);
                let mut out = vec![0.0; self.ways * TERMS];
                for &(kind, sign) in &parts {
                    let reach = (bases[kind], q.v);
                    let one = self.column(&sheet, &regions[kind], sign, q.u, reach);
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
            add(integrate(&spans, &units, competing(*kind), &mut |u| {
                Ok(self.column(&sheet, &regions[*kind], 1.0, u, reach))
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
        let way = |k: usize| {
            let rate = drives(k);
            one.map(|x| x * rate)
        };
        (0..self.ways).flat_map(way).collect()
    }

    /// Integrate over a line of constant `u` in one part of the sheet.
    fn column(
        &self,
        sheet: &SheetIntegral,
        part: &Part,
        sign: f64,
        u: f64,
        reach: (f64, f64),
    ) -> Vec<f64> {
        let shape = sheet.shape;
        // Whether the normal is to the left of the coordinates' directions.
        let v = 0.5 * (reach.0 + reach.1);
        let (su, sv) = shape.tangents(u, v);
        let facing = dot(&cross(&su, &sv), &shape.project(&shape.point(u, v)).normal).signum();
        let speeds = |p: &P, up: &P| -> Speeds {
            let along = |&s: &usize| {
                let (m, mut rates) = self.speed(s, p);
                let flip = facing * dot(up, &m).signum();
                rates.iter_mut().for_each(|r| *r = flip * *r);
                (s, rates)
            };
            part.used.iter().map(along).collect()
        };
        let sample = |v: f64| {
            let (su, sv) = shape.tangents(u, v);
            speeds(&shape.point(u, v), &cross(&su, &sv))
        };
        let orders = |at: &Speeds| (0..self.ways).map(|k| part.rank(at, k)).collect();
        let mut out = vec![0.0; self.ways * TERMS];
        for w in strip(&sheet.kinks, reach.0, reach.1).windows(2) {
            let swaps;
            let breaks = if part.used.len() < 2 {
                w
            } else {
                swaps = self.swaps((w[0], w[1]), shape, &sample, &orders);
                &swaps
            };
            for w in breaks.windows(2) {
                let half = 0.5 * (w[1] - w[0]);
                for (y, wy) in &sheet.rule {
                    let v = w[0] + half * (1.0 + y);
                    let (su, sv) = shape.tangents(u, v);
                    let area = cross(&su, &sv);
                    let p = shape.point(u, v);
                    let spread = spreading(shape, u, v, (su, sv), &area) * facing;
                    let (x, at) = (sub(&p, sheet.center), speeds(&p, &area));
                    let weight = sign * half * wy * norm(&area);
                    for (k, row) in out.chunks_mut(TERMS).enumerate() {
                        let computed;
                        let l = match part.rank(&at, k) {
                            Rank::Known(i) => &part.layers[i],
                            Rank::Other(order) => {
                                computed = self.layers(part.kind, &order);
                                &computed
                            }
                        };
                        layer(l, &at, k, weight, &x, spread, row);
                    }
                }
            }
        }
        out
    }

    /// Where along a line of constant `u` two faces swap, with both ends.
    fn swaps(
        &self,
        ends: (f64, f64),
        shape: &Surface,
        speeds: &dyn Fn(f64) -> Speeds,
        orders: &dyn Fn(&Speeds) -> Vec<Rank>,
    ) -> Vec<f64> {
        let at = |k: f64| ends.0 + k * (ends.1 - ends.0);
        // Faces may only hinge at the ends, so stay just inside.
        let looks = if shape.is_ruled() { 2 } else { 12 };
        let places: Vec<f64> = (0..=looks)
            .map(|i| 1e-6 + (1.0 - 2e-6) * i as f64 / looks as f64)
            .collect();
        let mut scans: Vec<_>;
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
            scans = places.into_iter().zip(seen.iter().map(orders)).collect();
            scans.extend(more.into_iter().map(|k| (k, orders(&speeds(at(k))))));
            scans.sort_by(|a, b| a.0.total_cmp(&b.0));
        } else {
            scans = places
                .into_iter()
                .map(|k| (k, orders(&speeds(at(k)))))
                .collect();
        }
        let mut out = vec![ends.0];
        let mut scans = scans.into_iter();
        let (mut prev, mut last) = scans.next().unwrap();
        for (place, next) in scans {
            let mut from = prev;
            // A few swaps may lie between two looks.
            for _ in 0..8 {
                if last == next {
                    break;
                }
                let (mut a, mut b) = (from, place);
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
            prev = place;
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

fn compare(a: f64, b: f64) -> std::cmp::Ordering {
    if differ(a, b) {
        a.total_cmp(&b)
    } else {
        std::cmp::Ordering::Equal
    }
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
            compare(other, own)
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
    integrate(spans, units, false, f)
}

fn integrate(
    spans: &[f64],
    units: &[f64],
    switches: bool,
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
            let agrees = |other: &[f64]| {
                (0..sum.len()).all(|i| {
                    let change = (sum[i] - other[i]).abs() / units[i];
                    change < 1e-13 || change.is_nan()
                })
            };
            let mut near = agrees(&whole);
            let mut reference = whole;
            if switches && near {
                // Both rules can miss the same short interval where a different
                // face leads. Check a separate partition before accepting either.
                const PIECES: usize = 16;
                let step = (b - a) / PIECES as f64;
                let cuts = (1..PIECES).map(|i| a + step * i as f64);
                // Gauss nodes are interior. A switch very near either end can
                // escape even the first or last piece, so sample closer there.
                let inset = step / 64.0;
                let mut from = a;
                reference.fill(0.0);
                for to in std::iter::once(a + inset).chain(cuts).chain([b - inset, b]) {
                    let piece = part(from, to)?;
                    reference.iter_mut().zip(piece).for_each(|(r, p)| *r += p);
                    from = to;
                }
                if reference
                    .iter()
                    .zip(&sum)
                    .any(|(r, s)| !r.is_finite() && s.is_finite())
                {
                    return Err(LOST);
                }
                near = agrees(&reference);
            }
            if near || depth == DEEPEST || count > MOST {
                if !near {
                    for i in 0..sum.len() {
                        open[i] += (sum[i] - reference[i]).abs() / units[i];
                    }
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

#[test]
fn cached_layers_match_general_order_at_speed_ties_and_crossings() {
    let block = crate::block("a", [1., 2., 3.].map(Var::from)).unwrap();
    for op in [Op::Union, Op::Intersection, Op::Difference] {
        let history = History::joined(op, &block, &block, Notes::default());
        let work = Work::new(&history, &[], &[]);
        for second in [
            Beside::Outside,
            Beside::Ends(6, true),
            Beside::Ends(6, false),
        ] {
            let kind = [Beside::Ends(0, true), second];
            let part = work.part(&kind);
            for b in [-1., 0., 0.9999999999, 1., 1.0000000001, 2.] {
                let at = vec![(0, vec![1.]), (6, vec![b])];
                let Rank::Known(i) = part.rank(&at, 0) else {
                    panic!("expected a cached order")
                };
                let actual = &part.layers[i];
                let expected = work.layers(&kind, &order(&kind, &at, 0));
                assert_eq!(actual.faces, expected.faces);
                assert_eq!(actual.jumps, expected.jumps);
                assert_eq!(actual.covered, expected.covered);
            }
        }
    }
}
