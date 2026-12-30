//! Shapes for physics: from the surface of a part to the bodies a solver can work with.
//!
//! A rigid part becomes convex pieces that stay within a stated distance of it ([`Solids::hulls`]), because the solver
//! takes every mesh for its hull, and a cup would be full. A soft part becomes the grid its form needs: tetrahedra for
//! a solid, triangles half-way through a sheet, points along a wire.
//!
//! Everything here is in millimetres and in the part's own space, and knows neither USD nor the solver.

mod even;
mod hulls;
mod regular;
mod rules;
mod sheet;
mod soft;
mod space;
mod surface;
mod wire;

use std::collections::HashMap;
use std::sync::{Arc, Mutex, PoisonError};

pub use hulls::{FINEST, Hull, Hulls};
pub use sheet::Sheet;
pub use soft::{Cut, Solid};
pub use wire::Wire;

use crate::kernel::Stop;
use crate::mesh::PartMesh;
use space::{P, bounds, cross, distance, sub};

/// The surface of one part.
#[derive(Clone, Debug, Default, PartialEq)]
pub struct Shape {
    pub points: Vec<[f64; 3]>,
    /// Anticlockwise from outside.
    pub triangles: Vec<[u32; 3]>,
}

/// Why there is no body for a shape.
#[derive(Clone, Copy, Debug, PartialEq, Eq, thiserror::Error)]
pub enum Unfit {
    #[error("the part has no surface")]
    Empty,
    #[error("the part is flat, or thinner than a thousandth of a millimetre")]
    Flat,
    #[error("the surface of the part has holes in it, so it has no inside")]
    Open,
    #[error("the part is not a sheet: it has no two sides that run along each other")]
    NotASheet,
    #[error("the part is not a wire: it is not long and thin with two ends")]
    NotAWire,
    #[error("the part is too fine for so coarse a grid")]
    TooCoarse,
    #[error("the grid would have too many points")]
    TooFine,
    #[error("stopped")]
    Stopped,
}

impl From<&openrscad_geom::Mesh> for Shape {
    fn from(mesh: &openrscad_geom::Mesh) -> Self {
        // Kernels leave two points where two of their surfaces met.
        let mesh = mesh.welded(1e-7);
        let triangles = mesh.tris.into_iter().filter(|t| t[0] != t[1] && t[1] != t[2] && t[2] != t[0]).collect();
        Self { points: mesh.verts, triangles }
    }
}

impl Shape {
    /// The viewer's mesh has a corner once for every way the surface looks there. Here each is one point.
    pub fn of(mesh: &PartMesh) -> Self {
        let mut points = Vec::new();
        let mut known: HashMap<[u32; 3], u32> = HashMap::new();
        let number = |bytes: &[u8]| bytes.try_into().map(f32::from_le_bytes).unwrap_or_default();
        let places: Vec<u32> = mesh
            .vertices
            .chunks_exact(24)
            .map(|vertex| {
                let at: [f32; 3] = std::array::from_fn(|axis| number(&vertex[axis * 4..axis * 4 + 4]));
                // Adding zero turns the one below zero into the other.
                *known.entry(at.map(|c| (c + 0.0).to_bits())).or_insert_with(|| {
                    points.push(at.map(f64::from));
                    points.len() as u32 - 1
                })
            })
            .collect();
        let corner = |bytes: &[u8]| {
            let index = bytes.try_into().map(u32::from_le_bytes).unwrap_or(u32::MAX);
            places.get(index as usize).copied()
        };
        let triangles = mesh
            .indices
            .chunks_exact(12)
            .filter_map(|t| Some([corner(&t[..4])?, corner(&t[4..8])?, corner(&t[8..])?]))
            .filter(|t| t[0] != t[1] && t[1] != t[2] && t[2] != t[0])
            .collect();
        Self { points, triangles }
    }

    /// What it holds, in cubic millimetres.
    pub fn volume(&self) -> f64 {
        let (low, _) = bounds(&self.points);
        let corner = |i: u32| sub(self.points[i as usize], low);
        self.triangles.iter().map(|t| space::dot(corner(t[0]), cross(corner(t[1]), corner(t[2])))).sum::<f64>() / 6.0
    }

    fn area(&self) -> f64 {
        let area = |t: &[u32; 3]| {
            let [a, b, c] = t.map(|i| self.points[i as usize]);
            space::length(cross(sub(b, a), sub(c, a))) / 2.0
        };
        self.triangles.iter().map(area).sum()
    }

    /// Whether there is something to work with, and every edge has a triangle on both sides.
    fn check(&self) -> Result<(), Unfit> {
        let count = self.points.len() as u32;
        if self.triangles.is_empty() || self.triangles.iter().flatten().any(|i| *i >= count) {
            return Err(Unfit::Empty);
        }
        if self.points.iter().flatten().any(|c| !c.is_finite()) {
            return Err(Unfit::Empty);
        }
        let mut sides: HashMap<(u32, u32), i32> = HashMap::with_capacity(self.triangles.len() * 2);
        for t in &self.triangles {
            for (a, b) in [(t[0], t[1]), (t[1], t[2]), (t[2], t[0])] {
                *sides.entry((a.min(b), a.max(b))).or_default() += if a < b { 1 } else { -1 };
            }
        }
        // Rounding closes some of the thinnest triangles, which leaves cracks as thin.
        let gap = |(a, b): (u32, u32)| distance(self.points[a as usize], self.points[b as usize]);
        let open: f64 = sides.into_iter().filter(|(_, count)| *count != 0).map(|(edge, _)| gap(edge)).sum();
        let (low, high) = bounds(&self.points);
        if open > 0.01 * distance(low, high) { Err(Unfit::Open) } else { Ok(()) }
    }
}

/// What a body is made for. A length counts in nanometres, so that equal wishes are equal.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
enum Wish {
    Hulls { within: u64, most: usize },
    Solid { spacing: u64, cut: Cut },
    Sheet { spacing: u64 },
    Wire { spacing: u64 },
}

#[derive(Clone)]
enum Body {
    Hulls(Arc<Hulls>),
    Solid(Arc<Solid>),
    Sheet(Arc<Sheet>),
    Wire(Arc<Wire>),
}

impl Body {
    fn bytes(&self) -> usize {
        let (points, corners) = match self {
            Self::Hulls(hulls) => hulls.pieces.iter().fold((0, 0), |(p, c), h| (p + h.points.len(), c + 3 * h.triangles.len())),
            Self::Solid(solid) => (solid.points.len(), 4 * solid.tetrahedra.len()),
            Self::Sheet(sheet) => (sheet.points.len(), 3 * sheet.triangles.len()),
            Self::Wire(wire) => (wire.points.len(), 0),
        };
        points * size_of::<P>() + corners * size_of::<u32>() + size_of::<Self>()
    }
}

#[derive(Default)]
struct Kept {
    /// With when it was last asked for.
    bodies: HashMap<(u64, Wish), (u64, Body)>,
    bytes: usize,
    clock: u64,
}

/// Makes the bodies for one model and keeps them, by the key of the shape and by what was asked for, so that each is
/// made once. Those asked for longest ago go when they take more than `budget` bytes.
pub struct Solids {
    budget: usize,
    kept: Mutex<Kept>,
    stop: Stop,
}

impl Solids {
    pub fn new(budget: usize) -> Self {
        Self { budget, kept: Mutex::default(), stop: Stop::default() }
    }

    /// Convex bodies that hold all of the shape, and nothing further from it than `within` millimetres. When that would
    /// take more than `most` of them they fit less closely, and [`Hulls::within`] says how closely.
    pub fn hulls(&self, key: u64, shape: &Shape, within: f64, most: usize) -> Result<Arc<Hulls>, Unfit> {
        let make = || hulls::hulls(shape, within, most, &self.stop).map(|made| Body::Hulls(Arc::new(made)));
        match self.body(key, Wish::Hulls { within: nanometres(within), most }, make)? {
            Body::Hulls(hulls) => Ok(hulls),
            _ => Err(Unfit::Empty),
        }
    }

    /// Tetrahedra that fill the shape, with points about `spacing` apart. A solid that takes dents needs the crossed cut.
    pub fn solid(&self, key: u64, shape: &Shape, spacing: f64, cut: Cut) -> Result<Arc<Solid>, Unfit> {
        let make = || soft::solid(shape, spacing, cut, &self.stop).map(|made| Body::Solid(Arc::new(made)));
        match self.body(key, Wish::Solid { spacing: nanometres(spacing), cut }, make)? {
            Body::Solid(solid) => Ok(solid),
            _ => Err(Unfit::Empty),
        }
    }

    /// Triangles half-way between the two sides of a sheet, with points about `spacing` apart.
    pub fn sheet(&self, key: u64, shape: &Shape, spacing: f64) -> Result<Arc<Sheet>, Unfit> {
        let make = || sheet::sheet(shape, spacing, &self.stop).map(|made| Body::Sheet(Arc::new(made)));
        match self.body(key, Wish::Sheet { spacing: nanometres(spacing) }, make)? {
            Body::Sheet(sheet) => Ok(sheet),
            _ => Err(Unfit::Empty),
        }
    }

    /// Points along the middle of a wire, about `spacing` apart.
    pub fn wire(&self, key: u64, shape: &Shape, spacing: f64) -> Result<Arc<Wire>, Unfit> {
        let make = || wire::wire(shape, spacing, &self.stop).map(|made| Body::Wire(Arc::new(made)));
        match self.body(key, Wish::Wire { spacing: nanometres(spacing) }, make)? {
            Body::Wire(wire) => Ok(wire),
            _ => Err(Unfit::Empty),
        }
    }

    /// End the work that is going on, and refuse any more. Called from any thread.
    pub fn stop(&self) {
        self.stop.now();
    }

    /// Give back the memory. What is needed again is made again.
    pub fn forget(&self) {
        *self.kept.lock().unwrap_or_else(PoisonError::into_inner) = Kept::default();
    }

    /// Two that ask for the same at once both make it, which costs time and nothing else: nobody waits on a lock.
    fn body(&self, key: u64, wish: Wish, make: impl FnOnce() -> Result<Body, Unfit>) -> Result<Body, Unfit> {
        let lock = || self.kept.lock().unwrap_or_else(PoisonError::into_inner);
        {
            let mut kept = lock();
            kept.clock += 1;
            let now = kept.clock;
            if let Some((asked, body)) = kept.bodies.get_mut(&(key, wish)) {
                *asked = now;
                return Ok(body.clone());
            }
        }
        let body = make()?;
        let mut kept = lock();
        let now = kept.clock;
        kept.bytes += body.bytes();
        if let Some((_, before)) = kept.bodies.insert((key, wish), (now, body.clone())) {
            kept.bytes -= before.bytes();
        }
        while kept.bytes > self.budget {
            let Some(oldest) = kept.bodies.iter().min_by_key(|(_, (asked, _))| *asked).map(|(key, _)| *key) else { break };
            if let Some((_, gone)) = kept.bodies.remove(&oldest) {
                kept.bytes -= gone.bytes();
            }
        }
        Ok(body)
    }
}

fn nanometres(length: f64) -> u64 {
    (length * 1e6).round() as u64
}

impl From<crate::engine::EngineError> for Unfit {
    /// Only a stop comes this way.
    fn from(_: crate::engine::EngineError) -> Self {
        Self::Stopped
    }
}
