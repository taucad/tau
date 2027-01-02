//! The C interface of `cpp/kernel.h`, made safe. This and `circuit.rs` are the only unsafe code in the core.

use std::ffi::c_void;
use std::mem::ManuallyDrop;
use std::ptr::NonNull;
use std::slice;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex, PoisonError};

use crate::{Asked, Error, Model, Part, Piece, Program};

#[repr(C)]
#[derive(Clone, Copy)]
struct Text {
    at: *const u8,
    length: usize,
}

impl Text {
    const EMPTY: Self = Self { at: std::ptr::null(), length: 0 };

    fn of(text: &str) -> Self {
        Self { at: text.as_ptr(), length: text.len() }
    }

    /// # Safety
    /// `at` points to `length` bytes, or `length` is zero.
    unsafe fn read(self) -> String {
        if self.length == 0 {
            return String::new();
        }
        String::from_utf8_lossy(unsafe { slice::from_raw_parts(self.at, self.length) }).into_owned()
    }
}

#[repr(C)]
struct Module {
    path: Text,
    code: Text,
}

#[repr(C)]
struct StopCall {
    asked: extern "C" fn(*const c_void) -> bool,
    who: *const c_void,
}

impl StopCall {
    /// The answer borrows `stop`, so it must not outlive the call it is given to.
    fn new(stop: &Asked<'_>) -> Self {
        extern "C" fn asked(who: *const c_void) -> bool {
            // SAFETY: `who` is the reference below, which outlives the call that asks.
            (unsafe { &*who.cast::<Asked<'_>>() })()
        }
        Self { asked, who: std::ptr::from_ref(stop).cast() }
    }
}

/// Answers one step of a script that another kernel than OpenCascade builds. Both are JSON.
pub type Solids = Box<dyn Fn(&str) -> String + Send + Sync>;

#[repr(C)]
struct SolidsCall {
    ask: Option<extern "C" fn(*const c_void, Text, *mut c_void, extern "C" fn(*mut c_void, Text))>,
    who: *const c_void,
}

impl SolidsCall {
    const NONE: Self = Self { ask: None, who: std::ptr::null() };

    /// The answer borrows `solids`, so it must not outlive the engine that is opened with it.
    fn new(solids: &Solids) -> Self {
        extern "C" fn ask(who: *const c_void, asked: Text, to: *mut c_void, give: extern "C" fn(*mut c_void, Text)) {
            // SAFETY: `who` is the reference below, which outlives the engine, and `asked` outlives the call.
            let (solids, asked) = unsafe { (&*who.cast::<Solids>(), asked.read()) };
            // A panic must not go through C++.
            let answer = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| solids(&asked)));
            give(to, Text::of(&answer.unwrap_or_else(|_| r#"{"no":"The step failed"}"#.to_owned())));
        }
        Self { ask: Some(ask), who: std::ptr::from_ref(solids).cast() }
    }
}

#[repr(C)]
struct RawPiece {
    shape: *const RawShape,
    name: [u8; 16],
    placed: [[f64; 4]; 3],
}

impl RawPiece {
    /// # Safety
    /// The plan it is from is still there.
    unsafe fn share(self, of: &Raw) -> Result<Piece, Error> {
        let shape = unsafe { Shape::share(self.shape, self.name, &of.left) }?;
        Ok(Piece { shape, name: self.name, placed: self.placed })
    }
}

const FINE: u32 = 0;
const STOPPED: u32 = 2;
const OUT_OF_MEMORY: u32 = 3;

#[repr(C)]
struct RawEngine([u8; 0]);
#[repr(C)]
struct RawPlan([u8; 0]);
#[repr(C)]
struct RawShape([u8; 0]);
#[repr(C)]
struct RawMesh([u8; 0]);
#[repr(C)]
struct RawGaps([u8; 0]);
#[repr(C)]
struct RawCorners([u8; 0]);
#[repr(C)]
struct RawFile([u8; 0]);

unsafe extern "C" {
    fn rz_open(library: Text, solids: SolidsCall) -> *mut RawEngine;
    fn rz_close(engine: *mut RawEngine);
    fn rz_kept(engine: *mut RawEngine) -> usize;
    fn rz_trim(engine: *mut RawEngine, bytes: usize);
    fn rz_leave(engine: *mut RawEngine);
    fn rz_stall(engine: *mut RawEngine);
    fn rz_run(
        engine: *mut RawEngine,
        modules: *const Module,
        count: usize,
        entry: Text,
        values: Text,
        font: Text,
        want: u32,
        stop: StopCall,
    ) -> *mut RawPlan;
    fn rz_plan_error(plan: *const RawPlan, message: *mut Text, trace: *mut Text) -> u32;
    fn rz_plan_parts(plan: *const RawPlan) -> usize;
    fn rz_plan_part(
        plan: *const RawPlan,
        index: usize,
        name: *mut u8,
        color: *mut f64,
        painted: *mut bool,
        finish: *mut f64,
        finished: *mut bool,
        title: *mut Text,
    ) -> *const RawShape;
    fn rz_plan_made_of(plan: *const RawPlan, part: usize, material: *mut Text) -> f64;
    fn rz_plan_made(plan: *const RawPlan, part: usize) -> Text;
    fn rz_plan_whole(plan: *const RawPlan, part: usize) -> RawPiece;
    fn rz_plan_pieces(plan: *const RawPlan, part: usize) -> usize;
    fn rz_plan_piece(plan: *const RawPlan, part: usize, index: usize) -> RawPiece;
    fn rz_plan_echoes(plan: *const RawPlan) -> usize;
    fn rz_plan_echo(plan: *const RawPlan, index: usize) -> Text;
    fn rz_plan_flat(plan: *const RawPlan) -> Text;
    fn rz_plan_free(plan: *mut RawPlan);
    fn rz_shape_share(shape: *const RawShape) -> *mut RawShape;
    fn rz_shape_free(shape: *mut RawShape);
    fn rz_size(engine: *mut RawEngine, shapes: *const *const RawShape, count: usize, size: *mut f64) -> u32;
    fn rz_mesh(
        engine: *mut RawEngine,
        shapes: *const *const RawShape,
        count: usize,
        tolerance: f64,
        angle: f64,
        edges: bool,
        stop: StopCall,
    ) -> *mut RawMesh;
    fn rz_mesh_error(mesh: *const RawMesh, message: *mut Text) -> u32;
    fn rz_mesh_points(mesh: *const RawMesh, count: *mut usize) -> *const f64;
    fn rz_mesh_triangles(mesh: *const RawMesh, count: *mut usize) -> *const u32;
    fn rz_mesh_faces(mesh: *const RawMesh, count: *mut usize) -> *const u32;
    fn rz_mesh_sides(mesh: *const RawMesh, count: *mut usize) -> *const RawSide;
    fn rz_mesh_controls(mesh: *const RawMesh, count: *mut usize) -> *const f64;
    fn rz_mesh_surfaces(mesh: *const RawMesh, count: *mut usize) -> *const RawSurface;
    fn rz_mesh_free(mesh: *mut RawMesh);
    fn rz_corners(
        engine: *mut RawEngine,
        shape: *const RawShape,
        points: *const f64,
        triangles: *const u32,
        faces: *const u32,
        count: usize,
        stop: StopCall,
    ) -> *mut RawCorners;
    fn rz_corners_error(corners: *const RawCorners, message: *mut Text) -> u32;
    fn rz_corners_areas(corners: *const RawCorners) -> *const f64;
    fn rz_corners_free(corners: *mut RawCorners);
    fn rz_gaps(engine: *mut RawEngine, from: *const RawCorners, to: *const RawShape, stop: StopCall) -> *mut RawGaps;
    fn rz_gaps_error(gaps: *const RawGaps, message: *mut Text) -> u32;
    fn rz_gaps_corners(gaps: *const RawGaps, count: *mut usize) -> *const f64;
    fn rz_structure(engine: *mut RawEngine, shape: *const RawShape, number: *mut u64) -> u32;
    fn rz_gaps_free(gaps: *mut RawGaps);
    fn rz_volume(engine: *mut RawEngine, shape: *const RawShape, accuracy: f64, volume: *mut f64) -> u32;
    fn rz_step(
        engine: *mut RawEngine,
        shapes: *const *const RawShape,
        titles: *const Text,
        count: usize,
        stop: StopCall,
    ) -> *mut RawFile;
    fn rz_spent(engine: *mut RawEngine) -> *mut RawFile;
    fn rz_file_error(file: *const RawFile, message: *mut Text) -> u32;
    fn rz_file_text(file: *const RawFile) -> Text;
    fn rz_file_free(file: *mut RawFile);
}

/// Something C++ made and frees.
struct Owned<T>(NonNull<T>, unsafe extern "C" fn(*mut T));

impl<T> Owned<T> {
    fn new(made: *mut T, free: unsafe extern "C" fn(*mut T)) -> Result<Self, Error> {
        NonNull::new(made).map(|made| Self(made, free)).ok_or(Error::OutOfMemory)
    }
}

impl<T> Drop for Owned<T> {
    fn drop(&mut self) {
        // SAFETY: this is the only owner, and the function is the one that belongs to the type.
        unsafe { (self.1)(self.0.as_ptr()) }
    }
}

// SAFETY: every call that touches shared state has its turn in kernel.cpp, and what is freed waits for the end of one.
unsafe impl<T> Send for Owned<T> {}
unsafe impl<T> Sync for Owned<T> {}

/// Something that C++ made and that a call which never ends may be using. It is not freed when its engine was left behind.
struct Lent<T> {
    raw: ManuallyDrop<Owned<T>>,
    left: Arc<AtomicBool>,
}

impl<T> Lent<T> {
    fn new(raw: Owned<T>, left: &Arc<AtomicBool>) -> Self {
        Self { raw: ManuallyDrop::new(raw), left: Arc::clone(left) }
    }

    fn get(&self) -> Result<*const T, Error> {
        if self.left.load(Ordering::Acquire) { Err(renewed()) } else { Ok(self.raw.0.as_ptr().cast_const()) }
    }
}

impl<T> Drop for Lent<T> {
    fn drop(&mut self) {
        if !self.left.load(Ordering::Acquire) {
            // SAFETY: it is dropped once, here.
            unsafe { ManuallyDrop::drop(&mut self.raw) }
        }
    }
}

fn renewed() -> Error {
    Error::Unfinished("OpenCascade was started again meanwhile. Try once more".to_owned())
}

/// A solid or a surface. It stays usable after the engine is gone, unless that was left behind ([`Engine::leave`]).
pub struct Shape {
    lent: Lent<RawShape>,
    name: [u8; 16],
}

impl Shape {
    /// # Safety
    /// `shape` is there, and of an engine with this `left`.
    unsafe fn share(shape: *const RawShape, name: [u8; 16], left: &Arc<AtomicBool>) -> Result<Self, Error> {
        let owned = Owned::new(unsafe { rz_shape_share(shape) }, rz_shape_free)?;
        Ok(Self { lent: Lent::new(owned, left), name })
    }

    /// The same shape for somebody else.
    pub fn shared(&self) -> Result<Self, Error> {
        // SAFETY: the shape is there as long as `self`.
        unsafe { Self::share(self.lent.get()?, self.name, &self.lent.left) }
    }

    /// The same on every launch for the same steps.
    pub fn name(&self) -> [u8; 16] {
        self.name
    }
}

/// The corners of a shape's triangles, found on its exact surfaces.
pub(crate) struct Corners(Lent<RawCorners>);

#[derive(Clone, Default)]
pub struct Mesh {
    pub points: Vec<[f64; 3]>,
    pub triangles: Vec<[u32; 3]>,
    /// For each triangle the number of the face it is on, counted from 0 in the order OpenCascade walks through them.
    pub faces: Vec<u32>,
    /// The exact surface of each face.
    pub surfaces: Vec<ExactSurface>,
    /// The sides of triangles that follow an exact edge, when they were asked for.
    pub sides: Vec<Side>,
}

/// A side of a triangle that follows an exact edge, from the corner `a` to the corner `b`.
#[derive(Clone, Debug, PartialEq)]
pub struct Side {
    pub a: u32,
    pub b: u32,
    pub face: u32,
    /// The edge lies between these points, which are in the order of the way. There are none when it is of a kind that has no
    /// exact ones.
    pub controls: Vec<[f64; 3]>,
    /// By how much the model leaves open where the edge is, in millimetres.
    pub tolerance: f64,
}

#[repr(C)]
#[derive(Clone, Copy)]
struct RawSide {
    a: u32,
    b: u32,
    face: u32,
    controls: u32,
    tolerance: f64,
}

/// An exact surface, in millimetres. `along` has length one.
#[derive(Clone, Copy, Debug, PartialEq)]
pub enum ExactSurface {
    Plane { at: [f64; 3], along: [f64; 3] },
    Cylinder { at: [f64; 3], along: [f64; 3], radius: f64 },
    /// `radius` is that at `at`, and it changes by `growth` with each millimetre along the axis.
    Cone { at: [f64; 3], along: [f64; 3], radius: f64, growth: f64 },
    Ball { at: [f64; 3], radius: f64 },
    /// `ring` is the radius of the circle in the middle of the tube.
    Torus { at: [f64; 3], along: [f64; 3], ring: f64, tube: f64 },
    /// Free-form, and all else that has no name here.
    Free,
}

#[repr(C)]
#[derive(Clone, Copy)]
struct RawSurface {
    at: [f64; 3],
    along: [f64; 3],
    sizes: [f64; 2],
    kind: u32,
}

impl From<RawSurface> for ExactSurface {
    fn from(RawSurface { at, along, sizes: [first, second], kind }: RawSurface) -> Self {
        match kind {
            1 => Self::Plane { at, along },
            2 => Self::Cylinder { at, along, radius: first },
            3 => Self::Cone { at, along, radius: first, growth: second },
            4 => Self::Ball { at, radius: first },
            5 => Self::Torus { at, along, ring: first, tube: second },
            _ => Self::Free,
        }
    }
}

/// What a run is for, as `RzWant` in kernel.h.
#[derive(Clone, Copy)]
pub(crate) enum Want {
    Parts = 0,
    Flat = 1,
    Sides = 2,
}

/// What runs. `solids` is what `engine` points to, and goes last.
struct Raw {
    engine: Owned<RawEngine>,
    left: Arc<AtomicBool>,
    #[allow(dead_code)]
    solids: Option<Arc<Solids>>,
}

pub(crate) struct Engine {
    raw: Mutex<Option<Arc<Raw>>>,
    library: &'static str,
    solids: Option<Arc<Solids>>,
}

fn outcome(code: u32, message: Text) -> Result<(), Error> {
    match code {
        FINE => Ok(()),
        STOPPED => Err(Error::Stopped),
        OUT_OF_MEMORY => Err(Error::OutOfMemory),
        // SAFETY: the message belongs to the plan or mesh the caller still holds.
        _ => Err(Error::Failed(unsafe { message.read() })),
    }
}

impl Engine {
    pub fn new(library: &'static str, solids: Option<Solids>) -> Self {
        let solids = solids.map(Arc::new);
        Self { raw: Mutex::new(Self::open(library, solids.as_ref())), library, solids }
    }

    fn open(library: &str, solids: Option<&Arc<Solids>>) -> Option<Arc<Raw>> {
        let call = solids.map_or(SolidsCall::NONE, |solids| SolidsCall::new(solids));
        // SAFETY: the text is copied before the call returns, and `solids` is kept beside the engine, where it never moves.
        let engine = Owned::new(unsafe { rz_open(Text::of(library), call) }, rz_close).ok()?;
        Some(Arc::new(Raw { engine, left: Arc::default(), solids: solids.cloned() }))
    }

    fn raw(&self) -> Result<Arc<Raw>, Error> {
        self.raw.lock().unwrap_or_else(PoisonError::into_inner).clone().ok_or(Error::OutOfMemory)
    }

    /// Never returns.
    pub fn stall(&self) -> Result<(), Error> {
        let own = self.raw()?;
        // SAFETY: the engine is there, and this thread keeps it.
        unsafe { rz_stall(own.engine.0.as_ptr()) };
        Ok(())
    }

    /// The call that runs does not end. Its thread and all that it can use stay as they are for good, and the next call gets
    /// an engine that knows nothing yet.
    pub fn leave(&self) {
        let fresh = Self::open(self.library, self.solids.as_ref());
        let old = std::mem::replace(&mut *self.raw.lock().unwrap_or_else(PoisonError::into_inner), fresh);
        if let Some(old) = old {
            old.left.store(true, Ordering::Release);
            // SAFETY: the engine is there, and is never freed from here on.
            unsafe { rz_leave(old.engine.0.as_ptr()) };
            std::mem::forget(old);
        }
    }

    pub fn run(
        &self,
        program: &Program,
        values: &str,
        font: &str,
        want: Want,
        stop: Asked<'_>,
    ) -> Result<Model, Error> {
        let modules = program.modules.iter();
        let modules: Vec<Module> =
            modules.map(|(path, script)| Module { path: Text::of(path), code: Text::of(&script.code) }).collect();
        let own = self.raw()?;
        // SAFETY: everything passed in outlives the call, and what comes back is read while `plan` holds it.
        unsafe {
            let made = rz_run(
                own.engine.0.as_ptr(),
                modules.as_ptr(),
                modules.len(),
                Text::of(&program.entry),
                Text::of(values),
                Text::of(font),
                want as u32,
                StopCall::new(&stop),
            );
            let plan = Lent::new(Owned::new(made, rz_plan_free)?, &own.left);
            let raw = plan.raw.0.as_ptr();
            let (mut message, mut trace) = (Text::EMPTY, Text::EMPTY);
            let code = rz_plan_error(raw, &raw mut message, &raw mut trace);
            outcome(code, message).map_err(|error| program.place(error, &trace.read()))?;
            let parts = (0..rz_plan_parts(raw)).map(|index| {
                let (mut name, mut color, mut painted, mut title) = ([0; 16], [0.0; 4], false, Text::EMPTY);
                let (mut finish, mut finished) = ([0.0; 2], false);
                let shape = rz_plan_part(
                    raw,
                    index,
                    name.as_mut_ptr(),
                    color.as_mut_ptr(),
                    &raw mut painted,
                    finish.as_mut_ptr(),
                    &raw mut finished,
                    &raw mut title,
                );
                let shape = Shape::share(shape, name, &own.left)?;
                let whole = rz_plan_whole(raw, index).share(&own)?;
                let pieces = (0..rz_plan_pieces(raw, index)).map(|piece| rz_plan_piece(raw, index, piece).share(&own));
                let pieces = pieces.collect::<Result<_, Error>>()?;
                let mut material = Text::EMPTY;
                let density = rz_plan_made_of(raw, index, &raw mut material);
                let (color, finish) = (painted.then_some(color), finished.then_some(finish));
                Ok(Part { shape, name, color, finish, title: title.read(), material: material.read(), made: rz_plan_made(raw, index).read(), density: (density > 0.0).then_some(density), whole, pieces })
            });
            Ok(Model {
                parts: parts.collect::<Result<_, Error>>()?,
                echoes: (0..rz_plan_echoes(raw)).map(|index| rz_plan_echo(raw, index).read()).collect(),
                flat: rz_plan_flat(raw).read(),
            })
        }
    }

    pub fn size(&self, shapes: &[&Shape]) -> Result<f64, Error> {
        let shapes: Vec<*const RawShape> = shapes.iter().map(|shape| shape.lent.get()).collect::<Result<_, _>>()?;
        let mut size = 0.0;
        let own = self.raw()?;
        // SAFETY: as in `run`.
        let code = unsafe { rz_size(own.engine.0.as_ptr(), shapes.as_ptr(), shapes.len(), &raw mut size) };
        match code {
            FINE => Ok(size),
            OUT_OF_MEMORY => Err(Error::OutOfMemory),
            _ => Err(Error::Failed("The model could not be measured".to_owned())),
        }
    }

    pub fn mesh(&self, shapes: &[&Shape], tolerance: f64, angle: f64, with_edges: bool, stop: Asked<'_>) -> Result<Mesh, Error> {
        if shapes.is_empty() {
            return Ok(Mesh::default());
        }
        let shapes: Vec<*const RawShape> = shapes.iter().map(|shape| shape.lent.get()).collect::<Result<_, _>>()?;
        let own = self.raw()?;
        // SAFETY: as in `run`. The counts are of triples.
        unsafe {
            let made =
                rz_mesh(own.engine.0.as_ptr(), shapes.as_ptr(), shapes.len(), tolerance, angle, with_edges, StopCall::new(&stop));
            let mesh = Owned::new(made, rz_mesh_free)?;
            let raw = mesh.0.as_ptr();
            let mut message = Text::EMPTY;
            outcome(rz_mesh_error(raw, &raw mut message), message)?;
            let (mut points, mut triangles) = (0, 0);
            let (at, corners) = (rz_mesh_points(raw, &raw mut points), rz_mesh_triangles(raw, &raw mut triangles));
            if points == 0 || triangles == 0 {
                return Ok(Mesh::default());
            }
            let (mut each, mut all) = (0, 0);
            let (faces, surfaces) = (rz_mesh_faces(raw, &raw mut each), rz_mesh_surfaces(raw, &raw mut all));
            let (mut follow, mut hold) = (0, 0);
            let (sides, controls) = (rz_mesh_sides(raw, &raw mut follow), rz_mesh_controls(raw, &raw mut hold));
            let mut controls = if hold == 0 { &[] } else { slice::from_raw_parts(controls.cast::<[f64; 3]>(), hold) };
            let sides = if follow == 0 { &[] } else { slice::from_raw_parts(sides, follow) };
            let sides = sides.iter().map(|&RawSide { a, b, face, controls: count, tolerance }| {
                let (own, rest) = controls.split_at((count as usize).min(controls.len()));
                controls = rest;
                Side { a, b, face, controls: own.to_vec(), tolerance }
            });
            Ok(Mesh {
                sides: sides.collect(),
                points: slice::from_raw_parts(at.cast::<[f64; 3]>(), points).to_vec(),
                triangles: slice::from_raw_parts(corners.cast::<[u32; 3]>(), triangles).to_vec(),
                faces: slice::from_raw_parts(faces, each).to_vec(),
                surfaces: slice::from_raw_parts(surfaces, all).iter().map(|&surface| surface.into()).collect(),
            })
        }
    }

    /// Also gives the area of each triangle, as seen along the outward normals of its corners.
    pub fn corners(&self, shape: &Shape, mesh: &Mesh, stop: Asked<'_>) -> Result<(Corners, Vec<f64>), Error> {
        let Mesh { points, triangles, faces, .. } = mesh;
        let count = u32::try_from(points.len()).unwrap_or(u32::MAX);
        if faces.len() != triangles.len() || triangles.iter().flatten().any(|corner| *corner >= count) {
            return Err(Error::Failed("The triangles do not belong together".to_owned()));
        }
        let own = self.raw()?;
        // SAFETY: as in `run`. Every corner names a point, and there is a face for each triangle.
        unsafe {
            let made = rz_corners(
                own.engine.0.as_ptr(),
                shape.lent.get()?,
                points.as_ptr().cast(),
                triangles.as_ptr().cast(),
                faces.as_ptr(),
                triangles.len(),
                StopCall::new(&stop),
            );
            let corners = Lent::new(Owned::new(made, rz_corners_free)?, &own.left);
            let mut message = Text::EMPTY;
            outcome(rz_corners_error(corners.raw.0.as_ptr(), &raw mut message), message)?;
            let areas = match triangles.len() {
                0 => Vec::new(),
                count => slice::from_raw_parts(rz_corners_areas(corners.raw.0.as_ptr()), count).to_vec(),
            };
            Ok((Corners(corners), areas))
        }
    }

    /// How far another build lies outside of each corner of each triangle. `None` when it has no face near one of them.
    pub fn gaps(&self, from: &Corners, to: &Shape, stop: Asked<'_>) -> Result<Option<Vec<[f64; 3]>>, Error> {
        let own = self.raw()?;
        // SAFETY: as in `run`. The count is of numbers, three for each triangle.
        unsafe {
            let made = rz_gaps(own.engine.0.as_ptr(), from.0.get()?, to.lent.get()?, StopCall::new(&stop));
            let gaps = Owned::new(made, rz_gaps_free)?;
            let raw = gaps.0.as_ptr();
            let mut message = Text::EMPTY;
            outcome(rz_gaps_error(raw, &raw mut message), message)?;
            let mut count = 0;
            let corners = rz_gaps_corners(raw, &raw mut count);
            Ok((count > 0).then(|| slice::from_raw_parts(corners.cast::<[f64; 3]>(), count / 3).to_vec()))
        }
    }

    /// The same number for shapes whose faces, edges and corners hang together in the same way.
    pub fn structure(&self, shape: &Shape) -> Result<u64, Error> {
        let mut number = 0;
        let own = self.raw()?;
        // SAFETY: as in `run`.
        match unsafe { rz_structure(own.engine.0.as_ptr(), shape.lent.get()?, &raw mut number) } {
            FINE => Ok(number),
            OUT_OF_MEMORY => Err(Error::OutOfMemory),
            _ => Err(Error::Failed("The faces could not be read".to_owned())),
        }
    }

    pub fn volume(&self, shape: &Shape, accuracy: f64) -> Result<(f64, [f64; 3]), Error> {
        let mut found = [0.0; 4];
        let own = self.raw()?;
        // SAFETY: as in `run`. Four numbers are written.
        match unsafe { rz_volume(own.engine.0.as_ptr(), shape.lent.get()?, accuracy, found.as_mut_ptr()) } {
            FINE => Ok((found[0], [found[1], found[2], found[3]])),
            OUT_OF_MEMORY => Err(Error::OutOfMemory),
            _ => Err(Error::Failed("The volume could not be measured".to_owned())),
        }
    }

    pub fn step(&self, parts: &[Part], stop: Asked<'_>) -> Result<String, Error> {
        let shapes: Vec<*const RawShape> = parts.iter().map(|part| part.shape.lent.get()).collect::<Result<_, _>>()?;
        let titles: Vec<Text> = parts.iter().map(|part| Text::of(&part.title)).collect();
        let own = self.raw()?;
        // SAFETY: as in `run`. Both lists have one entry for each part.
        unsafe {
            let made = rz_step(own.engine.0.as_ptr(), shapes.as_ptr(), titles.as_ptr(), parts.len(), StopCall::new(&stop));
            let file = Owned::new(made, rz_file_free)?;
            let raw = file.0.as_ptr();
            let mut message = Text::EMPTY;
            outcome(rz_file_error(raw, &raw mut message), message)?;
            Ok(rz_file_text(raw).read())
        }
    }

    /// As `rz_spent` writes it.
    pub fn spent(&self) -> Result<String, Error> {
        let own = self.raw()?;
        // SAFETY: the engine is alive as long as `own`, and the text is read while `file` holds it.
        unsafe {
            let file = Owned::new(rz_spent(own.engine.0.as_ptr()), rz_file_free)?;
            let raw = file.0.as_ptr();
            let mut message = Text::EMPTY;
            outcome(rz_file_error(raw, &raw mut message), message)?;
            Ok(rz_file_text(raw).read())
        }
    }

    pub fn trim(&self, bytes: usize) -> usize {
        // SAFETY: the engine is alive as long as `self`.
        self.raw().map_or(0, |own| unsafe {
            rz_trim(own.engine.0.as_ptr(), bytes);
            rz_kept(own.engine.0.as_ptr())
        })
    }
}
