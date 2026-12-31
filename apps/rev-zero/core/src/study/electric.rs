//! Works out studies of charge, of current and of magnets. Each place at a voltage is solved alone, at 1 V, so other volts,
//! other amperes and another mix cost an addition. With magnets every mix is solved, because steel fills up. As for heat,
//! one grid follows the other until the next one would hardly change the answer.
//!
//! Nothing here decides: what conducts, what a field notices, when a current flows and where a bound holds is in
//! `electric/rules.rs`, and when a grid is fine enough in `heat/rules.rs`. This asks the engine, and words what is missing.

use std::collections::BTreeSet;
use std::sync::Arc;

use super::keep::Namer;
use super::on_grid::bounds;
use super::{
    Study, StudyBody, StudyCheck, StudyFault, StudyField, StudyFinding, StudyInside, StudyModel, StudyName, StudyOff, StudyOutcome, StudyPart,
    StudyPartField, StudyPlace, StudyShape, StudyStuff, StudyUnit, study_against, study_sure, study_bytes, study_flux_law, study_plan, study_refused, study_spot,
};
use crate::analysis::{Grid, Mesh, Physics, Problem, Refusal, Runner, Stop, Values, inside};
use crate::electric::{
    Carrying, Charged, Given, Kind as Magnetic, Magnets, Part, Space, Terminals,
    rules::{self, Flows},
};
use crate::heat::rules::{is_fine_enough, still_moves};
use crate::materials::{Family, Material, material};

/// Grids, each with cubes half as large as the one before.
const LEVELS: usize = 4;
/// Bytes for each node of a grid that fills its box, besides what each part and each place at a voltage takes.
const NODE: f64 = 420.0;

/// Bytes for each cube of a grid with magnets, besides what each part takes.
const CUBE: f64 = 800.0;

/// Studies of charge, of current and of magnets, with the last answers on each grid.
pub struct StudyElectric {
    charge: Levels<Charged>,
    current: Levels<Carrying>,
    magnets: Levels<Vec<Magnets>>,
    bytes: u64,
    solved: u32,
}

type Levels<S> = [Option<(StudyName, Arc<S>)>; LEVELS];

enum Failed {
    Fault(StudyFault),
    Refused(Refusal),
}

impl From<Refusal> for Failed {
    fn from(refusal: Refusal) -> Self {
        Self::Refused(refusal)
    }
}

impl From<StudyFault> for Failed {
    fn from(fault: StudyFault) -> Self {
        Self::Fault(fault)
    }
}

/// One number of an answer on one grid.
struct Row {
    name: &'static str,
    value: f64,
    unit: StudyUnit,
    at: Option<[f64; 3]>,
    /// How far off it can be on this grid, as a share. Proved.
    solver: Option<f64>,
    /// Whether it comes to rest on finer grids. At a sharp edge a field and a current have no highest value.
    settles: bool,
}

/// What came out on one grid, for one mix.
struct Found {
    rows: Vec<Row>,
    imbalance: f64,
    /// What the picture shows, for each cube of the grid. Not a number where there is nothing.
    sizes: Vec<f64>,
}

/// What a solve took, whatever it was of.
struct Took {
    grid: Grid,
    steps: u32,
    residual: f64,
}

impl Took {
    fn of(terminals: &Terminals) -> Self {
        let residual = terminals.alone.iter().map(|alone| alone.residual).fold(0.0, f64::max);
        Self { grid: terminals.problem.grid, steps: terminals.steps, residual }
    }
}

/// What differs between charge, current and magnets.
trait Kind {
    type Solved;
    /// What a solve rests on. Volts and amperes are not in it, and nothing that a solve keeps depends on them.
    fn name(&self) -> StudyName;
    fn solve(&self, side: f64) -> Result<Self::Solved, Failed>;
    fn took(&self, solved: &Self::Solved) -> Took;
    /// `mix` is its place in the study's list, and `times` how many times each load counts in it.
    fn found(&self, solved: &Self::Solved, mix: usize, times: &dyn Fn(&str) -> f64) -> Result<Found, Failed>;
    /// The word and the unit of what the picture shows, and whether it is outside the parts.
    fn shows(&self) -> (&'static str, StudyUnit, bool);
}

impl StudyElectric {
    /// `bytes` are for one solve. What is kept takes a share of it.
    pub fn new(bytes: u64) -> Self {
        Self { charge: Default::default(), current: Default::default(), magnets: Default::default(), bytes: bytes / 2, solved: 0 }
    }

    /// Grids that were solved since the start.
    pub fn solved(&self) -> u32 {
        self.solved
    }

    /// For a memory warning.
    pub fn clear(&mut self) {
        self.charge = Default::default();
        self.current = Default::default();
        self.magnets = Default::default();
    }

    /// Answers a study of charge that [`super::study_problems`] finds nothing wrong with.
    pub fn charge(&mut self, study: &Study, model: &StudyModel, runner: &dyn Runner, stop: &Stop) -> Result<StudyOutcome, StudyFault> {
        let mut assumed = vec![];
        let kind = Charges::new(study, model, runner, stop, &mut assumed)?;
        let [low, high] = kind.bounds;
        let size: [f64; 3] = std::array::from_fn(|x| high[x] - low[x] + 2.0 * kind.room);
        let each = NODE + 16.0 * kind.meshes.len() as f64 + 16.0 * kind.volts.len() as f64;
        let finest = (size.iter().product::<f64>() * each / self.bytes as f64).cbrt().max(1e-5);
        answer(study, model, &kind, &mut self.charge, finest, &mut self.solved, assumed)
    }

    /// Answers a study of current that [`super::study_problems`] finds nothing wrong with.
    pub fn current(&mut self, study: &Study, model: &StudyModel, runner: &dyn Runner, stop: &Stop) -> Result<StudyOutcome, StudyFault> {
        let mut assumed = vec![];
        let (stuff, looked) = conducting(study, model, &mut assumed)?;
        let model = &model.only(looked);
        let kind = Currents::new(study, model, stuff, runner, stop, &mut assumed)?;
        let finest = model.finest(Physics::Flux, self.bytes).map_err(|refusal| study_refused(&refusal))?;
        answer(study, model, &kind, &mut self.current, finest, &mut self.solved, assumed)
    }

    /// Answers a study of magnets that [`super::study_problems`] finds nothing wrong with.
    pub fn magnetism(&mut self, study: &Study, model: &StudyModel, runner: &dyn Runner, stop: &Stop) -> Result<StudyOutcome, StudyFault> {
        let mut assumed = vec![];
        let kind = Magnetism::new(study, model, runner, stop, &mut assumed)?;
        let [low, high] = kind.bounds;
        let size: [f64; 3] = std::array::from_fn(|x| high[x] - low[x] + 2.0 * kind.room);
        let each = CUBE + 16.0 * kind.meshes.len() as f64;
        let finest = (size.iter().product::<f64>() * each * study.mixes.len().max(1) as f64 / self.bytes as f64).cbrt().max(1e-5);
        let outcome = answer(study, model, &kind, &mut self.magnets, finest, &mut self.solved, assumed)?;
        let has_pull = outcome.findings.iter().any(|finding| finding.name == "pull");
        if !has_pull && study.expect.iter().any(|limit| limit.what == "pull") {
            return Err(StudyFault::one("Something is so close to the magnet that nobody can say how hard it is pulled. Leave a gap of two cubes of the grid, or give a finer “grid”."));
        }
        Ok(outcome)
    }
}

/// Solves on finer and finer grids until the numbers that settle have settled.
fn answer<K: Kind>(
    study: &Study,
    model: &StudyModel,
    kind: &K,
    kept: &mut Levels<K::Solved>,
    finest: f64,
    count: &mut u32,
    mut assumed: Vec<String>,
) -> Result<StudyOutcome, StudyFault> {
    // Parts that are alike would say the same again.
    let mut said = BTreeSet::new();
    assumed.retain(|sentence| said.insert(sentence.clone()));
    let sides = match study.grid {
        Some(side) => vec![side / 500.0, side / 1e3],
        None => (0..LEVELS).rev().map(|level| finest * f64::from(1 << level)).collect(),
    };
    // What came out on the grids before, the last one first.
    let mut before: Vec<Vec<Found>> = vec![];
    let mut steps = 0;
    for (level, side) in sides.iter().enumerate() {
        let is_last = level + 1 == sides.len();
        let name = Namer::new("electric").name(&kind.name()).numbers(&[*side, study.accuracy]).done();
        let solved = match kept[level].as_ref().filter(|(of, _)| *of == name) {
            Some((_, solved)) => solved.clone(),
            None => {
                kept[level] = None;
                match kind.solve(*side) {
                    Ok(solved) => {
                        *count += 1;
                        steps += kind.took(&solved).steps;
                        let solved = Arc::new(solved);
                        kept[level] = Some((name, solved.clone()));
                        solved
                    }
                    // The next grid may be fine enough for it.
                    Err(Failed::Refused(Refusal::Empty | Refusal::Outside | Refusal::Loose(_) | Refusal::Unusable(_))) if !is_last => continue,
                    Err(failed) => return Err(fault(failed)),
                }
            }
        };
        let mixes: Vec<Option<&super::StudyMix>> = if study.mixes.is_empty() { vec![None] } else { study.mixes.iter().map(Some).collect() };
        let times = |mix: Option<&super::StudyMix>, load: &str| mix.map_or(1.0, |mix| mix.of.iter().find(|portion| portion.load == load).map_or(0.0, |portion| portion.times));
        let found = mixes.iter().enumerate().map(|(at, mix)| kind.found(&solved, at, &|load| times(*mix, load))).collect::<Result<Vec<_>, _>>().map_err(fault)?;
        // By how much a number moved from one grid to the next, as a share of what it is now, for each change of grid so
        // far, the last one first. It ends at a grid that did not know the number.
        let moves = |mix: usize, row: usize| -> Vec<f64> {
            let value = |of: &Vec<Found>| of[mix].rows.get(row).map(|row| row.value).filter(|value| value.is_finite());
            let known: Vec<f64> = std::iter::once(&found).chain(&before).map_while(value).collect();
            known.windows(2).map(|pair| share((pair[0] - pair[1]).abs(), known[0])).collect()
        };
        let moved = |mix: usize, row: usize| {
            let moves = moves(mix, row);
            moves.first().map(|last| still_moves(*last, moves.get(1).copied().unwrap_or(0.0)))
        };
        let has_settled = |(mix, found): (usize, &Found)| {
            (0..found.rows.len()).all(|row| !found.rows[row].settles || is_fine_enough(true, moves(mix, row).len(), moved(mix, row).unwrap_or(f64::INFINITY), study.accuracy))
        };
        if !is_last && !found.iter().enumerate().all(has_settled) {
            before.insert(0, found);
            continue;
        }
        let took = kind.took(&solved);
        let longest = 2e3 * side;
        let (mut findings, mut fields) = (vec![], vec![]);
        for (at, (found, mix)) in found.iter().zip(&mixes).enumerate() {
            let mix = mix.map(|mix| mix.name.clone());
            for (number, row) in found.rows.iter().enumerate().filter(|(_, row)| !row.value.is_nan()) {
                let off = StudyOff { solver: row.solver, grid: moved(at, number) };
                let one = |limit| StudyFinding { name: row.name.into(), mix: mix.clone(), value: row.value, unit: row.unit, off, range: None, sure: study_sure(row.value, off.whole()), at: row.at.map(study_spot), limit };
                let limits: Vec<_> = study.expect.iter().filter(|limit| limit.what == row.name).collect();
                match limits[..] {
                    [] => findings.push(one(None)),
                    _ => findings.extend(limits.into_iter().map(|limit| one(Some(study_against(row.value, off.whole(), limit))))),
                }
            }
            fields.push(field(model, kind.shows(), mix, &took.grid, &found.sizes, longest));
        }
        let proved = found.iter().flat_map(|found| &found.rows).filter(|row| row.settles).map(|row| row.solver);
        let check = StudyCheck {
            imbalance: found.iter().map(|found| found.imbalance).fold(0.0, f64::max),
            residual: took.residual,
            off: proved.into_iter().try_fold(0.0_f64, |most, off| Some(most.max(off?))),
            steps,
        };
        let part = StudyPart {
            shape: Namer::new("electric").name(&model.name()).name(&kind.name()).done(),
            grid: study.grid.unwrap_or(0.0),
            stuff: vec![StudyStuff { size: 1.0, ratios: vec![], density: 1.0 }],
            places: study.held.iter().map(|held| &held.on).chain(study.loads.iter().map(|load| &load.on)).map(|on| model.found(on)).collect(),
            judged_by: vec![],
            scripts: [0; 16],
            rest: [0; 16],
        };
        return Ok(StudyOutcome { study: study_plan(study, &part).name(), findings, fields, longest, check, found: vec![], assumed });
    }
    Err(StudyFault::one("The part is too thin for the finest grid."))
}

fn fault(failed: Failed) -> StudyFault {
    match failed {
        Failed::Fault(fault) => fault,
        Failed::Refused(Refusal::Loose(at)) => {
            let [x, y, z] = at.map(|v| (v * 1e4).round() / 10.0);
            StudyFault::one(format!("Nothing connects the piece at {x}, {y}, {z} mm. Join it to the rest, or leave it out with “of”."))
        }
        Failed::Refused(refusal) => study_refused(&refusal),
    }
}

/// By how much, as a share.
fn share(by: f64, of: f64) -> f64 {
    if by == 0.0 { 0.0 } else { (by / of).abs() }
}

fn field(model: &StudyModel, (name, unit, is_outside): (&str, StudyUnit, bool), mix: Option<String>, grid: &Grid, sizes: &[f64], longest: f64) -> StudyField {
    let mut parts: Vec<StudyPartField> = model.bodies.iter().map(|_| StudyPartField { on_surface: vec![], moves: None }).collect();
    let way = if is_outside { 0.5 } else { -0.5 };
    for at in &model.looked {
        let shape = model.bodies[*at].drawn(longest);
        parts[*at].on_surface = study_bytes(on_points(&shape, grid, sizes, way));
    }
    let mut all: Vec<f64> = sizes.iter().copied().filter(|size| *size > 0.0).collect();
    all.sort_by(f64::total_cmp);
    // A few cubes at a sharp edge would take all the colours.
    let most = all.last().copied().unwrap_or(0.0);
    let top = all.get(all.len() * 995 / 1000).copied().filter(|top| most > 1.5 * top);
    let [across, deep, high] = grid.cells;
    let values = study_bytes(sizes.iter().copied());
    let inside = StudyInside { across, deep, high, side: grid.side * 1e3, origin: study_spot(grid.origin), turn: None, values };
    StudyField { name: name.into(), mix, unit, frames: 1, top, parts, inside: Some(inside) }
}

/// One value for each point of the drawing, from the cubes beside the surface: `way` cubes out of the part.
fn on_points(shape: &StudyShape, grid: &Grid, sizes: &[f64], way: f64) -> Vec<f64> {
    let of = |(at, facing): (&[f64; 3], &[f64; 3])| {
        // In cubes, from the middle of the first one.
        let to: [f64; 3] = std::array::from_fn(|x| (at[x] - grid.origin[x]) / grid.side + way * facing[x] - 0.5);
        // The cubes round the place, and further ones only when those have nothing.
        (1..=4_i32).find_map(|far| {
            let (mut sum, mut all) = (0.0, 0.0);
            for step in 0..(2 * far).pow(3) {
                let step = [step % (2 * far), step / (2 * far) % (2 * far), step / (2 * far).pow(2)];
                let place: [f64; 3] = std::array::from_fn(|x| to[x].floor() + f64::from(step[x] - far + 1));
                if (0..3).any(|x| place[x] < 0.0 || place[x] >= f64::from(grid.cells[x])) {
                    continue;
                }
                let size = sizes[grid.cube(place.map(|v| v as u32)) as usize];
                let near: f64 = (0..3).map(|x| (1.0 - (place[x] - to[x]).abs() / f64::from(far)).max(0.0)).product();
                if size.is_finite() {
                    sum += near * size;
                    all += near;
                }
            }
            (all > 1e-3).then(|| sum / all)
        })
    };
    shape.surface.points.iter().zip(&shape.facing).map(|point| of(point).unwrap_or(f64::NAN)).collect()
}

fn made_of(study: &Study, body: &StudyBody) -> Result<Option<&'static Material>, StudyFault> {
    match &study.material {
        Some(id) => material(id).map(Some).ok_or_else(|| StudyFault::one(format!("There is no material “{id}” in the table."))),
        None => Ok(body.material),
    }
}

fn unsaid(body: &StudyBody) -> StudyFault {
    StudyFault::one(format!("Nobody has said what {} is made of, and here it decides everything. Give it a material.", body.called()))
}

fn conducts(material: &Material) -> bool {
    rules::conducts(material.electric.resistivity, material.family == Family::Metal)
}

/// The volts of the highest and of the lowest.
fn ends(volts: &[f64]) -> (f64, f64) {
    (volts.iter().copied().fold(f64::NEG_INFINITY, f64::max), volts.iter().copied().fold(f64::INFINITY, f64::min))
}

// Charge.

struct Charges<'a> {
    /// The parts at one voltage together, in the order of the study, and then every other part alone.
    meshes: Vec<Mesh>,
    parts: Vec<Part>,
    /// For each conductor that is wired.
    volts: Vec<f64>,
    bounds: [[f64; 3]; 2],
    room: f64,
    shape: StudyName,
    good: f64,
    runner: &'a dyn Runner,
    stop: &'a Stop,
}

impl<'a> Charges<'a> {
    fn new(study: &Study, model: &StudyModel, runner: &'a dyn Runner, stop: &'a Stop, assumed: &mut Vec<String>) -> Result<Self, StudyFault> {
        if !study.law.is_empty() {
            return Err(StudyFault::one("A study of charge takes what the table of materials says, and no “law” yet."));
        }
        let mut wired: Vec<Option<usize>> = vec![None; model.looked.len()];
        // A part by its name comes after all of them.
        let mut held: Vec<_> = study.held.iter().enumerate().collect();
        held.sort_by_key(|(_, held)| held.on != StudyPlace::All);
        let bodies: Vec<&StudyBody> = model.looks_at().collect();
        for (number, held) in held {
            let whole = model.whole(&held.on).ok_or_else(|| {
                StudyFault::one(format!("held {}: a whole part is at a voltage, so “on” is the name of a part that the study looks at.", number + 1))
            })?;
            for part in whole {
                // Of everything, only what is metal.
                let is_metal = made_of(study, bodies[part])?.is_some_and(conducts);
                if rules::is_wired(held.on != StudyPlace::All, is_metal) {
                    wired[part] = Some(number);
                }
            }
        }
        let (mut meshes, mut parts, mut volts) = (vec![], vec![], vec![]);
        for (number, held) in study.held.iter().enumerate() {
            let mut together = Mesh::default();
            for (body, _) in bodies.iter().zip(&wired).filter(|(_, wired)| **wired == Some(number)) {
                super::model::add(&mut together, &body.shape.surface);
                if !made_of(study, body)?.is_some_and(conducts) {
                    assumed.push(format!("{} is taken to conduct, because it is kept at a voltage.", body.called()));
                }
            }
            if !together.triangles.is_empty() {
                meshes.push(together);
                parts.push(Part::Conductor);
                volts.push(held.amount[0]);
            }
        }
        if volts.iter().all(|volts| *volts == 0.0) {
            return Err(StudyFault::one("Nothing is at a voltage. Give a metal part one, such as 5 V, and the part it works against 0 V."));
        }
        for (body, _) in bodies.iter().zip(&wired).filter(|(_, wired)| wired.is_none()) {
            let made_of = made_of(study, body)?.ok_or_else(|| unsaid(body))?;
            meshes.push(body.shape.surface.clone());
            parts.push(if conducts(made_of) {
                assumed.push(format!("Nothing is wired to {}, so it takes the voltage that the field gives it.", body.called()));
                Part::Loose
            } else {
                let permittivity = made_of.electric.permittivity.ok_or_else(|| {
                    StudyFault::one(format!("Nobody knows how much charge {} lets its neighbours hold. Name another material with “material”.", made_of.name))
                })?;
                if made_of.electric.breakdown.is_none() {
                    assumed.push(format!("No source gives the field that breaks through {}, so a spark was looked for elsewhere only.", made_of.name));
                }
                Part::Insulator { permittivity, breakdown: made_of.electric.breakdown }
            });
        }
        assumed.push("There is air all round, and the voltage far away is 0. Air breaks through at 3000 V/mm, as between even plates a centimetre apart.".into());
        if ends(&volts).0 != ends(&volts).1 {
            assumed.push("The capacity is that of what is at the highest voltage, against everything else at the lowest.".into());
        }
        let bounds = bounds(bodies.iter().flat_map(|body| &body.shape.surface.points));
        let room = (0..3).map(|x| bounds[1][x] - bounds[0][x]).fold(0.0, f64::max) / 2.0;
        let namer = Namer::new("charge").name(&model.name()).count(meshes.len());
        let namer = wired.iter().fold(namer, |namer, wired| namer.count(wired.map_or(0, |wired| wired + 1)));
        let shape = parts.iter().fold(namer, |namer, part| match part {
            Part::Conductor => namer.count(0),
            Part::Loose => namer.count(1),
            Part::Insulator { permittivity, breakdown } => namer.count(2).numbers(&[*permittivity, breakdown.unwrap_or(0.0)]),
        });
        // Half of the accuracy is for the grid.
        Ok(Self { meshes, parts, volts, bounds, room, shape: shape.done(), good: study.accuracy / 50.0, runner, stop })
    }
}

impl Kind for Charges<'_> {
    type Solved = Charged;

    fn name(&self) -> StudyName {
        self.shape
    }

    fn solve(&self, side: f64) -> Result<Charged, Failed> {
        let space = Space::new(&self.meshes.iter().collect::<Vec<_>>(), side, [self.room; 3])?;
        Ok(Charged::new(space, &self.parts, self.good, self.runner, self.stop)?)
    }

    fn took(&self, solved: &Charged) -> Took {
        Took::of(&solved.terminals)
    }

    fn found(&self, solved: &Charged, _: usize, _: &dyn Fn(&str) -> f64) -> Result<Found, Failed> {
        let terminals = &solved.terminals;
        let (high, low) = ends(&self.volts);
        // Alone in the world, a part works against what is far away.
        let low = if high == low { 0.0 } else { low };
        let against: Vec<f64> = self.volts.iter().map(|volts| volts - low).collect();
        let is_high = |i: &usize| self.volts[*i] == high;
        let sum = |of: Vec<f64>| (0..of.len()).filter(is_high).map(|i| of[i]).sum::<f64>();
        let charge = sum(terminals.into(&against));
        let off = terminals.into_off(&against).map(|off| share(sum(off), charge));
        let answer = terminals.mix(&self.volts);
        let field = solved.field(&answer)?;
        let sizes: Vec<f64> = field.iter().map(|e| e.iter().map(|v| v * v).sum::<f64>().sqrt() / 1e3).collect();
        let strongest = solved.strongest(&field);
        let row = |name, value, unit, at, solver, settles| Row { name, value, unit, at, solver, settles };
        let mut rows = vec![
            row("capacity", 1e12 * charge / (high - low), StudyUnit::Picofarad, None, off, true),
            row("field", strongest.field / 1e3, StudyUnit::VoltPerMillimetre, Some(strongest.at), None, false),
        ];
        if let Some(spark) = solved.spark(&answer)? {
            rows.push(row("sparks_at", spark.times, StudyUnit::Times, Some(spark.at), None, false));
        }
        // Nothing has to come out again: the rest of the charge is far away. What two parts do to each other is alike.
        Ok(Found { rows, imbalance: terminals.askew(), sizes })
    }

    fn shows(&self) -> (&'static str, StudyUnit, bool) {
        ("field", StudyUnit::VoltPerMillimetre, true)
    }
}

// Current.

/// The parts that conduct, by their place in the model, each with its conductivity in S/m.
fn conducting(study: &Study, model: &StudyModel, assumed: &mut Vec<String>) -> Result<(Vec<[[f64; 3]; 3]>, Vec<usize>), StudyFault> {
    let (mut stuff, mut looked) = (vec![], vec![]);
    for at in &model.looked {
        let body = &model.bodies[*at];
        if let Some(law) = study_flux_law(study) {
            stuff.push(law);
            looked.push(*at);
            continue;
        }
        let made_of = made_of(study, body)?.ok_or_else(|| unsaid(body))?;
        if !conducts(made_of) {
            assumed.push(format!("No current goes through {}, which is {}.", body.called(), made_of.name));
            continue;
        }
        let resists = made_of.electric.resistivity.ok_or_else(|| StudyFault::one(format!("Nobody knows how much {} resists a current. Name another material with “material”.", made_of.name)))?;
        stuff.push(std::array::from_fn(|i| std::array::from_fn(|j| if i == j { 1.0 / resists } else { 0.0 })));
        looked.push(*at);
    }
    if looked.is_empty() {
        return Err(StudyFault::one("Nothing that the study looks at conducts a current."));
    }
    Ok((stuff, looked))
}

struct Currents<'a> {
    study: &'a Study,
    model: &'a StudyModel<'a>,
    stuff: Vec<[[f64; 3]; 3]>,
    runner: &'a dyn Runner,
    stop: &'a Stop,
}

impl<'a> Currents<'a> {
    fn new(study: &'a Study, model: &'a StudyModel<'a>, stuff: Vec<[[f64; 3]; 3]>, runner: &'a dyn Runner, stop: &'a Stop, assumed: &mut Vec<String>) -> Result<Self, StudyFault> {
        let volts: Vec<f64> = study.held.iter().map(|held| held.amount[0]).collect();
        let is_alike = ends(&volts).0 == ends(&volts).1;
        match rules::flows(study.held.len(), study.loads.len(), is_alike) {
            Flows::NoWayOut => return Err(StudyFault::one("The current has to leave somewhere. Keep a place at 0 V.")),
            Flows::OnePlace => return Err(StudyFault::one("A current needs two places: one where it goes in and one where it leaves.")),
            Flows::AllAlike => return Err(StudyFault::one("Every place is at the same voltage, so no current flows.")),
            Flows::Yes => {}
        }
        if study.held.len() + study.loads.len() > 2 && study.expect.iter().any(|limit| limit.what == "resistance") {
            return Err(StudyFault::one("“resistance” is between two places, and this study has more."));
        }
        assumed.push("Each place where current goes in or out has one voltage all over, as under a bolt or solder.".into());
        if model.looked.len() > 1 {
            assumed.push("Where parts touch, current goes through as if they were one piece.".into());
        }
        assumed.push("It resists as much as at room temperature. Hot metal resists more, copper 4% for each 10 K.".into());
        Ok(Self { study, model, stuff, runner, stop })
    }
}

impl Kind for Currents<'_> {
    type Solved = Carrying;

    fn name(&self) -> StudyName {
        let places = self.study.held.iter().map(|held| &held.on).chain(self.study.loads.iter().map(|load| &load.on));
        let namer = Namer::new("current").name(&self.model.name());
        let namer = self.stuff.iter().fold(namer, |namer, stuff| namer.numbers(stuff.as_flattened()));
        places.fold(namer, |namer, on| namer.text(&format!("{on:?}")).maybe(self.model.found(on), |namer, found| namer.name(&found))).done()
    }

    fn solve(&self, side: f64) -> Result<Carrying, Failed> {
        let held = self.study.held.len();
        let places: Vec<&StudyPlace> = self.study.held.iter().map(|held| &held.on).chain(self.study.loads.iter().map(|load| &load.on)).collect();
        let called = |at: usize| if at < held { format!("held {}", at + 1) } else { format!("load “{}”", self.study.loads[at - held].name) };
        let contacts = self.model.places(&places, &called, side)?;
        let gridded = self.model.on_grid(side)?;
        // Where two parts meet in a cube, current goes through one and then the other, so what resists it adds up.
        let conducts = |of: &Vec<(usize, f64)>| match of[..] {
            [(part, _)] => self.stuff[part],
            _ => std::array::from_fn(|i| std::array::from_fn(|j| if i == j { 1.0 / of.iter().map(|(part, share)| share / self.stuff[*part][i][i]).sum::<f64>() } else { 0.0 })),
        };
        let material = gridded.made_of.iter().map(|of| Values::Flux(conducts(of))).collect();
        let (grid, fill, region) = (gridded.grid, gridded.fill, gridded.region);
        let problem = Problem { grid, fill, region, physics: Physics::Flux, material, held: vec![], loads: vec![], film: vec![] };
        Ok(Carrying::through(problem, &contacts, self.study.accuracy / 50.0, self.runner, self.stop)?)
    }

    fn took(&self, solved: &Carrying) -> Took {
        Took::of(&solved.terminals)
    }

    fn found(&self, solved: &Carrying, _: usize, times: &dyn Fn(&str) -> f64) -> Result<Found, Failed> {
        let terminals = &solved.terminals;
        let base = self.study.held.iter().map(|held| held.amount[0]).fold(f64::INFINITY, f64::min);
        let given: Vec<Given> = (self.study.held.iter().map(|held| Given::Volts(held.amount[0] - base)))
            .chain(self.study.loads.iter().map(|load| Given::Into(load.amount[0] * times(&load.name))))
            .collect();
        let volts = terminals.volts(&given)?;
        let amperes = terminals.into(&volts);
        let watts: f64 = volts.iter().zip(&amperes).map(|(volts, amperes)| volts * amperes).sum();
        let through = amperes.iter().map(|amperes| amperes.abs()).sum::<f64>() / 2.0;
        let (high, low) = ends(&volts);
        let off = terminals.into_off(&volts).filter(|_| rules::is_bounded(self.study.held.len(), self.study.loads.len())).map(|off| {
            rules::of_true(share(off.iter().zip(&volts).map(|(off, volts)| off * volts.abs()).sum(), watts))
        });
        let problem = &terminals.problem;
        let mut sizes = vec![f64::NAN; problem.grid.cells.iter().map(|n| *n as usize).product()];
        let mut most = (0.0, 0);
        for ((cube, full), j) in problem.fill.cubes.iter().zip(&problem.fill.full).zip(inside(problem, &terminals.mix(&volts), None)?) {
            // A/m² to A/mm².
            let size = (j[0] * j[0] + j[1] * j[1] + j[2] * j[2]).sqrt() / 1e6;
            sizes[*cube as usize] = size;
            if *full > 0.25 && size > most.0 {
                most = (size, *cube);
            }
        }
        let place = problem.grid.cube_place(most.1);
        let at: [f64; 3] = std::array::from_fn(|x| problem.grid.origin[x] + (f64::from(place[x]) + 0.5) * problem.grid.side);
        let row = |name, value, unit, at, solver, settles| Row { name, value, unit, at, solver, settles };
        let mut rows = vec![];
        if volts.len() == 2 && through > 0.0 {
            rows.push(row("resistance", (high - low).powi(2) / watts, StudyUnit::Ohm, None, off, true));
        }
        rows.push(row("loss", watts, StudyUnit::Watt, None, off, true));
        rows.push(row("drop", high - low, StudyUnit::Volt, None, off.filter(|_| volts.len() == 2), true));
        rows.push(row("density", most.0, StudyUnit::AmperePerSquareMillimetre, Some(at), None, false));
        let left = amperes.iter().sum::<f64>().abs();
        Ok(Found { rows, imbalance: if through > 0.0 { left / through } else { 0.0 }, sizes })
    }

    fn shows(&self) -> (&'static str, StudyUnit, bool) {
        ("density", StudyUnit::AmperePerSquareMillimetre, false)
    }
}

// Magnets.

struct Magnetism<'a> {
    study: &'a Study,
    /// Every part that a field notices, the magnets in the order of the loads first.
    meshes: Vec<&'a Mesh>,
    /// What each is in each mix.
    kinds: Vec<Vec<Magnetic>>,
    bounds: [[f64; 3]; 2],
    room: f64,
    runner: &'a dyn Runner,
    stop: &'a Stop,
}

impl<'a> Magnetism<'a> {
    fn new(study: &'a Study, model: &'a StudyModel, runner: &'a dyn Runner, stop: &'a Stop, assumed: &mut Vec<String>) -> Result<Self, StudyFault> {
        let bodies: Vec<&StudyBody> = model.looks_at().collect();
        let mut points: Vec<Option<usize>> = vec![None; bodies.len()];
        for (number, load) in study.loads.iter().enumerate() {
            let whole = model.whole(&load.on).filter(|_| load.on != StudyPlace::All).ok_or_else(|| {
                StudyFault::one(format!("load “{}”: “on” is the name of a magnet that the study looks at.", load.name))
            })?;
            whole.into_iter().for_each(|part| points[part] = Some(number));
        }
        let mut found: Vec<(Option<usize>, &Mesh, Magnetic)> = vec![];
        for (body, points) in bodies.iter().zip(&points) {
            // For a magnet, the material of the study would take away what makes it one.
            let made_of = if points.is_some() { body.material } else { made_of(study, body)? }.ok_or_else(|| unsaid(body))?;
            let electric = made_of.electric;
            let kind = match (points, electric.remanence, electric.permeability) {
                (Some(load), Some(remanence), permeability) => {
                    let way = &study.loads[*load].amount;
                    let long = way.iter().map(|v| v * v).sum::<f64>().sqrt();
                    Magnetic::Magnet { remanence: std::array::from_fn(|x| remanence * way[x] / long), permeability: permeability.unwrap_or(1.0) }
                }
                (Some(_), None, _) => return Err(StudyFault::one(format!("{} is made of {}, which is no magnet.", body.called(), made_of.name))),
                (None, Some(_), _) => return Err(StudyFault::one(format!("{} is a magnet. Say which way its north looks, with a load “magnet” on it.", body.called()))),
                (None, None, Some(permeability)) if rules::is_noticed(permeability) => {
                    if electric.saturation.is_none() {
                        assumed.push(format!("No source says how much field fills {}, so it never gets full here.", made_of.name));
                    }
                    Magnetic::Iron { permeability, saturation: electric.saturation }
                }
                (None, None, permeability) => {
                    if permeability.is_none() && made_of.family == Family::Metal {
                        assumed.push(format!("No source says that a magnet pulls at {}, so it was left out.", made_of.name));
                    }
                    continue;
                }
            };
            found.push((*points, &body.shape.surface, kind));
        }
        if !found.iter().any(|(points, ..)| points.is_some()) {
            return Err(StudyFault::one("The study has no magnet. Add a load “magnet” on a part made of one, such as neodymium."));
        }
        found.sort_by_key(|(points, ..)| points.unwrap_or(usize::MAX));
        assumed.push("Magnets are as strong as new ones at room temperature, and nothing moves.".into());
        let first = &study.loads[0];
        if found.iter().filter(|(points, ..)| *points == Some(0)).count() == 1 {
            assumed.push(format!("The pull is that on the magnet of load “{}”, straight or sideways.", first.name));
        }
        let times = |mix: &super::StudyMix, load: usize| mix.of.iter().find(|portion| portion.load == study.loads[load].name).map_or(0.0, |portion| portion.times);
        let of = |mix: Option<&super::StudyMix>| {
            let one = |(points, _, kind): &(Option<usize>, &Mesh, Magnetic)| match (mix, points, *kind) {
                (Some(mix), Some(load), Magnetic::Magnet { remanence, permeability }) => Magnetic::Magnet { remanence: remanence.map(|v| v * times(mix, *load)), permeability },
                (.., kind) => kind,
            };
            found.iter().map(one).collect::<Vec<_>>()
        };
        let kinds = if study.mixes.is_empty() { vec![of(None)] } else { study.mixes.iter().map(|mix| of(Some(mix))).collect() };
        // Also round what the field does not notice, so that the picture has a value there.
        let [low, high] = bounds(bodies.iter().flat_map(|body| &body.shape.surface.points));
        // Air is needed only round what a field notices: a door that it does not would take most of the cubes.
        let near = bounds(found.iter().flat_map(|(_, mesh, _)| &mesh.points));
        let room = (0..3).map(|x| near[1][x] - near[0][x]).fold(0.0, f64::max) / 2.0;
        let bounds = [std::array::from_fn(|x| near[0][x].min(low[x] + room)), std::array::from_fn(|x| near[1][x].max(high[x] - room))];
        Ok(Self { study, meshes: found.iter().map(|(_, mesh, _)| *mesh).collect(), kinds, bounds, room, runner, stop })
    }
}

impl Kind for Magnetism<'_> {
    type Solved = Vec<Magnets>;

    fn name(&self) -> StudyName {
        let mut namer = Namer::new("magnets").count(self.meshes.len()).count(self.kinds.len()).numbers(self.bounds.as_flattened());
        for mesh in &self.meshes {
            let corners: Vec<usize> = mesh.triangles.as_flattened().iter().map(|corner| *corner as usize).collect();
            namer = corners.into_iter().fold(namer.numbers(mesh.points.as_flattened()).count(mesh.triangles.len()), Namer::count);
        }
        let kinds = self.kinds.iter().flatten();
        kinds.fold(namer, |namer, kind| match kind {
            Magnetic::Magnet { remanence: [x, y, z], permeability } => namer.count(0).numbers(&[*x, *y, *z, *permeability]),
            Magnetic::Iron { permeability, saturation } => namer.count(1).numbers(&[*permeability, saturation.unwrap_or(0.0)]),
        })
        .done()
    }

    fn solve(&self, side: f64) -> Result<Vec<Magnets>, Failed> {
        let one = |kinds: &Vec<Magnetic>| {
            let space = Space::round(&self.meshes, side, self.bounds, [self.room; 3])?;
            Magnets::new(space, kinds, &[], [0.0; 3], (self.study.accuracy / 50.0).min(1e-4), self.runner, self.stop)
        };
        Ok(self.kinds.iter().map(one).collect::<Result<_, _>>()?)
    }

    fn took(&self, solved: &Vec<Magnets>) -> Took {
        Took { grid: solved[0].space.grid, steps: solved.iter().map(|one| one.steps).sum(), residual: solved.iter().map(|one| one.residual).fold(0.0, f64::max) }
    }

    fn found(&self, solved: &Vec<Magnets>, mix: usize, _: &dyn Fn(&str) -> f64) -> Result<Found, Failed> {
        let magnets = &solved[mix];
        let long = |v: &[f64; 3]| v.iter().map(|v| v * v).sum::<f64>().sqrt();
        let sizes: Vec<f64> = magnets.field.iter().map(long).collect();
        let most = (0..sizes.len()).max_by(|a, b| sizes[*a].total_cmp(&sizes[*b])).unwrap_or(0);
        let grid = magnets.space.grid;
        let place = grid.cube_place(most as u32);
        let at: [f64; 3] = std::array::from_fn(|x| grid.origin[x] + (f64::from(place[x]) + 0.5) * grid.side);
        // Not a number where something is too close, which a finer grid may tell apart.
        let pull = magnets.pull(0).map_or(f64::NAN, |pull| long(&pull));
        // All pulls together are nothing, because nothing outside takes part.
        let all: Option<Vec<[f64; 3]>> = (0..self.meshes.len()).map(|part| magnets.pull(part)).collect();
        let imbalance = all.map_or(0.0, |all| {
            let sum: [f64; 3] = std::array::from_fn(|x| all.iter().map(|pull| pull[x]).sum());
            let size = all.iter().map(long).sum::<f64>();
            if size > 0.0 { long(&sum) / size } else { 0.0 }
        });
        let row = |name, value, unit, at, settles| Row { name, value, unit, at, solver: None, settles };
        let mut rows = vec![];
        // A magnet alone is pulled by nothing.
        if self.meshes.len() > 1 {
            rows.push(row("pull", pull, StudyUnit::Newton, None, true));
        }
        rows.push(row("flux", sizes[most], StudyUnit::Tesla, Some(at), false));
        Ok(Found { rows, imbalance, sizes })
    }

    fn shows(&self) -> (&'static str, StudyUnit, bool) {
        ("flux", StudyUnit::Tesla, true)
    }
}
