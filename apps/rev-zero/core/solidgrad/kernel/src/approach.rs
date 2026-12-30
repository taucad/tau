//! What is about to touch or vanish when a part's dimensions change.
//!
//! The faces and edges of a part stay the same until two of them that are apart
//! come together: opposite walls meet, a hole reaches a side, an edge between
//! two corners shrinks to nothing. Each such distance and its rates say about
//! how far a parameter can go. Distances between faces are found from points
//! along their edges and by projecting to and fro, so they are close, not exact.

use crate::error::Result;
use crate::solid::{Edge, Solid};
use crate::vec3::{add, dist, dot, norm, scale, solve3, sub, unit, Bounds, P};

/// Two features that are some distance apart.
#[derive(Clone, Debug)]
pub struct Gap {
    /// The surfaces that would meet.
    pub between: [String; 2],
    pub size: f64,
    /// How fast it widens with each design parameter.
    pub rates: Vec<f64>,
}

/// A point of a face, with the surfaces that hold it.
struct Spot {
    p: P,
    on: Vec<usize>,
}

/// Points along each edge for a first look.
const LOOKS: usize = 12;

impl Solid {
    /// The distances between faces that do not touch, and between the ends of
    /// edges.
    pub fn gaps(&self) -> Result<Vec<Gap>> {
        let _fit = crate::fit::from(&[self]);
        let mut out = Vec::new();
        let mut spots = Vec::new();
        for e in &self.edges {
            let row = self.spots_on(e)?;
            out.extend(self.length_left(e, &row));
            spots.push(row);
        }
        let touching: Vec<Vec<usize>> = (self.faces.iter())
            .map(|f| {
                let edges = f.loops.iter().flatten().map(|c| &self.edges[c.edge]);
                let near = |e: &Edge| {
                    let ends = e.ends.iter().flatten().flat_map(|&v| &self.vertices[v].on);
                    ends.chain(&e.between).copied().collect::<Vec<_>>()
                };
                let mut near: Vec<usize> = edges.flat_map(near).collect();
                near.push(f.surface);
                near
            })
            .collect();
        for j in 0..self.faces.len() {
            for i in 0..j {
                if touching[i].contains(&self.faces[j].surface)
                    || touching[j].contains(&self.faces[i].surface)
                {
                    continue;
                }
                let Some([p, q]) = self.closest(&spots, [i, j])? else {
                    continue;
                };
                let size = dist(&p.p, &q.p);
                if size > 0.0 {
                    let way = unit(&sub(&q.p, &p.p));
                    let mut rates = self.speed_along(&q, &way);
                    let back = self.speed_along(&p, &way);
                    rates.iter_mut().zip(back).for_each(|(r, b)| *r -= b);
                    out.push(self.gap([i, j].map(|f| self.faces[f].surface), size, rates));
                }
            }
        }
        Ok(out)
    }

    fn gap(&self, between: [usize; 2], size: f64, rates: Vec<f64>) -> Gap {
        Gap {
            between: between.map(|s| self.surfaces[s].name.clone()),
            size,
            rates,
        }
    }

    fn spots_on(&self, e: &Edge) -> Result<Vec<Spot>> {
        let last = if e.ends.is_some() { LOOKS } else { LOOKS - 1 };
        (0..=last)
            .map(|k| {
                let t = e.range.0 + (e.range.1 - e.range.0) * k as f64 / LOOKS as f64;
                let mut on = e.on.to_vec();
                match (e.ends, k) {
                    (Some([a, _]), 0) => on.extend(&self.vertices[a].on),
                    (Some([_, b]), LOOKS) => on.extend(&self.vertices[b].on),
                    _ => {}
                }
                let p = self.sample(e, t)?.p;
                Ok(Spot { p, on })
            })
            .collect()
    }

    /// How much is left between the ends of an edge, or of a closed one.
    fn length_left(&self, e: &Edge, row: &[Spot]) -> Option<Gap> {
        let Some([a, b]) = e.ends else {
            // The rate of a closed line of points that move as little as the
            // surfaces allow.
            let n = row.len();
            let mut size = 0.0;
            let mut rates = vec![0.0; self.parameters()];
            for i in 0..n {
                let (p, q) = (&row[i], &row[(i + 1) % n]);
                let way = unit(&sub(&q.p, &p.p));
                size += dist(&p.p, &q.p);
                let (ahead, back) = (self.speed_along(q, &way), self.speed_along(p, &way));
                for (r, (x, y)) in rates.iter_mut().zip(ahead.iter().zip(back)) {
                    *r += x - y;
                }
            }
            return Some(self.gap(e.between, size, rates));
        };
        let size = dist(&row[0].p, &row[LOOKS].p);
        if a == b || size == 0.0 {
            return None;
        }
        let way = unit(&sub(&row[LOOKS].p, &row[0].p));
        let mut rates = self.speed_along(&row[LOOKS], &way);
        let back = self.speed_along(&row[0], &way);
        rates.iter_mut().zip(back).for_each(|(r, b)| *r -= b);
        // The faces past either end would meet.
        let past = |v: usize| {
            let on = self.vertices[v].on.iter();
            on.copied()
                .find(|s| !e.on.contains(s) && !e.between.contains(s))
        };
        let between = match (past(a), past(b)) {
            (Some(a), Some(b)) if a != b => [a, b],
            _ => e.between,
        };
        Some(self.gap(between, size, rates))
    }

    /// How fast a point that stays on its surfaces moves in a direction, with
    /// each parameter. What the surfaces leave open does not count.
    fn speed_along(&self, spot: &Spot, way: &P) -> Vec<f64> {
        // Pick surfaces with clearly different normals.
        let mut feet: Vec<(P, Vec<f64>)> = Vec::new();
        let mut frame: Vec<P> = Vec::new();
        let shed = |frame: &[P], n: &P| {
            let cut = |n: P, f: &P| sub(&n, &scale(f, &dot(&n, f)));
            frame.iter().fold(*n, cut)
        };
        for &s in &spot.on {
            let foot = self.normal_rate(s, &spot.p);
            let rest = shed(&frame, &foot.0);
            if frame.len() < 3 && norm(&rest) > 1e-3 {
                frame.push(unit(&rest));
                feet.push(foot);
            }
        }
        // Free directions are fixed to stand still.
        let mut rows: Vec<P> = feet.iter().map(|f| f.0).collect();
        for axis in [[1.0, 0.0, 0.0], [0.0, 1.0, 0.0], [0.0, 0.0, 1.0]] {
            let rest = shed(&frame, &axis);
            if rows.len() < 3 && norm(&rest) > 0.5 {
                frame.push(unit(&rest));
                rows.push(unit(&rest));
            }
        }
        let rows: [P; 3] = rows.try_into().unwrap_or([[0.0; 3]; 3]);
        (0..self.parameters())
            .map(|k| {
                let rhs = [0, 1, 2].map(|i| feet.get(i).map_or(0.0, |f| f.1[k]));
                solve3(&rows, rhs).map_or(0.0, |v| dot(&v, way))
            })
            .collect()
    }

    /// The closest points of two faces.
    fn closest(&self, spots: &[Vec<Spot>], pair: [usize; 2]) -> Result<Option<[Spot; 2]>> {
        let rows = pair.map(|i| {
            let edges = self.faces[i].loops.iter().flatten();
            edges.flat_map(|c| &spots[c.edge]).collect::<Vec<_>>()
        });
        let copy = |s: &Spot| Spot {
            p: s.p,
            on: s.on.clone(),
        };
        let mut best: Option<(f64, [Spot; 2])> = None;
        let mut keep = |d: f64, two: [Spot; 2]| {
            if best.as_ref().is_none_or(|b| d < b.0 * (1.0 - 1e-9)) {
                best = Some((d, two));
            }
        };
        for p in &rows[0] {
            let next = |a: &&&Spot, b: &&&Spot| dist(&a.p, &p.p).total_cmp(&dist(&b.p, &p.p));
            if let Some(q) = rows[1].iter().min_by(next) {
                keep(dist(&p.p, &q.p), [copy(p), copy(q)]);
            }
        }
        // From points of one face straight to the other.
        for side in [0, 1] {
            let (own, other) = (pair[side], pair[1 - side]);
            let shape = &self.surfaces[self.faces[other].surface].shape;
            let mut feet: Vec<(f64, &Spot, P)> = (rows[side].iter())
                .map(|&s| {
                    let q = shape.project(&s.p);
                    let foot = sub(&s.p, &scale(&q.normal, &q.distance));
                    (q.distance.abs(), s, foot)
                })
                .collect();
            feet.sort_by(|a, b| a.0.total_cmp(&b.0));
            let mut looks = feet.iter();
            if let Some((d, s, foot)) = looks.find(|f| self.covers_foot(other, &f.2)) {
                let foot = Spot {
                    p: *foot,
                    on: vec![self.faces[other].surface],
                };
                let mut two = [copy(s), foot];
                if side == 1 {
                    two.reverse();
                }
                keep(*d, two);
            }
            // Between the insides of both faces, to and fro.
            let start = self.faces[own].bounds.center();
            if let Some((d, two)) = self.to_and_fro(pair, &start) {
                keep(d, two);
            }
        }
        Ok(best.map(|b| b.1))
    }

    fn covers_foot(&self, face: usize, p: &P) -> bool {
        let f = &self.faces[face];
        let room: &Bounds = &f.bounds;
        room.touches_ball(p, 1e-9 * room.diagonal()) && self.is_within(f, p).unwrap_or(false)
    }

    /// Project from surface to surface until that changes nothing.
    fn to_and_fro(&self, pair: [usize; 2], start: &P) -> Option<(f64, [Spot; 2])> {
        let on = pair.map(|i| self.faces[i].surface);
        let foot = |s: usize, p: &P| {
            let q = self.surfaces[s].shape.project(p);
            add(p, &scale(&q.normal, &-q.distance))
        };
        let mut p = foot(on[0], start);
        let mut q = foot(on[1], &p);
        for _ in 0..60 {
            let next = foot(on[0], &q);
            let moved = dist(&next, &p);
            p = next;
            q = foot(on[1], &p);
            if moved < 1e-9 * dist(&p, &q) {
                break;
            }
        }
        let inside = self.covers_foot(pair[0], &p) && self.covers_foot(pair[1], &q);
        let two = [(p, on[0]), (q, on[1])].map(|(p, s)| Spot { p, on: vec![s] });
        (inside && dist(&p, &q) > 0.0).then(|| (dist(&p, &q), two))
    }
}
