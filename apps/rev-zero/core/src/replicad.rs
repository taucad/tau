//! TypeScript, through Replicad and OpenCascade.
//!
//! A Replicad script asks questions about its shapes while it runs, so planning makes geometry. What
//! one run made is kept by name for the next, and only the triangles are left to `build`.

use std::collections::HashMap;
use std::collections::hash_map::Entry;
use std::hash::{DefaultHasher, Hash as _, Hasher as _};
use std::sync::{Arc, Mutex, PoisonError};

use openrscad_geom::Mesh;
use rev_zero_replicad::{self as replicad, Error, Program};

use crate::engine::{EngineError, ExportFormat, Finish};
use crate::facts::{self, Made, Measures, Sought};
use crate::inspect::{self, CONTACT, Measured, MeasuredPart, Place, Surface};
use crate::kernel::{
    Identity, Input, Kernel, KeyHasher, Part, Plan, Recipe, Region, Shape, ShapeKey, Stop, no_exact_surfaces,
    no_flat_pattern,
};
use crate::materials::{self, MadeOf};
use crate::matrix::Matrix;
use crate::parts::DisplayMode;
use crate::reads::Files as _;
use crate::protocol::units::ModelUnit;
use crate::source::{self, Parameter, ParameterChoice, ParameterControl, ParameterOverride};
use crate::terms;
use crate::values::ModelFacts;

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

/// What came of the last models whose text asks for something to be measured, the newest first. The scene builds and the
/// panel asks, and each has a kernel of its own, so this belongs to neither.
static FOUND: Mutex<Vec<Found>> = Mutex::new(Vec::new());

/// How many are kept: a person goes back and forth between a few values.
const MOST_FOUND: usize = 16;

/// What was found on a finished model, for the text and the values it was built from.
struct Found {
    path: String,
    text: u64,
    values: Vec<ParameterOverride>,
    sought: Vec<Sought>,
    made: Made,
}

fn text_key(text: &str) -> u64 {
    let mut hasher = DefaultHasher::new();
    text.hash(&mut hasher);
    hasher.finish()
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
    let replicad::Value { name, value, above, beside, group, said } = value;
    if said != terms::Said::default() {
        return measured(name, &value, above, group, said);
    }
    let written = format!("// {above}\n{name} = {value}; // {beside}\n");
    let mut found = source::parameters(&written).pop().filter(|found| found.name == name).or_else(|| source::plain(name, &value))?;
    if !group.is_empty() {
        found.group = group;
    }
    Some(found)
}

/// A value with the function round it that says what it is: `width: mm(100, [80, 160])`.
fn measured(name: String, value: &str, above: String, group: String, said: terms::Said) -> Option<Parameter> {
    let mut found = source::plain(name, value)?;
    let (unit, shown) = said.unit.and_then(facts::meant).unzip();
    found.unit = unit;
    found.shown_in = shown.filter(|shown| Some(*shown) != unit);
    found.summary = Some(above).filter(|above| !above.is_empty());
    found.group = group;
    if !said.choices.is_empty() {
        let options = said.choices.into_iter().map(|(literal, label)| ParameterChoice { literal, label }).collect();
        found.control = ParameterControl::Choice { options };
    } else if let Some((min, max)) = said.range.filter(|(min, max)| min.is_finite() && max.is_finite()) {
        let step = said.step.or((unit == Some(ModelUnit::Piece)).then_some(1.0));
        // An eighth of an inch is 3.175 mm, and not the number beside it that a computer finds.
        let whole = |value: f64| (value * 1e6).round() / 1e6;
        found.control = ParameterControl::Slider { min: whole(min), max: whole(max), step };
    }
    Some(found)
}

/// What a script says of itself that cannot be meant. The first that keeps it from running is the reason that it does not.
fn doubts(text: &str) -> Result<Vec<String>, EngineError> {
    let read = replicad::facts(text);
    if let Some(slip) = read.slips.iter().find(|slip| slip.stops) {
        return Err(EngineError::Source { line: source::line_of(text, slip.at), reason: slip.reason.clone() });
    }
    let of = every(text);
    let more = facts::slips(&read.facts, &of);
    let all = read.slips.into_iter().map(|slip| (slip.at, slip.reason)).chain(more);
    Ok(all.map(|(at, reason)| format!("Line {}: {reason}", source::line_of(text, at))).collect())
}

/// What a person can set.
fn parameters(text: &str) -> Vec<Parameter> {
    facts::offered(&said(text), every(text))
}

/// The values as the script takes them.
fn written(values: &[ParameterOverride]) -> String {
    let values = values.iter().filter_map(|it| Some(format!("{:?}:{}", it.name, source::json(&it.literal)?)));
    format!("{{{}}}", values.collect::<Vec<_>>().join(","))
}

/// Everything in `facts`. Most models have none, and this is asked with every step of a drag.
fn said(text: &str) -> Vec<terms::Fact> {
    if text.contains("facts") { replicad::facts(text).facts } else { Vec::new() }
}

/// Every size the script has, also those that give way for a wish.
fn every(text: &str) -> Vec<Parameter> {
    replicad::defaults(text).unwrap_or_default().into_iter().filter_map(parameter).collect()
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

impl Replicad {
    fn run(&self, input: &Input<'_>, stop: &Stop) -> Result<(replicad::Model, Vec<String>), EngineError> {
        let read = |path: &str| Some(std::str::from_utf8(&input.files.read(path)?).ok()?.to_owned());
        let program = Program::load(input.path, &read).map_err(|error| placed(error, input, &read))?;
        let text = input.text()?;
        let mut warnings = doubts(&text)?;
        for entry in input.overrides.iter().filter(|entry| source::json(&entry.literal).is_none()) {
            warnings.push(format!("{} has a value that is not a plain literal", entry.name));
        }
        let run = |values: &[ParameterOverride]| self.engine.run(&program, &written(values), &|| stop.check().is_err());
        let facts = said(&text);
        if facts.is_empty() {
            return Ok((run(input.overrides).map_err(|error| placed(error, input, &read))?, warnings));
        }
        let model = self.wished(input, &text, &facts, stop, &run)?.map_err(|error| placed(error, input, &read))?;
        let part = Self::found(input, &text, |found| facts::without_weight(&facts, &found.made)).flatten();
        warnings.extend(part.map(|part| facts::capital(&facts::no_material(&part))));
        let rules = self.facts(input)?.rules;
        warnings.extend(rules.into_iter().filter(|rule| !rule.holds).map(|rule| format!("A rule of the model's own does not hold: {}", rule.name)));
        Ok((model, warnings))
    }

    /// The flat pattern as a drawing, for the values that the model itself has.
    fn flat(&self, input: &Input<'_>, stop: &Stop) -> Result<String, EngineError> {
        let read = |path: &str| Some(std::str::from_utf8(&input.files.read(path)?).ok()?.to_owned());
        let program = Program::load(input.path, &read).map_err(|error| placed(error, input, &read))?;
        let text = input.text()?;
        let facts = said(&text);
        if facts::has_measure(&facts) {
            // What its wishes lead to is only known once it was built.
            self.run(input, stop)?;
        }
        let (values, ..) = Self::in_force(input, &text, &facts, &every(&text));
        self.engine.flat(&program, &written(&values), &|| stop.check().is_err()).map_err(|error| placed(error, input, &read))
    }

    /// The values with the sizes that gave way for a wish, what came of the wishes, and what was measured last.
    fn in_force(input: &Input<'_>, text: &str, facts: &[terms::Fact], sizes: &[Parameter]) -> (Vec<ParameterOverride>, Vec<Sought>, Option<Made>) {
        let (mut values, mut sought) = facts::solved(facts, sizes, input.overrides);
        let Some((built, made)) = Self::found(input, text, |found| (found.sought.clone(), found.made.clone())) else { return (values, sought, None) };
        // Those that the text alone answers are newer than what was built.
        let built: Vec<Sought> = built.into_iter().filter(|one| sought.iter().all(|it| it.free != one.free)).collect();
        for one in built {
            facts::set(&mut values, &one);
            sought.push(one);
        }
        (values, sought, Some(made))
    }

    /// The model with the sizes that its wishes lead to. What was measured is kept for [`Kernel::facts`].
    fn wished(
        &self,
        input: &Input<'_>,
        text: &str,
        facts: &[terms::Fact],
        stop: &Stop,
        run: &dyn Fn(&[ParameterOverride]) -> Result<replicad::Model, Error>,
    ) -> Result<Result<replicad::Model, Error>, EngineError> {
        let sizes = every(text);
        if !facts::has_measure(facts) {
            return Ok(run(&facts::solved(facts, &sizes, input.overrides).0));
        }
        let before = Self::found(input, text, |found| found.sought.clone()).unwrap_or_default();
        let mut last = None;
        let mut build = |values: &[ParameterOverride]| {
            stop.check()?;
            match run(values) {
                Ok(model) => {
                    let made = self.made(&model, stop)?;
                    last = Some((values.to_vec(), model, made.clone()));
                    Ok(Some(made))
                }
                Err(error @ (Error::Stopped | Error::OutOfMemory)) => Err(failed(error)),
                Err(_) => Ok(None),
            }
        };
        let (values, sought) = facts::built(facts, &sizes, input.overrides, &before, &mut build)?;
        let (model, made) = match last.filter(|(with, ..)| *with == values) {
            Some((_, model, made)) => (model, made),
            None => match run(&values) {
                Ok(model) => {
                    let made = self.made(&model, stop)?;
                    (model, made)
                }
                Err(error) => return Ok(Err(error)),
            },
        };
        let mut found = FOUND.lock().unwrap_or_else(PoisonError::into_inner);
        let new = Found { path: input.path.to_owned(), text: text_key(text), values: input.overrides.to_vec(), sought, made };
        found.retain(|it| !(it.path == new.path && it.text == new.text && it.values == new.values));
        found.insert(0, new);
        found.truncate(MOST_FOUND);
        Ok(Ok(model))
    }

    /// What was found for these values, or else for the last ones of the same script.
    fn found<T>(input: &Input<'_>, text: &str, take: impl Fn(&Found) -> T) -> Option<T> {
        let (found, text) = (FOUND.lock().unwrap_or_else(PoisonError::into_inner), text_key(text));
        let of = || found.iter().filter(|it| it.path == input.path && it.text == text);
        of().find(|it| it.values == input.overrides).or_else(|| of().next()).map(take)
    }

    /// Measured on the triangles that are drawn, as the weight of a part is, so that both say the same.
    fn made(&self, model: &replicad::Model, stop: &Stop) -> Result<Made, EngineError> {
        let fineness = self.fineness(model)?;
        let mut parts = Vec::new();
        for part in &model.parts {
            let mesh = mesh(&self.engine, &[&part.shape], fineness, stop)?;
            parts.push((title(part, "Part"), Measures::of(&mesh, Stuff::of(part).made_of.map(|made_of| made_of.density))));
        }
        Ok(Made { parts })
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
        parameters(text)
    }

    fn facts(&self, input: &Input<'_>) -> Result<ModelFacts, EngineError> {
        let text = input.text()?;
        let facts = said(&text);
        if facts.is_empty() {
            return Ok(ModelFacts::default());
        }
        let sizes = every(&text);
        let (values, sought, made) = Self::in_force(input, &text, &facts, &sizes);
        let known = made.map_or_else(|| facts.clone(), |made| facts::measured(&facts, &made));
        Ok(facts::told(facts::now(&known, &sizes, &values), &sought, &sizes))
    }

    fn controls(&self, input: &Input<'_>) -> Result<Vec<Parameter>, EngineError> {
        let text = input.text()?;
        let values = replicad::defaults(&text)
            .ok_or_else(|| EngineError::Geometry { reason: "The script cannot be read".to_owned() })?;
        Ok(facts::offered(&said(&text), values.into_iter().filter_map(parameter).collect()))
    }

    fn plan(&self, input: &Input<'_>, stop: &Stop) -> Result<Plan, EngineError> {
        let (mut model, mut warnings) = self.run(input, stop)?;
        let (said, echoes) = told(std::mem::take(&mut model.echoes));
        warnings.extend(said);
        warnings.extend(unknown_materials(&model.parts));
        let fineness = self.fineness(&model)?;
        let names = names(&model.parts);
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
            return self.flat(input, stop).map(String::into_bytes);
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
