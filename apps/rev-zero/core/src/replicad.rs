//! TypeScript, through Replicad and OpenCascade.
//!
//! A Replicad script asks questions about its shapes while it runs, so planning makes geometry. What
//! one run made is kept by name for the next, and only the triangles are left to `build`.

use std::collections::HashMap;
use std::collections::hash_map::Entry;
use std::hash::Hasher as _;
use std::sync::Arc;

use openrscad_geom::Mesh;
use rev_zero_replicad::{self as replicad, Error, Program};

use crate::engine::{EngineError, ExportFormat, Finish};
use crate::inspect::{self, CONTACT, Measured, MeasuredPart, Place, Surface};
use crate::kernel::{
    Identity, Input, Kernel, KeyHasher, Part, Plan, Recipe, Region, Shape, ShapeKey, Stop, no_exact_surfaces,
    no_flat_pattern,
};
use crate::materials::{self, MadeOf};
use crate::matrix::Matrix;
use crate::parts::DisplayMode;
use crate::reads::Files as _;
use crate::second::Volume;
use crate::source::{self, Parameter};

const IDENTITY: Identity = Identity { id: "replicad", version: "OpenCascade 8.0.2" };

/// How closely triangles follow the true surface.
#[derive(Clone, Copy)]
pub(crate) struct Fineness {
    /// How far a triangle may stray from it, in millimetres.
    pub stray: f64,
    /// How far neighbouring triangles may turn, in radians. Less than the crease of `mesh`, so a
    /// round surface looks round.
    pub turn: f64,
}

/// For the checks, which measure sizes and contacts and have a budget of triangles.
pub(crate) const CHECKED: Fineness = Fineness { stray: 0.1, turn: 0.3 };
/// A file strays no further than this, however large the model.
pub(crate) const EXPORTED: f64 = 0.02;

/// Tau's `high` quality (`occtTessellationPresets` in `packages/core/occt`) for a whole model of this
/// diagonal. The distance goes in steps, a fifth finer than Tau's at most, so that a part keeps its
/// triangles while another one changes the size of the model a little.
pub(crate) fn high(size: f64) -> Fineness {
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
pub(crate) fn parameter(value: replicad::Value) -> Option<Parameter> {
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
pub(crate) fn names(mut titles: Vec<String>) -> Vec<Option<Arc<str>>> {
    if titles.len() < 2 {
        return vec![None; titles.len()];
    }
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
            let stuff = Stuff::of(&Said::from(&part));
            let pieces = if part.pieces.iter().any(repeats) { part.pieces } else { vec![part.whole] };
            (pieces, stuff)
        })
        .collect()
}

/// How a part looks and what it is made of.
#[derive(Clone)]
pub(crate) struct Stuff {
    pub color: Option<[f32; 4]>,
    pub finish: Finish,
    pub made_of: Option<MadeOf>,
}

/// What a script says about a part beside its shape.
pub(crate) struct Said<'a> {
    pub color: Option<[f64; 4]>,
    pub finish: Option<[f64; 2]>,
    /// Empty when it names none.
    pub material: &'a str,
    /// kg/m³.
    pub density: Option<f64>,
}

impl<'a> From<&'a replicad::Part> for Said<'a> {
    fn from(part: &'a replicad::Part) -> Self {
        Self { color: part.color, finish: part.finish, material: &part.material, density: part.density }
    }
}

impl Stuff {
    /// A part that says what it is made of and gives no colour looks like that material.
    pub fn of(part: &Said<'_>) -> Self {
        let row = materials::material(part.material);
        let bare = row.filter(|_| part.color.is_none());
        let name = Some(part.material).filter(|name| !name.is_empty());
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
pub(crate) fn unknown_materials<'a>(parts: impl Iterator<Item = Said<'a>>) -> Vec<String> {
    let mut names: Vec<_> = parts
        .filter(|part| !part.material.is_empty() && part.density.is_none() && materials::material(part.material).is_none())
        .map(|part| part.material)
        .collect();
    names.sort_unstable();
    names.dedup();
    let about = |name| format!("There is no material \"{name}\". workshop/materials.ts has their names");
    names.into_iter().map(about).collect()
}

/// What a script says with `console.warn` is for whoever wrote it, and the rest it writes is not.
pub(crate) fn told(echoes: Vec<String>) -> (Vec<String>, Vec<String>) {
    let (warnings, echoes): (Vec<_>, Vec<_>) = echoes.into_iter().partition(|line| line.starts_with(WARNING));
    (warnings.into_iter().map(|line| line[WARNING.len()..].to_owned()).collect(), echoes)
}

fn placed_at(piece: &replicad::Piece) -> Matrix {
    let [x, y, z] = piece.placed;
    Matrix([x, y, z, [0.0, 0.0, 0.0, 1.0]])
}

/// Runs the model with the person's values, and says which of those were left out.
pub(crate) fn start<T>(
    input: &Input<'_>,
    run: impl FnOnce(&Program, &str) -> Result<T, Error>,
) -> Result<(T, Vec<String>), EngineError> {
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
    let made = run(&program, &format!("{{{}}}", values.join(",")));
    Ok((made.map_err(|error| placed(error, input, &read))?, warnings))
}

/// The controls of a script, which do not depend on the kernel that builds it.
pub(crate) fn controls(input: &Input<'_>) -> Result<Vec<Parameter>, EngineError> {
    let values = replicad::defaults(&input.text()?)
        .ok_or_else(|| EngineError::Geometry { reason: "The script cannot be read".to_owned() })?;
    Ok(values.into_iter().filter_map(parameter).collect())
}

impl Replicad {
    fn run(&self, input: &Input<'_>, stop: &Stop) -> Result<(replicad::Model, Vec<String>), EngineError> {
        start(input, |program, values| self.engine.run(program, values, &|| stop.check().is_err()))
    }

    /// The volume of each part, by its exact solids.
    pub fn volumes(&self, input: &Input<'_>, stop: &Stop) -> Result<Vec<Volume>, EngineError> {
        let measure = |part: &replicad::Part| {
            stop.check()?;
            // With 1e-3 it is still 0.03% off on a lamp shade, and with 1e-7 it says the same as with this one.
            let (volume, _) = self.engine.volume(&part.shape, 1e-5).map_err(failed)?;
            Ok(Volume { title: title(part, "Part"), volume })
        };
        self.run(input, stop)?.0.parts.iter().map(measure).collect()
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
        controls(input)
    }

    fn plan(&self, input: &Input<'_>, stop: &Stop) -> Result<Plan, EngineError> {
        let (mut model, mut warnings) = self.run(input, stop)?;
        let (said, echoes) = told(std::mem::take(&mut model.echoes));
        warnings.extend(said);
        warnings.extend(unknown_materials(model.parts.iter().map(Said::from)));
        let fineness = self.fineness(&model)?;
        let names = names(model.parts.iter().map(|part| title(part, "Part")).collect());
        let mut parts = Vec::new();
        for ((pieces, Stuff { color, finish, made_of }), name) in pieces(model.parts).into_iter().zip(names) {
            parts.extend(pieces.into_iter().map(|piece| {
                let mut hasher = KeyHasher::new(IDENTITY);
                hasher.write(&piece.name);
                hasher.write_u64(fineness.stray.to_bits());
                Part {
                    name: name.clone(),
                    transform: placed_at(&piece),
                    recipe: Arc::new(Solid {
                        key: hasher.key(),
                        shape: piece.shape,
                        fineness,
                        engine: Arc::clone(&self.engine),
                    }),
                    color,
                    finish,
                    mode: DisplayMode::Solid,
                    made_of: made_of.clone(),
                    span: None,
                }
            }));
        }
        Ok(Plan { parts, warnings, echoes, ..Plan::default() })
    }

    fn export(&self, input: &Input<'_>, format: ExportFormat, stop: &Stop) -> Result<Vec<u8>, EngineError> {
        if format == ExportFormat::Dxf {
            let flat = |program: &Program, values: &str| self.engine.flat(program, values, &|| stop.check().is_err());
            return start(input, flat).map(|(file, _)| file.into_bytes());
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
            ExportFormat::Usdz => return Err(EngineError::Internal { reason: "USDZ is packaged from the plan".to_owned() }),
        })
    }

    fn measure(&self, input: &Input<'_>, most: usize, stop: &Stop) -> Result<Measured, EngineError> {
        let (model, _) = self.run(input, stop)?;
        let mut measured = Measured::default();
        let mut triangles = 0;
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
            measured.parts.push(MeasuredPart { place, points, own: None, tris: Some(mesh.tris.clone()) });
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
