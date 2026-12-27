//! TypeScript, through Replicad and OpenCascade.
//!
//! A Replicad script asks questions about its shapes while it runs, so planning makes geometry. What
//! one run made is kept by name for the next, and only the triangles are left to `build`.

use std::hash::Hasher as _;
use std::sync::Arc;

use openrscad_geom::Mesh;
use rev_zero_replicad::{self as replicad, Error, Program};

use crate::engine::{EngineError, ExportFormat, Finish};
use crate::inspect::{self, CONTACT, Measured, MeasuredPart, Place, Surface};
use crate::kernel::{
    Identity, Input, Kernel, KeyHasher, Part, Plan, Recipe, Region, Shape, ShapeKey, Stop, no_exact_surfaces,
};
use crate::matrix::Matrix;
use crate::parts::DisplayMode;
use crate::reads::Files as _;
use crate::source::{self, Parameter};

const IDENTITY: Identity = Identity { id: "replicad", version: "OpenCascade 8.0.2" };

/// How closely triangles follow the true surface.
#[derive(Clone, Copy)]
struct Fineness {
    /// How far a triangle may stray from it, in millimetres.
    stray: f64,
    /// How far neighbouring triangles may turn, in radians. Less than the crease of `mesh`, so a
    /// round surface looks round.
    turn: f64,
}

/// For the checks, which measure sizes and contacts and have a budget of triangles.
const CHECKED: Fineness = Fineness { stray: 0.1, turn: 0.3 };
/// A file strays no further than this, however large the model.
const EXPORTED: f64 = 0.02;

/// Tau's `high` quality (`occtTessellationPresets` in `packages/core/occt`) for a whole model of this
/// diagonal. The distance goes in steps, a fifth finer than Tau's at most, so that a part keeps its
/// triangles while another one changes the size of the model a little.
fn high(size: f64) -> Fineness {
    let stray = (size / 8_000.0).clamp(0.001, 50.0);
    Fineness { stray: ((stray.log2() * 4.0).floor() / 4.0).exp2(), turn: 12_f64.to_radians() }
}

#[derive(Default)]
pub(crate) struct Replicad {
    engine: Arc<replicad::Engine>,
}

fn failed(error: Error) -> EngineError {
    match error {
        Error::Stopped => EngineError::Cancelled,
        Error::Failed(reason) => EngineError::Geometry { reason },
        Error::Script { path, fault } => EngineError::Geometry { reason: format!("{path}: {}", fault.reason) },
    }
}

/// With the line it is about, where that is known.
fn placed(error: Error, input: &Input<'_>, read: &dyn Fn(&str) -> Option<String>) -> EngineError {
    match error {
        Error::Script { path, fault: replicad::Fault { offset: Some(at), reason } } => {
            let line = source::line_of(&read(&path).unwrap_or_default(), at);
            if path == input.path {
                EngineError::Source { line, reason }
            } else {
                EngineError::Geometry { reason: format!("{path}, line {line}: {reason}") }
            }
        }
        error => failed(error),
    }
}

/// A value with the range, choices or description its comments give, written as OpenSCAD's
/// Customizer has them: `width: 40, // [10:5:80]`.
fn parameter(value: replicad::Value) -> Option<Parameter> {
    let replicad::Value { name, value, above, beside } = value;
    let written = format!("// {above}\n{name} = {value}; // {beside}\n");
    source::parameters(&written).pop().filter(|found| found.name == name).or_else(|| source::plain(name, &value))
}

fn mesh(
    engine: &replicad::Engine,
    shapes: &[&replicad::Shape],
    fineness: Fineness,
    stop: &Stop,
) -> Result<Mesh, EngineError> {
    let mesh = engine.mesh(shapes, fineness.stray, fineness.turn, &|| stop.check().is_err()).map_err(failed)?;
    Ok(Mesh { verts: mesh.points, tris: mesh.triangles })
}

/// Names for the parts of a script that makes several, as an assembly has them. Each is told from the others, because a
/// name is how the app finds a part again.
fn names(parts: &[replicad::Part]) -> Vec<Option<Arc<str>>> {
    if parts.len() < 2 {
        return vec![None; parts.len()];
    }
    let mut titles: Vec<String> = parts.iter().map(|part| title(part, "Part")).collect();
    inspect::number_repeats(titles.iter_mut(), " ");
    titles.into_iter().map(|title| Some(format!("/Model/{title}").into())).collect()
}

fn title(part: &replicad::Part, unnamed: &str) -> String {
    if part.title.is_empty() { unnamed.to_owned() } else { part.title.clone() }
}

impl Replicad {
    fn run(&self, input: &Input<'_>, stop: &Stop) -> Result<(replicad::Model, Vec<String>), EngineError> {
        let read = |path: &str| Some(std::str::from_utf8(&input.files.read(path)?).ok()?.to_owned());
        let program = Program::load(input.path, &read).map_err(|error| placed(error, input, &read))?;
        let mut warnings = Vec::new();
        let mut values = Vec::new();
        for entry in input.overrides {
            match source::json(&entry.literal) {
                Some(value) => values.push(format!("{:?}:{value}", entry.name)),
                None => warnings.push(format!("{} has a value that is not a plain literal", entry.name)),
            }
        }
        let values = format!("{{{}}}", values.join(","));
        let model = self.engine.run(&program, &values, &|| stop.check().is_err());
        let model = model.map_err(|error| placed(error, input, &read))?;
        Ok((model, warnings))
    }

    /// For all the parts together, as Tau has it.
    fn fineness(&self, model: &replicad::Model) -> Result<Fineness, EngineError> {
        let shapes: Vec<_> = model.parts.iter().map(|part| &part.shape).collect();
        self.engine.size(&shapes).map(high).map_err(failed)
    }
}

impl Kernel for Replicad {
    fn identity(&self) -> Identity {
        IDENTITY
    }

    fn extensions(&self) -> &'static [&'static str] {
        &["ts", "js"]
    }

    fn parameters(&self, text: &str) -> Vec<Parameter> {
        replicad::defaults(text).into_iter().filter_map(parameter).collect()
    }

    fn plan(&self, input: &Input<'_>, stop: &Stop) -> Result<Plan, EngineError> {
        let (model, warnings) = self.run(input, stop)?;
        let fineness = self.fineness(&model)?;
        let names = names(&model.parts);
        let parts = model
            .parts
            .into_iter()
            .zip(names)
            .map(|(part, name)| {
                let mut hasher = KeyHasher::new(IDENTITY);
                hasher.write(&part.name);
                hasher.write_u64(fineness.stray.to_bits());
                Part {
                    name,
                    recipe: Arc::new(Solid {
                        key: hasher.key(),
                        shape: part.shape,
                        fineness,
                        engine: Arc::clone(&self.engine),
                    }),
                    transform: Matrix::IDENTITY,
                    color: part.color.map(|color| color.map(|channel| channel as f32)),
                    finish: Finish::PLAIN,
                    mode: DisplayMode::Solid,
                    span: None,
                }
            })
            .collect();
        Ok(Plan { parts, warnings, echoes: model.echoes, ..Plan::default() })
    }

    fn export(&self, input: &Input<'_>, format: ExportFormat, stop: &Stop) -> Result<Vec<u8>, EngineError> {
        let (model, _) = self.run(input, stop)?;
        if format == ExportFormat::Step && !model.parts.is_empty() {
            let file = self.engine.step(&model.parts, &|| stop.check().is_err()).map_err(failed)?;
            return Ok(file.into_bytes());
        }
        let shapes: Vec<_> = model.parts.iter().map(|part| &part.shape).collect();
        let high = self.fineness(&model)?;
        let fineness = Fineness { stray: high.stray.min(EXPORTED), ..high };
        let mesh = mesh(&self.engine, &shapes, fineness, stop)?.welded(CONTACT);
        if mesh.is_empty() {
            return Err(EngineError::Geometry { reason: "There is no solid to export".to_owned() });
        }
        Ok(match format {
            ExportFormat::Stl => mesh.to_binary_stl(),
            ExportFormat::ThreeMf => mesh.to_3mf(),
            ExportFormat::Obj => mesh.to_obj().into_bytes(),
            ExportFormat::Step => return Err(no_exact_surfaces()),
            ExportFormat::Usdz => return Err(EngineError::Internal { reason: "USDZ is packaged from the plan".to_owned() }),
        })
    }

    fn measure(&self, input: &Input<'_>, most: usize, stop: &Stop) -> Result<Measured, EngineError> {
        let (model, _) = self.run(input, stop)?;
        let mut measured = Measured::default();
        let mut triangles = 0;
        for part in &model.parts {
            let name = title(part, "Part");
            // A script makes a shape over many lines, so there is no one line to point at.
            let place = Place { name, line: 1, span: None };
            let mesh = mesh(&self.engine, &[&part.shape], CHECKED, stop)?;
            if mesh.is_empty() {
                measured.empty.push(place);
                continue;
            }
            triangles += mesh.tris.len();
            measured.parts.push(MeasuredPart { place, points: mesh.verts, own: None });
        }
        if triangles <= most {
            let shapes: Vec<_> = model.parts.iter().map(|part| &part.shape).collect();
            let Mesh { verts, tris } = mesh(&self.engine, &shapes, CHECKED, stop)?.welded(CONTACT);
            measured.fused = Some(Surface { verts, tris });
        }
        Ok(measured)
    }

    fn trim(&self, bytes: usize) {
        self.engine.trim(bytes);
    }

    fn clear(&self) {
        self.engine.trim(0);
    }
}

/// One finished shape, waiting for its triangles.
struct Solid {
    key: ShapeKey,
    shape: replicad::Shape,
    fineness: Fineness,
    engine: Arc<replicad::Engine>,
}

impl Recipe for Solid {
    fn key(&self) -> ShapeKey {
        self.key
    }

    fn build(&self, stop: &Stop) -> Result<Shape, EngineError> {
        let mesh = mesh(&self.engine, &[&self.shape], self.fineness, stop)?;
        let regions = Region::new(&mesh, None, DisplayMode::Solid);
        Ok(Shape { regions: regions.into_iter().collect(), ..Shape::default() })
    }
}
