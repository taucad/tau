//! The host-facing engine: one object that builds, caches and exports a model.

use std::collections::{HashMap, HashSet};
use std::sync::{Mutex, MutexGuard, PoisonError};
use std::time::Instant;

use openrscad_eval::{EvalOutput, NullResolver, eval_program_with_budget};
use openrscad_geom::{
    self as geom, CacheEnvelope, GeomCache, Kernel, Mesh, RustManifoldKernel, render_cached_diag, render_groups_cached,
};
use openrscad_ir::Node;

use crate::inspect::{self, Expectation, Inspection};
use crate::matrix::Matrix;
use crate::mesh::PartMesh;
use crate::outline::{OutlineNode, outline};
use crate::parts::{self, DisplayMode, Part};
use crate::source::{self, Parameter, ParameterOverride};

/// Evaluation steps before a model is refused. A generated script with a
/// runaway loop must end by itself: the app has no way to interrupt it.
const EVALUATION_BUDGET: u64 = 200_000_000;
/// Placed parts before a model is refused, so a runaway loop cannot fill the draw list.
const MAXIMUM_PARTS: usize = 20_000;
/// The evaluator recurses; a secondary iOS thread's default 512 KiB stack is far too small.
const STACK_BYTES: usize = 64 << 20;
/// Builds a mesh stays resident after its last use, so scrubbing back is instant.
const MESH_LIFETIME: u64 = 8;

#[derive(uniffi::Error, thiserror::Error, Clone, Debug, PartialEq)]
pub enum EngineError {
    #[error("Line {line}: {reason}")]
    Source { line: u32, reason: String },
    #[error("{reason}")]
    Geometry { reason: String },
    #[error("The value changed since it was shown")]
    StaleEdit,
    #[error("The model engine stopped unexpectedly: {reason}")]
    Internal { reason: String },
}

#[derive(uniffi::Record, Clone, Debug, PartialEq)]
pub struct Bounds {
    pub min: Vec<f64>,
    pub max: Vec<f64>,
}

/// One placed part. Instances with the same `mesh_key` share a mesh.
#[derive(uniffi::Record, Clone, Debug, PartialEq)]
pub struct Instance {
    pub mesh_key: u64,
    /// Column-major 4×4, sixteen values.
    pub transform: Vec<f32>,
    /// Red, green, blue, alpha from 0 to 1; `None` when the model sets no colour.
    pub color: Option<Vec<f32>>,
    pub mode: DisplayMode,
    /// Byte range of the statement that made the part.
    pub source_start: Option<u32>,
    pub source_end: Option<u32>,
}

/// A finished build. Meshes are fetched separately, by key, so an unchanged part
/// is never copied twice.
#[derive(uniffi::Record, Clone, Debug, PartialEq)]
pub struct Build {
    pub instances: Vec<Instance>,
    pub bounds: Option<Bounds>,
    pub triangle_count: u64,
    pub warnings: Vec<String>,
    /// Booleans that failed and were replaced by uncombined geometry. When this
    /// is not empty the model on screen is wrong somewhere.
    pub degradations: Vec<String>,
    pub echoes: Vec<String>,
    /// Distinct part shapes computed by this build, and those reused from earlier ones.
    pub rebuilt_parts: u32,
    pub reused_parts: u32,
    pub milliseconds: f64,
}

#[derive(uniffi::Enum, Clone, Copy, Debug, PartialEq, Eq)]
pub enum ExportFormat {
    Stl,
    ThreeMf,
    Obj,
}

/// One coloured region of a part. Most parts have exactly one.
#[derive(Clone)]
struct Region {
    mesh_key: u64,
    color: Option<[f32; 4]>,
    mode: DisplayMode,
    points: Vec<[f64; 3]>,
    triangles: u64,
}

struct Shape {
    regions: Vec<Region>,
    warnings: Vec<String>,
    errors: Vec<String>,
    last_used: u64,
}

#[derive(Default)]
struct State {
    cache: GeomCache,
    shapes: HashMap<u64, Shape>,
    meshes: HashMap<u64, PartMesh>,
    generation: u64,
}

#[derive(uniffi::Object)]
pub struct Engine {
    state: Mutex<State>,
    cache_bytes: usize,
}

fn envelope() -> CacheEnvelope {
    CacheEnvelope {
        engine_version: env!("CARGO_PKG_VERSION").to_owned(),
        kernel_id: RustManifoldKernel::new().id().to_owned(),
    }
}

fn evaluate(source: &str, overrides: &[ParameterOverride]) -> Result<(EvalOutput, Vec<String>), EngineError> {
    let mut program = openrscad_syntax::parse(source).map_err(|e| EngineError::Source {
        line: source::line_of(source, e.span.start),
        reason: e.message,
    })?;
    let mut warnings = source::apply_overrides(&mut program, overrides);
    let output = eval_program_with_budget(&program, &NullResolver, ".", EVALUATION_BUDGET).map_err(|e| {
        EngineError::Source {
            line: source::line_of(source, e.span.map_or(0, |s| s.start)),
            reason: e.message,
        }
    })?;
    warnings.extend(output.warnings.iter().map(|w| match &w.span {
        Some(span) => format!("Line {}: {}", source::line_of(source, span.start), w.message),
        None => w.message.clone(),
    }));
    Ok((output, warnings))
}

impl State {
    /// Render a part, or reuse it when its shape was built before and its meshes
    /// are still here or with the host.
    fn shape(&mut self, part: &Part<'_>, held: &HashSet<u64>) -> Result<bool, EngineError> {
        if let Some(shape) = self.shapes.get_mut(&part.key) {
            let present = |r: &Region| held.contains(&r.mesh_key) || self.meshes.contains_key(&r.mesh_key);
            if shape.regions.iter().all(present) {
                shape.last_used = self.generation;
                return Ok(false);
            }
        }
        let kernel = RustManifoldKernel::new();
        let failed = |e: geom::GeomError| EngineError::Geometry { reason: e.to_string() };
        let (fused, diagnostics) = render_cached_diag(part.node, &kernel, &mut self.cache).map_err(failed)?;
        // A colour inside a boolean splits the part into regions; otherwise the fused mesh is the part.
        let groups: Vec<(Mesh, Option<[f32; 4]>, DisplayMode)> = if geom::has_display_attrs(part.node) {
            render_groups_cached(part.node, &kernel, &mut self.cache)
                .map_err(failed)?
                .into_iter()
                .map(|g| {
                    let mode = match g.mode {
                        geom::DisplayMode::Solid => DisplayMode::Solid,
                        geom::DisplayMode::Highlight => DisplayMode::Highlight,
                        geom::DisplayMode::Background => DisplayMode::Background,
                    };
                    (g.mesh, (g.color != geom::DEFAULT_COLOR).then_some(g.color), mode)
                })
                .collect()
        } else {
            vec![(fused, None, DisplayMode::Solid)]
        };
        let mut regions = Vec::new();
        for (index, (mesh, color, mode)) in groups.into_iter().enumerate() {
            if mesh.is_empty() {
                continue;
            }
            let mesh_key = part.key.wrapping_add((index as u64).wrapping_mul(0x9E37_79B9_7F4A_7C15));
            let gpu = PartMesh::new(&mesh);
            regions.push(Region {
                mesh_key,
                color,
                mode,
                triangles: u64::from(gpu.triangle_count),
                points: box_corners(&mesh),
            });
            self.meshes.insert(mesh_key, gpu);
        }
        self.shapes.insert(
            part.key,
            Shape {
                regions,
                warnings: diagnostics.warnings,
                errors: diagnostics.errors,
                last_used: self.generation,
            },
        );
        Ok(true)
    }

    fn build(&mut self, source: &str, overrides: &[ParameterOverride], held: &HashSet<u64>) -> Result<Build, EngineError> {
        let started = Instant::now();
        let (output, mut warnings) = evaluate(source, overrides)?;
        let parts = parts::split(&output.node);
        if parts.len() > MAXIMUM_PARTS {
            return Err(EngineError::Geometry {
                reason: format!("The model has {} separate parts; the limit is {MAXIMUM_PARTS}", parts.len()),
            });
        }
        self.generation += 1;
        let (mut rebuilt, mut seen) = (0u32, HashMap::new());
        let mut degradations = Vec::new();
        let mut instances = Vec::with_capacity(parts.len());
        let mut bounds: Option<([f64; 3], [f64; 3])> = None;
        let mut triangles = 0u64;
        for part in &parts {
            let first = seen.insert(part.key, ()).is_none();
            if self.shape(part, held)? {
                rebuilt += 1;
            }
            let Some(shape) = self.shapes.get(&part.key) else { continue };
            if first {
                warnings.extend(shape.warnings.iter().cloned());
                degradations.extend(shape.errors.iter().cloned());
            }
            for region in &shape.regions {
                let mode = if region.mode == DisplayMode::Solid { part.mode } else { region.mode };
                if mode != DisplayMode::Background {
                    grow(&mut bounds, &part.transform, &region.points);
                }
                triangles += region.triangles;
                instances.push(Instance {
                    mesh_key: region.mesh_key,
                    transform: part.transform.to_columns_f32(),
                    color: region.color.or(part.color).map(Vec::from),
                    mode,
                    source_start: part.span.map(|s| s.0),
                    source_end: part.span.map(|s| s.1),
                });
            }
        }
        Ok(Build {
            instances,
            bounds: bounds.map(|(min, max)| Bounds { min: min.to_vec(), max: max.to_vec() }),
            triangle_count: triangles,
            warnings,
            degradations,
            echoes: output.echoes,
            rebuilt_parts: rebuilt,
            reused_parts: seen.len() as u32 - rebuilt,
            milliseconds: started.elapsed().as_secs_f64() * 1_000.0,
        })
    }

    /// Drop shapes no recent build used, then hold the CSG cache to its budget.
    fn trim(&mut self, cache_bytes: usize) {
        let oldest = self.generation.saturating_sub(MESH_LIFETIME);
        self.shapes.retain(|_, shape| shape.last_used >= oldest);
        let live: HashSet<u64> =
            self.shapes.values().flat_map(|s| s.regions.iter().map(|r| r.mesh_key)).collect();
        self.meshes.retain(|key, _| live.contains(key));
        let held: usize = self.meshes.values().map(PartMesh::byte_count).sum();
        self.cache.trim_to(8_192, cache_bytes.saturating_sub(held));
    }
}

/// The eight corners of a mesh's box: enough to bound it after any transform.
fn box_corners(mesh: &Mesh) -> Vec<[f64; 3]> {
    let Some((lo, hi)) = mesh.bbox() else { return Vec::new() };
    (0..8)
        .map(|i| std::array::from_fn(|axis| if i >> axis & 1 == 0 { lo[axis] } else { hi[axis] }))
        .collect()
}

fn grow(bounds: &mut Option<([f64; 3], [f64; 3])>, transform: &Matrix, points: &[[f64; 3]]) {
    for point in points {
        let p = transform.apply(*point);
        let (min, max) = bounds.get_or_insert((p, p));
        for axis in 0..3 {
            min[axis] = min[axis].min(p[axis]);
            max[axis] = max[axis].max(p[axis]);
        }
    }
}

/// Run engine work on its own deep stack and turn a panic into an error, so a
/// kernel bug costs one failed build instead of the app.
fn on_deep_stack<T: Send>(work: impl FnOnce() -> Result<T, EngineError> + Send) -> Result<T, EngineError> {
    std::thread::scope(|scope| {
        std::thread::Builder::new()
            .name("rev-zero-engine".to_owned())
            .stack_size(STACK_BYTES)
            .spawn_scoped(scope, work)
            .map_err(|e| EngineError::Internal { reason: e.to_string() })?
            .join()
            .unwrap_or_else(|panic| {
                let reason = panic
                    .downcast_ref::<String>()
                    .cloned()
                    .or_else(|| panic.downcast_ref::<&str>().map(|s| (*s).to_owned()))
                    .unwrap_or_else(|| "unknown".to_owned());
                Err(EngineError::Internal { reason })
            })
    })
}

impl Engine {
    /// A panic can leave the caches half written, so a poisoned state starts again empty.
    fn lock(&self) -> MutexGuard<'_, State> {
        self.state.lock().unwrap_or_else(|poisoned: PoisonError<_>| {
            let mut state = poisoned.into_inner();
            *state = State::default();
            self.state.clear_poison();
            state
        })
    }
}

#[uniffi::export]
impl Engine {
    /// `cache_bytes` bounds the geometry kept between builds.
    #[uniffi::constructor]
    pub fn new(cache_bytes: u64) -> Self {
        Self {
            state: Mutex::default(),
            cache_bytes: usize::try_from(cache_bytes).unwrap_or(usize::MAX),
        }
    }

    /// Build the model, reusing every part whose shape did not change. `held`
    /// lists the meshes the host still has, so they are never sent twice.
    pub fn build(
        &self,
        source: String,
        overrides: Vec<ParameterOverride>,
        held: Vec<u64>,
    ) -> Result<Build, EngineError> {
        let held: HashSet<u64> = held.into_iter().collect();
        on_deep_stack(|| {
            let mut state = self.lock();
            let result = state.build(&source, &overrides, &held);
            state.trim(self.cache_bytes);
            result
        })
    }

    /// Move a mesh from the last build to the host. The engine keeps no copy, so
    /// a model's triangles exist once in memory.
    pub fn take_mesh(&self, key: u64) -> Option<PartMesh> {
        self.lock().meshes.remove(&key)
    }

    /// Measure the model as it would be exported and report what looks wrong. Never part of a
    /// build: it fuses every part, which dragging a slider must not wait for.
    pub fn inspect(
        &self,
        source: String,
        overrides: Vec<ParameterOverride>,
        expected: Option<Expectation>,
    ) -> Result<Inspection, EngineError> {
        let outline = model_outline(source.clone());
        on_deep_stack(|| {
            let (output, _) = evaluate(&source, &overrides)?;
            let parts = parts::split(&output.node);
            let mut state = self.lock();
            let result = inspect::inspect(&source, &outline, &output.node, &parts, expected.as_ref(), &mut state.cache)
                .map_err(|reason| EngineError::Geometry { reason });
            state.trim(self.cache_bytes);
            result
        })
    }

    /// One watertight file of the whole model, fused.
    pub fn export(
        &self,
        source: String,
        overrides: Vec<ParameterOverride>,
        format: ExportFormat,
    ) -> Result<Vec<u8>, EngineError> {
        on_deep_stack(|| {
            let (output, _) = evaluate(&source, &overrides)?;
            let node: &Node = &output.node;
            let mut state = self.lock();
            let (mesh, diagnostics) = render_cached_diag(node, &RustManifoldKernel::new(), &mut state.cache)
                .map_err(|e| EngineError::Geometry { reason: e.to_string() })?;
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
        })
    }

    /// The CSG cache as opaque bytes, so reopening a project skips its booleans.
    pub fn export_cache(&self) -> Vec<u8> {
        self.lock().cache.export_since(0, &envelope())
    }

    /// Load bytes from [`Engine::export_cache`]. Bytes from another engine
    /// version are ignored; returns whether they were accepted.
    pub fn import_cache(&self, bytes: Vec<u8>) -> bool {
        self.lock().cache.import_bytes(&bytes, &envelope()).is_ok()
    }

    /// Forget everything. Called when the system reports memory pressure.
    pub fn clear(&self) {
        *self.lock() = State::default();
    }
}

/// The parameters the source declares, in order.
#[uniffi::export]
pub fn parameters(source: String) -> Vec<Parameter> {
    source::parameters(&source)
}

/// The operation tree as rows with depths. Empty while the source does not parse.
#[uniffi::export]
pub fn model_outline(source: String) -> Vec<OutlineNode> {
    on_deep_stack(|| {
        let (Ok(program), Ok(tokens)) = (openrscad_syntax::parse(&source), openrscad_syntax::lexer::lex(&source)) else {
            return Ok(Vec::new());
        };
        Ok(outline(&source, &program, tokens))
    })
    .unwrap_or_default()
}

/// Rewrite one literal from the outline and return the new source.
#[uniffi::export]
pub fn replace_literal(
    source: String,
    start: u32,
    end: u32,
    expected: String,
    replacement: String,
) -> Result<String, EngineError> {
    source::replace_literal(&source, start, end, &expected, &replacement).ok_or(EngineError::StaleEdit)
}
