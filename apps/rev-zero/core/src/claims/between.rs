//! Looks for what `gap.rs` can check about two parts: planes between their triangles and a walk over the skin of each, or the
//! place where they are too close. Nothing rests on how it looks.
//!
//! Nothing here decides: what it finds is judged by the proved `gap.rs`, and what it misses is said to be open.

use super::gap::{LONGEST, Pairs, Spot, WHOLE, Walk, is_shared, is_tight, keeps};
use super::search::Found;
use super::solid::{V, along, cross, inner, less, nearest, plain, ray, unit, whole};
use super::triangles::{Mesh, P, TICKS, dot};
use crate::kernel::Stop;

/// The corners of a kernel are rounded, so a gap may be this much too small, in ticks.
const GIVE: i64 = 8;
/// Pairs of triangles, and of groups of them, that are looked at.
const MOST_PAIRS: usize = 6_000_000;

/// Triangles in an order in which neighbours are close, and a box around each half, and each half of that.
struct Tree {
    mesh: Mesh,
    /// The box of the triangles from one place to another, at the place of its node.
    boxes: Vec<[P; 2]>,
}

/// Some of the triangles that follow each other.
#[derive(Clone, Copy)]
struct Node {
    at: usize,
    from: usize,
    to: usize,
}

impl Node {
    fn count(self) -> usize {
        self.to - self.from
    }

    fn halves(self) -> [Self; 2] {
        let middle = usize::midpoint(self.from, self.to);
        [Self { at: 2 * self.at + 1, from: self.from, to: middle }, Self { at: 2 * self.at + 2, from: middle, to: self.to }]
    }
}

impl Tree {
    fn new(mut mesh: Mesh) -> Self {
        let mut faces = std::mem::take(&mut mesh.faces);
        let mut boxes = vec![[[0; 3]; 2]; faces.len().next_power_of_two() * 2];
        let root = Node { at: 0, from: 0, to: faces.len() };
        let mut left = vec![root];
        while let Some(node) = left.pop() {
            let own = &mut faces[node.from..node.to];
            let corners = own.iter().flat_map(|face| mesh.corners_of(*face));
            let around = corners.fold([[i64::MAX; 3], [i64::MIN; 3]], |[low, high], corner| {
                [std::array::from_fn(|axis| low[axis].min(corner[axis])), std::array::from_fn(|axis| high[axis].max(corner[axis]))]
            });
            boxes[node.at] = around;
            if node.count() > 1 {
                let axis = (0..3).max_by_key(|axis| around[1][*axis] - around[0][*axis]).unwrap_or(0);
                let middle = own.len() / 2;
                own.select_nth_unstable_by_key(middle, |face| mesh.corners_of(*face).iter().map(|corner| corner[axis]).sum::<i64>());
                left.extend(node.halves());
            }
        }
        mesh.faces = faces;
        Self { mesh, boxes }
    }

    fn root(&self) -> Node {
        Node { at: 0, from: 0, to: self.mesh.faces.len() }
    }

    fn corners(&self, node: Node) -> impl Iterator<Item = P> + '_ {
        self.mesh.faces[node.from..node.to].iter().flat_map(|face| self.mesh.corners_of(*face))
    }
}

/// The nearest points of two straight pieces.
fn nearest_of_lines([a, b]: [V; 2], [c, d]: [V; 2]) -> (V, V) {
    let (u, v, w) = (less(b, a), less(d, c), less(a, c));
    let (uu, uv, vv, uw, vw) = (inner(u, u), inner(u, v), inner(v, v), inner(u, w), inner(v, w));
    let wide = uu * vv - uv * uv;
    let mut s = if wide > 1e-12 * uu * vv { ((uv * vw - vv * uw) / wide).clamp(0.0, 1.0) } else { 0.0 };
    let mut t = if vv > 0.0 { (uv * s + vw) / vv } else { 0.0 };
    if !(0.0..=1.0).contains(&t) {
        t = t.clamp(0.0, 1.0);
        s = if uu > 0.0 { ((uv * t - uw) / uu).clamp(0.0, 1.0) } else { 0.0 };
    }
    (along(a, u, s), along(c, v, t))
}

/// Where a straight piece goes through a triangle.
fn through([p, q]: [V; 2], [a, b, c]: [V; 3]) -> Option<V> {
    let n = cross(less(b, a), less(c, a));
    let (from, to) = (inner(n, less(p, a)), inner(n, less(q, a)));
    if from * to > 0.0 || from == to {
        return None;
    }
    let at = along(p, less(q, p), from / (from - to));
    let is_in = [(a, b), (b, c), (c, a)].iter().all(|(from, to)| inner(n, cross(less(*to, *from), less(at, *from))) >= 0.0);
    is_in.then_some(at)
}

/// The nearest points of two triangles.
fn nearest_of(a: [V; 3], b: [V; 3]) -> (V, V) {
    let sides = |t: [V; 3]| [[t[0], t[1]], [t[1], t[2]], [t[2], t[0]]];
    let crossing = sides(a).into_iter().find_map(|side| through(side, b)).or_else(|| sides(b).into_iter().find_map(|side| through(side, a)));
    if let Some(at) = crossing {
        return (at, at);
    }
    let corners = a.into_iter().map(|p| (p, nearest(p, b))).chain(b.into_iter().map(|q| (nearest(q, a), q)));
    let lines = sides(a).into_iter().flat_map(|one| sides(b).map(|other| nearest_of_lines(one, other)));
    let long = |pair: &(V, V)| inner(less(pair.0, pair.1), less(pair.0, pair.1));
    corners.chain(lines).min_by(|x, y| long(x).total_cmp(&long(y))).unwrap_or((a[0], b[0]))
}

/// Shares of the corners that make about the point.
fn spot(face: usize, p: V, [a, b, c]: [V; 3]) -> Spot {
    let (u, v, w) = (less(b, a), less(c, a), less(p, a));
    let (uu, uv, vv, uw, vw) = (inner(u, u), inner(u, v), inner(v, v), inner(u, w), inner(v, w));
    let wide = uu * vv - uv * uv;
    let (s, t) = if wide > 1e-12 * uu * vv {
        ((vv * uw - uv * vw) / wide, (uu * vw - uv * uw) / wide)
    } else if uu > 0.0 {
        // It has no width, so it is a line.
        (uw / uu, 0.0)
    } else {
        (0.0, 0.0)
    };
    let s = (s.clamp(0.0, 1.0) * WHOLE as f64).round() as i64;
    let t = ((t.clamp(0.0, 1.0) * WHOLE as f64).round() as i64).min(WHOLE - s);
    Spot { face, shares: [WHOLE - s - t, s, t] }
}

struct Search<'a> {
    a: &'a Tree,
    b: &'a Tree,
    gap: i64,
    /// The closest places so far, when they are too close.
    worst: Option<(f64, Spot, Spot)>,
    /// A pair that could not be told apart, nor shown to be too close.
    is_open: bool,
    left: usize,
    stop: &'a Stop,
}

impl Search<'_> {
    /// The planes for all pairs of the two nodes. What it gives is of no use once a pair is too close.
    fn part(&mut self, first: Node, second: Node) -> Result<Pairs, String> {
        let none = || Pairs::Apart { n: [0; 3], end: 0, wide: 0 };
        if self.left == 0 {
            return Err("There is too much detail between the two parts".to_owned());
        }
        self.left -= 1;
        if self.left % 4096 == 0 && self.stop.check().is_err() {
            return Err("It was stopped".to_owned());
        }
        let ([low, high], [from, to]) = (self.a.boxes[first.at], self.b.boxes[second.at]);
        // Between the boxes, straight or on a slant.
        let between: V = std::array::from_fn(|axis| {
            if from[axis] > high[axis] { (from[axis] - high[axis]) as f64 } else { (to[axis] - low[axis]).min(0) as f64 }
        });
        let off = inner(between, between).sqrt();
        if let Some((close, ..)) = self.worst {
            if off >= close {
                return Ok(none());
            }
        } else if off >= self.gap as f64
            && let Some(found) = self.plane(first, second, between)
        {
            return Ok(found);
        }
        if first.count() == 1 && second.count() == 1 {
            return Ok(self.pair(first, second).unwrap_or_else(none));
        }
        let size = |node: Node, [low, high]: [P; 2]| if node.count() == 1 { -1 } else { (0..3).map(|axis| high[axis] - low[axis]).sum::<i64>() };
        if size(first, [low, high]) >= size(second, [from, to]) {
            let [one, other] = first.halves();
            Ok(Pairs::First(one.count(), Box::new([self.part(one, second)?, self.part(other, second)?])))
        } else {
            let [one, other] = second.halves();
            Ok(Pairs::Second(one.count(), Box::new([self.part(first, one)?, self.part(first, other)?])))
        }
    }

    /// A plane across a direction, when it leaves the gap between the two.
    fn plane(&self, first: Node, second: Node, way: V) -> Option<Pairs> {
        let most = way.iter().fold(0.0_f64, |most, x| most.max(x.abs()));
        let n = whole(way.map(|x| x / most.max(f64::MIN_POSITIVE) * LONGEST as f64));
        let end = self.a.corners(first).map(|corner| dot(n, corner)).max()?;
        let wide = self.b.corners(second).map(|corner| dot(n, corner)).min()? - end;
        (wide > 0 && i128::from(self.gap) * i128::from(self.gap) * dot(n, n) <= wide * wide).then_some(Pairs::Apart { n, end, wide })
    }

    fn pair(&mut self, first: Node, second: Node) -> Option<Pairs> {
        let corners = |tree: &Tree, node: Node| tree.mesh.corners_of(tree.mesh.faces[node.from]);
        let (one, other) = (corners(self.a, first), corners(self.b, second));
        // Close to the middle, where numbers are finest.
        let near = one[0];
        let moved = |corners: [P; 3]| corners.map(|corner| plain(std::array::from_fn(|axis| corner[axis] - near[axis])));
        let (t, u) = (moved(one), moved(other));
        let (p, q) = nearest_of(t, u);
        let off = inner(less(p, q), less(p, q)).sqrt();
        if off < self.gap as f64 {
            let spots = (spot(first.from, p, t), spot(second.from, q, u));
            if self.worst.is_none_or(|(close, ..)| off < close) && is_tight(&self.a.mesh, &self.b.mesh, self.gap, spots.0, spots.1) {
                self.worst = Some((off, spots.0, spots.1));
                return None;
            }
        }
        // Mostly straight from one to the other. Where they are parallel, across them.
        let across = |t: [V; 3]| unit(cross(less(t[1], t[0]), less(t[2], t[0])));
        let ways = [Some(less(q, p)), across(t), across(t).map(|n| n.map(|x| -x)), across(u), across(u).map(|n| n.map(|x| -x))];
        let found = ways.into_iter().flatten().find_map(|way| self.plane(first, second, way));
        self.is_open |= found.is_none() && self.worst.is_none();
        found
    }
}

/// Points right beside a corner, and the corner itself.
fn beside(corner: P, gap: i64) -> impl Iterator<Item = P> {
    let step = (gap / 4).min(4_096);
    let ways: [P; 9] = [[0; 3], [1, 1, 1], [-1, 1, -1], [1, -1, -1], [-1, -1, 1], [1, 1, -1], [-1, 1, 1], [1, -1, 1], [-1, -1, -1]];
    // Not on a slant that a model is likely to have.
    ways.into_iter().map(move |way| std::array::from_fn(|axis| corner[axis] + way[axis] * (step - step * axis as i64 / 5)))
}

/// Whether a point that is not on the skin is inside, as far as it can be told.
pub(super) fn is_inside(mesh: &Mesh, at: P) -> bool {
    beside(at, 1_024).find_map(|at| ray(mesh, at)).is_some_and(|(_, winds)| winds > 0)
}

/// A walk over the skin of `a` from places outside `b`, or a point that is within both.
fn walk(a: &Mesh, b: &Mesh, gap: i64) -> Result<Vec<Walk>, Option<P>> {
    let mut around: Vec<Vec<u32>> = vec![Vec::new(); a.corners.len()];
    for (place, face) in a.faces.iter().enumerate() {
        face.iter().for_each(|corner| around[*corner as usize].push(place as u32));
    }
    let mut known = vec![false; a.corners.len()];
    let mut steps = Vec::new();
    for (place, face) in a.faces.iter().enumerate() {
        if known[face[0] as usize] {
            continue;
        }
        let corner = a.corners[face[0] as usize];
        let seen = beside(corner, gap).find_map(|at| ray(b, at).map(|(way, winds)| (at, way, winds)));
        let (at, way, winds) = seen.ok_or(None)?;
        if winds > 0 {
            return Err(within(a, b, *face));
        }
        steps.push(Walk::Start { face: place, at, along: way });
        known[face[0] as usize] = true;
        let mut left = vec![face[0]];
        while let Some(corner) = left.pop() {
            for next in &around[corner as usize] {
                let corners = a.faces[*next as usize];
                if corners.iter().any(|corner| !known[*corner as usize]) {
                    steps.push(Walk::Go(*next as usize));
                    for corner in corners {
                        if !std::mem::replace(&mut known[corner as usize], true) {
                            left.push(corner);
                        }
                    }
                }
            }
        }
    }
    Ok(steps)
}

/// A point under a triangle of `a` that is in `b` too.
fn within(a: &Mesh, b: &Mesh, face: [u32; 3]) -> Option<P> {
    let [p, q, r] = a.corners_of(face).map(plain);
    let out = unit(cross(less(q, p), less(r, p)))?;
    let middle = [0, 1, 2].map(|axis| (p[axis] + q[axis] + r[axis]) / 3.0);
    [1e-1, 1e-2, 1e-3, 1e-4].into_iter().map(|step| whole(along(middle, out, -step * TICKS))).find(|at| [a, b].iter().all(|mesh| ray(mesh, *at).is_some_and(|(_, winds)| winds > 0)))
}

/// Check that two closed parts are at least `gap` millimetres apart everywhere.
pub(crate) fn decide(a: Mesh, b: Mesh, gap: f64, stop: &Stop, pieces: &mut usize) -> Result<Found, String> {
    *pieces += a.faces.len() + b.faces.len();
    let far = 1e-3..=4_000.0;
    if !far.contains(&gap) {
        return Err("A gap has to be between a thousandth of a millimetre and four metres".to_owned());
    }
    let ticks = (gap * TICKS).round() as i64 - GIVE;
    let (a, b) = (Tree::new(a), Tree::new(b));
    let mut search = Search { a: &a, b: &b, gap: ticks, worst: None, is_open: false, left: MOST_PAIRS, stop };
    let pairs = search.part(a.root(), b.root())?;
    if let Some((close, p, q)) = search.worst {
        // Between the two places.
        let [one, other] = [p.times(&a.mesh), q.times(&b.mesh)].map(plain);
        let at = [0, 1, 2].map(|axis| (one[axis] + other[axis]) / 2.0 / WHOLE as f64 / TICKS);
        return Ok(Found::Broken { at: at.to_vec(), by: gap - close / TICKS });
    }
    if search.is_open {
        return Ok(Found::Open);
    }
    let walks = walk(&a.mesh, &b.mesh, ticks).and_then(|over| walk(&b.mesh, &a.mesh, ticks).map(|under| (over, under)));
    match walks {
        Ok((over, under)) if keeps(&a.mesh, &b.mesh, ticks, &pairs, &over, &under) => Ok(Found::Kept),
        Err(Some(at)) => {
            let is_in = super::solid::WAYS.iter().any(|way| is_shared(&a.mesh, &b.mesh, ticks, at, *way));
            Ok(if is_in { Found::Broken { at: plain(at).map(|x| x / TICKS).to_vec(), by: gap } } else { Found::Open })
        }
        _ => Ok(Found::Open),
    }
}
