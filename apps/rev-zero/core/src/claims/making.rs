//! Whether walls are thick enough and undersides print without support, step by step as `specs/geometry/Making.lean` proves it.
//! No product is longer than 128 bits, or it is taken in two halves. What is too large for that is refused.
//!
//! Proved in `specs/geometry/Making.lean`, and compared by the example `doings`.

use super::gap::{Spot, WIDEST, is_short};
use super::triangles::{FAR, Mesh, P, Zone, dot, sub};

/// A direction straight out of a triangle is no longer than this along an axis, or nothing is shown.
const LONG: i128 = 1 << 56;

/// The product of two numbers as its upper and its lower half.
fn wide(a: u128, b: u128) -> (u128, u128) {
    let low = u128::from(u64::MAX);
    let (a1, a0, b1, b0) = (a >> 64, a & low, b >> 64, b & low);
    let (x, y, z) = (a0 * b0, a1 * b0, a0 * b1);
    let middle = (x >> 64) + (y & low) + (z & low);
    (a1 * b1 + (y >> 64) + (z >> 64) + (middle >> 64), (middle << 64) | (x & low))
}

fn across(mesh: &Mesh, face: [u32; 3]) -> [i128; 3] {
    let [a, b, c] = mesh.corners_of(face);
    let (u, v) = (sub(b, a).map(i128::from), sub(c, a).map(i128::from));
    [u[1] * v[2] - u[2] * v[1], u[2] * v[0] - u[0] * v[2], u[0] * v[1] - u[1] * v[0]]
}

/// Straight out of a triangle, as long as twice its area. `None` when it is too long: the triangle is larger than a metre.
pub fn out(mesh: &Mesh, face: [u32; 3]) -> Option<P> {
    let n = across(mesh, face);
    n.iter().all(|x| (-LONG..=LONG).contains(x)).then(|| n.map(|x| x as i64))
}

/// How near to square a line has to meet a face to go through a wall: the cosine of the angle, squared.
#[derive(Clone, Copy, Debug)]
pub struct Square {
    pub num: i64,
    pub den: i64,
}

impl Square {
    fn is_sane(self) -> bool {
        (1..=8).contains(&self.den) && self.den < 2 * self.num && self.num <= self.den
    }

    /// The two faces are turned too far from each other for one line to go through both.
    fn is_skew(self, n: P, k: P) -> bool {
        let x = -dot(n, k);
        let (along, rest) = ((x * i128::from(self.den)).unsigned_abs(), i128::from(2 * self.num - self.den));
        x <= 0 || wide(along, along) < wide((rest * dot(n, n)).unsigned_abs(), (rest * dot(k, k)).unsigned_abs())
    }

    /// Whatever leaves the face with the direction `out` near to square goes on along `n`.
    pub fn sees(self, n: P, out: P) -> bool {
        let along = dot(n, out);
        let across = i128::from(self.den - self.num) * dot(n, n);
        along > 0 && wide(across.unsigned_abs(), dot(out, out).unsigned_abs()) < wide((i128::from(self.den) * along).unsigned_abs(), along.unsigned_abs())
    }

    fn leaves(self, n: P, x: i128, uu: i128) -> bool {
        x > 0 && wide((i128::from(self.num) * dot(n, n)).unsigned_abs(), uu.unsigned_abs()) <= wide((x * i128::from(self.den)).unsigned_abs(), x.unsigned_abs())
    }
}

/// Why no line that goes through two triangles, of a list each, is too short.
pub enum Walls {
    /// Seen along `n`, the first ones end at `end` and the second ones begin `wide` further.
    Apart { n: P, end: i128, wide: i128 },
    /// They are turned too far from each other, or one is in front of the other.
    Turned,
    /// The first ones end at `end` along `n` and the second ones begin there, but a line that leaves the one, or enters the
    /// other, near to square goes on along `n`.
    Aside { n: P, end: i128 },
    First(usize, Box<[Self; 2]>),
    Second(usize, Box<[Self; 2]>),
}

/// All of the triangle `g` is in front of one with the corner `a` and the direction `n` out of it.
fn is_ahead(n: P, a: P, g: [P; 3]) -> bool {
    let at = dot(n, a);
    g.iter().all(|b| at <= dot(n, *b))
}

/// The two triangles need no distance.
pub fn is_turned(mesh: &Mesh, square: Square, outs: &[Option<P>], f: usize, g: usize) -> bool {
    let (Some(n), Some(k)) = (outs[f], outs[g]) else { return false };
    let (a, b) = (mesh.corners_of(mesh.faces[f]), mesh.corners_of(mesh.faces[g]));
    square.is_skew(n, k) || is_ahead(n, a[0], b) || is_ahead(k, b[0], a)
}

impl Walls {
    fn hold(&self, mesh: &Mesh, square: Square, least: i64, outs: &[Option<P>], first: [usize; 2], second: [usize; 2]) -> bool {
        match self {
            Self::Apart { n, end, wide } => {
                let corners = |[from, to]: [usize; 2]| mesh.faces[from..to].iter().flat_map(|face| mesh.corners_of(*face));
                is_short(*n)
                    && (-WIDEST..=WIDEST).contains(end)
                    && (1..=WIDEST).contains(wide)
                    && i128::from(least) * i128::from(least) * dot(*n, *n) <= wide * wide
                    && corners(first).all(|corner| dot(*n, corner) <= *end)
                    && corners(second).all(|corner| end + wide <= dot(*n, corner))
            }
            Self::Aside { n, end } => {
                let corners = |[from, to]: [usize; 2]| mesh.faces[from..to].iter().flat_map(|face| mesh.corners_of(*face));
                let all = |[from, to]: [usize; 2], n: P| outs[from..to].iter().all(|out| out.is_some_and(|out| square.sees(n, out)));
                is_short(*n)
                    && corners(first).all(|corner| dot(*n, corner) <= *end)
                    && corners(second).all(|corner| *end <= dot(*n, corner))
                    && (all(first, *n) || all(second, n.map(|x| -x)))
            }
            Self::Turned => (first[0]..first[1]).all(|f| (second[0]..second[1]).all(|g| is_turned(mesh, square, outs, f, g))),
            Self::First(at, halves) => {
                let middle = first[0] + (*at).min(first[1] - first[0]);
                halves[0].hold(mesh, square, least, outs, [first[0], middle], second) && halves[1].hold(mesh, square, least, outs, [middle, first[1]], second)
            }
            Self::Second(at, halves) => {
                let middle = second[0] + (*at).min(second[1] - second[0]);
                halves[0].hold(mesh, square, least, outs, first, [second[0], middle]) && halves[1].hold(mesh, square, least, outs, first, [middle, second[1]])
            }
        }
    }
}

/// Whether the evidence shows that no wall is thinner than `least`.
pub fn is_thick(mesh: &Mesh, square: Square, least: i64, walls: &Walls) -> bool {
    let outs: Vec<Option<P>> = mesh.faces.iter().map(|face| out(mesh, *face)).collect();
    let all = [0, mesh.faces.len()];
    square.is_sane() && (0..=FAR).contains(&least) && walls.hold(mesh, square, least, &outs, all, all)
}

/// The two places, one on each side of a wall, show that it is too thin.
pub fn is_thin(mesh: &Mesh, square: Square, least: i64, p: Spot, q: Spot) -> bool {
    if !square.is_sane() || !(0..=FAR).contains(&least) || !p.is_sane(mesh) || !q.is_sane(mesh) || p.all() != q.all() {
        return false;
    }
    let (Some(f), Some(g)) = (out(mesh, mesh.faces[p.face]), out(mesh, mesh.faces[q.face])) else { return false };
    let u = sub(q.times(mesh), p.times(mesh));
    let (uu, all) = (dot(u, u), i128::from(least) * i128::from(p.all()));
    uu < all * all && square.leaves(f, -dot(f, u), uu) && square.leaves(g, dot(g, u), uu)
}

/// `up` is away from the bed, which reaches to `bed` along it. A step may lean from straight down as far as the angle whose
/// cosine, squared, is `num / den`.
#[derive(Clone, Copy, Debug)]
pub struct Print {
    pub up: P,
    pub bed: i64,
    pub num: i64,
    pub den: i64,
}

/// A step on a triangle: how much more of each corner.
#[derive(Clone, Copy, Debug, Default, PartialEq)]
pub struct Step {
    pub face: usize,
    pub by: [i64; 3],
}

/// Within the triangle, from its sides (the first is from its first corner to its second), and from its corners.
pub type Steps = [Step; 7];
/// The corners of the triangle that each of its [`Steps`] is about.
pub const SIDES: [&[usize]; 7] = [&[0, 1, 2], &[0, 1], &[1, 2], &[2, 0], &[0], &[1], &[2]];
/// No step has more than this of a corner.
pub const MOST_OF: i64 = 1 << 16;

fn is_distinct([a, b, c]: [u32; 3]) -> bool {
    a != b && b != c && c != a
}

impl Print {
    fn is_sane(&self) -> bool {
        self.up.iter().all(|x| (-4..=4).contains(x)) && (0..=1_000).contains(&self.num) && (0..=1_000).contains(&self.den)
    }

    /// The step leads down, and steeply enough.
    fn is_down(&self, v: P) -> bool {
        let down = dot(self.up, v);
        down < 0 && i128::from(self.num) * dot(v, v) * dot(self.up, self.up) <= i128::from(self.den) * down * down
    }

    /// Whether a step stays on its triangle, from every point that is a true mix of these corners.
    pub fn is_step(&self, mesh: &Mesh, from: &[u32], step: &Step) -> bool {
        let Some(face) = mesh.faces.get(step.face) else { return false };
        if !is_distinct(*face) || !from.iter().all(|corner| face.contains(corner)) || step.by.iter().any(|by| !(-MOST_OF..=MOST_OF).contains(by)) {
            return false;
        }
        let corners = mesh.corners_of(*face);
        let v = [0, 1, 2].map(|axis| (0..3).map(|corner| step.by[corner] * corners[corner][axis]).sum());
        step.by.iter().sum::<i64>() == 0 && (0..3).all(|corner| from.contains(&face[corner]) || step.by[corner] >= 0) && self.is_down(v)
    }

    pub fn is_low(&self, corner: P) -> bool {
        dot(self.up, corner) <= i128::from(self.bed)
    }

    /// The triangle looks down.
    pub fn is_under(&self, mesh: &Mesh, face: [u32; 3]) -> bool {
        let out = across(mesh, face);
        (0..3).map(|axis| i128::from(self.up[axis]) * out[axis]).sum::<i128>() < 0
    }

    fn holds(&self, mesh: &Mesh, face: [u32; 3], steps: &Steps) -> bool {
        !self.is_under(mesh, face)
            || (is_distinct(face)
                && SIDES.iter().zip(steps).all(|(side, step)| {
                    let from: Vec<u32> = side.iter().map(|corner| face[*corner]).collect();
                    from.iter().all(|corner| self.is_low(mesh.corners[*corner as usize])) || self.is_step(mesh, &from, step)
                }))
    }

    /// Whether every place on an underside above the bed has a step down.
    pub fn is_held(&self, mesh: &Mesh, steps: &[Steps]) -> bool {
        self.is_sane() && mesh.faces.len() <= steps.len() && mesh.faces.iter().zip(steps).all(|(face, steps)| self.holds(mesh, *face, steps))
    }

    /// Every step down leads to the side where `n` points.
    pub fn is_facing(&self, n: P) -> bool {
        if n.iter().any(|x| !(-LONG..=LONG).contains(&i128::from(*x))) {
            return false;
        }
        let down = dot(self.up, n);
        let across = i128::from(self.den - self.num) * dot(n, n);
        self.num > 0
            && self.num <= self.den
            && down < 0
            && wide(across.unsigned_abs(), dot(self.up, self.up).unsigned_abs()) < wide((i128::from(self.den) * down).unsigned_abs(), down.unsigned_abs())
    }

    /// Around the place, in a ball about it, every triangle keeps to the side of `n` where nothing is below.
    pub fn is_hanging(&self, mesh: &Mesh, p: Spot, n: P, level: i128, ball: &Zone, planes: &[P]) -> bool {
        if !self.is_sane() || !p.is_sane(mesh) || !(0..=FAR).contains(&ball.r) || ball.lo.iter().any(|x| !(-FAR..=FAR).contains(x)) || !self.is_facing(n) {
            return false;
        }
        let face = mesh.faces[p.face];
        let (at, corners) = (p.times(mesh), mesh.corners_of(face));
        let v = sub(at, ball.lo.map(|x| x * p.all()));
        let r = i128::from(ball.r) * i128::from(p.all());
        self.is_under(mesh, face)
            && i128::from(self.bed) * i128::from(p.all()) < dot(self.up, at)
            && (0..3).all(|corner| p.shares[corner] == 0 || dot(n, corners[corner]) == level)
            && ball.round == [true; 3]
            && dot(v, v) < r * r
            && mesh.faces.len() <= planes.len()
            && mesh.faces.iter().zip(planes).all(|(face, plane)| {
                let corners = mesh.corners_of(*face);
                corners.iter().all(|corner| dot(n, *corner) <= level) || (is_short(*plane) && ball.is_parted(*plane, corners))
            })
    }
}
