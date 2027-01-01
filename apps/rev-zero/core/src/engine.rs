//! The host-facing engine: one object that builds, reuses and exports a model.
//!
//! It knows kernels only through [`Kernel`]. A build whose inputs were all seen before is answered
//! from what that build left behind. Otherwise the engine asks a kernel for a plan, then makes the
//! shapes that are neither in memory nor on disk.

use std::cell::Cell;
use std::collections::{HashMap, HashSet};
use std::path::PathBuf;
use std::sync::{Arc, Mutex, MutexGuard, PoisonError};
use std::time::Instant;

use crate::bulk::Bulk;
use crate::circuit::Circuit;
use crate::claims::{self, CheckedClaim, Claim};
use crate::electronics::{BenchProblem, BenchReading, OpenCircuits};
use crate::field::Fields;
use crate::inspect::{self, Depth, Expectation, Inspection};
use crate::kernel::{self, Input, Kernel, Plan, Recipe, ShapeKey, Stop};
use crate::bom::{self, BomEdit, BomList, BomSaid};
use crate::listing::{self, ListedPart, Look};
use crate::materials::Material;
use crate::matrix::Matrix;
use crate::mesh::PartMesh;
use crate::openrscad::OpenRscad;
use crate::outline::{OutlineNode, outline};
use crate::parts::DisplayMode;
use crate::protocol::scene::Item;
use crate::protocol::{Design, PartWay, SaveEffect, SaveEvent, SaveState, save_step};
use crate::reads::{Files, Planner, ProjectFiles, ReadSet, Recorder};
use crate::saved::{Saved, build_key};
use crate::ways::Ways;
use crate::source::{self, Parameter, ParameterOverride};
use crate::store::{Kind, Store};
use crate::usd::{self, Usd};
use crate::second::SecondOpinion;
use crate::weigh::{self, Weighing};
use crate::values::ModelFacts;

/// Placed parts before a model is refused, so a runaway loop cannot fill the draw list.
pub(crate) const MAXIMUM_PARTS: usize = 20_000;
/// The evaluator recurses; a secondary iOS thread's default 512 KiB stack is far too small.
pub(crate) const STACK_BYTES: usize = 64 << 20;
/// Builds a mesh stays resident after its last use, so scrubbing back is instant.
const MESH_LIFETIME: u64 = 8;
/// The file a project starts in.
pub(crate) const ENTRY: &str = "main.scad";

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
    /// Nobody can say yet, and it says nothing about the model.
    #[error("{reason}")]
    Unfinished { reason: String },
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
    /// Where the part is in an assembly, such as `/HeatExchanger/Core`.
    pub name: Option<String>,
    /// What its own file calls it, where an assembly takes all of that file as one part.
    pub within: Option<String>,
    /// Column-major 4×4, sixteen values.
    pub transform: Vec<f32>,
    /// Red, green, blue, alpha from 0 to 1; `None` when the model sets no colour.
    pub color: Option<Vec<f32>>,
    pub finish: Finish,
    pub mode: DisplayMode,
    /// What it is made of, as an id of the materials table. `None` when nobody has said, or for one that is not in it.
    pub material: Option<String>,
    /// How the model says it is made. [`crate::part_way`] has what follows, for a part whose model says nothing too.
    pub made: Option<PartWay>,
    /// The mass that the file gives for it, alone or with others.
    pub given: Option<GivenMass>,
    /// The thing it is of, as [`crate::SceneItem::item`] names it. `None` for the project's own model.
    pub beside: Option<String>,
    /// Byte range of the statement that made the part.
    pub source_start: Option<u32>,
    pub source_end: Option<u32>,
}

/// A mass that a file gives for a thing and all that is in it. Parts with the same `by` have it together, once.
#[derive(uniffi::Record, Clone, Debug, PartialEq)]
pub struct GivenMass {
    /// Where the thing is that gives it, such as `/Lid/Board`.
    pub by: String,
    pub micrograms: u64,
}

/// How a surface returns light. Every value runs from 0 to 1.
#[derive(uniffi::Record, Clone, Copy, Debug, PartialEq)]
pub struct Finish {
    pub metalness: f32,
    pub roughness: f32,
    pub texture: Option<Texture>,
}

/// A repeating picture on a surface, which its colour tints.
///
/// It is laid on from the six sides of the part's own space, so it needs no unwrapped mesh and stays
/// with a part that moves. A point there that is `s` across and `t` up a side is at
/// `(s * across_s + t * across_t, s * up_s + t * up_t)` in the picture, counted in pictures.
#[derive(uniffi::Record, Clone, Copy, Debug, PartialEq)]
pub struct Texture {
    /// Names the picture in [`Build::pictures`].
    pub key: u64,
    pub across_s: f32,
    pub across_t: f32,
    pub up_s: f32,
    pub up_t: f32,
}

/// A file with a picture that a build uses.
#[derive(uniffi::Record, Clone, Debug, PartialEq, Eq)]
pub struct Picture {
    pub key: u64,
    pub path: String,
}

/// A joint that a hand can take hold of, where it is in this build.
#[derive(uniffi::Record, Clone, Debug, PartialEq)]
pub struct Handle {
    /// The instances it moves, by name.
    pub parts: Vec<String>,
    /// The parameter to set, and what it is now.
    pub control: String,
    pub position: f64,
    pub min: f64,
    pub max: f64,
    /// Degrees around the axis if it turns, millimetres along it if not, for each step of the parameter.
    pub turns: bool,
    pub ratio: f64,
    /// A point the axis goes through, and its direction.
    pub pivot: Vec<f64>,
    pub axis: Vec<f64>,
}

impl Finish {
    /// Satin plastic, for whatever says nothing about its material.
    pub(crate) const PLAIN: Self = Self { metalness: 0.0, roughness: 0.5, texture: None };

    /// That of a material, or the usual one. A grain needs a picture, which only an assembly brings along.
    pub(crate) fn of(row: Option<&Material>) -> Self {
        row.map_or(Self::PLAIN, |row| Self { metalness: row.look.metalness, roughness: row.look.roughness, texture: None })
    }
}

/// A finished build. Meshes are fetched separately, by key, so an unchanged part
/// is never copied twice.
#[derive(uniffi::Record, Clone, Debug, PartialEq)]
pub struct Build {
    pub instances: Vec<Instance>,
    /// The parts that have a name, each once however often the model has it, in the order they first come.
    pub parts: Vec<ListedPart>,
    pub handles: Vec<Handle>,
    pub pictures: Vec<Picture>,
    pub bounds: Option<Bounds>,
    pub triangle_count: u64,
    pub warnings: Vec<String>,
    /// Booleans that failed and were replaced by uncombined geometry. When this
    /// is not empty the model on screen is wrong somewhere.
    pub degradations: Vec<String>,
    pub echoes: Vec<String>,
    /// Its circuits, each as a text: a board as Circuit JSON, and what an assembly wires together as USD (`electronics/open.rs`).
    pub circuits: Vec<String>,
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
    /// Exact surfaces for other CAD programs. Only for a model whose kernel has them.
    Step,
    /// The flat patterns of sheet metal, for a laser cutter and a press brake.
    Dxf,
    /// Apple's viewers, AR and any OpenUSD program. Keeps parts, names, materials and physics.
    Usdz,
    /// How the model moves, bends and touches, for MuJoCo and whatever else reads its files.
    Mjcf,
}

/// One coloured region of a built shape. Its mesh is in `State::meshes` or with the host.
struct Region {
    mesh_key: u64,
    color: Option<[f32; 4]>,
    mode: DisplayMode,
    corners: Vec<[f64; 3]>,
    triangles: u64,
    bulk: Option<Bulk>,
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
    unsaved: Unsaved,
    /// Shapes known to be on disk.
    stored: HashSet<ShapeKey>,
}

/// A shape that has to reach the disk.
enum Waiting {
    Made(ShapeKey, Vec<u8>),
    /// Still in use, but its bytes went when a drag passed over it, or could not be written then.
    /// Made again from what the kernel kept.
    Again(Arc<dyn Recipe>),
}

impl Waiting {
    fn key(&self) -> ShapeKey {
        match self {
            Self::Made(key, _) => *key,
            Self::Again(recipe) => recipe.key(),
        }
    }
}

/// Geometry of the last build on its way to disk. [`save_step`] decides what happens to it.
#[derive(Default)]
struct Unsaved {
    state: SaveState,
    shapes: Vec<Waiting>,
    build: Option<(ShapeKey, Saved)>,
}

impl Unsaved {
    fn byte_count(&self) -> usize {
        let bytes = |waiting: &Waiting| if let Waiting::Made(_, bytes) = waiting { bytes.len() } else { 0 };
        self.shapes.iter().map(bytes).sum()
    }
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
    /// `None` when there is nowhere to keep geometry. Everything works, only not as soon.
    store: Option<Store>,
}

/// Where a build looks for shapes it has not got, and what the host already has.
struct Around<'a> {
    held: &'a HashSet<u64>,
    store: Option<&'a Store>,
    stop: &'a Stop,
    /// Most bytes to hold back for a quiet moment. Beyond it they are written at once.
    unsaved_bytes: usize,
}

impl State {
    /// Whether a shape is ready to draw without building it. Brings it in from disk if it is there.
    fn ready(&mut self, key: ShapeKey, around: &Around<'_>) -> bool {
        if let Some(shape) = self.shapes.get_mut(&key) {
            let present = |r: &Region| around.held.contains(&r.mesh_key) || self.meshes.contains_key(&r.mesh_key);
            if shape.regions.iter().all(present) {
                shape.last_used = self.generation;
                return true;
            }
        }
        match around.store.and_then(|store| store.read(Kind::Shape, key, kernel::Shape::decode)) {
            Some(shape) => {
                self.stored.insert(key);
                self.admit(key, shape, around.held);
                true
            }
            None => false,
        }
    }

    fn admit(&mut self, key: ShapeKey, shape: kernel::Shape, held: &HashSet<u64>) {
        let mut regions = Vec::with_capacity(shape.regions.len());
        for (index, region) in shape.regions.into_iter().enumerate() {
            let mesh_key = key.mesh_key(index);
            regions.push(Region {
                mesh_key,
                color: region.color,
                mode: region.mode,
                corners: region.corners,
                triangles: u64::from(region.mesh.triangle_count),
                bulk: region.bulk,
            });
            if !held.contains(&mesh_key) {
                self.meshes.insert(mesh_key, region.mesh);
            }
        }
        self.shapes.insert(
            key,
            Shape { regions, warnings: shape.warnings, errors: shape.errors, last_used: self.generation },
        );
    }

    /// Make a shape, or reuse it. Returns whether it had to be made.
    fn shape(&mut self, recipe: &dyn Recipe, around: &Around<'_>) -> Result<bool, EngineError> {
        let key = recipe.key();
        if self.ready(key, around) {
            return Ok(false);
        }
        around.stop.check()?;
        let built = recipe.build(around.stop)?;
        if let Some(store) = around.store {
            let bytes = built.encode();
            if self.unsaved.byte_count() + bytes.len() <= around.unsaved_bytes {
                self.unsaved.shapes.push(Waiting::Made(key, bytes));
            } else if store.write(Kind::Shape, key, &bytes).is_ok() {
                self.stored.insert(key);
            }
        }
        self.admit(key, built, around.held);
        Ok(true)
    }

    /// The answer an earlier build gave to the same question, if everything it depended on is
    /// the same and all of its shapes are still to be had.
    fn recall(&mut self, key: ShapeKey, files: &dyn Files, around: &Around<'_>) -> Option<Saved> {
        let saved = around.store?.read(Kind::Build, key, Saved::decode)?;
        if !saved.reads.is_current(files) {
            return None;
        }
        self.generation += 1;
        saved.shapes.iter().all(|shape| self.ready(*shape, around)).then_some(saved)
    }

    /// Line up what of a finished build is not on disk yet.
    fn wait(&mut self, key: ShapeKey, saved: &Saved, plan: &Plan) {
        // What the last build left waiting and this one does not use was passed over in a drag.
        let mut missing: HashSet<ShapeKey> =
            saved.shapes.iter().filter(|shape| !self.stored.contains(shape)).copied().collect();
        self.unsaved.shapes.retain(|waiting| missing.remove(&waiting.key()));
        for part in &plan.parts {
            if missing.remove(&part.recipe.key()) {
                self.unsaved.shapes.push(Waiting::Again(Arc::clone(&part.recipe)));
            }
        }
        let shapes = self.unsaved.shapes.len() as u32;
        self.unsaved.state = save_step(self.unsaved.state, SaveEvent::Built { shapes }).0;
        self.unsaved.build = Some((key, saved.clone()));
    }

    fn build(
        &mut self,
        key: ShapeKey,
        plan: &Plan,
        reads: &ReadSet,
        around: &Around<'_>,
    ) -> Result<Saved, EngineError> {
        if plan.parts.len() > MAXIMUM_PARTS {
            return Err(EngineError::Geometry {
                reason: format!("The model has {} separate parts; the limit is {MAXIMUM_PARTS}", plan.parts.len()),
            });
        }
        self.generation += 1;
        let (mut rebuilt, mut seen, mut shapes) = (0u32, HashSet::new(), Vec::new());
        let mut warnings = plan.warnings.clone();
        let mut degradations = plan.errors.clone();
        let mut instances = Vec::with_capacity(plan.parts.len());
        let mut pieces = Vec::new();
        let mut bounds: Option<([f64; 3], [f64; 3])> = None;
        let mut triangles = 0u64;
        for part in &plan.parts {
            let key = part.recipe.key();
            let first = seen.insert(key);
            if first {
                shapes.push(key);
                rebuilt += u32::from(self.shape(part.recipe.as_ref(), around)?);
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
                let color = region.color.or(part.color);
                if let Some(name) = part.name.as_deref() {
                    let look = Look { color, finish: part.finish, mode };
                    let (mesh_key, transform) = (region.mesh_key, part.transform);
                    pieces.push((name, listing::Piece { mesh_key, transform, look, bulk: region.bulk }));
                }
                instances.push(Instance {
                    mesh_key: region.mesh_key,
                    name: part.name.as_deref().map(str::to_owned),
                    within: part.within.as_deref().map(str::to_owned),
                    transform: part.transform.to_columns_f32(),
                    color: color.map(Vec::from),
                    finish: part.finish,
                    mode,
                    material: part.made_of.as_ref().and_then(|made_of| made_of.id).map(str::to_owned),
                    made: part.made,
                    given: part.given.clone(),
                    beside: None,
                    source_start: part.span.map(|s| s.0),
                    source_end: part.span.map(|s| s.1),
                });
            }
        }
        let reused_parts = shapes.len() as u32 - rebuilt;
        let build = Build {
            instances,
            parts: listing::list(pieces),
            handles: plan.handles.clone(),
            pictures: plan.pictures.clone(),
            bounds: bounds.map(|(min, max)| Bounds { min: min.to_vec(), max: max.to_vec() }),
            triangle_count: triangles,
            warnings,
            degradations,
            echoes: plan.echoes.clone(),
            circuits: plan.circuits.clone(),
            rebuilt_parts: rebuilt,
            reused_parts,
            planned_files: 0,
            read_files: Vec::new(),
            milliseconds: 0.0,
        };
        let saved = Saved { reads: reads.clone(), shapes, build };
        if around.store.is_some() {
            self.wait(key, &saved, plan);
        }
        Ok(saved)
    }

    /// Drop shapes no recent build used. Returns the bytes of the meshes that stay.
    fn trim(&mut self) -> usize {
        let oldest = self.generation.saturating_sub(MESH_LIFETIME);
        self.shapes.retain(|_, shape| shape.last_used >= oldest);
        let live: HashSet<u64> =
            self.shapes.values().flat_map(|s| s.regions.iter().map(|r| r.mesh_key)).collect();
        self.meshes.retain(|key, _| live.contains(key));
        self.meshes.values().map(PartMesh::byte_count).sum::<usize>() + self.unsaved.byte_count()
    }
}

pub(crate) fn grow(bounds: &mut Option<([f64; 3], [f64; 3])>, transform: &Matrix, points: &[[f64; 3]]) {
    for point in points {
        let p = transform.apply(*point);
        let (min, max) = bounds.get_or_insert((p, p));
        for axis in 0..3 {
            min[axis] = min[axis].min(p[axis]);
            max[axis] = max[axis].max(p[axis]);
        }
    }
}

/// Every kernel of the app.
pub(crate) fn planner() -> Planner {
    planner_with(
        #[cfg(feature = "replicad")]
        crate::exact::Exact::default(),
    )
}

fn planner_with(#[cfg(feature = "replicad")] exact: crate::exact::Exact) -> Planner {
    Planner::new(vec![
        Box::new(OpenRscad::default()),
        Box::new(Circuit::default()),
        Box::new(Fields),
        Box::new(Usd),
        #[cfg(feature = "replicad")]
        Box::new(exact),
    ])
}

/// The folder of finished geometry, where what took too long is written down too.
pub(crate) fn kept_in(folder: PathBuf) -> Option<Store> {
    let store = Store::new(folder.clone()).ok()?;
    #[cfg(feature = "replicad")]
    crate::laned::remember_in(&folder);
    Some(store)
}

thread_local! {
    static FOR_PERSON: Cell<bool> = const { Cell::new(false) };
}

/// Whether the work of this thread is for what the person sees. Then OpenCascade takes it before all other.
pub(crate) fn is_for_person() -> bool {
    FOR_PERSON.get()
}

/// Do some work for what the person sees.
pub fn for_person<T>(work: impl FnOnce() -> T) -> T {
    let before = FOR_PERSON.replace(true);
    let done = work();
    FOR_PERSON.set(before);
    done
}

/// Run engine work on its own deep stack and turn a panic into an error, so a
/// kernel bug costs one failed build instead of the app.
pub(crate) fn on_deep_stack<T: Send>(work: impl FnOnce() -> Result<T, EngineError> + Send) -> Result<T, EngineError> {
    let is_for_person = is_for_person();
    let work = move || {
        FOR_PERSON.set(is_for_person);
        work()
    };
    std::thread::scope(|scope| {
        std::thread::Builder::new()
            .name("rev-zero-engine".to_owned())
            .stack_size(STACK_BYTES)
            .spawn_scoped(scope, work)
            .map_err(|e| EngineError::Internal { reason: e.to_string() })?
            .join()
            .unwrap_or_else(|panic| Err(panicked(panic.as_ref())))
    })
}

/// What a panic said.
pub(crate) fn panicked(panic: &(dyn std::any::Any + Send)) -> EngineError {
    let text = panic.downcast_ref::<String>().map(String::as_str).or_else(|| panic.downcast_ref::<&str>().copied());
    EngineError::Internal { reason: text.unwrap_or("unknown").to_owned() }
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

    /// Plans the project for its list of what to buy and make.
    fn bom_of<T: Send>(
        &self,
        source: String,
        overrides: Vec<ParameterOverride>,
        file: Option<Vec<u8>>,
        design: Design,
        work: impl FnOnce(&bom::Project) -> T + Send,
    ) -> Result<T, EngineError> {
        let project = self.snapshot(&source);
        on_deep_stack(|| {
            let files: Arc<dyn Files> = Arc::new(project.files);
            let planned = self.planner.plan(&project.entry, &overrides, &files, &self.stop)?;
            let model = bom::Model { item: Item::FIRST, title: planned.plan.title.clone(), plan: planned.plan, cover: None };
            let lock = files.read(listing::LOCK).map(|bytes| bytes.to_vec());
            let done = work(&bom::Project { models: vec![model], gaps: Vec::new(), file, lock, design });
            self.planner.end_build();
            self.planner.trim(self.cache_bytes.saturating_sub(self.lock().trim()));
            Ok(done)
        })
    }

    fn project(&self) -> MutexGuard<'_, Project> {
        self.project.lock().unwrap_or_else(PoisonError::into_inner)
    }

    /// The project as it is now, with `source` as the text of the file it starts in. Files share
    /// their bytes, so this copies only names. The project itself keeps the text it has: a build
    /// asked for before the model got another first file must not write over that file.
    fn snapshot(&self, source: &str) -> Project {
        let mut project = self.project().clone();
        project.files.set(&project.entry, source.as_bytes());
        project
    }
}

#[uniffi::export]
impl Engine {
    /// `cache_bytes` bounds the geometry kept in memory between builds. `folder` is where finished
    /// geometry is kept on disk, for every project together.
    #[uniffi::constructor]
    pub fn new(cache_bytes: u64, folder: Option<String>) -> Self {
        Self {
            state: Mutex::default(),
            project: Mutex::new(Project { files: ProjectFiles::default(), entry: ENTRY.to_owned() }),
            planner: planner(),
            stop: Stop::default(),
            cache_bytes: usize::try_from(cache_bytes).unwrap_or(usize::MAX),
            store: folder.and_then(|folder| kept_in(PathBuf::from(folder))),
        }
    }

    /// The same with nothing in memory that another engine made, as after a new start of the app. It is for timing: what is
    /// made with OpenCascade is otherwise kept once for the whole app.
    #[uniffi::constructor]
    pub fn alone(cache_bytes: u64, folder: Option<String>) -> Self {
        Self {
            planner: planner_with(
                #[cfg(feature = "replicad")]
                crate::exact::Exact::alone(),
            ),
            ..Self::new(cache_bytes, folder)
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

    /// What the person can change in the model, in order. Empty while it cannot be read.
    ///
    /// Nothing at all when the text cannot be read, as while somebody is halfway through a change. That is not the
    /// same as a model without parameters.
    ///
    /// Of `overrides` only those count that choose a variant, because it can bring controls of its own. What each control
    /// has as its literal is what the text says.
    pub fn controls(&self, source: String, overrides: Vec<ParameterOverride>) -> Option<Vec<Parameter>> {
        let project = self.snapshot(&source);
        on_deep_stack(|| {
            let files = Recorder::new(&(Arc::new(project.files) as Arc<dyn Files>));
            let input = Input { path: &project.entry, files: &files, overrides: &overrides, planner: &self.planner };
            self.planner.kernel(&project.entry)?.controls(&input)
        })
        .ok()
    }

    /// What the model says of itself besides its values: amounts it works out, rules, and how far these let each value go.
    /// Empty when the text cannot be read, or says nothing.
    pub fn facts(&self, source: String, overrides: Vec<ParameterOverride>) -> ModelFacts {
        let project = self.snapshot(&source);
        on_deep_stack(|| {
            let files = Recorder::new(&(Arc::new(project.files) as Arc<dyn Files>));
            let input = Input { path: &project.entry, files: &files, overrides: &overrides, planner: &self.planner };
            self.planner.kernel(&project.entry)?.facts(&input)
        })
        .unwrap_or_default()
    }

    /// What a person is told of the model's circuits: what is plugged where, whether that is as meant, and how each rule of
    /// wiring stands. Worked out anew each time. None for a model without a circuit.
    pub fn circuits(&self, source: String, overrides: Vec<ParameterOverride>) -> OpenCircuits {
        let project = self.snapshot(&source);
        let files: Arc<dyn Files> = Arc::new(project.files);
        on_deep_stack(|| usd::circuits(&self.planner, &files, &project.entry, &overrides))
            .unwrap_or_else(|error| OpenCircuits { circuits: Vec::new(), problems: vec![error.to_string()] })
    }

    /// The model's circuit, to be held beside a board on the desk. It takes a moment and waits for no build. `None`: there is
    /// no circuit in it.
    pub fn bench(&self, source: String, overrides: Vec<ParameterOverride>) -> Result<Option<Arc<BenchReading>>, BenchProblem> {
        let project = self.snapshot(&source);
        let files: Arc<dyn Files> = Arc::new(project.files);
        // What stops here is no answer of the reader's, and a circuit that nobody could read moves nothing.
        on_deep_stack(|| Ok(usd::bench(&self.planner, &files, &project.entry, &overrides)))
            .unwrap_or_else(|error| Err(crate::electronics::problem(error)))
            .map(|found| found.map(Arc::new))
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
            let files: Arc<dyn Files> = Arc::new(project.files);
            let key = build_key(self.planner.kernels.iter().map(Kernel::identity), &project.entry, &*files, &overrides);
            let around = Around {
                held: &held,
                store: self.store.as_ref(),
                stop: &self.stop,
                unsaved_bytes: self.cache_bytes / 4,
            };
            let recalled = self.lock().recall(key, &*files, &around);
            let result = match recalled {
                Some(saved) => {
                    // It is on disk already, and whatever an earlier build left waiting is passed over.
                    self.lock().unsaved = Unsaved::default();
                    Ok(saved)
                }
                None => self
                    .planner
                    .plan(&project.entry, &overrides, &files, &self.stop)
                    .and_then(|planned| self.lock().build(key, &planned.plan, &planned.reads, &around)),
            };
            let planned_files = self.planner.end_build();
            let mut state = self.lock();
            self.planner.trim(self.cache_bytes.saturating_sub(state.trim()));
            result.map(|saved| Build {
                planned_files,
                read_files: saved.reads.paths().map(str::to_owned).collect(),
                milliseconds: started.elapsed().as_secs_f64() * 1_000.0,
                ..saved.build
            })
        })
    }

    /// Put one piece of the last build on disk. Call it in a quiet moment until it returns false;
    /// a build may come in between.
    pub fn save_next(&self) -> bool {
        let Some(store) = &self.store else { return false };
        let mut state = self.lock();
        let (next, effect) = save_step(state.unsaved.state, SaveEvent::Quiet);
        state.unsaved.state = next;
        match effect {
            SaveEffect::None => false,
            SaveEffect::WriteShape => {
                let waiting = state.unsaved.shapes.pop();
                drop(state);
                let written = waiting.and_then(|waiting| {
                    let (key, bytes) = match waiting {
                        Waiting::Made(key, bytes) => (key, bytes),
                        // Closing the project stops builds, but not what is being saved.
                        Waiting::Again(recipe) => {
                            let shape = on_deep_stack(|| recipe.build(&Stop::default())).ok()?;
                            (recipe.key(), shape.encode())
                        }
                    };
                    store.write(Kind::Shape, key, &bytes).ok().map(|()| key)
                });
                let mut state = self.lock();
                match written {
                    Some(key) => {
                        state.stored.insert(key);
                    }
                    None => state.unsaved.state = save_step(state.unsaved.state, SaveEvent::ShapeFailed).0,
                }
                true
            }
            SaveEffect::WriteBuild => {
                let build = state.unsaved.build.take();
                drop(state);
                if let Some((key, saved)) = build {
                    // A build that is not written costs time at the next opening and nothing else.
                    let _ = store.write(Kind::Build, key, &saved.encode());
                }
                false
            }
        }
    }

    /// Delete the stored geometry used longest ago, down to a share of the disk. `free` is the
    /// space the system says is available.
    pub fn tidy(&self, free: u64) {
        if let Some(store) = &self.store {
            store.tidy(free);
        }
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

    /// The bytes of a picture that a build uses.
    pub fn picture(&self, path: String) -> Option<Vec<u8>> {
        let files = self.project().files.clone();
        files.read(&path).map(|bytes| bytes.to_vec())
    }

    /// Measure the model and report what looks wrong. It costs about as much as what changed since the last time.
    /// `joined` also says how much material it is, and what would go wrong when each part is made in its way: that can take as
    /// long as an export, so ask for it once, at the end.
    pub fn inspect(
        &self,
        source: String,
        overrides: Vec<ParameterOverride>,
        expected: Option<Expectation>,
        ways: Option<Ways>,
        joined: bool,
    ) -> Result<Inspection, EngineError> {
        let depth = if joined { Depth::Full(ways.as_ref()) } else { Depth::Quick };
        let project = self.snapshot(&source);
        on_deep_stack(|| {
            self.stop.check()?;
            let files = Recorder::new(&(Arc::new(project.files) as Arc<dyn Files>));
            let input =
                Input { path: &project.entry, files: &files, overrides: &overrides, planner: &self.planner };
            let measured =
                self.planner.kernel(&project.entry)?.measure(&input, depth, &self.stop);
            self.planner.trim(self.cache_bytes.saturating_sub(self.lock().trim()));
            Ok(inspect::inspect(measured?, expected.as_ref()))
        })
    }

    /// Prove or refuse claims about the model: with the sliders as they are, or, with `everywhere`, for every position of
    /// all of them. A claim that is refused comes with a place where it is false.
    pub fn check_claims(
        &self,
        source: String,
        overrides: Vec<ParameterOverride>,
        claims: Vec<Claim>,
        everywhere: bool,
    ) -> Result<Vec<CheckedClaim>, EngineError> {
        let project = self.snapshot(&source);
        on_deep_stack(|| {
            self.stop.check()?;
            let files = Recorder::new(&(Arc::new(project.files) as Arc<dyn Files>));
            let input =
                Input { path: &project.entry, files: &files, overrides: &overrides, planner: &self.planner };
            claims::of_model(&input, &claims, everywhere, &self.stop)
        })
    }

    /// For each claim a name, 16 bytes, for all that [`Engine::check_claims`] would read of the model for it. An answer that was
    /// found under a name is true of every model that gives the claim this name, so it need not be checked again. A claim
    /// about a region reads only what reaches the region. The name is for the answer, and not for what is said of the exact shape
    /// beside it, which reads the whole model.
    pub fn name_claims(
        &self,
        source: String,
        overrides: Vec<ParameterOverride>,
        claims: Vec<Claim>,
        everywhere: bool,
    ) -> Result<Vec<Vec<u8>>, EngineError> {
        let project = self.snapshot(&source);
        on_deep_stack(|| {
            self.stop.check()?;
            let files = Recorder::new(&(Arc::new(project.files) as Arc<dyn Files>));
            let input =
                Input { path: &project.entry, files: &files, overrides: &overrides, planner: &self.planner };
            let names = claims::names_of_model(&input, &claims, everywhere, &self.stop)?;
            Ok(names.into_iter().map(|name| name.0.to_vec()).collect())
        })
    }

    /// What each part weighs, and all of them. Like [`Engine::inspect`], never part of a build. It fails when
    /// some of the model could not be made, since a part that is wrong on screen has no weight worth telling. The `ways`
    /// say how its parts are made, and with that how much of their material goes in.
    pub fn weigh(&self, source: String, overrides: Vec<ParameterOverride>, ways: Ways) -> Result<Weighing, EngineError> {
        let project = self.snapshot(&source);
        on_deep_stack(|| {
            let files: Arc<dyn Files> = Arc::new(project.files);
            let planned = self.planner.plan(&project.entry, &overrides, &files, &self.stop)?;
            let weighing = weigh::weigh(&planned.plan, self.store.as_ref(), &ways, &self.stop);
            // As after a build, or every place that a slider rested at would leave a plan behind.
            self.planner.end_build();
            self.planner.trim(self.cache_bytes.saturating_sub(self.lock().trim()));
            weighing
        })
    }

    /// What there is to buy and to make for the model, from what and by whom ([`BomList`]). `file` is the project's `bom.json`. It
    /// measures every piece, so it is never part of a build.
    pub fn bom(&self, source: String, overrides: Vec<ParameterOverride>, file: Option<Vec<u8>>, design: Design) -> Result<BomList, EngineError> {
        self.bom_of(source, overrides, file, design, |project| bom::list(project, self.store.as_ref(), &self.stop))?
    }

    /// Says something of the pieces of the model, or of who makes and sells them ([`BomSaid`]).
    pub fn bom_say(
        &self,
        source: String,
        overrides: Vec<ParameterOverride>,
        file: Option<Vec<u8>>,
        design: Design,
        edits: Vec<BomEdit>,
    ) -> Result<BomSaid, EngineError> {
        self.bom_of(source, overrides, file, design, |project| bom::say(project, &edits))
    }

    /// Every use of a part of the warehouse in the model, as a JSON list of `{ "name", "part", "set", "follows", "place" }`.
    pub fn part_uses(&self, source: String, overrides: Vec<ParameterOverride>) -> Result<String, EngineError> {
        let project = self.snapshot(&source);
        on_deep_stack(|| {
            let files: Arc<dyn Files> = Arc::new(project.files);
            usd::uses(&self.planner, &files, &project.entry, &overrides)
        })
    }

    /// The volumes of the parts by two kernels ([`SecondOpinion`]). Never part of a build.
    pub fn second_opinion(&self, source: String, overrides: Vec<ParameterOverride>) -> Result<SecondOpinion, EngineError> {
        let project = self.snapshot(&source);
        on_deep_stack(|| {
            let files = Recorder::new(&(Arc::new(project.files) as Arc<dyn Files>));
            let input =
                Input { path: &project.entry, files: &files, overrides: &overrides, planner: &self.planner };
            let made = self.planner.kernel(&project.entry)?.second_opinion(&input, &self.stop);
            self.planner.trim(self.cache_bytes.saturating_sub(self.lock().trim()));
            made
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
            let files: Arc<dyn Files> = Arc::new(project.files);
            match format {
                ExportFormat::Usdz => return usd::package(&self.planner, &files, &project.entry, &overrides, &self.stop),
                ExportFormat::Mjcf => {
                    let only = usd::Stood { name: &project.entry, file: &project.entry, values: &overrides, moved: Matrix::IDENTITY };
                    return usd::simulated(&self.planner, &files, &[only], &self.stop);
                }
                _ => {}
            }
            let files = Recorder::new(&files);
            let input =
                Input { path: &project.entry, files: &files, overrides: &overrides, planner: &self.planner };
            self.planner.kernel(&project.entry)?.export(&input, format, &self.stop)
        })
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
