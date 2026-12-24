//! OpenSCAD, through OpenRSCAD.

use std::sync::{Arc, Mutex, MutexGuard, PoisonError};

use openrscad_eval::{EvalOutput, FileResolver, LoadedFile, eval_program_with_budget};
use openrscad_geom::{
    self as geom, CacheEnvelope, GeomCache, Kernel as _, Mesh, RustManifoldKernel, render_cached_diag,
    render_groups_cached,
};
use openrscad_ir::Node;

use crate::engine::{EngineError, ExportFormat};
use crate::kernel::{BUILD, Identity, Input, Kernel, KeyHasher, Part, Plan, Recipe, Region, Shape, ShapeKey, Stop};
use crate::mesh::PartMesh;
use crate::parts::{self, DisplayMode};
use crate::reads::Files;
use crate::source;

/// Evaluation steps before a model is refused. The evaluator cannot be interrupted.
const EVALUATION_BUDGET: u64 = 200_000_000;
/// Subtrees kept in the CSG cache, whatever their size.
const CACHED_SUBTREES: usize = 8_192;
const IDENTITY: Identity = Identity { id: "openrscad", version: "1" };

#[derive(Default)]
pub(crate) struct OpenRscad {
    cache: Arc<Mutex<GeomCache>>,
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

fn envelope() -> CacheEnvelope {
    CacheEnvelope { engine_version: BUILD.to_owned(), kernel_id: RustManifoldKernel::new().id().to_owned() }
}

fn failed(error: geom::GeomError) -> EngineError {
    EngineError::Geometry { reason: error.to_string() }
}

/// `include`, `use` and `import` through the project's own files.
struct Resolver<'a>(&'a dyn Files);

/// The path a file names, from the project's root. `None` when it leaves the project.
fn resolve(path: &str, from: &str) -> Option<String> {
    let mut names: Vec<&str> = Vec::new();
    for name in from.split('/').chain(path.split('/')) {
        match name {
            "" | "." => {}
            ".." => {
                names.pop()?;
            }
            name => names.push(name),
        }
    }
    Some(names.join("/"))
}

impl FileResolver for Resolver<'_> {
    fn load(&self, path: &str, from_dir: &str) -> Option<LoadedFile> {
        let key = resolve(path, from_dir)?;
        let source = std::str::from_utf8(&self.0.read(&key)?).ok()?.to_owned();
        let dir = key.rsplit_once('/').map_or("", |(dir, _)| dir).to_owned();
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
    let dir = input.path.rsplit_once('/').map_or("", |(dir, _)| dir);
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
    fn extensions(&self) -> &'static [&'static str] {
        &["scad"]
    }

    fn plan(&self, input: &Input<'_>, stop: &Stop) -> Result<Plan, EngineError> {
        let (output, warnings) = evaluate(input)?;
        stop.check()?;
        let parts = parts::split(output.node)
            .into_iter()
            .map(|piece| Part {
                recipe: Arc::new(Subtree::new(piece.node, Arc::clone(&self.cache))),
                transform: piece.transform,
                color: piece.color,
                mode: piece.mode,
                span: piece.span,
            })
            .collect();
        Ok(Plan { parts, warnings, echoes: output.echoes })
    }

    fn export(&self, input: &Input<'_>, format: ExportFormat, stop: &Stop) -> Result<Vec<u8>, EngineError> {
        let (output, _) = evaluate(input)?;
        stop.check()?;
        let node: &Node = &output.node;
        let (mesh, diagnostics) =
            render_cached_diag(node, &RustManifoldKernel::new(), &mut lock(&self.cache)).map_err(failed)?;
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
        })
    }

    fn trim(&self, bytes: usize) {
        lock(&self.cache).trim_to(CACHED_SUBTREES, bytes);
    }

    fn clear(&self) {
        *lock(&self.cache) = GeomCache::default();
    }

    fn save_cache(&self) -> Vec<u8> {
        lock(&self.cache).export_since(0, &envelope())
    }

    fn load_cache(&self, bytes: &[u8]) -> bool {
        lock(&self.cache).import_bytes(bytes, &envelope()).is_ok()
    }
}

/// One part of the evaluated tree.
struct Subtree {
    node: Node,
    key: ShapeKey,
    cache: Arc<Mutex<GeomCache>>,
}

impl Subtree {
    fn new(node: Node, cache: Arc<Mutex<GeomCache>>) -> Self {
        let mut hasher = KeyHasher::new(IDENTITY);
        parts::hash(&node, &mut hasher);
        Self { key: hasher.key(), node, cache }
    }
}

fn region(mesh: &Mesh, color: Option<[f32; 4]>, mode: DisplayMode) -> Option<Region> {
    let (lo, hi) = mesh.bbox()?;
    Some(Region {
        mesh: PartMesh::new(mesh),
        color,
        mode,
        corners: (0..8)
            .map(|i| std::array::from_fn(|axis| if i >> axis & 1 == 0 { lo[axis] } else { hi[axis] }))
            .collect(),
    })
}

impl Recipe for Subtree {
    fn key(&self) -> ShapeKey {
        self.key
    }

    fn build(&self, _stop: &Stop) -> Result<Shape, EngineError> {
        let kernel = RustManifoldKernel::new();
        let mut cache = lock(&self.cache);
        let (fused, diagnostics) = render_cached_diag(&self.node, &kernel, &mut cache).map_err(failed)?;
        // A colour inside a boolean splits the part into regions; otherwise the fused mesh is the part.
        let regions = if geom::has_display_attrs(&self.node) {
            render_groups_cached(&self.node, &kernel, &mut cache)
                .map_err(failed)?
                .into_iter()
                .filter_map(|group| {
                    let mode = match group.mode {
                        geom::DisplayMode::Solid => DisplayMode::Solid,
                        geom::DisplayMode::Highlight => DisplayMode::Highlight,
                        geom::DisplayMode::Background => DisplayMode::Background,
                    };
                    region(&group.mesh, (group.color != geom::DEFAULT_COLOR).then_some(group.color), mode)
                })
                .collect()
        } else {
            region(&fused, None, DisplayMode::Solid).into_iter().collect()
        };
        Ok(Shape { regions, warnings: diagnostics.warnings, errors: diagnostics.errors })
    }
}
