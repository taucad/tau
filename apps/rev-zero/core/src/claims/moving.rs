//! Looks for what `ways.rs` can check about a part that moves: planes between its triangles and those of the rest for each
//! stretch of the way, or the first place where they are too close. Nothing rests on how it looks.
//!
//! It takes a stretch, and all the places a corner passes on it, which lie among three points. Where no plane goes between
//! those and the other part, it cuts the stretch in half.
//!
//! Nothing here decides: what it finds is judged by the proved `ways.rs`, and what it misses is said to be open.

use super::gap::{LONGEST, Pairs, Spot, is_shared};
use super::near::{Node, Tree, nearest_of, spot, walk};
use super::space::{V, WAYS, along, inner, less, plain, whole};
use super::triangles::{Mesh, P, dot};
use super::ways::{Half, Leg, Turn, Way, is_between, is_bump, is_gone, is_hinge_free, is_slide_free, seen, size, slides};
use crate::kernel::Stop;

/// Pairs of triangles, and of groups of them, that are looked at on the whole way.
const MOST_PAIRS: usize = 6_000_000;
/// As many are looked at from one side before the other side is tried.
const FEW_PAIRS: usize = 400_000;
/// Groups that are larger are not looked at for a plane straight out of them.
const MOST_FACING: usize = 128;
/// A way is cut in this many places at first, for a whole turn.
const FIRST: i64 = 16;
/// A way has this many places where it can be cut. A slide has as many as it has steps.
const FINEST: i64 = 1 << 24;
/// A stretch of this share of the way is short enough to look for the place where the parts meet.
const SHORT: i64 = 1 << 10;
/// The numbers of a turn are about this large.
const FINE: f64 = ((1 << 24) - 2) as f64;

/// How a part moves, seen in ticks from a place where the middle of the turn is the middle of everything.
#[derive(Clone, Copy, Debug)]
pub(super) enum Path {
    /// About the z axis, by less than a whole turn, in radians. `back` is the other way about.
    Turn { angle: f64, back: bool },
    /// By a number of steps.
    Slide { step: P, count: i64 },
}

/// The pose, and a place on each part. `examples/doings.rs` has Lean look at them too.
#[derive(Clone, Copy, Debug)]
#[allow(dead_code)]
pub(super) struct Bump {
    pub q: Turn,
    pub e: P,
    pub spots: [Spot; 2],
}

#[derive(Clone, Debug)]
pub(super) enum Moved {
    Free,
    /// They are this close, in ticks, at this point, after this share of the way.
    Bump { at: V, close: f64, share: f64, bump: Option<Bump> },
    Open,
    /// There are too many pairs to look at.
    Many,
}

/// A turn that is no smaller than the angle, by less than a ten-millionth.
fn half(angle: f64) -> Half {
    let (sin, cos) = (angle / 2.0).sin_cos();
    [(cos * FINE).round() as i64, ((sin * FINE).round() as i64).max(1)]
}

impl Path {
    fn finest(self) -> i64 {
        match self {
            Self::Turn { .. } => FINEST,
            Self::Slide { count, .. } => count,
        }
    }

    fn stop(angle: f64, at: i64) -> Half {
        if at == 0 { [1, 0] } else { half((angle + 1.5e-7) * at as f64 / FINEST as f64) }
    }

    fn leg(self, from: i64, to: i64) -> Option<Leg> {
        match self {
            Self::Turn { angle, back } => {
                let turn = |at: i64| -> Turn {
                    let [a, b] = Self::stop(angle, at);
                    [a, 0, 0, if back { -b } else { b }]
                };
                Some(Leg { q: turn(from), r: turn(to), e: [0; 3], f: [0; 3] })
            }
            Self::Slide { step, .. } => slides(step, &[from.max(1), to]).and_then(|legs| {
                let [first, last] = legs[..] else { return None };
                Some(Leg { e: if from == 0 { [0; 3] } else { last.e }, f: last.f, ..first })
            }),
        }
    }
}

/// The part that moves, over one stretch: for each corner three points that hold all it passes, and a box around each group.
struct Swept {
    corners: Vec<[V; 3]>,
    boxes: Vec<[V; 2]>,
    /// How it is turned in the middle of the stretch.
    rows: [V; 3],
}

impl Swept {
    fn new(b: &Tree, leg: &Leg) -> Self {
        let rows = |q: Turn, r: Turn| {
            let long = size(q, r) as f64;
            [[1, 0, 0], [0, 1, 0], [0, 0, 1]].map(|axis| seen(q, r, axis).map(|x| x as f64 / long))
        };
        let ways = [(rows(leg.q, leg.q), plain(leg.e)), (rows(leg.q, leg.r), plain(leg.e)), (rows(leg.r, leg.r), plain(leg.f))];
        let corners: Vec<[V; 3]> = b
            .mesh
            .corners
            .iter()
            .map(|corner| {
                let v = plain(*corner);
                std::array::from_fn(|n| {
                    let (rows, at) = &ways[n];
                    std::array::from_fn(|axis| inner(rows[axis], v) + at[axis])
                })
            })
            .collect();
        let mut boxes = vec![[[f64::INFINITY; 3], [f64::NEG_INFINITY; 3]]; b.boxes.len()];
        fill(b, &corners, &mut boxes, b.root());
        Self { corners, boxes, rows: ways[1].0 }
    }
}

fn joined([a, b]: [V; 2], [c, d]: [V; 2]) -> [V; 2] {
    [std::array::from_fn(|axis| a[axis].min(c[axis])), std::array::from_fn(|axis| b[axis].max(d[axis]))]
}

fn fill(b: &Tree, corners: &[[V; 3]], boxes: &mut [[V; 2]], node: Node) -> [V; 2] {
    let around = if node.count() > 1 {
        let [one, other] = node.halves().map(|half| fill(b, corners, boxes, half));
        joined(one, other)
    } else {
        let points = b.mesh.faces[node.from..node.to].iter().flatten().flat_map(|corner| corners[*corner as usize]);
        points.fold([[f64::INFINITY; 3], [f64::NEG_INFINITY; 3]], |around, p| joined(around, [p, p]))
    };
    boxes[node.at] = around;
    around
}

/// The shortest way from the first points to the others, as far as they are convex.
pub(super) fn shortest(one: &[V], other: &[V]) -> V {
    let furthest = |points: &[V], way: V| {
        points.iter().copied().max_by(|a, b| inner(*a, way).total_cmp(&inner(*b, way))).unwrap_or_default()
    };
    let support = |way: V| less(furthest(other, way.map(|x| -x)), furthest(one, way));
    let mut known = vec![less(other[0], one[0])];
    let mut best = known[0];
    for _ in 0..40 {
        let long = inner(best, best);
        if long < 1e-6 {
            return [0.0; 3];
        }
        let next = support(best);
        if long - inner(next, best) <= 1e-10 * long {
            break;
        }
        known.push(next);
        let (near, kept) = smallest(&known);
        if inner(near, near) >= long {
            break;
        }
        (best, known) = (near, kept);
    }
    best
}

/// The point nearest to the middle of what up to four points hold, and those that it needs.
fn smallest(points: &[V]) -> (V, Vec<V>) {
    let mut best: Option<(f64, V, Vec<V>)> = None;
    for some in 1..1_usize << points.len() {
        let own: Vec<V> = points.iter().enumerate().filter(|(place, _)| some >> place & 1 == 1).map(|(_, p)| *p).collect();
        let Some(at) = foot(&own) else { continue };
        let long = inner(at, at);
        if best.as_ref().is_none_or(|(least, ..)| long < *least) {
            best = Some((long, at, own));
        }
    }
    best.map_or((points[0], vec![points[0]]), |(_, at, own)| (at, own))
}

/// Where the middle falls on the point, line, plane or space of these points, when that is among them.
fn foot(points: &[V]) -> Option<V> {
    let count = points.len() - 1;
    let sides: Vec<V> = points[1..].iter().map(|p| less(*p, points[0])).collect();
    // Shares of the sides, by elimination.
    let mut rows: Vec<Vec<f64>> = (0..count)
        .map(|i| (0..count).map(|j| inner(sides[i], sides[j])).chain([-inner(sides[i], points[0])]).collect())
        .collect();
    let scale = sides.iter().map(|side| inner(*side, *side)).fold(0.0, f64::max);
    for i in 0..count {
        let best = (i..count).max_by(|a, b| rows[*a][i].abs().total_cmp(&rows[*b][i].abs()))?;
        rows.swap(i, best);
        if rows[i][i].abs() <= 1e-12 * scale {
            return None;
        }
        for j in 0..count {
            if j != i {
                let by = rows[j][i] / rows[i][i];
                for k in i..=count {
                    let less = by * rows[i][k];
                    rows[j][k] -= less;
                }
            }
        }
    }
    let shares: Vec<f64> = (0..count).map(|i| rows[i][count] / rows[i][i]).collect();
    if shares.iter().any(|share| *share < 0.0) || shares.iter().sum::<f64>() > 1.0 {
        return None;
    }
    Some(sides.iter().zip(&shares).fold(points[0], |at, (side, share)| along(at, *side, *share)))
}

/// Two triangles in one pose, when they are too close there: how close, where, and that it is so for certain.
fn bump(a: &Tree, b: &Tree, gap: i64, q: Turn, e: P, [first, second]: [usize; 2]) -> Option<(f64, V, Bump)> {
    let (one, other) = (a.mesh.corners_of(a.mesh.faces[first]), b.mesh.corners_of(b.mesh.faces[second]));
    let long = size(q, q) as f64;
    let rows = [[1, 0, 0], [0, 1, 0], [0, 0, 1]].map(|axis| seen(q, q, axis).map(|x| x as f64 / long));
    let near = plain(one[0]);
    let moved = other.map(|corner| std::array::from_fn(|axis| inner(rows[axis], plain(corner)) + e[axis] as f64 - near[axis]));
    let still = one.map(|corner| less(plain(corner), near));
    let (p, r) = nearest_of(still, moved);
    let off = inner(less(p, r), less(p, r)).sqrt();
    if off >= gap as f64 {
        return None;
    }
    let spots: [Spot; 2] = [spot(first, p, still), spot(second, r, moved)];
    let at = along(near, std::array::from_fn(|axis| p[axis] + r[axis]), 0.5);
    is_bump(&a.mesh, &b.mesh, gap, q, [0; 3], e, spots[0], spots[1]).then_some((off, at, Bump { q, e, spots }))
}

struct Search<'a> {
    a: &'a Tree,
    b: &'a Tree,
    gap: i64,
    path: Path,
    /// Where the groups of both look.
    looks: [Vec<V>; 2],
    left: usize,
    stop: &'a Stop,
    /// The pair that was too close last. It is most likely to be so again.
    last: Option<(Node, Node)>,
    stops: Vec<i64>,
    planes: Vec<Pairs>,
}

/// Why there are no planes for a stretch.
enum No {
    Between(Node, Node),
    Many,
    Stopped,
}

impl Search<'_> {
    /// The planes for all pairs of two groups, over one stretch.
    fn part(&mut self, leg: &Leg, swept: &Swept, first: Node, second: Node) -> Result<Pairs, No> {
        if self.left == 0 {
            return Err(No::Many);
        }
        self.left -= 1;
        if self.left % 4096 == 0 && self.stop.check().is_err() {
            return Err(No::Stopped);
        }
        let ([low, high], [from, to]) = (self.a.boxes[first.at].map(plain), swept.boxes[second.at]);
        let between: V = std::array::from_fn(|axis| {
            if from[axis] > high[axis] { from[axis] - high[axis] } else { (to[axis] - low[axis]).min(0.0) }
        });
        let is_pair = first.count() == 1 && second.count() == 1;
        if inner(between, between).sqrt() >= self.gap as f64
            && let Some(found) = self.plane(leg, first, second, between)
        {
            return Ok(found);
        }
        if is_pair {
            return self.pair(leg, swept, first, second).ok_or(No::Between(first, second));
        }
        // Two walls that lie along each other, as with a pin in its hole, are parted straight out of either.
        if first.count() <= MOST_FACING && second.count() <= MOST_FACING {
            let out = self.looks[0][first.at];
            let into = swept.rows.map(|row| -inner(row, self.looks[1][second.at]));
            for way in [out, into] {
                if self.is_past(swept, first, second, way)
                    && let Some(found) = self.plane(leg, first, second, way)
                {
                    return Ok(found);
                }
            }
        }
        if self.a.spread[first.at] >= self.b.spread[second.at] {
            let [one, other] = first.halves();
            Ok(Pairs::First(one.count(), Box::new([self.part(leg, swept, one, second)?, self.part(leg, swept, other, second)?])))
        } else {
            let [one, other] = second.halves();
            Ok(Pairs::Second(one.count(), Box::new([self.part(leg, swept, first, one)?, self.part(leg, swept, first, other)?])))
        }
    }

    /// Whether a plane across this direction is likely to do.
    fn is_past(&self, swept: &Swept, first: Node, second: Node, way: V) -> bool {
        let least = self.gap as f64 * inner(way, way).sqrt();
        let end = self.a.corners(first).map(|corner| inner(way, plain(corner))).fold(f64::NEG_INFINITY, f64::max) + least;
        least > 0.0 && self.b.mesh.faces[second.from..second.to].iter().flatten().all(|corner| swept.corners[*corner as usize].iter().all(|p| inner(way, *p) >= end))
    }

    fn plane(&self, leg: &Leg, first: Node, second: Node, way: V) -> Option<Pairs> {
        let most = way.iter().fold(0.0_f64, |most, x| most.max(x.abs()));
        let n = whole(way.map(|x| x / most.max(f64::MIN_POSITIVE) * LONGEST as f64));
        let end = self.a.corners(first).map(|corner| dot(n, corner)).max()?;
        let wide = leg.seen(n).least([0; 3], self.b.corners(second))? - end;
        (wide > 0 && i128::from(self.gap) * i128::from(self.gap) * dot(n, n) <= wide * wide).then_some(Pairs::Apart { n, end, wide })
    }

    fn pair(&self, leg: &Leg, swept: &Swept, first: Node, second: Node) -> Option<Pairs> {
        let one = self.a.mesh.corners_of(self.a.mesh.faces[first.from]);
        let near = plain(one[0]);
        let one = one.map(|corner| less(plain(corner), near));
        let other: Vec<V> = self.b.mesh.faces[second.from].iter().flat_map(|corner| swept.corners[*corner as usize]).map(|p| less(p, near)).collect();
        let way = shortest(&one, &other);
        if inner(way, way).sqrt() < self.gap as f64 { None } else { self.plane(leg, first, second, way) }
    }

    fn stretch(&mut self, from: i64, to: i64) -> Result<Option<Moved>, String> {
        let Some(leg) = self.path.leg(from, to) else { return Err("The way is too long to be checked".to_owned()) };
        let swept = Swept::new(self.b, &leg);
        let again = self.last.filter(|(first, second)| self.pair(&leg, &swept, *first, *second).is_none());
        let found = match again {
            Some((first, second)) => Err(No::Between(first, second)),
            None => self.part(&leg, &swept, self.a.root(), self.b.root()),
        };
        let (first, second) = match found {
            Ok(planes) => {
                self.stops.push(to);
                self.planes.push(planes);
                return Ok(None);
            }
            Err(No::Many) => return Ok(Some(Moved::Many)),
            Err(No::Stopped) => return Err("It was stopped".to_owned()),
            Err(No::Between(first, second)) => (first, second),
        };
        self.last = Some((first, second));
        let finest = self.path.finest();
        let met = |search: &Self, at: i64, q: Turn, e: P| {
            bump(search.a, search.b, search.gap, q, e, [first.from, second.from]).map(|(close, place, bump)| Moved::Bump { at: place, close, share: at as f64 / finest as f64, bump: Some(bump) })
        };
        if from == 0
            && let Some(found) = met(self, from, leg.q, leg.e)
        {
            return Ok(Some(found));
        }
        if to - from <= (finest / SHORT).max(1)
            && let Some(found) = met(self, to, leg.r, leg.f)
        {
            return Ok(Some(found));
        }
        if to - from <= (finest / (SHORT * SHORT)).max(1) {
            return Ok(Some(Moved::Open));
        }
        let middle = i64::midpoint(from, to);
        match self.stretch(from, middle)? {
            None => self.stretch(middle, to),
            some => Ok(some),
        }
    }
}

/// The stops of a way and what shows that it is free between them, or what else came of it.
pub(super) fn seek(a: &Tree, b: &Tree, gap: i64, path: Path, most: usize, stop: &Stop, pieces: &mut usize) -> Result<Result<(Vec<i64>, Way), Moved>, String> {
    let mut search = Search { a, b, gap, path, looks: [a.looks(), b.looks()], left: most, stop, last: None, stops: Vec::new(), planes: Vec::new() };
    let finest = path.finest();
    let first = match path {
        Path::Turn { angle, .. } => ((angle / std::f64::consts::TAU * FIRST as f64).ceil() as i64).max(1),
        Path::Slide { .. } => 1,
    };
    let ends = |n: i64| if n == first { finest } else { finest / first * n };
    for n in 0..first {
        let found = search.stretch(ends(n), ends(n + 1));
        if n + 1 == first || !matches!(found, Ok(None)) {
            *pieces += most - search.left;
        }
        if let Some(found) = found? {
            return Ok(Err(found));
        }
    }
    let walks = walk(&a.mesh, &b.mesh, gap).and_then(|over| walk(&b.mesh, &a.mesh, gap).map(|under| (over, under)));
    Ok(match walks {
        Ok((over, under)) => Ok((search.stops, Way { planes: search.planes, over, under })),
        Err(at) => {
            let shared = at.filter(|at| WAYS.iter().any(|way| is_shared(&a.mesh, &b.mesh, gap, *at, *way)));
            Err(shared.map_or(Moved::Open, |at| Moved::Bump { at: plain(at), close: 0.0, share: 0.0, bump: None }))
        }
    })
}

/// Check that `b` keeps `gap` ticks from `a` on its whole way.
pub(super) fn decide(a: &Tree, b: &Tree, gap: i64, path: Path, stop: &Stop, pieces: &mut usize) -> Result<Moved, String> {
    let Path::Turn { angle, .. } = path else { return tried(a, b, gap, path, MOST_PAIRS, stop, pieces) };
    // Long triangles that sweep past a thin pin need many short stretches, and the pin that sweeps past them few.
    for most in [FEW_PAIRS, MOST_PAIRS] {
        for back in [false, true] {
            let [still, moving] = if back { [b, a] } else { [a, b] };
            match tried(still, moving, gap, Path::Turn { angle, back }, most, stop, pieces)? {
                Moved::Many => {}
                Moved::Bump { bump: Some(found), share, .. } if back => return Ok(seen_from(a, b, gap, &found, share).unwrap_or(Moved::Open)),
                found => return Ok(found),
            }
        }
    }
    Ok(Moved::Many)
}

/// What was found where `a` turns back past `b`, as it is where `b` turns.
fn seen_from(a: &Tree, b: &Tree, gap: i64, found: &Bump, share: f64) -> Option<Moved> {
    let ([c, _, _, s], [second, first]) = (found.q, found.spots);
    let (close, at, bump) = bump(a, b, gap, [c, 0, 0, -s], found.e, [first.face, second.face])?;
    Some(Moved::Bump { at, close, share, bump: Some(bump) })
}

/// The same from one side, with so many pairs at most.
fn tried(a: &Tree, b: &Tree, gap: i64, path: Path, most: usize, stop: &Stop, pieces: &mut usize) -> Result<Moved, String> {
    let (stops, way) = match seek(a, b, gap, path, most, stop, pieces)? {
        Ok(found) => found,
        // Lean proves that the way is not free only for a pose that is on it.
        Err(Moved::Bump { bump: Some(Bump { q, .. }), .. })
            if matches!(path, Path::Turn { angle, back } if !is_between([q[0], if back { -q[3] } else { q[3] }], Path::stop(angle, FINEST))) =>
        {
            return Ok(Moved::Open);
        }
        Err(moved) => return Ok(moved),
    };
    let is_free = match path {
        // `hinge_other` in Lean says why it is as good to turn the other part back.
        Path::Turn { angle, back } => is_hinge_free(&a.mesh, &b.mesh, gap, [0, 0, if back { -1 } else { 1 }], [0; 3], &halves(angle, &stops), &way),
        Path::Slide { step, .. } => is_slide_free(&a.mesh, &b.mesh, gap, step, &stops, &way),
    };
    Ok(if is_free { Moved::Free } else { Moved::Open })
}

/// The half angles at the stops of a turn.
pub(super) fn halves(angle: f64, stops: &[i64]) -> Vec<Half> {
    stops.iter().map(|at| Path::stop(angle, *at)).collect()
}

/// Steps along `step` after which all of `b` is beyond all of `a`, and going on does not lead back. `None` when that is too far.
pub(super) fn gone_after(a: &Mesh, b: &Mesh, gap: i64, step: P) -> Option<i64> {
    let far = |mesh: &Mesh, is_end: bool| {
        let all = mesh.faces.iter().flat_map(|face| mesh.corners_of(*face)).map(|corner| dot(step, corner));
        if is_end { all.max() } else { all.min() }
    };
    let long = dot(step, step);
    let least = ((long as f64).sqrt() * gap as f64 * 1.01) as i128 + 2;
    let (end, from) = (far(a, true)?, far(b, false)?);
    let count = i64::try_from((end + least - from).max(0) / long + 1).ok()?;
    let at = [0, 1, 2].map(|axis| step[axis].checked_mul(count));
    let [Some(x), Some(y), Some(z)] = at else { return None };
    let wide = from + dot(step, [x, y, z]) - end;
    is_gone(a, b, gap, [x, y, z], step, step, end, wide).then_some(count)
}

