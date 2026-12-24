//! Measures a finished model and says what looks wrong, in words the assistant can act on.
//!
//! A picture shows proportions but hides a millimetre gap; a number finds the gap but not an ugly
//! curve. This module owns the numbers. Each finding names the part, says where it is and what the
//! likely cause is, because a bare "2 bodies" sends a language model guessing.
//!
//! Everything is measured on the fused model, the one an export would write.

use std::collections::{BTreeMap, HashMap, HashSet};

use openrscad_geom::{GeomCache, Mesh, RustManifoldKernel, is_2d, render_cached_diag};
use openrscad_ir::Node;

use crate::outline::{OutlineKind, OutlineNode};
use crate::parts::{DisplayMode, Part};
use crate::protocol::Verdict;
use crate::source::{self, ParameterControl, ParameterOverride};

/// Above this, fusing and measuring would hold a phone up for too long.
const MAXIMUM_TRIANGLES: usize = 400_000;
/// Slider positions tried at the end of a turn.
const MAXIMUM_TRIALS: usize = 24;
/// Bodies and parts described one by one before the rest are only counted.
const MAXIMUM_ROWS: usize = 24;
const CONTACT: f64 = 1e-6;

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
    /// The measurements, one a line.
    pub summary: String,
}

type Point = [f64; 3];

/// A connected piece of the fused surface.
struct Body {
    min: Point,
    max: Point,
    volume: f64,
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
        Self { verdict, findings, parts, bodies, summary }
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

/// The words a part goes by: the model's own module when a statement calls one.
fn name_of(outline: &[OutlineNode], defined: &HashSet<&str>, span: Option<(u32, u32)>) -> String {
    let Some((start, end)) = span else { return "unnamed".to_owned() };
    let mut calls = outline
        .iter()
        .filter(|n| n.kind == OutlineKind::Operation && n.start >= start && n.end <= end);
    let wrapper = |name: &str| matches!(name, "color" | "translate" | "rotate" | "scale" | "mirror" | "union");
    calls
        .clone()
        .find(|n| defined.contains(n.name.as_str()))
        .or_else(|| calls.find(|n| !wrapper(&n.name)))
        .map_or_else(|| "unnamed".to_owned(), |n| n.name.clone())
}

fn find(parent: &mut [u32], mut index: u32) -> u32 {
    while parent[index as usize] != index {
        parent[index as usize] = parent[parent[index as usize] as usize];
        index = parent[index as usize];
    }
    index
}

/// The connected pieces of a welded mesh, and the piece each vertex belongs to.
fn pieces(mesh: &Mesh) -> (Vec<Body>, Vec<usize>) {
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

/// The box around edges that do not close, if any.
fn open_edges(mesh: &Mesh) -> Option<(usize, Point, Point)> {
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

/// Cuts that take nothing away. A statement counts only when all of its uses miss, so a grid of
/// holes that runs past the edge is not reported.
struct Cuts<'a> {
    cache: &'a mut GeomCache,
    missed: BTreeMap<(u32, u32), bool>,
}

impl Cuts<'_> {
    fn bounds(&mut self, node: &Node) -> Option<(Point, Point)> {
        render_cached_diag(node, &RustManifoldKernel::new(), self.cache).ok()?.0.bbox()
    }

    fn walk(&mut self, node: &Node) {
        match node {
            Node::Difference(children) => {
                if let Some((base, tools)) = children.split_first()
                    && let Some((low, high)) = self.bounds(base)
                {
                    for tool in tools {
                        let Node::Provenance { frame, .. } = tool else { continue };
                        if frame.call_site.source_id.0 != 0 {
                            continue;
                        }
                        let misses = self.bounds(tool).is_none_or(|(min, max)| {
                            (0..3).any(|axis| max[axis] < low[axis] - CONTACT || min[axis] > high[axis] + CONTACT)
                        });
                        let site = (frame.call_site.start, frame.call_site.end);
                        *self.missed.entry(site).or_insert(true) &= misses;
                    }
                }
                children.iter().for_each(|c| self.walk(c));
            }
            Node::Group(c) | Node::Union(c) | Node::Intersection(c) | Node::Hull(c) | Node::Minkowski(c) => {
                c.iter().for_each(|c| self.walk(c));
            }
            Node::LinearExtrude { child, .. }
            | Node::RotateExtrude { child, .. }
            | Node::Offset { child, .. }
            | Node::Translate { child, .. }
            | Node::Rotate { child, .. }
            | Node::Scale { child, .. }
            | Node::Mirror { child, .. }
            | Node::MultMatrix { child, .. }
            | Node::Resize { child, .. }
            | Node::Projection { child, .. }
            | Node::Color { child, .. }
            | Node::Highlight(child)
            | Node::Provenance { child, .. } => self.walk(child),
            _ => {}
        }
    }
}

/// Measure the model. The cache makes this cheap after a build and speeds up a later export.
pub(crate) fn inspect(
    source: &str,
    outline: &[OutlineNode],
    root: &Node,
    parts: &[Part<'_>],
    expected: Option<&Expectation>,
    cache: &mut GeomCache,
) -> Result<Inspection, String> {
    let kernel = RustManifoldKernel::new();
    let defined: HashSet<&str> =
        outline.iter().filter(|n| n.kind == OutlineKind::Definition).map(|n| n.name.as_str()).collect();
    let line = |offset: u32| source::line_of(source, offset as usize);
    let mut findings = Vec::new();
    let mut note = |weight, text: String, plain: &str| findings.push(Finding { weight, text, plain: plain.to_owned() });

    // Parts, by name and place.
    let mut inspected: Vec<InspectedPart> = Vec::new();
    let mut corners: Vec<Vec<Point>> = Vec::new();
    let mut triangles = 0;
    let mut empty: HashSet<(u32, u32)> = HashSet::new();
    let mut made: HashSet<(u32, u32)> = HashSet::new();
    for part in parts.iter().filter(|p| p.mode != DisplayMode::Background) {
        let (mesh, _) = render_cached_diag(part.node, &kernel, cache).map_err(|e| e.to_string())?;
        let site = part.span.unwrap_or_default();
        if mesh.is_empty() {
            empty.insert(site);
            continue;
        }
        made.insert(site);
        triangles += mesh.tris.len();
        let placed: Vec<Point> = mesh.verts.iter().map(|v| part.transform.apply(*v)).collect();
        let (mut min, mut max) = (placed[0], placed[0]);
        for p in &placed {
            for axis in 0..3 {
                min[axis] = min[axis].min(p[axis]);
                max[axis] = max[axis].max(p[axis]);
            }
        }
        inspected.push(InspectedPart {
            name: name_of(outline, &defined, part.span),
            line: line(site.0),
            min: min.to_vec(),
            max: max.to_vec(),
            source_start: part.span.map(|s| s.0),
            source_end: part.span.map(|s| s.1),
        });
        corners.push(placed);
    }
    number_repeats(&mut inspected);

    let mut vanished: Vec<_> = empty.difference(&made).copied().collect();
    vanished.sort_unstable();
    for site in vanished {
        note(
            Verdict::Doubtful,
            format!(
                "{} (line {}) makes nothing: a cut or an intersection removes all of it.",
                name_of(outline, &defined, Some(site)),
                line(site.0)
            ),
            "One of its pieces is missing.",
        );
    }
    if inspected.is_empty() {
        note(Verdict::Broken, "The model builds but contains no shape.".to_owned(), "There is nothing to show yet.");
        return Ok(Inspection::new(findings, inspected, 0, String::new()));
    }
    if triangles > MAXIMUM_TRIANGLES {
        let text = format!("NOT CHECKED: {triangles} triangles is too many to measure on a phone. Lower $fn if you can.");
        note(Verdict::Doubtful, text, "It is too detailed to be checked on this phone.");
        return Ok(Inspection::new(findings, inspected, 0, String::new()));
    }
    if is_2d(root) {
        note(
            Verdict::Doubtful,
            "At least one shape is flat and has no thickness. Give it some with linear_extrude.".to_owned(),
            "Part of it is flat, with no thickness.",
        );
    }

    let (fused, diagnostics) = render_cached_diag(root, &kernel, cache).map_err(|e| e.to_string())?;
    for error in diagnostics.errors {
        note(
            Verdict::Broken,
            format!("A combination failed, so the shape on screen is wrong: {error}"),
            "Part of the shape could not be built correctly.",
        );
    }
    let mesh = fused.welded(CONTACT);
    if let Some((count, min, max)) = open_edges(&mesh).filter(|_| !is_2d(root)) {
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
        return Ok(Inspection::new(findings, inspected, 0, String::new()));
    }

    let mut cuts = Cuts { cache, missed: BTreeMap::new() };
    cuts.walk(root);
    for ((start, end), _) in cuts.missed.into_iter().filter(|(_, missed)| *missed) {
        note(
            Verdict::Doubtful,
            format!(
                "The cut {} (line {}) removes nothing: it lies wholly outside what it should cut.",
                name_of(outline, &defined, Some((start, end))),
                line(start)
            ),
            "One of its holes or cuts is in the wrong place.",
        );
    }

    // Bodies: what would come apart in the hand.
    let (mut bodies, owner) = pieces(&mesh);
    let cell = |p: &Point| p.map(|c| (c * 1_000.0).round() as i64);
    let mut places: HashMap<[i64; 3], usize> = HashMap::with_capacity(mesh.verts.len());
    for (vertex, id) in mesh.verts.iter().zip(&owner).filter(|(_, id)| **id != usize::MAX) {
        places.insert(cell(vertex), *id);
    }
    for (index, placed) in corners.iter().enumerate() {
        let mut touched: Vec<usize> = placed.iter().filter_map(|p| places.get(&cell(p)).copied()).collect();
        touched.sort_unstable();
        touched.dedup();
        if touched.is_empty() {
            // All of its corners are inside other parts, as with a rod between two walls.
            let part = &inspected[index];
            let holds = |b: &Body| (0..3).all(|a| b.min[a] <= part.min[a] + 1e-3 && b.max[a] >= part.max[a] - 1e-3);
            touched.extend(
                (0..bodies.len())
                    .filter(|i| holds(&bodies[*i]))
                    .min_by(|a, b| bodies[*a].volume.total_cmp(&bodies[*b].volume)),
            );
        }
        for id in touched {
            bodies[id].parts.push(index);
        }
    }
    let (mut solids, hollows): (Vec<Body>, Vec<Body>) = bodies.into_iter().partition(|b| b.volume > 0.0);
    if solids.is_empty() && !is_2d(root) {
        note(
            Verdict::Broken,
            "The surface is inside out: reverse the point order of every face of the polyhedron.".to_owned(),
            "Part of the shape could not be built correctly.",
        );
        return Ok(Inspection::new(findings, inspected, 0, String::new()));
    }
    solids.sort_by(|a, b| b.volume.total_cmp(&a.volume).then(a.min[0].total_cmp(&b.min[0])));
    let names = |body: &Body| {
        let mut names: Vec<&str> = body.parts.iter().map(|i| inspected[*i].name.as_str()).collect();
        let more = names.len().saturating_sub(6);
        names.truncate(6);
        let list = if names.is_empty() { "a loose piece".to_owned() } else { names.join(" + ") };
        if more > 0 { format!("{list} and {more} more") } else { list }
    };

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
    for body in &solids {
        if body.min[2] - min[2] > 0.05 {
            if solids.len() <= MAXIMUM_ROWS {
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
    Ok(Inspection::new(findings, inspected, count, rows.join("\n")))
}

/// Four parts called `leg` become `leg 1` to `leg 4`.
fn number_repeats(parts: &mut [InspectedPart]) {
    let mut totals: HashMap<String, u32> = HashMap::new();
    for part in parts.iter() {
        *totals.entry(part.name.clone()).or_default() += 1;
    }
    let mut seen: HashMap<String, u32> = HashMap::new();
    for part in parts.iter_mut().filter(|p| totals.get(&p.name).is_some_and(|n| *n > 1)) {
        let index = seen.entry(part.name.clone()).or_default();
        *index += 1;
        part.name = format!("{} {index}", part.name);
    }
}

/// Positions of the person's controls worth trying: both ends of every slider, then every other
/// choice and switch. One change at a time, from the values in force.
#[uniffi::export]
pub fn control_trials(source: String, overrides: Vec<ParameterOverride>) -> Vec<ParameterOverride> {
    let mut sliders = Vec::new();
    let mut others = Vec::new();
    for parameter in source::parameters(&source) {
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
pub fn trial_finding(source: String, trial: ParameterOverride, before: Inspection, after: Inspection) -> Option<Finding> {
    let known: HashSet<&str> = before.findings.iter().map(|f| f.plain.as_str()).collect();
    let mut texts = Vec::new();
    // Switches and choices add and remove pieces on purpose; a slider should not.
    let is_slider = source::parameters(&source)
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
