//! TypeScript, through Replicad and OpenCascade.
//!
//! A Replicad script asks questions about its shapes while it runs, so planning makes geometry. What
//! one run made is kept by name for the next, and only the triangles are left to `build`.

use std::collections::{HashMap, HashSet};
use std::collections::hash_map::Entry;
use std::hash::Hasher as _;
use std::sync::{Arc, OnceLock};
use std::time::Instant;

use openrscad_geom::Mesh;
use rev_zero_analysis as analysis;
use rev_zero_replicad::{self as replicad, Program, Why};

use crate::engine::{EngineError, ExportFormat, Finish};
use crate::claims::exactly::Skin;
use crate::common::{Common, Shared};
use crate::contact::{Closeness, Faces, Looked};
use crate::faces;
use crate::facts::{Made, Measures};
use crate::inspect::{self, CONTACT, Depth, LoosePart, MAXIMUM_TRIANGLES, Measured, Place, Surface, wound};
use crate::kernel_times::StepTime;
use crate::kernel_trial::{Timed, kind_of_call, timed_run};
use crate::laned::{Laned, Slid, Surfaces};
use crate::kernel::{
    ExactShape, Identity, Input, Kernel, KeyHasher, Part, Plan, Recipe, Region, Shape, ShapeKey, Stop, no_exact_surfaces,
    no_flat_pattern,
};
use crate::materials::{self, MadeOf};
use crate::matrix::Matrix;
use crate::parts::DisplayMode;
use crate::reads::Files as _;
use crate::scripted::{self, Maker, failed};
use crate::second::Volume;
use crate::source::Parameter;
use crate::values::{ModelFacts, RuleNow};
use crate::ways::unknown_way;
use crate::protocol::{FaceStray, PartWay, SURE};

const IDENTITY: Identity = Identity { id: "replicad", version: "OpenCascade 8.0.2, mended 3" };

/// How closely triangles follow the true surface.
#[derive(Clone, Copy)]
pub(crate) struct Fineness {
    /// How far a triangle may stray from it, in millimetres.
    pub stray: f64,
    /// How far neighbouring triangles may turn, in radians. Less than the crease of `mesh`, so a
    /// round surface looks round.
    pub turn: f64,
}

/// The steps that scripts made are kept once for the whole app. A step is named by all that it was made from, so the
/// scene on screen and the check beside it use the same ones, whatever project they are of.
static ENGINE: Common<Laned> = Common::new();

/// For the checks, which measure sizes and contacts and have a budget of triangles.
pub(crate) const CHECKED: Fineness = Fineness { stray: 0.1, turn: 0.3 };
/// For parts whose rough triangles are too near to say whether they touch.
const SURELY: Fineness = Fineness { stray: SURE as f64 / 1e6, turn: 0.3 };
/// A file strays no further than this, however large the model.
pub(crate) const EXPORTED: f64 = 0.02;

/// Tau's `high` quality (`occtTessellationPresets` in `packages/core/occt`) for a whole model of this
/// diagonal. The distance goes in steps, a fifth finer than Tau's at most, so that a part keeps its
/// triangles while another one changes the size of the model a little.
pub(crate) fn high(size: f64) -> Fineness {
    let stray = (size / 8_000.0).clamp(0.001, 50.0);
    Fineness { stray: ((stray.log2() * 4.0).floor() / 4.0).exp2(), turn: 12_f64.to_radians() }
}

/// How the surface of a part moves with a slider, for the questions about its strength. The reasons are for a reader.
pub fn surface_moves(moves: replicad::Moves) -> analysis::Moves {
    let side = |side: Result<replicad::Speeds, Why>| match side {
        Ok(replicad::Speeds { speed, holds }) => Ok(analysis::Speeds { speed, holds }),
        Err(why) => Err(match why {
            Why::Faces => "the part gets other faces as soon as this changes",
            Why::Fails => "the model does not build beside this value",
            Why::End => "the slider ends here",
            Why::Jumps => "the part jumps when this changes",
            Why::Counts => "this counts something, and there is nothing between one number and the next",
            Why::Volume => "how the surface moves could not be measured",
        }
        .to_owned()),
    };
    analysis::Moves { below: side(moves.below), above: side(moves.above) }
}

pub(crate) struct Replicad {
    engine: Shared<Laned>,
}

impl Default for Replicad {
    fn default() -> Self {
        Self { engine: Shared::join(&ENGINE) }
    }
}

/// For checks: a call that never ends, asked like any other. Returns what whoever asks is told.
pub fn stalled_call(name: &str) -> String {
    match Replicad::default().engine.stall(name, &Stop::default()) {
        Ok(()) => "It ended".to_owned(),
        Err(error) => failed(error).to_string(),
    }
}

fn mesh(
    engine: &Laned,
    shapes: &[&replicad::Shape],
    fineness: Fineness,
    stop: &Stop,
) -> Result<Mesh, EngineError> {
    let mesh = engine.mesh(shapes, fineness.stray, fineness.turn, false, stop).map_err(failed)?;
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
    faces::volume(&faces::known(&mesh.points, &mesh.triangles, &mesh.faces, &skin_stray(mesh))?)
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
    pub made: Option<PartWay>,
}

/// What a script says about a part beside its shape.
pub(crate) struct Said<'a> {
    pub color: Option<[f64; 4]>,
    pub finish: Option<[f64; 2]>,
    /// Empty when it names none.
    pub material: &'a str,
    /// A word of [`PartWay`]. Empty when it says none.
    pub made: &'a str,
    /// kg/m³.
    pub density: Option<f64>,
}

impl<'a> From<&'a replicad::Part> for Said<'a> {
    fn from(part: &'a replicad::Part) -> Self {
        Self { color: part.color, finish: part.finish, material: &part.material, made: &part.made, density: part.density }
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
            made: PartWay::named(part.made),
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

/// A way of making that nobody knows.
pub(crate) fn unknown_ways<'a>(parts: impl Iterator<Item = Said<'a>>) -> Vec<String> {
    let mut words: Vec<_> = parts.map(|part| part.made).filter(|word| !word.is_empty() && PartWay::named(word).is_none()).collect();
    words.sort_unstable();
    words.dedup();
    words.into_iter().map(unknown_way).collect()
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

impl Replicad {
    /// One that shares nothing with the others of the app.
    pub fn alone() -> Self {
        Self { engine: Shared::holding(Laned::alone()) }
    }

    /// Builds the model as [`Kernel::plan`] and its recipes do, and says what took how long. Only shapes that are not in
    /// `seen` get triangles, as with a build after another.
    pub fn timed(&self, input: &Input<'_>, seen: &mut HashSet<[u8; 16]>, stop: &Stop) -> Result<Timed, EngineError> {
        // Only so that what was done before is not counted here.
        let _ = self.engine.spent();
        let (model, mut timed) = timed_run(input, stop, &|program, values| self.engine.run(program, values, stop), &|model| self.made(model, stop))?;
        timed.parts = model.parts.len();
        self.steps(&mut timed)?;
        let began = Instant::now();
        let fineness = self.fineness(&model, stop)?;
        timed.size = began.elapsed();
        let began = Instant::now();
        for part in &model.parts {
            let volume = self.engine.volume(&part.shape, 1e-5, stop).map_err(failed)?;
            timed.volumes.push(Volume { title: title(part, "Part"), volume });
        }
        timed.volume = began.elapsed();
        for (pieces, _) in pieces(model.parts) {
            for piece in pieces {
                if seen.insert(piece.name) {
                    let began = Instant::now();
                    let made = mesh(&self.engine, &[&piece.shape], fineness, stop)?;
                    timed.meshed(made.tris.len(), began.elapsed());
                }
            }
        }
        Ok(timed)
    }

    /// Adds the steps since the last look, also those of a model that came to nothing.
    pub fn steps(&self, timed: &mut Timed) -> Result<(), EngineError> {
        for step in self.engine.spent().map_err(failed)? {
            let time = StepTime { asked: step.asked, made: step.made, took: step.took, longest: step.longest };
            timed.put(&step.name, kind_of_call(&step.name), time);
        }
        Ok(())
    }

    /// The model's surfaces, for [`Self::moves`].
    pub fn surfaces(&self, input: &Input<'_>, stop: &Stop) -> Result<Arc<Surfaces>, EngineError> {
        let finer = |size| {
            let Fineness { stray, turn } = high(size);
            (stray, turn)
        };
        scripted::settled(input, |program, values| self.engine.surfaces(program, values, finer, stop))
    }

    pub fn moves(&self, of: &Arc<Surfaces>, slid: Slid, stop: &Stop) -> Result<(Vec<analysis::Moves>, u32), EngineError> {
        let (moves, builds) = self.engine.moves(of, slid, stop).map_err(failed)?;
        Ok((moves.into_iter().map(surface_moves).collect(), builds))
    }

    fn run(&self, input: &Input<'_>, stop: &Stop) -> Result<(replicad::Model, Vec<String>), EngineError> {
        self.built(input, stop).map(|((model, _), warnings)| (model, warnings))
    }

    /// The model with where to ask for its flat patterns, if it may have any. Its wishes can take several builds, and the
    /// patterns are those of the one that is kept.
    fn built(&self, input: &Input<'_>, stop: &Stop) -> Result<(Built, Vec<String>), EngineError> {
        let build = |program: &Program, values: &str| {
            let model = self.engine.run(program, values, stop)?;
            let sheets = || Sheets { engine: self.engine.clone(), program: program.clone(), values: values.to_owned(), sides: OnceLock::new() };
            Ok((model, program.may_be_flat().then(|| Arc::new(sheets()))))
        };
        scripted::run(input, stop, &Maker { build: &build, measure: &|(model, _): &Built| self.made(model, stop) })
    }

    /// Measured on the triangles that are drawn, as the weight of a part is, so that both say the same.
    fn made(&self, model: &replicad::Model, stop: &Stop) -> Result<Made, EngineError> {
        let fineness = self.fineness(model, stop)?;
        let mut parts = Vec::new();
        for part in &model.parts {
            let mesh = mesh(&self.engine, &[&part.shape], fineness, stop)?;
            let made_of = Stuff::of(&Said::from(part)).made_of;
            parts.push((title(part, "Part"), Measures::of(&mesh, made_of.map(|made_of| made_of.density))));
        }
        Ok(Made { parts })
    }

    /// The volume of each part, by its exact solids, with the sizes that the model's wishes led to when it was built last.
    pub fn volumes(&self, input: &Input<'_>, stop: &Stop) -> Result<Vec<Volume>, EngineError> {
        let model = scripted::settled(input, |program, values| self.engine.run(program, values, stop))?;
        let measure = |part: &replicad::Part| {
            stop.check()?;
            // With 1e-3 it is still 0.03% off on a lamp shade, and with 1e-7 it says the same as with this one.
            let volume = self.engine.volume(&part.shape, 1e-5, stop).map_err(failed)?;
            Ok(Volume { title: title(part, "Part"), volume })
        };
        model.parts.iter().map(measure).collect()
    }

    /// For all the parts together, as Tau has it.
    fn fineness(&self, model: &replicad::Model, stop: &Stop) -> Result<Fineness, EngineError> {
        let shapes: Vec<_> = model.parts.iter().map(|part| &part.shape).collect();
        self.engine.size(&shapes, stop).map(high).map_err(failed)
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
        scripted::parameters(text)
    }

    fn facts(&self, input: &Input<'_>) -> Result<ModelFacts, EngineError> {
        scripted::facts(input)
    }

    fn rules(&self, input: &Input<'_>) -> Result<Vec<RuleNow>, EngineError> {
        scripted::rules(input)
    }

    fn controls(&self, input: &Input<'_>) -> Result<Vec<Parameter>, EngineError> {
        scripted::controls(input)
    }

    fn plan(&self, input: &Input<'_>, stop: &Stop) -> Result<Plan, EngineError> {
        let ((mut model, sheets), mut warnings) = self.built(input, stop)?;
        let (said, echoes) = told(std::mem::take(&mut model.echoes));
        warnings.extend(said);
        warnings.extend(unknown_materials(model.parts.iter().map(Said::from)));
        warnings.extend(unknown_ways(model.parts.iter().map(Said::from)));
        let fineness = self.fineness(&model, stop)?;
        let title = model.parts.first().map(|part| part.title.clone()).unwrap_or_default();
        let names = names(model.parts.iter().map(|part| self::title(part, "Part")).collect());
        let mut parts = Vec::new();
        for (index, ((pieces, Stuff { color, finish, made_of, made }), name)) in pieces(model.parts).into_iter().zip(names).enumerate() {
            let mut sheet = sheets.clone().map(|sheets| (sheets, index));
            parts.extend(pieces.into_iter().map(|piece| {
                let mut hasher = KeyHasher::new(IDENTITY);
                hasher.write(&piece.name);
                hasher.write_u64(fineness.stray.to_bits());
                Part {
                    name: name.clone(),
                    within: None,
                    transform: placed_at(&piece),
                    recipe: Arc::new(Solid {
                        key: hasher.key(),
                        shape: Arc::new(piece.shape),
                        name: piece.name,
                        fineness,
                        engine: self.engine.clone(),
                        sheet: sheet.take(),
                    }),
                    color,
                    finish,
                    mode: DisplayMode::Solid,
                    made_of: made_of.clone(),
                    made,
                    given: None,
                    span: None,
                }
            }));
        }
        Ok(Plan { parts, title, warnings, echoes, ..Plan::default() })
    }

    fn ask(&self, input: &Input<'_>, about: &str, stop: &Stop) -> Result<Vec<String>, EngineError> {
        let read = |path: &str| Some(std::str::from_utf8(&input.files.read(path)?).ok()?.to_owned());
        let failed = |error| scripted::placed(error, input, &read);
        let program = Program::question(input.path, about, &read).map_err(failed)?;
        let (values, mut lines) = scripted::values_of(input, about)?;
        let (answer, printed) = self.engine.ask(&program, &values, stop).map_err(failed)?;
        lines.extend(printed);
        // It is text in JSON, because only plain letters come through whole.
        lines.extend(serde_json::from_str::<String>(&answer).ok());
        Ok(lines)
    }

    fn export(&self, input: &Input<'_>, format: ExportFormat, stop: &Stop) -> Result<Vec<u8>, EngineError> {
        if format == ExportFormat::Dxf {
            let flat = |program: &Program, values: &str| self.engine.flat(program, values, stop);
            if scripted::has_measure(input)? {
                // What its wishes lead to is only known once it was built.
                self.run(input, stop)?;
            }
            return scripted::settled(input, flat).map(String::into_bytes);
        }
        let (model, _) = self.run(input, stop)?;
        if format == ExportFormat::Step && !model.parts.is_empty() {
            let file = self.engine.step(&model.parts, stop).map_err(failed)?;
            return Ok(file.into_bytes());
        }
        let shapes: Vec<_> = model.parts.iter().map(|part| &part.shape).collect();
        let high = self.fineness(&model, stop)?;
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

    fn measure(&self, input: &Input<'_>, depth: Depth<'_>, stop: &Stop) -> Result<Measured, EngineError> {
        if depth == Depth::Quick {
            return scripted::quick(input, depth, stop);
        }
        let (model, _) = self.run(input, stop)?;
        let mut measured = Measured::default();
        let (mut triangles, mut loose) = (0, Vec::new());
        let mut meshes: HashMap<[u8; 16], Mesh> = HashMap::new();
        let names = names(model.parts.iter().map(|part| title(part, "Part")).collect());
        for (part, called) in model.parts.iter().zip(names) {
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
            let Stuff { made_of, made, .. } = Stuff::of(&Said::from(part));
            let way = depth.way(called.as_deref(), made, made_of.and_then(|made_of| made_of.id));
            loose.push(LoosePart { place, points, tris: wound(mesh.tris.clone(), &to), is_own: true, way });
        }
        if triangles > MAXIMUM_TRIANGLES {
            return scripted::quick(input, depth, stop);
        }
        let shapes: Vec<_> = model.parts.iter().map(|part| &part.shape).collect();
        let Mesh { verts, tris } = mesh(&self.engine, &shapes, CHECKED, stop)?.welded(CONTACT);
        Ok(measured.fused(loose, &Surface { verts, tris }, depth))
    }

    fn exact(&self, input: &Input<'_>, look: &mut dyn FnMut(&Skin) -> bool, stop: &Stop) -> Result<ExactShape, EngineError> {
        let (model, _) = self.run(input, stop)?;
        let shapes: Vec<_> = model.parts.iter().map(|part| &part.shape).collect();
        let mut is_seen = false;
        // Each eight times as near as the last.
        for finer in [1.0, 8.0, 64.0] {
            let (stray, turn) = (CHECKED.stray / finer, CHECKED.turn / f64::sqrt(finer));
            let mesh = self.engine.mesh(&shapes, stray, turn, true, stop).map_err(failed)?;
            let far = skin_stray(&mesh);
            if far.contains(&FaceStray::FreeForm) {
                return Ok(ExactShape::Unknown("some of its faces are free-form"));
            }
            if mesh.triangles.len() > MAXIMUM_TRIANGLES {
                break;
            }
            let Some(triangles) = faces::known(&mesh.points, &mesh.triangles, &mesh.faces, &far) else { continue };
            is_seen = true;
            // The next mesh has several times as many.
            if look(&Skin { volume: faces::volume(&triangles), triangles }) || mesh.triangles.len() > MAXIMUM_TRIANGLES / 4 {
                break;
            }
        }
        Ok(if is_seen { ExactShape::Seen } else { ExactShape::Unknown("nothing shows how far some of its faces are from their triangles") })
    }

    fn trim(&self, bytes: usize) {
        self.engine.trim(self.engine.allow(bytes));
    }

    fn clear(&self) {
        self.engine.trim(0);
    }
}

/// A model, and where to ask for its flat patterns.
type Built = (replicad::Model, Option<Arc<Sheets>>);

/// The flat patterns of one plan's parts. They are measured when the first is asked for.
struct Sheets {
    engine: Laned,
    program: Program,
    values: String,
    sides: OnceLock<Vec<Option<[f64; 3]>>>,
}

impl Sheets {
    fn sides(&self, part: usize, stop: &Stop) -> Result<Option<[f64; 3]>, EngineError> {
        if self.sides.get().is_none() {
            let sides = self.engine.sides(&self.program, &self.values, stop).map_err(failed)?;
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
    engine: Laned,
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
        Some(Arc::new(Exact { key: hasher.key(), shape: Arc::clone(&self.shape), engine: self.engine.clone() }))
    }
}

/// A shape for a check. Its triangles are as fine as the check wants them, whatever the size of the model.
struct Exact {
    key: ShapeKey,
    shape: Arc<replicad::Shape>,
    engine: Laned,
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
        let made = self.engine.mesh(&[&self.shape], fineness.stray, fineness.turn, false, stop).map_err(failed)?;
        // A nanometre is for rounding.
        let stray = (fineness.stray * 1e6) as u64 + 1;
        let is_flat = |face: &u32| matches!(made.surfaces.get(*face as usize), Some(replicad::ExactSurface::Plane { .. }));
        let strays = made.faces.iter().map(|face| if is_flat(face) { 1 } else { stray }).collect();
        Ok(Faces { mesh: Mesh { verts: made.points, tris: made.triangles }, strays, errors: Vec::new() })
    }
}
