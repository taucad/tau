// Changed for Rev0, as README.md beside `src` says.
//! Tells whether an outline runs into itself on its way along a path.
//!
//! Two stretches of the way are apart if the outline halfway along one is further from
//! the outline halfway along the other than both move within their stretches. Close to
//! each other they are apart if the way does not fold: over a short stretch, moving on
//! and moving across the outline lead in directions that stay independent. Stretches for
//! which neither can be shown are divided, and refused in the end.

use crate::error::{Error, Result};
use crate::path::{Station, Track, Way};
use crate::stop;
use crate::vec3::{add, along, cross, dist, dot, norm, scale, sub, unit, P};
use std::cell::RefCell;
use std::collections::HashMap;
use std::rc::Rc;

type Outline = Vec<Vec<[f64; 2]>>;
/// What is known of a stretch, by the bits of its two ends.
type Known<T> = RefCell<HashMap<[u64; 2], T>>;

/// Stretches are not divided below this share of the whole.
const SHORT: f64 = 1e-5;

struct Ride<'a> {
    track: &'a Track<f64>,
    /// The outline by many points and by few.
    fine: &'a Outline,
    rough: &'a Outline,
    /// How far an outline is from its points, as a share of its reach.
    slack: [f64; 2],
    reach: f64,
    closed: bool,
    /// The axes at the end of a closed path, each by those at its start. A twist can
    /// bring the outline back turned onto itself.
    back: [[f64; 2]; 2],
    /// Every stretch is compared with many others, and looks the same to each.
    middles: Known<Rc<Middle>>,
    folds: Known<bool>,
}

/// A stretch from `from` to `to`, counted in layers.
#[derive(Clone, Copy)]
struct Part {
    from: f64,
    to: f64,
}

impl Part {
    fn key(self) -> [u64; 2] {
        [self.from, self.to].map(f64::to_bits)
    }
}

/// The outline at the middle of a stretch.
struct Middle {
    station: Station<f64>,
    normal: P,
    radius: f64,
    /// How far its points move within the stretch.
    moves: f64,
}

fn segments(a: [&P; 2], b: [&P; 2]) -> f64 {
    // Closest points of two segments, by clamping one after the other.
    let (d, e, r) = (sub(a[1], a[0]), sub(b[1], b[0]), sub(a[0], b[0]));
    let (aa, ee, f) = (dot(&d, &d), dot(&e, &e), dot(&e, &r));
    let (c, bb) = (dot(&d, &r), dot(&d, &e));
    let den = aa * ee - bb * bb;
    let mut s = if den > 1e-12 * aa * ee {
        ((bb * f - c * ee) / den).clamp(0.0, 1.0)
    } else {
        0.0
    };
    let mut t = (bb * s + f) / ee;
    if !(0.0..=1.0).contains(&t) {
        t = t.clamp(0.0, 1.0);
        s = ((bb * t - c) / aa).clamp(0.0, 1.0);
    }
    dist(&along(a[0], s, &d), &along(b[0], t, &e))
}

/// Whether a point is inside an outline and outside its holes.
fn inside(outline: &Outline, p: [f64; 2]) -> bool {
    let mut odd = false;
    for ring in outline {
        for (i, a) in ring.iter().enumerate() {
            let b = ring[(i + 1) % ring.len()];
            if (a[1] > p[1]) != (b[1] > p[1])
                && p[0] < a[0] + (p[1] - a[1]) / (b[1] - a[1]) * (b[0] - a[0])
            {
                odd = !odd;
            }
        }
    }
    odd
}

impl Ride<'_> {
    fn split(&self, w: f64) -> (usize, f64) {
        let n = self.track.layers.len();
        let w = if w >= n as f64 && self.closed {
            w - n as f64
        } else {
            w
        };
        let l = (w.floor() as usize).min(n - 1);
        (l, w - l as f64)
    }

    fn station(&self, w: f64) -> Station<f64> {
        let (l, v) = self.split(w);
        let mut out = self.track.station(l, v);
        if self.closed && w >= self.track.layers.len() as f64 {
            let by = |k: [f64; 2]| add(&scale(&out.x, &k[0]), &scale(&out.y, &k[1]));
            let [x, y] = self.back.map(by);
            (out.x, out.y) = (x, y);
        }
        out
    }

    /// Station at one of five places of a stretch, never on a corner.
    fn at(&self, p: Part, share: f64) -> f64 {
        p.from + (p.to - p.from) * (1e-6 + share * (1.0 - 2e-6))
    }

    fn middle(&self, p: Part) -> Rc<Middle> {
        if let Some(known) = self.middles.borrow().get(&p.key()) {
            return Rc::clone(known);
        }
        let made = Rc::new(self.make_middle(p));
        self.middles.borrow_mut().insert(p.key(), Rc::clone(&made));
        made
    }

    fn make_middle(&self, p: Part) -> Middle {
        let station = self.station(self.at(p, 0.5));
        let mut moves: f64 = 0.0;
        for k in [0.0, 0.25, 0.75, 1.0] {
            let other = self.station(self.at(p, k));
            for q in self.rough.iter().flatten() {
                moves = moves.max(dist(&station.place(q), &other.place(q)));
            }
        }
        let far = |q: &[f64; 2]| dist(&station.place(q), &station.o);
        Middle {
            radius: self.rough.iter().flatten().map(far).fold(0.0, f64::max) * 1.01,
            normal: unit(&cross(&station.x, &station.y)),
            station,
            moves: 1.1 * moves,
        }
    }

    /// Whether the outline cannot meet itself within a stretch.
    fn unfolds(&self, p: Part) -> bool {
        if let Some(known) = self.folds.borrow().get(&p.key()) {
            return *known;
        }
        let found = self.look_for_folds(p);
        self.folds.borrow_mut().insert(p.key(), found);
        found
    }

    fn look_for_folds(&self, p: Part) -> bool {
        let mid = self.station(self.at(p, 0.5));
        let (x, z) = (unit(&mid.x), unit(&cross(&mid.x, &mid.y)));
        let y = cross(&z, &x);
        let long = p.to - p.from;
        let mut turns: Vec<[P; 3]> = Vec::new();
        for k in 0..=8 {
            let w = self.at(p, k as f64 / 8.0);
            let h = 1e-3 * long;
            let (l, _) = self.split(w);
            let inner = |x: f64| self.split(x).0 == l && x >= p.from && x <= p.to;
            let (mut a, mut b) = (w - h, w + h);
            if !inner(a) {
                a = w;
            }
            if !inner(b) {
                b = w;
            }
            let (here, a, b, gap) = (self.station(w), self.station(a), self.station(b), b - a);
            for q in self.rough.iter().flatten() {
                let by = scale(&sub(&b.place(q), &a.place(q)), &(1.0 / gap));
                turns.push([here.x, here.y, by]);
            }
        }
        // Compare lengths along the path with those across it.
        let pace = turns.iter().map(|t| norm(&t[2])).fold(0.0, f64::max);
        [1.0, 0.3, 0.1, 0.03, 0.01].iter().any(|share| {
            turns.iter().all(|[a, b, c]| {
                let c = scale(c, &(share / pace));
                let m = [&x, &y, &z].map(|r| [dot(r, a), dot(r, b), dot(r, &c)]);
                let s = |i: usize, j: usize| 0.5 * (m[i][j] + m[j][i]);
                let two = s(0, 0) * s(1, 1) - s(0, 1) * s(0, 1);
                let rows = [0, 1, 2].map(|i| [s(i, 0), s(i, 1), s(i, 2)]);
                let three = dot(&rows[0], &cross(&rows[1], &rows[2]));
                let size = s(0, 0) * s(1, 1) * norm(&c);
                s(0, 0) > 0.0 && two > 0.0 && three > 1e-4 * size
            })
        })
    }

    /// A length that two outlines are apart at least, seen by few or many points.
    fn between(&self, a: &Middle, b: &Middle, fine: bool) -> f64 {
        let outline = if fine { self.fine } else { self.rough };
        let place = |m: &Middle| -> Vec<Vec<P>> {
            (outline.iter())
                .map(|r| r.iter().map(|q| m.station.place(q)).collect())
                .collect()
        };
        let (p, q) = (place(a), place(b));
        let mut best = f64::INFINITY;
        for (ring, other) in p.iter().flat_map(|r| q.iter().map(move |s| (r, s))) {
            for i in 0..ring.len() {
                let s = [&ring[i], &ring[(i + 1) % ring.len()]];
                for j in 0..other.len() {
                    best = best.min(segments(s, [&other[j], &other[(j + 1) % other.len()]]));
                }
            }
        }
        // One can also lie over or stick through the inside of the other.
        for (points, m) in [(&p, b), (&q, a)] {
            let (x, y) = (&m.station.x, &m.station.y);
            let (xx, yy, xy) = (dot(x, x), dot(y, y), dot(x, y));
            let flat = |p: &P| {
                let d = sub(p, &m.station.o);
                let (u, v) = (dot(&d, x), dot(&d, y));
                let den = xx * yy - xy * xy;
                [(u * yy - v * xy) / den, (v * xx - u * xy) / den]
            };
            let high = |p: &P| dot(&sub(p, &m.station.o), &m.normal);
            for ring in points {
                for i in 0..ring.len() {
                    let (s, t) = (&ring[i], &ring[(i + 1) % ring.len()]);
                    let (g, h) = (high(s), high(t));
                    if g.abs() < best && inside(outline, flat(s)) {
                        best = g.abs();
                    }
                    if g * h < 0.0 {
                        let at = add(s, &scale(&sub(t, s), &(g / (g - h))));
                        if inside(outline, flat(&at)) {
                            return 0.0;
                        }
                    }
                }
            }
        }
        let slack = self.slack[!fine as usize];
        best - slack * (a.radius + b.radius)
    }

    /// Whether two stretches lie on the two sides of a corner that joins them, so close to
    /// it that they may share room on its inner side.
    fn joined(&self, a: Part, b: Part) -> bool {
        let whole = self.track.layers.len();
        let [a, b] = if a.from < b.from { [a, b] } else { [b, a] };
        self.track.cuts.iter().any(|&cut| {
            let (before, after, end) = match cut {
                0 => (b, a, whole as f64),
                _ => (a, b, cut as f64),
            };
            if before.to > end || before.from < end - 1.0 || after.from < cut as f64 {
                return false;
            }
            let last = self.track.station((cut + whole - 1) % whole, 1.0);
            let first = self.track.station(cut, 0.0);
            let far = |s: &Station<f64>| {
                let reach = |q: &[f64; 2]| dist(&s.place(q), &s.o);
                self.rough.iter().flatten().map(reach).fold(0.0, f64::max)
            };
            let [n, m] = [&last, &first].map(|s| unit(&cross(&s.x, &s.y)));
            let (sin, cos) = (norm(&cross(&n, &m)), dot(&n, &m));
            // Between lines they share no more than this without the factor in front.
            let near = 1.3 * far(&last).max(far(&first)) * (sin / (1.0 + cos)).max(sin).max(0.5);
            [before.from, after.to]
                .iter()
                .all(|w| dist(&self.station(*w).o, &first.o) <= near)
                && after.to <= cut as f64 + 1.0
        })
    }

    /// Whether two stretches lie on the two sides of one corner between lines.
    fn mitred(&self, a: Part, b: Part) -> bool {
        let n = self.track.layers.len();
        let ((l, _), (m, _)) = (
            self.split(0.5 * (a.from + a.to)),
            self.split(0.5 * (b.from + b.to)),
        );
        let next = if l + 1 == m {
            m
        } else if m + 1 == l {
            l
        } else if self.closed && l.max(m) == n - 1 && l.min(m) == 0 {
            0
        } else {
            return false;
        };
        let line = |l: usize| matches!(self.track.layers[l][0].way, Way::Line { .. });
        n > 2 && self.track.corners[next] && line(l) && line(m)
    }

    fn check(&self) -> Result<()> {
        let n = self.track.layers.len();
        let whole = n as f64;
        let mut alone: Vec<Part> = Vec::new();
        for l in 0..n {
            for k in 0..4 {
                let at = |k: usize| l as f64 + k as f64 / 4.0;
                alone.push(Part {
                    from: at(k),
                    to: at(k + 1),
                });
            }
        }
        let mut pairs: Vec<(Part, Part)> = Vec::new();
        for (i, a) in alone.iter().enumerate() {
            pairs.extend(alone[i + 1..].iter().map(|b| (*a, *b)));
        }
        let halves = |p: Part| {
            let mid = 0.5 * (p.from + p.to);
            [Part { to: mid, ..p }, Part { from: mid, ..p }]
        };
        let refuse = |p: Part| {
            let what = "the sweep runs into itself or comes too close to tell";
            let at = self.station(0.5 * (p.from + p.to)).o;
            Err(Error::Touching { what, at })
        };
        while let Some(p) = alone.pop() {
            stop::check()?;
            if self.unfolds(p) {
                continue;
            }
            if p.to - p.from < SHORT {
                return refuse(p);
            }
            let [a, b] = halves(p);
            alone.extend([a, b]);
            pairs.push((a, b));
        }
        let mut count = 0;
        while let Some((a, b)) = pairs.pop() {
            stop::check()?;
            count += 1;
            if count > 200_000 {
                return refuse(a);
            }
            let (m, k) = (self.middle(a), self.middle(b));
            let gap = dist(&m.station.o, &k.station.o) - m.radius - k.radius;
            if gap > m.moves + k.moves || self.mitred(a, b) || self.joined(a, b) {
                continue;
            }
            let far = m.moves + k.moves;
            if self.between(&m, &k, false) > far {
                continue;
            }
            // Both together, if they lie next to each other.
            let (first, last) = if a.from < b.from { (a, b) } else { (b, a) };
            let mut spans = vec![(first.from, last.to)];
            if self.closed {
                spans.push((last.from, first.to + whole));
            }
            let cut = |from: f64, to: f64| {
                let mut cuts = self
                    .track
                    .cuts
                    .iter()
                    .flat_map(|c| [*c as f64, *c as f64 + whole]);
                cuts.any(|c| c > from && c < to)
            };
            let near = { spans }.into_iter().any(|(from, to)| {
                to - from < 1.0 && !cut(from, to) && self.unfolds(Part { from, to })
            });
            if near {
                continue;
            }
            if far < 0.05 * self.reach && self.between(&m, &k, true) > far {
                continue;
            }
            if (a.to - a.from).max(b.to - b.from) < SHORT * whole {
                return refuse(a);
            }
            // Divide the one that moves more.
            if m.moves > k.moves {
                pairs.extend(halves(a).map(|a| (a, b)));
            } else {
                pairs.extend(halves(b).map(|b| (a, b)));
            }
        }
        Ok(())
    }
}

/// Refuse a way on which the outline meets itself.
pub(crate) fn check(
    track: &Track<f64>,
    fine: &Outline,
    rough: &Outline,
    closed: bool,
) -> Result<()> {
    let sag = |around: f64| 1.0 - (std::f64::consts::PI / around).cos();
    let reach = (rough.iter().flatten())
        .map(|p| p[0].hypot(p[1]))
        .fold(0.0, f64::max);
    let (start, end) = (
        track.station(0, 0.0),
        track.station(track.layers.len() - 1, 1.0),
    );
    let back = [&end.x, &end.y].map(|v| {
        let (x, y) = (&start.x, &start.y);
        let (xx, yy, xy) = (dot(x, x), dot(y, y), dot(x, y));
        let (u, w, den) = (dot(v, x), dot(v, y), xx * yy - xy * xy);
        [(u * yy - w * xy) / den, (w * xx - u * xy) / den]
    });
    Ride {
        track,
        back,
        fine,
        rough,
        slack: [sag(96.0), sag(24.0)],
        reach,
        closed,
        middles: Known::default(),
        folds: Known::default(),
    }
    .check()
}
