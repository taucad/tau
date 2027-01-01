//! OpenSCAD, through OpenRSCAD.

use std::collections::{BTreeMap, HashSet};
use std::sync::{Arc, Mutex, MutexGuard, PoisonError};

use openrscad_eval::{EvalOutput, FileResolver, LoadedFile, eval_program_with_budget};
use openrscad_geom::{
    self as geom, GeomCache, Mesh, render_cached_diag, render_groups_cached,
};
use openrscad_ir::Node;
use openrscad_syntax::Program;

use crate::claims::exactly::Skin;
use crate::contact::{self, Together};
use crate::engine::{EngineError, ExportFormat, Finish};
use crate::facts;
use crate::formula;
use crate::inspect::{CONTACT, Depth, LoosePart, MAXIMUM_TRIANGLES, Measured, Place, Surface, wound};
use crate::kernel::{ExactShape, Identity, Input, Kernel, KeyHasher, Part, Plan, Recipe, Region, Shape, ShapeKey, Stop, no_exact_surfaces, no_flat_pattern};
use crate::libraries;
use crate::materials::MadeOf;
use crate::memo::{Memo, Steps};
use crate::modules::Modules;
use crate::outline::{OutlineKind, OutlineNode};
use crate::parts::{self, DisplayMode};
use crate::reads::{Files, folder, resolve};
use crate::source::{self, Parameter, Stated};
use crate::values::ModelFacts;

/// Evaluation steps before a model is refused. The evaluator cannot be interrupted.
const EVALUATION_BUDGET: u64 = 200_000_000;
/// Subtrees kept in the CSG cache, whatever their size.
const CACHED_SUBTREES: usize = 8_192;
const IDENTITY: Identity = Identity { id: "openrscad", version: "1" };

#[derive(Default)]
pub(crate) struct OpenRscad {
    kept: Arc<Kept>,
}

/// What earlier builds left behind: whole subtrees, and the steps inside their booleans.
#[derive(Default)]
pub(crate) struct Kept {
    subtrees: Mutex<GeomCache>,
    steps: Memo,
}

impl Kept {
    pub fn trim(&self, bytes: usize) {
        // The steps earn their place: without them one changed feature redoes the whole body.
        let steps = self.steps.trim(bytes / 2);
        lock(&self.subtrees).trim_to(CACHED_SUBTREES, bytes - steps);
    }

    pub fn clear(&self) {
        *lock(&self.subtrees) = GeomCache::default();
        self.steps.clear();
    }
}

/// A panic can leave the cache half written, so a poisoned one starts again empty.
fn lock(cache: &Mutex<GeomCache>) -> MutexGuard<'_, GeomCache> {
    cache.lock().unwrap_or_else(|poisoned: PoisonError<_>| {
        let mut inner = poisoned.into_inner();
        *inner = GeomCache::default();
        cache.clear_poison();
        inner
    })
}

fn failed(error: geom::GeomError) -> EngineError {
    match error {
        geom::GeomError::Cancelled => EngineError::Cancelled,
        error => EngineError::Geometry { reason: error.to_string() },
    }
}

/// `include`, `use` and `import`, from the project's own files first and then the libraries.
struct Resolver<'a>(&'a dyn Files);

impl FileResolver for Resolver<'_> {
    fn load(&self, path: &str, from_dir: &str) -> Option<LoadedFile> {
        let asked = Self::path(path, from_dir)?;
        let own = if libraries::owns(&asked) { None } else { self.0.read(&asked) };
        let (key, source) = match own {
            Some(bytes) => (asked, std::str::from_utf8(&bytes).ok()?.to_owned()),
            None => libraries::find(&asked).map(|(key, text)| (key, text.to_owned()))?,
        };
        let dir = format!("/{}", folder(&key));
        Some(LoadedFile { key, source, dir })
    }

    fn load_bytes(&self, path: &str, from_dir: &str) -> Option<Vec<u8>> {
        self.0.read(&Self::path(path, from_dir)?).map(|bytes| bytes.to_vec())
    }
}

impl Resolver<'_> {
    /// The evaluator joins a nested file's path to its folder itself, then asks again from that
    /// same folder. Every folder it gets from us starts with a slash, so such a path does too, and
    /// is not joined a second time.
    fn path(path: &str, from_dir: &str) -> Option<String> {
        resolve(path, if path.starts_with('/') { "" } else { from_dir })
    }
}

/// An error at `span`. The evaluator gives a place outside the text for a statement of another file.
fn error_at(text: &str, span: Option<std::ops::Range<usize>>, reason: String) -> EngineError {
    match span {
        Some(span) if span.start <= text.len() => {
            EngineError::Source { line: source::line_of(text, span.start), reason }
        }
        _ => EngineError::Geometry { reason },
    }
}

/// Starts the numbers of `rands` from the beginning. They go on from one evaluation to the next, so without this a part
/// would get another shape for what was built before it. Only `rands` with a seed can set them, and this seed gives the
/// numbers that a new thread begins with.
fn restart_random_numbers(resolver: &Resolver<'_>) -> Result<(), EngineError> {
    let seed = f64::from_bits(0x9E37_79B9_7F4A_7C15 ^ 0x2545_F491_4F6C_DD1D);
    let failed = |reason| EngineError::Internal { reason };
    let restart = format!("numbers = rands(0, 1, 0, {seed:e});");
    let program = openrscad_syntax::parse(&restart).map_err(|e| failed(e.message))?;
    eval_program_with_budget(&program, resolver, "", EVALUATION_BUDGET).map_err(|e| failed(e.message))?;
    Ok(())
}

fn evaluate(input: &Input<'_>) -> Result<(EvalOutput, Program, Vec<String>), EngineError> {
    evaluate_text(&input.text()?, input)
}

fn evaluate_text(text: &str, input: &Input<'_>) -> Result<(EvalOutput, Program, Vec<String>), EngineError> {
    let mut program = openrscad_syntax::parse(text)
        .map_err(|e| EngineError::Source { line: source::line_of(text, e.span.start), reason: e.message })?;
    let mut warnings = source::apply_overrides(&mut program, input.overrides);
    let dir = folder(input.path);
    let resolver = Resolver(input.files);
    restart_random_numbers(&resolver)?;
    let output = eval_program_with_budget(&program, &resolver, dir, EVALUATION_BUDGET)
        .map_err(|e| error_at(text, e.span, e.message))?;
    warnings.extend(output.warnings.iter().map(|w| match &w.span {
        Some(span) => format!("Line {}: {}", source::line_of(text, span.start), w.message),
        None => w.message.clone(),
    }));
    Ok((output, program, warnings))
}

impl Kernel for OpenRscad {
    fn identity(&self) -> Identity {
        IDENTITY
    }

    fn extensions(&self) -> &'static [&'static str] {
        &["scad"]
    }

    fn parameters(&self, text: &str) -> Vec<Parameter> {
        source::parameters(text)
    }

    fn facts(&self, input: &Input<'_>) -> Result<ModelFacts, EngineError> {
        let text = input.text()?;
        let values = source::parameters(&text);
        Ok(facts::now(&formula::rules(&text, &values), &values, input.overrides))
    }

    fn plan(&self, input: &Input<'_>, stop: &Stop) -> Result<Plan, EngineError> {
        let (output, program, warnings) = evaluate(input)?;
        stop.check()?;
        let names = Modules::of(&program).names(&output.node);
        let stated = Stated::by(&program);
        let parts = parts::split(output.node)
            .into_iter()
            .zip(names)
            .map(|(piece, name)| (stated.of(name.as_deref()), stated.made(name.as_deref()), piece, name))
            .map(|(row, made, piece, name)| Part {
                name,
                within: None,
                recipe: Arc::new(Subtree::new(piece.node, Arc::clone(&self.kept))),
                transform: piece.transform,
                color: piece.color.or(row.map(|row| row.look.shown())),
                finish: if piece.color.is_some() { Finish::PLAIN } else { Finish::of(row) },
                mode: piece.mode,
                made_of: row.map(MadeOf::from),
                made,
                given: None,
                span: piece.span,
            })
            .collect();
        Ok(Plan { parts, warnings, errors: Vec::new(), echoes: output.echoes, ..Plan::default() })
    }

    /// The question comes after the model in the same text, so it sees all of its values, modules and functions.
    fn ask(&self, input: &Input<'_>, about: &str, stop: &Stop) -> Result<Vec<String>, EngineError> {
        let question = input.text()?;
        let model = Input { path: about, ..*input }.text()?;
        let above = model.matches('\n').count() as u32 + 1;
        let (output, _, warnings) = evaluate_text(&format!("{model}\n{question}"), input).map_err(|error| match error {
            EngineError::Source { line, reason } if line > above => EngineError::Source { line: line - above, reason },
            EngineError::Source { line, reason } => EngineError::Geometry { reason: format!("{about}, line {line}: {reason}") },
            error => error,
        })?;
        stop.check()?;
        let said = output.echoes.iter().map(|line| line.strip_prefix("ECHO: ").unwrap_or(line).to_owned());
        Ok(said.chain(warnings.into_iter().map(|warning| format!("Warning: {warning}"))).collect())
    }

    fn export(&self, input: &Input<'_>, format: ExportFormat, stop: &Stop) -> Result<Vec<u8>, EngineError> {
        let (output, ..) = evaluate(input)?;
        stop.check()?;
        let node: &Node = &output.node;
        let (mesh, diagnostics) =
            render_cached_diag(node, &self.kept.steps.until(stop), &mut lock(&self.kept.subtrees)).map_err(failed)?;
        if let Some(reason) = diagnostics.errors.into_iter().next() {
            return Err(EngineError::Geometry { reason });
        }
        if mesh.is_empty() || geom::is_2d(node) {
            return Err(EngineError::Geometry { reason: "There is no solid to export".to_owned() });
        }
        Ok(match format {
            ExportFormat::Stl => mesh.to_binary_stl(),
            ExportFormat::ThreeMf => mesh.to_3mf(),
            ExportFormat::Obj => mesh.to_obj().into_bytes(),
            ExportFormat::Step => return Err(no_exact_surfaces()),
            ExportFormat::Dxf => return Err(no_flat_pattern()),
            ExportFormat::Usdz | ExportFormat::Mjcf => {
                return Err(EngineError::Internal { reason: "It is written from the plan".to_owned() });
            }
        })
    }

    fn exact(&self, _input: &Input<'_>, _look: &mut dyn FnMut(&Skin) -> bool, _stop: &Stop) -> Result<ExactShape, EngineError> {
        Ok(ExactShape::None)
    }

    fn measure(&self, input: &Input<'_>, depth: Depth<'_>, stop: &Stop) -> Result<Measured, EngineError> {
        let (output, program, _) = evaluate(input)?;
        stop.check()?;
        let (names, stated) = (Modules::of(&program).names(&output.node), Stated::by(&program));
        let text = &*input.text()?;
        let outline = crate::engine::model_outline(text.to_owned());
        let places = Places::new(text, &outline);
        let mut cache = lock(&self.kept.subtrees);
        let kernel = &self.kept.steps.until(stop);
        let mut measured = Measured { is_flat: geom::is_2d(&output.node), ..Measured::default() };
        let mut empty: Vec<Option<(u32, u32)>> = Vec::new();
        let (mut triangles, mut loose) = (0, Vec::new());
        for (piece, name) in parts::split(output.node.clone()).into_iter().zip(names) {
            if piece.mode == DisplayMode::Background {
                continue;
            }
            stop.check()?;
            let (mesh, _) = render_cached_diag(&piece.node, kernel, &mut cache).map_err(failed)?;
            if mesh.is_empty() {
                empty.push(piece.span);
                continue;
            }
            triangles += mesh.tris.len();
            loose.push(LoosePart {
                place: places.at(piece.span),
                points: mesh.verts.iter().map(|v| piece.transform.apply(*v)).collect(),
                tris: wound(mesh.tris.clone(), &piece.transform),
                is_own: false,
                way: depth.way(name.as_deref(), stated.made(name.as_deref()), stated.of(name.as_deref()).map(|row| row.id)),
            });
        }
        // A statement in a loop may make nothing on some rounds; only one that never does is a fault.
        empty.retain(|span| loose.iter().all(|part| part.place.span != *span));
        empty.sort_unstable();
        empty.dedup();
        measured.empty = empty.into_iter().map(|span| places.at(span)).collect();
        if triangles > MAXIMUM_TRIANGLES {
            // Joining would take too long, so its parts are compared. The plan takes the cache itself.
            drop(cache);
            let plan = input.planner.plan_within(input.path, input.overrides, input.files, stop)?;
            let place = |_: Option<&str>| Place { name: "Part".to_owned(), line: 1, span: None };
            let found = contact::measured(&plan, &input.planner.contacts, Together::Joined, depth, place, stop)?;
            return Ok(Measured { is_flat: measured.is_flat, empty: measured.empty, ..found });
        }
        stop.check()?;
        let (fused, diagnostics) = render_cached_diag(&output.node, kernel, &mut cache).map_err(failed)?;
        measured.errors = diagnostics.errors;
        let Mesh { verts, tris } = fused.welded(CONTACT);
        let surface = Surface { verts, tris };
        let mut cuts = Cuts { kernel, cache: &mut cache, missed: BTreeMap::new() };
        cuts.walk(&output.node);
        // A stopped walk could call a good cut a miss.
        stop.check()?;
        measured.missed_cuts =
            cuts.missed.into_iter().filter(|(_, missed)| *missed).map(|(span, _)| places.at(Some(span))).collect();
        Ok(measured.fused(loose, &surface, depth))
    }

    fn trim(&self, bytes: usize) {
        self.kept.trim(bytes);
    }

    fn clear(&self) {
        self.kept.clear();
    }
}

/// One part of the evaluated tree.
pub(crate) struct Subtree {
    node: Node,
    key: ShapeKey,
    kept: Arc<Kept>,
}

impl Subtree {
    pub fn new(node: Node, kept: Arc<Kept>) -> Self {
        let mut hasher = KeyHasher::new(IDENTITY);
        parts::hash(&node, &mut hasher);
        Self { key: hasher.key(), node, kept }
    }
}

impl Recipe for Subtree {
    fn key(&self) -> ShapeKey {
        self.key
    }

    fn build(&self, stop: &Stop) -> Result<Shape, EngineError> {
        let kernel = &self.kept.steps.until(stop);
        let mut cache = lock(&self.kept.subtrees);
        let (fused, diagnostics) = render_cached_diag(&self.node, kernel, &mut cache).map_err(failed)?;
        // A colour inside a boolean splits the part into regions; otherwise the fused mesh is the part.
        let regions = if geom::has_display_attrs(&self.node) {
            render_groups_cached(&self.node, kernel, &mut cache)
                .map_err(failed)?
                .into_iter()
                .filter_map(|group| {
                    let mode = match group.mode {
                        geom::DisplayMode::Solid => DisplayMode::Solid,
                        geom::DisplayMode::Highlight => DisplayMode::Highlight,
                        geom::DisplayMode::Background => DisplayMode::Background,
                    };
                    Region::new(&group.mesh, (group.color != geom::DEFAULT_COLOR).then_some(group.color), mode)
                })
                .collect()
        } else {
            Region::new(&fused, None, DisplayMode::Solid).into_iter().collect()
        };
        Ok(Shape { regions, warnings: diagnostics.warnings, errors: diagnostics.errors })
    }
}

/// Finds the words for a statement.
struct Places<'a> {
    source: &'a str,
    outline: &'a [OutlineNode],
    /// The model's own modules.
    defined: HashSet<&'a str>,
}

impl<'a> Places<'a> {
    fn new(source: &'a str, outline: &'a [OutlineNode]) -> Self {
        let defined = outline.iter().filter(|n| n.kind == OutlineKind::Definition).map(|n| n.name.as_str()).collect();
        Self { source, outline, defined }
    }

    /// The model's own module when the statement calls one, or else its first shape or operation.
    fn at(&self, span: Option<(u32, u32)>) -> Place {
        let (start, end) = span.unwrap_or_default();
        let mut calls = self
            .outline
            .iter()
            .filter(|n| n.kind == OutlineKind::Operation && n.start >= start && n.end <= end);
        let wrapper = |name: &str| matches!(name, "color" | "translate" | "rotate" | "scale" | "mirror" | "union");
        let name = calls
            .clone()
            .find(|n| self.defined.contains(n.name.as_str()))
            .or_else(|| calls.find(|n| !wrapper(&n.name)))
            .map_or_else(|| "unnamed".to_owned(), |n| n.name.clone());
        Place { name, line: source::line_of(self.source, start as usize), span }
    }
}

/// Cuts that take nothing away. A statement counts only when all of its uses miss, so a grid of
/// holes that runs past the edge is not reported.
struct Cuts<'a> {
    kernel: &'a Steps<'a>,
    cache: &'a mut GeomCache,
    missed: BTreeMap<(u32, u32), bool>,
}

impl Cuts<'_> {
    fn bounds(&mut self, node: &Node) -> Option<([f64; 3], [f64; 3])> {
        render_cached_diag(node, self.kernel, self.cache).ok()?.0.bbox()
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
