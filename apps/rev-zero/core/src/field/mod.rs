//! Solids given by a formula: lattices, gyroids and anything else that is easier to say as "how
//! far is this point from the surface" than as a list of operations.
//!
//! The language is OpenSCAD's expressions, so parameters, `include` and `use` work as they do in
//! a `.scad` file. A file ends in `.field` and defines three things:
//!
//! ```openscad
//! bounds = [[0, 0, 0], [40, 40, 40]]; // where to look, and where the solid is cut off
//! step = 0.8;                         // how finely; below the thinnest wall, or it breaks up
//! function field(p) = ...;            // negative inside the solid
//! ```
//!
//! Where a lattice is cut off, slivers of its next wall can stay behind that hold on to nothing.
//! They are left out.

mod program;

pub(crate) use program::numbers;
mod surface;

use std::cell::LazyCell;
use std::hash::Hash as _;
use std::sync::Arc;

use crate::claims::exactly::Skin;
use crate::claims::{self, CheckedClaim, Claim, Slider};
use crate::engine::{EngineError, ExportFormat, Finish};
use crate::inspect::{Depth, Measured};
use crate::kernel::{ExactShape, Identity, Input, Kernel, KeyHasher, Part, Plan, Recipe, Region, Shape, ShapeKey, Stop};
use crate::materials::MadeOf;
use crate::matrix::Matrix;
use crate::parts::DisplayMode;
use crate::source::{self, Parameter};
use program::Program;

const IDENTITY: Identity = Identity { id: "field", version: "1" };
/// Faces of the grid turn more from one to the next than the surface they follow does.
const CREASE_COSINE: f64 = 0.642_787_609; // 50°
/// Points of the grid. Beyond it a phone runs out of memory.
const MAXIMUM_POINTS: f64 = 16_000_000.0;

pub(crate) struct Fields;

impl Kernel for Fields {
    fn identity(&self) -> Identity {
        IDENTITY
    }

    fn extensions(&self) -> &'static [&'static str] {
        &["field"]
    }

    fn parameters(&self, text: &str) -> Vec<Parameter> {
        source::parameters(text)
    }

    fn plan(&self, input: &Input<'_>, _stop: &Stop) -> Result<Plan, EngineError> {
        let (program, warnings) = program::compile(input)?;
        let (row, made) = (program.material, program.made);
        let solid = Solid::new(program)?;
        let part = Part {
            name: None,
            within: None,
            recipe: Arc::new(solid),
            transform: Matrix::IDENTITY,
            color: row.map(|row| row.look.shown()),
            finish: Finish::of(row),
            mode: DisplayMode::Solid,
            made_of: row.map(MadeOf::from),
            made,
            given: None,
            span: None,
        };
        Ok(Plan { parts: vec![part], warnings, ..Plan::default() })
    }

    fn export(&self, input: &Input<'_>, format: ExportFormat, stop: &Stop) -> Result<Vec<u8>, EngineError> {
        crate::usd::fused(&self.plan(input, stop)?, format, stop)
    }

    fn exact(&self, _input: &Input<'_>, _look: &mut dyn FnMut(&Skin) -> bool, _stop: &Stop) -> Result<ExactShape, EngineError> {
        Ok(ExactShape::None)
    }

    fn measure(&self, input: &Input<'_>, depth: Depth<'_>, stop: &Stop) -> Result<Measured, EngineError> {
        crate::usd::measured(&*input.planner.plan_within(input.path, input.overrides, input.files, stop)?, &input.planner.contacts, depth, stop)
    }

    fn check(
        &self,
        input: &Input<'_>,
        claims: &[Claim],
        sliders: &[Slider],
        most: usize,
        stop: &Stop,
    ) -> Result<Vec<CheckedClaim>, EngineError> {
        let numbers: Vec<String> = claims.iter().flat_map(|claim| claim.region.numbers()).collect();
        let free: Vec<String> = sliders.iter().map(|slider| slider.name.clone()).collect();
        let mut claimed = program::claimed(input, &free, &numbers)?;
        Ok(claims::check(&mut claimed.form, claimed.model, claims, &claimed.numbers, sliders, most, stop, || {
            self.measure(input, Depth::Claims, stop).ok()
        }))
    }

    fn name_claims(&self, input: &Input<'_>, claims: &[Claim], sliders: &[Slider], _stop: &Stop) -> Result<Vec<ShapeKey>, EngineError> {
        let free: Vec<String> = sliders.iter().map(|slider| slider.name.clone()).collect();
        let reach: Vec<_> = sliders.iter().map(|slider| (slider.from.to_bits(), slider.to.to_bits(), slider.step.map(f64::to_bits))).collect();
        // The grid is no step of the formula, and yet the triangles go by it.
        let mesh = LazyCell::new(|| program::compile(input).and_then(|(program, _)| Solid::new(program)).ok().map(|solid| solid.key));
        let name = |claim: &Claim| {
            // Each by itself: the numbers of the others are steps of the same formula.
            let program::Claimed { form, model, numbers } = program::claimed(input, &free, &claim.region.numbers())?;
            // Which region it is: a rod and a tube may have the same numbers. The names of sliders are part of the answer.
            let formula = (form.steps, form.is_too_long, model.field, model.bounds);
            let triangles = if claims::is_about_triangles(claim) { Some(*mesh) } else { None };
            Ok(claims::named(&(formula, numbers, claim.kind, std::mem::discriminant(&claim.region), &free, &reach, triangles)))
        };
        claims.iter().map(name).collect()
    }

    // Nothing is kept between builds.
    fn trim(&self, _bytes: usize) {}
    fn clear(&self) {}
}

/// The grid a field is measured on. It covers the bounds exactly.
#[derive(Clone, Copy, Debug)]
struct Grid {
    low: [f64; 3],
    step: [f64; 3],
    /// Points along each axis, at least two.
    points: [usize; 3],
}

impl Grid {
    /// A coordinate, from a place counted in steps.
    fn at(&self, axis: usize, place: f64) -> f64 {
        self.low[axis] + place * self.step[axis]
    }
}

struct Solid {
    program: Program,
    grid: Grid,
    key: ShapeKey,
}

impl Solid {
    fn new(program: Program) -> Result<Self, EngineError> {
        let refuse = |reason: &str| Err(EngineError::Geometry { reason: reason.to_owned() });
        let [low, high] = program.bounds;
        let size: [f64; 3] = std::array::from_fn(|axis| high[axis] - low[axis]);
        if !size.iter().all(|side| side.is_finite() && *side > 0.0) {
            return refuse("The bounds have no space in them");
        }
        let longest = size.iter().copied().fold(0.0, f64::max);
        let wanted = program.step.unwrap_or(longest / 64.0);
        if !(wanted.is_finite() && wanted > 0.0) {
            return refuse("The step is not a size");
        }
        let cells = size.map(|side| (side / wanted - 1e-9).ceil().max(1.0));
        if cells.iter().map(|count| count + 1.0).product::<f64>() > MAXIMUM_POINTS {
            return refuse("The step is too fine for these bounds");
        }
        let grid = Grid {
            low,
            step: std::array::from_fn(|axis| size[axis] / cells[axis]),
            points: cells.map(|count| count as usize + 1),
        };
        let mut hasher = KeyHasher::new(IDENTITY);
        program.nodes.hash(&mut hasher);
        for axis in 0..3 {
            (low[axis].to_bits(), grid.step[axis].to_bits(), grid.points[axis]).hash(&mut hasher);
        }
        Ok(Self { program, grid, key: hasher.key() })
    }
}

impl Recipe for Solid {
    fn key(&self) -> ShapeKey {
        self.key
    }

    fn build(&self, stop: &Stop) -> Result<Shape, EngineError> {
        let values = self.program.sample(&self.grid, stop)?;
        let mesh = surface::without_crumbs(surface::mesh(&self.program, &values, &self.grid, stop)?);
        let regions = Region::creased(&mesh, None, DisplayMode::Solid, CREASE_COSINE).into_iter().collect();
        Ok(Shape { regions, ..Shape::default() })
    }
}
