//! Profiles of one sketch often lie side by side, like the pieces of a puzzle. Extruded
//! one by one they would have to be joined along walls that lie on each other. Here they
//! are joined in the sketch, where a shared side simply goes.

use crate::scalar::Var;
use crate::sketch::{touches, val2, Ring, Shape, Side};
use std::f64::consts::TAU;

type Q = [f64; 2];

fn off(a: Q, b: Q) -> f64 {
    (a[0] - b[0]).hypot(a[1] - b[1])
}

/// Part of a side from one corner to the next, with its profile on the left.
struct Part {
    profile: usize,
    /// The corners at its ends. A circle without corners has none.
    ends: Option<[usize; 2]>,
    shape: Shape,
    arc: Option<([Var; 2], bool)>,
    start: [Var; 2],
    gone: bool,
}

impl Part {
    /// The point at a distance from one end.
    fn near_end(&self, far: bool, distance: f64) -> Q {
        let share = (distance / self.shape.length()).min(0.5);
        self.shape.along(if far { 1.0 - share } else { share }).0
    }
}

/// How a point moves off a side when the parameters change, at most.
fn strays(side: &Side, end: &[Var; 2], p: &[Var; 2]) -> f64 {
    let points = [&side.start, end, p];
    let count = points.into_iter().flatten().map(|v| v.d.len()).max();
    let rate = |q: &[Var; 2], k: usize| [0, 1].map(|i| q[i].d.get(k).copied().unwrap_or(0.0));
    let (a, b, x) = (val2(&side.start), val2(end), val2(p));
    let mut most = 0.0_f64;
    for k in 0..count.unwrap_or(0) {
        let (da, db, dx) = (rate(&side.start, k), rate(end, k), rate(p, k));
        let gap = match &side.arc {
            None => {
                let d = [b[0] - a[0], b[1] - a[1]];
                let l2 = d[0] * d[0] + d[1] * d[1];
                let t = ((x[0] - a[0]) * d[0] + (x[1] - a[1]) * d[1]) / l2;
                let w = [0, 1].map(|i| dx[i] - (1.0 - t) * da[i] - t * db[i]);
                (w[0] * d[1] - w[1] * d[0]) / l2.sqrt()
            }
            Some((c, _)) => {
                let (dc, c) = (rate(c, k), val2(c));
                let out = |q: Q, dq: Q| {
                    let w = [q[0] - c[0], q[1] - c[1]];
                    ((dq[0] - dc[0]) * w[0] + (dq[1] - dc[1]) * w[1]) / w[0].hypot(w[1])
                };
                out(x, dx) - out(a, da)
            }
        };
        most = most.max(gap.abs());
    }
    most
}

fn moves_alike(a: &[Var; 2], b: &[Var; 2]) -> bool {
    a.iter().zip(b).all(|(a, b)| {
        let at = |v: &Var, k: usize| v.d.get(k).copied().unwrap_or(0.0);
        (0..a.d.len().max(b.d.len())).all(|k| (at(a, k) - at(b, k)).abs() <= 1e-9)
    })
}

/// Join those profiles of a sketch, each a list of rings with the outer one first, that
/// lie side by side.
///
/// Two profiles are joined where they share a side and lie on different sides of it.
/// Sides are the same if they are no further apart than `within`, as a share of the
/// size. Profiles that overlap, or whose shared sides move apart with a parameter, stay
/// as they are, and so do all in a sketch with splines.
pub fn unite(profiles: &[Vec<Vec<Side>>], within: f64) -> Vec<Vec<Vec<Side>>> {
    let mut joined = Vec::new();
    let mut from: Vec<usize> = Vec::new();
    let parts = divide(profiles, within);
    // Which profiles hang together.
    let mut group: Vec<usize> = (0..profiles.len()).collect();
    if let Some((_, pairs, _)) = &parts {
        for &(a, b) in pairs {
            let (old, new) = (group[a].max(group[b]), group[a].min(group[b]));
            let swap = |g: &mut usize| *g = if *g == old { new } else { *g };
            group.iter_mut().for_each(swap);
        }
    }
    for first in 0..profiles.len() {
        let members: Vec<usize> = (0..profiles.len()).filter(|&i| group[i] == first).collect();
        if members.is_empty() {
            continue;
        }
        let whole = match &parts {
            Some((parts, _, size)) if members.len() > 1 => link(parts, &members, *size, within),
            _ => None,
        };
        match whole {
            Some(whole) => {
                from.resize(from.len() + whole.len(), first);
                joined.extend(whole);
            }
            None => {
                from.extend(&members);
                joined.extend(members.iter().map(|&i| profiles[i].clone()));
            }
        }
    }
    let mut order: Vec<usize> = (0..joined.len()).collect();
    order.sort_by_key(|&i| from[i]);
    let mut joined: Vec<Option<_>> = joined.into_iter().map(Some).collect();
    order.into_iter().filter_map(|i| joined[i].take()).collect()
}

/// Cut all sides at the corners on them and strike out what two profiles share. Also
/// returns the profiles that share something, and the size of the sketch.
#[allow(clippy::type_complexity)]
fn divide(
    profiles: &[Vec<Vec<Side>>],
    within: f64,
) -> Option<(Vec<Part>, Vec<(usize, usize)>, f64)> {
    if profiles.len() < 2 {
        return None;
    }
    let all = || profiles.iter().flatten().flatten();
    if all().any(|s| s.spline.is_some()) {
        return None;
    }
    let mut size = 0.0_f64;
    for s in all() {
        size = s.start.iter().fold(size, |m, v| m.max(v.v.abs()));
    }
    let near = within.max(1e-9) * size;
    let mut corners: Vec<[Var; 2]> = Vec::new();
    let find = |corners: &[[Var; 2]], p: &[Var; 2]| {
        let at = val2(p);
        corners.iter().position(|c| off(val2(c), at) <= near)
    };
    let mut rings: Vec<(usize, Ring)> = Vec::new();
    for (i, profile) in profiles.iter().enumerate() {
        for (k, sides) in profile.iter().enumerate() {
            let ring = Ring::new(sides.clone(), size).ok()?;
            let ring = if (ring.area() > 0.0) == (k == 0) {
                ring
            } else {
                ring.reversed(size).ok()?
            };
            for s in ring.sides.iter().filter(|_| ring.sides.len() > 1) {
                match find(&corners, &s.start) {
                    Some(c) if !moves_alike(&corners[c], &s.start) => return None,
                    Some(_) => {}
                    None => corners.push(s.start.clone()),
                }
            }
            rings.push((i, ring));
        }
    }
    let mut parts: Vec<Part> = Vec::new();
    for (profile, ring) in &rings {
        let n = ring.sides.len();
        for (i, (side, shape)) in ring.sides.iter().zip(&ring.shapes).enumerate() {
            let next = &ring.sides[(i + 1) % n].start;
            let ends = (n > 1).then(|| [&side.start, next].map(|p| find(&corners, p)));
            let ends = match ends {
                Some([Some(a), Some(b)]) => Some([a, b]),
                Some(_) => return None,
                None => None,
            };
            // Corners on the way, by how far along they are.
            let mut on: Vec<(f64, usize)> = Vec::new();
            for (k, c) in corners.iter().enumerate() {
                let p = val2(c);
                if ends.is_some_and(|e| e.contains(&k)) || !shape.passes(p, near) {
                    continue;
                }
                if strays(side, next, c) > 1e-9 {
                    return None;
                }
                let first = shape.split(p)[0].length();
                on.push((first, k));
            }
            on.sort_by(|a, b| a.0.total_cmp(&b.0));
            let mut stops: Vec<usize> = on.into_iter().map(|x| x.1).collect();
            let part = |ends: Option<[usize; 2]>, shape: Shape, start: [Var; 2]| Part {
                profile: *profile,
                ends,
                shape,
                arc: side.arc.clone(),
                start,
                gone: false,
            };
            match ends {
                Some([a, b]) => {
                    stops.insert(0, a);
                    stops.push(b);
                }
                None => {
                    let Some(&first) = stops.first() else {
                        parts.push(part(None, shape.clone(), side.start.clone()));
                        continue;
                    };
                    stops.push(first);
                }
            }
            for w in stops.windows(2) {
                let [a, b] = [w[0], w[1]].map(|k| val2(&corners[k]));
                let arc = shape.arc.map(|(c, r, _, sweep)| {
                    let angle = |p: Q| (p[1] - c[1]).atan2(p[0] - c[0]);
                    let turn = ((angle(b) - angle(a)) * sweep.signum()).rem_euclid(TAU);
                    let turn = if w[0] == w[1] { TAU } else { turn };
                    (c, r, angle(a), turn * sweep.signum())
                });
                let start = corners[w[0]].clone();
                parts.push(part(
                    Some([w[0], w[1]]),
                    Shape {
                        a,
                        b,
                        arc,
                        spline: None,
                    },
                    start,
                ));
            }
        }
    }
    let mut pairs = Vec::new();
    for i in 0..parts.len() {
        for j in 0..i {
            let (a, b) = (&parts[i], &parts[j]);
            let ends = match (a.ends, b.ends) {
                (None, None) => {
                    let (Some((c, r, ..)), Some((d, q, ..))) = (a.shape.arc, b.shape.arc) else {
                        continue;
                    };
                    if off(c, d) > near || (r - q).abs() > near {
                        continue;
                    }
                    a.shape.arc.unwrap().3 * b.shape.arc.unwrap().3 < 0.0
                }
                (Some([p, q]), Some([s, t])) if [p, q] == [t, s] || [p, q] == [s, t] => {
                    // A circle with one corner has the same ends both ways.
                    if off(a.shape.middle(), b.shape.middle()) > near {
                        continue;
                    }
                    let round = |x: &Part| x.shape.arc.map_or(0.0, |a| a.3.signum());
                    [p, q] == [t, s] && (p != q || round(a) != round(b))
                }
                _ => continue,
            };
            let alike = match (&a.arc, &b.arc) {
                (Some((c, _)), Some((d, _))) => {
                    let end = |x: &Part| x.start.clone();
                    let side = Side {
                        start: end(a),
                        arc: a.arc.clone(),
                        spline: None,
                    };
                    moves_alike(c, d) && strays(&side, &end(a), &end(b)) <= 1e-9
                }
                (None, None) => true,
                // A flat arc can pass for a line only as far as nothing moves.
                _ => all().all(|s| s.start.iter().all(|v| v.d.iter().all(|d| *d == 0.0))),
            };
            if !ends || !alike || a.gone || b.gone {
                // They overlap, or part when a parameter changes.
                return None;
            }
            pairs.push((parts[i].profile, parts[j].profile));
            (parts[i].gone, parts[j].gone) = (true, true);
        }
    }
    Some((parts, pairs, size))
}

/// Walk around what is left of some profiles. `None` if that is not a sound sketch.
fn link(parts: &[Part], members: &[usize], size: f64, within: f64) -> Option<Vec<Vec<Vec<Side>>>> {
    let mut left: Vec<&Part> = (parts.iter())
        .filter(|p| !p.gone && members.contains(&p.profile))
        .collect();
    let mut rings: Vec<Ring> = Vec::new();
    while !left.is_empty() {
        let mut walk = vec![left.remove(0)];
        while let Some([_, at]) = walk[walk.len() - 1].ends {
            let last = walk[walk.len() - 1];
            // The part that closes the walk takes part in the choice.
            let open = left.iter().enumerate().map(|(i, p)| (Some(i), *p));
            let mut open: Vec<(Option<usize>, &Part)> = open
                .chain([(None, walk[0])])
                .filter(|x| x.1.ends.is_some_and(|e| e[0] == at))
                .collect();
            if open.is_empty() {
                return None;
            }
            if open.len() > 1 {
                // The first one met when turning through the inside, looking so close
                // that nothing else is in the way.
                let lengths = open.iter().map(|x| x.1.shape.length());
                let close = 0.01 * lengths.fold(last.shape.length(), f64::min);
                let from = last.shape.b;
                let angle = |p: Q| (p[1] - from[1]).atan2(p[0] - from[0]);
                let back = angle(last.near_end(true, close));
                let turn = |p: &Part| {
                    let turn = (back - angle(p.near_end(false, close))).rem_euclid(TAU);
                    if turn < 1e-12 {
                        TAU
                    } else {
                        turn
                    }
                };
                open.sort_by(|a, b| turn(a.1).total_cmp(&turn(b.1)));
            }
            match open[0].0 {
                Some(i) => walk.push(left.remove(i)),
                None => break,
            }
        }
        let sides: Vec<Side> = (walk.iter())
            .map(|p| Side {
                start: p.start.clone(),
                arc: p.arc.clone(),
                spline: None,
            })
            .collect();
        // Between sides that are almost the same nothing is left.
        let length: f64 = walk.iter().map(|p| p.shape.length()).sum();
        let area: f64 = 0.5 * walk.iter().map(|p| p.shape.area()).sum::<f64>();
        if area.abs() <= within.max(1e-9) * size * length {
            continue;
        }
        rings.push(Ring::new(sides, size).ok()?);
    }
    let (outer, holes): (Vec<Ring>, Vec<Ring>) = rings.into_iter().partition(|r| r.area() > 0.0);
    let mut out: Vec<Vec<Ring>> = outer.into_iter().map(|r| vec![r]).collect();
    for hole in holes {
        // The smallest ring around it.
        let around = |o: &&mut Vec<Ring>| o[0].contains(hole.free_point([&o[0]].into_iter(), size));
        let home = out.iter_mut().filter(around);
        let home = home.min_by(|a, b| a[0].area().total_cmp(&b[0].area()))?;
        home.push(hole);
    }
    // Touching at a corner is fine and is sorted out later.
    touches(&out.iter().flatten().collect::<Vec<_>>(), size).ok()?;
    for (i, a) in out.iter().enumerate() {
        for b in &out[..i] {
            let inside = |p: &Vec<Ring>, q: &Vec<Ring>| {
                let at = p[0].free_point(q.iter(), size);
                q[0].contains(at) && !q[1..].iter().any(|h| h.contains(at))
            };
            if inside(a, b) || inside(b, a) {
                return None;
            }
        }
    }
    let sides = |p: Vec<Ring>| p.into_iter().map(|r| r.sides).collect();
    Some(out.into_iter().map(sides).collect())
}
