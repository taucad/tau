//! The C interface of `cpp/kernel.h`, made safe. This is the only unsafe code in the core.

use std::ffi::c_void;
use std::ptr::NonNull;
use std::slice;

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

#[repr(C)]
struct RawPiece {
    shape: *const RawShape,
    name: [u8; 16],
    placed: [[f64; 4]; 3],
}

impl RawPiece {
    /// # Safety
    /// The plan it is from is still there.
    unsafe fn share(self) -> Result<Piece, Error> {
        let shape = Shape(Owned::new(unsafe { rz_shape_share(self.shape) }, rz_shape_free)?);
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
struct RawFile([u8; 0]);

unsafe extern "C" {
    fn rz_open(library: Text) -> *mut RawEngine;
    fn rz_close(engine: *mut RawEngine);
    fn rz_kept(engine: *mut RawEngine) -> usize;
    fn rz_trim(engine: *mut RawEngine, bytes: usize);
    fn rz_run(
        engine: *mut RawEngine,
        modules: *const Module,
        count: usize,
        entry: Text,
        values: Text,
        font: Text,
        flat: bool,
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
    fn rz_step(
        engine: *mut RawEngine,
        shapes: *const *const RawShape,
        titles: *const Text,
        count: usize,
        stop: StopCall,
    ) -> *mut RawFile;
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

// SAFETY: every call that touches shared state takes the one lock of kernel.cpp.
unsafe impl<T> Send for Owned<T> {}
unsafe impl<T> Sync for Owned<T> {}

/// A solid or a surface. It stays usable after the engine is gone.
pub struct Shape(Owned<RawShape>);

#[derive(Default)]
pub struct Mesh {
    pub points: Vec<[f64; 3]>,
    pub triangles: Vec<[u32; 3]>,
    /// The face each triangle is on.
    pub faces: Vec<u32>,
    /// The exact surface of each face.
    pub surfaces: Vec<Surface>,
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
pub enum Surface {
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

impl From<RawSurface> for Surface {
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

pub(crate) struct Engine(Option<Owned<RawEngine>>);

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
    pub fn new(library: &str) -> Self {
        // SAFETY: the text is copied before the call returns.
        Self(Owned::new(unsafe { rz_open(Text::of(library)) }, rz_close).ok())
    }

    fn raw(&self) -> Result<*mut RawEngine, Error> {
        self.0.as_ref().map(|engine| engine.0.as_ptr()).ok_or(Error::OutOfMemory)
    }

    pub fn run(
        &self,
        program: &Program,
        values: &str,
        font: &str,
        flat: bool,
        stop: Asked<'_>,
    ) -> Result<Model, Error> {
        let modules = program.modules.iter();
        let modules: Vec<Module> =
            modules.map(|(path, script)| Module { path: Text::of(path), code: Text::of(&script.code) }).collect();
        // SAFETY: everything passed in outlives the call, and what comes back is read while `plan` holds it.
        unsafe {
            let made = rz_run(
                self.raw()?,
                modules.as_ptr(),
                modules.len(),
                Text::of(&program.entry),
                Text::of(values),
                Text::of(font),
                flat,
                StopCall::new(&stop),
            );
            let plan = Owned::new(made, rz_plan_free)?;
            let raw = plan.0.as_ptr();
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
                let shape = Shape(Owned::new(rz_shape_share(shape), rz_shape_free)?);
                let whole = rz_plan_whole(raw, index).share()?;
                let pieces = (0..rz_plan_pieces(raw, index)).map(|piece| rz_plan_piece(raw, index, piece).share());
                let pieces = pieces.collect::<Result<_, Error>>()?;
                let (color, finish) = (painted.then_some(color), finished.then_some(finish));
                Ok(Part { shape, name, color, finish, title: title.read(), whole, pieces })
            });
            Ok(Model {
                parts: parts.collect::<Result<_, Error>>()?,
                echoes: (0..rz_plan_echoes(raw)).map(|index| rz_plan_echo(raw, index).read()).collect(),
                flat: rz_plan_flat(raw).read(),
            })
        }
    }

    pub fn size(&self, shapes: &[&Shape]) -> Result<f64, Error> {
        let shapes: Vec<*const RawShape> = shapes.iter().map(|shape| shape.0.0.as_ptr().cast_const()).collect();
        let mut size = 0.0;
        // SAFETY: as in `run`.
        let code = unsafe { rz_size(self.raw()?, shapes.as_ptr(), shapes.len(), &raw mut size) };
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
        let shapes: Vec<*const RawShape> = shapes.iter().map(|shape| shape.0.0.as_ptr().cast_const()).collect();
        // SAFETY: as in `run`. The counts are of triples.
        unsafe {
            let made =
                rz_mesh(self.raw()?, shapes.as_ptr(), shapes.len(), tolerance, angle, with_edges, StopCall::new(&stop));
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

    pub fn step(&self, parts: &[Part], stop: Asked<'_>) -> Result<String, Error> {
        let shapes: Vec<*const RawShape> = parts.iter().map(|part| part.shape.0.0.as_ptr().cast_const()).collect();
        let titles: Vec<Text> = parts.iter().map(|part| Text::of(&part.title)).collect();
        // SAFETY: as in `run`. Both lists have one entry for each part.
        unsafe {
            let made = rz_step(self.raw()?, shapes.as_ptr(), titles.as_ptr(), parts.len(), StopCall::new(&stop));
            let file = Owned::new(made, rz_file_free)?;
            let raw = file.0.as_ptr();
            let mut message = Text::EMPTY;
            outcome(rz_file_error(raw, &raw mut message), message)?;
            Ok(rz_file_text(raw).read())
        }
    }

    pub fn trim(&self, bytes: usize) -> usize {
        // SAFETY: the engine is alive as long as `self`.
        self.raw().map_or(0, |raw| unsafe {
            rz_trim(raw, bytes);
            rz_kept(raw)
        })
    }
}
