//! TypeScript, through Replicad and OpenCascade.
//!
//! A Replicad script asks questions about its shapes while it runs, so planning makes geometry. What
//! one run made is kept by name for the next, and only the triangles are left to `build`.

use std::collections::HashMap;
use std::collections::hash_map::Entry;
use std::hash::Hasher as _;
use std::sync::{Arc, OnceLock};

use openrscad_geom::Mesh;
use rev_zero_replicad::{self as replicad, Error, Program};

use crate::engine::{EngineError, ExportFormat, Finish};
use crate::contact::{self, Closeness, Faces, Looked, Together};
use crate::inspect::{self, CONTACT, Depth, LoosePart, MAXIMUM_TRIANGLES, Measured, Place, Surface};
use crate::protocol::SURE;
use crate::faces;
use crate::kernel::{
    Identity, Input, Kernel, KeyHasher, Part, Plan, Recipe, Region, Shape, ShapeKey, Stop, no_exact_surfaces,
    no_flat_pattern,
};
use crate::materials::{self, MadeOf};
use crate::matrix::Matrix;
use crate::parts::DisplayMode;
use crate::protocol::FaceStray;
use crate::reads::Files as _;
use crate::common::{Common, Shared};
use crate::source::{self, Parameter};

const IDENTITY: Identity = Identity { id: "replicad", version: "OpenCascade 8.0.2, mended 1" };

/// How closely triangles follow the true surface.
#[derive(Clone, Copy)]
struct Fineness {
    /// How far a triangle may stray from it, in millimetres.
    stray: f64,
    /// How far neighbouring triangles may turn, in radians. Less than the crease of `mesh`, so a
    /// round surface looks round.
    turn: f64,
}

/// The steps that scripts made are kept once for the whole app. A step is named by all that it was made from, so the
/// scene on screen and the check beside it use the same ones, whatever project they are of.
static ENGINE: Common<Arc<replicad::Engine>> = Common::new();

/// For the checks, which measure sizes and contacts and have a budget of triangles.
const CHECKED: Fineness = Fineness { stray: 0.1, turn: 0.3 };
/// For parts whose rough triangles are too near to say whether they touch.
const SURELY: Fineness = Fineness { stray: SURE as f64 / 1e6, turn: 0.3 };
/// A file strays no further than this, however large the model.
const EXPORTED: f64 = 0.02;

/// Tau's `high` quality (`occtTessellationPresets` in `packages/core/occt`) for a whole model of this
/// diagonal. The distance goes in steps, a fifth finer than Tau's at most, so that a part keeps its
/// triangles while another one changes the size of the model a little.
fn high(size: f64) -> Fineness {
    let stray = (size / 8_000.0).clamp(0.001, 50.0);
    Fineness { stray: ((stray.log2() * 4.0).floor() / 4.0).exp2(), turn: 12_f64.to_radians() }
}

pub(crate) struct Replicad {
    engine: Shared<Arc<replicad::Engine>>,
}

impl Default for Replicad {
    fn default() -> Self {
        Self { engine: Shared::join(&ENGINE) }
    }
}

fn failed(error: Error) -> EngineError {
    match error {
        Error::Stopped => EngineError::Cancelled,
        Error::OutOfMemory => EngineError::Internal { reason: "there was not enough memory".to_owned() },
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
            } else if crate::reads::surface(&path).is_some() {
                // A file that comes with the app. What it says is about the model and not about a line of its own.
                EngineError::Geometry { reason }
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

/// How far the triangles are from the exact faces they were made for, as a number that is proved.
pub fn face_stray(mesh: &replicad::Mesh) -> FaceStray {
    let surfaces: Vec<_> = mesh.surfaces.iter().map(exact_surface).collect();
    faces::stray(&mesh.points, &mesh.triangles, &mesh.faces, &surfaces)
}

/// For each exact face, how far the exact skin is at most from the triangles made for it, up to its edges and with them. The mesh has
/// to come with its edges.
pub fn skin_stray(mesh: &replicad::Mesh) -> Vec<FaceStray> {
    let surfaces: Vec<_> = mesh.surfaces.iter().map(exact_surface).collect();
    let sides = mesh.sides.iter().map(|side| faces::Side { face: side.face, ends: [side.a, side.b], controls: &side.controls, tolerance: side.tolerance });
    let (points, triangles, faces) = (&mesh.points[..], &mesh.triangles[..], &mesh.faces[..]);
    faces::skin(&faces::Skin { points, triangles, faces, surfaces: &surfaces, sides: sides.collect() })
}


/// Between which two numbers the volume of the exact part lies, in cubic millimetres, or None when that is not known. The part has to
/// be one closed solid, meshed with its edges (D521).
pub fn exact_volume(mesh: &replicad::Mesh) -> Option<[f64; 2]> {
    faces::volume(&mesh.points, &mesh.triangles, &mesh.faces, &skin_stray(mesh))
}

fn exact_surface(surface: &replicad::ExactSurface) -> Option<faces::find::Surface> {
    use faces::find::Surface;
    Some(match *surface {
        replicad::ExactSurface::Plane { at, along } => Surface::Plane { at, along },
        replicad::ExactSurface::Cylinder { at, along, radius } => Surface::Cylinder { at, along, radius },
        replicad::ExactSurface::Cone { at, along, radius, growth } => Surface::Cone { at, along, radius, growth },
        replicad::ExactSurface::Ball { at, radius } => Surface::Ball { at, radius },
        replicad::ExactSurface::Torus { at, along, ring, tube } => Surface::Torus { at, along, ring, tube },
        replicad::ExactSurface::Free => return None,
    })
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

/// How the script side begins a line that is a warning.
const WARNING: &str = "Warning: ";

/// Most pieces that compounds are taken apart into. Each is drawn by itself.
const MOST_PIECES: usize = 2_000;

/// What to make triangles for. A compound is taken apart if any of its pieces is in the model again, so that eight springs
/// in one part need the triangles of one.
fn pieces(parts: Vec<replicad::Part>) -> Vec<(Vec<replicad::Piece>, Stuff)> {
    let mut uses: HashMap<[u8; 16], usize> = HashMap::new();
    let mut total = 0;
    for piece in parts.iter().flat_map(|part| &part.pieces) {
        *uses.entry(piece.name).or_default() += 1;
        total += 1;
    }
    let repeats = |piece: &replicad::Piece| total <= MOST_PIECES && uses.get(&piece.name).is_some_and(|uses| *uses > 1);
    parts
        .into_iter()
        .map(|part| {
            let stuff = Stuff::of(&part);
            let pieces = if part.pieces.iter().any(repeats) { part.pieces } else { vec![part.whole] };
            (pieces, stuff)
        })
        .collect()
}

/// How a part looks and what it is made of.
struct Stuff {
    color: Option<[f32; 4]>,
    finish: Finish,
    made_of: Option<MadeOf>,
}

impl Stuff {
    /// A part that says what it is made of and gives no colour looks like that material.
    fn of(part: &replicad::Part) -> Self {
        let row = materials::material(&part.material);
        let bare = row.filter(|_| part.color.is_none());
        let name = Some(part.material.as_str()).filter(|name| !name.is_empty());
        Self {
            color: part.color.map(|color| color.map(|channel| channel as f32)).or(bare.map(|row| row.look.shown())),
            finish: part.finish.map_or_else(
                || Finish::of(bare),
                |[metalness, roughness]| Finish { metalness: metalness as f32, roughness: roughness as f32, texture: None },
            ),
            made_of: MadeOf::new(row, name, part.density),
        }
    }
}

/// A name that the table does not have, unless the part gives a density itself.
fn unknown_materials(parts: &[replicad::Part]) -> Vec<String> {
    let mut names: Vec<_> = parts
        .iter()
        .filter(|part| !part.material.is_empty() && part.density.is_none() && materials::material(&part.material).is_none())
        .map(|part| part.material.as_str())
        .collect();
    names.sort_unstable();
    names.dedup();
    let about = |name| format!("There is no material \"{name}\". workshop/materials.ts has their names");
    names.into_iter().map(about).collect()
}

/// What a script says with `console.warn` is for whoever wrote it, and the rest it writes is not.
fn told(echoes: Vec<String>) -> (Vec<String>, Vec<String>) {
    let (warnings, echoes): (Vec<_>, Vec<_>) = echoes.into_iter().partition(|line| line.starts_with(WARNING));
    (warnings.into_iter().map(|line| line[WARNING.len()..].to_owned()).collect(), echoes)
}

fn placed_at(piece: &replicad::Piece) -> Matrix {
    let [x, y, z] = piece.placed;
    Matrix([x, y, z, [0.0, 0.0, 0.0, 1.0]])
}

/// The values set by hand as JSON, and which of those were left out.
fn given(input: &Input<'_>) -> (String, Vec<String>) {
    let (mut values, mut warnings) = (Vec::new(), Vec::new());
    for entry in input.overrides {
        match source::json(&entry.literal) {
            Some(value) => values.push(format!("{:?}:{value}", entry.name)),
            None => warnings.push(format!("{} has a value that is not a plain literal", entry.name)),
        }
    }
    (format!("{{{}}}", values.join(",")), warnings)
}

impl Replicad {
    fn run(&self, input: &Input<'_>, stop: &Stop) -> Result<(replicad::Model, Vec<String>), EngineError> {
        self.start(input, |program, values| self.engine.run(&program, values, &|| stop.check().is_err()))
    }

    /// Runs the model with the person's values, and says which of those were left out.
    fn start<T>(
        &self,
        input: &Input<'_>,
        run: impl FnOnce(Program, &str) -> Result<T, Error>,
    ) -> Result<(T, Vec<String>), EngineError> {
        let read = |path: &str| Some(std::str::from_utf8(&input.files.read(path)?).ok()?.to_owned());
        let program = Program::load(input.path, &read).map_err(|error| placed(error, input, &read))?;
        let (values, warnings) = given(input);
        let made = run(program, &values);
        Ok((made.map_err(|error| placed(error, input, &read))?, warnings))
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
        replicad::defaults(text).unwrap_or_default().into_iter().filter_map(parameter).collect()
    }

    fn controls(&self, input: &Input<'_>) -> Result<Vec<Parameter>, EngineError> {
        let values = replicad::defaults(&input.text()?)
            .ok_or_else(|| EngineError::Geometry { reason: "The script cannot be read".to_owned() })?;
        Ok(values.into_iter().filter_map(parameter).collect())
    }

    fn plan(&self, input: &Input<'_>, stop: &Stop) -> Result<Plan, EngineError> {
        let ((mut model, sheets), mut warnings) = self.start(input, |program, values| {
            let model = self.engine.run(&program, values, &|| stop.check().is_err())?;
            let (engine, values) = (Arc::clone(&self.engine), values.to_owned());
            let may_be_flat = program.may_be_flat();
            let sheets = move || Arc::new(Sheets { engine, program, values, sides: OnceLock::new() });
            Ok((model, may_be_flat.then(sheets)))
        })?;
        let (said, echoes) = told(std::mem::take(&mut model.echoes));
        warnings.extend(said);
        warnings.extend(unknown_materials(&model.parts));
        let fineness = self.fineness(&model)?;
        let title = model.parts.first().map(|part| part.title.clone()).unwrap_or_default();
        let names = names(&model.parts);
        let mut parts = Vec::new();
        for (index, ((pieces, Stuff { color, finish, made_of }), name)) in pieces(model.parts).into_iter().zip(names).enumerate() {
            let mut sheet = sheets.clone().map(|sheets| (sheets, index));
            parts.extend(pieces.into_iter().map(|piece| {
                let mut hasher = KeyHasher::new(IDENTITY);
                hasher.write(&piece.name);
                hasher.write_u64(fineness.stray.to_bits());
                Part {
                    name: name.clone(),
                    transform: placed_at(&piece),
                    recipe: Arc::new(Solid {
                        key: hasher.key(),
                        shape: Arc::new(piece.shape),
                        name: piece.name,
                        fineness,
                        engine: Arc::clone(&self.engine),
                        sheet: sheet.take(),
                    }),
                    color,
                    finish,
                    mode: DisplayMode::Solid,
                    made_of: made_of.clone(),
                    span: None,
                }
            }));
        }
        Ok(Plan { parts, title, warnings, echoes, ..Plan::default() })
    }

    fn ask(&self, input: &Input<'_>, about: &str, stop: &Stop) -> Result<Vec<String>, EngineError> {
        let read = |path: &str| Some(std::str::from_utf8(&input.files.read(path)?).ok()?.to_owned());
        let failed = |error| placed(error, input, &read);
        let program = Program::question(input.path, about, &read).map_err(failed)?;
        let (values, mut lines) = given(input);
        let (answer, printed) = self.engine.ask(&program, &values, &|| stop.check().is_err()).map_err(failed)?;
        lines.extend(printed);
        // It is text in JSON, because only plain letters come through whole.
        lines.extend(serde_json::from_str::<String>(&answer).ok());
        Ok(lines)
    }

    fn export(&self, input: &Input<'_>, format: ExportFormat, stop: &Stop) -> Result<Vec<u8>, EngineError> {
        if format == ExportFormat::Dxf {
            let flat = |program: Program, values: &str| self.engine.flat(&program, values, &|| stop.check().is_err());
            return self.start(input, flat).map(|(file, _)| file.into_bytes());
        }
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
            ExportFormat::Dxf => return Err(no_flat_pattern()),
            ExportFormat::Usdz | ExportFormat::Mjcf => {
                return Err(EngineError::Internal { reason: "It is written from the plan".to_owned() });
            }
        })
    }

    fn measure(&self, input: &Input<'_>, depth: Depth, stop: &Stop) -> Result<Measured, EngineError> {
        let quick = || {
            let plan = input.planner.plan_within(input.path, input.overrides, input.files, stop)?;
            let name = |name: Option<&str>| {
                let title = name.map_or(plan.title.as_str(), |name| name.trim_start_matches("/Model/"));
                // A script makes a shape over many lines, so there is no one line to point at.
                Place { name: if title.is_empty() { "Part" } else { title }.to_owned(), line: 1, span: None }
            };
            contact::measured(&plan, &input.planner.contacts, Together::Joined, depth, name, stop)
        };
        if depth == Depth::Quick {
            return quick();
        }
        let (model, _) = self.run(input, stop)?;
        let mut measured = Measured::default();
        let (mut triangles, mut loose) = (0, Vec::new());
        let mut meshes: HashMap<[u8; 16], Mesh> = HashMap::new();
        for part in &model.parts {
            let name = title(part, "Part");
            // A script makes a shape over many lines, so there is no one line to point at.
            let place = Place { name, line: 1, span: None };
            let origin = &part.whole;
            let mesh = match meshes.entry(origin.name) {
                Entry::Occupied(known) => known.into_mut(),
                Entry::Vacant(new) => new.insert(mesh(&self.engine, &[&origin.shape], CHECKED, stop)?.welded(CONTACT)),
            };
            if mesh.is_empty() {
                measured.empty.push(place);
                continue;
            }
            triangles += mesh.tris.len();
            let to = placed_at(origin);
            let points = mesh.verts.iter().map(|point| to.apply(*point)).collect();
            loose.push(LoosePart { place, points, tris: Some(mesh.tris.clone()) });
        }
        if triangles > MAXIMUM_TRIANGLES {
            return quick();
        }
        let shapes: Vec<_> = model.parts.iter().map(|part| &part.shape).collect();
        let Mesh { verts, tris } = mesh(&self.engine, &shapes, CHECKED, stop)?.welded(CONTACT);
        Ok(measured.fused(loose, &Surface { verts, tris }, depth))
    }

    fn trim(&self, bytes: usize) {
        self.engine.trim(self.engine.allow(bytes));
    }

    fn clear(&self) {
        self.engine.trim(0);
    }
}

/// The flat patterns of one plan's parts. They are measured when the first is asked for.
struct Sheets {
    engine: Arc<replicad::Engine>,
    program: Program,
    values: String,
    sides: OnceLock<Vec<Option<[f64; 3]>>>,
}

impl Sheets {
    fn sides(&self, part: usize, stop: &Stop) -> Result<Option<[f64; 3]>, EngineError> {
        if self.sides.get().is_none() {
            let sides = self.engine.sides(&self.program, &self.values, &|| stop.check().is_err()).map_err(failed)?;
            // A pattern that was stopped halfway looks like one that is not there.
            stop.check()?;
            let _ = self.sides.set(sides);
        }
        Ok(self.sides.get().and_then(|sides| *sides.get(part)?))
    }
}

/// One finished shape, waiting for its triangles.
struct Solid {
    key: ShapeKey,
    shape: Arc<replicad::Shape>,
    name: [u8; 16],
    fineness: Fineness,
    engine: Arc<replicad::Engine>,
    /// Where to ask for its flat pattern, and as which part.
    sheet: Option<(Arc<Sheets>, usize)>,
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

    fn sheet(&self, stop: &Stop) -> Result<Option<[f64; 3]>, EngineError> {
        self.sheet.as_ref().map_or(Ok(None), |(sheets, part)| sheets.sides(*part, stop))
    }

    fn looked(&self) -> Option<Arc<dyn Looked>> {
        let mut hasher = KeyHasher::new(IDENTITY);
        hasher.write(&self.name);
        Some(Arc::new(Exact { key: hasher.key(), shape: Arc::clone(&self.shape), engine: Arc::clone(&self.engine) }))
    }
}

/// A shape for a check. Its triangles are as fine as the check wants them, whatever the size of the model.
struct Exact {
    key: ShapeKey,
    shape: Arc<replicad::Shape>,
    engine: Arc<replicad::Engine>,
}

impl Looked for Exact {
    fn key(&self) -> ShapeKey {
        self.key
    }

    fn faces(&self, close: Closeness, stop: &Stop) -> Result<Faces, EngineError> {
        let fineness = match close {
            Closeness::Near => CHECKED,
            Closeness::Sure => SURELY,
        };
        let asked = || stop.check().is_err();
        let made = self.engine.mesh(&[&self.shape], fineness.stray, fineness.turn, &asked).map_err(failed)?;
        // A nanometre is for rounding.
        let stray = (fineness.stray * 1e6) as u64 + 1;
        let is_flat = |face: &u32| matches!(made.surfaces.get(*face as usize), Some(replicad::ExactSurface::Plane { .. }));
        let strays = made.faces.iter().map(|face| if is_flat(face) { 1 } else { stray }).collect();
        Ok(Faces { mesh: Mesh { verts: made.points, tris: made.triangles }, strays, errors: Vec::new() })
    }
}
