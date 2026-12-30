//! Whether a tube of walls stays clear of itself.
//!
//! The walls form a grid of Bézier patches, around the tube and along it. Two pieces of
//! it are clear of each other if a plane separates their hulls. Pieces that touch are
//! clear of each other if every step that goes further around, further along, or both,
//! also goes further in one fixed direction that belongs to it. A narrow strip between two
//! pieces is looked at together with them. Pieces that show neither
//! are divided, across their longer direction. The answer is therefore never a guess: walls that only just miss each
//! other take longer, and at some depth they count as touching.

use crate::error::{Error, Result};
use crate::scalar::Var;
use crate::spline::Grid;
use crate::strand::Strand;
use crate::vec3::{add, cross, dist, dot, norm, scale, sub, unit, Bounds, P};
use std::collections::HashMap;
use std::rc::Rc;

/// Rows of poles along the tube. Each row goes around.
type Net = Vec<Vec<P>>;

/// How often a patch is halved in each direction before its pieces count as touching,
/// and how many pairs may be open at one time.
const DEEPEST: usize = 20;
const MOST: usize = 400_000;
/// The same for walls beside a flat end.
const DEEPEST_END: usize = 14;
/// How often the rim of a flat end is halved to compare it with walls that pass by.
const FINEST_RIM: usize = 6;

/// For each stretch between two knots, the share of every pole in its Bézier poles.
fn stretches(s: &Strand<3>) -> Vec<Vec<Vec<f64>>> {
    let d = s.degree;
    let line = |knots: &[(f64, usize)], closed| {
        Grid::between([d, 1], [knots, &[(0.0, 1), (1.0, 1)]], [closed, false])
    };
    let grid = line(&s.knots, s.closed);
    let one = line(&[(0.0, 1), (1.0, 1)], false);
    let (nodes, fit) = (one.nodes(0), one.fit(0));
    let n = s.poles.len();
    let stretch = |w: &[(f64, usize)]| {
        let mut rows = vec![vec![0.0; n]; d + 1];
        for (k, t) in nodes.iter().enumerate() {
            let (first, b) = grid.row(0, w[0].0 + (w[1].0 - w[0].0) * t);
            for (i, b) in b.iter().enumerate() {
                for (row, fit) in rows.iter_mut().zip(&fit) {
                    row[(first + i) % n] += fit[k] * b[0];
                }
            }
        }
        rows
    };
    s.knots.windows(2).map(stretch).collect()
}

fn weighed<'a>(share: &[f64], poles: impl Iterator<Item = &'a P>) -> P {
    let used = share.iter().zip(poles).filter(|x| *x.0 != 0.0);
    used.fold([0.0; 3], |sum, (w, p)| add(&sum, &scale(p, w)))
}

/// The patches of a wall by their place around and along it. `around` is its first row,
/// and `along` has a pole for each row.
pub(crate) fn patches(
    around: &Strand<3>,
    along: &Strand<3>,
    rows: &[Vec<[Var; 3]>],
) -> Vec<Vec<Net>> {
    let plain = |r: &Vec<[Var; 3]>| r.iter().map(|p| [p[0].v, p[1].v, p[2].v]).collect();
    let rows: Net = rows.iter().map(plain).collect();
    let levels = stretches(along);
    let column = |share: &Vec<Vec<f64>>| -> Vec<Net> {
        let short: Net = (rows.iter())
            .map(|r| share.iter().map(|w| weighed(w, r.iter())).collect())
            .collect();
        let level = |up: &Vec<Vec<f64>>| {
            let row = |w: &Vec<f64>| {
                (0..share.len())
                    .map(|i| weighed(w, short.iter().map(|r| &r[i])))
                    .collect()
            };
            up.iter().map(row).collect()
        };
        levels.iter().map(level).collect()
    };
    stretches(around).iter().map(column).collect()
}

/// The stretch of a Bézier curve between two parameters.
fn cut(c: &[P], from: f64, to: f64) -> Vec<P> {
    let d = c.len() - 1;
    let pole = |m: usize| {
        let mut c = c.to_vec();
        for k in 1..=d {
            let t = if k <= m { to } else { from };
            for i in 0..=d - k {
                c[i] = add(&scale(&c[i], &(1.0 - t)), &scale(&c[i + 1], &t));
            }
        }
        c[0]
    };
    (0..=d).map(pole).collect()
}

fn flipped(net: &Net) -> Net {
    let column = |i: usize| net.iter().map(|r| r[i]).collect();
    (0..net[0].len()).map(column).collect()
}

/// Part `i` of `n` equal parts around, and part `j` of `m` along.
fn piece(net: &Net, [i, n]: [usize; 2], [j, m]: [usize; 2]) -> Net {
    let part = |net: &Net, i: usize, n: usize| -> Net {
        let share = |i: usize| i as f64 / n as f64;
        net.iter().map(|r| cut(r, share(i), share(i + 1))).collect()
    };
    let net = if n > 1 { part(net, i, n) } else { net.clone() };
    if m > 1 {
        flipped(&part(&flipped(&net), j, m))
    } else {
        net
    }
}

struct Cell {
    net: Net,
    bounds: Bounds,
    /// Steps around and along, for a whole cell.
    steps: [Vec<P>; 2],
    ways: [P; 2],
}

impl Cell {
    fn new(net: Net) -> Self {
        let mut bounds = Bounds::empty();
        net.iter().flatten().for_each(|p| bounds.include(p, 0.0));
        let steps = |net: &Net| -> Vec<P> {
            let d = (net[0].len() - 1) as f64;
            let step = |w: &[P]| scale(&sub(&w[1], &w[0]), &d);
            net.iter().flat_map(|r| r.windows(2).map(step)).collect()
        };
        let steps = [steps(&net), steps(&flipped(&net))];
        let mean = |s: &Vec<P>| {
            let sum = s.iter().fold([0.0; 3], |a, b| add(&a, b));
            scale(&sum, &(1.0 / s.len() as f64))
        };
        Cell {
            ways: [mean(&steps[0]), mean(&steps[1])],
            bounds,
            steps,
            net,
        }
    }

    fn reach(&self, way: &P) -> [f64; 2] {
        let all = self.net.iter().flatten().map(|p| dot(p, way));
        all.fold([f64::INFINITY, -f64::INFINITY], |r, x| {
            [r[0].min(x), r[1].max(x)]
        })
    }

    fn apart(&self, o: &Cell, clear: f64) -> bool {
        if self.bounds.beyond(&o.bounds, clear) {
            return true;
        }
        let normal = |c: &Cell| cross(&c.ways[0], &c.ways[1]);
        [
            sub(&o.bounds.center(), &self.bounds.center()),
            normal(self),
            normal(o),
        ]
        .iter()
        .filter(|way| norm(way) > 0.0)
        .any(|way| {
            let way = unit(way);
            let (a, b) = (self.reach(&way), o.reach(&way));
            (b[0] - a[1]).max(a[0] - b[1]) > clear
        })
    }
}

/// Whether steps around and along go further in a direction of their own in all cells,
/// which fill a rectangle of the grid, `rows` in each column. No two points of them are
/// the same then.
fn opens(cells: &[Rc<Cell>], rows: usize) -> bool {
    // Steps count by the size of their column or row, which can differ a lot.
    let count = cells.len();
    let size = |k: usize, i: usize| -> f64 {
        let same = |j: &usize| [j / rows == i / rows, j % rows == i % rows][k];
        let all = (0..count).filter(same).map(|j| norm(&cells[j].ways[k]));
        all.fold(0.0, f64::max)
    };
    let sizes: Vec<[f64; 2]> = (0..count).map(|i| [size(0, i), size(1, i)]).collect();
    if sizes.iter().flatten().any(|s| *s == 0.0) {
        return false;
    }
    let sum = |k: usize| {
        let ways = cells.iter().map(|c| c.ways[k]).filter(|w| norm(w) > 0.0);
        ways.fold([0.0; 3], |s, w| add(&s, &unit(&w)))
    };
    let [u, v] = [sum(0), sum(1)];
    if norm(&u) < 1e-9 || norm(&v) < 1e-9 {
        return false;
    }
    // Each direction is square to the other steps.
    let square = |a: &P, b: &P| {
        let b = unit(b);
        sub(a, &scale(&b, &dot(a, &b)))
    };
    let (a, b) = (square(&u, &v), square(&v, &u));
    if norm(&a) < 1e-9 || norm(&b) < 1e-9 {
        return false;
    }
    let (a, b) = (unit(&a), unit(&b));
    cells.iter().zip(&sizes).all(|(c, size)| {
        let steps = |k: usize, w: &P| -> [f64; 2] {
            let along = c.steps[k].iter().map(|p| dot(p, w) / size[k]);
            along.fold([f64::INFINITY, 0.0], |r, x| {
                [r[0].min(x), r[1].max(x.abs())]
            })
        };
        let (p, q) = (steps(0, &a)[0], steps(1, &b)[0]);
        let skew = steps(0, &b)[1] + steps(1, &a)[1];
        p > 0.0 && q > 0.0 && skew * skew < 3.99 * p * q
    })
}

/// The most pieces in one direction from one of a pair to the other.
const BLOCK: usize = 6;

/// The pieces in one direction from place `a` to place `b`, with both, by how often each
/// is halved and its place. What lies between them is in pieces as large as possible, so
/// a narrow patch between two others is one piece however often those are halved.
/// `None` if that takes too many.
fn between(
    a: usize,
    b: usize,
    level: usize,
    count: usize,
    round: bool,
) -> Option<Vec<(usize, usize)>> {
    let n = count << level;
    let (mut from, mut to) = (a.min(b), a.max(b));
    if round && to - from > n / 2 {
        (from, to) = (to, from + n);
    }
    let mut out = vec![(level, from)];
    let mut at = from + 1;
    while at < to {
        let mut up = 0;
        while up < level && (at >> up).is_multiple_of(2) && at + (2 << up) <= to {
            up += 1;
        }
        out.push((level - up, (at % n) >> up));
        at += 1 << up;
        if out.len() >= BLOCK {
            return None;
        }
    }
    if to > from {
        out.push((level, to % n));
    }
    Some(out)
}

/// A flat end of a tube, by a point of its plane and its normal.
pub(crate) type Lid = (P, P);

/// A tube of patches, by their place around it and along it.
pub(crate) struct Tube {
    base: Vec<Vec<Net>>,
    closed: bool,
    /// Pieces by how often the patches are halved around and along, and their place.
    known: HashMap<([usize; 2], [usize; 2]), Rc<Cell>>,
}

/// Two pieces that may touch, by how often the patches are halved and their places.
struct Pair {
    level: [usize; 2],
    places: [[usize; 2]; 2],
}

fn crossing() -> Error {
    Error::InvalidInput("the walls of a solid cross or touch")
}

impl Tube {
    pub fn new(patches: Vec<Vec<Net>>, closed: bool) -> Self {
        // Divide it into pieces that are about as long as wide.
        let length = |r: &mut dyn Iterator<Item = P>| {
            let first = r.next().unwrap();
            r.fold((0.0, first), |(l, a), b| (l + norm(&sub(&b, &a)), b))
                .0
        };
        let wide: Vec<f64> = (patches.iter())
            .map(|c| {
                let row = |net: &Net| length(&mut net[0].iter().copied());
                c.iter().map(row).fold(0.0, f64::max)
            })
            .collect();
        let long: Vec<f64> = (0..patches[0].len())
            .map(|j| {
                let column = |c: &Vec<Net>| length(&mut c[j].iter().map(|r| r[0]));
                patches.iter().map(column).fold(0.0, f64::max)
            })
            .collect();
        let (around, along) = (wide.iter().sum::<f64>(), long.iter().sum::<f64>());
        let step = (around / 8.0).min(along).max((around + along) / 200.0);
        let split = |sizes: &[f64], least: usize| -> Vec<[usize; 3]> {
            let least = least.div_ceil(sizes.len());
            let parts = |s: &f64| ((s / step).ceil() as usize).max(least);
            let each = sizes.iter().map(parts).enumerate();
            each.flat_map(|(c, n)| (0..n).map(move |i| [c, i, n]))
                .collect()
        };
        // Neighbours on both sides are different ones.
        let columns = split(&wide, 5);
        let rows = split(&long, if closed { 5 } else { 1 });
        let base = (columns.iter())
            .map(|&[c, i, n]| {
                let one = |&[r, j, m]: &[usize; 3]| piece(&patches[c][r], [i, n], [j, m]);
                rows.iter().map(one).collect()
            })
            .collect();
        Tube {
            base,
            closed,
            known: HashMap::new(),
        }
    }

    fn cell(&mut self, level: [usize; 2], place: [usize; 2]) -> Rc<Cell> {
        let base = &self.base;
        let make = || {
            let [(i, x), (j, y)] = [0, 1].map(|k| {
                let n = 1 << level[k];
                (place[k] / n, [place[k] % n, n])
            });
            Rc::new(Cell::new(piece(&base[i][j], x, y)))
        };
        let known = self.known.entry((level, place));
        known.or_insert_with(make).clone()
    }

    /// The parts of a piece that is halved around, along or both.
    fn halves([i, j]: [usize; 2], split: [bool; 2]) -> Vec<[usize; 2]> {
        let parts = |i: usize, split: bool| {
            if split {
                vec![2 * i, 2 * i + 1]
            } else {
                vec![i]
            }
        };
        let (us, vs) = (parts(i, split[0]), parts(j, split[1]));
        vs.iter()
            .flat_map(|j| us.iter().map(move |i| [*i, *j]))
            .collect()
    }

    /// Check that no two points of the walls are closer than `clear` without need.
    pub fn check(&mut self, clear: f64) -> Result<()> {
        let (n, m) = (self.base.len(), self.base[0].len());
        let all: Vec<[usize; 2]> = (0..n).flat_map(|i| (0..m).map(move |j| [i, j])).collect();
        // Only pieces whose boxes meet can touch. Neighbours do, as they share an end.
        let boxes: Vec<Bounds> = all.iter().map(|p| self.cell([0, 0], *p).bounds).collect();
        let whole = boxes.iter().fold(Bounds::empty(), |mut all, b| {
            all.include(&b.lo, 0.0);
            all.include(&b.hi, 0.0);
            all
        });
        let size = |k: &usize| whole.hi[*k] - whole.lo[*k];
        let along = (0..3).max_by(|a, b| size(a).total_cmp(&size(b))).unwrap();
        let mut order: Vec<usize> = (0..all.len()).collect();
        order.sort_by(|&i, &k| boxes[i].lo[along].total_cmp(&boxes[k].lo[along]));
        let mut open: Vec<Pair> = Vec::new();
        for (n, &i) in order.iter().enumerate() {
            let reach = boxes[i].hi[along] + clear;
            let near = order[n..]
                .iter()
                .take_while(|&&k| boxes[k].lo[along] <= reach);
            for &k in near.filter(|&&k| !boxes[i].beyond(&boxes[k], clear)) {
                open.push(Pair {
                    level: [0, 0],
                    places: [all[i.min(k)], all[i.max(k)]],
                });
            }
        }
        while !open.is_empty() {
            let mut left = Vec::new();
            for pair in open {
                if !self.clear(&pair, clear) {
                    left.push(pair);
                }
            }
            if left.len() > MOST / 16 {
                return Err(crossing());
            }
            open = Vec::new();
            for Pair { level, places } in left {
                // Halve the longer direction, so that thin pieces do not get thinner.
                let cells = places.map(|p| self.cell(level, p));
                let [wide, long] = [0, 1].map(|k| {
                    let size = |c: &Rc<Cell>| norm(&c.ways[k]);
                    size(&cells[0]).max(size(&cells[1]))
                });
                let split = [2.0 * wide > long, 2.0 * long > wide];
                let next = [0, 1].map(|k| level[k] + usize::from(split[k]));
                if next.iter().any(|l| *l > DEEPEST) {
                    return Err(crossing());
                }
                let [p, q] = places.map(|p| Self::halves(p, split));
                for (i, x) in p.iter().enumerate() {
                    let from = if places[0] == places[1] { i } else { 0 };
                    open.extend(q[from..].iter().map(|y| Pair {
                        level: next,
                        places: [*x, *y],
                    }));
                }
            }
            self.known.clear();
        }
        Ok(())
    }

    fn clear(&mut self, pair: &Pair, clear: f64) -> bool {
        let (level, [a, b]) = (pair.level, pair.places);
        let counts = [self.base.len(), self.base[0].len()];
        let next = |k: usize| {
            let (gap, n) = (a[k].abs_diff(b[k]), counts[k] << level[k]);
            gap <= 1 || gap == n - 1 && (k == 0 || self.closed)
        };
        if !(next(0) && next(1)) {
            let (p, q) = (self.cell(level, a), self.cell(level, b));
            if p.apart(&q, clear) {
                return true;
            }
        }
        let around = between(a[0], b[0], level[0], counts[0], true);
        let along = between(a[1], b[1], level[1], counts[1], self.closed);
        let Some((u, v)) = around.zip(along) else {
            return false;
        };
        let mut cells = Vec::new();
        for (l, i) in &u {
            cells.extend(v.iter().map(|(m, j)| self.cell([*l, *m], [*i, *j])));
        }
        opens(&cells, v.len())
    }

    /// Check that the walls touch the flat end only along its rim. `inside` tells for a
    /// point of its plane, away from the rim, whether it lies on the end.
    pub fn check_end(
        &mut self,
        last: bool,
        lid: Lid,
        clear: f64,
        inside: &dyn Fn(&P) -> Result<bool>,
    ) -> Result<()> {
        let (n, m) = (self.base.len(), self.base[0].len());
        let (origin, up) = lid;
        let mut open: Vec<[usize; 2]> = (0..n).flat_map(|i| (0..m).map(move |j| [i, j])).collect();
        let height = |p: &P| dot(&sub(p, &origin), &up);
        for level in 0..=DEEPEST_END {
            let edge = |level: usize| if last { (m << level) - 1 } else { 0 };
            // Balls around pieces of the rim.
            let near = level.min(FINEST_RIM);
            let mut rim = Vec::new();
            for i in 0..n << near {
                let cell = self.cell([near, near], [i, edge(near)]);
                let row = if last { cell.net.len() - 1 } else { 0 };
                let mut bounds = Bounds::empty();
                cell.net[row].iter().for_each(|p| bounds.include(p, 0.0));
                rim.push((bounds.center(), 0.5 * bounds.diagonal()));
            }
            let mut left = Vec::new();
            for [i, j] in open {
                let cell = self.cell([level, level], [i, j]);
                let [lo, hi] = cell.reach(&up).map(|x| x - dot(&origin, &up));
                let done = lo > clear || hi < -clear || {
                    if j == edge(level) {
                        // It leaves the plane at once and does not return.
                        let least = 1e-6 * norm(&cell.ways[1]);
                        let climb = |s: &P| dot(s, &up);
                        let steps = &cell.steps[1];
                        steps.iter().all(|s| climb(s) > least)
                            || steps.iter().all(|s| climb(s) < -least)
                    } else {
                        // Seen square to the plane it is clear of the rim, so all of it
                        // is outside if one point is.
                        let middle = cell.bounds.center();
                        let foot = sub(&middle, &scale(&up, &height(&middle)));
                        let reach = 0.5 * cell.bounds.diagonal() + clear;
                        rim.iter().all(|(p, r)| dist(p, &foot) > r + reach) && !inside(&foot)?
                    }
                };
                if !done {
                    left.push([i, j]);
                }
            }
            if left.is_empty() {
                return Ok(());
            }
            if left.len() > MOST / 16 {
                break;
            }
            open = left
                .into_iter()
                .flat_map(|p| Self::halves(p, [true, true]))
                .collect();
        }
        Err(crossing())
    }
}
