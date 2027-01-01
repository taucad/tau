//! Measures a finished model and says what looks wrong, in words the assistant can act on.
//!
//! A picture shows proportions but hides a millimetre gap; a number finds the gap but not an ugly
//! curve. This module owns the numbers. Each finding names the part, says where it is and what the
//! likely cause is, because a bare "2 bodies" sends a language model guessing.
//!
//! It is measured on the fused model, the one an export would write, or on its parts and what they touch
//! ([`crate::contact`]), which is much quicker and says the same of sizes and bodies.
//!
//! A kernel hands over plain triangles and names ([`Measured`]), so every kernel is checked the same way.

use std::collections::{HashMap, HashSet};
use std::fmt;

use crate::kernel::Part;
use crate::matrix::Matrix;
use crate::protocol::{Design, PartWay, Verdict, design_is_judged, design_of_way, way_together};
use crate::{machining, printing};
use crate::ways::Ways;
use crate::source::{Parameter, ParameterControl, ParameterOverride};

/// Above this, fusing would hold a phone up for too long.
pub(crate) const MAXIMUM_TRIANGLES: usize = 400_000;
/// Slider positions tried at the end of a turn.
const MAXIMUM_TRIALS: usize = 24;
/// Bodies and parts described one by one before the rest are only counted.
pub(crate) const MAXIMUM_ROWS: usize = 24;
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
    pub min: Point,
    pub max: Point,
    /// The bodies of [`Whole`] it is in.
    pub bodies: Vec<usize>,
}

/// One part before it was fused with the others.
pub(crate) struct LoosePart {
    pub place: Place,
    pub points: Vec<Point>,
    /// Its triangles over `points`.
    pub tris: Vec<[u32; 3]>,
    /// It is made as a part of its own, and the whole joins what only touches.
    pub is_own: bool,
    pub way: Option<PartWay>,
}

/// Triangles wound outwards after a move, which a mirror would leave facing in.
pub(crate) fn wound(mut tris: Vec<[u32; 3]>, at: &Matrix) -> Vec<[u32; 3]> {
    if at.determinant() < 0.0 {
        tris.iter_mut().for_each(|t| t.swap(1, 2));
    }
    tris
}

/// Whose trouble it is: of a body of [`Whole`], or of one part.
pub(crate) enum Of {
    Body(usize),
    Part(usize),
}

/// What the parts are together.
pub(crate) struct Whole {
    /// Hollows are bodies with a volume below 0.
    pub bodies: Vec<Body>,
    /// Edges that do not close, and the box around them.
    pub open: Option<(usize, Point, Point)>,
    /// What would go wrong when it is made in the way that was asked about.
    pub making: Vec<(Of, String)>,
    /// Somebody asked about that, and there was too much to look at.
    pub is_unjudged: bool,
    /// Pairs of bodies that there was no room to compare.
    pub unknown: usize,
    /// Volumes are those of the parts added up, so what two of them share counts twice.
    pub is_sum: bool,
}

/// The model as a surface, for what is claimed about it.
pub(crate) struct Claimed {
    pub mesh: Surface,
    /// The name of each part, and the bodies of `mesh` it is in, as [`pieces`] numbers them.
    pub parts: Vec<(String, Vec<usize>)>,
    /// Each part has bodies of its own, with its hollows, because nothing was fused.
    pub is_assembly: bool,
}

/// How much is asked of a measurement.
#[derive(Clone, Copy, PartialEq, Debug)]
pub(crate) enum Depth<'a> {
    /// Sizes, bodies and faults. It costs about as much as what changed since the last time.
    Quick,
    /// Also how much material it is, and what would go wrong when each part is made in its way. All parts are fused for that.
    Full(Option<&'a Ways>),
    /// The surface of the whole model, to check claims against.
    Claims,
}

impl<'a> Depth<'a> {
    /// What says how each part is made, when somebody asks what would go wrong with it.
    pub fn ways(self) -> Option<&'a Ways> {
        match self {
            Self::Quick | Self::Claims => None,
            Self::Full(ways) => ways,
        }
    }

    /// How a part is made. `None` too when nobody asks.
    pub fn way(self, name: Option<&str>, made: Option<PartWay>, material: Option<&str>) -> Option<PartWay> {
        self.ways().and_then(|ways| ways.of(name, None, made, material))
    }

    /// The same for a part of a plan.
    pub fn way_of(self, part: &Part) -> Option<PartWay> {
        self.ways().and_then(|ways| ways.of(part.name.as_deref(), part.within.as_deref(), part.made, part.made_of.as_ref().and_then(|made_of| made_of.id)))
    }
}

/// Two parts that are in the same place.
pub(crate) struct Clash {
    pub parts: [String; 2],
    /// What they share in cubic millimetres, unless they are too detailed for that, and the box around it.
    pub volume: Option<f64>,
    pub min: Point,
    pub max: Point,
}

/// What a kernel knows about a finished model.
#[derive(Default)]
pub(crate) struct Measured {
    pub parts: Vec<MeasuredPart>,
    /// `None` when there was too much of it.
    pub whole: Option<Whole>,
    /// The parts are apart by themselves, and only stand beside each other.
    pub is_assembly: bool,
    /// The surface itself, when it was asked for with [`Depth::Claims`] and there is not too much of it.
    pub claimed: Option<Claimed>,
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
    /// What is wrong with parts of the warehouse, which are left out for it.
    pub faults: Vec<String>,
    /// Some of the model has no thickness.
    pub is_flat: bool,
}

/// A connected piece of the fused surface.
pub(crate) struct Body {
    pub min: Point,
    pub max: Point,
    pub volume: f64,
    /// Volume-weighted sum of tetrahedron centres; divide by `volume` for the centre of mass.
    pub moment: Point,
    /// What it stands on, seen from above.
    pub low: Vec<[f64; 2]>,
    pub parts: Vec<usize>,
}

/// Within this of its lowest point a body stands on the ground.
pub(crate) const STANDS: f64 = 0.05;

impl Measured {
    /// Puts parts and the one surface that they make together. Every part is in the bodies that have a corner of it.
    pub fn fused(mut self, parts: Vec<LoosePart>, mesh: &Surface, depth: Depth<'_>) -> Self {
        let cell = |p: &Point| p.map(|c| (c * 1_000.0).round() as i64);
        let mut places: HashMap<[i64; 3], usize> = HashMap::new();
        let open = open_edges(mesh);
        let (mut all, owner) = pieces(mesh);
        places.reserve(mesh.verts.len());
        for (vertex, id) in mesh.verts.iter().zip(&owner).filter(|(_, id)| **id != usize::MAX) {
            places.insert(cell(vertex), *id);
            if vertex[2] - all[*id].min[2] < STANDS {
                all[*id].low.push([vertex[0], vertex[1]]);
            }
        }
        let mut own = Vec::with_capacity(parts.len());
        for LoosePart { place, points, tris, is_own, way } in parts {
            let Some(first) = points.first() else { continue };
            let (mut min, mut max) = (*first, *first);
            for p in &points {
                for axis in 0..3 {
                    min[axis] = min[axis].min(p[axis]);
                    max[axis] = max[axis].max(p[axis]);
                }
            }
            let mut bodies: Vec<usize> = points.iter().filter_map(|p| places.get(&cell(p)).copied()).collect();
            bodies.sort_unstable();
            bodies.dedup();
            if bodies.is_empty() {
                // All of its corners are inside other parts, as with a rod between two walls.
                let holds = |b: &Body| (0..3).all(|a| b.min[a] <= min[a] + 1e-3 && b.max[a] >= max[a] - 1e-3);
                bodies.extend(
                    (0..all.len()).filter(|i| holds(&all[*i])).min_by(|a, b| all[*a].volume.total_cmp(&all[*b].volume)),
                );
            }
            own.push((Surface { verts: points, tris }, is_own, way));
            self.parts.push(MeasuredPart { place, min, max, bodies });
        }
        let making = if open.is_none() { self.making(own, depth.way(None, None, None), mesh, (&all, &owner)) } else { Vec::new() };
        if depth == Depth::Claims {
            let parts = self.parts.iter().map(|part| (part.place.name.clone(), part.bodies.clone())).collect();
            let mesh = Surface { verts: mesh.verts.clone(), tris: mesh.tris.clone() };
            self.claimed = Some(Claimed { mesh, parts, is_assembly: false });
        }
        self.whole = Some(Whole { bodies: all, open, making, is_unjudged: false, unknown: 0, is_sum: false });
        self
    }

    /// What would go wrong when each part is made in its way. `own` has them alone, in the order of `parts`.
    /// `usual` is for a body that has no corner of any part.
    fn making(
        &self,
        own: Vec<(Surface, bool, Option<PartWay>)>,
        usual: Option<PartWay>,
        mesh: &Surface,
        (bodies, owner): (&[Body], &[usize]),
    ) -> Vec<(Of, String)> {
        let mut ways: Vec<Vec<Option<PartWay>>> = vec![Vec::new(); bodies.len()];
        for (part, (.., way)) in self.parts.iter().zip(&own) {
            part.bodies.iter().for_each(|body| ways[*body].push(*way));
        }
        // Several ways in one body only touch there, and nobody makes them in one go.
        let together: Vec<_> = ways.into_iter().map(|ways| if ways.is_empty() { Ok(usual) } else { way_together(ways) }).collect();
        let mut making = Vec::new();
        let mut is_alone = vec![false; bodies.len()];
        for (index, (surface, is_own, way)) in own.into_iter().enumerate() {
            let design = design_of_way(way);
            let of = &self.parts[index].bodies;
            // Parts that touch are one body in the whole. A printer may lay them so, but the others make each by itself.
            let is_apart = is_own && matches!(design, Design::Resin | Design::Machining);
            if is_apart {
                of.iter().for_each(|body| is_alone[*body] = true);
            }
            if !design_is_judged(design) || !(is_apart || of.iter().any(|body| together[*body].is_err())) || making.len() >= MOST_TROUBLES {
                continue;
            }
            let (bodies, owner) = pieces(&surface);
            let found = troubles(&vec![design; bodies.len()], &surface, &owner, &bodies);
            making.extend(found.into_iter().map(|(_, text)| (Of::Part(index), text)));
        }
        let whole = |(id, way): (usize, Result<Option<PartWay>, ()>)| design_of_way(way.ok().flatten().filter(|_| !is_alone[id]));
        let designs: Vec<Design> = together.into_iter().enumerate().map(whole).collect();
        making.extend(troubles(&designs, mesh, owner, bodies).into_iter().map(|(body, text)| (Of::Body(body), text)));
        making.truncate(MOST_TROUBLES);
        making
    }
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
            bodies.push(Body { min: corner, max: corner, volume: 0.0, moment: [0.0; 3], low: Vec::new(), parts: Vec::new() });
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
pub(crate) fn inspect(measured: Measured, expected: Option<&Expectation>) -> Inspection {
    let mut findings = Vec::new();
    let mut note = |weight, text: String, plain: &str| findings.push(Finding { weight, text, plain: plain.to_owned() });

    let mut inspected: Vec<InspectedPart> = measured
        .parts
        .iter()
        .map(|part| InspectedPart {
            name: part.place.name.clone(),
            line: part.place.line,
            min: part.min.to_vec(),
            max: part.max.to_vec(),
            source_start: part.place.span.map(|s| s.0),
            source_end: part.place.span.map(|s| s.1),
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
    for fault in measured.faults {
        note(Verdict::Broken, format!("A part is not built. {fault}"), "A part does not fit its datasheet and is left out.");
    }
    if inspected.is_empty() {
        note(Verdict::Broken, "The model builds but contains no shape.".to_owned(), "There is nothing to show yet.");
        return Inspection::new(findings, inspected, 0, String::new());
    }
    let Some(Whole { mut bodies, open, making, is_unjudged, unknown, is_sum }) = measured.whole else {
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
    if let Some((count, min, max)) = open.filter(|_| !measured.is_flat) {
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
                "{a} and {b} run into each other: they share {} between ({}) and ({}). Parts may touch, but not be in \
                 the same place.",
                clash.volume.map_or_else(|| "space".to_owned(), |volume| format!("about {} mm³", number(volume))),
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

    if unknown > 0 {
        let text = format!("NOT CHECKED: whether {unknown} pairs of parts touch, so there may be fewer separate bodies.");
        note(Verdict::Sound, text, "Not all of it was checked, because it is too detailed.");
    }

    if is_unjudged {
        let text = "NOT CHECKED: what would go wrong when it is made, because it is too detailed for that.".to_owned();
        note(Verdict::Sound, text, "Not all of it was checked, because it is too detailed.");
    }

    // Bodies: what would come apart in the hand.
    for (index, part) in measured.parts.iter().enumerate() {
        for id in &part.bodies {
            bodies[*id].parts.push(index);
        }
    }
    let names = |body: &Body| {
        let mut names: Vec<&str> = body.parts.iter().map(|i| inspected[*i].name.as_str()).collect();
        let more = names.len().saturating_sub(6);
        names.truncate(6);
        let list = if names.is_empty() { "a loose piece".to_owned() } else { names.join(" + ") };
        if more > 0 { format!("{list} and {more} more") } else { list }
    };
    let making = making.into_iter().map(|(of, text)| match of {
        Of::Body(body) => format!("{} {text}", names(&bodies[body])),
        Of::Part(part) => format!("{} {text}", inspected[part].name),
    });
    let making: Vec<String> = making.collect();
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

    let (mut min, mut max) = solids.first().map_or(([0.0; 3], [0.0; 3]), |body| (body.min, body.max));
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
    for body in solids.iter().filter(|_| !measured.is_assembly) {
        if body.min[2] - min[2] > STANDS {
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
        let center = body.moment.map(|c| c / body.volume);
        if let Some(distance) = overhang([center[0], center[1]], body.low.clone()) {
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
            "- {}: {} mm, from ({}) to ({}), {} cm³{}",
            names(body),
            size(body.min, body.max).map(number).join(" × "),
            triple(body.min),
            triple(body.max),
            number(body.volume / 1_000.0),
            if is_sum && body.parts.len() > 1 { " in its parts" } else { "" }
        ));
    }
    if solids.len() > MAXIMUM_ROWS {
        rows.push(format!("- and {} more", solids.len() - MAXIMUM_ROWS));
    }
    let count = solids.len() as u32;
    // A hollow is wound inwards, so its volume is negative.
    let volume = solids.iter().chain(&hollows).map(|body| body.volume).sum();
    Inspection { volume: (!is_sum).then_some(volume), making, ..Inspection::new(findings, inspected, count, rows.join("\n")) }
}

/// What to do about a sealed hollow, in resin and in a block.
pub(crate) const RESIN_STAYS: &str = "Liquid resin stays in there and breaks the print later. Give it two holes of 3 mm or wider, or make it solid.";
pub(crate) const NO_CUTTER: &str = "No cutter gets in there. Make it in two parts, or fill it.";

/// What would go wrong with each body when it is made as the design in its place of `designs` asks.
pub(crate) fn troubles(designs: &[Design], mesh: &Surface, owner: &[usize], bodies: &[Body]) -> Vec<(usize, String)> {
    let mut found = Vec::new();
    for design in [Design::Printing, Design::Resin, Design::Machining] {
        let is_so = |id: usize| designs[id] == design;
        if !designs.contains(&design) {
            continue;
        }
        match design {
            Design::Printing => found.extend(printing::troubles(mesh, owner, bodies, is_so)),
            Design::Resin => found.extend(sealed(bodies, RESIN_STAYS, is_so)),
            Design::Machining => {
                found.extend(sealed(bodies, NO_CUTTER, is_so));
                found.extend(machining::troubles(mesh, owner, bodies, is_so));
            }
            Design::Realistic | Design::SheetMetal | Design::Woodworking => {}
        }
    }
    found
}

/// Hollows that nothing leads into. Each is a surface of its own, wound inwards, in the smallest body around it, which
/// `is_so` picks.
pub(crate) fn sealed(bodies: &[Body], advice: &str, is_so: impl Fn(usize) -> bool) -> Vec<(usize, String)> {
    let around = |hollow: &Body| {
        let holds = |b: &Body| b.volume > 0.0 && (0..3).all(|a| b.min[a] <= hollow.min[a] && b.max[a] >= hollow.max[a]);
        (0..bodies.len()).filter(|id| holds(&bodies[*id])).min_by(|a, b| bodies[*a].volume.total_cmp(&bodies[*b].volume))
    };
    bodies
        .iter()
        .filter(|body| body.volume < -1.0)
        .filter_map(|hollow| Some((around(hollow).filter(|id| is_so(*id))?, hollow)))
        .take(5)
        .map(|(id, hollow)| {
            let (low, high) = (triple(hollow.min), triple(hollow.max));
            (id, format!("has a sealed hollow of {:.0} mm³ between ({low}) and ({high}). {advice}", -hollow.volume))
        })
        .collect()
}

/// Whether a part's name says that it is bought and not made, as the names in `workshop/hardware` do.
pub(crate) fn is_standard(name: &str) -> bool {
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
