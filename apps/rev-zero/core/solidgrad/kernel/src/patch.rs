// Changed for Rev0, as README.md beside `src` says.
//! Triangles that fill a region of a surface, in flat coordinates.
//!
//! The coordinates may repeat with a period in `x`, as they do around a
//! cylinder. Ties, such as points on a common circle, are decided by order and
//! not by rounding, so nearby shapes get the same triangles.

use crate::error::{Error, Result};
use std::collections::HashMap;
use std::hash::{BuildHasherDefault, Hasher};

/// Mixes small numbers that nobody chooses to collide. The standard one is made to
/// withstand that, and took a fifth of the time of a face.
#[derive(Default)]
struct Mix(u64);

impl Hasher for Mix {
    fn finish(&self) -> u64 {
        self.0 ^ (self.0 >> 32)
    }
    fn write(&mut self, bytes: &[u8]) {
        bytes.iter().for_each(|b| self.write_u64(*b as u64));
    }
    fn write_u64(&mut self, x: u64) {
        self.0 = (self.0.rotate_left(23) ^ x).wrapping_mul(0x9e37_79b9_7f4a_7c15);
    }
    fn write_usize(&mut self, x: usize) {
        self.write_u64(x as u64);
    }
    fn write_i32(&mut self, x: i32) {
        self.write_u64(x as u32 as u64);
    }
}

/// A node seen from a triangle, `lap` periods away from its own place.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) struct Corner {
    pub node: usize,
    pub lap: i32,
}

pub(crate) type Tri = [Corner; 3];
/// A directed edge: its nodes, and how many laps the second lies ahead. Around
/// a cylinder two nodes can be joined on both sides.
pub(crate) type Way = (usize, usize, i32);
type P2 = [f64; 2];

/// Lengths below this share of the patch count as nothing.
const FLAT: f64 = 1e-11;
/// How much better a choice must be to replace an earlier one.
const TIE: f64 = 0.01;
/// Two ways to divide four corners closer than this are equally good.
const EVEN: f64 = 2e-3;
const FAILED: Error = Error::Inconsistent("a face could not be divided into triangles");

pub(crate) struct Patch {
    pub nodes: Vec<P2>,
    pub tris: Vec<Tri>,
    pub period: f64,
    /// Heights below this are zero.
    flat: f64,
    /// The triangle to the left of each directed edge.
    left: HashMap<Way, usize, BuildHasherDefault<Mix>>,
    /// Edges of the triangles made since `news` was called, seen from their
    /// first node. Some may be gone again.
    fresh: Vec<Way>,
}

/// A closed walk with the region on its left. `turns` counts the periods that
/// it advances.
pub(crate) struct Loop {
    pub nodes: Vec<usize>,
    pub turns: i32,
}

pub(crate) fn way(a: Corner, b: Corner) -> Way {
    (a.node, b.node, b.lap - a.lap)
}
fn back((a, b, lap): Way) -> Way {
    (b, a, -lap)
}
fn area2(a: P2, b: P2, c: P2) -> f64 {
    (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0])
}
fn gap(a: P2, b: P2) -> f64 {
    // Coordinates are distances on a part, so their squares neither overflow nor vanish.
    let (x, y) = (a[0] - b[0], a[1] - b[1]);
    (x * x + y * y).sqrt()
}

impl Patch {
    /// Fill the region bounded by the loops.
    pub fn fill(nodes: Vec<P2>, period: f64, loops: Vec<Loop>) -> Result<Patch> {
        let mut size: f64 = 0.0;
        for p in &nodes {
            size = size.max(gap(*p, nodes[0]));
        }
        let mut out = Patch {
            nodes,
            tris: vec![],
            period,
            flat: FLAT * size,
            left: HashMap::default(),
            fresh: vec![],
        };
        let ring = out.join(loops)?;
        for part in out.lobes(ring) {
            out.clip(part)?;
        }
        for i in 0..out.tris.len() {
            out.link(i)?;
        }
        out.improve(out.edges())?;
        out.tidy()?;
        Ok(out)
    }

    /// Twice the area of a strip as long as the patch that counts as nothing.
    fn thin(&self) -> f64 {
        self.flat * (self.flat / FLAT)
    }

    pub fn at(&self, c: Corner) -> P2 {
        let [x, y] = self.nodes[c.node];
        [x + c.lap as f64 * self.period, y]
    }

    /// Height of a triangle over its longest side, negative if turned over.
    fn height(&self, t: &Tri) -> (f64, f64) {
        let [a, b, c] = t.map(|c| self.at(c));
        let long = gap(a, b).max(gap(b, c)).max(gap(c, a));
        (area2(a, b, c) / long.max(1e-300), long)
    }

    /// Whether the open segment `a b` meets the segment `p q`.
    fn blocks(&self, a: P2, b: P2, p: P2, q: P2) -> bool {
        let len = gap(a, b).max(1e-300);
        let on = |x: P2| {
            let along = (x[0] - a[0]) * (b[0] - a[0]) + (x[1] - a[1]) * (b[1] - a[1]);
            let end = gap(x, a) <= self.flat || gap(x, b) <= self.flat;
            let near = (area2(a, b, x) / len).abs() <= self.flat;
            !end && near && along > 0.0 && along < len * len
        };
        if on(p) || on(q) {
            return true;
        }
        let near = |x: P2| (area2(a, b, x) / len).abs() <= self.flat;
        let len = gap(p, q).max(1e-300);
        let close = |x: P2| (area2(p, q, x) / len).abs() <= self.flat;
        if near(p) || near(q) || close(a) || close(b) {
            return false;
        }
        (area2(a, b, p) > 0.0) != (area2(a, b, q) > 0.0)
            && (area2(p, q, a) > 0.0) != (area2(p, q, b) > 0.0)
    }

    /// Join the loops into one by bridges that are walked in both directions.
    fn join(&self, loops: Vec<Loop>) -> Result<Vec<Corner>> {
        let still = |l: &Loop| -> Vec<Corner> {
            let at = |&node: &usize| Corner { node, lap: 0 };
            l.nodes.iter().map(at).collect()
        };
        let area = |l: &Loop| -> f64 {
            let p = |i: usize| self.nodes[l.nodes[i % l.nodes.len()]];
            let o = p(0);
            (0..l.nodes.len()).map(|i| area2(o, p(i), p(i + 1))).sum()
        };
        let around: Vec<usize> = (0..loops.len()).filter(|&i| loops[i].turns != 0).collect();
        let first = match around[..] {
            [] => (0..loops.len())
                .max_by(|&i, &j| area(&loops[i]).total_cmp(&area(&loops[j])))
                .ok_or(FAILED)?,
            [i, j] if loops[i].turns + loops[j].turns == 0 => {
                if loops[i].turns > 0 {
                    i
                } else {
                    j
                }
            }
            _ => return Err(FAILED),
        };
        let mut ring = still(&loops[first]);
        let mut rest: Vec<(Vec<Corner>, i32)> = Vec::new();
        for (i, l) in loops.iter().enumerate().filter(|(i, _)| *i != first) {
            // A slit, along which a wall is infinitely thin, has no area.
            if l.turns == 0 && area(l) > self.thin() {
                return Err(FAILED);
            }
            rest.push((still(&loops[i]), l.turns));
        }
        if loops[first].turns != 0 {
            // Bridge the two loops that go around before anything else.
            let k = rest.iter().position(|r| r.1 != 0).ok_or(FAILED)?;
            let other = rest.remove(k);
            ring = loop {
                match self.bridge_around(ring.clone(), other.0.clone(), &rest) {
                    Err(e) if rest.is_empty() => return Err(e),
                    // Holes that reach past each other's copies leave no way through.
                    Err(_) => self.join_hole(&mut ring, &mut rest, &other)?,
                    Ok(ring) => break ring,
                }
            };
        }
        // The nearest ring corner to each corner that is not yet joined.
        let mut best: Vec<Vec<(f64, Corner, i32)>> = rest
            .iter()
            .map(|r| vec![(f64::INFINITY, ring[0], 0); r.0.len()])
            .collect();
        let mut fresh = ring.clone();
        while !rest.is_empty() {
            for (hole, best) in rest.iter().zip(&mut best) {
                for (i, (c, b)) in hole.0.iter().zip(best).enumerate() {
                    for r in &fresh {
                        let (d, lap) = self.reach(*r, *c);
                        if d < b.0 * (1.0 - TIE) && self.meets(&hole.0, 0, i, *r, lap) {
                            *b = (d, *r, lap);
                        }
                    }
                }
            }
            let mut pairs: Vec<(f64, usize, usize)> = Vec::new();
            for (h, b) in best.iter().enumerate() {
                pairs.extend(b.iter().enumerate().map(|(i, b)| (b.0, h, i)));
            }
            let pick = self.first_clear(
                &mut pairs,
                |&(_, h, i)| {
                    let (_, r, lap) = best[h][i];
                    let c = Corner {
                        lap,
                        ..rest[h].0[i]
                    };
                    (r, c)
                },
                &ring,
                &rest,
            )?;
            let (_, h, i) = pick;
            let (best_gap, r, lap) = best[h][i];
            let hole = rest.remove(h).0;
            best.remove(h);
            fresh = self.splice(&mut ring, 0, hole, i, (r, lap, best_gap))?;
        }
        Ok(ring)
    }

    /// Join the nearest hole to a rim that goes around.
    fn join_hole(
        &self,
        rim: &mut Vec<Corner>,
        holes: &mut Vec<(Vec<Corner>, i32)>,
        other: &(Vec<Corner>, i32),
    ) -> Result<()> {
        let mut pairs = Vec::new();
        for (h, (hole, _)) in holes.iter().enumerate() {
            for (i, c) in hole.iter().enumerate() {
                let mut best = (f64::INFINITY, (rim[0], 0, h), i);
                for r in rim.iter() {
                    let (d, lap) = self.reach(*r, *c);
                    if d < best.0 * (1.0 - TIE) && self.meets(hole, 0, i, *r, lap) {
                        best = (d, (*r, lap, h), i);
                    }
                }
                pairs.push(best);
            }
        }
        let mut walls = holes.clone();
        walls.extend([(rim.clone(), 1), other.clone()]);
        let ends = |&(_, (r, lap, h), i): &(f64, (Corner, i32, usize), usize)| {
            let c = holes[h].0[i];
            (r, Corner { lap, ..c })
        };
        let (d, (r, lap, h), i) = self.first_clear(&mut pairs, ends, &[], &walls)?;
        self.splice(rim, 1, holes.remove(h).0, i, (r, lap, d))?;
        Ok(())
    }

    /// Walk around a hole on the way along a ring, from the ring's corner `r` to corner `i`
    /// of the hole and back. Gives the hole as it is now in the ring.
    fn splice(
        &self,
        ring: &mut Vec<Corner>,
        turns: i32,
        mut hole: Vec<Corner>,
        i: usize,
        (r, lap, best_gap): (Corner, i32, f64),
    ) -> Result<Vec<Corner>> {
        hole.rotate_left(i);
        hole.push(hole[0]);
        // A corner on the cut of a band is in the ring once on each side.
        let n = ring.len();
        // From a rim that it touches, look along the hole.
        let ahead = if best_gap <= self.flat { 1 } else { 0 };
        let by = |k: usize| {
            if ring[k].node == r.node {
                Some(ring[k].lap - r.lap)
            } else {
                (gap(self.at(ring[k]), self.at(r)) <= self.flat).then_some(0)
            }
        };
        let (place, by) = (0..n)
            .filter_map(|k| by(k).map(|by| (k, by)))
            .find(|&(k, by)| {
                let to = Corner {
                    lap: hole[ahead].lap + lap + by,
                    ..hole[ahead]
                };
                let (mut before, mut after) = (ring[(k + n - 1) % n], ring[(k + 1) % n]);
                before.lap -= if k == 0 { turns } else { 0 };
                after.lap += if k + 1 == n { turns } else { 0 };
                self.opens(before, ring[k], after, self.at(to))
            })
            .ok_or(FAILED)?;
        let r = ring[place];
        let lap = lap + by;
        hole.iter_mut().for_each(|c| c.lap += lap);
        let walked = hole.clone();
        hole.push(r);
        ring.splice(place + 1..place + 1, hole);
        Ok(walked)
    }

    /// Distance between corners, with the lap that brings `b` closest.
    fn reach(&self, a: Corner, b: Corner) -> (f64, i32) {
        let (p, q) = (self.at(a), self.at(b));
        let lap = if self.period > 0.0 {
            ((p[0] - q[0]) / self.period).round() as i32
        } else {
            0
        };
        (gap(p, [q[0] + lap as f64 * self.period, q[1]]), b.lap + lap)
    }

    /// Whether a way from `to` to corner `i` of a walk, moved to `lap`, comes from the side
    /// of the region. Of two corners at one place, only one may be on that side.
    fn meets(&self, walk: &[Corner], turns: i32, i: usize, to: Corner, lap: i32) -> bool {
        let n = walk.len();
        let corner = |k: usize, by: i32| Corner {
            lap: walk[k].lap + by + lap - walk[i].lap,
            ..walk[k]
        };
        let before = match i {
            0 => corner(n - 1, -turns),
            _ => corner(i - 1, 0),
        };
        let after = match i + 1 {
            k if k == n => corner(0, turns),
            k => corner(k, 0),
        };
        let (here, to) = (corner(i, 0), self.at(to));
        gap(self.at(here), to) <= self.flat || self.opens(before, here, after, to)
    }

    /// Whether the way from `b` to `to` starts inside the corner at `b`.
    fn opens(&self, a: Corner, b: Corner, c: Corner, to: P2) -> bool {
        let [a, b, c] = [a, b, c].map(|c| self.at(c));
        let (l, r) = (area2(a, b, to) > 0.0, area2(b, c, to) > 0.0);
        if area2(a, b, c) >= 0.0 {
            l && r
        } else {
            l || r
        }
    }

    /// The shortest pair whose connection crosses nothing.
    fn first_clear<T: Copy>(
        &self,
        pairs: &mut [(f64, T, usize)],
        ends: impl Fn(&(f64, T, usize)) -> (Corner, Corner),
        ring: &[Corner],
        rest: &[(Vec<Corner>, i32)],
    ) -> Result<(f64, T, usize)> {
        let shortest = |pairs: &[(f64, T, usize)]| {
            let mut best: Option<usize> = None;
            for (i, p) in pairs.iter().enumerate() {
                if p.0.is_finite() && best.is_none_or(|b| p.0 < pairs[b].0 * (1.0 - TIE)) {
                    best = Some(i);
                }
            }
            best
        };
        let laps = if self.period > 0.0 { -2..=2 } else { 0..=0 };
        for _ in 0..pairs.len() {
            let i = shortest(pairs).ok_or(FAILED)?;
            let (a, b) = ends(&pairs[i]);
            let (a, b) = (self.at(a), self.at(b));
            let mut clear = true;
            let sides = std::iter::once((ring, 0)).chain(rest.iter().map(|r| (&r.0[..], r.1)));
            for (walk, turns) in sides {
                for k in 0..walk.len() {
                    let (p, mut q) = (walk[k], walk[(k + 1) % walk.len()]);
                    if k + 1 == walk.len() {
                        q.lap += turns;
                    }
                    for lap in laps.clone() {
                        let by = |mut c: Corner| {
                            c.lap += lap;
                            self.at(c)
                        };
                        clear &= !self.blocks(a, b, by(p), by(q));
                    }
                }
            }
            if clear {
                return Ok(pairs[i]);
            }
            pairs[i].0 = f64::INFINITY;
        }
        Err(FAILED)
    }

    /// Cut a band open along a bridge between its two rims.
    fn bridge_around(
        &self,
        mut a: Vec<Corner>,
        mut b: Vec<Corner>,
        rest: &[(Vec<Corner>, i32)],
    ) -> Result<Vec<Corner>> {
        let mut pairs = Vec::new();
        for (i, p) in a.iter().enumerate() {
            let mut best = (f64::INFINITY, (i, 0), 0);
            for (j, q) in b.iter().enumerate() {
                let (d, lap) = self.reach(*p, *q);
                let far = Corner { lap, ..*q };
                if d < best.0 * (1.0 - TIE)
                    && self.meets(&b, -1, j, *p, lap)
                    && self.meets(&a, 1, i, far, p.lap)
                {
                    best = (d, (i, lap), j);
                }
            }
            pairs.push(best);
        }
        let mut others = rest.to_vec();
        others.push((a.clone(), 1));
        others.push((b.clone(), -1));
        let ends = |&(_, (i, lap), j): &(f64, (usize, i32), usize)| (a[i], Corner { lap, ..b[j] });
        let (_, (i, lap), j) = self.first_clear(&mut pairs, ends, &[], &others)?;
        let turn = |walk: &mut Vec<Corner>, k: usize, turns: i32, lap: i32| {
            walk[..k].iter_mut().for_each(|c| c.lap += turns);
            walk.rotate_left(k);
            walk.push(Corner {
                lap: walk[0].lap + turns,
                ..walk[0]
            });
            walk.iter_mut().for_each(|c| c.lap += lap);
        };
        turn(&mut a, i, 1, 0);
        turn(&mut b, j, -1, lap + 1);
        a.extend(b);
        Ok(a)
    }

    /// The parts of a ring on both sides of each place at which it touches itself. Its two
    /// nodes there are joined, by triangles without any area, so that the mesh stays
    /// closed. A hole that touches the rim is no such part.
    fn lobes(&mut self, ring: Vec<Corner>) -> Vec<Vec<Corner>> {
        let area = |s: &Self, ring: &[Corner]| -> f64 {
            let at = |i: usize| s.at(ring[i % ring.len()]);
            (0..ring.len())
                .map(|i| area2(at(0), at(i), at(i + 1)))
                .sum()
        };
        let mut out = Vec::new();
        let mut todo = vec![ring];
        while let Some(ring) = todo.pop() {
            let mut order: Vec<usize> = (0..ring.len()).collect();
            order.sort_by(|&i, &j| self.at(ring[i])[0].total_cmp(&self.at(ring[j])[0]));
            let mut pairs: Vec<(usize, usize)> = Vec::new();
            for (k, &i) in order.iter().enumerate() {
                let p = self.at(ring[i]);
                let near = order[k + 1..].iter();
                let near = near.take_while(|&&j| self.at(ring[j])[0] - p[0] <= self.flat);
                let same = near.filter(|&&j| {
                    ring[i].node != ring[j].node && gap(p, self.at(ring[j])) <= self.flat
                });
                pairs.extend(same.map(|&j| (i.min(j), i.max(j))));
            }
            pairs.sort();
            let least = self.thin();
            let parts = pairs.into_iter().find_map(|(i, j)| {
                let one = ring[i..j].to_vec();
                let two = [&ring[j..], &ring[..i]].concat();
                (area(self, &one) > least && area(self, &two) > least).then_some([one, two])
            });
            match parts {
                Some(parts) => {
                    let [a, b] = [parts[0][0], parts[1][0]];
                    for (part, end) in parts.iter().zip([b, a]) {
                        self.tris.push([part[part.len() - 1], end, part[0]]);
                    }
                    todo.extend(parts);
                }
                None => out.push(ring),
            }
        }
        out
    }

    /// Cut off one well-shaped corner after another.
    fn clip(&mut self, mut ring: Vec<Corner>) -> Result<()> {
        // Two loops that touch are joined there by nothing but a point.
        let mut k = 0;
        while ring.len() > 3 && k < ring.len() {
            let n = ring.len();
            let t = [ring[(k + n - 1) % n], ring[k], ring[(k + 1) % n]];
            if t[1].node != t[2].node && gap(self.at(t[1]), self.at(t[2])) <= self.flat {
                self.tris.push(t);
                ring.remove(k);
                k = k.saturating_sub(1);
            } else {
                k += 1;
            }
        }
        // Between an arc and its chord there is nothing until the arc is divided.
        if ring.len() < 3 {
            return Err(FAILED);
        }
        let ear = |s: &Self, ring: &[Corner], i: usize| -> f64 {
            let n = ring.len();
            let t = [ring[(i + n - 1) % n], ring[i], ring[(i + 1) % n]];
            let (height, long) = s.height(&t);
            if height <= s.flat {
                return 0.0;
            }
            let [a, b, c] = t.map(|c| s.at(c));
            // Most corners are far away from this one, which the box around it tells at once.
            let low = [0, 1].map(|k| a[k].min(b[k]).min(c[k]) - 2.0 * s.flat);
            let high = [0, 1].map(|k| a[k].max(b[k]).max(c[k]) + 2.0 * s.flat);
            let side = |p: P2, q: P2, x: P2| area2(p, q, x) >= -s.flat * gap(p, q);
            let same = |p: P2, q: P2| gap(p, q) <= s.flat;
            // Whether the way from corner `q` of the triangle leads into it.
            let into = |p: P2, q: P2, r: P2, x: P2| {
                area2(p, q, x) > s.flat * gap(p, q) && area2(q, r, x) > s.flat * gap(q, r)
            };
            let inside = |(k, r): (usize, &Corner)| {
                let x = s.at(*r);
                if (0..2).any(|k| x[k] < low[k] || x[k] > high[k]) {
                    return false;
                }
                if [(i + n - 1) % n, i, (i + 1) % n].contains(&k) {
                    return false;
                }
                let Some(m) = [a, b, c].iter().position(|q| same(*q, x)) else {
                    return side(a, b, x) && side(b, c, x) && side(c, a, x);
                };
                // The region touches itself at this corner.
                let [p, q, r] = [[c, a, b], [a, b, c], [b, c, a]][m];
                let beside = [ring[(k + n - 1) % n], ring[(k + 1) % n]];
                beside.iter().any(|w| into(p, q, r, s.at(*w)))
            };
            if ring.iter().enumerate().any(inside) {
                return 0.0;
            }
            height / long
        };
        let mut ears: Vec<f64> = (0..ring.len()).map(|i| ear(self, &ring, i)).collect();
        while ring.len() > 3 {
            let pick = |ears: &[f64]| {
                let mut best = 0;
                for (i, e) in ears.iter().enumerate() {
                    if *e > ears[best] * (1.0 + TIE) {
                        best = i;
                    }
                }
                best
            };
            let mut i = pick(&ears);
            if ears[i] == 0.0 {
                // Corners that were in the way may be gone by now.
                ears = (0..ring.len()).map(|i| ear(self, &ring, i)).collect();
                i = pick(&ears);
                if ears[i] == 0.0 {
                    return Err(FAILED);
                }
            }
            let n = ring.len();
            self.tris
                .push([ring[(i + n - 1) % n], ring[i], ring[(i + 1) % n]]);
            ring.remove(i);
            ears.remove(i);
            let n = ring.len();
            for k in [(i + n - 1) % n, i % n] {
                ears[k] = ear(self, &ring, k);
            }
        }
        let last = [ring[0], ring[1], ring[2]];
        if self.height(&last).0 <= self.flat {
            return Err(FAILED);
        }
        self.tris.push(last);
        Ok(())
    }

    fn link(&mut self, t: usize) -> Result<()> {
        for k in 0..3 {
            let key = way(self.tris[t][k], self.tris[t][(k + 1) % 3]);
            if self.left.insert(key, t).is_some_and(|old| old != t) {
                return Err(FAILED);
            }
            let (a, b, lap) = key;
            let first = (a, 0) < (b, lap);
            self.fresh.push(if first { key } else { back(key) });
        }
        Ok(())
    }

    fn unlink(&mut self, t: usize) {
        for k in 0..3 {
            let key = way(self.tris[t][k], self.tris[t][(k + 1) % 3]);
            self.left.remove(&key);
        }
    }

    /// The two triangles on an inner edge as `[a, b, c]` and `[b, a, d]`, both
    /// seen from the first.
    fn around(&self, edge: Way) -> Option<([usize; 2], Tri, Corner)> {
        let (&s, &t) = (self.left.get(&edge)?, self.left.get(&back(edge))?);
        let turned = |t: usize, edge: Way| -> Tri {
            let v = self.tris[t];
            let k = (0..3).find(|&k| way(v[k], v[(k + 1) % 3]) == edge).unwrap();
            [v[k], v[(k + 1) % 3], v[(k + 2) % 3]]
        };
        let (one, two) = (turned(s, edge), turned(t, back(edge)));
        let d = Corner {
            lap: two[2].lap + one[1].lap - two[0].lap,
            ..two[2]
        };
        Some(([s, t], one, d))
    }

    /// Exchange edges until the triangles are as even as their corners allow.
    pub fn improve(&mut self, todo: Vec<Way>) -> Result<()> {
        self.exchange(todo, |gain, _, _| gain < -TIE)
    }

    /// Make the triangles depend on the nodes alone, and not on the order in
    /// which they were made. Where either way to divide four corners is as
    /// good, take the one from the first node. Then sort the triangles.
    pub fn tidy(&mut self) -> Result<()> {
        let first = |e: [Corner; 2]| e[0].node.min(e[1].node);
        let todo = self.edges();
        self.exchange(todo, |gain, old, new| {
            gain.abs() < EVEN && first(new) < first(old)
        })?;
        for t in &mut self.tris {
            let k = (0..3).min_by_key(|&k| (t[k].node, t[k].lap)).unwrap();
            t.rotate_left(k);
        }
        self.tris.sort_by_key(|t| t.map(|c| (c.node, c.lap)));
        self.left.clear();
        (0..self.tris.len()).try_for_each(|t| self.link(t))
    }

    fn edges(&self) -> Vec<Way> {
        let sides = |t: &Tri| [0, 1, 2].map(|k| way(t[k], t[(k + 1) % 3]));
        self.tris.iter().flat_map(sides).collect()
    }

    /// Exchange the edges that `better` says to, given a measure that is
    /// negative when the exchange is more even, the old edge and the new one.
    fn exchange(
        &mut self,
        mut todo: Vec<Way>,
        better: impl Fn(f64, [Corner; 2], [Corner; 2]) -> bool,
    ) -> Result<()> {
        // Around a circle every edge may have to change places with most others.
        let count = self.tris.len();
        let mut left = 100 * (count + 100) + count * count;
        while let Some(edge) = todo.pop() {
            let Some((at, [a, b, c], d)) = self.around(edge) else {
                continue;
            };
            // Cotangents keep their meaning in long thin triangles, where the
            // angles themselves are all close to zero or a half turn.
            let cotangent = |p: Corner, tip: Corner, q: Corner| {
                let [p, t, q] = [p, tip, q].map(|c| self.at(c));
                let dot = (p[0] - t[0]) * (q[0] - t[0]) + (p[1] - t[1]) * (q[1] - t[1]);
                dot / area2(t, p, q).abs()
            };
            let gain = cotangent(a, c, b) + cotangent(b, d, a);
            if !better(gain, [a, b], [c, d]) {
                continue;
            }
            let new = [[a, d, c], [d, b, c]];
            if new.iter().any(|t| self.height(t).0 <= self.flat)
                || self.left.contains_key(&way(c, d))
                || self.left.contains_key(&way(d, c))
            {
                continue;
            }
            left -= 1;
            if left == 0 {
                return Err(FAILED);
            }
            at.iter().for_each(|&t| self.unlink(t));
            for (t, new) in at.into_iter().zip(new) {
                self.tris[t] = new;
                self.link(t)?;
            }
            let ring = [a, d, b, c, a];
            todo.extend(ring.windows(2).map(|w| way(w[0], w[1])));
        }
        Ok(())
    }

    /// Put a node on the middle of an inner edge. Returns the ends of the edge
    /// as seen from where the node is placed.
    pub fn split(&mut self, edge: Way) -> Result<[Corner; 2]> {
        let (at, [a, b, c], d) = self.around(edge).ok_or(FAILED)?;
        let (x, y) = (self.at(a), self.at(b));
        let p = [0.5 * (x[0] + y[0]), 0.5 * (x[1] + y[1])];
        let m = Corner {
            node: self.nodes.len(),
            lap: 0,
        };
        self.nodes.push(p);
        at.iter().for_each(|&t| self.unlink(t));
        let new = [[a, m, c], [m, b, c], [b, m, d], [m, a, d]];
        self.tris[at[0]] = new[0];
        self.tris[at[1]] = new[1];
        self.tris.extend(&new[2..]);
        let n = self.tris.len();
        for t in [at[0], at[1], n - 2, n - 1] {
            self.link(t)?;
        }
        let ring = [a, d, b, c, a];
        self.improve(ring.windows(2).map(|w| way(w[0], w[1])).collect())?;
        Ok([a, b])
    }

    /// Edges that may be new since the last call, each seen from its first node.
    pub fn news(&mut self) -> Vec<Way> {
        std::mem::take(&mut self.fresh)
    }

    /// Edges with a triangle on one side only.
    pub fn rims(&self) -> Vec<Way> {
        let mut out = self.edges();
        out.retain(|e| !self.is_inner(*e));
        out
    }

    /// Whether this edge still has a triangle on both sides.
    pub fn is_inner(&self, edge: Way) -> bool {
        self.left.contains_key(&edge) && self.left.contains_key(&back(edge))
    }
}
