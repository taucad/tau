//! Gives a surface triangles of an even size, with its outline and its sharp edges where they were.
//!
//! The usual four steps, repeated: split what is long, join what is short, turn edges that make slender triangles, and
//! move points to the middle of their neighbours.

use std::collections::{HashMap, HashSet};

use super::Unfit;
use super::space::{P, add, cross, distance, dot, length, mix, scale, sub, unit};
use super::surface::Surface;
use crate::kernel::Stop;

const ROUNDS: usize = 8;
const JOININGS: usize = 6;
/// More triangles than this take longer to bend than anybody waits.
const MOST: usize = 400_000;
/// Faces that meet at more than about 30° keep the edge between them.
const SHARP: f64 = 0.86;
/// A corner wider than 150° makes a sliver.
const FLAT: f64 = 2.6;

#[derive(Clone, Debug, Default)]
pub struct Mesh {
    pub points: Vec<P>,
    pub triangles: Vec<[u32; 3]>,
}

fn key(a: u32, b: u32) -> (u32, u32) {
    (a.min(b), a.max(b))
}

fn sides(t: &[u32; 3]) -> [(u32, u32); 3] {
    [(t[0], t[1]), (t[1], t[2]), (t[2], t[0])]
}

impl Mesh {
    pub fn cross(&self, t: &[u32; 3]) -> P {
        let [a, b, c] = t.map(|i| self.points[i as usize]);
        cross(sub(b, a), sub(c, a))
    }

    pub fn area(&self) -> f64 {
        self.triangles.iter().map(|t| length(self.cross(t)) / 2.0).sum()
    }

    fn long(&self, (a, b): (u32, u32)) -> f64 {
        distance(self.points[a as usize], self.points[b as usize])
    }

    /// The triangles at every edge, in the order of the triangles.
    pub fn edges(&self) -> HashMap<(u32, u32), Vec<u32>> {
        let mut edges: HashMap<(u32, u32), Vec<u32>> = HashMap::with_capacity(self.triangles.len() * 2);
        for (i, t) in self.triangles.iter().enumerate() {
            for (a, b) in sides(t) {
                edges.entry(key(a, b)).or_default().push(i as u32);
            }
        }
        edges
    }

    /// Leave at every edge the two largest of its triangles. Whether there were more.
    pub fn open_up(&mut self) -> bool {
        let mut gone: HashSet<u32> = HashSet::new();
        for (_, mut around) in self.edges().into_iter().filter(|(_, around)| around.len() > 2) {
            let area = |t: &u32| length(self.cross(&self.triangles[*t as usize]));
            around.sort_by(|a, b| area(b).total_cmp(&area(a)).then(a.cmp(b)));
            gone.extend(&around[2..]);
        }
        let mut name = 0;
        self.triangles.retain(|_| {
            name += 1;
            !gone.contains(&(name - 1))
        });
        !gone.is_empty()
    }

    /// The edges of the outline, in the direction of their triangle.
    pub fn rim(&self) -> Vec<(u32, u32)> {
        let edges = self.edges();
        self.triangles.iter().flat_map(sides).filter(|(a, b)| edges[&key(*a, *b)].len() == 1).collect()
    }

    /// Across the surface at each point.
    pub fn normals(&self) -> Vec<P> {
        let mut sums = vec![[0.0; 3]; self.points.len()];
        for t in &self.triangles {
            t.iter().for_each(|v| sums[*v as usize] = add(sums[*v as usize], self.cross(t)));
        }
        sums.into_iter().map(unit).collect()
    }

    /// How many surfaces there are that hang together by edges.
    pub fn count(&self) -> usize {
        self.groups(|_, _| true).iter().max().map_or(0, |last| last + 1)
    }

    /// Which flat part of the surface every triangle is of.
    pub fn flats(&self) -> Vec<usize> {
        let normals: Vec<P> = self.triangles.iter().map(|t| unit(self.cross(t))).collect();
        self.groups(|a, b| dot(normals[a as usize], normals[b as usize]) > 0.9999)
    }

    /// The triangles that are joined by edges across which `goes` is true have the same number, from zero.
    fn groups(&self, goes: impl Fn(u32, u32) -> bool) -> Vec<usize> {
        let mut beside: Vec<Vec<u32>> = vec![Vec::new(); self.triangles.len()];
        for around in self.edges().values() {
            for pair in around.windows(2).filter(|pair| goes(pair[0], pair[1])) {
                beside[pair[0] as usize].push(pair[1]);
                beside[pair[1] as usize].push(pair[0]);
            }
        }
        let mut names = vec![usize::MAX; beside.len()];
        let mut count = 0;
        for start in 0..beside.len() {
            if names[start] != usize::MAX {
                continue;
            }
            let mut waiting = vec![start as u32];
            while let Some(t) = waiting.pop() {
                if names[t as usize] == usize::MAX {
                    names[t as usize] = count;
                    waiting.extend(&beside[t as usize]);
                }
            }
            count += 1;
        }
        names
    }

    fn around(&self) -> Vec<Vec<u32>> {
        let mut around = vec![Vec::new(); self.points.len()];
        for (i, t) in self.triangles.iter().enumerate() {
            for v in t {
                around[*v as usize].push(i as u32);
            }
        }
        around
    }

    /// Halve every edge longer than `most`, until none is.
    pub fn split(&mut self, most: f64, kept: &mut HashSet<(u32, u32)>) -> Result<(), Unfit> {
        loop {
            let mut halves: HashMap<(u32, u32), u32> = HashMap::new();
            let mut next = Vec::with_capacity(self.triangles.len());
            for t in self.triangles.clone() {
                let longest = sides(&t).map(|(a, b)| self.long((a, b))).into_iter().fold(0.0, f64::max);
                for (a, b) in sides(&t) {
                    // Only the longest of a slender triangle, which makes it less so.
                    let long = self.long((a, b));
                    if long > most && long > 0.7 * longest && !halves.contains_key(&key(a, b)) {
                        self.points.push(mix(self.points[a.min(b) as usize], self.points[a.max(b) as usize], 0.5));
                        halves.insert(key(a, b), self.points.len() as u32 - 1);
                    }
                }
            }
            if halves.is_empty() {
                return Ok(());
            }
            for t in &self.triangles {
                let cut = sides(t).map(|(a, b)| halves.get(&key(a, b)).copied());
                let count = cut.iter().flatten().count();
                // Turned so that the first edge is cut, and with two that the last is whole.
                let turn = (0..3).find(|i| cut[*i].is_some() && (count != 2 || cut[(i + 2) % 3].is_none())).unwrap_or(0);
                let [a, b, c] = [0, 1, 2].map(|i| t[(i + turn) % 3]);
                match [0, 1, 2].map(|i| cut[(i + turn) % 3]) {
                    [Some(ab), Some(bc), Some(ca)] => next.extend([[a, ab, ca], [ab, b, bc], [ca, bc, c], [ab, bc, ca]]),
                    [Some(ab), Some(bc), None] if self.long((ab, c)) < self.long((a, bc)) => {
                        next.extend([[ab, b, bc], [a, ab, c], [ab, bc, c]]);
                    }
                    [Some(ab), Some(bc), None] => next.extend([[ab, b, bc], [a, ab, bc], [a, bc, c]]),
                    [Some(ab), None, None] => next.extend([[a, ab, c], [ab, b, c]]),
                    _ => next.push(*t),
                }
            }
            for ((a, b), half) in halves {
                if kept.remove(&(a, b)) {
                    kept.insert(key(a, half));
                    kept.insert(key(b, half));
                }
            }
            self.triangles = next;
            if self.triangles.len() > MOST {
                return Err(Unfit::TooFine);
            }
        }
    }

    /// Edges at the outline, and those where the surface has a sharp bend.
    pub fn creases(&self) -> HashSet<(u32, u32)> {
        let normal = |i: u32| unit(self.cross(&self.triangles[i as usize]));
        let is_kept = |around: &[u32]| match around {
            [a, b] => dot(normal(*a), normal(*b)) < SHARP,
            _ => true,
        };
        self.edges().into_iter().filter(|(_, around)| is_kept(around)).map(|(edge, _)| edge).collect()
    }

    /// The points where such edges end, meet or turn.
    pub fn corners(&self, kept: &HashSet<(u32, u32)>) -> Vec<u32> {
        let mut corners: Vec<u32> =
            Bends::new(self, kept).0.into_iter().filter(|(_, bend)| *bend == Bend::Corner).map(|(at, _)| at).collect();
        corners.sort_unstable();
        corners
    }

    /// Join the ends of edges shorter than `least`, where that turns no triangle over and makes no edge longer than `most`.
    fn collapse(&mut self, least: f64, most: f64, kept: &mut HashSet<(u32, u32)>, bends: &Bends) {
        // What is still short after that is met again in the next round.
        for _ in 0..JOININGS {
            let around = self.around();
            let mut short: Vec<(f64, (u32, u32))> =
                self.edges().into_keys().map(|edge| (self.long(edge), edge)).filter(|(long, _)| *long < least).collect();
            short.sort_by(|a, b| a.0.total_cmp(&b.0).then(a.1.cmp(&b.1)));
            let mut busy = vec![false; self.points.len()];
            let mut gone: HashMap<u32, u32> = HashMap::new();
            let near = |v: u32| -> Vec<u32> {
                let mut near: Vec<u32> =
                    around[v as usize].iter().flat_map(|t| self.triangles[*t as usize]).filter(|w| *w != v).collect();
                near.sort_unstable();
                near.dedup();
                near
            };
            for (_, (a, b)) in short {
                let along = kept.contains(&(a, b));
                // A point of a kept edge goes only along it, and a corner stays.
                let (goes, stays) = match (bends.of(a), bends.of(b)) {
                    (Bend::Free, _) => (a, b),
                    (_, Bend::Free) => (b, a),
                    (Bend::Along, _) if along => (a, b),
                    (_, Bend::Along) if along => (b, a),
                    _ => continue,
                };
                let (from, to) = (near(goes), near(stays));
                let shared = around[goes as usize].iter().filter(|t| self.triangles[**t as usize].contains(&stays)).count();
                if from.iter().filter(|v| to.contains(v)).count() != shared || from.iter().chain(&to).any(|v| busy[*v as usize]) {
                    continue;
                }
                let target = self.points[stays as usize];
                let is_bad = around[goes as usize].iter().any(|t| {
                    let t = &self.triangles[*t as usize];
                    if t.contains(&stays) {
                        return false;
                    }
                    let [p, q, r] = t.map(|v| if v == goes { target } else { self.points[v as usize] });
                    let (before, after) = (self.cross(t), cross(sub(q, p), sub(r, p)));
                    dot(unit(before), unit(after)) < 0.5
                });
                if is_bad || from.iter().any(|v| distance(self.points[*v as usize], target) > most) {
                    continue;
                }
                from.iter().chain(&to).for_each(|v| busy[*v as usize] = true);
                gone.insert(goes, stays);
            }
            if gone.is_empty() {
                return;
            }
            let now = |v: u32| gone.get(&v).copied().unwrap_or(v);
            self.triangles.iter_mut().for_each(|t| *t = t.map(now));
            self.triangles.retain(|t| t[0] != t[1] && t[1] != t[2] && t[2] != t[0]);
            *kept = kept.iter().map(|(a, b)| key(now(*a), now(*b))).filter(|(a, b)| a != b).collect();
        }
    }

    /// Turn the edge between two triangles when the angles across from it are `more` than half a turn together: the other
    /// diagonal makes them less slender.
    fn turn(&mut self, kept: &HashSet<(u32, u32)>, more: f64) {
        for _ in 0..4 {
            let edges = self.edges();
            let mut order: Vec<_> = edges.iter().filter(|(edge, around)| around.len() == 2 && !kept.contains(edge)).collect();
            order.sort();
            let mut busy = vec![false; self.triangles.len()];
            let mut new: HashSet<(u32, u32)> = HashSet::new();
            for ((a, b), around) in order {
                let (first, second) = (around[0] as usize, around[1] as usize);
                if busy[first] || busy[second] {
                    continue;
                }
                let tip = |t: usize| self.triangles[t].iter().copied().find(|v| v != a && v != b);
                let (Some(c), Some(d)) = (tip(first), tip(second)) else { continue };
                if c == d || edges.contains_key(&key(c, d)) || new.contains(&key(c, d)) {
                    continue;
                }
                let angle = |at: u32| {
                    let [u, v] = [*a, *b].map(|end| unit(sub(self.points[end as usize], self.points[at as usize])));
                    dot(u, v).clamp(-1.0, 1.0).acos()
                };
                let (one, other) = (angle(c), angle(d));
                let is_flat = one.max(other) > FLAT && one + other > std::f64::consts::PI;
                if one + other < std::f64::consts::PI + more && !is_flat {
                    continue;
                }
                // The first triangle runs from `from` to `to`.
                let goes = sides(&self.triangles[first]).contains(&(*a, *b));
                let (from, to) = if goes { (*a, *b) } else { (*b, *a) };
                let turned = [[c, from, d], [d, to, c]];
                let before = unit(add(self.cross(&self.triangles[first]), self.cross(&self.triangles[second])));
                if turned.iter().any(|t| dot(unit(self.cross(t)), before) < 0.8) {
                    continue;
                }
                self.triangles[first] = turned[0];
                self.triangles[second] = turned[1];
                (busy[first], busy[second]) = (true, true);
                new.insert(key(c, d));
            }
            if new.is_empty() {
                return;
            }
        }
    }

    fn smooth(&mut self, kept: &HashSet<(u32, u32)>, bends: &Bends, surface: &Surface, lines: &[(P, P)]) {
        let mut sums = vec![([0.0; 3], 0.0); self.points.len()];
        let mut along = vec![([0.0; 3], 0.0); self.points.len()];
        let mut normals = vec![[0.0; 3]; self.points.len()];
        for t in &self.triangles {
            let normal = self.cross(t);
            for i in 0..3 {
                normals[t[i] as usize] = add(normals[t[i] as usize], normal);
                for other in [t[(i + 1) % 3], t[(i + 2) % 3]] {
                    let sum = &mut sums[t[i] as usize];
                    *sum = (add(sum.0, self.points[other as usize]), sum.1 + 1.0);
                }
            }
        }
        for (a, b) in kept {
            for (one, other) in [(*a, *b), (*b, *a)] {
                let sum = &mut along[one as usize];
                *sum = (add(sum.0, self.points[other as usize]), sum.1 + 1.0);
            }
        }
        let moved: Vec<P> = (0..self.points.len())
            .map(|i| {
                let here = self.points[i];
                let middle = |(sum, count): (P, f64)| mix(here, scale(sum, 1.0 / count), 0.7);
                match bends.of(i as u32) {
                    Bend::Free if sums[i].1 > 0.0 => {
                        let normal = unit(normals[i]);
                        let step = sub(middle(sums[i]), here);
                        let flat = add(here, sub(step, scale(normal, dot(step, normal))));
                        surface.nearest(flat, f64::INFINITY).map_or(here, |near| near.at)
                    }
                    Bend::Along if along[i].1 > 0.0 => nearest_on(lines, middle(along[i])).unwrap_or(here),
                    _ => here,
                }
            })
            .collect();
        // Only where it turns no triangle over.
        let around = self.around();
        for (i, to) in moved.into_iter().enumerate() {
            let is_bad = around[i].iter().any(|t| {
                let t = &self.triangles[*t as usize];
                let [a, b, c] = t.map(|v| if v as usize == i { to } else { self.points[v as usize] });
                dot(unit(self.cross(t)), unit(cross(sub(b, a), sub(c, a)))) < 0.5
            });
            if !is_bad {
                self.points[i] = to;
            }
        }
    }

    /// Move points to the middle of their neighbours along `surface`, and those on its `lines` along these. The points
    /// in `fixed` stay.
    pub fn settle(&mut self, surface: &Surface, lines: &[(P, P)], fixed: &HashSet<u32>, off: f64, rounds: usize) {
        let is_on = |p: P| nearest_on(lines, p).is_some_and(|at| distance(at, p) < off);
        let on: Vec<bool> = self.points.iter().map(|p| is_on(*p)).collect();
        let is_along = |(a, b): &(u32, u32)| {
            on[*a as usize] && on[*b as usize] && is_on(mix(self.points[*a as usize], self.points[*b as usize], 0.5))
        };
        let mut kept: HashSet<(u32, u32)> = self.edges().into_keys().filter(is_along).collect();
        // Of three points in a row the line goes through all of them, and not from the first to the last.
        for t in self.triangles.iter().filter(|t| t.iter().all(|v| on[*v as usize])) {
            if let Some((a, b)) = sides(t).into_iter().max_by(|x, y| self.long(*x).total_cmp(&self.long(*y))) {
                kept.remove(&key(a, b));
            }
        }
        let bend = |v: u32| (v, if fixed.contains(&v) { Bend::Corner } else { Bend::Along });
        let bends = Bends((0..self.points.len() as u32).filter(|v| on[*v as usize]).map(bend).collect());
        for _ in 0..rounds {
            // Only what is far from square, such as three points in a row on a round outline.
            self.turn(&kept, 0.7);
            self.smooth(&kept, &bends, surface, lines);
        }
        // Two points that ended up close to each other make a needle.
        self.collapse(5.0 * off, f64::INFINITY, &mut kept, &bends);
    }

    /// The share of the points inside the outline that have six neighbours.
    pub fn regularity(&self) -> f64 {
        let around = self.around();
        let mut is_inner = vec![true; self.points.len()];
        for ((a, b), _) in self.edges().into_iter().filter(|(_, around)| around.len() != 2) {
            (is_inner[a as usize], is_inner[b as usize]) = (false, false);
        }
        let inner = || around.iter().zip(&is_inner).filter(|(_, is_inner)| **is_inner);
        inner().filter(|(around, _)| around.len() == 6).count() as f64 / inner().count().max(1) as f64
    }

    /// Drop the points no triangle uses.
    pub fn tidied(self) -> Self {
        let mut place = vec![u32::MAX; self.points.len()];
        let mut points = Vec::new();
        let triangles = self.triangles.iter().map(|t| {
            t.map(|v| {
                if place[v as usize] == u32::MAX {
                    place[v as usize] = points.len() as u32;
                    points.push(self.points[v as usize]);
                }
                place[v as usize]
            })
        });
        let triangles = triangles.collect();
        Self { points, triangles }
    }
}

pub fn nearest_on(lines: &[(P, P)], p: P) -> Option<P> {
    let on = |(a, b): &(P, P)| {
        let way = sub(*b, *a);
        mix(*a, *b, (dot(sub(p, *a), way) / dot(way, way).max(f64::MIN_POSITIVE)).clamp(0.0, 1.0))
    };
    lines.iter().map(on).min_by(|a, b| distance(*a, p).total_cmp(&distance(*b, p)))
}

#[derive(Clone, Copy, PartialEq, Eq)]
enum Bend {
    Free,
    /// On an edge that is kept.
    Along,
    /// Where kept edges end, meet or turn.
    Corner,
}

struct Bends(HashMap<u32, Bend>);

impl Bends {
    fn new(mesh: &Mesh, kept: &HashSet<(u32, u32)>) -> Self {
        let mut ends: HashMap<u32, Vec<u32>> = HashMap::new();
        for (a, b) in kept {
            ends.entry(*a).or_default().push(*b);
            ends.entry(*b).or_default().push(*a);
        }
        let bend = |(at, others): (u32, Vec<u32>)| {
            let here = mesh.points[at as usize];
            let is_straight = match others.as_slice() {
                [a, b] => {
                    let [a, b] = [*a, *b].map(|v| unit(sub(mesh.points[v as usize], here)));
                    dot(a, b) < -0.7
                }
                _ => false,
            };
            (at, if is_straight { Bend::Along } else { Bend::Corner })
        };
        Self(ends.into_iter().map(bend).collect())
    }

    fn of(&self, point: u32) -> Bend {
        self.0.get(&point).copied().unwrap_or(Bend::Free)
    }
}

/// The same surface with points about `spacing` apart.
pub fn even(mesh: &Mesh, spacing: f64, stop: &Stop) -> Result<Mesh, Unfit> {
    let surface = Surface::new(&mesh.points, &mesh.triangles);
    let mut kept = mesh.creases();
    let lines: Vec<(P, P)> = {
        let mut order: Vec<_> = kept.iter().copied().collect();
        order.sort_unstable();
        order.into_iter().map(|(a, b)| (mesh.points[a as usize], mesh.points[b as usize])).collect()
    };
    let area: f64 = mesh.triangles.iter().map(|t| length(mesh.cross(t)) / 2.0).sum();
    if area / (spacing * spacing) > MOST as f64 / 4.0 {
        return Err(Unfit::TooFine);
    }
    let mut mesh = mesh.clone();
    for _ in 0..ROUNDS {
        stop.check()?;
        mesh.split(spacing * 4.0 / 3.0, &mut kept)?;
        let bends = Bends::new(&mesh, &kept);
        mesh.collapse(spacing * 0.8, spacing * 4.0 / 3.0, &mut kept, &bends);
        mesh.turn(&kept, 0.01);
        let bends = Bends::new(&mesh, &kept);
        mesh.smooth(&kept, &bends, &surface, &lines);
        mesh.turn(&kept, 0.01);
    }
    Ok(mesh.tidied())
}
