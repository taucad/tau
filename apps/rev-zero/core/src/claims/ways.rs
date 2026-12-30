//! Whether a part that moves keeps its distance from another on its whole way, step by step as `specs/geometry/Poses.lean` and
//! `Ways.lean` prove it. Every sum fits in 128 bits: `Geo.swept_fits`, `Geo.bump_fits`.
//!
//! Proved in `specs/geometry/Ways.lean`, and compared by the example `doings`.

use super::gap::{Pairs, Spot, WIDEST, Walk, is_outside, is_short};
use super::triangles::{FAR, Mesh, P, dot, sub};

/// The four numbers of a turn are no larger than this, or nothing is shown.
pub const TURNED: i64 = 1 << 24;

/// A turn, as a quaternion of whole numbers makes it.
pub type Turn = [i64; 4];
/// A half angle: its cosine and its sine, whatever their common size.
pub type Half = [i64; 2];

fn times(a: i64, b: i64) -> i128 {
    i128::from(a) * i128::from(b)
}

fn is_far(p: P) -> bool {
    p.iter().any(|x| !(-FAR..=FAR).contains(x))
}

/// What the products of two turns add up to. The same turn twice gives its size.
pub fn size(q: Turn, r: Turn) -> i128 {
    (0..4).map(|i| times(q[i], r[i])).sum()
}

/// The direction `n`, seen from a part that both turns turn, one on each side.
pub fn seen([a, b, c, d]: Turn, [e, f, g, h]: Turn, n: P) -> [i128; 3] {
    let (aa, bb, cc, dd) = (times(a, e), times(b, f), times(c, g), times(d, h));
    let (ab, ac, ad) = (times(a, f) + times(b, e), times(a, g) + times(c, e), times(a, h) + times(d, e));
    let (bc, bd, cd) = (times(b, g) + times(c, f), times(b, h) + times(d, f), times(c, h) + times(d, g));
    let [x, y, z] = n.map(i128::from);
    [
        (aa + bb - cc - dd) * x + (bc + ad) * y + (bd - ac) * z,
        (bc - ad) * x + (aa - bb + cc - dd) * y + (cd + ab) * z,
        (bd + ac) * x + (cd - ab) * y + (aa - bb - cc + dd) * z,
    ]
}

/// From one pose to the next: two turns, and the places where the middle of the turn lies.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Leg {
    pub q: Turn,
    pub r: Turn,
    pub e: P,
    pub f: P,
}

/// What a leg makes of one direction, at both ends and at the control value between them.
pub struct Seen {
    ways: [([i128; 3], i128); 3],
    ends: [i128; 2],
}

impl Seen {
    fn is_beyond(&self, center: P, k: i128, corner: P) -> bool {
        let v = sub(corner, center).map(i128::from);
        self.ways.iter().all(|(way, size)| {
            let x = way[0] * v[0] + way[1] * v[1] + way[2] * v[2];
            self.ends.iter().all(|end| (k - end) * size <= x)
        })
    }

    /// The largest `k` that all of these corners are beyond. For a leg of less than half a turn.
    pub fn least(&self, center: P, corners: impl Iterator<Item = P>) -> Option<i128> {
        let end = self.ends[0].min(self.ends[1]);
        let one = |corner: P| {
            let v = sub(corner, center).map(i128::from);
            let far = self.ways.iter().map(|(way, size)| (way[0] * v[0] + way[1] * v[1] + way[2] * v[2]).div_euclid(*size));
            far.min().unwrap_or(0) + end
        };
        corners.map(one).min()
    }
}

impl Leg {
    fn is_sane(&self) -> bool {
        self.q.iter().chain(&self.r).all(|x| (-TURNED..=TURNED).contains(x))
            && !is_far(self.e)
            && !is_far(self.f)
            && size(self.q, self.q) > 0
            && size(self.r, self.r) > 0
            && size(self.q, self.r) >= 0
    }

    pub fn seen(&self, n: P) -> Seen {
        let way = |q, r| (seen(q, r, n), size(q, r));
        Seen { ways: [way(self.q, self.q), way(self.q, self.r), way(self.r, self.r)], ends: [dot(n, self.e), dot(n, self.f)] }
    }
}

/// The planes hold in every pose of the leg.
fn hold_on(pairs: &Pairs, a: &Mesh, b: &Mesh, gap: i64, leg: &Leg, center: P, first: &[[u32; 3]], second: &[[u32; 3]]) -> bool {
    match pairs {
        Pairs::Apart { n, end, wide } => {
            if !is_short(*n) || !(-WIDEST..=WIDEST).contains(end) || !(1..=WIDEST).contains(wide) {
                return false;
            }
            let seen = leg.seen(*n);
            i128::from(gap) * i128::from(gap) * dot(*n, *n) <= wide * wide
                && first.iter().all(|face| a.corners_of(*face).iter().all(|corner| dot(*n, *corner) <= *end))
                && second.iter().all(|face| b.corners_of(*face).iter().all(|corner| seen.is_beyond(center, end + wide, *corner)))
        }
        Pairs::First(at, halves) => {
            let (low, high) = first.split_at((*at).min(first.len()));
            hold_on(&halves[0], a, b, gap, leg, center, low, second) && hold_on(&halves[1], a, b, gap, leg, center, high, second)
        }
        Pairs::Second(at, halves) => {
            let (low, high) = second.split_at((*at).min(second.len()));
            hold_on(&halves[0], a, b, gap, leg, center, first, low) && hold_on(&halves[1], a, b, gap, leg, center, first, high)
        }
    }
}

/// What shows that a way is free: planes for each leg, and a walk over the skin of each part, as they stand at the start.
pub struct Way {
    pub planes: Vec<Pairs>,
    pub over: Vec<Walk>,
    pub under: Vec<Walk>,
}

/// Whether `b` keeps `gap` from `a` on all these legs, each with its planes. Both have to be closed.
pub fn is_free(a: &Mesh, b: &Mesh, gap: i64, center: P, legs: &[Leg], way: &Way) -> bool {
    let Some(first) = legs.first() else { return false };
    let rests = first.q[0] > 0 && first.q[1..] == [0; 3] && first.e == center;
    (1..=FAR).contains(&gap)
        && !is_far(center)
        && rests
        && legs.windows(2).all(|pair| pair[0].r == pair[1].q && pair[0].f == pair[1].e)
        && legs.len() <= way.planes.len()
        && legs.iter().zip(&way.planes).all(|(leg, planes)| leg.is_sane() && hold_on(planes, a, b, gap, leg, center, &a.faces, &b.faces))
        && is_outside(a, b, gap, &way.over)
        && is_outside(b, a, gap, &way.under)
}

/// The turn about a direction by a half angle. `None` when its numbers are too large.
pub fn turned(about: P, [a, b]: Half) -> Option<Turn> {
    let all = [a, b.checked_mul(about[0])?, b.checked_mul(about[1])?, b.checked_mul(about[2])?];
    all.iter().all(|x| (-TURNED..=TURNED).contains(x)).then_some(all)
}

/// The legs of a hinge that turns from rest through these stops.
pub fn turns(about: P, center: P, stops: &[Half]) -> Option<Vec<Leg>> {
    let all = std::iter::once(&[1, 0]).chain(stops).map(|stop| turned(about, *stop)).collect::<Option<Vec<_>>>()?;
    Some(all.windows(2).map(|pair| Leg { q: pair[0], r: pair[1], e: center, f: center }).collect())
}

/// The stops are at growing angles, all below a whole turn.
fn is_growing(stops: &[Half]) -> bool {
    std::iter::once(&[1, 0]).chain(stops).zip(stops).all(|(from, to)| times(from[0], to[1]) - times(from[1], to[0]) > 0 && to[1] > 0)
}

/// Whether the parts keep `gap` at every angle from rest to the last stop.
pub fn is_hinge_free(a: &Mesh, b: &Mesh, gap: i64, about: P, center: P, stops: &[Half], way: &Way) -> bool {
    is_growing(stops) && turns(about, center, stops).is_some_and(|legs| is_free(a, b, gap, center, &legs, way))
}

/// The legs of a slide from rest through these numbers of steps.
pub fn slides(step: P, stops: &[i64]) -> Option<Vec<Leg>> {
    let place = |stop: &i64| {
        let at = [stop.checked_mul(step[0])?, stop.checked_mul(step[1])?, stop.checked_mul(step[2])?];
        (!is_far(at)).then_some(at)
    };
    let all = std::iter::once(&0).chain(stops).map(place).collect::<Option<Vec<_>>>()?;
    Some(all.windows(2).map(|pair| Leg { q: [1, 0, 0, 0], r: [1, 0, 0, 0], e: pair[0], f: pair[1] }).collect())
}

/// Whether the parts keep `gap` wherever `b` slides, from rest to the last stop.
pub fn is_slide_free(a: &Mesh, b: &Mesh, gap: i64, step: P, stops: &[i64], way: &Way) -> bool {
    std::iter::once(&0).chain(stops).zip(stops).all(|(from, to)| from < to)
        && slides(step, stops).is_some_and(|legs| is_free(a, b, gap, [0; 3], &legs, way))
}

/// A plane with all of `a` before it and all of `b`, moved by `at`, behind it, that going on along `on` does not lead back to.
pub fn is_gone(a: &Mesh, b: &Mesh, gap: i64, at: P, on: P, n: P, end: i128, wide: i128) -> bool {
    let from = end + wide - dot(n, at);
    is_short(n)
        && !is_far(at)
        && !is_far(on)
        && (1..=FAR).contains(&gap)
        && (-WIDEST..=WIDEST).contains(&end)
        && (1..=WIDEST).contains(&wide)
        && i128::from(gap) * i128::from(gap) * dot(n, n) <= wide * wide
        && dot(n, on) >= 0
        && a.faces.iter().all(|face| a.corners_of(*face).iter().all(|corner| dot(n, *corner) <= end))
        && b.faces.iter().all(|face| b.corners_of(*face).iter().all(|corner| from <= dot(n, *corner)))
}

/// In this pose the two places, one of each part, are nearer than `gap`.
pub fn is_bump(a: &Mesh, b: &Mesh, gap: i64, q: Turn, center: P, e: P, p: Spot, r: Spot) -> bool {
    let n = size(q, q);
    let sane = q.iter().all(|x| (-TURNED..=TURNED).contains(x)) && !is_far(center) && !is_far(e) && (1..=FAR).contains(&gap);
    if !sane || n <= 0 || !p.is_sane(a) || !r.is_sane(b) || p.all() != r.all() {
        return false;
    }
    let less = |x: P, y: P| sub(x, y.map(|y| y * p.all()));
    let (v, w) = (less(r.times(b), center), less(p.times(a), e));
    let back = [q[0], -q[1], -q[2], -q[3]];
    let t = seen(back, back, v);
    let off = [0, 1, 2].map(|axis| (n * i128::from(w[axis]) - t[axis]).unsigned_abs().div_ceil(n.unsigned_abs()));
    let all = (i128::from(gap) * i128::from(p.all())).unsigned_abs();
    off.iter().all(|x| *x <= all) && off.iter().map(|x| x * x).sum::<u128>() < all * all
}

/// The hinge goes through this stop on its way to the last one.
pub fn is_between(stop: Half, last: Half) -> bool {
    stop[1] >= 0 && times(stop[0], last[1]) - times(stop[1], last[0]) >= 0
}
