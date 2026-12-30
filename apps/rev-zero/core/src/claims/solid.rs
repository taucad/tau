//! Claims about a model that is triangles, as it stands. Looks for what `triangles.rs` can check: a plane between the region
//! and each triangle, or a point where the claim is false. Nothing rests on how it looks.
//!
//! Nothing here decides: what it finds is judged by the proved `triangles.rs`, and what it misses is said to be open.

use std::collections::{HashMap, HashSet};

use super::reads::{self, Reads, Tri};
use super::search::Found;
use super::triangles::{Evidence, FAR, Mesh, P, TICKS, Zone, shows};
use super::{ClaimKind, ClaimRegion};
use crate::kernel::Stop;

/// Points of a model are welded and written to about a millionth of a millimetre. A region gives way by this many ticks, so that
/// what touches may touch.
const GIVE: i64 = 4;
/// Triangles in the way that are looked at for the worst place.
const MOST_IN_THE_WAY: usize = 4_000;
/// Places that are tried for a counterexample.
const MOST_PLACES: usize = 32;
/// Points on the ring in a wall. A wall that needs more is thinner than anyone makes.
const MOST_ON_RING: usize = 720;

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

/// A region in ticks, and the hole in it.
#[derive(Clone, Copy)]
struct Room {
    zone: Zone,
    hole: Option<i64>,
}

impl Room {
    fn new(region: &ClaimRegion, n: &[f64], grows: i64) -> Result<Self, String> {
        let far = "It is too far from the middle to be checked".to_owned();
        if n.iter().any(|x| !x.is_finite() || (x * TICKS).abs() >= FAR as f64) {
            return Err(far);
        }
        let n: Vec<i64> = n.iter().map(|x| (x * TICKS).round() as i64).collect();
        let nothing = || Err("The region holds nothing: an end is not above its beginning, or a diameter is not above zero".to_owned());
        let rod = |hole: Option<i64>| {
            let ends: Vec<usize> = (0..3).filter(|axis| n[*axis] != n[axis + 3]).collect();
            let [axis] = ends[..] else {
                return Err("The two ends must differ along exactly one of x, y and z".to_owned());
            };
            let (mut round, mut lo, mut hi) = ([true; 3], [n[0], n[1], n[2]], [n[3], n[4], n[5]]);
            (round[axis], lo[axis], hi[axis]) = (false, n[axis].min(n[axis + 3]) - grows, n[axis].max(n[axis + 3]) + grows);
            Ok(Self { zone: Zone { round, lo, hi, r: n[6] + grows }, hole: hole.map(|hole| hole - grows) })
        };
        let room = match region {
            ClaimRegion::Box { .. } => {
                let (lo, hi) = ([n[0], n[1], n[2]].map(|x| x - grows), [n[3], n[4], n[5]].map(|x| x + grows));
                Self { zone: Zone { round: [false; 3], lo, hi, r: 0 }, hole: None }
            }
            ClaimRegion::Rod { .. } => rod(None)?,
            ClaimRegion::Tube { .. } => rod(Some(n[7]))?,
            ClaimRegion::Ball { .. } => {
                let middle = [n[0], n[1], n[2]];
                Self { zone: Zone { round: [true; 3], lo: middle, hi: middle, r: n[3] + grows }, hole: None }
            }
            ClaimRegion::Parts { .. } | ClaimRegion::Volume { .. } | ClaimRegion::Surface { .. } => return nothing(),
        };
        let Zone { round, lo, hi, r } = room.zone;
        let is_empty = (0..3).any(|axis| !round[axis] && hi[axis] - lo[axis] < 2) || (round.contains(&true) && r < 2);
        if round.contains(&true) && r >= FAR / 2 {
            return Err(far);
        }
        if is_empty || room.hole.is_some_and(|hole| hole < 0 || hole + 2 > r) { nothing() } else { Ok(room) }
    }

    fn holds(&self, p: P) -> bool {
        self.zone.holds(p) && self.hole.is_none_or(|hole| !self.zone.is_in_hole(hole, [p; 3]))
    }

    /// How far within it the point is, or below zero how far outside.
    fn depth(&self, p: V) -> f64 {
        let Zone { round, lo, hi, r } = self.zone;
        let straight = (0..3).filter(|axis| !round[*axis]).map(|axis| (p[axis] - lo[axis] as f64).min(hi[axis] as f64 - p[axis]));
        let depth = straight.fold(f64::INFINITY, f64::min);
        if !round.contains(&true) {
            return depth;
        }
        let off = (0..3).filter(|axis| round[*axis]).map(|axis| (p[axis] - lo[axis] as f64).powi(2)).sum::<f64>().sqrt();
        depth.min(r as f64 - off).min(self.hole.map_or(f64::INFINITY, |hole| off - hole as f64))
    }

    /// The nearest point of it, with its hole filled.
    fn nearest(&self, p: V) -> V {
        let Zone { round, lo, hi, r } = self.zone;
        let off = (0..3).filter(|axis| round[*axis]).map(|axis| (p[axis] - lo[axis] as f64).powi(2)).sum::<f64>().sqrt();
        let share = if off > r as f64 { r as f64 / off } else { 1.0 };
        std::array::from_fn(|axis| {
            let (low, high) = (lo[axis] as f64, hi[axis] as f64);
            if round[axis] { low + (p[axis] - low) * share } else { p[axis].clamp(low, high) }
        })
    }

    /// The middle of it that is nearest to a point: on the axis of a rod, at that height.
    fn middle(&self, p: V) -> V {
        let Zone { round, lo, hi, .. } = self.zone;
        let is_rod = round.iter().filter(|round| **round).count() == 2;
        std::array::from_fn(|axis| match (round[axis], is_rod) {
            (true, _) => lo[axis] as f64,
            (false, true) => p[axis],
            (false, false) => (lo[axis] + hi[axis]) as f64 / 2.0,
        })
    }

    /// The point of a triangle that is nearest to the middle, or to the axis of a rod within its length.
    fn closest(&self, corners: [V; 3]) -> V {
        let Zone { round, lo, hi, .. } = self.zone;
        if round.iter().filter(|round| **round).count() != 2 {
            return nearest(self.middle(corners[0]), corners);
        }
        // Along the axis does not count, so both are flat for a moment.
        let axis = round.iter().position(|round| !round).unwrap_or(2);
        let height = (lo[axis] + hi[axis]) as f64 / 2.0;
        let mut best = (f64::INFINITY, corners[0]);
        for (from, to) in [(0, 1), (1, 2), (2, 0)] {
            let (from, way) = (corners[from], less(corners[to], corners[from]));
            let (mut flat, mut out) = (way, less(self.middle(from), from));
            (flat[axis], out[axis]) = (0.0, 0.0);
            let share = (inner(flat, out) / inner(flat, flat).max(f64::MIN_POSITIVE)).clamp(0.0, 1.0);
            let share = if inner(flat, flat) < 1.0 { ((height - from[axis]) / way[axis]).clamp(0.0, 1.0) } else { share };
            let p = along(from, way, if share.is_finite() { share } else { 0.0 });
            let off = less(p, self.middle(p));
            if inner(off, off) < best.0 {
                best = (inner(off, off), p);
            }
        }
        best.1
    }

    /// A plane that parts it from a triangle, or a point that both seem to have.
    fn plane(&self, corners: [P; 3]) -> Result<P, V> {
        if self.hole.is_some_and(|hole| self.zone.is_in_hole(hole, corners)) {
            return Ok([0; 3]);
        }
        let good = |n: P| self.zone.is_parted(n, corners).then_some(n);
        let scaled = |n: V| {
            let most = n.iter().fold(0.0_f64, |most, x| most.max(x.abs()));
            whole(n.map(|x| x / most.max(f64::MIN_POSITIVE) * f64::from(1 << 26)))
        };
        for axis in 0..3 {
            for way in [1, -1] {
                let mut n = [0; 3];
                n[axis] = way;
                if let Some(n) = good(n) {
                    return Ok(n);
                }
            }
        }
        let [a, b, c] = corners.map(plain);
        if let Some(n) = unit(cross(less(b, a), less(c, a))) {
            for n in [n, n.map(|x| -x)] {
                if let Some(n) = good(scaled(n)) {
                    return Ok(n);
                }
            }
        }
        // Straight at the triangle from the middle, or from the axis.
        if let Some(n) = good(scaled(less(self.closest([a, b, c]), self.middle(self.closest([a, b, c]))))) {
            return Ok(n);
        }
        // An edge of the triangle against an edge of a box.
        for edge in [less(b, a), less(c, b), less(a, c)] {
            for axis in (0..3).filter(|axis| !self.zone.round[*axis]) {
                let mut side = [0.0; 3];
                side[axis] = 1.0;
                let n = cross(edge, side);
                for n in [n, n.map(|x| -x)] {
                    if let Some(n) = good(scaled(n)) {
                        return Ok(n);
                    }
                }
            }
        }
        let mut on = [0, 1, 2].map(|axis| (a[axis] + b[axis] + c[axis]) / 3.0);
        for turn in 0..400 {
            let from = self.nearest(on);
            on = nearest(from, [a, b, c]);
            let way = less(on, from);
            if inner(way, way) < 1.0 {
                break;
            }
            if (turn < 4 || turn % 16 == 0)
                && let Some(n) = good(scaled(way))
            {
                return Ok(n);
            }
        }
        Err(on)
    }

    /// The point of a triangle that is about the deepest in it, starting from one.
    fn deepest(&self, mut p: V, corners: [V; 3]) -> V {
        let mut depth = self.depth(p);
        let mut share = 0.5;
        while share > 1e-3 {
            let better = corners.iter().map(|corner| along(p, less(*corner, p), share)).map(|p| (self.depth(p), p)).max_by(|a, b| a.0.total_cmp(&b.0));
            match better {
                Some((more, next)) if more > depth => (depth, p) = (more, next),
                _ => share /= 2.0,
            }
        }
        p
    }

    /// All that a claim about it reads of the mesh. `None` when no point in it has a ray that can be counted, when its wall is
    /// too thin, or when nobody wants to know any more.
    fn reads(&self, mesh: &Mesh, stop: &Stop) -> Option<Reads> {
        let points = match self.hole {
            None => self.samples(),
            Some(hole) => {
                let (points, half) = self.ring(hole)?;
                if !reads::goes_round(&self.zone, hole, &points, half) {
                    return None;
                }
                points[..1].to_vec()
            }
        };
        let (at, (way, _)) = points.into_iter().find_map(|p| Some((p, ray(mesh, p)?)))?;
        let mut looked = 0;
        let plane = |corners| {
            looked += 1;
            // What is left in for want of time only makes the name another one, and the caller asks again whether to go on.
            if looked % 4096 == 0 && stop.check().is_err() { [0; 3] } else { self.plane(corners).unwrap_or([0; 3]) }
        };
        reads::reads(mesh, &self.zone, self.hole, at, way, plane)
    }

    /// Points well inside.
    fn samples(&self) -> Vec<P> {
        let Zone { round, lo, hi, r } = self.zone;
        let across = self.hole.map_or(0.0, |hole| (hole + r) as f64 / 2.0);
        let shares: [(f64, f64); 5] = [(0.5, 0.0), (0.27, 1.9), (0.81, 3.7), (0.13, 5.1), (0.66, 0.9)];
        let turning = |index: usize, angle: f64, out: f64| out * if index == 0 { angle.cos() } else { angle.sin() };
        shares
            .iter()
            .map(|(share, angle)| {
                let mut turned = 0;
                let out = if self.hole.is_some() { across } else { r as f64 * (share - 0.5).abs() };
                whole(std::array::from_fn(|axis| {
                    if round[axis] {
                        turned += 1;
                        lo[axis] as f64 + if turned > 2 { 0.0 } else { turning(turned - 1, *angle, out) }
                    } else {
                        lo[axis] as f64 + (hi[axis] - lo[axis]) as f64 * share
                    }
                }))
            })
            .filter(|p| self.holds(*p))
            .collect()
    }

    /// Points in the wall, close enough together that the line from one to the next keeps out of the hole.
    fn ring(&self, hole: i64) -> Option<(Vec<P>, usize)> {
        let Zone { round, lo, hi, r } = self.zone;
        let axis = round.iter().position(|round| !round)?;
        let out = hole as f64 + (r - hole) as f64 * 0.75;
        let count = (8..=MOST_ON_RING).step_by(4).find(|count| out * (std::f64::consts::PI / *count as f64).cos() > hole as f64 * (1.0 + 1e-6) + 2.0)?;
        let points = (0..=count).map(|place| {
            // The first, the last and the middle one stand on the axis exactly.
            let (sin, cos) = match place {
                0 => (0.0, 1.0),
                _ if place == count => (0.0, 1.0),
                _ if place * 2 == count => (0.0, -1.0),
                _ => (std::f64::consts::TAU * place as f64 / count as f64).sin_cos(),
            };
            let mut p = [0; 3];
            p[axis] = lo[axis] + (hi[axis] - lo[axis]) / 2;
            p[(axis + 1) % 3] = lo[(axis + 1) % 3] + (out * cos).round() as i64;
            p[(axis + 2) % 3] = lo[(axis + 2) % 3] + (out * sin).round() as i64;
            p
        });
        Some((points.collect(), count / 2))
    }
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

/// Check a claim about a closed mesh. `numbers` is what the region's numbers come to.
pub(crate) fn decide(mesh: &Mesh, kind: ClaimKind, region: &ClaimRegion, numbers: &[f64], stop: &Stop, pieces: &mut usize) -> Result<Found, String> {
    *pieces += mesh.faces.len();
    if kind == ClaimKind::Within {
        let room = Room::new(region, numbers, GIVE)?;
        let corners = mesh.faces.iter().flat_map(|face| mesh.corners_of(*face));
        let worst = corners.filter(|corner| !room.zone.has(*corner)).map(|corner| (Room { hole: None, ..room }.depth(plain(corner)), corner));
        if let Some((depth, at)) = worst.min_by(|a, b| a.0.total_cmp(&b.0)) {
            return Ok(Found::Broken { at: plain(at).map(|x| x / TICKS).to_vec(), by: -depth / TICKS });
        }
        let Some((core, numbers)) = core_of(region, numbers) else { return Ok(Found::Kept) };
        return decide(mesh, ClaimKind::Free, &core, &numbers, stop, pieces);
    }
    let room = Room::new(region, numbers, -GIVE)?;
    let is_full = kind == ClaimKind::Solid;
    let shown = |at: P, by: f64| Found::Broken { at: plain(at).map(|x| x / TICKS).to_vec(), by: by.max(1.0) / TICKS };
    let mut in_the_way = Vec::new();
    let mut planes = Vec::with_capacity(mesh.faces.len());
    for (index, face) in mesh.faces.iter().enumerate() {
        if index % 4096 == 0 && stop.check().is_err() {
            return Err("It was stopped".to_owned());
        }
        let corners = mesh.corners_of(*face);
        match room.plane(corners) {
            Ok(plane) => planes.push(plane),
            Err(meeting) => {
                planes.push([0; 3]);
                if in_the_way.len() < MOST_IN_THE_WAY {
                    in_the_way.push((corners, meeting));
                }
            }
        }
    }
    let widest = (0..3).map(|axis| if room.zone.round[axis] { room.zone.r } else { (room.zone.hi[axis] - room.zone.lo[axis]) / 2 }).min();
    let widest = widest.unwrap_or(1) as f64;
    if in_the_way.is_empty() {
        let (points, half) = match room.hole {
            None => (room.samples(), 0),
            Some(hole) => room.ring(hole).ok_or("The wall is too thin to be checked")?,
        };
        let mut rays = Vec::new();
        for p in points {
            let Some((way, winds)) = ray(mesh, p) else { continue };
            if (winds > 0) != is_full {
                // No triangle is near, so what is true of the point is true of a little room about it.
                return Ok(if is_false(mesh, &room, is_full, p, 64) { shown(p, widest) } else { Found::Open });
            }
            rays.push((p, way));
            if room.hole.is_none() {
                break;
            }
        }
        let evidence = Evidence { planes, rays, half };
        return Ok(if shows(mesh, &room.zone, room.hole, is_full, &evidence) { Found::Kept } else { Found::Open });
    }
    // The places where the skin is deepest in the region, and a step off the skin to the wrong side.
    let mut places: Vec<(f64, V, V)> = Vec::new();
    for (corners, meeting) in &in_the_way {
        let [a, b, c] = corners.map(plain);
        let Some(out) = unit(cross(less(b, a), less(c, a))) else { continue };
        let middle = [0, 1, 2].map(|axis| (a[axis] + b[axis] + c[axis]) / 3.0);
        let near = room.deepest(room.closest([a, b, c]), [a, b, c]);
        for p in [a, b, c, room.deepest(*meeting, [a, b, c]), near] {
            // Off the corner a little, so that it is this triangle that is stepped off.
            let p = along(p, less(middle, p), 1e-3);
            places.push((room.depth(p), p, out));
        }
    }
    places.retain(|(depth, ..)| *depth > 0.5);
    places.sort_by(|a, b| b.0.total_cmp(&a.0));
    places.dedup_by(|a, b| inner(less(a.1, b.1), less(a.1, b.1)) < 1e4 && a.2 == b.2);
    // One place on each flat side comes first. Where two parts lie against each other many places are the same mistake.
    let mut sides = HashSet::new();
    let (first, more): (Vec<_>, Vec<_>) = places.into_iter().partition(|(_, p, out)| {
        sides.insert((out.map(|x| (x * 1e4).round() as i64), (inner(*p, *out) / (0.01 * TICKS)).round() as i64))
    });
    let places = [first, more].concat();
    for (depth, p, out) in places.iter().take(MOST_PLACES) {
        for step in [depth / 2.0, depth / 16.0, 1e-3 * TICKS, 1e-4 * TICKS, 32.0] {
            let at = whole(along(*p, *out, if is_full { step } else { -step }));
            if step > 1.0 && step <= *depth && room.holds(at) && is_false(mesh, &room, is_full, at, ((step / 4.0) as i64).max(4)) {
                return Ok(shown(at, *depth));
            }
        }
    }
    for p in room.samples() {
        if is_false(mesh, &room, is_full, p, 64) {
            return Ok(shown(p, places.first().map_or(1.0, |place| place.0)));
        }
    }
    Ok(Found::Open)
}

/// Everything that the answer to a claim depends on. If it is the same for two models, so is what is true of the claim.
#[derive(Hash)]
pub(crate) enum Read {
    Region { is_full: bool, reads: Reads },
    Within { zone: Zone, outside: Vec<Tri>, core: Option<Reads> },
    /// Six times it, and the limits.
    Volume { least: i128, most: i128, is: i128 },
    /// Two parts as they stand.
    Gap { gap: u64, parts: [Vec<Tri>; 2] },
    /// A region that nothing smaller was found for.
    Whole { kind: ClaimKind, numbers: Vec<u64>, faces: Vec<Tri> },
}

/// What [`decide`] reads for the claim. It fails for the reasons that `decide` gives without a look at the mesh.
pub(crate) fn read_by(mesh: &Mesh, kind: ClaimKind, region: &ClaimRegion, numbers: &[f64], stop: &Stop) -> Result<Read, String> {
    let whole = || Read::Whole { kind, numbers: numbers.iter().map(|x| x.to_bits()).collect(), faces: reads::all(mesh) };
    if kind != ClaimKind::Within {
        let reads = Room::new(region, numbers, -GIVE)?.reads(mesh, stop);
        return Ok(reads.map_or_else(whole, |reads| Read::Region { is_full: kind == ClaimKind::Solid, reads }));
    }
    let Room { zone, .. } = Room::new(region, numbers, GIVE)?;
    let core = match core_of(region, numbers) {
        None => None,
        Some((core, numbers)) => match Room::new(&core, &numbers, -GIVE)?.reads(mesh, stop) {
            Some(reads) => Some(reads),
            None => return Ok(whole()),
        },
    };
    Ok(Read::Within { zone, outside: reads::outside(mesh, &zone), core })
}

/// None outside a tube is none outside the rod and none in the hole. This is the hole.
fn core_of(region: &ClaimRegion, numbers: &[f64]) -> Option<(ClaimRegion, Vec<f64>)> {
    let ClaimRegion::Tube { from, to, hole, .. } = region else { return None };
    let core = ClaimRegion::Rod { from: from.clone(), to: to.clone(), diameter: hole.clone() };
    Some((core, numbers[..6].iter().chain(&numbers[7..]).copied().collect()))
}

/// Two volumes in cubic millimetres as [`Mesh::weighs`] takes them.
pub(crate) fn limits([least, most]: [f64; 2]) -> Result<[i128; 2], String> {
    if !(0.0..=1e12).contains(&least) || !(least..=1e12).contains(&most) {
        return Err("The least and the most have to be volumes, the least first".to_owned());
    }
    Ok([(least * SIX).floor() as i128, (most * SIX).ceil() as i128])
}

/// Sixths of a cubic tick in a cubic millimetre.
const SIX: f64 = 6.0 * TICKS * TICKS * TICKS;

/// Check that a closed mesh has a volume between the two, in cubic millimetres.
pub(crate) fn weigh(mesh: &Mesh, [least, most]: [f64; 2]) -> Result<Found, String> {
    let [low, high] = limits([least, most])?;
    if mesh.weighs(low, high) {
        return Ok(Found::Kept);
    }
    let volume = mesh.volume6() as f64 / SIX;
    Ok(Found::Broken { at: Vec::new(), by: if volume < least { volume - least } else { volume - most } })
}

/// Whether the claim is shown to be false at the point: it is material, or it is in a little room that is free.
fn is_false(mesh: &Mesh, room: &Room, is_full: bool, at: P, side: i64) -> bool {
    if !room.holds(at) {
        return false;
    }
    let Some((way, winds)) = ray(mesh, at) else { return false };
    if !is_full {
        return winds > 0;
    }
    if winds > 0 {
        return false;
    }
    let zone = Zone { round: [false; 3], lo: at.map(|x| x - side), hi: at.map(|x| x + side), r: 0 };
    let small = Room { zone, hole: None };
    let planes: Option<Vec<P>> = mesh.faces.iter().map(|face| small.plane(mesh.corners_of(*face)).ok()).collect();
    planes.is_some_and(|planes| shows(mesh, &zone, None, false, &Evidence { planes, rays: vec![(at, way)], half: 0 }))
}

/// The triangles in ticks, or why nothing can be said of them.
pub(crate) fn read(verts: &[V], tris: &[[u32; 3]]) -> Result<Mesh, String> {
    if tris.is_empty() {
        return Err("There is nothing in the model".to_owned());
    }
    if verts.iter().flatten().any(|x| !x.is_finite() || (x * TICKS).abs() >= FAR as f64) {
        return Err("The model is too large to be checked".to_owned());
    }
    // Corners in the same place are one corner. A triangle that then has one twice is a line with two sides, and each is the
    // other's opposite.
    let (mut corners, mut known) = (Vec::with_capacity(verts.len()), HashMap::with_capacity(verts.len()));
    let place: Vec<u32> = verts
        .iter()
        .map(|v| {
            let corner = whole(v.map(|x| x * TICKS));
            *known.entry(corner).or_insert_with(|| {
                corners.push(corner);
                corners.len() as u32 - 1
            })
        })
        .collect();
    let faces = tris
        .iter()
        .filter_map(|tri| {
            let [a, b, c] = tri.map(|corner| place.get(corner as usize).copied());
            Some([a?, b?, c?])
        })
        .filter(|[a, b, c]| a != b && b != c && c != a);
    let mesh = Mesh { faces: faces.collect(), corners };
    if mesh.is_closed() { Ok(mesh) } else { Err("The model's surface is not closed, so it has no inside".to_owned()) }
}
