//! Measures a finished model and says what looks wrong, in words the assistant can act on.
//!
//! A picture shows proportions but hides a millimetre gap; a number finds the gap but not an ugly
//! curve. This module owns the numbers. Each finding names the part, says where it is and what the
//! likely cause is, because a bare "2 bodies" sends a language model guessing.
//!
//! Everything is measured on the fused model, the one an export would write.
//!
//! A kernel hands over plain triangles and names ([`Measured`]), so every kernel is checked the same way.

use std::collections::{HashMap, HashSet};
use std::fmt;
use std::ops::Range;

use crate::protocol::{Design, Verdict};
use crate::{machining, printing};
use crate::source::{Parameter, ParameterControl, ParameterOverride};

/// Above this, fusing and measuring would hold a phone up for too long.
pub(crate) const MAXIMUM_TRIANGLES: usize = 400_000;
/// Slider positions tried at the end of a turn.
const MAXIMUM_TRIALS: usize = 24;
/// Bodies and parts described one by one before the rest are only counted.
const MAXIMUM_ROWS: usize = 24;
/// Troubles in making it that are named for one model.
const MOST_TROUBLES: usize = 8;
/// Points closer than this are one point.
pub(crate) const CONTACT: f64 = 1e-6;

/// What the assistant said a correct model would measure, before it saw the result.
#[derive(uniffi::Record, Clone, Debug, PartialEq)]
pub struct Expectation {
    /// Whole size along X, Y and Z in millimetres; empty when nothing was said.
    pub size: Vec<f64>,
    /// How many objects would come apart if it were picked up.
    pub bodies: Option<u32>,
}

#[derive(uniffi::Record, Clone, Debug, PartialEq)]
pub struct Finding {
    /// `Broken` or `Doubtful` hold the turn open; `Sound` is only worth knowing.
    pub weight: Verdict,
    /// For the assistant.
    pub text: String,
    /// For the person, if the assistant leaves it as it is.
    pub plain: String,
}

/// One named part and where it is, so the assistant can ask for a close-up.
#[derive(uniffi::Record, Clone, Debug, PartialEq)]
pub struct InspectedPart {
    pub name: String,
    pub line: u32,
    pub min: Vec<f64>,
    pub max: Vec<f64>,
    pub source_start: Option<u32>,
    pub source_end: Option<u32>,
}

#[derive(uniffi::Record, Clone, Debug, PartialEq)]
pub struct Inspection {
    pub verdict: Verdict,
    pub findings: Vec<Finding>,
    pub parts: Vec<InspectedPart>,
    pub bodies: u32,
    /// Of all bodies, without sealed hollows, in cubic millimetres. `None` when it was not measured.
    pub volume: Option<f64>,
    /// What would go wrong when it is made in the way it is designed for. No verdict counts it.
    pub making: Vec<String>,
    /// The measurements, one a line.
    pub summary: String,
}

pub(crate) type Point = [f64; 3];

/// A closed surface, wound outwards.
pub(crate) struct Surface {
    pub verts: Vec<Point>,
    pub tris: Vec<[u32; 3]>,
}

/// A statement of the model, as a person reading its text would point to it.
#[derive(Clone)]
pub(crate) struct Place {
    pub name: String,
    /// 0 when it is in another file than the one the project starts in.
    pub line: u32,
    pub span: Option<(u32, u32)>,
}

impl fmt::Display for Place {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(&self.name)?;
        if self.line > 0 { write!(f, " (line {})", self.line) } else { Ok(()) }
    }
}

/// One part, where it stands in the model.
pub(crate) struct MeasuredPart {
    pub place: Place,
    pub points: Vec<Point>,
    /// Its vertices in the whole, when the kernel set the parts side by side and fused nothing.
    pub own: Option<Range<usize>>,
    /// Its triangles over `points`, when it is made as a part of its own and the whole joins what only touches.
    pub tris: Option<Vec<[u32; 3]>>,
}

/// Two parts that are in the same place.
pub(crate) struct Clash {
    pub parts: [String; 2],
    /// What they share, in cubic millimetres, and the box around it.
    pub volume: f64,
    pub min: Point,
    pub max: Point,
}

/// What a kernel knows about a finished model.
#[derive(Default)]
pub(crate) struct Measured {
    pub parts: Vec<MeasuredPart>,
    /// The model in one piece, points welded within [`CONTACT`]. `None` when there was too much to fuse.
    pub fused: Option<Surface>,
    /// Statements that make a shape with nothing in it.
    pub empty: Vec<Place>,
    /// Cuts that remove nothing.
    pub missed_cuts: Vec<Place>,
    /// Parts of an assembly that take up the same space.
    pub clashes: Vec<Clash>,
    /// Pairs of parts that were too many or too detailed to look for that.
    pub passed_over: usize,
    /// Steps that failed and were replaced by something simpler.
    pub errors: Vec<String>,
    /// Some of the model has no thickness.
    pub is_flat: bool,
}

/// A connected piece of the fused surface.
pub(crate) struct Body {
    min: Point,
    max: Point,
    pub volume: f64,
    /// Volume-weighted sum of tetrahedron centres; divide by `volume` for the centre of mass.
    moment: Point,
    parts: Vec<usize>,
}

impl Inspection {
    fn new(mut findings: Vec<Finding>, parts: Vec<InspectedPart>, bodies: u32, summary: String) -> Self {
        findings.sort_by_key(|f| match f.weight {
            Verdict::Broken => 0,
            Verdict::Doubtful => 1,
            Verdict::Unchecked | Verdict::Sound => 2,
        });
        let verdict = findings.first().map_or(Verdict::Sound, |f| f.weight);
        Self { verdict, findings, parts, bodies, volume: None, making: Vec::new(), summary }
    }
}

fn number(value: f64) -> String {
    let rounded = (value * 100.0).round() / 100.0;
    // Negative zero reads as a mistake.
    (rounded + 0.0).to_string()
}

fn triple(values: Point) -> String {
    values.map(number).join(", ")
}

fn size(min: Point, max: Point) -> Point {
    std::array::from_fn(|axis| max[axis] - min[axis])
}

fn count_bodies(count: usize) -> String {
    if count == 1 { "1 separate body".to_owned() } else { format!("{count} separate bodies") }
}

fn find(parent: &mut [u32], mut index: u32) -> u32 {
    while parent[index as usize] != index {
        parent[index as usize] = parent[parent[index as usize] as usize];
        index = parent[index as usize];
    }
    index
}

impl Body {
    pub fn min(&self, axis: usize) -> f64 {
        self.min[axis]
    }

    /// The box around it seen from above, in square millimetres.
    pub fn foot(&self) -> f64 {
        let [x, y, _] = size(self.min, self.max);
        x * y
    }
}

/// The connected pieces of a welded mesh, and the piece each vertex belongs to.
pub(crate) fn pieces(mesh: &Surface) -> (Vec<Body>, Vec<usize>) {
    let mut parent: Vec<u32> = (0..mesh.verts.len() as u32).collect();
    for t in &mesh.tris {
        for other in [t[1], t[2]] {
            let (a, b) = (find(&mut parent, t[0]), find(&mut parent, other));
            parent[a.max(b) as usize] = a.min(b);
        }
    }
    let mut ids: HashMap<u32, usize> = HashMap::new();
    let mut bodies: Vec<Body> = Vec::new();
    let mut owner = vec![usize::MAX; mesh.verts.len()];
    for t in &mesh.tris {
        let root = find(&mut parent, t[0]);
        let id = *ids.entry(root).or_insert_with(|| {
            let corner = mesh.verts[t[0] as usize];
            bodies.push(Body { min: corner, max: corner, volume: 0.0, moment: [0.0; 3], parts: Vec::new() });
            bodies.len() - 1
        });
        let [a, b, c] = t.map(|v| mesh.verts[v as usize]);
        let six = a[0] * (b[1] * c[2] - b[2] * c[1]) - a[1] * (b[0] * c[2] - b[2] * c[0])
            + a[2] * (b[0] * c[1] - b[1] * c[0]);
        let body = &mut bodies[id];
        body.volume += six / 6.0;
        for axis in 0..3 {
            body.moment[axis] += six / 24.0 * (a[axis] + b[axis] + c[axis]);
            body.min[axis] = body.min[axis].min(a[axis]).min(b[axis]).min(c[axis]);
            body.max[axis] = body.max[axis].max(a[axis]).max(b[axis]).max(c[axis]);
        }
        for v in t {
            owner[*v as usize] = id;
        }
    }
    (bodies, owner)
}

/// The pieces of the whole that each part is, or is joined into.
fn pieces_of_parts(mesh: &Surface, bodies: &[Body], owner: &[usize], parts: &[MeasuredPart]) -> Vec<Vec<usize>> {
    let cell = |p: &Point| p.map(|c| (c * 1_000.0).round() as i64);
    let mut places: HashMap<[i64; 3], usize> = HashMap::with_capacity(mesh.verts.len());
    for (vertex, id) in mesh.verts.iter().zip(owner).filter(|(_, id)| **id != usize::MAX) {
        places.insert(cell(vertex), *id);
    }
    let one = |part: &MeasuredPart| {
        let mut touched: Vec<usize> = match part.own.clone().and_then(|own| owner.get(own)) {
            Some(own) => own.iter().copied().filter(|id| *id != usize::MAX).collect(),
            None => part.points.iter().filter_map(|p| places.get(&cell(p)).copied()).collect(),
        };
        touched.sort_unstable();
        touched.dedup();
        if touched.is_empty() {
            // All of its corners are inside other parts, as with a rod between two walls.
            let end = |of: fn(f64, f64) -> f64, axis: usize| part.points.iter().map(|p| p[axis]).reduce(of).unwrap_or_default();
            let holds = |b: &Body| (0..3).all(|a| b.min[a] <= end(f64::min, a) + 1e-3 && b.max[a] >= end(f64::max, a) - 1e-3);
            touched.extend((0..bodies.len()).filter(|i| holds(&bodies[*i])).min_by(|a, b| bodies[*a].volume.total_cmp(&bodies[*b].volume)));
        }
        touched
    };
    parts.iter().map(one).collect()
}

/// The names under which the parts are spoken of. A part with nothing in it has none.
fn part_names(measured: &Measured) -> Vec<String> {
    let mut names: Vec<String> = measured.parts.iter().map(|part| part.place.name.clone()).collect();
    let is_there = |index: usize| !measured.parts[index].points.is_empty();
    number_repeats(names.iter_mut().enumerate().filter(|(index, _)| is_there(*index)).map(|(_, name)| name), " ");
    names
}

/// The surface of a model by the pieces that hang together, and which of them each part is.
struct Taken<'a> {
    mesh: &'a Surface,
    /// The piece of every corner.
    owner: Vec<usize>,
    /// For each part, by its place, the pieces it is or is joined into, with the hollows in them.
    parts: Vec<HashSet<usize>>,
}

impl<'a> Taken<'a> {
    /// `wanted` are the parts that matter.
    fn new(measured: &'a Measured, wanted: &[usize]) -> Result<Self, String> {
        let mesh = measured.fused.as_ref().ok_or("The model has too much detail to be checked")?;
        let (bodies, owner) = pieces(mesh);
        let parts = pieces_of_parts(mesh, &bodies, &owner, &measured.parts);
        // A hollow goes with the piece it is in. What is joined to its wall is joined to that piece.
        let is_whole = |part: &usize| measured.parts[*part].own.is_some();
        let hollows: Vec<usize> = if wanted.iter().all(is_whole) { Vec::new() } else { (0..bodies.len()).filter(|id| bodies[*id].volume <= 0.0).collect() };
        let mut around: HashMap<usize, usize> = HashMap::new();
        if !hollows.is_empty() {
            let mut solids: Vec<usize> = (0..bodies.len()).filter(|id| bodies[*id].volume > 0.0).collect();
            solids.sort_by(|a, b| bodies[*a].volume.total_cmp(&bodies[*b].volume));
            let corner: HashMap<usize, Point> = mesh.tris.iter().map(|tri| (owner[tri[0] as usize], mesh.verts[tri[0] as usize])).collect();
            for id in solids {
                let within = |inner: &Body, outer: &Body| (0..3).all(|axis| outer.min[axis] <= inner.min[axis] && inner.max[axis] <= outer.max[axis]);
                let left: Vec<usize> = hollows.iter().copied().filter(|hollow| !around.contains_key(hollow) && within(&bodies[*hollow], &bodies[id])).collect();
                if !left.is_empty() {
                    let own = Surface {
                        verts: mesh.verts.clone(),
                        tris: mesh.tris.iter().filter(|tri| owner[tri[0] as usize] == id).copied().collect(),
                    };
                    around.extend(left.into_iter().filter(|hollow| crate::claims::is_around(&own, corner[hollow])).map(|hollow| (hollow, id)));
                }
            }
        }
        let whole = |part: &Vec<usize>| {
            let mut ids: HashSet<usize> = part.iter().map(|id| around.get(id).copied().unwrap_or(*id)).collect();
            ids.extend(around.iter().filter(|(_, outer)| ids.contains(outer)).map(|(hollow, _)| *hollow).collect::<Vec<_>>());
            ids
        };
        let parts = parts.iter().map(whole).collect();
        Ok(Self { mesh, owner, parts })
    }

    fn ids(&self, parts: &[usize]) -> HashSet<usize> {
        parts.iter().flat_map(|part| self.parts[*part].iter().copied()).collect()
    }

    fn surface(&self, is_in: impl Fn(usize) -> bool) -> Surface {
        Surface { verts: self.mesh.verts.clone(), tris: self.mesh.tris.iter().filter(|tri| is_in(self.owner[tri[0] as usize])).copied().collect() }
    }
}

/// The parts that go by a name: one of several by its number, or all that share it.
fn places(measured: &Measured, asked: &str) -> Result<Vec<usize>, String> {
    let names = part_names(measured);
    let asked = asked.trim();
    let find = |is_it: &dyn Fn(usize) -> bool| -> Vec<usize> {
        (0..names.len()).filter(|index| !measured.parts[*index].points.is_empty() && is_it(*index)).collect()
    };
    let found = [
        find(&|index| names[index] == asked),
        find(&|index| measured.parts[index].place.name == asked),
        find(&|index| names[index].eq_ignore_ascii_case(asked)),
    ];
    found.into_iter().find(|found| !found.is_empty()).ok_or_else(|| {
        let known: Vec<&str> = names.iter().take(MAXIMUM_ROWS).map(String::as_str).collect();
        format!("There is no part called “{asked}”. The parts are: {}", known.join(", "))
    })
}

/// The surfaces of two parts, each with all that is joined to it, or why there is no such pair.
pub(crate) fn two_parts(measured: &Measured, asked: [&str; 2]) -> Result<[Surface; 2], String> {
    let [one, other] = [places(measured, asked[0])?, places(measured, asked[1])?];
    if one.iter().any(|part| other.contains(part)) {
        return Err("Both are the same part".to_owned());
    }
    let taken = Taken::new(measured, &[&one[..], &other[..]].concat())?;
    let sides = [taken.ids(&one), taken.ids(&other)];
    if !sides[0].is_disjoint(&sides[1]) {
        return Err("The two are joined into one piece, so there is no gap between them".to_owned());
    }
    Ok(sides.map(|side| taken.surface(|id| side.contains(&id))))
}

/// One part with all that is joined to it.
pub(crate) fn one_part(measured: &Measured, asked: &str) -> Result<Surface, String> {
    let part = places(measured, asked)?;
    let taken = Taken::new(measured, &part)?;
    let side = taken.ids(&part);
    Ok(taken.surface(|id| side.contains(&id)))
}

/// All but one part, and that part with all that is joined to it.
pub(crate) fn part_and_rest(measured: &Measured, asked: &str) -> Result<[Surface; 2], String> {
    let part = places(measured, asked)?;
    let taken = Taken::new(measured, &(0..measured.parts.len()).collect::<Vec<_>>())?;
    let side = taken.ids(&part);
    // What it is one piece with would come along, and nothing would be said about the two.
    let own = &measured.parts[part[0]].place.name;
    let joined = |other: &usize| !part.contains(other) && measured.parts[*other].place.name != *own && !taken.parts[*other].is_disjoint(&side);
    if let Some(other) = (0..measured.parts.len()).find(joined) {
        return Err(format!("{asked} and {} are joined into one piece, or touch, so the one cannot leave the other", measured.parts[other].place.name));
    }
    let rest = taken.surface(|id| !side.contains(&id));
    if rest.tris.is_empty() {
        return Err("There is nothing else in the model that is not joined to it".to_owned());
    }
    Ok([rest, taken.surface(|id| side.contains(&id))])
}

/// Every part that comes apart from the others, by its name. Parts that are joined go by all their names.
pub(crate) fn loose_parts(measured: &Measured) -> Result<Vec<(String, Surface)>, String> {
    let names = part_names(measured);
    let there: Vec<usize> = (0..names.len()).filter(|index| !measured.parts[*index].points.is_empty()).collect();
    let taken = Taken::new(measured, &there)?;
    let mut groups: Vec<(Vec<usize>, HashSet<usize>)> = Vec::new();
    for part in there {
        let mut own = (vec![part], taken.parts[part].clone());
        let (joined, apart): (Vec<_>, Vec<_>) = groups.into_iter().partition(|(_, ids)| !ids.is_disjoint(&own.1));
        for (parts, ids) in joined.into_iter().rev() {
            own.0.splice(0..0, parts);
            own.1.extend(ids);
        }
        groups = apart;
        groups.push(own);
    }
    let known: HashSet<usize> = groups.iter().flat_map(|(_, ids)| ids.iter().copied()).collect();
    let rest = taken.surface(|id| !known.contains(&id));
    let mut all: Vec<(String, Surface)> = groups
        .into_iter()
        .map(|(parts, ids)| {
            // Several shapes of one name are one part to a person.
            let one = &measured.parts[parts[0]].place.name;
            let is_alone = parts.iter().all(|part| measured.parts[*part].place.name == *one)
                && !(0..names.len()).any(|part| !parts.contains(&part) && measured.parts[part].place.name == *one);
            let name = match &parts[..] {
                _ if is_alone => one.clone(),
                [part] => names[*part].clone(),
                [part, rest @ ..] if rest.len() > 2 => format!("{} with {} more", names[*part], rest.len()),
                parts => parts.iter().map(|part| names[*part].as_str()).collect::<Vec<_>>().join(" with "),
            };
            (name, taken.surface(|id| ids.contains(&id)))
        })
        .filter(|(_, surface)| !surface.tris.is_empty())
        .collect();
    if !rest.tris.is_empty() {
        all.push(("the rest".to_owned(), rest));
    }
    Ok(all)
}

/// The box around edges that do not close, if any.
pub(crate) fn open_edges(mesh: &Surface) -> Option<(usize, Point, Point)> {
    let mut balance: HashMap<(u32, u32), i32> = HashMap::with_capacity(mesh.tris.len() * 3 / 2);
    for t in &mesh.tris {
        for (a, b) in [(t[0], t[1]), (t[1], t[2]), (t[2], t[0])] {
            *balance.entry((a.min(b), a.max(b))).or_default() += if a < b { 1 } else { -1 };
        }
    }
    let mut found: Option<(usize, Point, Point)> = None;
    for ((a, b), _) in balance.into_iter().filter(|(_, sum)| *sum != 0) {
        for corner in [mesh.verts[a as usize], mesh.verts[b as usize]] {
            let (_, min, max) = found.get_or_insert((0, corner, corner));
            for axis in 0..3 {
                min[axis] = min[axis].min(corner[axis]);
                max[axis] = max[axis].max(corner[axis]);
            }
        }
        if let Some((count, ..)) = &mut found {
            *count += 1;
        }
    }
    found
}

/// How far `point` lies outside the convex outline of `support`, or `None` inside it.
fn overhang(point: [f64; 2], mut support: Vec<[f64; 2]>) -> Option<f64> {
    let turn = |o: [f64; 2], a: [f64; 2], b: [f64; 2]| (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0]);
    support.sort_by(|a, b| a[0].total_cmp(&b[0]).then(a[1].total_cmp(&b[1])));
    support.dedup();
    let mut outline: Vec<[f64; 2]> = Vec::new();
    for pass in 0..2 {
        let floor = outline.len();
        let step = |outline: &mut Vec<[f64; 2]>, p: [f64; 2]| {
            while outline.len() >= floor + 2 && turn(outline[outline.len() - 2], outline[outline.len() - 1], p) <= 0.0 {
                outline.pop();
            }
            outline.push(p);
        };
        if pass == 0 {
            support.iter().for_each(|p| step(&mut outline, *p));
        } else {
            support.iter().rev().for_each(|p| step(&mut outline, *p));
        }
        outline.pop();
    }
    if outline.len() < 3 {
        // It stands on a point or a line.
        return Some(0.0);
    }
    let mut furthest = f64::NEG_INFINITY;
    for (index, a) in outline.iter().enumerate() {
        let b = outline[(index + 1) % outline.len()];
        let length = (b[0] - a[0]).hypot(b[1] - a[1]).max(1e-9);
        furthest = furthest.max(-turn(*a, b, point) / length);
    }
    (furthest > 0.0).then_some(furthest)
}

/// The space between two boxes, in words, and its length.
fn gap(a: &Body, b: &Body) -> (f64, String) {
    let mut words = Vec::new();
    let mut squared = 0.0;
    for (axis, letter) in ["X", "Y", "Z"].iter().enumerate() {
        let apart = (a.min[axis] - b.max[axis]).max(b.min[axis] - a.max[axis]);
        if apart > 0.0 {
            squared += apart * apart;
            words.push(format!("{} mm along {letter}", number(apart)));
        }
    }
    let text = if words.is_empty() {
        "their boxes overlap but no surface touches".to_owned()
    } else {
        format!("the gap is {}", words.join(" and "))
    };
    (squared.sqrt(), text)
}

/// Compare the finished model with what is always wanted and with what was expected.
pub(crate) fn inspect(measured: Measured, expected: Option<&Expectation>, design: Option<Design>) -> Inspection {
    let mut findings = Vec::new();
    let mut note = |weight, text: String, plain: &str| findings.push(Finding { weight, text, plain: plain.to_owned() });

    let mut inspected: Vec<InspectedPart> = measured
        .parts
        .iter()
        .filter_map(|part| {
            let first = *part.points.first()?;
            let (mut min, mut max) = (first, first);
            for p in &part.points {
                for axis in 0..3 {
                    min[axis] = min[axis].min(p[axis]);
                    max[axis] = max[axis].max(p[axis]);
                }
            }
            Some(InspectedPart {
                name: part.place.name.clone(),
                line: part.place.line,
                min: min.to_vec(),
                max: max.to_vec(),
                source_start: part.place.span.map(|s| s.0),
                source_end: part.place.span.map(|s| s.1),
            })
        })
        .collect();
    number_repeats(inspected.iter_mut().map(|part| &mut part.name), " ");

    for place in &measured.empty {
        note(
            Verdict::Doubtful,
            format!("{place} makes nothing: a cut or an intersection removes all of it."),
            "One of its pieces is missing.",
        );
    }
    if inspected.is_empty() {
        note(Verdict::Broken, "The model builds but contains no shape.".to_owned(), "There is nothing to show yet.");
        return Inspection::new(findings, inspected, 0, String::new());
    }
    let Some(mesh) = measured.fused else {
        let text = format!(
            "NOT CHECKED: more than {MAXIMUM_TRIANGLES} triangles are too many to measure on a phone. Lower $fn, or widen a lattice's step, if you can."
        );
        note(Verdict::Doubtful, text, "It is too detailed to be checked on this phone.");
        return Inspection::new(findings, inspected, 0, String::new());
    };
    if measured.is_flat {
        note(
            Verdict::Doubtful,
            "At least one shape is flat and has no thickness. Give it some with linear_extrude.".to_owned(),
            "Part of it is flat, with no thickness.",
        );
    }
    for error in measured.errors {
        note(
            Verdict::Broken,
            format!("A combination failed, so the shape on screen is wrong: {error}"),
            "Part of the shape could not be built correctly.",
        );
    }
    if let Some((count, min, max)) = open_edges(&mesh).filter(|_| !measured.is_flat) {
        note(
            Verdict::Broken,
            format!(
                "The surface has holes in it: {count} open edges between ({}) and ({}). A polyhedron with a missing or \
                 reversed face is the usual cause.",
                triple(min),
                triple(max)
            ),
            "Its surface has a gap, so it may not print.",
        );
        // Volumes and bodies of an open surface mean nothing.
        return Inspection::new(findings, inspected, 0, String::new());
    }
    for place in &measured.missed_cuts {
        note(
            Verdict::Doubtful,
            format!("The cut {place} removes nothing: it lies wholly outside what it should cut."),
            "One of its holes or cuts is in the wrong place.",
        );
    }

    for clash in measured.clashes.iter().take(6) {
        let [a, b] = &clash.parts;
        note(
            Verdict::Doubtful,
            format!(
                "{a} and {b} run into each other: they share {} mm³ between ({}) and ({}). Parts may touch, but not be in \
                 the same place.",
                number(clash.volume),
                triple(clash.min),
                triple(clash.max)
            ),
            "Two of its parts run into each other.",
        );
    }

    if measured.passed_over > 0 {
        let text = format!("NOT CHECKED: whether {} pairs of detailed parts run into each other.", measured.passed_over);
        note(Verdict::Sound, text, "");
    }

    // Bodies: what would come apart in the hand.
    let (mut bodies, owner) = pieces(&mesh);
    for (index, touched) in pieces_of_parts(&mesh, &bodies, &owner, &measured.parts).into_iter().enumerate() {
        for id in touched {
            bodies[id].parts.push(index);
        }
    }
    let names = |body: &Body| {
        let mut names: Vec<&str> = body.parts.iter().map(|i| inspected[*i].name.as_str()).collect();
        let more = names.len().saturating_sub(6);
        names.truncate(6);
        let list = if names.is_empty() { "a loose piece".to_owned() } else { names.join(" + ") };
        if more > 0 { format!("{list} and {more} more") } else { list }
    };
    let is_assembly = measured.parts.iter().any(|part| part.own.is_some());
    let is_apart = measured.parts.iter().all(|part| part.tris.is_some());
    let mut making: Vec<String> = Vec::new();
    match design {
        Some(design @ (Design::Resin | Design::Machining)) if is_apart => {
            // Parts that touch are one body in the whole, but each is made by itself.
            for (part, known) in measured.parts.into_iter().zip(&inspected) {
                let mesh = Surface { verts: part.points, tris: part.tris.unwrap_or_default() };
                let (bodies, owner) = pieces(&mesh);
                let is_bought = is_standard(&part.place.name);
                let troubles = one_by_one(design, &mesh, &owner, &bodies, |_| is_bought);
                making.extend(troubles.into_iter().map(|(_, text)| format!("{} {text}", known.name)));
            }
            making.truncate(MOST_TROUBLES);
        }
        Some(design @ (Design::Printing | Design::Resin | Design::Machining)) => {
            let is_bought = |id: usize| {
                let parts = &bodies[id].parts;
                !parts.is_empty() && parts.iter().all(|part| is_standard(&inspected[*part].name))
            };
            let troubles = match design {
                Design::Printing => printing::troubles(&mesh, &owner, &bodies),
                _ => one_by_one(design, &mesh, &owner, &bodies, is_bought),
            };
            making.extend(troubles.into_iter().map(|(body, text)| format!("{} {text}", names(&bodies[body]))));
        }
        Some(Design::Realistic | Design::SheetMetal) | None => {}
    }
    let (mut solids, hollows): (Vec<Body>, Vec<Body>) = bodies.into_iter().partition(|b| b.volume > 0.0);
    if solids.is_empty() && !measured.is_flat {
        note(
            Verdict::Broken,
            "The surface is inside out: reverse the point order of every face of the polyhedron.".to_owned(),
            "Part of the shape could not be built correctly.",
        );
        return Inspection::new(findings, inspected, 0, String::new());
    }
    solids.sort_by(|a, b| b.volume.total_cmp(&a.volume).then(a.min[0].total_cmp(&b.min[0])));

    let mut min = mesh.verts.first().copied().unwrap_or_default();
    let mut max = min;
    for body in &solids {
        for axis in 0..3 {
            min[axis] = min[axis].min(body.min[axis]);
            max[axis] = max[axis].max(body.max[axis]);
        }
    }
    let whole = size(min, max);

    if let Some(expected) = expected {
        if let Some(count) = expected.bodies.filter(|count| *count as usize != solids.len()) {
            let detail = if solids.len() > count as usize {
                // The smallest ones are the likely strays.
                solids
                    .iter()
                    .enumerate()
                    .skip((count as usize).max(1))
                    .take(6)
                    .map(|(index, stray)| {
                        let nearest = solids
                            .iter()
                            .enumerate()
                            .filter(|(other, _)| *other != index)
                            .map(|(_, other)| (gap(stray, other), other))
                            .min_by(|a, b| a.0.0.total_cmp(&b.0.0));
                        match nearest {
                            Some(((_, words), other)) => {
                                format!("{} is not attached to {}: {words}.", names(stray), names(other))
                            }
                            None => format!("{} is loose.", names(stray)),
                        }
                    })
                    .collect::<Vec<_>>()
                    .join(" ")
            } else {
                "Some parts that should be separate touch or overlap; leave a gap between them.".to_owned()
            };
            note(
                Verdict::Doubtful,
                format!("Expected {}, found {}. {detail}", count_bodies(count as usize), solids.len()),
                if solids.len() > count as usize {
                    "A piece of it is not attached to the rest."
                } else {
                    "Two pieces that should be separate are joined."
                },
            );
        }
        if expected.size.len() == 3 {
            for (axis, letter) in ["X", "Y", "Z"].iter().enumerate() {
                let wanted = expected.size[axis];
                if (whole[axis] - wanted).abs() <= (wanted.abs() * 0.05).max(1.0) {
                    continue;
                }
                let reach = |low: bool| {
                    let key = |p: &InspectedPart| if low { -p.min[axis] } else { p.max[axis] };
                    inspected.iter().max_by(|a, b| key(a).total_cmp(&key(b))).map_or("?", |p| p.name.as_str())
                };
                note(
                    Verdict::Doubtful,
                    format!(
                        "Expected {} mm along {letter}, but it measures {} mm, from {} ({}) to {} ({}).",
                        number(wanted),
                        number(whole[axis]),
                        number(min[axis]),
                        reach(true),
                        number(max[axis]),
                        reach(false)
                    ),
                    "It is not the size it was meant to be.",
                );
            }
        }
    }

    // Worth knowing, never held against the model: a wall hook has no reason to stand up.
    if min[2].abs() > 0.05 {
        let place = if min[2] < 0.0 { "below" } else { "above" };
        note(Verdict::Sound, format!("The lowest point is {} mm {place} the ground (Z = 0).", number(min[2].abs())), "");
    }
    // Parts set side by side hold each other up, which nothing here can see.
    for body in solids.iter().filter(|_| !is_assembly) {
        if body.min[2] - min[2] > 0.05 {
            // A lid over its box or a pot over its saucer has something under it.
            let is_under = |other: &Body| {
                other.min[2] < body.min[2] && (0..2).all(|a| other.min[a] < body.max[a] && body.min[a] < other.max[a])
            };
            if solids.len() <= MAXIMUM_ROWS && !solids.iter().any(is_under) {
                let height = number(body.min[2] - min[2]);
                note(Verdict::Sound, format!("{} hangs {height} mm up with nothing under it.", names(body)), "");
            }
            continue;
        }
        let support: Vec<[f64; 2]> = mesh
            .verts
            .iter()
            .filter(|v| v[2] - body.min[2] < 0.05 && (0..2).all(|a| v[a] >= body.min[a] && v[a] <= body.max[a]))
            .map(|v| [v[0], v[1]])
            .collect();
        let center = body.moment.map(|c| c / body.volume);
        if let Some(distance) = overhang([center[0], center[1]], support) {
            let text = if distance > 0.0 {
                format!("its centre of mass is {} mm outside its footprint", number(distance))
            } else {
                "it touches the ground only at a point or a line".to_owned()
            };
            note(Verdict::Sound, format!("Standing on its own, {} would fall over: {text}.", names(body)), "");
        }
    }
    if !hollows.is_empty() {
        note(Verdict::Sound, format!("It has {} sealed hollow space(s) inside that nothing can reach.", hollows.len()), "");
    }

    let mut rows = vec![format!("Separate bodies: {}, largest first.", solids.len())];
    for body in solids.iter().take(MAXIMUM_ROWS) {
        rows.push(format!(
            "- {}: {} mm, from ({}) to ({}), {} cm³",
            names(body),
            size(body.min, body.max).map(number).join(" × "),
            triple(body.min),
            triple(body.max),
            number(body.volume / 1_000.0)
        ));
    }
    if solids.len() > MAXIMUM_ROWS {
        rows.push(format!("- and {} more", solids.len() - MAXIMUM_ROWS));
    }
    let count = solids.len() as u32;
    // A hollow is wound inwards, so its volume is negative.
    let volume = solids.iter().chain(&hollows).map(|body| body.volume).sum();
    Inspection { volume: Some(volume), making, ..Inspection::new(findings, inspected, count, rows.join("\n")) }
}

/// What would go wrong with each body when it is printed in resin or cut from a block.
fn one_by_one(design: Design, mesh: &Surface, owner: &[usize], bodies: &[Body], is_bought: impl Fn(usize) -> bool) -> Vec<(usize, String)> {
    if design == Design::Resin {
        return sealed(bodies, "Liquid resin stays in there and breaks the print later. Give it two holes of 3 mm or wider, or make it solid.");
    }
    let mut found = sealed(bodies, "No cutter gets in there. Make it in two parts, or fill it.");
    found.extend(machining::troubles(mesh, owner, bodies, is_bought));
    found
}

/// Hollows that nothing leads into. Each is a surface of its own, wound inwards, in the smallest body around it.
fn sealed(bodies: &[Body], advice: &str) -> Vec<(usize, String)> {
    let hollows = bodies.iter().filter(|body| body.volume < -1.0).take(5);
    let around = |hollow: &Body| {
        let holds = |b: &Body| b.volume > 0.0 && (0..3).all(|a| b.min[a] <= hollow.min[a] && b.max[a] >= hollow.max[a]);
        (0..bodies.len()).filter(|id| holds(&bodies[*id])).min_by(|a, b| bodies[*a].volume.total_cmp(&bodies[*b].volume))
    };
    hollows
        .filter_map(|hollow| {
            let (low, high) = (triple(hollow.min), triple(hollow.max));
            let text = format!("has a sealed hollow of {:.0} mm³ between ({low}) and ({high}). {advice}", -hollow.volume);
            Some((around(hollow)?, text))
        })
        .collect()
}

/// Whether a part's name says that it is bought and not made, as the names in `workshop/hardware` do.
fn is_standard(name: &str) -> bool {
    const BOUGHT: [&str; 9] = ["screw", "bolt", "nut", "washer", "bearing", "insert", "o-ring", "spring", "magnet"];
    let name = name.to_lowercase();
    // The last word says what it is: a bearing block is no bearing. Sizes and numbers say nothing.
    let mut words = name.split(|c: char| !c.is_alphanumeric() && c != '-').filter(|word| !word.is_empty());
    words.rfind(|word| !word.contains(|c: char| c.is_ascii_digit())).is_some_and(|word| BOUGHT.contains(&word.trim_end_matches('s')))
}

/// Four parts called `leg` become `leg 1` to `leg 4`.
pub(crate) fn number_repeats<'a>(names: impl Iterator<Item = &'a mut String>, gap: &str) {
    let mut names: Vec<&mut String> = names.collect();
    let mut totals: HashMap<String, u32> = HashMap::new();
    for name in &names {
        *totals.entry((*name).clone()).or_default() += 1;
    }
    let mut seen: HashMap<String, u32> = HashMap::new();
    for name in names.iter_mut().filter(|name| totals.get(**name).is_some_and(|n| *n > 1)) {
        let index = seen.entry((*name).clone()).or_default();
        *index += 1;
        // Another one may be called `leg 1` already.
        while totals.contains_key(&format!("{name}{gap}{index}")) {
            *index += 1;
        }
        **name = format!("{name}{gap}{index}");
    }
}

/// Positions of the person's controls worth trying: both ends of every slider, then every other
/// choice and switch. One change at a time, from the values in force.
#[uniffi::export]
pub fn control_trials(controls: Vec<Parameter>, overrides: Vec<ParameterOverride>) -> Vec<ParameterOverride> {
    let mut sliders = Vec::new();
    let mut others = Vec::new();
    for parameter in controls {
        let current = overrides.iter().find(|o| o.name == parameter.name).map_or(&parameter.literal, |o| &o.literal);
        let (list, literals) = match &parameter.control {
            ParameterControl::Slider { min, max, .. } => (&mut sliders, vec![min.to_string(), max.to_string()]),
            ParameterControl::Toggle => (&mut others, vec![(current != "true").to_string()]),
            ParameterControl::Choice { options } => {
                (&mut others, options.iter().map(|o| o.literal.clone()).collect())
            }
            _ => continue,
        };
        list.extend(
            literals
                .into_iter()
                .filter(|l| l != current)
                .map(|literal| ParameterOverride { name: parameter.name.clone(), literal }),
        );
    }
    sliders.append(&mut others);
    sliders.truncate(MAXIMUM_TRIALS);
    sliders
}

/// What a trial broke that was fine before it, if anything.
#[uniffi::export]
pub fn trial_finding(
    controls: Vec<Parameter>,
    trial: ParameterOverride,
    before: Inspection,
    after: Inspection,
) -> Option<Finding> {
    let known: HashSet<&str> = before.findings.iter().map(|f| f.plain.as_str()).collect();
    let mut texts = Vec::new();
    // Switches and choices add and remove pieces on purpose; a slider should not.
    let is_slider = controls
        .iter()
        .any(|p| p.name == trial.name && matches!(p.control, ParameterControl::Slider { .. }));
    if is_slider && after.bodies != before.bodies && after.bodies > 0 && before.bodies > 0 {
        texts.push(format!("{} instead of {}.\n{}", count_bodies(after.bodies as usize), before.bodies, after.summary));
    }
    texts.extend(
        after
            .findings
            .into_iter()
            .filter(|f| f.weight != Verdict::Sound && !known.contains(f.plain.as_str()))
            .map(|f| f.text),
    );
    (!texts.is_empty()).then(|| Finding {
        weight: Verdict::Doubtful,
        text: format!("With {} at {}: {}", trial.name, trial.literal, texts.join("\n")),
        plain: "Some slider positions break the shape.".to_owned(),
    })
}
