//! Distances between triangles.
//!
//! Nothing here decides: it is arithmetic, and what a distance means is said by `protocol/contact.rs`.

use crate::inspect::Point;

pub(crate) type Triangle = [Point; 3];

fn minus(a: Point, b: Point) -> Point {
    [a[0] - b[0], a[1] - b[1], a[2] - b[2]]
}

fn dot(a: Point, b: Point) -> f64 {
    a[0] * b[0] + a[1] * b[1] + a[2] * b[2]
}

fn cross(a: Point, b: Point) -> Point {
    [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]]
}

fn along(p: Point, d: Point, t: f64) -> Point {
    [p[0] + d[0] * t, p[1] + d[1] * t, p[2] + d[2] * t]
}

fn square(a: Point) -> f64 {
    dot(a, a)
}

/// The square of the distance between the pieces of line `p` to `q` and `r` to `s`.
fn between_edges(p: Point, q: Point, r: Point, s: Point) -> f64 {
    let (d, e, w) = (minus(q, p), minus(s, r), minus(p, r));
    let (a, b, c, f, g) = (square(d), dot(d, e), square(e), dot(d, w), dot(e, w));
    let flat = a * c - b * b;
    let mut t = if a <= 0.0 { 0.0 } else if flat > 1e-12 * a * c { ((b * g - c * f) / flat).clamp(0.0, 1.0) } else { 0.0 };
    let mut u = if c <= 0.0 { 0.0 } else { (b * t + g) / c };
    if !(0.0..=1.0).contains(&u) {
        u = u.clamp(0.0, 1.0);
        t = if a <= 0.0 { 0.0 } else { ((b * u - f) / a).clamp(0.0, 1.0) };
    }
    square(minus(along(p, d, t), along(r, e, u)))
}

/// The square of the distance from `p` to the inside of the triangle, if it is nearest there.
fn above(p: Point, [a, b, c]: &Triangle, normal: Point, size: f64) -> Option<f64> {
    let inside = |from: Point, to: Point| dot(cross(minus(to, from), minus(p, from)), normal) >= 0.0;
    (inside(*a, *b) && inside(*b, *c) && inside(*c, *a)).then(|| {
        let high = dot(minus(p, *a), normal);
        high * high / size
    })
}

/// Whether the piece of line `p` to `q` goes through the triangle.
fn pierces(p: Point, q: Point, [a, b, c]: &Triangle, normal: Point) -> bool {
    let (from, to) = (dot(minus(p, *a), normal), dot(minus(q, *a), normal));
    if from * to > 0.0 || from == to {
        return false;
    }
    let at = along(p, minus(q, p), from / (from - to));
    let side = |from: Point, to: Point| dot(cross(minus(to, from), minus(at, from)), normal) >= 0.0;
    side(*a, *b) && side(*b, *c) && side(*c, *a)
}

/// The square of the distance between two triangles. 0 when they meet.
pub(crate) fn apart(a: &Triangle, b: &Triangle) -> f64 {
    let normal = |t: &Triangle| cross(minus(t[1], t[0]), minus(t[2], t[0]));
    let (up, over) = (normal(a), normal(b));
    let (large, wide) = (square(up), square(over));
    let mut least = f64::INFINITY;
    for i in 0..3 {
        for j in 0..3 {
            least = least.min(between_edges(a[i], a[(i + 1) % 3], b[j], b[(j + 1) % 3]));
        }
        if wide > 0.0 {
            least = above(a[i], b, over, wide).map_or(least, |d| least.min(d));
            if pierces(a[i], a[(i + 1) % 3], b, over) {
                return 0.0;
            }
        }
        if large > 0.0 {
            least = above(b[i], a, up, large).map_or(least, |d| least.min(d));
            if pierces(b[i], b[(i + 1) % 3], a, up) {
                return 0.0;
            }
        }
    }
    least
}

/// Whether the ray goes through the triangle.
pub(crate) fn ray_meets(from: Point, ray: Point, [a, b, c]: &Triangle) -> bool {
    let (u, v) = (minus(*b, *a), minus(*c, *a));
    let h = cross(ray, v);
    let flat = dot(u, h);
    if flat.abs() < 1e-14 {
        return false;
    }
    let s = minus(from, *a);
    let x = dot(s, h) / flat;
    let q = cross(s, u);
    let y = dot(ray, q) / flat;
    (0.0..=1.0).contains(&x) && y >= 0.0 && x + y <= 1.0 && dot(v, q) / flat > 0.0
}

/// 1 where a ray leaves a body through a triangle, -1 where it comes in, 0 where it misses.
pub(crate) fn way_through(from: Point, ray: Point, triangle: &Triangle) -> i64 {
    let [a, b, c] = triangle;
    if !ray_meets(from, ray, triangle) {
        0
    } else if dot(ray, cross(minus(*b, *a), minus(*c, *a))) > 0.0 {
        1
    } else {
        -1
    }
}

pub(crate) fn ray_meets_box(from: Point, ray: Point, middle: Point, half: Point) -> bool {
    let (mut first, mut last) = (0.0_f64, f64::INFINITY);
    for axis in 0..3 {
        // A hair wider, so that a face in the side of a box is not missed.
        let wide = half[axis] + 1e-6;
        let [a, b] = [middle[axis] - wide, middle[axis] + wide].map(|side| (side - from[axis]) / ray[axis]);
        first = first.max(a.min(b));
        last = last.min(a.max(b));
    }
    first <= last
}
