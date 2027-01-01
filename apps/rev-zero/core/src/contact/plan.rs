//! Measures a planned model by its bodies and what they touch.
//!
//! Nothing here decides: it adds up what `contact/mod.rs` found, and what counts as a finding is in `inspect.rs`.

use std::collections::HashMap;
use std::sync::Arc;

use openrscad_geom::{Kernel as _, Mesh};

use super::{Closeness, Contacts, Faces, Looked, Lump, Meeting, Overlap, Standing, Stood, beside};
use crate::engine::EngineError;
use crate::inspect::{self, Body, CONTACT, Clash, Depth, MAXIMUM_TRIANGLES, Measured, MeasuredPart, Of, Place, Point, STANDS, Surface, Whole};
use crate::kernel::{Plan, Recipe, ShapeKey, Stop};
use crate::matrix::Matrix;
use crate::memo::Memo;
use crate::parts::DisplayMode;
use crate::protocol::{Design, PartWay, design_is_judged, design_of_way, way_together};
use crate::usd::export::drawn;

/// A shape whose drawn triangles are what it is.
struct Drawn(Arc<dyn Recipe>);

impl Looked for Drawn {
    fn key(&self) -> ShapeKey {
        self.0.key()
    }

    fn faces(&self, _: Closeness, stop: &Stop) -> Result<Faces, EngineError> {
        let (mesh, errors) = drawn(self.0.build(stop)?);
        Ok(Faces { mesh, strays: Vec::new(), errors })
    }
}

/// How the parts of a model are to each other.
#[derive(Clone, Copy, PartialEq, Eq)]
pub(crate) enum Together {
    /// Parts that touch are one body, as in a model that is one thing.
    Joined,
    /// Every part is a body of its own, and no two may be in the same place.
    Assembled,
}

/// Triangles of two bodies whose common space is worked out. Of others it is only said where they run into each other.
const COMBINED: usize = 60_000;
/// Clashes that are looked at closely. More are not told apart by anybody.
const MOST_CLASHES: usize = 12;
/// Pairs of bodies whose common space is added up for one clash.
const MOST_OF_ONE: usize = 24;
/// How far two parts may be in each other and still count as touching, in millimetres.
const CLEARANCE: f64 = 0.05;

pub(crate) fn measured(
    plan: &Plan,
    contacts: &Contacts,
    together: Together,
    depth: Depth<'_>,
    name: impl Fn(Option<&str>) -> Place,
    stop: &Stop,
) -> Result<Measured, EngineError> {
    let is_assembly = together == Together::Assembled;
    let faults: Vec<String> = plan.used.iter().flat_map(|one| one.told()).collect();
    let errors = plan.errors.iter().filter(|error| !faults.contains(error)).cloned().collect();
    let mut measured = Measured { errors, faults, is_assembly, ..Measured::default() };
    let drawn: Vec<_> = plan.parts.iter().filter(|part| part.mode != DisplayMode::Background).collect();
    let (mut places, mut ways) = (Vec::new(), Vec::new());
    let mut standing = Vec::with_capacity(drawn.len());
    // A model of several statements is still one part of the assembly.
    for pieces in drawn.chunk_by(|a, b| a.name == b.name) {
        for part in pieces {
            let shape = part.recipe.looked().unwrap_or_else(|| Arc::new(Drawn(Arc::clone(&part.recipe))));
            standing.push(Standing { shape, at: part.transform, part: places.len() });
        }
        let first = pieces.first();
        places.push(name(first.and_then(|part| part.name.as_deref())));
        ways.push(first.and_then(|part| depth.way_of(part)));
    }
    let stand = contacts.stand(&standing, stop)?;
    measured.errors.extend(stand.errors);
    let bodies = stand.bodies;
    let (groups, unknown) = contacts.groups(&bodies, |a, b| !is_assembly || a.part == b.part, stop)?;
    if is_assembly {
        clashes(&bodies, &places, contacts, &mut measured, stop)?;
    }

    let mut whole: Vec<Body> = Vec::new();
    let mut hollows = Vec::new();
    let mut owned: Vec<Vec<usize>> = vec![Vec::new(); places.len()];
    let mut boxes: Vec<Option<(Point, Point)>> = vec![None; places.len()];
    for (body, group) in bodies.iter().zip(&groups) {
        if *group == whole.len() {
            let none = Body { min: body.min, max: body.max, volume: 0.0, moment: [0.0; 3], low: Vec::new(), parts: Vec::new() };
            whole.push(none);
        }
        let all = &mut whole[*group];
        all.volume += body.fact().volume;
        let own = boxes[body.part].get_or_insert((body.min, body.max));
        for axis in 0..3 {
            all.moment[axis] += body.moment[axis];
            all.min[axis] = all.min[axis].min(body.min[axis]);
            all.max[axis] = all.max[axis].max(body.max[axis]);
            own.0[axis] = own.0[axis].min(body.min[axis]);
            own.1[axis] = own.1[axis].max(body.max[axis]);
        }
        owned[body.part].push(*group);
        hollows.extend(body.fact().hollows.iter().map(|volume| (*group, hollow(body.min, body.max, *volume))));
    }
    for (body, group) in bodies.iter().zip(&groups).filter(|_| !is_assembly) {
        let ground = whole[*group].min[2] + STANDS;
        if body.min[2] < ground {
            whole[*group].low.extend(body.low().filter(|p| p[2] < ground).map(|p| [p[0], p[1]]));
        }
    }
    let mut there = Vec::with_capacity(ways.len());
    for (((place, mut own), around), way) in places.into_iter().zip(owned).zip(boxes).zip(ways) {
        let Some((min, max)) = around else {
            measured.empty.push(place);
            continue;
        };
        own.sort_unstable();
        own.dedup();
        there.push(way);
        measured.parts.push(MeasuredPart { place, min, max, bodies: own });
    }
    // With one body in each piece nothing is counted twice.
    let mut is_sum = whole.len() < groups.len();
    let triangles = bodies.iter().map(|body| body.fact().triangles).sum::<usize>();
    let designs = designs(&measured, &there, whole.len()).filter(|_| depth.ways().is_some() && stand.open.is_none());
    let (mut making, mut is_unjudged) = (Vec::new(), false);
    if depth != Depth::Quick && (is_sum || designs.is_some()) {
        if triangles <= MAXIMUM_TRIANGLES {
            let joined = join(&bodies, &groups, contacts, (&mut whole, &mut hollows), designs.as_deref(), stop)?;
            is_sum = !joined.is_all;
            making = joined.making;
        } else {
            is_unjudged = designs.is_some();
        }
    }
    whole.extend(hollows.into_iter().map(|(_, hollow)| hollow));
    measured.whole = Some(Whole { bodies: whole, open: stand.open, making, is_unjudged, unknown, is_sum });
    Ok(measured)
}

fn hollow(min: Point, max: Point, volume: f64) -> Body {
    Body { min, max, volume, moment: [0.0; 3], low: Vec::new(), parts: Vec::new() }
}

struct Joined {
    /// Every piece could be joined, so nothing in the volumes counts twice.
    is_all: bool,
    making: Vec<(Of, String)>,
}

/// Joins the bodies of each piece that has several, so that what they share counts once. With the design of each piece it
/// also says what would go wrong when they are made that way.
fn join(
    bodies: &[Stood],
    groups: &[usize],
    contacts: &Contacts,
    (whole, hollows): (&mut [Body], &mut Vec<(usize, Body)>),
    designs: Option<&[Design]>,
    stop: &Stop,
) -> Result<Joined, EngineError> {
    let memo = Memo::default();
    let steps = memo.until(stop);
    let mut members: Vec<Vec<&Stood>> = whole.iter().map(|_| Vec::new()).collect();
    for (body, group) in bodies.iter().zip(groups) {
        members[*group].push(body);
    }
    let mut is_all = true;
    // All pieces side by side, and the piece of each corner.
    let (mut side_by_side, mut piece_of) = (Surface { verts: Vec::new(), tris: Vec::new() }, Vec::new());
    for (group, members) in members.into_iter().enumerate().filter(|(_, members)| designs.is_some() || members.len() > 1) {
        stop.check()?;
        let mut meshes = Vec::with_capacity(members.len());
        for body in members {
            let solid = contacts.solid(body.shape.as_ref(), Closeness::Near, stop)?;
            meshes.push(body.mesh(&solid.0[body.lump]));
        }
        let is_one = meshes.len() == 1;
        let joined = if is_one { meshes.pop() } else { steps.union(meshes).ok() };
        stop.check()?;
        let Some(Mesh { verts, tris }) = joined.map(|mesh| mesh.welded(CONTACT)).filter(|mesh| !mesh.is_empty()) else {
            is_all = false;
            continue;
        };
        let surface = Surface { verts, tris };
        if !is_one {
            let (pieces, _) = inspect::pieces(&surface);
            hollows.retain(|(of, _)| *of != group);
            (whole[group].volume, whole[group].moment) = (0.0, [0.0; 3]);
            for piece in pieces {
                if piece.volume < 0.0 {
                    hollows.push((group, hollow(piece.min, piece.max, piece.volume)));
                    continue;
                }
                whole[group].volume += piece.volume;
                for axis in 0..3 {
                    whole[group].moment[axis] += piece.moment[axis];
                }
            }
        }
        if designs.is_some() {
            let start = side_by_side.verts.len() as u32;
            piece_of.resize(piece_of.len() + surface.verts.len(), group);
            side_by_side.verts.extend(surface.verts);
            side_by_side.tris.extend(surface.tris.into_iter().map(|t| t.map(|v| v + start)));
        }
    }
    let mut making = Vec::new();
    if let Some(designs) = designs {
        let (pieces, owner) = inspect::pieces(&side_by_side);
        let mut group_of = vec![0; pieces.len()];
        for (id, group) in owner.iter().zip(&piece_of).filter(|(id, _)| **id != usize::MAX) {
            group_of[*id] = *group;
        }
        let designs: Vec<_> = group_of.iter().map(|group| designs[*group]).collect();
        let found = inspect::troubles(&designs, &side_by_side, &owner, &pieces);
        making.extend(found.into_iter().map(|(id, text)| (Of::Body(group_of[id]), text)));
    }
    Ok(Joined { is_all, making })
}

/// What each piece is judged as, by the ways of its parts, or `None` when there is nothing to judge. One of parts that are
/// made in several ways is not judged: only a model too detailed to be joined as a whole gets here with one.
fn designs(measured: &Measured, ways: &[Option<PartWay>], pieces: usize) -> Option<Vec<Design>> {
    let mut of: Vec<Vec<Option<PartWay>>> = vec![Vec::new(); pieces];
    for (part, way) in measured.parts.iter().zip(ways) {
        part.bodies.iter().for_each(|piece| of[*piece].push(*way));
    }
    let designs: Vec<_> = of.into_iter().map(|ways| design_of_way(way_together(ways).unwrap_or_default())).collect();
    designs.iter().any(|design| design_is_judged(*design)).then_some(designs)
}

/// Finds the parts that are in the same place, which two real parts cannot be.
fn clashes(
    bodies: &[Stood],
    places: &[Place],
    contacts: &Contacts,
    measured: &mut Measured,
    stop: &Stop,
) -> Result<(), EngineError> {
    let deep = |a: &Stood, b: &Stood| (0..3).all(|k| a.min[k].max(b.min[k]) + CLEARANCE < a.max[k].min(b.max[k]));
    let near: Vec<_> = beside(bodies, 0.0)
        .into_iter()
        .filter(|(a, b)| bodies[*a].part != bodies[*b].part && deep(&bodies[*a], &bodies[*b]))
        .collect();
    let memo = Memo::default();
    let steps = memo.until(stop);
    let mut found: Vec<([usize; 2], Clash, usize)> = Vec::new();
    for ((a, b), meeting) in near.iter().zip(contacts.meetings(bodies, &near, stop)?) {
        stop.check()?;
        let (a, b) = (&bodies[*a], &bodies[*b]);
        let parts = [a.part, b.part];
        if meeting == Meeting::Apart {
            continue;
        }
        let known = found.iter().position(|(known, ..)| *known == parts);
        if meeting == Meeting::Unknown {
            measured.passed_over += usize::from(known.is_none());
            continue;
        }
        if let Some((_, clash, count)) = known.map(|known| &mut found[known]) {
            *count += 1;
            // More of the same is said without a number.
            if *count > MOST_OF_ONE || clash.volume.is_none() {
                clash.volume = None;
                continue;
            }
        }
        let names = || parts.map(|part| places[part].name.clone());
        let is_small = a.fact().triangles + b.fact().triangles <= COMBINED && (known.is_some() || found.len() < MOST_CLASHES);
        let shared = contacts.overlap(a, b, is_small, || {
            let solid = |one: &Stood| contacts.solid(one.shape.as_ref(), Closeness::Near, stop);
            let (first, second) = (solid(a)?, solid(b)?);
            let (first, second) = (&first.0[a.lump], &second.0[b.lump]);
            if is_small && let Ok(shared) = steps.intersection(vec![a.mesh(first), b.mesh(second)]) {
                stop.check()?;
                let volume = shared.volume();
                // Round parts in round holes graze each other by the flatness of their facets.
                let is_real = |(min, max): &(Point, Point)| volume > 0.5 && (0..3).all(|axis| max[axis] - min[axis] > CLEARANCE);
                return Ok(shared.bbox().filter(is_real).map(|(min, max)| (Some(volume), min, max)));
            }
            stop.check()?;
            let deep = a.deep_in(first, b, second).or_else(|| b.deep_in(second, a, first));
            Ok::<Overlap, _>(deep.map(|(min, max)| (None, min, max)))
        })?;
        if let Some((volume, min, max)) = shared {
            let Some((_, clash, _)) = known.map(|known| &mut found[known]) else {
                found.push((parts, Clash { parts: names(), volume, min, max }, 1));
                continue;
            };
            clash.volume = clash.volume.zip(volume).map(|(so_far, volume)| so_far + volume);
            for axis in 0..3 {
                clash.min[axis] = clash.min[axis].min(min[axis]);
                clash.max[axis] = clash.max[axis].max(max[axis]);
            }
        }
    }
    measured.clashes = found.into_iter().map(|(_, clash, _)| clash).collect();
    Ok(())
}

impl Stood {
    /// The body where it stands.
    fn mesh(&self, own: &Lump) -> Mesh {
        let is_mirrored = self.at.determinant() < 0.0;
        let mut known: HashMap<[u64; 3], u32> = HashMap::new();
        let mut mesh = Mesh::new();
        for triangle in &own.skin.triangles {
            let mut corners = triangle.map(|point| {
                *known.entry(point.map(|c| (c + 0.0).to_bits())).or_insert_with(|| {
                    mesh.verts.push(self.at.apply(point));
                    mesh.verts.len() as u32 - 1
                })
            });
            if is_mirrored {
                corners.swap(1, 2);
            }
            mesh.tris.push(corners);
        }
        mesh
    }

    /// The box around its corners that are further inside the other than [`CLEARANCE`], if there are any.
    fn deep_in(&self, own: &Lump, other: &Self, around: &Lump) -> Option<(Point, Point)> {
        /// Corners that are tried, spread over all of them.
        const TRIED: usize = 4_000;
        let back = other.at.inverse()?.then_inside(&self.at);
        let away: [Point; 6] = [[1, 0, 0], [-1, 0, 0], [0, 1, 0], [0, -1, 0], [0, 0, 1], [0, 0, -1]].map(|d| d.map(|c| f64::from(c) * CLEARANCE));
        let is_deep = |p: &Point| {
            let inner = back.apply(*p);
            away.iter().all(|by| around.skin.holds(std::array::from_fn(|k| inner[k] + by[k])))
        };
        let points = &own.points;
        let step = points.len().div_ceil(TRIED).max(1);
        let near = |p: &Point| (0..3).all(|k| p[k] >= other.min[k] && p[k] <= other.max[k]);
        let deep = points.iter().step_by(step).filter(|p| near(&self.at.apply(**p)) && is_deep(p));
        let (low, high) = super::boxed(deep.map(|p| Matrix::apply(&self.at, *p)));
        (low[0] <= high[0]).then_some((low, high))
    }
}
