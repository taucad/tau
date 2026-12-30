//! Points on the unit sphere and the triangles between them.

use crate::error::{Error, Result};
use crate::vec3::{add, along, cross, dist, dot, norm, scale, sub, unit, Bounds, P};
use std::collections::{HashMap, VecDeque};

/// Points of the unit sphere closer than this are the same place.
const SAME: f64 = 1e-11;

/// Evenly spread points, at most `step` radians apart.
pub(crate) fn spread(step: f64) -> Vec<P> {
    let g = 0.5 * (1.0 + 5f64.sqrt());
    let mut corners: Vec<P> = Vec::new();
    for k in 0..3 {
        for (a, b) in [(1.0, g), (-1.0, g), (1.0, -g), (-1.0, -g)] {
            let mut p = [0.0; 3];
            (p[(k + 1) % 3], p[(k + 2) % 3]) = (a, b);
            corners.push(unit(&p));
        }
    }
    let close = |a: usize, b: usize| dot(&corners[a], &corners[b]) > 0.4;
    let n = (corner_angle() / step).ceil().max(1.0) as usize;
    let mut out = corners.clone();
    for a in 0..12 {
        for b in (a + 1..12).filter(|&b| close(a, b)) {
            for i in 1..n {
                let t = i as f64 / n as f64;
                let p = add(&scale(&corners[a], &(1.0 - t)), &scale(&corners[b], &t));
                out.push(unit(&p));
            }
            for c in (b + 1..12).filter(|&c| close(a, c) && close(b, c)) {
                for i in 1..n {
                    for j in 1..n - i {
                        let k = n - i - j;
                        let part = |v: usize, k: usize| scale(&corners[v], &(k as f64));
                        out.push(unit(&add(&add(&part(a, i), &part(b, j)), &part(c, k))));
                    }
                }
            }
        }
    }
    out
}

/// Angle between neighbouring corners of an icosahedron.
fn corner_angle() -> f64 {
    (1.0 / 5f64.sqrt()).acos()
}

/// A box around the part of a ball's surface between three great circles, given
/// its corners. The part is smaller than a half ball.
pub(crate) fn cap_bounds(centre: &P, radius: f64, corners: [P; 3]) -> Bounds {
    let c = corners.map(|p| unit(&sub(&p, centre)));
    let turn = dot(&cross(&c[0], &c[1]), &c[2]).signum();
    let walls = [0, 1, 2].map(|k| scale(&cross(&c[k], &c[(k + 1) % 3]), &turn));
    // How far the part reaches in a direction.
    let reach = |d: &P| -> f64 {
        if walls.iter().all(|w| dot(w, d) >= 0.0) {
            return 1.0;
        }
        let mut most = f64::NEG_INFINITY;
        for (k, w) in walls.iter().enumerate() {
            let (a, b) = (&c[k], &c[(k + 1) % 3]);
            most = most.max(dot(a, d));
            // The farthest point of the whole circle, if the side has it.
            let w = unit(w);
            let top = along(d, -dot(d, &w), &w);
            let side = |p: &P, q: &P| turn * dot(&cross(p, q), &w);
            if side(a, &top) > 0.0 && side(&top, b) > 0.0 {
                most = most.max(norm(&top));
            }
        }
        most
    };
    let mut out = Bounds::empty();
    for k in 0..3 {
        let mut d = [0.0; 3];
        d[k] = 1.0;
        let pad = 1e-9 * radius;
        out.hi[k] = centre[k] + radius * reach(&d) + pad;
        out.lo[k] = centre[k] - radius * reach(&scale(&d, &-1.0)) - pad;
    }
    out
}

/// Triangles between points of the unit sphere, seen from outside. No point
/// lies inside the circle through a triangle's corners.
pub(crate) fn hull(p: &[P]) -> Result<Vec<[usize; 3]>> {
    const FLAT: f64 = 1e-12;
    let failed = Error::Inconsistent("points on a sphere could not be connected");
    // Four corners that are far from one plane.
    let far = |f: &dyn Fn(&P) -> f64| {
        let best = |a: usize, b: usize| if f(&p[b]) > f(&p[a]) + 1e-6 { b } else { a };
        (0..p.len()).reduce(best)
    };
    let a = 0;
    let b = far(&|x| -dot(x, &p[a])).ok_or(failed.clone())?;
    let c = far(&|x| dot(&cross(&p[a], x), &cross(&p[a], x)) - (dot(x, &p[b]) + 1.0).min(0.1))
        .ok_or(failed.clone())?;
    let n = cross(&sub(&p[b], &p[a]), &sub(&p[c], &p[a]));
    let d = far(&|x| dot(&sub(x, &p[a]), &n).abs()).ok_or(failed.clone())?;
    let height = |t: &[usize; 3], x: &P| {
        let [a, b, c] = t.map(|i| p[i]);
        let n = cross(&sub(&b, &a), &sub(&c, &a));
        dot(&n, &sub(x, &a)) / dot(&n, &n).sqrt().max(1e-300)
    };
    if height(&[a, b, c], &p[d]).abs() < 1e-6 {
        return Err(failed);
    }
    let mut net = Net::default();
    for (t, o) in [
        ([a, b, c], d),
        ([a, c, d], b),
        ([a, d, b], c),
        ([b, d, c], a),
    ] {
        let out = height(&t, &p[o]) < 0.0;
        net.add(if out { t } else { [t[0], t[2], t[1]] });
    }
    for i in (0..p.len()).filter(|i| ![a, b, c, d].contains(i)) {
        let above = |t: &[usize; 3]| height(t, &p[i]) > FLAT;
        // Walk towards the point, then look at all triangles if that fails.
        let mut at = net.tris.len() - 1;
        for _ in 0..net.tris.len() {
            if net.alive[at] && above(&net.tris[at]) {
                break;
            }
            let t = net.tris[at];
            let side = |k: usize| dot(&cross(&p[t[k]], &p[t[(k + 1) % 3]]), &p[i]);
            let k = (0..3).min_by(|&x, &y| side(x).total_cmp(&side(y))).unwrap();
            at = net.left[&(t[(k + 1) % 3], t[k])];
        }
        if !above(&net.tris[at]) {
            let all = (0..net.tris.len()).find(|&t| net.alive[t] && above(&net.tris[t]));
            at = all.ok_or(failed.clone())?;
        }
        // Everything the point can see is one patch. Replace it by a fan.
        let mut seen = vec![at];
        let mut rim = Vec::new();
        net.alive[at] = false;
        let mut next = 0;
        while let Some(&t) = seen.get(next) {
            next += 1;
            let t = net.tris[t];
            for k in 0..3 {
                let (x, y) = (t[k], t[(k + 1) % 3]);
                let other = net.left[&(y, x)];
                if net.alive[other] && above(&net.tris[other]) {
                    net.alive[other] = false;
                    seen.push(other);
                } else if net.alive[other] {
                    rim.push((x, y));
                }
            }
        }
        rim.into_iter().for_each(|(x, y)| net.add([x, y, i]));
    }
    let mut alive = net.alive.into_iter();
    Ok(net
        .tris
        .into_iter()
        .filter(|_| alive.next().unwrap())
        .collect())
}

/// Triangles by index, and by the directed edges they lie to the left of.
#[derive(Default)]
struct Net {
    tris: Vec<[usize; 3]>,
    alive: Vec<bool>,
    left: HashMap<(usize, usize), usize>,
}

impl Net {
    fn add(&mut self, t: [usize; 3]) {
        for k in 0..3 {
            self.left.insert((t[k], t[(k + 1) % 3]), self.tris.len());
        }
        self.tris.push(t);
        self.alive.push(true);
    }
}

/// The triangles to the left of the directed sides, or all without sides.
pub(crate) fn inside(tris: Vec<[usize; 3]>, sides: &[(usize, usize)]) -> Result<Vec<[usize; 3]>> {
    if sides.is_empty() {
        return Ok(tris);
    }
    let mut left = HashMap::new();
    for (i, t) in tris.iter().enumerate() {
        for k in 0..3 {
            left.insert((t[k], t[(k + 1) % 3]), i);
        }
    }
    let walls: std::collections::HashSet<_> = sides.iter().copied().collect();
    let missing = Error::Inconsistent("an edge on a sphere needs more points");
    let mut keep = vec![false; tris.len()];
    let mut todo = Vec::new();
    for s in sides {
        todo.push(*left.get(s).ok_or(missing.clone())?);
        if !left.contains_key(&(s.1, s.0)) {
            return Err(missing);
        }
    }
    while let Some(i) = todo.pop() {
        if std::mem::replace(&mut keep[i], true) {
            continue;
        }
        let t = tris[i];
        for k in 0..3 {
            let side = (t[k], t[(k + 1) % 3]);
            if walls.contains(&side) {
                continue;
            }
            if walls.contains(&(side.1, side.0)) {
                return Err(missing);
            }
            todo.push(left[&(side.1, side.0)]);
        }
    }
    let mut keep = keep.into_iter();
    Ok(tris.into_iter().filter(|_| keep.next().unwrap()).collect())
}

/// Exchange sides of triangles until the wanted ones are there. Between two edges that
/// touch, no circle through the ends of a side may be empty.
fn force(tris: &mut [[usize; 3]], p: &[P], wanted: &[(usize, usize)]) {
    let mut left = HashMap::new();
    for (i, t) in tris.iter().enumerate() {
        left.extend([0, 1, 2].map(|k| ((t[k], t[(k + 1) % 3]), i)));
    }
    let turn = |a: usize, b: usize, c: usize| dot(&cross(&p[a], &p[b]), &p[c]);
    let cross = |(a, b): (usize, usize), (c, d): (usize, usize)| {
        turn(a, b, c) * turn(a, b, d) < 0.0
            && turn(c, d, a) * turn(c, d, b) < 0.0
            && dot(&add(&p[a], &p[b]), &add(&p[c], &p[d])) > 0.0
    };
    for &(a, b) in wanted {
        if left.contains_key(&(a, b)) {
            continue;
        }
        let near = |&&(c, d): &&(usize, usize)| c < d && cross((a, b), (c, d));
        let mut todo: Vec<_> = left.keys().filter(near).copied().collect();
        todo.sort();
        let mut todo = VecDeque::from(todo);
        let mut tries = 20 * todo.len() * todo.len();
        while let Some((c, d)) = todo.pop_front() {
            if tries == 0 {
                return;
            }
            tries -= 1;
            let (i, j) = (left[&(c, d)], left[&(d, c)]);
            let other = |t: [usize; 3]| t.into_iter().find(|x| *x != c && *x != d).unwrap();
            let (e, f) = (other(tris[i]), other(tris[j]));
            if turn(e, f, d) <= 0.0 || turn(f, e, c) <= 0.0 {
                todo.push_back((c, d));
                continue;
            }
            left.remove(&(c, d));
            left.remove(&(d, c));
            (tris[i], tris[j]) = ([e, f, d], [f, e, c]);
            for i in [i, j] {
                let t = tris[i];
                left.extend([0, 1, 2].map(|k| ((t[k], t[(k + 1) % 3]), i)));
            }
            if cross((a, b), (e, f)) {
                todo.push_back((e, f));
            }
        }
    }
}

/// The triangles to the left of the sides. Sides may touch at a place that is in the
/// list of points several times. Triangles without area join those points.
pub(crate) fn part(p: &[P], sides: &[(usize, usize)]) -> Result<Vec<[usize; 3]>> {
    // The first of all points at the place of each corner.
    let mut first: Vec<usize> = (0..p.len()).collect();
    let mut corners: Vec<usize> = sides.iter().map(|s| s.0).collect();
    corners.sort();
    corners.dedup();
    corners.sort_by(|&a, &b| p[a][0].total_cmp(&p[b][0]));
    for (k, &a) in corners.iter().enumerate() {
        let ahead = corners[k + 1..].iter();
        for &b in ahead.take_while(|&&b| p[b][0] - p[a][0] < SAME) {
            if dist(&p[a], &p[b]) < SAME {
                let (x, y) = (first[a], first[b]);
                let both = first.iter_mut().filter(|f| **f == x || **f == y);
                both.for_each(|f| *f = x.min(y));
            }
        }
    }
    let one = |i: &usize| first[*i] == *i;
    if (0..p.len()).all(|i| one(&i)) {
        let mut tris = hull(p)?;
        force(&mut tris, p, sides);
        return inside(tris, sides);
    }
    let names: Vec<usize> = (0..p.len()).filter(one).collect();
    let places: Vec<P> = names.iter().map(|&i| p[i]).collect();
    let mut tris = hull(&places)?;
    tris.iter_mut().flatten().for_each(|i| *i = names[*i]);
    let merged: Vec<_> = sides.iter().map(|s| (first[s.0], first[s.1])).collect();
    force(&mut tris, p, &merged);
    let mut tris = inside(tris, &merged)?;

    // Give every corner of a triangle back to the side from which it is reached.
    let mut left = HashMap::new();
    for (i, t) in tris.iter().enumerate() {
        for k in 0..3 {
            left.insert((t[k], t[(k + 1) % 3]), i);
        }
    }
    let walls: HashMap<(usize, usize), usize> = merged.iter().copied().zip(0..).collect();
    let whole = tris.clone();
    let mut flat = Vec::new();
    let mut open: Vec<(usize, usize)> = Vec::new();
    for (&(a, _), &(place, mut to)) in sides.iter().zip(&merged) {
        if first.iter().filter(|f| **f == place).count() < 2 {
            continue;
        }
        loop {
            let i = left[&(place, to)];
            let k = whole[i].iter().position(|x| *x == place).unwrap();
            tris[i][k] = a;
            let back = whole[i][(k + 2) % 3];
            if let Some(&side) = walls.get(&(back, place)) {
                let (from, end) = sides[side];
                if end != a {
                    flat.push([from, end, a]);
                    open.push((end, a));
                }
                break;
            }
            to = back;
        }
    }
    // The points at one place are joined in rings. Two of them close by themselves.
    while let Some((a, b)) = open.pop() {
        if let Some(k) = open.iter().position(|o| *o == (b, a)) {
            open.swap_remove(k);
            continue;
        }
        let missing = Error::Inconsistent("points on a sphere could not be connected");
        let k = open.iter().position(|o| o.0 == b).ok_or(missing)?;
        let (_, c) = open.swap_remove(k);
        flat.push([b, a, c]);
        open.push((a, c));
    }
    tris.extend(flat);
    Ok(tris)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn cap_bounds_are_tight() {
        let mut seed = 7u64;
        let mut next = || {
            seed = seed
                .wrapping_mul(6364136223846793005)
                .wrapping_add(1442695040888963407);
            (seed >> 33) as f64 / (1u64 << 30) as f64 - 1.0
        };
        for _ in 0..200 {
            let centre = [next(), next(), next()];
            // Corners within a half ball around some direction.
            let up = unit(&[next(), next(), next()]);
            let c = [0; 3].map(|_| {
                let d = unit(&[next(), next(), next()]);
                unit(&along(&d, dot(&d, &up).abs() - dot(&d, &up) + 0.1, &up))
            });
            let b = cap_bounds(&centre, 2.0, c.map(|d| along(&centre, 2.0, &d)));
            let mut seen = Bounds::empty();
            for i in 0..=60 {
                for j in 0..=60 - i {
                    let w = [i, j, 60 - i - j].map(|n| n as f64);
                    let d = (0..3).fold([0.0; 3], |sum, k| along(&sum, w[k], &c[k]));
                    seen.include(&along(&centre, 2.0, &unit(&d)), 0.0);
                }
            }
            for k in 0..3 {
                assert!(
                    (0.0..0.05).contains(&(b.hi[k] - seen.hi[k])),
                    "{b:?} {seen:?}"
                );
                assert!(
                    (0.0..0.05).contains(&(seen.lo[k] - b.lo[k])),
                    "{b:?} {seen:?}"
                );
            }
        }
    }
}
