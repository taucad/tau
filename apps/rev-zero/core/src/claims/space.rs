//! Points and directions as numbers of a computer, for the searches. They are not exact, and nothing rests on them.
//!
//! Nothing here decides: it only helps the searches, whose finds are judged by proved checks.

use super::triangles::{Mesh, P};

pub(super) type V = [f64; 3];

pub(super) fn less(a: V, b: V) -> V {
    [a[0] - b[0], a[1] - b[1], a[2] - b[2]]
}

pub(super) fn along(a: V, d: V, by: f64) -> V {
    [a[0] + d[0] * by, a[1] + d[1] * by, a[2] + d[2] * by]
}

pub(super) fn inner(a: V, b: V) -> f64 {
    a[0] * b[0] + a[1] * b[1] + a[2] * b[2]
}

pub(super) fn cross(a: V, b: V) -> V {
    [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]]
}

pub(super) fn unit(a: V) -> Option<V> {
    let long = inner(a, a).sqrt();
    (long > 0.0 && long.is_finite()).then(|| a.map(|x| x / long))
}

pub(super) fn plain(p: P) -> V {
    p.map(|x| x as f64)
}

pub(super) fn whole(v: V) -> P {
    v.map(|x| x.round() as i64)
}

/// The nearest point of a triangle.
pub(super) fn nearest(p: V, [a, b, c]: [V; 3]) -> V {
    let (ab, ac, ap) = (less(b, a), less(c, a), less(p, a));
    let (d1, d2) = (inner(ab, ap), inner(ac, ap));
    if d1 <= 0.0 && d2 <= 0.0 {
        return a;
    }
    let bp = less(p, b);
    let (d3, d4) = (inner(ab, bp), inner(ac, bp));
    if d3 >= 0.0 && d4 <= d3 {
        return b;
    }
    let vc = d1 * d4 - d3 * d2;
    if vc <= 0.0 && d1 >= 0.0 && d3 <= 0.0 {
        return along(a, ab, d1 / (d1 - d3).max(f64::MIN_POSITIVE));
    }
    let cp = less(p, c);
    let (d5, d6) = (inner(ab, cp), inner(ac, cp));
    if d6 >= 0.0 && d5 <= d6 {
        return c;
    }
    let vb = d5 * d2 - d1 * d6;
    if vb <= 0.0 && d2 >= 0.0 && d6 <= 0.0 {
        return along(a, ac, d2 / (d2 - d6).max(f64::MIN_POSITIVE));
    }
    let va = d3 * d6 - d5 * d4;
    if va <= 0.0 && d4 >= d3 && d5 >= d6 {
        return along(b, less(c, b), (d4 - d3) / ((d4 - d3) + (d5 - d6)).max(f64::MIN_POSITIVE));
    }
    let all = va + vb + vc;
    if all <= 0.0 { a } else { along(along(a, ab, vb / all), ac, vc / all) }
}

/// Directions that are not along anything a model is likely to have.
pub(super) const WAYS: [P; 8] = [
    [1009, 2003, 3989],
    [-2999, 1201, 1753],
    [1613, -3121, 907],
    [-811, -1487, 3307],
    [3413, 617, -1999],
    [-1777, 2791, -503],
    [401, -3001, -2203],
    [-3697, -709, -1301],
];

/// A ray from the point that can be counted, and what it counts.
pub(super) fn ray(mesh: &Mesh, p: P) -> Option<(P, i64)> {
    WAYS.iter().find_map(|way| mesh.winds(*way, p).map(|winds| (*way, winds)))
}
