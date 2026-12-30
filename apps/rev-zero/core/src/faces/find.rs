//! Finds how far triangles are from their exact faces, and what shows it. Nothing here decides: what it finds counts only when
//! `near.rs` says yes, and a bad guess makes a bound wider or leaves it open, never wrong.

use super::around::Around;
use super::edge::{self, PARTS, Pin};
use super::near::{FAR, Exact, Look, P, Q, SHARES, Shown, Stray, TICKS, TURN, WIDE, cross, mul, reach, square, sub};

/// An exact surface as a kernel has it, in millimetres. `along` has length one.
#[derive(Clone, Copy, Debug, PartialEq)]
pub enum Surface {
    Plane { at: [f64; 3], along: [f64; 3] },
    Cylinder { at: [f64; 3], along: [f64; 3], radius: f64 },
    /// `radius` is that at `at`, and it changes by `growth` with each millimetre along the axis.
    Cone { at: [f64; 3], along: [f64; 3], radius: f64, growth: f64 },
    Ball { at: [f64; 3], radius: f64 },
    Torus { at: [f64; 3], along: [f64; 3], ring: f64, tube: f64 },
}

fn dot(a: [f64; 3], b: [f64; 3]) -> f64 {
    a[0] * b[0] + a[1] * b[1] + a[2] * b[2]
}

/// To whole ticks, if they are not too many.
pub fn ticks(point: [f64; 3]) -> Option<P> {
    let ticks = point.map(|side| (side * TICKS).round());
    ticks.iter().all(|side| side.abs() <= FAR as f64).then(|| ticks.map(|side| side as i64))
}

/// A direction in whole numbers, as long as may be.
fn direction(way: [f64; 3]) -> Option<P> {
    let long = dot(way, way).sqrt();
    (long > 0.0 && long.is_finite()).then(|| way.map(|side| (side / long * (TURN - 1) as f64).round() as i64))
}

/// The whole root below, for numbers up to 2¹²⁶.
fn root(square: i128) -> i128 {
    let mut root = (square.max(0) as f64).sqrt() as i128;
    while root * root > square {
        root -= 1 + (root * root - square) / (2 * root + 2);
    }
    while (root + 1) * (root + 1) <= square {
        root += 1 + (square - (root + 1) * (root + 1)) / (2 * root + 4);
    }
    root
}

fn root_above(square: i128) -> i128 {
    let below = root(square);
    if below * below == square { below } else { below + 1 }
}

fn divided_up(a: i128, b: i128) -> i128 {
    -(-a).div_euclid(b)
}

impl Surface {
    /// The smallest radius by which it turns, in millimetres. Nothing for a plane, and for a cone, which goes on to its tip.
    pub fn tight(&self) -> Option<f64> {
        match *self {
            Self::Plane { .. } | Self::Cone { .. } => None,
            Self::Cylinder { radius, .. } | Self::Ball { radius, .. } => Some(radius),
            Self::Torus { ring, tube, .. } => Some(tube.min(ring - tube).max(0.0)),
        }
    }

    /// The face in whole numbers, seen from a point of its axis beside `near`, which makes them small.
    pub fn face(&self, near: [f64; 3]) -> Option<Exact> {
        let beside = |at: [f64; 3], along: [f64; 3]| {
            let way: [f64; 3] = std::array::from_fn(|axis| near[axis] - at[axis]);
            let far = dot(way, along) / dot(along, along);
            (std::array::from_fn(|axis| at[axis] + far * along[axis]), far)
        };
        let sized = |n: P, size: f64| {
            let sized = size * TICKS * (mul(n, n) as f64).sqrt();
            (sized.abs() <= WIDE as f64).then_some(sized as i128)
        };
        Some(match *self {
            Self::Plane { at, along } => {
                let n = direction(along)?;
                let way: [f64; 3] = std::array::from_fn(|axis| near[axis] - at[axis]);
                let off = dot(way, along) / dot(along, along);
                Exact::Plane { c: ticks(std::array::from_fn(|axis| near[axis] - off * along[axis]))?, n }
            }
            Self::Cylinder { at, along, radius } => {
                let n = direction(along)?;
                Exact::Cylinder { c: ticks(beside(at, along).0)?, n, r: sized(n, radius)? }
            }
            Self::Cone { at, along, radius, growth } => {
                let (n, (at, far)) = (direction(along)?, beside(at, along));
                let [t, w, _] = direction([growth, 1.0, 0.0])?;
                Exact::Cone { c: ticks(at)?, n, r: sized(n, radius + growth * far)?, t, w }
            }
            Self::Ball { at, radius } => Exact::Ball { c: ticks(at)?, r: (radius * TICKS).round() as i128 },
            Self::Torus { at, along, ring, tube } => {
                let n = direction(along)?;
                Exact::Torus { c: ticks(at)?, n, ring: sized(n, ring)?, tube: sized(n, tube)? }
            }
        })
    }
}

/// The point of a triangle that is nearest to the middle.
fn nearest([a, b, c]: [[f64; 3]; 3]) -> [f64; 3] {
    let less = |p: [f64; 3], q: [f64; 3]| -> [f64; 3] { std::array::from_fn(|i| p[i] - q[i]) };
    let on = |p: [f64; 3], q: [f64; 3]| {
        let way = less(q, p);
        let share = (-dot(p, way) / dot(way, way).max(f64::MIN_POSITIVE)).clamp(0.0, 1.0);
        std::array::from_fn(|i| p[i] + share * way[i])
    };
    let (u, v) = (less(b, a), less(c, a));
    let flat = [u[1] * v[2] - u[2] * v[1], u[2] * v[0] - u[0] * v[2], u[0] * v[1] - u[1] * v[0]];
    let (size, far) = (dot(flat, flat), dot(flat, a));
    // The foot on the plane, if it is on the triangle.
    if size > 1e-12 * dot(u, u) * dot(v, v) {
        let foot = flat.map(|side| side * far / size);
        let is_in = [(a, b), (b, c), (c, a)].iter().all(|(p, q)| {
            let (side, way) = (less(*q, *p), less(foot, *p));
            dot([side[1] * way[2] - side[2] * way[1], side[2] * way[0] - side[0] * way[2], side[0] * way[1] - side[1] * way[0]], flat) >= 0.0
        });
        if is_in {
            return foot;
        }
    }
    let sides: [[f64; 3]; 3] = [on(a, b), on(b, c), on(c, a)];
    sides.into_iter().min_by(|p, q| dot(*p, *p).total_cmp(&dot(*q, *q))).unwrap_or(a)
}

/// The direction half way between those two of three points that are seen furthest apart from the middle.
fn between(points: [[f64; 3]; 3]) -> [f64; 3] {
    let far = points.map(|p| dot(p, p).sqrt().max(f64::MIN_POSITIVE));
    let units: [[f64; 3]; 3] = std::array::from_fn(|i| points[i].map(|side| side / far[i]));
    let widest = [(0, 1), (1, 2), (2, 0)].into_iter().min_by(|a, b| dot(units[a.0], units[a.1]).total_cmp(&dot(units[b.0], units[b.1])));
    let (i, j) = widest.unwrap_or((0, 1));
    std::array::from_fn(|axis| units[i][axis] + units[j][axis])
}

/// Two ways to look at the corners. The first is best where all are as far out, the second where they are not.
fn looks(corners: [Q; 3]) -> [Look; 2] {
    let hi = corners.map(|corner| root_above(square(corner)));
    let points = corners.map(|corner| corner.map(|side| side as f64));
    [nearest(points), between(points)].map(|way| {
        // Without a direction, all three may be on the axis.
        let g = direction(way).unwrap_or([0; 3]);
        let w = (root_above(mul(g, g)) as i64).max(1);
        Look { g, w, lo: corners.map(|corner| reach(g, corner).div_euclid(i128::from(w))), hi }
    })
}

/// How far the triangle is from the face at most, in ticks, and what may show it. Nothing when it is too far away or too large.
pub fn near(face: &Exact, corners: [P; 3]) -> Option<(i64, Shown)> {
    let mut ways = [[0; 3]; 3];
    for i in 0..3 {
        ways[i] = sub(corners[i], face.place())?;
    }
    let axis = |n: P| (root(mul(n, n)) as i64).max(1);
    let most = |numbers: [i128; 3]| numbers.into_iter().max().unwrap_or(0).max(0);
    let plain = |look: Look, k: i64| Shown { look, k, wide: 1, ..Shown::default() };
    let mut found: Vec<(i128, Shown)> = Vec::with_capacity(8);
    match *face {
        Exact::Plane { n, .. } => {
            let k = axis(n);
            found.push((divided_up(most(ways.map(|way| mul(n, way).abs())), i128::from(k)), plain(Look::default(), k)));
        }
        Exact::Cylinder { n, r, .. } => {
            let k = axis(n);
            let [look, _] = looks(ways.map(|way| cross(way, n)));
            found.push((divided_up(most(look.lo.map(|lo| r - lo)).max(most(look.hi.map(|hi| hi - r))), i128::from(k)), plain(look, k)));
        }
        Exact::Cone { n, r, t, w, .. } => {
            let (k, l) = (axis(n), root(i128::from(t) * i128::from(t) + i128::from(w) * i128::from(w)) as i64);
            let w = i128::from(w);
            found.extend(looks(ways.map(|way| cross(way, n))).map(|look| {
                let off = std::array::from_fn(|i| {
                    let wall = w * r + i128::from(t) * mul(n, ways[i]);
                    (wall - w * look.lo[i]).max(w * look.hi[i] - wall)
                });
                (divided_up(most(off), i128::from(k) * i128::from(l).max(1)), Shown { l, ..plain(look, k) })
            }));
        }
        Exact::Ball { r, .. } => {
            let [look, _] = looks(ways.map(|way| way.map(i128::from)));
            found.push((most(look.lo.map(|lo| r - lo)).max(most(look.hi.map(|hi| hi - r))), plain(look, 0)));
        }
        Exact::Torus { n, ring, tube, .. } => {
            let (k, up) = (axis(n), ways.map(|way| mul(n, way)));
            for look in looks(ways.map(|way| cross(way, n))) {
                let (lo, hi) = (look.lo.map(|lo| lo - ring), look.hi.map(|hi| hi - ring));
                let far = |out: Q| most(std::array::from_fn(|i| root_above(out[i] * out[i] + up[i] * up[i])));
                let far = far(lo).max(far(hi)) - tube;
                // On the side of the axis the triangle may be as far out as `hi`, on the other only as far as `lo`.
                for out in [lo, hi] {
                    let points = std::array::from_fn(|i| [out[i] as f64, up[i] as f64, 0.0]);
                    for way in [nearest(points), between(points)] {
                        let Some([g, h, _]) = direction(way) else { continue };
                        let wide = root_above(i128::from(g) * i128::from(g) + i128::from(h) * i128::from(h)).max(1);
                        let out = if g >= 0 { lo } else { hi };
                        let least = most(std::array::from_fn(|i| tube - (i128::from(g) * out[i] + i128::from(h) * up[i]).div_euclid(wide)));
                        let shown = Shown { turn: [g, h], wide: wide as i64, ..plain(look, k) };
                        found.push((divided_up(least.max(far).max(0), i128::from(k)), shown));
                    }
                }
            }
        }
    }
    let (e, shown) = found.into_iter().min_by_key(|found| found.0)?;
    Some((i64::try_from(e).ok()?, shown))
}

/// The largest distance, in ticks, that some place on the triangle surely has from the face, and what shows it.
pub fn far(face: &Exact, corners: [P; 3]) -> Option<(i64, Stray)> {
    let mut best: Option<(i64, Stray)> = None;
    for i in 0..=SHARES {
        for j in 0..=SHARES - i {
            let mut spot = Stray { shares: [i, j, SHARES - i - j], ..Stray::default() };
            let Some(place) = spot.place(corners, face.place()) else { continue };
            let sum = i128::from(SHARES);
            let mut out = |d: Q| (spot.lo, spot.hi) = (root(square(d)), root_above(square(d)));
            let above = |n: P| i64::try_from(root_above(mul(n, n))).ok();
            let beside = |r: i128, spot: &Stray| (sum * r - spot.hi).max(spot.lo - sum * r);
            // One less than what divides evenly, because the check asks for more and not for as much.
            let e = match *face {
                Exact::Plane { n, .. } => {
                    spot.k = above(n).unwrap_or(0);
                    (mul(n, place).abs() - 1).div_euclid(sum * i128::from(spot.k).max(1))
                }
                Exact::Cylinder { n, r, .. } => {
                    out(cross(place, n));
                    spot.k = above(n).unwrap_or(0);
                    (beside(r, &spot) - 1).div_euclid(sum * i128::from(spot.k).max(1))
                }
                Exact::Cone { n, r, t, w, .. } => {
                    out(cross(place, n));
                    spot.k = above(n).unwrap_or(0);
                    let (t, w) = (i128::from(t), i128::from(w));
                    spot.l = i64::try_from(root_above(t * t + w * w)).unwrap_or(0);
                    let wall = (sum * (w * r) + t * mul(n, place)).abs();
                    ((wall - w * spot.hi).max(w * spot.lo - wall) - 1).div_euclid(sum * (i128::from(spot.k) * i128::from(spot.l)).max(1))
                }
                Exact::Ball { r, .. } => {
                    out(place.map(i128::from));
                    (beside(r, &spot) - 1).div_euclid(sum)
                }
                Exact::Torus { n, ring, tube, .. } => {
                    out(cross(place, n));
                    spot.k = above(n).unwrap_or(0);
                    let (lo, hi, up) = (spot.lo - sum * ring, spot.hi - sum * ring, mul(n, place));
                    spot.gap = lo.max(-hi).max(0);
                    let inside = sum * tube - root_above((lo * lo).max(hi * hi) + up * up);
                    let outside = root(spot.gap * spot.gap + up * up) - sum * tube;
                    (inside.max(outside) - 1).div_euclid(sum * i128::from(spot.k).max(1))
                }
            };
            let Ok(e) = i64::try_from(e) else { continue };
            if best.is_none_or(|(known, _)| known < e) && face.is_far(e, &spot, corners) {
                best = Some((e, spot));
            }
        }
    }
    best
}

/// How far the edge between these control points is from the side at most, in ticks, and the places that show it.
pub fn side(a: P, b: P, controls: &[P]) -> Option<(i64, Vec<Pin>)> {
    let way = sub(b, a)?;
    let long = square(way.map(i128::from)) as f64;
    let last = controls.len().checked_sub(1)?;
    let mut at = 0;
    let mut pins = Vec::with_capacity(controls.len());
    for (place, control) in controls.iter().enumerate() {
        let share = mul(way, sub(*control, a)?) as f64 / long.max(1.0);
        at = if place == 0 { 0 } else { at.max((share.clamp(0.0, 1.0) * PARTS as f64).round() as i64) };
        // What lies between is not told from its ends when there is only one of them.
        pins.push((*control, if place == last { PARTS } else { at }));
    }
    if last == 0 {
        pins.insert(0, (controls[0], 0));
    }
    let most = pins.iter().map(|(control, share)| edge::gap(a, b, *control, *share)).max()?;
    Some((divided_up(root_above(most), i128::from(PARTS)) as i64, pins))
}

/// The least space that is surely enough for all that lies within `e` of the triangle, in cubic ticks, and what shows it.
pub fn around(e: i64, corners: [P; 3]) -> Option<(i128, Around)> {
    let [a, b, c] = corners;
    let ways = [sub(b, a)?, sub(c, b)?, sub(c, a)?];
    let sides = ways.map(|way| root_above(mul(way, way)) as i64);
    if sides.iter().any(|side| *side > FAR) {
        return None;
    }
    let flat = square(cross(ways[0], ways[2]));
    let shown = Around { low: root(flat), high: root_above(flat), sides };
    let e = i128::from(e);
    let along = e * sides.iter().map(|side| i128::from(*side)).sum::<i128>();
    let corners = along.checked_mul(along)?.checked_mul(e)?;
    (shown.low > 0).then(|| (e * shown.high + 2 * e * along + divided_up(corners, shown.low), shown))
}
