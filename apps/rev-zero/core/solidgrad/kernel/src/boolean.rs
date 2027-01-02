// Changed for Rev0, as README.md beside `src` says.
//! Union, difference and intersection of solids.
//!
//! Every curve that could bound the result is cut wherever anything changes
//! along it. On each piece, both solids are described by the wedges of material
//! around the curve. Combining the wedges says what the result looks like
//! there, whether faces cross, lie flush or continue smoothly.

use crate::curve::{meet, Curve, Junction, Sample};
use crate::error::{Error, Result};
use crate::fit;
use crate::flush::{Contact, History, Notes, Spot};
use crate::intersect::{crossings, intersect_where, Bound, Near, Path};
use crate::primitive::CURVE_TOL;
use crate::slip;
use crate::solid::{
    Coedge, Edge, Face, Kink, Outline, Place, Solid, Step, SurfaceRecord, Tolerance, Vertex,
    Whereabouts,
};
use crate::spread;
use crate::surface::{Kind, Surface};
use crate::touch::{contact, crossings_of, follow_contact, follow_tip, graze, parts, stop};
use crate::vec3::{add, along, cross, dist, dot, norm, scale, solve3, sub, unit, Bounds, P};
use std::cmp::Ordering;
use std::collections::{BTreeMap, BTreeSet, HashMap, HashSet};
use std::f64::consts::TAU;
use std::sync::Arc;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Op {
    Union,
    Difference,
    Intersection,
}

impl Op {
    pub(crate) fn apply(self, a: bool, b: bool) -> bool {
        match self {
            Op::Union => a || b,
            Op::Difference => a && !b,
            Op::Intersection => a && b,
        }
    }
}

/// A side of a surface, by index and whether its normal points out.
type Side = (usize, bool);

/// A face leaving the curve, seen in the plane across it.
#[derive(Clone, Copy)]
pub(crate) struct Ray {
    pub angle: f64,
    pub surface: usize,
    /// Direction into the face, and the outward normal.
    pub dir: P,
    pub normal: P,
    /// Whether material lies on the side of increasing angle.
    pub material_after: bool,
    /// Curvature towards increasing angle, to order tangent faces.
    pub bend: f64,
    /// How far off that can be.
    pub blur: f64,
}

/// Where to look at how surfaces part along a curve.
const ALONG: [f64; 5] = [0.1, 0.3, 0.5, 0.7, 0.9];
/// Rays closer than this point the same way.
const SAME_ANGLE: f64 = 1e-7;
/// Rays closer than this may belong to faces that touch.
const UNCLEAR_ANGLE: f64 = 1e-1;

impl Ray {
    /// Position around the curve. Tangent faces are ordered by how they bend.
    fn order(&self, o: &Ray) -> Ordering {
        if (self.angle - o.angle).abs() > SAME_ANGLE {
            self.angle.total_cmp(&o.angle)
        } else if self.surface == o.surface {
            Ordering::Equal
        } else {
            self.bend.total_cmp(&o.bend)
        }
    }

    /// Whether this one comes before another that starts at the same angle or a
    /// greater one.
    fn beside(&self, o: &Ray, p: &P, size: f64, tol: Tolerance) -> Result<Ordering> {
        let gap = o.angle - self.angle;
        if gap > UNCLEAR_ANGLE || self.surface == o.surface {
            let same = gap < SAME_ANGLE && self.surface == o.surface;
            return Ok(if same {
                Ordering::Equal
            } else {
                Ordering::Less
            });
        }
        // Bends are measured with a small error, so they must differ clearly.
        let bend = self.bend - o.bend;
        let clear = self.blur + o.blur + 1e-9 / size;
        if bend.abs() < clear {
            return if (0.5 * bend.abs() * size + gap) * size <= tol.on {
                // They run side by side.
                Ok(Ordering::Equal)
            } else if gap < 1e-5_f64.min(2.0 * clear * size) {
                // How they bend could outweigh the angle within the size.
                Err(Error::Tangent { at: *p })
            } else {
                Ok(Ordering::Less)
            };
        }
        let lens = 0.5 * gap * gap / bend.abs();
        if lens <= tol.on || gap <= SAME_ANGLE {
            Ok(self.bend.total_cmp(&o.bend))
        } else if bend > 0.0 && lens < tol.clear {
            Err(Error::Tangent { at: *p })
        } else {
            Ok(Ordering::Less)
        }
    }
}

/// One solid around a point of a curve.
#[derive(Clone)]
pub(crate) struct Wedges {
    pub rays: Vec<Ray>,
    /// The state when there are no rays.
    pub full: bool,
}

/// A curve to examine, with the vertices found on it.
pub(crate) struct Carrier {
    pub on: [usize; 2],
    /// The faces on both sides, for an edge of one of the solids.
    pub between: Option<[usize; 2]>,
    pub curve: Arc<Curve>,
    pub range: (f64, f64),
    /// Which faces it was made from, for a section curve.
    pub section: Option<[usize; 2]>,
    /// Whether those faces only touch there.
    pub touching: bool,
    pub marks: Vec<(f64, usize)>,
}

/// Which of the two solids something belongs to, and its index there.
type Source = (usize, usize);

/// A line along which two surfaces touch, and those surfaces.
type Line = ([usize; 2], Edge);

/// An edge of the result and the two faces that use it.
#[derive(Clone)]
struct Piece {
    /// Its place among the pieces before any were joined.
    id: usize,
    /// The edge of a solid that this is, if it is a whole one left as it was.
    from: Option<Source>,
    edge: Edge,
    uses: [(Side, bool); 2],
}

/// Combine two solids.
///
/// Without `with_fit`, solids are taken as they are, and a gap counts as one however
/// small it is. In parts with rounding noise some faces were meant to touch, and
/// `with_fit` accepts that. This tries the finest fit first and takes a looser one only
/// where faces almost touch. The result says which it took.
pub fn boolean(a: &Solid, b: &Solid, op: Op) -> Result<Solid> {
    boolean_knowing(a, b, op, &|_, _| false)
}

/// Whether a face of each solid, given by index, is known to meet the other only along
/// edges that the solids have already.
pub(crate) type Settled<'a> = &'a dyn Fn(&[Solid; 2], [usize; 2]) -> bool;

/// `boolean`, for solids that were made to fit each other.
pub(crate) fn boolean_knowing(a: &Solid, b: &Solid, op: Op, settled: Settled) -> Result<Solid> {
    let _from = fit::from(&[a, b]);
    let mut first = None;
    for step in fit::steps() {
        let _at = fit::at_least(step);
        match boolean_at(a, b, op, settled) {
            Ok(s) => return Ok(s),
            Err(e) => first = first.or(Some(e)),
        }
    }
    if let Some(_drawn) = fit::settled() {
        if let Ok(s) = boolean_at(a, b, op, settled) {
            return Ok(s);
        }
    }
    Err(first.expect("there is always a step"))
}

fn boolean_at(a: &Solid, b: &Solid, op: Op, settled: Settled) -> Result<Solid> {
    let size = a.bounds.union(&b.bounds).diagonal();
    let tol = Tolerance::for_size(size);
    let (mut input, kinks) = share_surfaces(a, b, tol)?;
    let mut points = Vec::new();
    let mut corners = [vec![], vec![]];
    for (s, corners) in input.iter().zip(&mut corners) {
        for v in &s.vertices {
            corners.push(add_point(&mut points, v.p, tol)?);
        }
    }
    let apart = [
        Apart::from(&input, 0, op, tol)?,
        Apart::from(&input, 1, op, tol)?,
    ];
    let Section {
        mut carriers,
        junctions,
        pinches,
    } = section(&mut input, op, settled, size, tol)?;
    let mut out = Solid {
        surfaces: input[0].surfaces.clone(),
        vertices: vec![],
        edges: vec![],
        faces: vec![],
        bounds: match op {
            Op::Union => a.bounds.union(&b.bounds),
            Op::Difference => a.bounds,
            Op::Intersection => a.bounds.overlap(&b.bounds, 0.0).unwrap_or(a.bounds),
        },
        kinks,
        history: None,
        fit: fit::now(),
        near_misses: fit::missed(),
    };
    let mut notes = Notes::default();
    for (on, p) in &pinches {
        note_pinch(&mut out, *on, p);
        notes.spots.push(Spot {
            at: *p,
            tangent: true,
            line: false,
        });
    }
    for p in junctions {
        add_point(&mut points, p, tol)?;
    }
    pierce(&input, settled, &mut points, size, tol)?;
    for (on, p) in tangent_corners(&input, op, settled, &points, tol)? {
        note_pinch(&mut out, on, &p);
        notes.spots.push(Spot {
            at: p,
            tangent: true,
            line: false,
        });
    }
    // New edges come first, then those of each solid in turn.
    let mut sources: Vec<Option<Source>> = vec![None; carriers.len()];
    for (side, s) in input.iter().enumerate() {
        for (i, e) in s.edges.iter().enumerate() {
            if apart[side].edges[i].is_none() {
                sources.push(Some((side, i)));
                carriers.push(Carrier {
                    on: e.on,
                    between: Some(e.between),
                    curve: e.curve.clone(),
                    range: e.range,
                    section: None,
                    touching: false,
                    marks: vec![],
                });
            }
        }
    }
    let mut pieces: Vec<Piece> = Vec::new();
    let mut order: Vec<Option<Source>> = Vec::new();
    for (c, source) in carriers.iter_mut().zip(sources) {
        mark(&input, c, &points, tol)?;
        for s in stretches(c, tol) {
            examine(&input, op, c, s, &mut out, &mut pieces, &mut notes, tol)?;
        }
        order.resize(pieces.len(), source);
    }
    for side in 0..2 {
        apart[side].keep(&input, side, op, &corners[side], &mut pieces);
    }
    order.extend(pieces[order.len()..].iter().map(|p| p.from));
    // How close the solids are must not change how the result is numbered.
    let mut pieces: Vec<(Option<Source>, Piece)> = order.into_iter().zip(pieces).collect();
    pieces.sort_by_key(|p| p.0);
    let numbered = pieces.into_iter().enumerate();
    let pieces = numbered.map(|(id, (_, p))| Piece { id, ..p }).collect();
    let mut pieces = join_smooth(&out, pieces, &points, vec![], tol)?;
    loop {
        let mut made = out.clone();
        let more = assemble(&input, &apart, op, &mut made, &pieces, &points, tol)?;
        if more.is_empty() {
            out = made;
            break;
        }
        // Joining removes a piece or the ends of a ring.
        let count = |p: &[Piece]| {
            let rings = p.iter().filter(|p| p.edge.ends.is_none()).count();
            (p.len(), rings)
        };
        let before = count(&pieces);
        pieces = join_smooth(&out, pieces, &points, more, tol)?;
        if count(&pieces) == before {
            return Err(Error::Inconsistent("edges could not be joined"));
        }
    }
    compact(&mut out);
    out.check_new(|i| pieces[i].from.is_none())?;
    for s in [a, b] {
        notes.inherit(s);
    }
    note_uncovered(&mut out, &notes.contacts, tol)?;
    if !out.kinks.is_empty() {
        for v in &out.vertices {
            let [a, b] = [0, 1].map(|i| out.surfaces[v.on[i]].shape.project(&v.p).normal);
            if norm(&cross(&a, &b)) < 1e-6 {
                notes.spots.push(Spot {
                    at: v.p,
                    tangent: true,
                    line: false,
                });
            }
        }
    }
    if !out.kinks.is_empty() || !notes.contacts.is_empty() {
        out.history = Some(Arc::new(History::joined(op, a, b, notes)));
    }
    Ok(out)
}

/// What one solid has that the other does not come near. It stays as it was or
/// goes as a whole, so nothing about it needs to be worked out again.
struct Apart {
    /// For each such edge, whether it stays. `None` for the others.
    edges: Vec<Option<bool>>,
    /// Whether each face is one of these, with all of its edges.
    faces: Vec<bool>,
    /// The uses of each edge: a face, the place among its coedges, and the way.
    uses: Vec<Vec<(usize, usize, bool)>>,
}

impl Apart {
    fn from(input: &[Solid; 2], side: usize, op: Op, tol: Tolerance) -> Result<Apart> {
        let (this, other) = (&input[side], &input[1 - side]);
        let near = |b: &Bounds| {
            let mut faces = other.faces.iter();
            faces.any(|f| f.bounds.overlap(b, tol.clear).is_some())
        };
        let boxes: Vec<Bounds> = this.edges.iter().map(|e| e.curve.bounds(e.range)).collect();
        let edges = this.edges.iter().zip(&boxes);
        let pad = 4.0 * tol.clear;
        let clear = |e: &Edge, b: &Bounds| {
            let mut faces = other.faces.iter().enumerate();
            !faces.any(|(i, f)| {
                f.bounds.overlap(b, tol.clear).is_some() && other.passes(i, &e.curve, e.range, pad)
            })
        };
        // Between two surfaces that turn out to be one, the edge goes.
        let mut free: Vec<bool> = edges
            .map(|(e, b)| e.between[0] != e.between[1] && clear(e, b))
            .collect();
        // Where the solid touches itself, edges that run together are one matter,
        // and they are always worked out again, to come out the same each time.
        let mut order: Vec<usize> = (0..free.len()).collect();
        order.sort_by(|&i, &k| boxes[i].lo[0].total_cmp(&boxes[k].lo[0]));
        for (at, &i) in order.iter().enumerate() {
            let reach = boxes[i].hi[0] + 2.0 * tol.clear;
            let next = order[at + 1..].iter();
            for &k in next.take_while(|&&k| boxes[k].lo[0] <= reach) {
                if (free[i] || free[k])
                    && boxes[i].overlap(&boxes[k], tol.clear).is_some()
                    && (this.lies_along(i, k, tol)? || this.lies_along(k, i, tol)?)
                {
                    (free[i], free[k]) = (false, false);
                }
            }
        }
        let mut uses = vec![vec![]; free.len()];
        for (i, f) in this.faces.iter().enumerate() {
            for (at, c) in f.loops.iter().flatten().enumerate() {
                uses[c.edge].push((i, at, c.forward));
            }
        }
        let whole = |f: &Face| {
            let mut edges = f.loops.iter().flatten();
            !f.loops.is_empty() && edges.all(|c| free[c.edge]) && !near(&f.bounds)
        };
        let faces = this.faces.iter().map(whole).collect();
        // No surface of the other solid parts edges that share a vertex.
        let mut inside: Vec<Option<bool>> = vec![None; this.vertices.len()];
        let mut edges = vec![None; free.len()];
        for (i, e) in this.edges.iter().enumerate().filter(|e| free[e.0]) {
            let ends = e.ends.map_or(vec![], |v| v.to_vec());
            let known = ends.iter().find_map(|&v| inside[v]);
            let within = match known {
                Some(within) => within,
                None => {
                    let p = this.sample(e, 0.5 * (e.range.0 + e.range.1))?.p;
                    other.locate(&p, tol)? == Place::Inside
                }
            };
            ends.iter().for_each(|&v| inside[v] = Some(within));
            edges[i] = Some(match op {
                Op::Union => !within,
                Op::Difference => within == (side == 1),
                Op::Intersection => within,
            });
        }
        Ok(Apart { edges, faces, uses })
    }

    /// Add the edges that stay.
    fn keep(
        &self,
        input: &[Solid; 2],
        side: usize,
        op: Op,
        corners: &[usize],
        pieces: &mut Vec<Piece>,
    ) {
        let flipped = op == Op::Difference && side == 1;
        for (i, e) in input[side].edges.iter().enumerate() {
            let (Some(true), [a, b]) = (self.edges[i], &self.uses[i][..]) else {
                continue;
            };
            pieces.push(Piece {
                id: pieces.len(),
                from: Some((side, i)),
                edge: Edge {
                    ends: e.ends.map(|v| v.map(|v| corners[v])),
                    ..e.clone()
                },
                uses: [a, b].map(|(face, _, forward)| {
                    let f = &input[side].faces[*face];
                    let outward = (f.sense > 0.0) != flipped;
                    ((f.surface, outward), *forward != flipped)
                }),
            });
        }
    }
}

/// Put both solids on one surface table, and give surfaces that coincide where
/// the solids meet a single entry.
fn share_surfaces(
    first: &Solid,
    second: &Solid,
    tol: Tolerance,
) -> Result<([Solid; 2], Vec<Kink>)> {
    let (mut a, mut b) = (first.clone(), second.clone());
    let n = a.surfaces.len();
    let mut kinks = a.kinks.clone();
    kinks.extend(b.kinks.iter().cloned());
    a.surfaces.append(&mut b.surfaces);
    b.surfaces = a.surfaces.clone();
    for e in &mut b.edges {
        e.on = e.on.map(|s| s + n);
        e.between = e.between.map(|s| s + n);
    }
    b.vertices
        .iter_mut()
        .for_each(|v| v.on.iter_mut().for_each(|s| *s += n));
    b.faces.iter_mut().for_each(|f| f.surface += n);
    let mut changed = BTreeSet::new();
    for theirs in n..a.surfaces.len() {
        // Those of the first solid that are the same, and how far off each is.
        let mut same: Vec<(usize, Shared)> = Vec::new();
        let mut around = None;
        let mut meet = vec![false; a.surfaces.len()];
        for g in b.faces.iter().filter(|g| g.surface == theirs) {
            for f in &a.faces {
                meet[f.surface] |= f.bounds.overlap(&g.bounds, 0.5 * tol.clear).is_some();
            }
        }
        for ours in (0..meet.len()).filter(|&i| meet[i]) {
            let points = match &around {
                Some(points) => points,
                None => around.insert(probes(&[&a, &b], theirs)?),
            };
            if let Some(shared) = share(&[&a, &b], [ours, theirs], points, tol)? {
                same.push((ours, shared));
            }
        }
        // The one for which the least has to move, where that differs by more than
        // rounding.
        let wide = |s: &Solid, surface: usize| -> f64 {
            let faces = s.faces.iter().filter(|f| f.surface == surface);
            faces.map(|f| f.bounds.section()).sum()
        };
        let moves = |x: &(usize, Shared)| -> f64 {
            let others = same.iter().filter(|s| s.0 != x.0);
            let others = others.map(|s| (x.1.off + s.1.off) * wide(&a, s.0));
            x.1.off * wide(&b, theirs) + others.sum::<f64>()
        };
        let moved: Vec<f64> = same.iter().map(moves).collect();
        let least = moved.iter().copied().fold(f64::INFINITY, f64::min);
        let slight = 1e-3 * tol.on * wide(&b, theirs);
        let close = moved.iter().position(|m| *m <= 1.01 * least + slight);
        let (Some(first), Some(points)) = (close, around) else {
            continue;
        };
        let nearest = same.remove(first);
        same.insert(0, nearest);
        // The surface that stands for all so far.
        let mut one = theirs;
        for (ours, mut shared) in same {
            if one != theirs {
                let points = probes(&[&a, &b], ours)?;
                let Some(found) = share(&[&a, &b], [one, ours], &points, tol)? else {
                    continue;
                };
                shared = found;
            }
            let to = shared.keep;
            let from = if to == ours { one } else { ours };
            if let Some(whole) = shared.whole {
                for s in [&mut a, &mut b] {
                    s.surfaces[to] = (*whole).clone();
                }
                changed.insert(to);
            }
            // It can also join surfaces that were apart in the first solid, unless
            // edges between surfaces that hardly cross would then be elsewhere.
            if from != theirs && !stays(&a, from, to, tol)? {
                continue;
            }
            let shape = |i: usize| &a.surfaces[i].shape;
            let apart = if shape(ours).covers(&points) {
                parting(&a, [ours, theirs], &points)
            } else {
                parting(&a, [ours, one], &probes(&[&a, &b], ours)?)
            };
            kinks.extend(apart);
            rename(&mut a, from, to, shared.way);
            rename(&mut b, from, to, shared.way);
            one = to;
        }
    }
    // A face on another surface than before has other coordinates.
    for (new, old, shift) in [(&mut a, first, 0), (&mut b, second, n)] {
        for (f, old) in new.faces.iter_mut().zip(&old.faces) {
            if f.surface == old.surface + shift && !changed.contains(&f.surface) {
                f.outline = old.outline.share();
            }
        }
    }
    Ok(([a, b], kinks))
}

/// Whether the edges on surface `from` stay where they are on `to` instead.
fn stays(s: &Solid, from: usize, to: usize, tol: Tolerance) -> Result<bool> {
    let shape = |i: usize| &s.surfaces[i].shape;
    for e in s.edges.iter().filter(|e| e.on.contains(&from)) {
        let other = e.on[(e.on[0] == from) as usize];
        for k in [0.0, 0.5, 1.0] {
            let p = s.sample(e, e.range.0 + k * (e.range.1 - e.range.0))?.p;
            let q = shape(to).project(&p);
            let sine = norm(&cross(&q.normal, &shape(other).project(&p).normal));
            if q.distance.abs() > tol.on * sine {
                return Ok(false);
            }
        }
    }
    Ok(true)
}

/// Use surface `to` in place of `from`, which has the same shape.
fn rename(s: &mut Solid, from: usize, to: usize, same_way: bool) {
    let flip = if same_way { 1.0 } else { -1.0 };
    for f in s.faces.iter_mut().filter(|f| f.surface == from) {
        f.surface = to;
        f.sense *= flip;
    }
    let swap = |s: usize| if s == from { to } else { s };
    for e in &mut s.edges {
        e.between = e.between.map(swap);
        if !e.on.contains(&from) {
            continue;
        }
        e.on = e.on.map(swap);
        let mut c = (*e.curve).clone();
        c.sign *= flip;
        e.curve = Arc::new(c);
    }
    for v in &mut s.vertices {
        v.on.iter_mut()
            .filter(|s| **s == from)
            .for_each(|s| *s = to);
    }
}

/// Points of a surface around the edges that use it in either solid, and off to their
/// sides, where it can be used.
fn probes(input: &[&Solid], surface: usize) -> Result<Vec<P>> {
    let shape = &input[0].surfaces[surface].shape;
    let mut out = Vec::new();
    for s in input {
        for e in s.edges.iter().filter(|e| e.between.contains(&surface)) {
            for k in [0.0, 0.31, 0.67] {
                let x = s.sample(e, e.range.0 + k * (e.range.1 - e.range.0))?;
                let n = shape.project(&x.p).normal;
                out.push(x.p);
                for side in [1.0, -1.0] {
                    // A low wall ends soon.
                    let mut reach = 0.05 * side * s.bounds.diagonal();
                    for _ in 0..10 {
                        let y = along(&x.p, reach, &cross(&n, &x.tangent));
                        if shape.covers(&[y]) {
                            let q = shape.project(&y);
                            out.push(along(&y, -q.distance, &q.normal));
                            break;
                        }
                        reach *= 0.5;
                    }
                }
            }
        }
    }
    if out.is_empty() {
        out = shape.inside(&[]);
    }
    if out.is_empty() {
        for u in [0.0, 1.0, 2.5, 4.0] {
            out.extend([-1.0, 0.0, 1.0].map(|v| shape.point(u, v)));
        }
    }
    Ok(out)
}

/// Two surfaces that are the same wherever either of them has a face.
struct Shared {
    /// The one that covers the faces of both.
    keep: usize,
    /// What to put in its place, if it has to go on further for that.
    whole: Option<Box<SurfaceRecord>>,
    /// Whether their normals agree.
    way: bool,
    /// How far off they are.
    off: f64,
}

/// Whether two surfaces are the same. The `points` are on the second.
///
/// A freeform surface has ends, so the two may each cover a part of it. Its outer pieces
/// have only one way to go on, which the other has to follow.
fn share(
    input: &[&Solid],
    [a, b]: [usize; 2],
    points: &[P],
    tol: Tolerance,
) -> Result<Option<Shared>> {
    let [first, second] = [a, b].map(|i| &input[0].surfaces[i].shape);
    let found = |keep: usize, whole, (way, off)| {
        let (whole, off) = (whole, off);
        Some(Shared {
            keep,
            whole,
            way,
            off,
        })
    };
    // Most differ already where both can be used.
    let both: Vec<P> = (points.iter().copied())
        .filter(|p| first.covers(&[*p]))
        .collect();
    let all = both.len() == points.len();
    if !both.is_empty() && coincide(first, second, &both, tol).is_none() {
        return Ok(None);
    }
    let within = |s: &Surface, t: &Surface, points: &[P]| -> Option<(bool, f64)> {
        let inner = t.inside(points);
        coincide(s, t, &[points, &inner].concat(), tol)
    };
    if all {
        return Ok(within(first, second, points).and_then(|x| found(a, None, x)));
    }
    let ours = probes(input, a)?;
    let both_ways: Vec<P> = (ours.iter().copied())
        .filter(|p| second.covers(&[*p]))
        .collect();
    if both.is_empty() && both_ways.is_empty() {
        return Ok(None);
    }
    if !both_ways.is_empty() && coincide(second, first, &both_ways, tol).is_none() {
        return Ok(None);
    }
    if both_ways.len() == ours.len() {
        return Ok(within(second, first, &ours).and_then(|x| found(b, None, x)));
    }
    for (keep, other, points) in [(a, b, points), (b, a, &ours)] {
        let record = &input[0].surfaces[keep];
        let longer = record.shape.reaching(points).and_then(|ends| {
            let source = record.source.extended(ends)?;
            let shape = source.value();
            let same = within(&shape, &input[0].surfaces[other].shape, points)?;
            let name = record.name.clone();
            Some((
                SurfaceRecord {
                    shape,
                    source,
                    name,
                },
                same,
            ))
        });
        if let Some((whole, same)) = longer {
            return Ok(found(keep, Some(Box::new(whole)), same));
        }
    }
    Ok(None)
}

/// Let freeform surfaces that are the same go on far enough for each to cover the faces
/// of the others. The solid is a table of surfaces with the edges on them.
pub(crate) fn reach_out(table: &mut Solid, tol: Tolerance) -> Result<()> {
    let bends = |s: &SurfaceRecord| s.shape.kind == Kind::Spline;
    let all: Vec<usize> = (0..table.surfaces.len())
        .filter(|i| bends(&table.surfaces[*i]))
        .collect();
    if all.len() < 2 {
        return Ok(());
    }
    let points = (all.iter())
        .map(|i| probes(&[table], *i))
        .collect::<Result<Vec<_>>>()?;
    let boxes: Vec<Bounds> = (points.iter())
        .map(|points| {
            let mut out = Bounds::empty();
            points.iter().for_each(|p| out.include(p, tol.clear));
            out
        })
        .collect();
    // One that has grown may then meet others.
    loop {
        let mut grown = false;
        for i in 0..all.len() {
            for k in (0..all.len()).filter(|k| *k != i) {
                let shape = |k: usize| &table.surfaces[all[k]].shape;
                if boxes[i].overlap(&boxes[k], 0.0).is_none()
                    || shape(i).covers(&points[k])
                    || share(&[table], [all[i], all[k]], &points[k], tol)?.is_none()
                {
                    continue;
                }
                let record = &table.surfaces[all[i]];
                let ends = record.shape.reaching(&points[k]);
                if let Some(source) = ends.and_then(|ends| record.source.extended(ends)) {
                    table.surfaces[all[i]].shape = source.value();
                    table.surfaces[all[i]].source = source;
                    grown = true;
                }
            }
        }
        if !grown {
            return Ok(());
        }
    }
}

/// Whether two surfaces are the same at points on the second, and if so whether their
/// normals agree and how far off they are.
fn coincide(ours: &Surface, theirs: &Surface, points: &[P], tol: Tolerance) -> Option<(bool, f64)> {
    let mut way = None;
    let mut off = 0.0_f64;
    for p in points {
        let q = ours.project(p);
        let c = dot(&q.normal, &theirs.project(p).normal);
        if q.distance.abs() > tol.on || c.abs() < 1.0 - fit::turned() {
            return None;
        }
        way = Some(c > 0.0);
        off = off.max(q.distance.abs());
    }
    way.map(|way| (way, off))
}

/// Parameters that move two coincident surfaces apart at some of these points.
fn parting(s: &Solid, on: [usize; 2], points: &[P]) -> Vec<Kink> {
    let mut apart = vec![false; s.parameters()];
    for p in points {
        let [(m, ra), (n, rb)] = s.normal_rates(on, p);
        for (k, (x, y)) in ra.iter().zip(&rb).enumerate() {
            let y = if dot(&m, &n) > 0.0 { *y } else { -y };
            apart[k] |= (x - y).abs() > 1e-9 * (1.0 + x.abs());
        }
    }
    apart
        .iter()
        .enumerate()
        .filter(|(_, x)| **x)
        .map(|(parameter, _)| Kink {
            parameter,
            volume: true,
            between: on.map(|i| s.surfaces[i].name.clone()),
        })
        .collect()
}

/// Add a vertex unless it is already there, and return its index.
pub(crate) fn add_point(points: &mut Vec<P>, p: P, tol: Tolerance) -> Result<usize> {
    let beside = |q: &&(usize, &P)| (q.1[0] - p[0]).abs() <= tol.clear;
    for (i, q) in points.iter().enumerate().filter(|q| beside(&q)) {
        let d = dist(q, &p);
        if d <= tol.on {
            return Ok(i);
        }
        if d <= tol.clear {
            let what = "two vertices almost meet";
            return Err(Error::Touching { what, at: p });
        }
    }
    points.push(p);
    Ok(points.len() - 1)
}

/// Find where edges of one solid cross faces of the other.
fn pierce(
    input: &[Solid; 2],
    settled: Settled,
    points: &mut Vec<P>,
    size: f64,
    tol: Tolerance,
) -> Result<()> {
    let mut known = points.clone();
    for side in 0..2 {
        let (this, other) = (&input[side], &input[1 - side]);
        let mut faces: Vec<Vec<usize>> = vec![vec![]; this.edges.len()];
        for (k, f) in this.faces.iter().enumerate() {
            f.loops.iter().flatten().for_each(|c| faces[c.edge].push(k));
        }
        for (id, e) in this.edges.iter().enumerate() {
            let (c, sa, sb) = this.bound(e);
            if c.bounds(e.range)
                .overlap(&other.bounds, tol.clear)
                .is_none()
            {
                continue;
            }
            let path = Bound::new(&c, sa, sb);
            let around = c.bounds(e.range);
            let beside = |p: &&P| c.surrounds(p, tol.clear);
            let mut close: Vec<P> = known.iter().filter(beside).copied().collect();
            let before = close.len();
            for (i, f) in other.faces.iter().enumerate() {
                if around.overlap(&f.bounds, tol.clear).is_none() {
                    continue;
                }
                // All of an edge lies on its faces.
                let known = |k: usize| settled(input, if side == 0 { [k, i] } else { [i, k] });
                if faces[id].iter().any(|k| known(*k)) {
                    continue;
                }
                let s = &other.surfaces[f.surface].shape;
                if e.on.contains(&f.surface) || lies_in(&path, e.range, s, tol)? {
                    continue;
                }
                let holds = |p: &P| Ok(other.place_on_face(i, p, tol)? != Place::Outside);
                for p in strikes(&path, e, s, &f.bounds, &mut close, size, tol, &holds)? {
                    add_point(points, p, tol)?;
                }
            }
            known.extend(close.drain(before..));
        }
    }
    Ok(())
}

/// Where an edge crosses or grazes a surface, at points that the surface's face
/// `holds`. Points where it grazes are added to those `known`.
#[allow(clippy::too_many_arguments)]
pub(crate) fn strikes(
    path: &Bound,
    e: &Edge,
    s: &Surface,
    bounds: &Bounds,
    known: &mut Vec<P>,
    size: f64,
    tol: Tolerance,
    holds: &dyn Fn(&P) -> Result<bool>,
) -> Result<Vec<P>> {
    let mut points = Vec::new();
    let whole = clear_start(path, e, s, tol)?;
    for p in s.points() {
        let new = !known.iter().any(|q| dist(&p, q) <= tol.on);
        let near = path.curve.nearest(path.a, path.b, &p, tol.on)?;
        if near.is_some_and(|(t, _)| new && e.has(t)) {
            if holds(&p)? {
                points.push(p);
            }
            known.push(p);
        }
    }
    // Ranges without a crossing, and places between two crossings close together.
    let mut done: Vec<(f64, f64)> = Vec::new();
    let off = |t: f64| -> Result<f64> { Ok(s.project(&path.at(t)?.p).distance) };
    'again: loop {
        let open = between_contacts(path, whole, s, known, size, tol)?;
        for range in without(open, &done) {
            for hit in crossings(path, range, s, bounds, size)? {
                let cut = |t: f64, end: f64| hit.t == t && t != end;
                if !hit.clean && (cut(range.0, whole.0) || cut(range.1, whole.1)) {
                    // The path leaves a known vertex.
                    continue;
                }
                let at = hit.at.p;
                // Two crossings with no more than rounding between them are
                // one contact.
                let slope = dot(&hit.at.tangent, &s.project(&at).normal);
                let turn = if !hit.clean || slope.abs() < 1e-2 {
                    graze(path, hit.t, s, size)?
                } else {
                    None
                };
                let gap = turn.map(off).transpose()?;
                if hit.clean && gap.is_none_or(|d: f64| d.abs() > tol.on) {
                    if holds(&at)? {
                        points.push(meet([path.a, path.b, s], at)?);
                    }
                    continue;
                }
                // An edge may end on a face. That vertex is known already.
                let ending = |t: f64| -> Result<bool> {
                    let far = (t - hit.t).abs();
                    Ok(far < 1e-5 * size
                        || far < 1e-2 * size
                            && off(t)?.abs() <= tol.on
                            && off(0.5 * (t + hit.t))?.abs() <= tol.on)
                };
                let (from, to) = e.range;
                if e.ends.is_some() && (ending(from)? || ending(to)?) {
                    continue;
                }
                let what = "an edge grazes a face";
                // It may run along the surface where the face is elsewhere on it.
                let beside = || -> Result<bool> {
                    for step in [-5e-4, 0.0, 5e-4] {
                        if holds(&path.at(hit.t + step * size)?.p)? {
                            return Ok(false);
                        }
                    }
                    Ok(true)
                };
                let (Some(t), Some(gap)) = (turn, gap) else {
                    if beside()? {
                        continue;
                    }
                    return Err(Error::Touching { what, at });
                };
                let touch = path.at(t)?.p;
                if gap.abs() > tol.on {
                    // It stays on one side after all, and the gap grows away
                    // from here, or it goes through and comes back.
                    let step = 1e-5 * size;
                    let sides = [off(t - step)?, off(t + step)?];
                    if sides.iter().all(|d| d * gap.signum() > gap.abs()) {
                        done.push((hit.t - step, hit.t + step));
                    } else if sides.iter().all(|d| d * gap.signum() < gap.abs())
                        && !done.iter().any(|d| d.0 == d.1 && (d.0 - t).abs() <= step)
                    {
                        done.push((t, t));
                    } else if beside()? {
                        continue;
                    } else {
                        return Err(Error::Touching { what, at });
                    }
                    continue 'again;
                }
                if !holds(&touch)? {
                    continue;
                }
                // The path touches the face there and turns back.
                if known.iter().any(|p| dist(p, &touch) <= tol.on) {
                    return Err(Error::Touching { what, at });
                }
                points.push(touch);
                known.push(touch);
                continue 'again;
            }
        }
        return Ok(points);
    }
}

/// What is left of some ranges without others.
fn without(mut open: Vec<(f64, f64)>, gone: &[(f64, f64)]) -> Vec<(f64, f64)> {
    for g in gone {
        let cut = |r: (f64, f64)| [(r.0, r.1.min(g.0)), (r.0.max(g.1), r.1)];
        open = open
            .into_iter()
            .flat_map(cut)
            .filter(|r| r.0 < r.1)
            .collect();
    }
    open
}

/// Cut out the surroundings of known vertices where a path touches a surface
/// without crossing it. Nothing else can meet the surface there, because the
/// gap grows with the square of the distance.
fn between_contacts(
    path: &Bound,
    range: (f64, f64),
    s: &Surface,
    known: &[P],
    size: f64,
    tol: Tolerance,
) -> Result<Vec<(f64, f64)>> {
    let mut cuts = Vec::new();
    for p in known {
        if s.project(p).distance.abs() > tol.on {
            continue;
        }
        let Some((t, d)) = path.curve.nearest(path.a, path.b, p, tol.clear)? else {
            continue;
        };
        if d > tol.on {
            continue;
        }
        let x = path.curve.eval(path.a, path.b, t)?;
        let slope = |x: &crate::curve::Sample| dot(&x.tangent, &s.project(&x.p).normal);
        let laps: &[f64] = if path.curve.closed {
            &[-1.0, 0.0, 1.0]
        } else {
            &[0.0]
        };
        let laps = laps.iter().map(|l| l * path.curve.length());
        // As long as the path stays on the surface it is at the same vertex.
        let [from, to] = [-1.0, 1.0].map(|way| -> Result<f64> {
            let mut far = tol.on;
            loop {
                let u = t + way * far;
                let end = path.curve.length();
                if !path.curve.closed && !(0.0..=end).contains(&u) {
                    return Ok(u);
                }
                let q = path.curve.eval(path.a, path.b, u)?.p;
                let left = s.project(&q).distance.abs() > tol.on;
                // A path can lie in a freeform surface as far as that goes, and run on.
                let ends = s.extent().is_some() && (!left || !s.covers(&[q]));
                if far > 0.05 * size && !ends {
                    return Err(Error::Tangent { at: *p });
                }
                if left {
                    return Ok(u);
                }
                far *= 1.25;
            }
        });
        let (from, to) = (from?, to?);
        cuts.extend(laps.clone().map(|l| (from + l, to + l)));
        // A surface has no normal where it runs to a point.
        let point = s.is_point(p, tol.on);
        if !point && slope(&x).abs() > 1e-7 {
            continue;
        }
        let h = 1e-4 * size;
        // Rate of the slope along the path. One side may be off the curve's end.
        let mut growth: f64 = 0.0;
        for step in [h, -h] {
            let u = t + step;
            if path.curve.closed || (0.0..=path.curve.length()).contains(&u) {
                let y = path.curve.eval(path.a, path.b, u)?;
                growth = growth.max(slope(&y).abs() / dist(&y.p, &x.p));
            }
        }
        let bend = (path.turn(p, h) + s.normal_change(p, h)) / h;
        if point || growth < 1e-3 * bend || growth == 0.0 {
            // Next to a junction the bound on the bend says nothing. Go by how
            // the gap grows instead.
            let mut last = [0.0; 2];
            for k in 0..24 {
                let step = tol.on.max(1e-6 * size) * 1.5_f64.powi(k);
                for (i, way) in [1.0, -1.0].into_iter().enumerate() {
                    let u = t + way * step;
                    if !path.curve.closed && !(0.0..=path.curve.length()).contains(&u) {
                        continue;
                    }
                    let x = path.curve.eval(path.a, path.b, u)?;
                    let gap = s.project(&x.p).distance.abs();
                    // Below the tolerance it says nothing, and is cut out above.
                    if gap <= last[i] && step > h && last[i] > tol.on {
                        return Err(Error::Tangent { at: *p });
                    }
                    last[i] = gap;
                }
            }
            let reach = tol.on.max(1e-6 * size) * 1.5_f64.powi(23);
            cuts.extend(laps.map(|l| (t + l - reach, t + l + reach)));
            continue;
        }
        let reach = 0.2 * growth / (bend * bend);
        cuts.extend(laps.map(|l| (t + l - reach, t + l + reach)));
    }
    cuts.sort_by(|a, b| a.0.total_cmp(&b.0));
    let mut out = Vec::new();
    let mut from = range.0;
    for (a, b) in cuts.into_iter().filter(|c| c.0 < range.1) {
        if a > from {
            out.push((from, a));
        }
        from = from.max(b);
    }
    if from < range.1 {
        out.push((from, range.1));
    }
    Ok(out)
}

/// Whether a whole path lies in a surface.
pub(crate) fn lies_in(
    path: &Bound,
    range: (f64, f64),
    s: &Surface,
    tol: Tolerance,
) -> Result<bool> {
    for k in [0.0, 0.13, 0.29, 0.41, 0.58, 0.77, 0.92, 1.0] {
        let t = range.0 + k * (range.1 - range.0);
        let p = path.curve.eval(path.a, path.b, t)?.p;
        if s.project(&p).distance.abs() > tol.on {
            return Ok(false);
        }
    }
    Ok(true)
}

/// A closed edge may start anywhere, so start it away from the surface.
fn clear_start(path: &Bound, e: &Edge, s: &Surface, tol: Tolerance) -> Result<(f64, f64)> {
    let len = path.curve.length();
    if e.ends.is_none() {
        for k in [0.0, 0.137, 0.291, 0.618] {
            let p = path.curve.eval(path.a, path.b, k * len)?.p;
            if s.project(&p).distance.abs() > tol.clear {
                return Ok((k * len, (k + 1.0) * len));
            }
        }
    }
    Ok(e.range)
}

/// Where the faces of two solids meet.
struct Section {
    carriers: Vec<Carrier>,
    /// Points where such curves cross each other.
    junctions: Vec<P>,
    /// Points where two surfaces are tangent, and both or neither stay.
    pinches: Vec<([usize; 2], P)>,
}

/// Whether there is a place in `room` that both faces might come close to.
fn both_reach(input: &[Solid; 2], [i, j]: [usize; 2], room: &Bounds, pad: f64) -> bool {
    let mut open = vec![(*room, 0)];
    while let Some((cell, depth)) = open.pop() {
        let (c, r) = (cell.center(), 0.5 * cell.diagonal() + pad);
        if !input[1].may_reach(j, &c, r) || !input[0].may_reach(i, &c, r) {
            continue;
        }
        if depth == 5 {
            return true;
        }
        open.extend(cell.split().into_iter().map(|c| (c, depth + 1)));
    }
    false
}

/// Trace the curves where faces of the two solids cross or touch.
fn section(
    input: &mut [Solid; 2],
    op: Op,
    settled: Settled,
    size: f64,
    tol: Tolerance,
) -> Result<Section> {
    let mut out = Section {
        carriers: vec![],
        junctions: vec![],
        pinches: vec![],
    };
    // Lines along which two surfaces touch, where neither solid has an edge.
    let mut lines: Vec<Line> = Vec::new();
    let both = input[0].bounds.overlap(&input[1].bounds, 0.01 * size);
    let all = starts(input);
    let mut starting: HashMap<usize, Vec<Source>> = HashMap::new();
    let mut pairs: Vec<([usize; 2], Bounds)> = Vec::new();
    for i in 0..input[0].faces.len() {
        for j in 0..input[1].faces.len() {
            let (fa, fb) = (&input[0].faces[i], &input[1].faces[j]);
            let room = fa.bounds.overlap(&fb.bounds, tol.clear);
            if fa.surface == fb.surface || room.is_none() || settled(input, [i, j]) {
                continue;
            }
            // The bounds of a face can reach beyond those of its solid.
            let room = fa.bounds.overlap(&fb.bounds, 1e-3 * size);
            let Some(room) = room.and_then(|r| both.as_ref()?.overlap(&r, 0.0)) else {
                continue;
            };
            if both_reach(input, [i, j], &room, 4.0 * tol.clear) {
                pairs.push(([i, j], room));
                for s in [fa.surface, fb.surface] {
                    let edges = || starting_on(&input[0].surfaces[s].shape, &all, tol);
                    starting.entry(s).or_insert_with(edges);
                }
            }
        }
    }
    let trace = |input: &[Solid; 2], [i, j]: [usize; 2], room: &Bounds, lines: &[Line]| {
        let on = [input[0].faces[i].surface, input[1].faces[j].surface];
        let [mut few, mut many] = on.map(|s| &starting[&s]);
        if few.len() > many.len() {
            (few, many) = (many, few);
        }
        let edges: Vec<Source> = (few.iter())
            .filter(|e| many.binary_search(e).is_ok())
            .copied()
            .collect();
        let mut seams = contacts(input, &edges, lines, on, size, tol)?;
        let mut traced = trace_pair(input, [i, j], room, &seams, size);
        if matches!(traced, Err(Error::Tangent { .. })) && seams.iter().any(|s| s.wide.is_some()) {
            // Too close to being tangent to follow past the end of an edge.
            for s in &mut seams {
                s.reach = s.wide.take().unwrap_or(s.reach);
            }
            traced = trace_pair(input, [i, j], room, &seams, size);
        }
        traced
    };
    // Most need no line along which two surfaces touch. Those can all be traced at once.
    let first = spread::each(&pairs, |(pair, room)| trace(input, *pair, room, &[]));
    for (([i, j], room), first) in pairs.into_iter().zip(first) {
        {
            let on = [input[0].faces[i].surface, input[1].faces[j].surface];
            let mut first = lines.is_empty().then_some(first);
            let (curves, met) = loop {
                let traced = first
                    .take()
                    .unwrap_or_else(|| trace(input, [i, j], &room, &lines));
                match traced {
                    Err(Error::Tangent { at }) if lines.len() < 1000 => {
                        let [a, b] = on.map(|s| &input[0].surfaces[s].shape);
                        let reach = both.unwrap_or(room);
                        let Some((wall, curve)) =
                            contact(a, b, &at, &reach, size, CURVE_TOL * size)
                        else {
                            return Err(Error::Tangent { at });
                        };
                        let new = |e: &Edge| e.curve.nearest(a, &wall, &at, 1e-3 * size);
                        for (_, e) in lines.iter().filter(|l| l.0 == on) {
                            if new(e)?.is_some() {
                                return Err(Error::Tangent { at });
                            }
                        }
                        let record = SurfaceRecord {
                            source: follow_contact(&input[0], on, &wall, &curve, size)?,
                            shape: wall,
                            name: on.map(|s| input[0].surfaces[s].name.as_str()).join(" | "),
                        };
                        let edge = Edge {
                            on: [on[0], input[0].surfaces.len()],
                            between: on,
                            range: (0.0, curve.length()),
                            curve: Arc::new(curve),
                            ends: None,
                        };
                        input
                            .iter_mut()
                            .for_each(|s| s.surfaces.push(record.clone()));
                        lines.push((on, edge));
                    }
                    traced => break traced?,
                }
            };
            for touch in &met {
                // A surface has no normal where it runs to a point.
                if on
                    .iter()
                    .any(|s| input[0].surfaces[*s].shape.is_point(&touch.p, tol.on))
                {
                    continue;
                }
                if pinched(input, [i, j], op, &touch.p, tol)? {
                    out.pinches.push((on, touch.p));
                }
            }
            let crossed = met.into_iter().filter(|m| !m.arms.is_empty());
            out.junctions.extend(crossed.map(|j| j.p));
            // An edge has to end where it runs over the round end of a surface.
            let [a, b] = on.map(|s| &input[0].surfaces[s].shape);
            for p in [a, b].into_iter().flat_map(Surface::round_ends) {
                for c in &curves {
                    if c.nearest(a, b, &p, tol.on)?.is_some() {
                        out.junctions.push(p);
                    }
                }
            }
            let touching = lines.iter().filter(|l| l.0 == on);
            let touching = touching.map(|(_, e)| (e.on, e.curve.clone(), true));
            let crossing = curves.into_iter().map(|c| (on, Arc::new(c), false));
            for (on, curve, touching) in crossing.chain(touching) {
                out.carriers.push(Carrier {
                    on,
                    between: None,
                    range: (0.0, curve.length()),
                    curve,
                    section: Some([i, j]),
                    touching,
                    marks: vec![],
                });
            }
        }
    }
    Ok(out)
}

/// Trace the curves where two faces cross, away from the `seams` along which
/// they touch.
fn trace_pair(
    input: &[Solid; 2],
    [i, j]: [usize; 2],
    room: &Bounds,
    seams: &[Seam],
    size: f64,
) -> Result<(Vec<Curve>, Vec<Junction>)> {
    let on = [input[0].faces[i].surface, input[1].faces[j].surface];
    let [sa, sb] = on.map(|s| &input[0].surfaces[s].shape);
    let faces = [
        Whereabouts::new(&input[0], i),
        Whereabouts::new(&input[1], j),
    ];
    let matters = |c: &P, r: f64, sure: bool| {
        for s in seams {
            let (e, reach, wide) = (&s.edge, s.reach, s.wide);
            if r < 0.5 * reach
                && input[0].nearest_on(e, c, reach - r)?.is_some()
                && !(wide.is_some() && runs_out(&input[0], e, c, r, size)?)
            {
                return Ok(Near::Known);
            }
            // That distance fits where the surfaces part the least. Elsewhere on
            // the edge it can be wider.
            let most = s.best.min(0.01 * size);
            if wide.is_none() && 2.0 * reach < most && r < 0.5 * most {
                if let Some((t, d)) = input[0].nearest_on(e, c, most - r)? {
                    let x = input[0].sample(e, t)?;
                    let (apart, bend) = bends_apart([sa, sb], &x, size);
                    // Surfaces that lean a little really cross, and can do so again.
                    let [na, nb] = [sa, sb].map(|s| s.project(&x.p).normal);
                    let exact = norm(&cross(&na, &nb)) < 1e-8;
                    if exact && d + r < 0.2 * apart / (bend * bend) {
                        return Ok(Near::Known);
                    }
                }
            }
        }
        // Checking the faces costs more than splitting a box, so check
        // now and then only.
        let level = (0.002 * size / r).log2();
        let more = !sure && level < 0.0 || faces[0].reaches(c, r)? && faces[1].reaches(c, r)?;
        Ok(if more { Near::More } else { Near::Nothing })
    };
    intersect_where(
        sa,
        sb,
        room,
        size,
        CURVE_TOL * size,
        crossed(seams),
        matters,
    )
}

/// Whether an edge ends before it has passed all that lies within `r` of a point.
/// Faces that cross along it can go on crossing there, where nothing marks it.
fn runs_out(table: &Solid, e: &Edge, p: &P, r: f64, size: f64) -> Result<bool> {
    if e.ends.is_none() {
        return Ok(false);
    }
    let [start, end] = [table.sample(e, e.range.0)?, table.sample(e, e.range.1)?];
    let (from, way) = if dist(&start.p, p) < dist(&end.p, p) {
        (start.p, -1.0)
    } else {
        (end.p, 1.0)
    };
    let tangent = if way < 0.0 {
        start.tangent
    } else {
        end.tangent
    };
    let past = way * dot(&sub(p, &from), &tangent);
    // Right at the end of the edge the faces always look close.
    Ok(past > 6.0 * r || past + r > 1e-3 * size)
}

/// Whether both or neither of two faces that are tangent at a point stay in the
/// result there. Moving them then opens or closes a gap with two sides at once.
fn pinched(input: &[Solid; 2], faces: [usize; 2], op: Op, p: &P, tol: Tolerance) -> Result<bool> {
    let mut out = [[0.0; 3]; 2];
    for k in 0..2 {
        if input[k].place_on_face(faces[k], p, tol)? == Place::Outside {
            return Ok(false);
        }
        out[k] = input[k].outward(&input[k].faces[faces[k]], p);
    }
    let nested = dot(&out[0], &out[1]) > 0.0;
    Ok(nested == (op == Op::Difference))
}

/// The vertices at which a face of one solid is `pinched` by one of the other. It can
/// be that the two only have this point in common, though their surfaces touch along
/// a line. Faces that were made to fit each other also move together.
fn tangent_corners(
    input: &[Solid; 2],
    op: Op,
    settled: Settled,
    points: &[P],
    tol: Tolerance,
) -> Result<Vec<([usize; 2], P)>> {
    let mut out = Vec::new();
    for p in points {
        let near = |s: &Solid| -> Vec<(usize, P)> {
            let faces = s.faces.iter().enumerate();
            let near = faces.filter(|(_, f)| f.bounds.touches_ball(p, tol.on));
            let feet = near.map(|(i, f)| (i, &s.surfaces[f.surface].shape));
            let feet = feet.map(|(i, shape)| (i, shape.project(p), shape.is_tip(p)));
            let on = feet.filter(|(_, q, tip)| q.distance.abs() <= tol.on && !tip);
            on.map(|(i, q, _)| (i, q.normal)).collect()
        };
        let [a, b] = [0, 1].map(|k| near(&input[k]));
        for (i, n) in &a {
            for (j, m) in &b {
                let on = [input[0].faces[*i].surface, input[1].faces[*j].surface];
                if on[0] != on[1]
                    && norm(&cross(n, m)) < 1e-6
                    && !settled(input, [*i, *j])
                    && pinched(input, [*i, *j], op, p, tol)?
                {
                    out.push((on, *p));
                }
            }
        }
    }
    Ok(out)
}

/// Parting such faces changes area in one direction only. If they also cross at
/// that point, the area changes faster than any rate.
fn note_pinch(out: &mut Solid, on: [usize; 2], p: &P) {
    let [(na, ra), (nb, rb)] = out.normal_rates(on, p);
    let flip = dot(&na, &nb).signum();
    for (k, (a, b)) in ra.iter().zip(&rb).enumerate() {
        let known = out.kinks.iter().any(|q| q.parameter == k);
        if !known && (b - flip * a).abs() > 1e-9 {
            out.kinks.push(Kink {
                parameter: k,
                volume: false,
                between: on.map(|s| out.surfaces[s].name.clone()),
            });
        }
    }
}

/// Where the edges of both solids start, in order, and how far off that may be.
pub(crate) fn starts(input: &[Solid; 2]) -> Vec<(Source, P, f64)> {
    let of = |i: usize| {
        input[i].edges.iter().enumerate().map(move |(k, e)| {
            let (start, slack) = e.curve.roughly(e.range.0);
            ((i, k), start, slack)
        })
    };
    of(0).chain(of(1)).collect()
}

/// Those of the edges that may start on a surface.
pub(crate) fn starting_on(s: &Surface, starts: &[(Source, P, f64)], tol: Tolerance) -> Vec<Source> {
    let on = |(_, p, slack): &&(Source, P, f64)| {
        let least = tol.on + slack;
        !s.is_beyond(p, least) && s.project(p).distance.abs() <= least
    };
    starts.iter().filter(on).map(|x| x.0).collect()
}

/// An edge along which two surfaces are tangent.
pub(crate) struct Seam {
    pub edge: Edge,
    /// The distance within which the gap between the surfaces only grows.
    pub reach: f64,
    /// Surfaces that really cross there, at a small angle, can go on crossing past the
    /// end of the edge or meet again. Where they are too close to tell, this wider
    /// distance stands in.
    wide: Option<f64>,
    /// The most that `reach` could be on a part of the edge.
    best: f64,
    /// Where another curve crosses the edge.
    crossed: Vec<Junction>,
}

/// Where curves cross some edges along which the surfaces are tangent.
pub(crate) fn crossed(seams: &[Seam]) -> Vec<Junction> {
    seams.iter().flat_map(|s| s.crossed.clone()).collect()
}

/// How much differently two surfaces bend across an edge along which they are tangent,
/// and how much either could bend there.
fn bends_apart([a, b]: [&Surface; 2], x: &Sample, size: f64) -> (f64, f64) {
    let h = 1e-4 * size;
    let [na, nb] = [a, b].map(|s| s.project(&x.p).normal);
    let across = unit(&cross(&na, &x.tangent));
    let [p, q] = [h, -h].map(|h| along(&x.p, h, &across));
    let bend = |s: &Surface| {
        let back = scale(&s.project(&q).normal, &-1.0);
        dot(&add(&s.project(&p).normal, &back), &across) / (2.0 * h)
    };
    let flip = dot(&na, &nb).signum();
    let most = (a.normal_change(&x.p, h) + b.normal_change(&x.p, h)) / h;
    ((bend(a) - flip * bend(b)).abs(), most)
}

/// Those of some `edges` along which two surfaces are tangent. `lines` are contacts
/// found so far where there is no edge.
pub(crate) fn contacts(
    input: &[Solid; 2],
    edges: &[Source],
    lines: &[([usize; 2], Edge)],
    on: [usize; 2],
    size: f64,
    tol: Tolerance,
) -> Result<Vec<Seam>> {
    let table = &input[0];
    let [a, b] = on.map(|s| &table.surfaces[s].shape);
    let mut out = Vec::new();
    let found = lines.iter().map(|l| &l.1);
    let edges = edges.iter().map(|&(i, e)| &input[i].edges[e]);
    'edges: for e in edges.chain(found) {
        // Most surfaces that share an edge are far from tangent there.
        let (start, _) = e.curve.roughly(e.range.0);
        let normals = [a, b].map(|s| s.project(&start).normal);
        if norm(&cross(&normals[0], &normals[1])) > 0.2 {
            continue;
        }
        let (mut reach, mut wide, mut best) = (f64::INFINITY, None, 0.0_f64);
        let mut close = false;
        for k in [0.0, 0.13, 0.29, 0.5, 0.71, 0.88, 1.0] {
            let x = table.sample(e, e.range.0 + k * (e.range.1 - e.range.0))?;
            let (qa, qb) = (a.project(&x.p), b.project(&x.p));
            let off = qa.distance.abs().max(qb.distance.abs());
            let sine = norm(&cross(&qa.normal, &qb.normal));
            if off > tol.on || sine > 0.1 {
                continue 'edges;
            }
            let (apart, most) = bends_apart([a, b], &x, size);
            // Surfaces that cross at a small angle meet again. Either that is far
            // away, or between the two curves they do not part. Two that bend alike
            // still meet again on the far side of what they go around.
            let again = 2.0 * sine / apart.max(1e-9 / size);
            if sine > 1e-8 && sine < 1e-3 && again > 0.1 * size {
                wide = Some(wide.unwrap_or(reach).min(0.5 * again));
                reach = reach.min(0.5 * again).min(1.0 / most.max(1e-9 / size));
                continue;
            }
            if sine < 1e-8 && !parts(apart, 1e2 * most, size) {
                // Another curve may cross the edge nearby.
                close = true;
                continue;
            }
            if !parts(apart, most, size) || sine * sine > 2.0 * apart * tol.on {
                continue 'edges;
            }
            let sure = a.touches_once(b).unwrap_or(0.2 * apart / (most * most));
            reach = reach.min(sure);
            best = best.max(sure);
            wide = wide.map(|w: f64| w.min(sure));
        }
        let mut crossed = vec![];
        if wide.is_none() {
            let at = |t: f64| table.sample(e, t);
            let whole = (!e.curve.closed).then(|| e.curve.length());
            crossed = crossings_of([a, b], &at, e.range, whole, size)?;
            if !crossed.is_empty() {
                // The gap opens ever more slowly towards those places.
                reach = 0.0;
            }
        }
        if close && crossed.is_empty() {
            continue;
        }
        out.push(Seam {
            edge: e.clone(),
            reach,
            wide,
            best,
            crossed,
        });
    }
    Ok(out)
}

/// Find the vertices that lie on a carrier.
fn mark(input: &[Solid; 2], c: &mut Carrier, points: &[P], tol: Tolerance) -> Result<()> {
    let edge = Edge {
        on: c.on,
        between: c.on,
        curve: c.curve.clone(),
        range: c.range,
        ends: None,
    };
    for (i, p) in points.iter().enumerate() {
        match input[0].nearest_on(&edge, p, tol.clear)? {
            Some((t, d)) if d <= tol.on => {
                c.marks.push((t, i));
                // A curve can come back to the vertex where it starts.
                for end in [c.range.0, c.range.1] {
                    let far = (end - t).abs() > tol.clear && !c.curve.closed;
                    if far && dist(&input[0].sample(&edge, end)?.p, p) <= tol.on {
                        c.marks.push((end, i));
                    }
                }
            }
            Some(_) => {
                // A section curve runs on past its faces. No edge comes of it there.
                if let Some([a, b]) = c.section {
                    let r = 4.0 * tol.clear;
                    if !(input[0].reaches(a, p, r)? && input[1].reaches(b, p, r)?) {
                        continue;
                    }
                }
                let what = "a vertex almost meets an edge";
                return Err(Error::Touching { what, at: *p });
            }
            None => {}
        }
    }
    c.marks.sort_by(|a, b| a.0.total_cmp(&b.0));
    Ok(())
}

pub(crate) struct Stretch {
    pub range: (f64, f64),
    pub ends: [Option<usize>; 2],
}

/// Stretches of a carrier between its vertices.
pub(crate) fn stretches(c: &Carrier, tol: Tolerance) -> Vec<Stretch> {
    let whole = c.curve.closed && c.range.1 - c.range.0 >= c.curve.length() * (1.0 - 1e-12);
    let m = &c.marks;
    if m.is_empty() {
        return vec![Stretch {
            range: c.range,
            ends: [None; 2],
        }];
    }
    let mut out: Vec<Stretch> = m
        .windows(2)
        .map(|w| Stretch {
            range: (w[0].0, w[1].0),
            ends: [Some(w[0].1), Some(w[1].1)],
        })
        .collect();
    let (first, last) = (m[0], m[m.len() - 1]);
    if whole {
        // The start of a closed edge can be marked at both ends of its range.
        if m.len() == 1 || first.1 != last.1 {
            let range = (last.0, first.0 + c.curve.length());
            out.push(Stretch {
                range,
                ends: [Some(last.1), Some(first.1)],
            });
        }
    } else {
        out.push(Stretch {
            range: (c.range.0, first.0),
            ends: [None, Some(first.1)],
        });
        out.push(Stretch {
            range: (last.0, c.range.1),
            ends: [Some(last.1), None],
        });
    }
    let short = 1e-12 * c.curve.length();
    // An edge can start a hair beside its own vertex. Nothing lies between.
    out.retain(|s| {
        let stub = s.ends[0].is_none() || s.ends[1].is_none();
        s.range.1 - s.range.0 > if stub { tol.on.max(short) } else { short }
    });
    out
}

/// The fault of a curve that leaves a face at a place that is not a vertex.
const UNMARKED: &str = "curve crosses a face or an edge unmarked";

/// Work out what the result looks like along one stretch, and record an edge
/// if there is one.
#[allow(clippy::too_many_arguments)]
fn examine(
    input: &[Solid; 2],
    op: Op,
    c: &Carrier,
    s: Stretch,
    out: &mut Solid,
    pieces: &mut Vec<Piece>,
    notes: &mut Notes,
    tol: Tolerance,
) -> Result<()> {
    let edge = Edge {
        on: c.on,
        between: c.between.unwrap_or(c.on),
        curve: c.curve.clone(),
        range: s.range,
        ends: None,
    };
    let at = |k: f64| {
        let t = s.range.0 + k * (s.range.1 - s.range.0);
        Ok(out.sample(&edge, t)?.p)
    };
    let mut along: Option<[P; 3]> = None;
    // Overlapping carriers give the same stretch twice. Another that only
    // touches this one meets it in a point.
    for p in pieces.iter() {
        let same = match (p.edge.ends, s.ends) {
            (Some([a, b]), [Some(c), Some(d)]) => (a, b) == (c, d) || (a, b) == (d, c),
            (None, [None, None]) => true,
            _ => false,
        };
        if !same {
            continue;
        }
        let along = match &along {
            Some(along) => along,
            None => along.insert([at(0.5)?, at(0.37)?, at(0.71)?]),
        };
        let mut covers = true;
        for q in along {
            covers = covers
                && matches!(out.nearest_on(&p.edge, q, tol.clear)?, Some((_, d)) if d <= tol.on);
        }
        if covers {
            return Ok(());
        }
    }
    let mut last = Error::Inconsistent("nothing to classify");
    let mut best = None;
    let mut fewest = usize::MAX;
    for k in [0.5, 0.37, 0.71, 0.13] {
        let x = out.sample(&edge, s.range.0 + k * (s.range.1 - s.range.0))?;
        let reach = [s.range.0, s.range.1].map(|t| Ok(out.sample(&edge, t)?.p));
        let [from, to] = reach;
        match wedges_at(input, c, &x.p, &x.tangent, [from?, to?], tol) {
            Ok(None) => return Ok(()),
            Ok(Some(w)) => {
                // A solid can touch itself here by chance, so look elsewhere too.
                let rays = w.iter().map(|w| w.rays.len().max(2)).sum();
                if rays < fewest {
                    (best, fewest) = (Some((w, x)), rays);
                }
                if fewest == 4 {
                    break;
                }
            }
            // Where the solid touches itself, that need not mark the edges.
            Err(e @ (Error::Touching { .. } | Error::Inconsistent(UNMARKED))) => last = e,
            Err(e) => return Err(e),
        }
    }
    let Some((w, x)) = best else {
        return Err(last);
    };
    let (p, t) = (&x.p, &x.tangent);
    record(
        input, op, edge, c.touching, s.ends, w, p, t, tol, out, pieces, notes,
    )
}

/// Describe both solids around a point. `None` if a section curve has left one
/// of its faces there.
fn wedges_at(
    input: &[Solid; 2],
    c: &Carrier,
    p: &P,
    t: &P,
    ends: [P; 2],
    tol: Tolerance,
) -> Result<Option<[Wedges; 2]>> {
    let ends = Some(ends);
    let Some(faces) = c.section else {
        let place = |side: usize| input[side].locate(p, tol);
        let wedges = |side: usize| wedges(&input[side], place(side)?, p, t, ends, tol);
        return Ok(Some([wedges(0)?, wedges(1)?]));
    };
    // Off one of the faces, it does not matter what the other has there.
    let places = [0, 1].map(|side| input[side].place_on_face(faces[side], p, tol));
    if places.iter().any(|x| matches!(x, Ok(Place::Outside))) {
        return Ok(None);
    }
    let [a, b] = places;
    let (a, b) = (a?, b?);
    Ok(Some([
        wedges(&input[0], a, p, t, ends, tol)?,
        wedges(&input[1], b, p, t, ends, tol)?,
    ]))
}

/// One solid around a point of a curve with the direction `t`. An edge that is within
/// the tolerance at both `ends` of the curve runs along it, however they are turned.
pub(crate) fn wedges(
    s: &Solid,
    place: Place,
    p: &P,
    t: &P,
    ends: Option<[P; 2]>,
    tol: Tolerance,
) -> Result<Wedges> {
    let side = if t[0].abs() < 0.6 {
        [1.0, 0.0, 0.0]
    } else {
        [0.0, 1.0, 0.0]
    };
    let x = unit(&cross(&side, t));
    let y = cross(t, &x);
    let ray = |surface: usize, normal: P, dir: P| {
        let dir = unit(&dir);
        let step = 1e-4 * s.bounds.diagonal();
        let shape = &s.surfaces[surface].shape;
        let foot = shape.project(p);
        let rise = |step: f64| {
            let ahead = along(&along(p, -foot.distance, &foot.normal), step, &dir);
            let q = shape.project(&ahead);
            -q.distance * dot(&q.normal, &cross(t, &dir))
        };
        // The mean of both ways is much closer, but a freeform surface can bend
        // differently behind the point.
        let (rise, share) = if shape.kind == Kind::Spline {
            (rise(step), 1e-2)
        } else {
            (0.5 * (rise(step) + rise(-step)), 0.0)
        };
        let bend = 2.0 * rise / (step * step);
        Ray {
            bend,
            blur: (share * bend.abs()).max(shape.normal_change(p, step).powi(3) / step),
            angle: dot(&dir, &y).atan2(dot(&dir, &x)).rem_euclid(TAU),
            surface,
            dir,
            normal,
            material_after: dot(&cross(t, &dir), &normal) < 0.0,
        }
    };
    let mut rays = Vec::new();
    // The rays from an edge that runs along the whole curve, with the face.
    let mut rims: Vec<(usize, usize)> = Vec::new();
    if !matches!(place, Place::Inside | Place::Outside) {
        // Where the solid touches itself, several faces and edges run together.
        for (i, f) in s.faces.iter().enumerate() {
            let shape = &s.surfaces[f.surface].shape;
            if place != Place::Face(i)
                && (!f.bounds.touches_ball(p, tol.clear)
                    || shape.project(p).distance.abs() > tol.on
                    || s.place_on_face(i, p, tol)? != Place::Face(i))
            {
                continue;
            }
            let n = s.outward(f, p);
            if dot(&n, t).abs() > fit::now().sqrt().max(1e-6) {
                return Err(Error::Inconsistent(UNMARKED));
            }
            let d = cross(&n, t);
            rays.push(ray(f.surface, n, d));
            rays.push(ray(f.surface, n, scale(&d, &-1.0)));
        }
        for (e, edge) in s.edges.iter().enumerate() {
            let Some((at, _)) = s.nearest_on(edge, p, tol.on)? else {
                continue;
            };
            let along = s.sample(edge, at)?.tangent;
            let sine = norm(&cross(&along, t));
            // Whether it stays next to the curve all the way.
            let mut beside = sine < 0.1 && ends.is_some();
            for q in ends.iter().flatten() {
                beside = beside && s.nearest_on(edge, q, tol.on)?.is_some();
            }
            if sine > 4e-5 && !beside {
                if sine < 0.1 {
                    // It touches an edge here. Another place is easier to read.
                    let what = "an edge grazes an edge";
                    return Err(Error::Touching { what, at: *p });
                }
                return Err(Error::Inconsistent(UNMARKED));
            }
            let between = |f: &Face| edge.between.contains(&f.surface);
            for (i, f) in s.faces.iter().enumerate().filter(|(_, f)| between(f)) {
                for c in f.loops.iter().flatten().filter(|c| c.edge == e) {
                    let n = s.outward(f, p);
                    let way = if c.forward { 1.0 } else { -1.0 };
                    if beside {
                        rims.push((rays.len(), i));
                    }
                    rays.push(ray(f.surface, n, scale(&cross(&n, &along), &way)));
                }
            }
        }
    }
    // Between two of its edges here a face can be too narrow to count.
    let mut gone = vec![false; rays.len()];
    for (k, &(a, face)) in rims.iter().enumerate() {
        let facing =
            |&&(b, f): &&(usize, usize)| f == face && dot(&rays[a].dir, &rays[b].dir) < -0.9;
        for &(b, _) in rims[k + 1..].iter().filter(facing) {
            let beyond = |r: &Ray| {
                let q = along(p, tol.on + 1.1 * tol.clear, &r.dir);
                let foot = s.surfaces[r.surface].shape.project(&q);
                let q = along(&q, -foot.distance, &foot.normal);
                matches!(s.place_on_face(face, &q, tol), Ok(Place::Outside))
            };
            if beyond(&rays[a]) && beyond(&rays[b]) {
                (gone[a], gone[b]) = (true, true);
            }
        }
    }
    let mut gone = gone.into_iter();
    rays.retain(|_| gone.next() != Some(true));
    rays.sort_by(|a, b| a.angle.total_cmp(&b.angle));
    Ok(Wedges {
        rays,
        full: place == Place::Inside,
    })
}

impl Wedges {
    /// Whether there is material just after a ray's position.
    fn after(&self, at: &Ray) -> bool {
        let n = self.rays.len();
        let (up_to, _) = self.count(at);
        // Rays that coincide are in no order, but each of them goes into the
        // material or out of it. Count from one that stands alone.
        let alone = self.rays.iter().find(|r| self.count(r).1 == 1);
        match alone.or(self.rays.first()) {
            None => self.full,
            Some(r) => {
                let between = up_to + n - self.count(r).0;
                r.material_after == between.is_multiple_of(2)
            }
        }
    }

    /// How many rays come up to the position of `at`, and how many are there.
    fn count(&self, at: &Ray) -> (usize, usize) {
        let order = |r: &Ray| r.order(at);
        let up_to = self.rays.iter().filter(|r| order(r) != Ordering::Greater);
        let there = self.rays.iter().filter(|r| order(r) == Ordering::Equal);
        (up_to.count(), there.count())
    }
}

/// Put the faces around a point in order, and give those that touch along a line
/// the same place.
///
/// Two faces that start out at an angle and bend back towards each other enclose
/// a lens. If it is no thicker than the tolerance, what they do beyond it counts.
/// One face can meet a second in such a lens and still leave a third at a clear
/// angle, so every two are compared by themselves.
fn align(w: &mut [Wedges; 2], p: &P, size: f64, tol: Tolerance) -> Result<()> {
    let mut all: Vec<&mut Ray> = w.iter_mut().flat_map(|w| &mut w.rays).collect();
    all.sort_by(|a, b| a.angle.total_cmp(&b.angle));
    let n = all.len();
    // Which of them share a place, and which come before which others.
    let mut place: Vec<usize> = (0..n).collect();
    let mut before = vec![vec![false; n]; n];
    for j in 1..n {
        for i in 0..j {
            match all[i].beside(all[j], p, size, tol)? {
                Ordering::Less => before[i][j] = true,
                Ordering::Greater => before[j][i] = true,
                Ordering::Equal => {
                    let (old, new) = (place[j], place[i]);
                    place.iter_mut().for_each(|x| {
                        if *x == old {
                            *x = new;
                        }
                    });
                }
            }
        }
    }
    let mut left: Vec<usize> = (0..n).collect();
    let mut rank = 0;
    while !left.is_empty() {
        let first = |i: &&usize| {
            let clash = |j: &usize, k: &usize| place[*j] != place[**i] && before[*j][*k];
            let same = |k: &&usize| place[**k] == place[**i];
            !left
                .iter()
                .filter(same)
                .any(|k| left.iter().any(|j| clash(j, k)))
        };
        let Some(&next) = left.iter().find(first) else {
            return Err(Error::Tangent { at: *p });
        };
        for &i in left.iter().filter(|&&i| place[i] == place[next]) {
            (all[i].angle, all[i].bend) = (rank as f64, 0.0);
        }
        left.retain(|&i| place[i] != place[next]);
        rank += 1;
    }
    Ok(())
}

/// Combine the wedges of both solids and keep the edge if one results.
#[allow(clippy::too_many_arguments)]
fn record(
    input: &[Solid; 2],
    op: Op,
    mut edge: Edge,
    touching: bool,
    ends: [Option<usize>; 2],
    mut w: [Wedges; 2],
    p: &P,
    t: &P,
    tol: Tolerance,
    out: &mut Solid,
    pieces: &mut Vec<Piece>,
    notes: &mut Notes,
) -> Result<()> {
    // Bring directions just below a full turn next to those just above zero.
    for w in &mut w {
        for r in w.rays.iter_mut().filter(|r| r.angle > TAU - UNCLEAR_ANGLE) {
            r.angle -= TAU;
        }
    }
    align(&mut w, p, input[0].bounds.diagonal(), tol)?;
    w.iter_mut().for_each(|w| w.rays.sort_by(Ray::order));
    let mut all: Vec<Ray> = w.iter().flat_map(|w| w.rays.iter().copied()).collect();
    all.sort_by(Ray::order);
    let rays = all.clone();
    all.dedup_by(|b, a| a.order(b) == Ordering::Equal);
    let state = |at: &Ray| op.apply(w[0].after(at), w[1].after(at));
    let mut left: Vec<(Ray, bool)> = Vec::new();
    for (i, r) in all.iter().enumerate() {
        let before = &all[(i + all.len() - 1) % all.len()];
        let (was, is) = (state(before), state(r));
        if was != is {
            left.push((*r, is));
        }
    }
    // Where just one of two touching surfaces runs on, rates exist. Else both or
    // neither do, and moving them opens or closes a gap with two sides at once.
    let mut kinks = leaving(input, &edge, &rays, p);
    if touching {
        kinks.extend(slipping(&input[0], &rays, [p, t]));
    }
    if !kinks.is_empty() && (left.len() != 2 || !touching) {
        add_kinks(out, &kinks);
        for k in ALONG {
            let t = edge.range.0 + k * (edge.range.1 - edge.range.0);
            notes.spots.push(Spot {
                at: input[0].sample(&edge, t)?.p,
                tangent: touching || left.len() != 2,
                line: !touching,
            });
        }
    } else if !kinks.is_empty() {
        for k in ALONG {
            let t = edge.range.0 + k * (edge.range.1 - edge.range.0);
            let at = input[0].sample(&edge, t)?.p;
            notes.contacts.push(Contact {
                at,
                normal: input[0].surfaces[edge.on[0]].shape.project(&at).normal,
                kinks: kinks.clone(),
            });
        }
    }
    if left.is_empty() {
        return Ok(());
    }
    // Each stretch of material around the curve has its own edge. There are
    // several where the result touches itself.
    let first = left.iter().position(|r| r.1).unwrap();
    left.rotate_left(first);
    edge.ends = match ends {
        [Some(a), Some(b)] => Some([a, b]),
        [None, None] if edge.curve.closed => None,
        // One smooth face runs across, whatever the curve does.
        _ if left.chunks(2).all(|w| w[0].0.surface == w[1].0.surface) => return Ok(()),
        _ if beside_edge(input, &edge, tol)? => return Ok(()),
        _ => return Err(Error::Inconsistent("an edge ends in open space")),
    };
    for w in left.chunks(2) {
        if w[0].0.surface != w[1].0.surface {
            let id = pieces.len();
            pieces.push(piece(id, edge.clone(), [w[0], w[1]], &all, p, t, out)?);
        }
    }
    Ok(())
}

/// Whether two surfaces that cross along a curve stay within the tolerance of each
/// other from there to an edge where they meet as well. That edge stands for both.
fn beside_edge(input: &[Solid; 2], edge: &Edge, tol: Tolerance) -> Result<bool> {
    let size = input[0].bounds.union(&input[1].bounds).diagonal();
    let shapes = edge.on.map(|s| &input[0].surfaces[s].shape);
    let off = |p: &P| shapes.map(|s| s.project(p).distance.abs());
    let middle = 0.5 * (edge.range.0 + edge.range.1);
    let p = input[0].sample(edge, middle)?.p;
    for s in input {
        for e in &s.edges {
            let Some((t, d)) = s.nearest_on(e, &p, 0.01 * size)? else {
                continue;
            };
            let q = s.sample(e, t)?.p;
            if d <= tol.clear || off(&q).iter().any(|d| *d > tol.on) {
                continue;
            }
            // Between the two, compare the surfaces where one of them is.
            let mut together = true;
            for k in 1..8 {
                let m = along(&p, k as f64 / 8.0, &sub(&q, &p));
                let foot = shapes[0].project(&m);
                let m = along(&m, -foot.distance, &foot.normal);
                together = together && off(&m)[1] <= tol.on;
            }
            if together {
                return Ok(true);
            }
        }
    }
    Ok(false)
}

/// The edge between two faces with the material that lies between them.
fn piece(
    id: usize,
    mut edge: Edge,
    faces: [(Ray, bool); 2],
    all: &[Ray],
    p: &P,
    t: &P,
    out: &Solid,
) -> Result<Piece> {
    let [(a, _), (b, _)] = faces;
    let uses = faces.map(|(r, after)| {
        let normal = if after == r.material_after {
            r.normal
        } else {
            scale(&r.normal, &-1.0)
        };
        let own = out.surfaces[r.surface].shape.project(p).normal;
        let forward = dot(&cross(&normal, t), &r.dir) > 0.0;
        ((r.surface, dot(&own, &normal) > 0.0), forward)
    });
    // Define the edge by the two faces that meet there, or if they are tangent
    // by whichever surfaces through it cross most squarely. An edge that already lies
    // between these two keeps its definition, because they can be tangent elsewhere on it.
    let between = [a.surface, b.surface];
    let known = between.iter().all(|s| edge.between.contains(s)) && edge.has_helper();
    edge.between = between;
    let normal = |s: usize| out.surfaces[s].shape.project(p).normal;
    let sine = |on: [usize; 2]| norm(&cross(&normal(on[0]), &normal(on[1])));
    let mut on = if known { edge.on } else { edge.between };
    if sine(on) < 1e-3 {
        let mut through: Vec<usize> = all.iter().map(|r| r.surface).chain(edge.on).collect();
        through.sort();
        through.dedup();
        for (i, &a) in through.iter().enumerate() {
            for &b in &through[i + 1..] {
                if sine([a, b]) > sine(on) * (1.0 + 1e-9) {
                    on = [a, b];
                }
            }
        }
        // Rounding moves the edge by this much more than it moves the surfaces.
        if sine(on) * fit::now() < 2e-16 {
            return Err(Error::Tangent { at: *p });
        }
    }
    if edge.on != on {
        let mut c = (*edge.curve).clone();
        c.sign = dot(&cross(&normal(on[0]), &normal(on[1])), t).signum();
        edge.on = on;
        edge.curve = Arc::new(c);
    }
    Ok(Piece {
        id,
        from: None,
        edge,
        uses,
    })
}

/// The parameters that move some further surface off an edge that it runs
/// through. Area then changes differently in their two directions.
fn leaving(input: &[Solid; 2], edge: &Edge, rays: &[Ray], p: &P) -> Vec<Kink> {
    let mut others: Vec<usize> = rays.iter().map(|r| r.surface).collect();
    others.sort();
    others.dedup();
    others.retain(|s| !edge.on.contains(s));
    let mut out: Vec<Kink> = Vec::new();
    if others.is_empty() {
        return out;
    }
    let table = &input[0];
    for s in others {
        let [(na, ra), (nb, rb), (n, r)] = table.normal_rates([edge.on[0], edge.on[1], s], p);
        let t = cross(&na, &nb);
        for k in 0..r.len() {
            let Some(w) = solve3(&[na, nb, t], [ra[k], rb[k], 0.0]) else {
                continue;
            };
            let known = out.iter().any(|q| q.parameter == k);
            if known || (dot(&n, &w) - r[k]).abs() <= 1e-9 * (1.0 + norm(&w)) {
                continue;
            }
            out.push(Kink {
                parameter: k,
                volume: false,
                between: [edge.on[0], s].map(|s| table.surfaces[s].name.clone()),
            });
        }
    }
    out
}

/// The parameters that let faces which touch along a line change places beside it, though
/// they stay in touch as far as speeds tell. Area then changes at once in both of their
/// directions.
fn slipping(table: &Solid, rays: &[Ray], [p, t]: [&P; 2]) -> Vec<Kink> {
    let size = table.bounds.diagonal();
    let mut all: Vec<usize> = rays.iter().map(|r| r.surface).collect();
    all.sort();
    all.dedup();
    let mut out: Vec<Kink> = Vec::new();
    for (i, &a) in all.iter().enumerate() {
        for &b in &all[..i] {
            let on = [a, b].map(|s| &table.surfaces[s]);
            let [n, m] = on.map(|s| s.shape.project(p).normal);
            if norm(&cross(&n, &m)) > 1e-6 {
                continue;
            }
            let across = unit(&cross(&n, t));
            for k in 0..table.parameters_of([a, b]) {
                let known = out.iter().any(|q| q.parameter == k);
                let moves = |s: &&SurfaceRecord| {
                    let mut numbers = (0..s.shape.size()).map(|i| s.source.param(i));
                    numbers.any(|x| x.d.get(k).is_some_and(|d| *d != 0.0) || x.bent(k) != 0.0)
                };
                if known || !on.iter().any(moves) {
                    continue;
                }
                let way: Vec<f64> = (0..=k).map(|i| (i == k) as u8 as f64).collect();
                let heights = slip::heights(&on, &way, p, [&n, &across], size);
                if heights.and_then(|h| slip::strip(&h[0], &h[1])) != Some(0.0) {
                    out.push(Kink {
                        parameter: k,
                        volume: false,
                        between: on.map(|s| s.name.clone()),
                    });
                }
            }
        }
    }
    out
}

/// Take over kinks of parameters that have none yet.
fn add_kinks(out: &mut Solid, more: &[Kink]) {
    for k in more {
        if !out.kinks.iter().any(|q| q.parameter == k.parameter) {
            out.kinks.push(k.clone());
        }
    }
}

/// Where one of two touching surfaces runs on and the other ends behind it, all
/// rates exist. They no longer do if a later face cuts through that line.
fn note_uncovered(out: &mut Solid, contacts: &[Contact], tol: Tolerance) -> Result<()> {
    for c in contacts {
        for i in 0..out.edges.len() {
            let e = &out.edges[i];
            if !e.curve.bounds(e.range).touches_ball(&c.at, tol.clear) {
                continue;
            }
            let flat = |s: &usize| {
                let n = out.surfaces[*s].shape.project(&c.at).normal;
                norm(&cross(&n, &c.normal)) < 1e-6
            };
            if !e.between.iter().all(flat) && out.nearest_on(e, &c.at, tol.on)?.is_some() {
                add_kinks(out, &c.kinks);
                break;
            }
        }
    }
    Ok(())
}

impl Piece {
    /// The sides of surfaces that meet here.
    fn sides(&self) -> [Side; 2] {
        let mut s = self.uses.map(|u| u.0);
        s.sort();
        s
    }

    fn reversed(&self) -> Piece {
        let e = &self.edge;
        let len = e.curve.length();
        let mut range = (len - e.range.1, len - e.range.0);
        if range.0 < 0.0 && e.curve.closed {
            range = (range.0 + len, range.1 + len);
        }
        Piece {
            id: self.id,
            from: None,
            edge: Edge {
                on: e.on,
                between: e.between,
                curve: Arc::new(e.curve.reversed()),
                range,
                ends: e.ends.map(|[a, b]| [b, a]),
            },
            uses: self.uses.map(|(side, forward)| (side, !forward)),
        }
    }
}

/// Merge edges that continue each other between the same two faces.
fn join_smooth(
    table: &Solid,
    mut pieces: Vec<Piece>,
    points: &[P],
    mut fans: Vec<Fan>,
    tol: Tolerance,
) -> Result<Vec<Piece>> {
    // Where three pieces or more meet, none is joined.
    let mut meeting = vec![0; points.len()];
    for p in &pieces {
        let [a, b] = p.edge.ends.unwrap_or([usize::MAX; 2]);
        for v in [Some(a), (a != b).then_some(b)].into_iter().flatten() {
            if let Some(n) = meeting.get_mut(v) {
                *n += 1;
            }
        }
    }
    for (v, count) in meeting.into_iter().enumerate() {
        if fans.is_empty() && !matches!(count, 1 | 2) {
            continue;
        }
        let here: Vec<usize> = (0..fans.len()).filter(|&i| fans[i].at == v).collect();
        if here.is_empty() {
            let ends = |p: &Piece| p.edge.ends.is_some_and(|e| e.contains(&v));
            let at: Vec<usize> = (0..pieces.len()).filter(|&i| ends(&pieces[i])).collect();
            join_at(table, &mut pieces, &at, v, false, tol)?;
        }
        for i in here {
            let mut ids = fans[i].pieces;
            ids.sort();
            let mut at: Vec<usize> = (0..pieces.len())
                .filter(|&i| ids.contains(&pieces[i].id))
                .collect();
            at.dedup();
            let count = pieces.len();
            join_at(table, &mut pieces, &at, v, true, tol)?;
            if let ([_, _], true) = (&at[..], pieces.len() < count) {
                // The first of the two now stands for both.
                let left = |id: usize| pieces.iter().any(|p| p.id == id);
                let (kept, gone) = if left(ids[0]) {
                    (ids[0], ids[1])
                } else {
                    (ids[1], ids[0])
                };
                for f in &mut fans {
                    f.pieces
                        .iter_mut()
                        .filter(|p| **p == gone)
                        .for_each(|p| *p = kept);
                }
            }
        }
    }
    Ok(pieces)
}

/// Pieces that end at a vertex and belong to one of several parts of the result
/// that touch there. One piece can be named twice.
struct Fan {
    at: usize,
    pieces: [usize; 2],
}

/// Join the pieces `at` vertex `v` if there are two that continue each other, or
/// one that comes back to it. `told` says that no others matter.
fn join_at(
    table: &Solid,
    pieces: &mut Vec<Piece>,
    at: &[usize],
    v: usize,
    told: bool,
    tol: Tolerance,
) -> Result<()> {
    match *at {
        [i] if pieces[i].edge.ends == Some([v, v]) && !pieces[i].edge.pinned(0) => {
            let e = &pieces[i].edge;
            let (a, b) = (table.sample(e, e.range.0)?, table.sample(e, e.range.1)?);
            if dot(&a.tangent, &b.tangent) > 1.0 - 1e-9 {
                let ring = close_up(table, e)?;
                pieces[i].edge = ring;
                pieces[i].from = None;
            }
        }
        [i, j] if pieces[i].sides() == pieces[j].sides() => {
            let start = |p: &Piece| p.edge.ends.unwrap()[0] == v;
            let a = if start(&pieces[i]) {
                pieces[i].reversed()
            } else {
                pieces[i].clone()
            };
            let b = if start(&pieces[j]) {
                pieces[j].clone()
            } else {
                pieces[j].reversed()
            };
            let (x, y) = (
                table.sample(&a.edge, a.edge.range.1)?,
                table.sample(&b.edge, b.edge.range.0)?,
            );
            let more = samples(table, &b.edge)?;
            let off = |s: usize, p: &P| table.surfaces[s].shape.project(p).distance.abs();
            let strays =
                |x: &crate::curve::Sample| a.edge.on.iter().any(|&s| off(s, &x.p) > tol.on);
            // Two surfaces that are tangent at the vertex need it as an end, and so does
            // one that has its own end there.
            let end = |s: &usize| table.surfaces[*s].shape.is_tip(&x.p);
            let junction = a.edge.pinned(1) || b.edge.pinned(0) || a.edge.on.iter().any(end);
            if junction || dot(&x.tangent, &y.tangent) < 1.0 - 1e-9 || more.iter().any(strays) {
                return Ok(());
            }
            let mut samples = samples(table, &a.edge)?;
            samples.extend(more.into_iter().skip(1));
            let curve = Curve::through(
                &a.edge.curve,
                &samples,
                false,
                [a.edge.pinned(0), b.edge.pinned(1)],
            );
            let ends = Some([a.edge.ends.unwrap()[0], b.edge.ends.unwrap()[1]]);
            let mut edge = Edge {
                on: a.edge.on,
                between: a.edge.between,
                range: (0.0, curve.length()),
                curve: Arc::new(curve),
                ends,
            };
            if edge.ends.is_some_and(|e| e[0] == e[1]) && !edge.pinned(0) {
                let (p, q) = (&samples[0], &samples[samples.len() - 1]);
                let w = edge.ends.unwrap()[0];
                // Being told about `v` says nothing about the far end.
                let busy = !(told && w == v)
                    && pieces.iter().enumerate().any(|(k, p)| {
                        k != i && k != j && p.edge.ends.is_some_and(|e| e.contains(&w))
                    });
                if !busy && dot(&p.tangent, &q.tangent) > 1.0 - 1e-9 {
                    edge = close_up(table, &edge)?;
                }
            }
            pieces[i] = Piece {
                edge,
                from: None,
                ..a
            };
            pieces.remove(j);
        }
        _ => {}
    }
    Ok(())
}

fn samples(table: &Solid, e: &Edge) -> Result<Vec<crate::curve::Sample>> {
    Solid::spans(e)
        .iter()
        .map(|&t| table.sample(e, t))
        .collect()
}

/// Turn an edge that returns to its start into a closed edge with no vertex.
fn close_up(table: &Solid, e: &Edge) -> Result<Edge> {
    let mut s = samples(table, e)?;
    let last = s.len() - 1;
    s[last] = s[0];
    let curve = Curve::through(&e.curve, &s, true, [false; 2]);
    Ok(Edge {
        on: e.on,
        between: e.between,
        range: (0.0, curve.length()),
        curve: Arc::new(curve),
        ends: None,
    })
}

/// Build faces from the edges of the result. Returns pieces that must be joined
/// first, if there are any.
fn assemble(
    input: &[Solid; 2],
    apart: &[Apart; 2],
    op: Op,
    out: &mut Solid,
    pieces: &[Piece],
    points: &[P],
    tol: Tolerance,
) -> Result<Vec<Fan>> {
    let mut sides: BTreeMap<Side, Vec<Coedge>> = BTreeMap::new();
    for (i, s) in input.iter().enumerate() {
        for f in &s.faces {
            let flipped = op == Op::Difference && i == 1;
            sides
                .entry((f.surface, (f.sense > 0.0) != flipped))
                .or_default();
        }
    }
    let intact = intact(input, apart, pieces);
    let mut staying: HashMap<Side, Vec<Source>> = HashMap::new();
    let mut around: HashMap<usize, Bounds> = HashMap::new();
    for (i, s) in input.iter().enumerate() {
        let flipped = op == Op::Difference && i == 1;
        for (k, f) in s.faces.iter().enumerate() {
            let b = around.entry(f.surface).or_insert_with(Bounds::empty);
            *b = b.union(&f.bounds);
            if intact[i][k] && apart[i].edges[f.loops[0][0].edge] == Some(true) {
                let side = (f.surface, (f.sense > 0.0) != flipped);
                staying.entry(side).or_default().push((i, k));
            }
        }
    }
    let mut known: HashMap<usize, usize> = HashMap::new();
    let mut placed: HashMap<Source, usize> = HashMap::new();
    // Where a coedge was already part of a face: the solid, the face and its
    // place there.
    let mut before: HashMap<(usize, bool), [usize; 3]> = HashMap::new();
    for p in pieces {
        let edge = out.edges.len();
        for (k, (side, forward)) in p.uses.into_iter().enumerate() {
            if let Some((solid, e)) = p.from {
                let (face, at, _) = apart[solid].uses[e][k];
                placed.insert((solid, e), edge);
                if intact[solid][face] {
                    continue;
                }
                before.insert((edge, forward), [solid, face, at]);
            }
            sides
                .entry(side)
                .or_default()
                .push(Coedge { edge, forward });
        }
        let ends = p.edge.ends.map(|e| {
            e.map(|v| {
                *known.entry(v).or_insert_with(|| {
                    out.vertices.push(Vertex {
                        p: points[v],
                        on: vec![],
                    });
                    out.vertices.len() - 1
                })
            })
        });
        out.edges.push(Edge {
            ends,
            ..p.edge.clone()
        });
    }
    let moved = out.clear_poles()?;
    for ((surface, outward), coedges) in sides {
        let sense = if outward { 1.0 } else { -1.0 };
        let made = out.faces.len();
        for &(i, k) in staying.get(&(surface, outward)).into_iter().flatten() {
            let f = &input[i].faces[k];
            let flipped = op == Op::Difference && i == 1;
            let edge = |e: usize| placed[&(i, e)];
            let copy = |c: &Coedge| Coedge {
                edge: edge(c.edge),
                forward: c.forward != flipped,
            };
            let loops = f.loops.iter();
            let loops = loops.map(|l| turned(l.iter().map(copy).collect(), flipped));
            let (loops, order) = in_order(loops.collect());
            let mut new = Face {
                sense,
                loops,
                ..f.clone()
            };
            if moved[surface] {
                new.base = out.base_of(&new)?;
            } else if let Some(o) = f.outline.get().filter(|_| !flipped) {
                if order.is_sorted() {
                    new.outline = Arc::new(o.renumbered(edge)).into();
                } else if !out.surfaces[surface].shape.is_tube() {
                    let part = o.part(order.into_iter());
                    new.outline = Arc::new(part.renumbered(edge)).into();
                }
            }
            out.faces.push(new);
        }
        let s = &out.surfaces[surface].shape;
        // A cone's tip can only be kept from a face that has it.
        let faces = || input.iter().flat_map(|s| &s.faces);
        let had = s.tip().is_none() || faces().any(|f| f.surface == surface && f.base);
        // Faces of such a surface stay all together, and the base with them.
        let free = !staying.contains_key(&(surface, outward));
        let base =
            s.has_base() && free && had && holds(input, op, surface, sense, &s.base_side(), tol)?;
        let bounds = around[&surface];
        let loops = link(out, &coedges, surface, sense)?;
        let known = |c: &Coedge| {
            let [solid, face, at] = *before.get(&(c.edge, c.forward))?;
            let outline = input[solid].faces[face].outline.get();
            Some(&outline.filter(|_| !moved[surface])?.sides()[at])
        };
        split_face(
            out,
            Face {
                surface,
                sense,
                loops,
                base,
                bounds,
                outline: Default::default(),
            },
            known,
        )?;
        // `split_face` puts faces in the order of their outer loops.
        if out.faces.len() > made + 1 {
            let first = out.faces[made..].iter().map(|f| first_edge(out, f));
            let first = first.collect::<Result<Vec<usize>>>()?;
            let mut faces: Vec<_> = first.into_iter().zip(out.faces.split_off(made)).collect();
            faces.sort_by_key(|f| f.0);
            out.faces.extend(faces.into_iter().map(|f| f.1));
        }
    }
    let places: HashMap<usize, usize> = known.into_iter().map(|(p, v)| (v, p)).collect();
    let mut more = Vec::new();
    for (v, fan) in out.part_corners() {
        // Another part touches an edge here, and the edge runs on.
        let mut ids = fan.iter().map(|f| f.0);
        let (Some(i), Some(j), None) = (ids.next(), ids.next(), ids.next()) else {
            continue;
        };
        let leaving = |k: usize| -> Result<P> {
            let (e, end) = (&out.edges[fan[k].0], fan[k].1);
            let t = [e.range.0, e.range.1][end];
            Ok(scale(&out.sample(e, t)?.tangent, &[1.0, -1.0][end]))
        };
        // Two surfaces that are tangent at the vertex need it as an end.
        let junction = fan.iter().any(|f| out.edges[f.0].pinned(f.1));
        let same = !junction && pieces[i].sides() == pieces[j].sides();
        if same && dot(&leaving(0)?, &leaving(1)?) < -1.0 + 1e-9 {
            let pieces = [i, j].map(|i| pieces[i].id);
            more.push(Fan {
                at: places[&v],
                pieces,
            });
        }
    }
    if !more.is_empty() {
        return Ok(more);
    }
    // A vertex where nothing changed is fixed by the same surfaces as before.
    let mut same: Vec<Option<Option<Source>>> = vec![None; out.vertices.len()];
    let mut meeting: Vec<Vec<usize>> = vec![vec![]; out.vertices.len()];
    for (i, (e, p)) in out.edges.iter().zip(pieces).enumerate() {
        for (k, &v) in e.ends.iter().flatten().enumerate() {
            if meeting[v].last() != Some(&i) {
                meeting[v].push(i);
            }
            let old = |(solid, e): Source| {
                let edge: &Edge = &input[solid].edges[e];
                edge.ends.map(|v| (solid, v[k]))
            };
            let was = p.from.and_then(old);
            let agreed = same[v].is_none_or(|w| w == was);
            same[v] = Some(was.filter(|_| agreed));
        }
    }
    for (i, was) in same.into_iter().enumerate() {
        if let Some((solid, v)) = was.flatten() {
            out.vertices[i].on = input[solid].vertices[v].on.clone();
            continue;
        }
        out.vertices[i].on = defining(input, out, i, &meeting[i], tol)?;
        out.note_split(i);
    }
    Ok(more)
}

/// Which faces of the two solids no change reaches, so that they stay or go as
/// they are.
fn intact(input: &[Solid; 2], apart: &[Apart; 2], pieces: &[Piece]) -> [Vec<bool>; 2] {
    let left: HashSet<Source> = pieces.iter().filter_map(|p| p.from).collect();
    let mut out = [0, 1].map(|i| {
        let faces = input[i].faces.iter().zip(&apart[i].faces);
        // An edge that stays can still have been joined to another.
        let mut whole = faces.map(|(f, whole)| {
            let mut edges = f.loops.iter().flatten().map(|c| c.edge);
            *whole && edges.all(|e| apart[i].edges[e] == Some(left.contains(&(i, e))))
        });
        whole.by_ref().collect::<Vec<bool>>()
    });
    // Faces on a surface that closes up are told apart together.
    for (surface, s) in input[0].surfaces.iter().enumerate() {
        if !s.shape.has_base() {
            continue;
        }
        let on = |i: usize| {
            let faces = input[i].faces.iter().enumerate();
            faces.filter(|f| f.1.surface == surface).map(|f| f.0)
        };
        if [0, 1].iter().any(|&i| on(i).any(|f| !out[i][f])) {
            for i in [0, 1] {
                for f in on(i) {
                    out[i][f] = false;
                }
            }
        }
    }
    out
}

/// A loop as it is, or followed the other way.
fn turned(mut l: Vec<Coedge>, back: bool) -> Vec<Coedge> {
    if back {
        l.reverse();
    }
    l
}

/// The edge at which the outer loop of a face starts. The part of a surface that
/// contains its base has none, and comes last.
fn first_edge(out: &Solid, f: &Face) -> Result<usize> {
    let s = &out.surfaces[f.surface].shape;
    let start = |i: usize| f.loops[i][0].edge;
    match f.loops.len() {
        _ if f.base => return Ok(usize::MAX),
        0 => return Ok(usize::MAX),
        1 => return Ok(start(0)),
        _ if s.is_tube() => return Ok(start(0)),
        _ => {}
    }
    let coedges: Vec<Coedge> = f.loops.iter().flatten().copied().collect();
    let outline = out.outline_of(f)?;
    let mut from = 0;
    for (i, l) in f.loops.iter().enumerate() {
        let sides = from..from + l.len();
        from += l.len();
        if opens(out, s, f.sense, &outline, sides, &coedges)?.0 {
            return Ok(start(i));
        }
    }
    Err(Error::Inconsistent("face has no outer boundary"))
}

/// Loops as `link` would find them: each starts at its first edge, and the one
/// with the first edge of all comes first. Also where each coedge was.
fn in_order(loops: Vec<Vec<Coedge>>) -> (Vec<Vec<Coedge>>, Vec<usize>) {
    let mut start = 0;
    let mut out: Vec<Vec<(Coedge, usize)>> = Vec::new();
    for l in loops {
        let mut l: Vec<(Coedge, usize)> = l.into_iter().zip(start..).collect();
        start += l.len();
        let first = (0..l.len()).min_by_key(|&i| l[i].0.edge);
        l.rotate_left(first.unwrap_or(0));
        out.push(l);
    }
    out.sort_by_key(|l| l.first().map(|c| c.0.edge));
    let order = out.iter().flatten().map(|c| c.1).collect();
    let loops = out.iter().map(|l| l.iter().map(|c| c.0).collect());
    (loops.collect(), order)
}

/// Add the faces of an outward-facing surface that these coedges enclose.
pub(crate) fn close_face(out: &mut Solid, surface: usize, coedges: &[Coedge]) -> Result<()> {
    let loops = link(out, coedges, surface, 1.0)?;
    let bounds = out.edge_bounds(&loops);
    let face = crate::primitive::face(surface, loops, bounds);
    split_face(out, face, |_| None)
}

/// Whether a point of a surface is on the result's boundary, facing `sense`.
fn holds(
    input: &[Solid; 2],
    op: Op,
    surface: usize,
    sense: f64,
    p: &P,
    tol: Tolerance,
) -> Result<bool> {
    // Without a face there, it does not matter what else the point touches.
    let mut near = false;
    for s in input {
        for i in (0..s.faces.len()).filter(|&i| s.faces[i].surface == surface) {
            near = near || s.reaches(i, p, 4.0 * tol.clear)?;
        }
    }
    if !near {
        return Ok(false);
    }
    let n = input[0].surfaces[surface].shape.project(p).normal;
    // Material just above and just below the surface.
    let mut sides = [[false; 2]; 2];
    for (s, side) in input.iter().zip(&mut sides) {
        let touches = |place: &Place| match place {
            Place::Face(i) => s.faces[*i].surface != surface,
            Place::Edge(e) => !s.edges[*e].between.contains(&surface),
            _ => false,
        };
        let mut place = s.locate(p, tol)?;
        if touches(&place) {
            // The solids only touch here. What counts is the surface around it.
            let shape = &input[0].surfaces[surface].shape;
            let step = 1e-3 * s.bounds.diagonal();
            let x = unit(&cross(
                &n,
                &[0, 1, 2].map(|k| (n[k].abs() < 0.6) as u8 as f64),
            ));
            let y = cross(&n, &x);
            let mut around = Vec::new();
            for k in 0..8 {
                let turn = 0.3 + TAU * k as f64 / 8.0;
                if let Some(q) = shape.beside_point(p, turn, step) {
                    around.push(s.locate(&q, tol)?);
                    continue;
                }
                let (sin, cos) = turn.sin_cos();
                let q = along(&along(p, step * cos, &x), step * sin, &y);
                let foot = shape.project(&q);
                around.push(s.locate(&along(&q, -foot.distance, &foot.normal), tol)?);
            }
            place = around[0];
            if around.iter().any(|x| *x != place) || touches(&place) {
                let what = "a coordinate pole meets a face";
                return Err(Error::Touching { what, at: *p });
            }
        }
        *side = match place {
            Place::Inside => [true; 2],
            Place::Outside => [false; 2],
            Place::Face(i) => {
                let up = dot(&s.outward(&s.faces[i], p), &n) > 0.0;
                [!up, up]
            }
            Place::Edge(_) => {
                let what = "a coordinate pole meets an edge";
                return Err(Error::Touching { what, at: *p });
            }
        };
    }
    let above = op.apply(sides[0][0], sides[1][0]);
    let below = op.apply(sides[0][1], sides[1][1]);
    Ok(above != below && below == (sense > 0.0))
}

/// The three surfaces that fix a point best, by their normals there. `None` if no three do.
pub(crate) fn steadiest(n: &[P]) -> Option<[usize; 3]> {
    let mut best = (1e-9, None);
    for i in 0..n.len() {
        for j in 0..i {
            for k in 0..j {
                let det = dot(&n[i], &cross(&n[j], &n[k])).abs();
                if det > best.0 * (1.0 + 1e-9) {
                    best = (det, Some([k, j, i]));
                }
            }
        }
    }
    best.1
}

/// The surfaces that meet at a vertex. A well-conditioned three come first, or
/// the two that are tangent at a junction. Where an edge grazes a surface, a plane
/// is added across the edge. `edges` are those that end there.
fn defining(
    input: &[Solid; 2],
    s: &mut Solid,
    vertex: usize,
    edges: &[usize],
    tol: Tolerance,
) -> Result<Vec<usize>> {
    let mut on: Vec<usize> = Vec::new();
    for &e in edges {
        for i in s.edges[e].on {
            if !on.contains(&i) {
                on.push(i);
            }
        }
    }
    let p = s.vertices[vertex].p;
    // A tip has no normal. The solid that has it knows what fixes it.
    let tip = on
        .iter()
        .copied()
        .find(|&i| s.surfaces[i].shape.is_sharp(&p));
    on.retain(|&i| !s.surfaces[i].shape.is_sharp(&p));
    if let Some(tip) = tip {
        let known = input.iter().flat_map(|s| &s.vertices);
        for v in known.filter(|v| dist(&v.p, &p) <= tol.on) {
            for &i in &v.on {
                if !on.contains(&i) && !s.surfaces[i].shape.is_sharp(&p) {
                    on.push(i);
                }
            }
        }
        let fixed = {
            let normal = |&i: &usize| s.surfaces[i].shape.project(&p).normal;
            steadiest(&on.iter().map(normal).collect::<Vec<P>>()).is_some()
        };
        if !fixed {
            // Else it goes where the tip goes.
            let first = s.surfaces.len();
            let planes = follow_tip(&s.surfaces[tip], &p);
            s.surfaces.extend(planes);
            on.splice(0..0, first..first + 3);
        }
    }
    let n: Vec<P> = on
        .iter()
        .map(|&i| s.surfaces[i].shape.project(&p).normal)
        .collect();
    let round = |i: &&usize| s.surfaces[**i].shape.round_ends().contains(&p);
    if let ([a, b], Some(&i)) = (&n[..], on.iter().find(round)) {
        // An edge that runs over the end of a surface is divided there.
        let way = cross(a, b);
        let steep = |r: &SurfaceRecord| dot(&r.shape.z, &way).abs();
        let planes = follow_tip(&s.surfaces[i], &p).into_iter();
        let across = planes.max_by(|q, r| steep(q).total_cmp(&steep(r)));
        s.surfaces.extend(across);
        on.push(s.surfaces.len() - 1);
        return Ok(on);
    }
    let Some(first) = steadiest(&n) else {
        let ends_here = |e: &&Edge| {
            e.ends
                .is_some_and(|v| (0..2).any(|i| v[i] == vertex && e.pinned(i)))
        };
        if let Some(e) = edges.iter().map(|&e| &s.edges[e]).find(ends_here) {
            on.retain(|i| !e.on.contains(i));
            return Ok(e.on.into_iter().chain(on).collect());
        }
        let mut found = None;
        for e in edges.iter().map(|&e| &s.edges[e]) {
            for &c in on.iter().filter(|c| !e.on.contains(c)) {
                if found.is_none() {
                    found = stop(s, e.on, &p, c).map(|r| (e.on, r));
                }
            }
        }
        if let Some((first, record)) = found {
            s.surfaces.push(record);
            on.retain(|i| !first.contains(i));
            let first = first.into_iter().chain([s.surfaces.len() - 1]);
            return Ok(first.chain(on).collect());
        }
        let what = "surfaces do not fix a vertex";
        return Err(Error::Touching { what, at: p });
    };
    let first = first.map(|k| on[k]);
    on.retain(|i| !first.contains(i));
    Ok(first.into_iter().chain(on).collect())
}

/// Join coedges end to start into closed loops. Where several start at one
/// vertex, the next is the first one met when turning through the face.
pub(crate) fn link(
    out: &Solid,
    coedges: &[Coedge],
    surface: usize,
    sense: f64,
) -> Result<Vec<Vec<Coedge>>> {
    let end = |c: &Coedge, last: bool| {
        out.edges[c.edge]
            .ends
            .map(|e| e[(c.forward == last) as usize])
    };
    // Direction of travel at the start or end of a coedge.
    let heading = |c: &Coedge, last: bool| -> Result<P> {
        let e = &out.edges[c.edge];
        let t = if c.forward == last {
            e.range.1
        } else {
            e.range.0
        };
        let way = if c.forward { 1.0 } else { -1.0 };
        Ok(scale(&out.sample(e, t)?.tangent, &way))
    };
    let mut left: Vec<Coedge> = coedges.to_vec();
    let mut loops = Vec::new();
    while !left.is_empty() {
        let mut ring = vec![left.remove(0)];
        while let Some(v) = end(&ring[ring.len() - 1], true) {
            let start = end(&ring[0], false) == Some(v);
            let next: Vec<Coedge> = (left.iter().chain(start.then_some(&ring[0])))
                .filter(|c| end(c, false) == Some(v))
                .copied()
                .collect();
            let c = match next[..] {
                [] => return Err(Error::Inconsistent("open face boundary")),
                [c] => c,
                _ => {
                    let at = out.vertices[v].p;
                    let n = out.surfaces[surface].shape.project(&at).normal;
                    let n = scale(&n, &sense);
                    // Where edges leave the same way, look a little further along.
                    let near = |c: &Coedge, last: bool, step: f64| -> Result<P> {
                        let e = &out.edges[c.edge];
                        let len = e.range.1 - e.range.0;
                        let step = (step * out.bounds.diagonal()).min(0.1 * len);
                        let t = if c.forward == last {
                            e.range.1 - step
                        } else {
                            e.range.0 + step
                        };
                        Ok(unit(&sub(&out.sample(e, t)?.p, &at)))
                    };
                    let beside = |a: &Coedge, b: &Coedge| -> Result<bool> {
                        let [mut a, mut b] = [a, b].map(|c| &out.edges[c.edge]);
                        let len = |e: &Edge| e.range.1 - e.range.0;
                        if len(a) < len(b) {
                            (a, b) = (b, a);
                        }
                        let on = fit::now() * out.bounds.diagonal();
                        for k in [0.25, 0.5, 0.75] {
                            let p = out.sample(b, b.range.0 + k * (b.range.1 - b.range.0))?.p;
                            if out.nearest_on(a, &p, on)?.is_none() {
                                return Ok(false);
                            }
                        }
                        Ok(true)
                    };
                    let arriving = ring[ring.len() - 1];
                    let sort = |back: P, way: &dyn Fn(&Coedge) -> Result<P>| {
                        let side = cross(&back, &n);
                        let mut turns = Vec::new();
                        for c in &next {
                            let d = way(c)?;
                            let turn = dot(&d, &side).atan2(dot(&d, &back)).rem_euclid(TAU);
                            turns.push((turn, *c));
                        }
                        turns.sort_by(|a, b| a.0.total_cmp(&b.0));
                        Ok(turns)
                    };
                    let unclear = |turns: &[(f64, Coedge)], least: f64| {
                        turns[0].0 < least
                            || TAU - turns[turns.len() - 1].0 < least
                            || turns.windows(2).any(|w| w[1].0 - w[0].0 < least)
                    };
                    let back = scale(&heading(&arriving, true)?, &-1.0);
                    let mut turns = sort(back, &|c| heading(c, false))?;
                    // Edges that hardly bend apart take a longer look.
                    for step in [1e-3, 1e-2, 5e-2] {
                        if step == 1e-3 && !unclear(&turns, 1e-5) {
                            break;
                        }
                        turns = sort(near(&arriving, true, step)?, &|c| near(c, false, step))?;
                        // An edge that runs straight back lies on the far side of
                        // a line along which the solid touches itself.
                        for t in &mut turns {
                            let close = t.0.min(TAU - t.0) < 1e-3;
                            if t.0 < 1e-9 || close && beside(&arriving, &t.1)? {
                                t.0 = TAU;
                            }
                        }
                        turns.sort_by(|a, b| a.0.total_cmp(&b.0));
                        let last = turns.len() - 1;
                        let end = if TAU - turns[last].0 < 1e-9 {
                            last
                        } else {
                            last + 1
                        };
                        if end == 0 || !unclear(&turns[..end], 1e-6) {
                            break;
                        }
                        if step == 5e-2 {
                            let what = "edges leave a vertex the same way";
                            return Err(Error::Touching { what, at });
                        }
                    }
                    turns[0].1
                }
            };
            if c == ring[0] {
                break;
            }
            left.retain(|x| *x != c);
            ring.push(c);
        }
        loops.push(ring);
    }
    Ok(loops)
}

/// Divide a set of loops on one surface into connected faces. `known` gives
/// coedges as they were followed across the surface before.
pub(crate) fn split_face<'a>(
    out: &mut Solid,
    whole: Face,
    known: impl Fn(&Coedge) -> Option<&'a crate::solid::Side>,
) -> Result<()> {
    if whole.loops.is_empty() {
        if whole.base {
            out.faces.push(whole);
        }
        return Ok(());
    }
    let s = out.surfaces[whole.surface].shape.clone();
    if s.is_tube() {
        return split_tube(out, &s, whole);
    }
    let coedges: Vec<Coedge> = whole.loops.iter().flatten().copied().collect();
    let owner: Vec<usize> = whole
        .loops
        .iter()
        .enumerate()
        .flat_map(|(i, l)| l.iter().map(move |_| i))
        .collect();
    let owner = &owner;
    let known = |i: usize| known(&coedges[i]);
    let outline = out.outline_with(&s, whole.sense, &coedges, known)?;
    let n = whole.loops.len();
    let sides = |i: usize| (0..owner.len()).filter(move |&k| owner[k] == i);
    // Group `n` is the part that contains the base of the surface.
    let mut group: Vec<usize> = (0..=n).collect();
    let mut opens_up = vec![false; n];
    for i in 0..n {
        if let Some(p) = out.slit(&whole.loops[i])? {
            // It is a hole in the piece above whatever is met first going down.
            let q = s.project(&p);
            let mut below: Option<(f64, usize)> = None;
            for x in out.steps(&s, &outline, q.u)? {
                let v = out.rung(&s, &outline, q.u, &x)?.v;
                if owner[x.coedge] != i && v < q.v && below.is_none_or(|b| v > b.0) {
                    below = Some((v, owner[x.coedge]));
                }
            }
            let (from, to) = (group[i], group[below.map_or(n, |b| b.1)]);
            let moved = group.iter_mut().filter(|g| **g == from);
            moved.for_each(|g| *g = to);
            continue;
        }
        let (up, us) = opens(out, &s, whole.sense, &outline, sides(i), &coedges)?;
        opens_up[i] = up;
        if opens_up[i] {
            continue;
        }
        // The face lies below this loop. Whatever is met first going down
        // bounds the same piece. One line that crosses the loop tells.
        for u in us {
            let steps = out.steps(&s, &outline, u)?;
            let (own, mut others): (Vec<_>, Vec<_>) =
                steps.iter().partition(|x| owner[x.coedge] == i);
            // The rough limits mostly tell the order.
            let own = first(
                own,
                |a, b| a.within.1 < b.within.0,
                |x| Ok(-out.rung(&s, &outline, u, x)?.v),
            )?;
            let Some(low) = own else {
                continue;
            };
            if low.up > 0.0 {
                return Err(Error::Inconsistent("loop faces the wrong way"));
            }
            // Only the highest of the others below it counts.
            others.retain(|x| x.within.0 <= low.within.1);
            if others.iter().any(|x| x.within.1 >= low.within.0) {
                let limit = out.rung(&s, &outline, u, low)?.v;
                let mut below = Vec::new();
                for x in others {
                    if x.within.1 < limit || out.rung(&s, &outline, u, x)?.v <= limit {
                        below.push(x);
                    }
                }
                others = below;
            }
            let below = first(
                others,
                |a, b| a.within.0 > b.within.1,
                |x| Ok(out.rung(&s, &outline, u, x)?.v),
            )?;
            let next = below.map_or(n, |b| owner[b.coedge]);
            let (from, to) = (group[i], group[next]);
            group
                .iter_mut()
                .filter(|g| **g == from)
                .for_each(|g| *g = to);
            break;
        }
    }
    let mut ids = group.clone();
    ids.sort();
    ids.dedup();
    for id in ids {
        let base = id == group[n];
        if base && !whole.base {
            if (0..n).any(|i| group[i] == id) {
                return Err(Error::Inconsistent("face has no outer boundary"));
            }
            continue;
        }
        let members: Vec<usize> = (0..n).filter(|&i| group[i] == id).collect();
        let outer = members.iter().filter(|&&i| opens_up[i]).count();
        if outer != !base as usize {
            return Err(Error::Inconsistent("face boundary does not nest"));
        }
        let loops: Vec<_> = members.iter().map(|&i| whole.loops[i].clone()).collect();
        let part = outline.part(members.iter().flat_map(|&i| sides(i)));
        // A flat face lies within its edges. A curved one can bulge past them.
        let bounds = if s.kind == Kind::Plane {
            out.edge_bounds(&loops)
        } else {
            whole.bounds
        };
        out.faces.push(Face {
            loops,
            base,
            bounds,
            outline: Arc::new(part).into(),
            ..whole
        });
    }
    Ok(())
}

/// `split_face` for a surface that closes both ways, where no direction leads
/// to an outer boundary. Follow the parts that are inside from line to line.
fn split_tube(out: &mut Solid, s: &Surface, whole: Face) -> Result<()> {
    let coedges: Vec<Coedge> = whole.loops.iter().flatten().copied().collect();
    let loop_of = whole.loops.iter().enumerate();
    let owner: Vec<usize> = loop_of
        .flat_map(|(i, l)| l.iter().map(move |_| i))
        .collect();
    let outline = out.outline(s, whole.sense, &coedges)?;
    let mut stops = outline.stops();
    let (first, last) = s.u_ends();
    stops.extend([first, last]);
    stops.sort_by(f64::total_cmp);
    stops.dedup_by(|b, a| *b - *a < 1e-9);
    let mut lines = vec![s.u_turn(s.home)];
    for w in stops.windows(2) {
        let steps = ((w[1] - w[0]) / 0.2).ceil();
        let at = |k: usize| w[0] + (k as f64 + 0.483) / steps * (w[1] - w[0]);
        lines.extend((0..steps as usize).map(at));
    }
    lines.sort_by(f64::total_cmp);
    // Groups join loops with stretches of the lines that lie in the face.
    let n = whole.loops.len();
    let mut group: Vec<usize> = (0..n).collect();
    let join = |group: &mut Vec<usize>, a: usize, b: usize| {
        let (from, to) = (group[a], group[b]);
        let same = group.iter_mut().filter(|g| **g == from);
        same.for_each(|g| *g = to);
    };
    let (start, end) = (s.cut, s.cut + TAU);
    // The stretches of a line within the face, and the loops at their ends.
    let across = |out: &Solid, u: f64| -> Result<Vec<_>> {
        let mut rungs = out.rungs(s, &outline, u)?;
        let mut row = Vec::new();
        let mut inside = outline.base_at(whole.base, u) > 0.5;
        // Two parts that share an edge meet it at one `v`. The lower one ends first.
        for i in 0..rungs.len().saturating_sub(1) {
            let within = (i % 2 == 0) == inside;
            let (a, b) = (rungs[i], rungs[i + 1]);
            if within && a.up > 0.0 && b.up < 0.0 && b.v - a.v < 1e-9 {
                rungs.swap(i, i + 1);
            }
        }
        let (mut from, mut last) = (start, None);
        let edge = |out: f64, k: Option<usize>| (out, k);
        for (v, k) in (rungs.iter().map(|r| edge(r.v, Some(owner[r.coedge])))).chain([(end, None)])
        {
            if inside {
                row.push((from, v, [last, k]));
            }
            inside = !inside;
            (from, last) = (v, k);
        }
        // An odd number of steps would leave the line on the other side.
        if inside == (outline.base_at(whole.base, u) > 0.5) {
            return Err(Error::Inconsistent("face boundary does not nest"));
        }
        Ok(row)
    };
    let mut rows: Vec<Vec<(f64, f64, usize)>> = Vec::new();
    let mut home = None;
    for &u in &lines {
        let mut row = Vec::new();
        for (from, to, ends) in across(out, u)? {
            let id = group.len();
            group.push(id);
            for k in ends.into_iter().flatten() {
                join(&mut group, k, id);
            }
            row.push((from, to, id));
        }
        if let (Some(a), Some(b)) = (row.first(), row.last()) {
            if a.0 == start && b.1 == end {
                join(&mut group, a.2, b.2);
            }
        }
        if u == s.u_turn(s.home) {
            home = Some(row.first().filter(|r| r.0 == start).map(|r| r.2));
        }
        rows.push(row);
    }
    // Where the boundary touches itself, parts of the face may meet in no more than a
    // point. That shows right beside it.
    let mut starts: Vec<usize> = Vec::new();
    for c in &coedges {
        starts.extend(out.edges[c.edge].ends.map(|e| e[!c.forward as usize]));
    }
    starts.sort();
    let touches = starts.windows(2).filter(|w| w[0] == w[1]);
    let touches: Vec<f64> = touches
        .map(|w| s.u_turn(s.project(&out.vertices[w[0]].p).u))
        .collect();
    for i in 0..rows.len() {
        let (a, b) = (&rows[i], &rows[(i + 1) % rows.len()]);
        let (u, next) = (lines[i], lines[(i + 1) % rows.len()]);
        let gap = |x: f64| s.period().map_or(x - u, |p| (x - u).rem_euclid(p));
        let mut close = None;
        if let Some(at) = touches
            .iter()
            .find(|x| (1e-7..gap(next)).contains(&gap(**x)))
        {
            let beside = [-1e-8, 1e-8].map(|by| across(out, s.u_turn(at + by)));
            if let [Ok(x), Ok(y)] = beside {
                close = Some((x, y)).filter(|(x, y)| x.len() == a.len() && y.len() == b.len());
            }
        }
        for (j, a) in a.iter().enumerate() {
            for (k, b) in b.iter().enumerate() {
                let (a0, a1, b0, b1, least) = match &close {
                    Some((x, y)) => (x[j].0, x[j].1, y[k].0, y[k].1, 1e-3),
                    None => (a.0, a.1, b.0, b.1, 1e-6),
                };
                if a0.max(b0) + least < a1.min(b1) {
                    join(&mut group, a.2, b.2);
                }
            }
        }
    }
    // A loop that stays at one `u` crosses no line. Look at the line beside it.
    let flanks = outline.flanks();
    for i in 0..n {
        if group
            .iter()
            .enumerate()
            .any(|(k, g)| k != i && *g == group[i])
        {
            continue;
        }
        let mine = flanks.iter().filter(|f| owner[f.0] == i);
        let Some(f) = mine.max_by(|a, b| a.3.abs().total_cmp(&b.3.abs())) else {
            continue;
        };
        let ahead = |k: &usize| {
            let gap = (lines[*k] - f.1) * f.3.signum() - 1e-9;
            let past = if gap < 0.0 { f64::INFINITY } else { gap };
            s.period().map_or(past, |p| gap.rem_euclid(p))
        };
        let next = (0..lines.len())
            .min_by(|a, b| ahead(a).total_cmp(&ahead(b)))
            .unwrap();
        let beside = rows[next].iter().find(|r| r.0 <= f.2 && f.2 <= r.1);
        let id = beside
            .ok_or(Error::Inconsistent("loop faces the wrong way"))?
            .2;
        join(&mut group, i, id);
    }
    let home = home.flatten().map(|id| group[id]);
    let mut ids = group.clone();
    ids.sort();
    ids.dedup();
    for id in ids {
        let members = (0..n).filter(|&i| group[i] == id);
        let loops: Vec<_> = members.map(|i| whole.loops[i].clone()).collect();
        if loops.is_empty() {
            return Err(Error::Inconsistent("face has no boundary"));
        }
        out.faces.push(Face {
            loops,
            base: home == Some(id),
            ..whole.clone()
        });
    }
    Ok(())
}

/// The one that `rank` puts highest. It costs more than `before`, which can tell
/// of most that another comes before them, so it only settles between the rest.
fn first(
    mut steps: Vec<&Step>,
    before: impl Fn(&Step, &Step) -> bool,
    rank: impl Fn(&Step) -> Result<f64>,
) -> Result<Option<&Step>> {
    let all = steps.clone();
    steps.retain(|x| !all.iter().any(|y| before(y, x)));
    if let [only] = steps[..] {
        return Ok(Some(only));
    }
    let mut best: Option<(f64, &Step)> = None;
    for x in steps {
        let rank = rank(x)?;
        if best.is_none_or(|b| rank > b.0) {
            best = Some((rank, x));
        }
    }
    Ok(best.map(|b| b.1))
}

impl Solid {
    /// A point of a loop that runs along some edges and back along others in the same
    /// place, as where a cut only just reaches a face from behind. `None` for others.
    fn slit(&self, ring: &[Coedge]) -> Result<Option<P>> {
        let near = 2.0 * crate::fit::now() * self.bounds.diagonal();
        let middle = |c: &Coedge| -> Result<P> {
            let e = &self.edges[c.edge];
            Ok(self.sample(e, 0.5 * (e.range.0 + e.range.1))?.p)
        };
        let from = |c: &Coedge| self.edges[c.edge].ends.map(|e| e[!c.forward as usize]);
        let to = |c: &Coedge| self.edges[c.edge].ends.map(|e| e[c.forward as usize]);
        let mut found = None;
        for a in ring {
            let mut paired = false;
            for b in ring.iter().filter(|b| b.edge != a.edge) {
                if from(a).is_some() && from(a) == to(b) && to(a) == from(b) {
                    let (p, q) = (middle(a)?, middle(b)?);
                    paired |= dist(&p, &q) <= near;
                    found = Some(p);
                }
            }
            if !paired {
                return Ok(None);
            }
        }
        Ok(found)
    }
}

/// Whether a face lies above a loop that bounds it, and probe lines through that.
fn opens(
    out: &Solid,
    s: &Surface,
    sense: f64,
    outline: &Outline,
    sides: impl Iterator<Item = usize>,
    coedges: &[Coedge],
) -> Result<(bool, Vec<f64>)> {
    let (winding, area, us) = sweep(out, s, outline, sides, coedges)?;
    let wraps = s.period().is_some_and(|p| winding.abs() > 0.5 * p);
    Ok((sense * if wraps { winding } else { area } > 0.0, us))
}

/// Signed area inside a closed chain of points.
fn area_of(uv: &[[f64; 2]]) -> f64 {
    let [u, v] = uv[0];
    let part = |w: &[[f64; 2]]| (w[0][0] - u) * (w[1][1] - v) - (w[1][0] - u) * (w[0][1] - v);
    0.5 * uv.windows(2).map(part).sum::<f64>()
}

/// Net turn in `u`, signed area in `(u, v)`, and probe lines near the lowest
/// point first, then elsewhere along the loop.
fn sweep(
    out: &Solid,
    s: &Surface,
    outline: &Outline,
    sides: impl Iterator<Item = usize>,
    coedges: &[Coedge],
) -> Result<(f64, f64, Vec<f64>)> {
    let mut uv: Vec<[f64; 2]> = Vec::new();
    let sides: Vec<usize> = sides.collect();
    for &i in &sides {
        let mut along = out.followed(s, &outline.sides()[i])?;
        if !coedges[i].forward {
            along.reverse();
        }
        for [u, v] in along {
            let u = uv.last().map_or(u, |last| last[0] + s.u_delta(u, last[0]));
            uv.push([u, v]);
        }
    }
    let winding = uv[uv.len() - 1][0] - uv[0][0];
    let mut area = area_of(&uv);
    let low = (0..uv.len())
        .min_by(|&a, &b| uv[a][1].total_cmp(&uv[b][1]))
        .unwrap();
    // Skip steps that barely move in `u`: a line there would run along an edge.
    let lo = uv.iter().map(|p| p[0]).fold(f64::INFINITY, f64::min);
    let hi = uv.iter().map(|p| p[0]).fold(f64::NEG_INFINITY, f64::max);
    let high = uv.iter().map(|p| p[1]).fold(f64::NEG_INFINITY, f64::max);
    if area.abs() < 0.05 * (hi - lo) * (high - uv[low][1]) {
        // The steps can cut off more than there is inside a thin crescent.
        let fine = |count: usize| -> Result<f64> {
            let mut uv: Vec<[f64; 2]> = Vec::new();
            for &i in &sides {
                let (e, forward) = (&out.edges[coedges[i].edge], coedges[i].forward);
                for k in 0..=count {
                    let share = (if forward { k } else { count - k }) as f64 / count as f64;
                    let t = e.range.0 + share * (e.range.1 - e.range.0);
                    let q = s.project(&out.sample(e, t)?.p);
                    let u = uv.last().map_or(q.u, |x| x[0] + s.u_delta(q.u, x[0]));
                    uv.push([u, q.v]);
                }
            }
            Ok(area_of(&uv))
        };
        // The error falls with the square of the steps.
        area = (4.0 * fine(64)? - fine(32)?) / 3.0;
    }
    // A curve traced in very many steps has only short ones.
    let least = (hi - lo) * (1.0 / uv.len() as f64).min(1e-3);
    let mut us = Vec::new();
    for k in [0, uv.len() / 3, uv.len() / 2, 2 * uv.len() / 3] {
        for back in [false, true] {
            let step = |i: usize| {
                let w = if back {
                    low + k + uv.len() - 1 - i
                } else {
                    low + k + i
                };
                let (a, b) = (uv[w % uv.len()][0], uv[(w + 1) % uv.len()][0]);
                ((b - a).abs() > least).then_some(a + 0.483 * (b - a))
            };
            us.extend((0..uv.len()).find_map(step));
        }
    }
    Ok((winding, area, us))
}

/// Drop surfaces that no face, edge or vertex uses.
pub(crate) fn compact(s: &mut Solid) {
    let mut used = vec![false; s.surfaces.len()];
    s.faces.iter().for_each(|f| used[f.surface] = true);
    s.edges
        .iter()
        .flat_map(|e| e.on.iter().chain(&e.between))
        .for_each(|&i| used[i] = true);
    s.vertices
        .iter()
        .for_each(|v| v.on.iter().for_each(|&i| used[i] = true));
    let mut next = 0;
    let to: Vec<usize> = used
        .iter()
        .map(|&u| {
            next += u as usize;
            next.wrapping_sub(1)
        })
        .collect();
    let mut keep = used.iter();
    s.surfaces.retain(|_| *keep.next().unwrap());
    s.faces.iter_mut().for_each(|f| f.surface = to[f.surface]);
    for e in &mut s.edges {
        e.on = e.on.map(|i| to[i]);
        e.between = e.between.map(|i| to[i]);
    }
    s.vertices
        .iter_mut()
        .for_each(|v| v.on.iter_mut().for_each(|i| *i = to[*i]));
}
