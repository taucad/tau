//! OpenSCAD, through OpenRSCAD.

use std::sync::{Arc, Mutex, MutexGuard, PoisonError};

use openrscad_eval::{EvalOutput, FileResolver, LoadedFile, eval_program_with_budget};
use openrscad_geom::{
    self as geom, GeomCache, render_cached_diag, render_groups_cached,
};
use openrscad_ir::Node;

use crate::engine::{EngineError, ExportFormat};
use crate::kernel::{Identity, Input, Kernel, KeyHasher, Part, Plan, Recipe, Region, Shape, ShapeKey, Stop};
use crate::memo::Memo;
use crate::parts::{self, DisplayMode};
use crate::reads::{Files, folder, resolve};
use crate::source::{self, Parameter};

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
struct Kept {
    subtrees: Mutex<GeomCache>,
    steps: Memo,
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
    EngineError::Geometry { reason: error.to_string() }
}

/// `include`, `use` and `import` through the project's own files.
struct Resolver<'a>(&'a dyn Files);

impl FileResolver for Resolver<'_> {
    fn load(&self, path: &str, from_dir: &str) -> Option<LoadedFile> {
        let key = resolve(path, from_dir)?;
        let source = std::str::from_utf8(&self.0.read(&key)?).ok()?.to_owned();
        // From the root: the evaluator joins a nested file's path to its folder itself, then asks
        // again from that same folder. Without the slash `lib/a.scad` could not use its neighbour.
        let dir = format!("/{}", folder(&key));
        Some(LoadedFile { key, source, dir })
    }

    fn load_bytes(&self, path: &str, from_dir: &str) -> Option<Vec<u8>> {
        self.0.read(&resolve(path, from_dir)?).map(|bytes| bytes.to_vec())
    }
}

fn evaluate(input: &Input<'_>) -> Result<(EvalOutput, Vec<String>), EngineError> {
    let text = &*input.text()?;
    let mut program = openrscad_syntax::parse(text)
        .map_err(|e| EngineError::Source { line: source::line_of(text, e.span.start), reason: e.message })?;
    let mut warnings = source::apply_overrides(&mut program, input.overrides);
    let dir = folder(input.path);
    let output = eval_program_with_budget(&program, &Resolver(input.files), dir, EVALUATION_BUDGET).map_err(|e| {
        EngineError::Source { line: source::line_of(text, e.span.map_or(0, |s| s.start)), reason: e.message }
    })?;
    warnings.extend(output.warnings.iter().map(|w| match &w.span {
        Some(span) => format!("Line {}: {}", source::line_of(text, span.start), w.message),
        None => w.message.clone(),
    }));
    Ok((output, warnings))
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

    fn plan(&self, input: &Input<'_>, stop: &Stop) -> Result<Plan, EngineError> {
        let (output, warnings) = evaluate(input)?;
        stop.check()?;
        let parts = parts::split(output.node)
            .into_iter()
            .map(|piece| Part {
                name: None,
                recipe: Arc::new(Subtree::new(piece.node, Arc::clone(&self.kept))),
                transform: piece.transform,
                color: piece.color,
                mode: piece.mode,
                span: piece.span,
            })
            .collect();
        Ok(Plan { parts, warnings, errors: Vec::new(), echoes: output.echoes })
    }

    fn export(&self, input: &Input<'_>, format: ExportFormat, stop: &Stop) -> Result<Vec<u8>, EngineError> {
        let (output, _) = evaluate(input)?;
        stop.check()?;
        let node: &Node = &output.node;
        let (mesh, diagnostics) =
            render_cached_diag(node, &self.kept.steps, &mut lock(&self.kept.subtrees)).map_err(failed)?;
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
            ExportFormat::Usdz => return Err(EngineError::Internal { reason: "USDZ is packaged from the plan".to_owned() }),
        })
    }

    fn trim(&self, bytes: usize) {
        // The steps earn their place: without them one changed feature redoes the whole body.
        let steps = self.kept.steps.trim(bytes / 2);
        lock(&self.kept.subtrees).trim_to(CACHED_SUBTREES, bytes - steps);
    }

    fn clear(&self) {
        *lock(&self.kept.subtrees) = GeomCache::default();
        self.kept.steps.clear();
    }
}

/// One part of the evaluated tree.
struct Subtree {
    node: Node,
    key: ShapeKey,
    kept: Arc<Kept>,
}

impl Subtree {
    fn new(node: Node, kept: Arc<Kept>) -> Self {
        let mut hasher = KeyHasher::new(IDENTITY);
        parts::hash(&node, &mut hasher);
        Self { key: hasher.key(), node, kept }
    }
}

impl Recipe for Subtree {
    fn key(&self) -> ShapeKey {
        self.key
    }

    fn build(&self, _stop: &Stop) -> Result<Shape, EngineError> {
        let kernel = &self.kept.steps;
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
