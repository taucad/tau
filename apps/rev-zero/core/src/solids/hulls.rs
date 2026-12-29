//! Splits a shape into convex pieces, because that is the only kind of body the solver lets collide.
//!
//! The box around the shape is cut by planes. The hull of what is in one cell holds all of the shape there, so all hulls
//! together leave nothing out, whatever the cuts are. A hull that reaches further from the shape than is allowed is cut
//! again, and neighbours whose common hull still does not are joined.

use std::collections::{BinaryHeap, HashSet};

use manifold_rust::linalg::Vec3;
use manifold_rust::manifold::Manifold;
use openrscad_geom::Mesh;

use super::rules::{Verdict, judge};
use super::space::{P, Plane, add, bounds, cross, distance, dot, length, mix, scale, sub, unit};
use super::surface::{Face, LEVEL, Surface};
use super::{Shape, Unfit};
use crate::kernel::Stop;

/// Closer than this to a cut is on it, in millimetres.
const ON: f64 = 1e-6;
/// Pieces thinner than this are left out, because the solver refuses them.
const THIN: f64 = 1e-3;
/// How far inside a hull it is looked at from, in millimetres.
const INWARDS: f64 = 1e-4;
/// A cut along a side is taken when the hulls hold less than this share of what they did.
const FREES: f64 = 0.95;
const AXES: [P; 3] = [[1.0, 0.0, 0.0], [0.0, 1.0, 0.0], [0.0, 0.0, 1.0]];
/// Pieces that are cut at once.
const CUTS: usize = 8;
/// Pairs of pieces that are tried at once.
const BATCH: usize = 16;
/// The shortest distance that can be asked for.
pub const FINEST: f64 = 0.01;

/// A convex body.
#[derive(Clone, Debug, PartialEq)]
pub struct Hull {
    pub points: Vec<P>,
    /// Anticlockwise from outside.
    pub triangles: Vec<[u32; 3]>,
}

#[derive(Clone, Debug, PartialEq)]
pub struct Hulls {
    pub pieces: Vec<Hull>,
    /// No point of any piece is further from the shape than this, in millimetres. It is what was asked for, unless
    /// that took more pieces than allowed.
    pub within: f64,
}

/// Convex bodies that hold all of `shape` and nothing further from it than `within`. With more than `most` of them,
/// they fit less closely, and the answer says how closely.
pub fn hulls(shape: &Shape, within: f64, most: usize, stop: &Stop) -> Result<Hulls, Unfit> {
    shape.check()?;
    let surface = Surface::new(&shape.points, &shape.triangles);
    let within = if within.is_finite() { within.max(FINEST) } else { FINEST };
    let most = most.max(1);
    let mut is_close = true;
    // The pieces are joined afterwards, and a cut makes more of them than it needs.
    let budget = most.saturating_mul(8).max(64);
    let mut done: Vec<Mesh> = Vec::new();
    let mut waiting: Vec<(Piece, Stray)> = Vec::new();
    let mut new: Vec<Piece> = Piece::whole(shape, &surface).into_iter().collect();
    loop {
        stop.check()?;
        let strays = in_parallel(&new, |piece| strays(&piece.hull, &surface, within, Care::ToCut));
        for (piece, stray) in new.into_iter().zip(strays) {
            match stray {
                None => done.push(piece.hull),
                Some(stray) => waiting.push((piece, stray)),
            }
        }
        // The worst first, so that what is left when there are enough is as good as it can be.
        waiting.sort_by(|a, b| a.1.at_most.total_cmp(&b.1.at_most));
        if waiting.is_empty() {
            break;
        }
        if done.len() + waiting.len() >= budget {
            is_close = false;
            done.extend(waiting.into_iter().map(|(piece, _)| piece.hull));
            break;
        }
        let worst = waiting.split_off(waiting.len().saturating_sub(CUTS));
        new = in_parallel(&worst, |(piece, stray)| piece.cut(stray, &surface)).into_iter().flatten().collect();
    }
    let mut pieces = if is_close { join(done, &surface, Until::Beyond(within), stop)? } else { done };
    let mut allowed = within;
    if pieces.len() > most || !is_close {
        // It takes more than are allowed, so what is left is to join those that fill the least, and to say how far off it is.
        for gap in [within, f64::INFINITY] {
            pieces = join(pieces, &surface, Until::Few(most, gap), stop)?;
        }
        stop.check()?;
        let strays = in_parallel(&pieces, |hull| strays(hull, &surface, within, Care::ToCut));
        allowed = strays.into_iter().flatten().fold(within, |allowed, stray| allowed.max(stray.at_most));
    }
    if pieces.is_empty() {
        return Err(Unfit::Flat);
    }
    let pieces = pieces.into_iter().map(|hull| Hull { points: hull.verts, triangles: hull.tris }).collect();
    Ok(Hulls { pieces, within: allowed })
}

/// What a hull holds that is too far from the shape.
struct Stray {
    at: P,
    /// No point of the hull is further away.
    at_most: f64,
}

fn nanometres(length: f64) -> i64 {
    (length * 1e6).round() as i64
}

/// The part of a hull that is in one box, looked at from a point of the hull in or near that box.
struct Part {
    middle: P,
    half: P,
    from: P,
    /// How far that point is from the shape, below zero inside it.
    out: f64,
    /// How much further any other point of the part can be.
    reach: f64,
}

impl Part {
    fn at_most(&self) -> f64 {
        self.out + self.reach
    }

    fn halves(&self, axis: usize) -> [(P, P); 2] {
        let mut half = self.half;
        half[axis] /= 2.0;
        [-1.0, 1.0].map(|way| {
            let mut middle = self.middle;
            middle[axis] += way * half[axis];
            (middle, half)
        })
    }
}

impl PartialEq for Part {
    fn eq(&self, other: &Self) -> bool {
        self.cmp(other).is_eq()
    }
}
impl Eq for Part {}
impl PartialOrd for Part {
    fn partial_cmp(&self, other: &Self) -> Option<std::cmp::Ordering> {
        Some(self.cmp(other))
    }
}
impl Ord for Part {
    fn cmp(&self, other: &Self) -> std::cmp::Ordering {
        self.at_most().total_cmp(&other.at_most())
    }
}

/// The place of a hull that is about the furthest from the shape, if any is further than `most`.
///
/// The box around the hull is halved until every part of it is settled, always across the side that settles the most: a
/// long straight wall takes a few long boxes.
/// A hull that takes too many looks counts as too far off: it is safe to cut it, or not to join it.
fn strays(hull: &Mesh, surface: &Surface, most: f64, care: Care) -> Option<Stray> {
    let (mut looks, mut patience) = match care {
        Care::ToCut => (20_000, 200),
        Care::ToJoin => (8_000, 0),
    };
    let mut search = Search {
        planes: planes(hull),
        hull,
        surface,
        // What rounding hides is taken off beforehand.
        most: most - 2.0 * INWARDS,
        rises: vec![f64::NAN; surface.faces().len()],
        furthest: None,
    };
    let (low, high) = bounds(&hull.verts);
    let mut parts = BinaryHeap::new();
    parts.extend(search.look(mix(low, high, 0.5), scale(sub(high, low), 0.5), None));
    while let Some(part) = parts.pop() {
        // About where the furthest is, is enough to cut there.
        if let Some((out, at)) = search.furthest {
            if patience == 0 || part.at_most() <= out.max(most) * 1.1 {
                return Some(Stray { at, at_most: part.at_most().max(most) });
            }
            patience -= 1;
        }
        if looks == 0 {
            return Some(Stray { at: part.from, at_most: part.at_most().max(most) });
        }
        looks -= 1;
        let mut best: Option<((usize, f64), Vec<Part>)> = None;
        let mut axes = [0, 1, 2];
        axes.sort_by(|a, b| part.half[*b].total_cmp(&part.half[*a]));
        for axis in axes {
            // One that is much shorter than the others is halved later.
            if part.half[axis] < 0.02 * part.half[axes[0]] {
                continue;
            }
            let halves: Vec<Part> =
                part.halves(axis).into_iter().filter_map(|(middle, half)| search.look(middle, half, Some(&part))).collect();
            let worst = halves.iter().map(Part::at_most).fold(0.0, f64::max);
            // Of equals the longest, or it would never end.
            if best.as_ref().is_none_or(|((count, before), _)| (halves.len(), worst) < (*count, before * 0.95)) {
                best = Some(((halves.len(), worst), halves));
            }
            if best.as_ref().is_some_and(|((count, _), _)| *count == 0) {
                break;
            }
        }
        parts.extend(best.into_iter().flat_map(|(_, halves)| halves));
    }
    // The last parts were all settled, so what was found is the furthest.
    search.furthest.map(|(out, at)| Stray { at, at_most: out.max(most) * 1.1 })
}

/// What a check of a hull is for.
#[derive(Clone, Copy)]
enum Care {
    /// About the furthest place is wanted.
    ToCut,
    /// Only whether there is one.
    ToJoin,
}

struct Search<'a> {
    planes: Vec<Plane>,
    hull: &'a Mesh,
    surface: &'a Surface,
    most: f64,
    /// How far the hull goes on above each face, once it was asked for.
    rises: Vec<f64>,
    furthest: Option<(f64, P)>,
}

impl Search<'_> {
    /// `None` when nothing in this box can be too far away.
    fn look(&mut self, middle: P, half: P, before: Option<&Part>) -> Option<Part> {
        let from = brought_in(&self.planes, middle, half)?;
        let near = self.surface.nearest(from, f64::INFINITY)?;
        // On a way shorter than that to the surface, nothing is crossed.
        let holds = match before {
            Some(part) if part.out.abs() > distance(part.from, from) => part.out < 0.0,
            _ => self.surface.holds(from),
        };
        let out = if holds { -near.distance } else { near.distance };
        let mut at_most = out + length(half) + distance(from, middle);
        if holds {
            // Who leaves the shape on the way from here to a point of the box goes out through a face, and is above it
            // from then on.
            let low = std::array::from_fn(|i| (middle[i] - half[i]).min(from[i]));
            let high = std::array::from_fn(|i| (middle[i] + half[i]).max(from[i]));
            let mut count = 0;
            let mut through = 0.0_f64;
            let surface = self.surface;
            surface.each_in(low, high, |face| {
                let rise = self.rise(face);
                if rise > LEVEL {
                    count += 1;
                    through = through.max(beyond(&surface.faces()[face], middle, half, rise).0);
                }
                count < 32 && through < at_most
            });
            if count < 32 {
                at_most = at_most.min(through);
            }
        } else {
            let (above, below) = beyond(&self.surface.faces()[near.face], middle, half, self.rise(near.face));
            at_most = at_most.min(above.max(below));
        }
        let reach = (at_most - out).max(0.0);
        match judge(nanometres(out), nanometres(reach) + 2, nanometres(self.most)) {
            Verdict::Within => return None,
            Verdict::Beyond if self.furthest.is_none_or(|(before, _)| out > before) => self.furthest = Some((out, from)),
            // As good as beyond, and looking closer would take long.
            Verdict::Unsettled if length(half) < 0.02 * self.most && self.furthest.is_none() => self.furthest = Some((out, from)),
            _ => {}
        }
        Some(Part { middle, half, from, out, reach })
    }

    fn rise(&mut self, face: usize) -> f64 {
        if self.rises[face].is_nan() {
            let plane = &self.surface.faces()[face];
            self.rises[face] = self.hull.verts.iter().map(|p| plane.above(*p)).fold(0.0, f64::max);
        }
        self.rises[face]
    }
}

/// How far the points of a box are from a face at the most: those above its plane, of which none is higher than `rise`,
/// and those below it. The distance to something without a hollow is largest at a corner of the box.
fn beyond(face: &Face, middle: P, half: P, rise: f64) -> (f64, f64) {
    let (mut high, mut low, mut beside) = (0.0_f64, 0.0_f64, 0.0_f64);
    for corner in 0..8 {
        let step = |axis: usize| if corner >> axis & 1 == 0 { -half[axis] } else { half[axis] };
        let corner = add(middle, [step(0), step(1), step(2)]);
        let above = face.above(corner);
        (high, low) = (high.max(above), low.max(-above));
        let foot = sub(corner, scale(face.normal, above));
        beside = beside.max(distance(foot, face.nearest(foot)));
    }
    (high.min(rise).hypot(beside), low.hypot(beside))
}

/// A point a little inside a hull, in a box or near it: on the surface itself nobody can tell in from out. `None` when nothing of the hull is in the box.
fn brought_in(planes: &[Plane], middle: P, half: P) -> Option<P> {
    let mut at = middle;
    for round in 0..32 {
        let mut worst: Option<(f64, &Plane)> = None;
        for plane in planes {
            let over = plane.above(at);
            if round == 0 && over > (0..3).map(|i| half[i] * plane.normal[i].abs()).sum::<f64>() {
                return None;
            }
            if over > worst.map_or(-0.5 * INWARDS, |(before, _)| before) {
                worst = Some((over, plane));
            }
        }
        let Some((over, plane)) = worst else { break };
        at = sub(at, scale(plane.normal, over + INWARDS));
    }
    Some(at)
}

/// The sides of a hull, each once.
fn planes(hull: &Mesh) -> Vec<Plane> {
    let mut planes: Vec<(f64, Plane)> = hull
        .tris
        .iter()
        .filter_map(|t| {
            let [a, b, c] = t.map(|i| hull.verts[i as usize]);
            let area = cross(sub(b, a), sub(c, a));
            (length(area) > 0.0).then(|| (length(area), Plane::through(a, unit(area))))
        })
        .collect();
    // The largest sides leave out the most, so they are asked first.
    planes.sort_by(|a, b| b.0.total_cmp(&a.0));
    let mut kept: Vec<Plane> = Vec::with_capacity(planes.len());
    for (_, plane) in planes {
        if !kept.iter().any(|k| dot(k.normal, plane.normal) > 1.0 - 1e-12 && (k.offset - plane.offset).abs() < 1e-9) {
            kept.push(plane);
        }
    }
    kept
}

/// What is in one cell of the box around the shape.
struct Piece {
    /// The surface there, as flat outlines with the face each is of.
    outlines: Vec<(u32, Vec<P>)>,
    /// The sides of the cell.
    cell: Vec<Vec<P>>,
    hull: Mesh,
    bulk: f64,
}

impl Piece {
    fn whole(shape: &Shape, surface: &Surface) -> Option<Self> {
        let outlines = surface.faces().iter().enumerate().map(|(i, face)| (i as u32, face.corners.clone())).collect();
        let (low, high) = bounds(&shape.points);
        // A little outside, so that no corner of the cell is on the shape.
        let (low, high) = (low.map(|c| c - 1.0), high.map(|c| c + 1.0));
        let corner = |i: usize| -> P { std::array::from_fn(|axis| if i >> axis & 1 == 0 { low[axis] } else { high[axis] }) };
        let cell = (0..6).map(|side| crate::cubes::face(side / 2, side % 2).map(corner).to_vec()).collect();
        let hull = convex_hull(&shape.points);
        (!hull.is_empty()).then(|| Self { outlines, cell, bulk: hull.volume(), hull })
    }

    /// Cut along a large side of the shape, when that frees much of the hollow, and otherwise across the longest way.
    /// Every cut makes both cells smaller, so it ends.
    fn cut(&self, stray: &Stray, surface: &Surface) -> Vec<Self> {
        let (low, high) = bounds(&self.hull.verts);
        let size = sub(high, low);
        let mut planes: Vec<Plane> = Vec::new();
        for step in 0..7 {
            let mut from = stray.at;
            if step > 0 {
                let axis = (step - 1) / 2;
                from[axis] += if step % 2 == 0 { size[axis] / 4.0 } else { -size[axis] / 4.0 };
            }
            let Some(near) = surface.nearest(from, f64::INFINITY) else { continue };
            let face = &surface.faces()[near.face];
            let is_new = !planes.iter().any(|p| dot(p.normal, face.normal) > 0.999_999 && p.above(near.at).abs() < THIN);
            // A small one is part of something round, and a cut along it takes off next to nothing.
            if is_new && face.area() > 0.01 * self.hull.surface_area() {
                planes.push(Plane::through(near.at, face.normal));
            }
        }
        let across = self.across();
        planes.push(across);
        planes.extend(AXES.iter().map(|axis| Plane::through(mix(low, high, 0.5), *axis)));
        let freed = planes
            .iter()
            .filter_map(|plane| self.halves(plane, surface))
            .map(|halves| (halves[0].bulk + halves[1].bulk, halves))
            .min_by(|a, b| a.0.total_cmp(&b.0))
            .filter(|(bulk, _)| *bulk < FREES * self.bulk);
        let halves = freed.map(|(_, halves)| halves).or_else(|| self.halves(&across, surface)).or_else(|| {
            let long = (0..3).fold(0, |best, i| if size[i] > size[best] { i } else { best });
            self.halves(&Plane::through(mix(low, high, 0.5), AXES[long]), surface)
        });
        halves.into_iter().flatten().filter(|half| !half.hull.is_empty()).collect()
    }

    /// Through the middle of the surface, across the way it goes on the longest.
    fn across(&self) -> Plane {
        let mut middle = [0.0; 3];
        let mut whole = 0.0;
        let mut spots = Vec::new();
        for (_, outline) in &self.outlines {
            for i in 1..outline.len().saturating_sub(1) {
                let corners = [outline[0], outline[i], outline[i + 1]];
                let area = length(cross(sub(corners[1], corners[0]), sub(corners[2], corners[0])));
                // Three points stand for a triangle as well as all of it.
                for j in 0..3 {
                    let spot = mix(corners[j], corners[(j + 1) % 3], 0.5);
                    middle = add(middle, scale(spot, area));
                    whole += area;
                    spots.push((spot, area));
                }
            }
        }
        middle = scale(middle, 1.0 / whole.max(f64::MIN_POSITIVE));
        let mut spread = [[0.0; 3]; 3];
        for (spot, area) in spots {
            let way = sub(spot, middle);
            for row in 0..3 {
                spread[row] = add(spread[row], scale(way, way[row] * area));
            }
        }
        let times = |v: P| -> P { spread.map(|row| dot(row, v)) };
        let along = |v: P| dot(v, times(v));
        let axis = AXES.into_iter().max_by(|a, b| along(*a).total_cmp(&along(*b))).unwrap_or(AXES[0]);
        let mut way = unit(add(axis, [0.01, 0.02, 0.03]));
        for _ in 0..64 {
            way = unit(times(way));
        }
        // Along an axis when it is as good: then the cuts of parts that are alike match, and their pieces join well.
        let is_better = along(way) > 1.1 * along(axis);
        Plane::through(middle, if is_better { way } else { axis })
    }

    /// `None` when all of it is on one side.
    fn halves(&self, plane: &Plane, surface: &Surface) -> Option<[Self; 2]> {
        let over = self.hull.verts.iter().map(|p| plane.above(*p));
        let (down, up) = over.fold((0.0_f64, 0.0_f64), |(down, up), d| (down.min(d), up.max(d)));
        if down > -THIN || up < THIN {
            return None;
        }
        let mut sides = [(Vec::new(), Vec::new()), (Vec::new(), Vec::new())];
        for (name, outline) in &self.outlines {
            let (mut low, mut high) = (f64::INFINITY, f64::NEG_INFINITY);
            for p in outline {
                let above = plane.above(*p);
                (low, high) = (low.min(above), high.max(above));
            }
            if low >= -ON && high <= ON {
                // It lies in the cut, so it belongs to the solid behind it.
                let side = usize::from(dot(surface.faces()[*name as usize].normal, plane.normal) < 0.0);
                sides[side].0.extend_from_slice(outline);
                sides[side].1.push((*name, outline.clone()));
                continue;
            }
            for (side, (points, outlines)) in sides.iter_mut().enumerate() {
                let is_whole = if side == 0 { high <= ON } else { low >= -ON };
                let is_none = if side == 0 { low >= -ON } else { high <= ON };
                if is_none {
                    continue;
                }
                if is_whole {
                    points.extend_from_slice(outline);
                    outlines.push((*name, outline.clone()));
                } else {
                    let part = clipped(outline, plane, side == 1);
                    points.extend_from_slice(&part);
                    outlines.push((*name, part));
                }
            }
        }
        let mut side = 0;
        let made = sides.map(|(mut points, outlines)| {
            let cell = cut_cell(&self.cell, plane, side == 1);
            side += 1;
            // Where the solid goes on past the cell, its corner is a corner of what is in it.
            let corners: Vec<P> = cell.iter().flatten().copied().collect();
            let middle = scale(corners.iter().fold([0.0; 3], |sum, p| add(sum, *p)), 1.0 / corners.len().max(1) as f64);
            for (i, corner) in corners.iter().enumerate() {
                let is_new = !corners[..i].iter().any(|before| distance(*before, *corner) < ON);
                let inwards = add(*corner, scale(unit(sub(middle, *corner)), 10.0 * ON));
                if is_new && surface.holds(inwards) {
                    points.push(*corner);
                }
            }
            let hull = solid_hull(&points);
            Self { outlines, cell, bulk: hull.volume(), hull }
        });
        Some(made)
    }
}

/// The kernel's hull decides exactly on which side of a face a point is, so it never folds.
fn convex_hull(points: &[P]) -> Mesh {
    let (low, high) = bounds(points);
    let middle = mix(low, high, 0.5);
    if !middle.iter().all(|c| c.is_finite()) {
        return Mesh::new();
    }
    // It leaves out what is thin beside the largest coordinate, so far away points are brought near.
    let near: Vec<Vec3> = points.iter().map(|p| sub(*p, middle)).map(|[x, y, z]| Vec3::new(x, y, z)).collect();
    let mesh = Manifold::hull(&near).get_mesh_gl64(-1);
    let verts = mesh.vert_properties.chunks_exact((mesh.num_prop as usize).max(3)).map(|p| add([p[0], p[1], p[2]], middle));
    let tris = mesh.tri_verts.chunks_exact(3).map(|t| [t[0] as u32, t[1] as u32, t[2] as u32]);
    Mesh { verts: verts.collect(), tris: tris.collect() }
}

/// The hull of points, or none when it is too thin to be a body.
fn solid_hull(points: &[P]) -> Mesh {
    let hull = convex_hull(points);
    if 2.0 * hull.volume() < THIN * hull.surface_area() { Mesh::new() } else { hull }
}

/// The part of an outline above a plane, or below it.
fn clipped(outline: &[P], plane: &Plane, above: bool) -> Vec<P> {
    let sign = if above { 1.0 } else { -1.0 };
    let mut part = Vec::with_capacity(outline.len() + 1);
    for (i, from) in outline.iter().enumerate() {
        let to = &outline[(i + 1) % outline.len()];
        let (a, b) = (sign * plane.above(*from), sign * plane.above(*to));
        if a >= -ON {
            part.push(*from);
        }
        if a.min(b) < -ON && a.max(b) > ON {
            // From the same end whichever way round, so that neighbours get the same point.
            part.push(if a < b { mix(*from, *to, a / (a - b)) } else { mix(*to, *from, b / (b - a)) });
        }
    }
    part
}

fn cut_cell(cell: &[Vec<P>], plane: &Plane, above: bool) -> Vec<Vec<P>> {
    let mut sides: Vec<Vec<P>> = cell.iter().map(|side| clipped(side, plane, above)).filter(|side| side.len() > 2).collect();
    let mut lid: Vec<P> = Vec::new();
    for p in sides.iter().flatten().filter(|p| plane.above(**p).abs() <= 2.0 * ON) {
        if !lid.iter().any(|known| distance(*known, *p) < ON) {
            lid.push(*p);
        }
    }
    if lid.len() > 2 {
        let middle = scale(lid.iter().fold([0.0; 3], |sum, p| add(sum, *p)), 1.0 / lid.len() as f64);
        let across = unit(sub(lid[0], middle));
        let up = cross(plane.normal, across);
        let turn = |p: &P| dot(sub(*p, middle), up).atan2(dot(sub(*p, middle), across));
        lid.sort_by(|a, b| turn(a).total_cmp(&turn(b)));
        sides.push(lid);
    }
    sides
}

struct Joined {
    hull: Mesh,
    bulk: f64,
    low: P,
    high: P,
}

impl Joined {
    fn new(hull: Mesh) -> Self {
        let (low, high) = bounds(&hull.verts);
        Self { bulk: hull.volume(), hull, low, high }
    }

    fn with(&self, other: &Self) -> Self {
        Self::new(convex_hull(&[self.hull.verts.as_slice(), &other.hull.verts].concat()))
    }

    fn touches(&self, other: &Self, gap: f64) -> bool {
        (0..3).all(|i| self.low[i] <= other.high[i] + gap && other.low[i] <= self.high[i] + gap)
    }
}

/// How long pieces are joined.
#[derive(Clone, Copy)]
enum Until {
    /// Until every common hull of two would reach further than this from the shape.
    Beyond(f64),
    /// Until there are no more than this many, however far their hulls reach. Only those are joined that are this near.
    Few(usize, f64),
}

/// Join the two that add the least to what is filled, again and again.
fn join(pieces: Vec<Mesh>, surface: &Surface, until: Until, stop: &Stop) -> Result<Vec<Mesh>, Unfit> {
    let mut pieces: Vec<Option<Joined>> = pieces.into_iter().map(|hull| Some(Joined::new(hull))).collect();
    let mut pairs: Vec<(f64, usize, usize)> = Vec::new();
    let near = |a: &Joined, b: &Joined| match until {
        Until::Beyond(most) => a.touches(b, most),
        Until::Few(_, gap) => a.touches(b, gap),
    };
    let costs = |pieces: &[Option<Joined>], pairs: &[(usize, usize)]| -> Vec<(f64, usize, usize)> {
        let cost = |&(a, b): &(usize, usize)| {
            let (first, second) = (pieces[a].as_ref()?, pieces[b].as_ref()?);
            near(first, second).then(|| (first.with(second).bulk - first.bulk - second.bulk, a, b))
        };
        in_parallel(pairs, cost).into_iter().flatten().collect()
    };
    let all: Vec<(usize, usize)> = (0..pieces.len()).flat_map(|b| (0..b).map(move |a| (a, b))).collect();
    pairs.extend(costs(&pieces, &all));
    loop {
        stop.check()?;
        // The lowest cost last.
        pairs.sort_by(|x, y| y.0.total_cmp(&x.0).then((y.1, y.2).cmp(&(x.1, x.2))));
        let over = match until {
            Until::Beyond(_) => BATCH,
            Until::Few(most, _) => pieces.iter().flatten().count().saturating_sub(most).min(BATCH),
        };
        let batch = pairs.split_off(pairs.len().saturating_sub(over));
        if batch.is_empty() {
            break;
        }
        let tried = in_parallel(&batch, |&(_, a, b)| {
            let joined = pieces[a].as_ref()?.with(pieces[b].as_ref()?);
            let fits = match until {
                Until::Beyond(most) => strays(&joined.hull, surface, most, Care::ToJoin).is_none(),
                Until::Few(..) => true,
            };
            fits.then_some(joined)
        });
        // Every one that fits, as long as neither of its two was joined just now.
        let mut changed = HashSet::new();
        for (joined, (_, a, b)) in tried.into_iter().zip(batch).rev() {
            if let Some(joined) = joined.filter(|_| !changed.contains(&a) && !changed.contains(&b)) {
                pieces[a] = Some(joined);
                pieces[b] = None;
                changed.extend([a, b]);
            }
        }
        pairs.retain(|(_, a, b)| !changed.contains(a) && !changed.contains(b));
        let mut again: Vec<(usize, usize)> = Vec::new();
        for a in changed.iter().copied().filter(|a| pieces[*a].is_some()) {
            let others = (0..pieces.len()).filter(|b| *b != a && (*b < a || !changed.contains(b)));
            again.extend(others.map(|b| (a.min(b), a.max(b))));
        }
        again.sort_unstable();
        pairs.extend(costs(&pieces, &again));
    }
    Ok(pieces.into_iter().flatten().map(|joined| joined.hull).collect())
}

/// The answers in the order of the questions.
fn in_parallel<T: Sync, A: Send>(questions: &[T], answer: impl Fn(&T) -> A + Sync) -> Vec<A> {
    let hands = std::thread::available_parallelism().map_or(1, usize::from).min(questions.len());
    if hands < 2 {
        return questions.iter().map(answer).collect();
    }
    let next = std::sync::atomic::AtomicUsize::new(0);
    let mut answers: Vec<(usize, A)> = std::thread::scope(|scope| {
        let work = || {
            let mut mine = Vec::new();
            loop {
                let i = next.fetch_add(1, std::sync::atomic::Ordering::Relaxed);
                let Some(question) = questions.get(i) else { return mine };
                mine.push((i, answer(question)));
            }
        };
        let others: Vec<_> = (1..hands).map(|_| scope.spawn(work)).collect();
        let mut all = work();
        for other in others {
            match other.join() {
                Ok(more) => all.extend(more),
                // As if the work had been done here.
                Err(reason) => std::panic::resume_unwind(reason),
            }
        }
        all
    });
    answers.sort_by_key(|(i, _)| *i);
    answers.into_iter().map(|(_, a)| a).collect()
}
