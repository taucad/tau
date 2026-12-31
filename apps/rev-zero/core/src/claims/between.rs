//! Looks for what `gap.rs` can check about two parts: planes between their triangles and a walk over the skin of each, or the
//! place where they are too close. Nothing rests on how it looks.
//!
//! Nothing here decides: what it finds is judged by the proved `gap.rs`, and what it misses is said to be open.

use super::gap::{LONGEST, Pairs, Spot, WHOLE, is_shared, is_tight, keeps};
use super::near::{Node, Tree, nearest_of, spot, walk};
use super::search::Found;
use super::space::{V, WAYS, cross, inner, less, plain, unit, whole};
use super::triangles::{Mesh, P, TICKS, dot};
use crate::kernel::Stop;

/// The corners of a kernel are rounded, so a gap may be this much too small, in ticks.
const GIVE: i64 = 8;
/// Pairs of triangles, and of groups of them, that are looked at.
const MOST_PAIRS: usize = 6_000_000;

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
        if self.a.spread[first.at] >= self.b.spread[second.at] {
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
            let is_in = WAYS.iter().any(|way| is_shared(&a.mesh, &b.mesh, ticks, at, *way));
            Ok(if is_in { Found::Broken { at: plain(at).map(|x| x / TICKS).to_vec(), by: gap } } else { Found::Open })
        }
        _ => Ok(Found::Open),
    }
}
