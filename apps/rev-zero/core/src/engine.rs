//! The host-facing engine: one object that builds, reuses and exports a model.
//!
//! It knows kernels only through [`Kernel`]. A build asks one for a plan, then makes the shapes
//! that are not already here.

use std::collections::{HashMap, HashSet};
use std::sync::{Mutex, MutexGuard, PoisonError};
use std::time::Instant;

use crate::inspect::{self, Expectation, Inspection};
use crate::kernel::{Input, Plan, Recipe, ShapeKey, Stop};
use crate::matrix::Matrix;
use crate::mesh::PartMesh;
use crate::openrscad::OpenRscad;
use crate::outline::{OutlineNode, outline};
use crate::parts::DisplayMode;
use crate::reads::{Planner, ProjectFiles, Recorder};
use crate::source::{self, Parameter, ParameterOverride};

/// Placed parts before a model is refused, so a runaway loop cannot fill the draw list.
const MAXIMUM_PARTS: usize = 20_000;
/// The evaluator recurses; a secondary iOS thread's default 512 KiB stack is far too small.
const STACK_BYTES: usize = 64 << 20;
/// Builds a mesh stays resident after its last use, so scrubbing back is instant.
const MESH_LIFETIME: u64 = 8;
/// The file a project starts in.
const ENTRY: &str = "main.scad";

#[derive(uniffi::Error, thiserror::Error, Clone, Debug, PartialEq)]
pub enum EngineError {
    #[error("Line {line}: {reason}")]
    Source { line: u32, reason: String },
    #[error("{reason}")]
    Geometry { reason: String },
    #[error("The value changed since it was shown")]
    StaleEdit,
    /// [`Engine::stop`] was called.
    #[error("The build was stopped")]
    Cancelled,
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
    /// Model files whose program ran in this build; the others' plans were still good.
    pub planned_files: u32,
    /// Every file the model depends on, at any depth, and those it looked for and did not find.
    /// A change to any other file cannot change the model.
    pub read_files: Vec<String>,
    pub milliseconds: f64,
}

#[derive(uniffi::Enum, Clone, Copy, Debug, PartialEq, Eq)]
pub enum ExportFormat {
    Stl,
    ThreeMf,
    Obj,
}

/// One coloured region of a built shape. Its mesh is in `State::meshes` or with the host.
struct Region {
    mesh_key: u64,
    color: Option<[f32; 4]>,
    mode: DisplayMode,
    corners: Vec<[f64; 3]>,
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
    shapes: HashMap<ShapeKey, Shape>,
    meshes: HashMap<u64, PartMesh>,
    generation: u64,
}

/// What the host has said about the open project.
#[derive(Clone)]
struct Project {
    files: ProjectFiles,
    entry: String,
}

/// A file of the project, by path from its root with `/` between names.
#[derive(uniffi::Record, Clone, Debug, PartialEq)]
pub struct ProjectFile {
    pub path: String,
    /// `None` when the file was deleted.
    pub bytes: Option<Vec<u8>>,
}

#[derive(uniffi::Object)]
pub struct Engine {
    state: Mutex<State>,
    project: Mutex<Project>,
    planner: Planner,
    stop: Stop,
    cache_bytes: usize,
}

impl State {
    /// Make a shape, or reuse it when it was built before and its meshes are still here or with
    /// the host. Returns whether it had to be made.
    fn shape(&mut self, recipe: &dyn Recipe, held: &HashSet<u64>, stop: &Stop) -> Result<bool, EngineError> {
        let key = recipe.key();
        if let Some(shape) = self.shapes.get_mut(&key) {
            let present = |r: &Region| held.contains(&r.mesh_key) || self.meshes.contains_key(&r.mesh_key);
            if shape.regions.iter().all(present) {
                shape.last_used = self.generation;
                return Ok(false);
            }
        }
        // Not in memory. Stored geometry is looked up here, before anything is built.
        stop.check()?;
        let built = recipe.build(stop)?;
        let mut regions = Vec::with_capacity(built.regions.len());
        for (index, region) in built.regions.into_iter().enumerate() {
            let mesh_key = key.mesh_key(index);
            regions.push(Region {
                mesh_key,
                color: region.color,
                mode: region.mode,
                corners: region.corners,
                triangles: u64::from(region.mesh.triangle_count),
            });
            self.meshes.insert(mesh_key, region.mesh);
        }
        self.shapes.insert(
            key,
            Shape { regions, warnings: built.warnings, errors: built.errors, last_used: self.generation },
        );
        Ok(true)
    }

    fn build(&mut self, plan: &Plan, held: &HashSet<u64>, stop: &Stop) -> Result<Build, EngineError> {
        if plan.parts.len() > MAXIMUM_PARTS {
            return Err(EngineError::Geometry {
                reason: format!("The model has {} separate parts; the limit is {MAXIMUM_PARTS}", plan.parts.len()),
            });
        }
        self.generation += 1;
        let (mut rebuilt, mut seen) = (0u32, HashSet::new());
        let mut warnings = plan.warnings.clone();
        let mut degradations = Vec::new();
        let mut instances = Vec::with_capacity(plan.parts.len());
        let mut bounds: Option<([f64; 3], [f64; 3])> = None;
        let mut triangles = 0u64;
        for part in &plan.parts {
            let key = part.recipe.key();
            let first = seen.insert(key);
            if first && self.shape(part.recipe.as_ref(), held, stop)? {
                rebuilt += 1;
            }
            let Some(shape) = self.shapes.get(&key) else { continue };
            if first {
                warnings.extend(shape.warnings.iter().cloned());
                degradations.extend(shape.errors.iter().cloned());
            }
            for region in &shape.regions {
                let mode = if region.mode == DisplayMode::Solid { part.mode } else { region.mode };
                if mode != DisplayMode::Background {
                    grow(&mut bounds, &part.transform, &region.corners);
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
            echoes: plan.echoes.clone(),
            rebuilt_parts: rebuilt,
            reused_parts: seen.len() as u32 - rebuilt,
            planned_files: 0,
            read_files: Vec::new(),
            milliseconds: 0.0,
        })
    }

    /// Drop shapes no recent build used. Returns the bytes of the meshes that stay.
    fn trim(&mut self) -> usize {
        let oldest = self.generation.saturating_sub(MESH_LIFETIME);
        self.shapes.retain(|_, shape| shape.last_used >= oldest);
        let live: HashSet<u64> =
            self.shapes.values().flat_map(|s| s.regions.iter().map(|r| r.mesh_key)).collect();
        self.meshes.retain(|key, _| live.contains(key));
        self.meshes.values().map(PartMesh::byte_count).sum()
    }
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
    /// A panic can leave the shapes half written, so a poisoned state starts again empty.
    fn lock(&self) -> MutexGuard<'_, State> {
        self.state.lock().unwrap_or_else(|poisoned: PoisonError<_>| {
            let mut state = poisoned.into_inner();
            *state = State::default();
            self.state.clear_poison();
            state
        })
    }

    fn project(&self) -> MutexGuard<'_, Project> {
        self.project.lock().unwrap_or_else(PoisonError::into_inner)
    }

    /// The project as it is now, with `source` as the text of the file it starts in. Files share
    /// their bytes, so this copies only names.
    fn snapshot(&self, source: &str) -> Project {
        let mut project = self.project();
        let entry = project.entry.clone();
        project.files.set(&entry, source.as_bytes());
        project.clone()
    }
}

#[uniffi::export]
impl Engine {
    /// `cache_bytes` bounds the geometry kept between builds.
    #[uniffi::constructor]
    pub fn new(cache_bytes: u64) -> Self {
        Self {
            state: Mutex::default(),
            project: Mutex::new(Project { files: ProjectFiles::default(), entry: ENTRY.to_owned() }),
            planner: Planner::new(vec![Box::new(OpenRscad::default())]),
            stop: Stop::default(),
            cache_bytes: usize::try_from(cache_bytes).unwrap_or(usize::MAX),
        }
    }

    /// Say which files were added, changed or deleted. Call it when they change, not for every
    /// build: the engine keeps them.
    pub fn set_files(&self, files: Vec<ProjectFile>) {
        let mut project = self.project();
        for file in files {
            match file.bytes {
                Some(bytes) => project.files.set(&file.path, &bytes),
                None => project.files.remove(&file.path),
            }
        }
    }

    /// The file the model starts in, `main.scad` unless this says otherwise. Its ending decides
    /// which kernel reads it.
    pub fn set_entry(&self, path: String) {
        self.project().entry = path;
    }

    /// Build the model, reusing every part whose shape did not change. `held`
    /// lists the meshes the host still has, so they are never sent twice.
    pub fn build(
        &self,
        source: String,
        overrides: Vec<ParameterOverride>,
        held: Vec<u64>,
    ) -> Result<Build, EngineError> {
        let started = Instant::now();
        let held: HashSet<u64> = held.into_iter().collect();
        let project = self.snapshot(&source);
        on_deep_stack(|| {
            let planned = self.planner.plan(&project.entry, &overrides, &project.files, &self.stop);
            let planned_files = self.planner.end_build();
            let planned = planned?;
            let mut state = self.lock();
            let result = state.build(&planned.plan, &held, &self.stop);
            self.planner.trim(self.cache_bytes.saturating_sub(state.trim()));
            result.map(|build| Build {
                planned_files,
                read_files: planned.reads.paths().map(str::to_owned).collect(),
                milliseconds: started.elapsed().as_secs_f64() * 1_000.0,
                ..build
            })
        })
    }

    /// End the build that is running at its next step, and refuse later ones. Called from any
    /// thread when the project closes.
    pub fn stop(&self) {
        self.stop.now();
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
        let project = self.snapshot(&source);
        on_deep_stack(|| {
            self.stop.check()?;
            let files = Recorder::new(&project.files);
            let input =
                Input { path: &project.entry, files: &files, overrides: &overrides, planner: &self.planner };
            let measured =
                self.planner.kernel(&project.entry)?.measure(&input, inspect::MAXIMUM_TRIANGLES, &self.stop);
            self.planner.trim(self.cache_bytes.saturating_sub(self.lock().trim()));
            Ok(inspect::inspect(measured?, expected.as_ref()))
        })
    }

    /// One watertight file of the whole model, fused.
    pub fn export(
        &self,
        source: String,
        overrides: Vec<ParameterOverride>,
        format: ExportFormat,
    ) -> Result<Vec<u8>, EngineError> {
        let project = self.snapshot(&source);
        on_deep_stack(|| {
            let files = Recorder::new(&project.files);
            let input =
                Input { path: &project.entry, files: &files, overrides: &overrides, planner: &self.planner };
            self.planner.kernel(&project.entry)?.export(&input, format, &self.stop)
        })
    }

    /// What the kernel kept, as opaque bytes, so reopening a project skips its slow steps.
    pub fn export_cache(&self) -> Vec<u8> {
        self.planner.kernel(ENTRY).map(|kernel| kernel.save_cache()).unwrap_or_default()
    }

    /// Load bytes from [`Engine::export_cache`]. Bytes from another engine
    /// version are ignored; returns whether they were accepted.
    pub fn import_cache(&self, bytes: Vec<u8>) -> bool {
        self.planner.kernel(ENTRY).is_ok_and(|kernel| kernel.load_cache(&bytes))
    }

    /// Forget everything. Called when the system reports memory pressure.
    pub fn clear(&self) {
        *self.lock() = State::default();
        self.planner.clear();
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
