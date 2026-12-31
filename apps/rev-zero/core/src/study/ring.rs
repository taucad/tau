//! Works out what a part swings like: the tones it rings at, those of the air in it, and at how many times its load it
//! gives way sideways. Each is solved on one grid after the other, until the next one would hardly change the numbers.
//!
//! Nothing here decides: it lays things out, solves and hands over. When a grid is fine enough, whether a finer one fits and
//! which tone is heard is in [`rules`], and what a grid is still off by in `analysis/src/rules.rs`.

use std::sync::Arc;

use super::keep::Namer;
use super::solid::{study_is_held, study_loaded, study_stuff};
use super::{
    Study, StudyAnswer, StudyCheck, StudyFault, StudyField, StudyFinding, StudyInside, StudyKeep, StudyKind, StudyModel, StudyOff,
    StudyOutcome, StudyPart, StudyPartField, StudyPlace, StudyShape, StudySolve, StudySolved, StudySolver, StudyStuff, StudyUnit,
    rules::{self, Heard}, study_against, study_sure, study_bytes, study_inside, study_on_points, study_plan, study_refused, study_spot,
};
use crate::analysis::rules::still_off;
use crate::analysis::{Fill, Grid, Mesh, Physics, Problem, Refusal, Runner, Stop, buckles, hollows, rings, solve, under};
use crate::materials::fluid;
use crate::strength::Stuff;

/// How many tones, or ways to give way, a study tells of.
const TOLD: usize = 3;
const TONES: [&str; TOLD] = ["lowest_tone", "second_tone", "third_tone"];
/// More than this makes a study slow and hardly better.
const BYTES: u64 = 256 << 20;
/// The coarsest grid has about as many cubes as this has room for.
const FIRST: u64 = 700 << 10;
/// Grids at most, each with cubes half as large as the one before.
const LEVELS: usize = 5;
/// Hollows that are listened to, the largest ones.
const HOLLOWS: usize = 4;
/// In a picture the part swings by this share of its length.
const SWINGS: f64 = 0.05;

/// Studies of tones, sound and buckling, with the answers that are kept from one to the next.
pub struct StudyRing {
    keep: StudyKeep<(), Arc<Rung>>,
    bytes: u64,
}

/// One tone, or one way to give way.
#[derive(Clone)]
struct Way {
    /// In hertz, or how many times the load.
    value: f64,
    /// By what share it may be off on its grid, as an estimate.
    solver: f64,
    /// The same for the grid. `None` when there was only one.
    grid: Option<f64>,
    /// Where it moves most, or is loudest, in metres.
    at: [f64; 3],
    parts: Vec<StudyPartField>,
    inside: Option<StudyInside>,
}

/// What came out for one mix of loads.
#[derive(Clone, Default)]
struct Rung {
    ways: Vec<Way>,
    /// Millimetres, see [`StudyOutcome::longest`].
    longest: f64,
    steps: u32,
    /// Sentences on what was found.
    said: Vec<String>,
}

/// A way on one grid, before anything is drawn.
struct Found {
    value: f64,
    solver: f64,
    grid: Grid,
    fill: Fill,
    nodes: Vec<u32>,
    /// One value for each node, or three.
    shape: Vec<f64>,
}

struct Asked<'a> {
    study: &'a Study,
    model: &'a StudyModel<'a>,
    /// What the part is made of. `None` for the air in it.
    stuff: Option<&'a Stuff>,
    bytes: u64,
    runner: &'a dyn Runner,
    stop: &'a Stop,
}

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

impl From<Failed> for StudyFault {
    fn from(failed: Failed) -> Self {
        match failed {
            Failed::Fault(fault) => fault,
            Failed::Refused(refusal) => study_refused(&refusal),
        }
    }
}

/// The ways on one grid, the steps they took, and the bytes.
type Looked = Result<(Vec<Found>, u32, u64), Failed>;

impl StudyRing {
    /// `bytes` are for the grids and for the answers that are kept, together.
    pub fn new(bytes: u64) -> Self {
        Self { keep: StudyKeep::new(bytes / 4), bytes: (bytes / 2).min(BYTES) }
    }

    /// Mixes that were solved since the start, and answers that were given from kept ones.
    pub fn counts(&self) -> (u32, u32) {
        (self.keep.count.solved + self.keep.count.improved, self.keep.count.added)
    }

    /// For a memory warning.
    pub fn clear(&mut self) {
        self.keep.clear();
    }

    /// Answers a study that [`super::study_problems`] finds nothing wrong with.
    pub fn answer(&mut self, study: &Study, model: &StudyModel, runner: &dyn Runner, stop: &Stop) -> Result<StudyOutcome, StudyFault> {
        let mut assumed = vec![];
        let stuff = match study.kind {
            StudyKind::Sound => {
                assumed.push("The walls are hard, and the air is still and at 20 °C. For each degree more, tones are 0.17% higher.".into());
                None
            }
            _ => Some(study_stuff(study, model.single()?, &mut assumed)?.0),
        };
        // What a material takes before it gives way is another study's.
        assumed.retain(|sentence| !sentence.contains("before it gives way"));
        match study.kind {
            StudyKind::Tones if !study_is_held(study) => assumed.push("Nothing holds it, so it rings as if it hung from a thread.".into()),
            StudyKind::Tones => assumed.push("What holds the part does not give way. On a soft hold its tones are lower.".into()),
            StudyKind::Buckling => {
                if study.held.is_empty() {
                    return Err(StudyFault::one("Nothing holds the part. Say in “held” where it is held."));
                }
                if study.loads.is_empty() {
                    return Err(StudyFault::one("Nothing pushes the part. Say in “loads” what does."));
                }
                assumed.push("This is for a perfect part. A real one is never quite straight and gives way at less, so keep well above 1: 3 is usual.".into());
                assumed.push("Whether the material gives way before that is for a study of strength.".into());
            }
            _ => {}
        }
        let part = part(study, model, stuff.as_ref());
        let plan = study_plan(study, &part);
        let asked = Asked { study, model, stuff: stuff.as_ref(), bytes: self.bytes, runner, stop };
        let answers = self.keep.answers(&plan, &asked)?;
        Ok(asked.outcome(plan.name(), answers, assumed))
    }
}

pub(super) fn part(study: &Study, model: &StudyModel, stuff: Option<&Stuff>) -> StudyPart {
    // The rest of the surface ends where another place begins, so all the places are in the name of the rest.
    let all = study.held.iter().map(|held| &held.on).chain(study.loads.iter().map(|load| &load.on));
    let text = all.clone().map(|place| format!("{place:?} {:?}", model.found(place))).collect::<Vec<_>>().join("\n");
    let places = all.map(|place| match place {
        StudyPlace::All => Some(Namer::new("rest").text(&text).done()),
        _ => model.found(place),
    });
    let (size, density, table) = match stuff.map(|stuff| (stuff, stuff.values())) {
        Some((stuff, crate::analysis::Values::Solid(table))) => (stuff.young, stuff.density, table.iter().flatten().map(|v| v / stuff.young).collect()),
        _ => (1.0, 1.0, vec![]),
    };
    // The grid is chosen for the accuracy, so an answer for another one is another answer.
    let ratios = [table, vec![density, study.accuracy]].concat();
    StudyPart {
        shape: model.name(),
        grid: study.grid.unwrap_or(0.0),
        stuff: vec![StudyStuff { size, ratios, density }],
        places: places.collect(),
        judged_by: vec![],
        scripts: [0; 16],
        rest: [0; 16],
    }
}

impl StudySolver for Asked<'_> {
    type Ready = ();
    type Answer = Arc<Rung>;
    type Error = StudyFault;

    fn prepare(&self) -> Result<(), StudyFault> {
        Ok(())
    }

    fn solve(&self, (): &(), what: &StudySolve, _: Option<&Arc<Rung>>, _: f64) -> Result<StudySolved<Arc<Rung>>, StudyFault> {
        let StudySolve::Whole { times } = what else {
            return Err(StudyFault::one("The engine cannot use this study."));
        };
        let rung = self.rung(times)?;
        let of = |way: &Way| way.inside.as_ref().map_or(0, |i| i.values.len()) + way.parts.iter().map(|p| p.on_surface.len() + p.moves.as_ref().map_or(0, Vec::len)).sum::<usize>();
        let bytes = rung.ways.iter().map(of).sum::<usize>() as u64 + 1_000;
        // The answer itself says how far off it is. Solving again would find the same.
        Ok(StudySolved { answer: Arc::new(rung), bytes, off: 0.0, size: 1.0 })
    }

    /// Nothing is added up here: each mix has a solve of its own.
    fn add(&self, (): &(), parts: &[(&Arc<Rung>, f64)]) -> Result<(Arc<Rung>, f64), StudyFault> {
        let one = parts.iter().find(|(_, times)| *times != 0.0);
        Ok((one.map(|(rung, _)| Arc::clone(rung)).unwrap_or_default(), 1.0))
    }
}

impl Asked<'_> {
    /// Goes from grid to grid until the lowest numbers stay where they are.
    fn rung(&self, times: &[f64]) -> Result<Rung, StudyFault> {
        let sides: Vec<f64> = match self.study.grid {
            Some(side) => vec![side / 500.0, side / 1e3],
            None => {
                let first = self.first()?;
                (0..LEVELS).map(|level| first / f64::from(1 << level)).collect()
            }
        };
        // The numbers of a finer grid are the better ones, so half of the accuracy is enough for a step.
        let enough = self.study.accuracy / 2.0;
        let mut said = vec![];
        let mut last: Option<Vec<Found>> = None;
        let (mut moved, mut stepped) = (vec![], vec![]);
        let mut steps = 0;
        let mut needs = 0;
        for (level, side) in sides.iter().enumerate() {
            // Half as large cubes are eight times as many.
            if last.is_some() && self.study.grid.is_none() && !rules::has_room_for_finer(needs, self.bytes) {
                break;
            }
            let looked = match self.study.kind {
                StudyKind::Sound => self.sound(*side, enough / 4.0, &mut said),
                _ => self.solid(*side, times, enough / 4.0),
            };
            let (found, took, need) = match looked {
                Ok(looked) => looked,
                // Too coarse to see a thin part, or finer than there is room for.
                Err(Failed::Refused(Refusal::Empty)) if level + 1 < sides.len() => continue,
                Err(Failed::Refused(Refusal::TooLarge)) if last.is_some() => break,
                Err(failed) => return Err(failed.into()),
            };
            (steps, needs) = (steps + took, need);
            let step = |i: usize| Some((found[i].value / last.as_ref()?.get(i)?.value - 1.0).abs());
            let now: Vec<Option<f64>> = (0..found.len()).map(step).collect();
            moved = (0..found.len()).map(|i| Some(still_off(now[i]?, stepped.get(i).copied().flatten()))).collect();
            stepped = now;
            let had = last.replace(found).map(|had| had.len());
            if rules::is_settled(had, moved.len(), moved.first().copied().flatten(), enough, level + 1) {
                break;
            }
        }
        let found = last.ok_or_else(|| study_refused(&Refusal::Empty))?;
        if found.is_empty() {
            match self.study.kind {
                StudyKind::Buckling => said = vec!["Nothing in it is pressed hard enough to give way sideways, however large the load is.".into()],
                StudyKind::Sound => {
                    return Err(StudyFault::one("There is no hollow in it in which air could ring: one with walls on at least four sides, that is deeper than it is wide or nearly shut."));
                }
                _ => {}
            }
        }
        let longest = 2e3 * found.first().map_or(1e-3, |found| found.grid.side);
        let shapes: Vec<(usize, StudyShape)> = self.model.looked.iter().map(|i| (*i, self.model.bodies[*i].drawn(longest))).collect();
        let ways = found.iter().zip(moved).map(|(found, moved)| self.drawn(found, moved, &shapes)).collect();
        said.dedup();
        Ok(Rung { ways, longest, steps, said })
    }

    /// The side of the cubes of the coarsest grid, in metres.
    fn first(&self) -> Result<f64, StudyFault> {
        if self.stuff.is_some() {
            return first_side(self.model);
        }
        let points = || self.model.looks_at().flat_map(|body| &body.shape.surface.points);
        let size = |x: usize| points().map(|p| p[x]).fold(f64::NEG_INFINITY, f64::max) - points().map(|p| p[x]).fold(f64::INFINITY, f64::min);
        Ok((0..3).map(size).fold(0.0, f64::max) / 16.0)
    }

    /// The tones of the part, or the ways in which it gives way under loads that are so many times as large as they are written.
    fn solid(&self, side: f64, times: &[f64], good: f64) -> Looked {
        let stuff = self.stuff.ok_or(Refusal::Unusable("a study without a material"))?;
        let loaded = study_loaded(self.study, self.model, stuff, side)?;
        let [low, high] = self.model.single()?.shape.bounds();
        let grid = beginning(low, high, side)?;
        let problem: Problem = loaded.with(times).snapped(&grid).on(&grid)?;
        let needs = problem.needs_for_modes(TOLD);
        let (modes, steps) = if self.study.kind == StudyKind::Buckling {
            let bent = solve(&problem, None, 1e-6, self.runner, self.stop)?;
            let modes = buckles(&problem, &bent, None, TOLD, good, self.runner, self.stop)?;
            let steps = modes.steps + bent.steps;
            (modes, steps)
        } else {
            let modes = rings(&problem, &[stuff.density], &loaded.masses(&grid, &problem.fill)?, TOLD, 2.0 * good, self.runner, self.stop)?;
            let steps = modes.steps;
            (modes, steps)
        };
        let is_tone = self.study.kind != StudyKind::Buckling;
        let found = modes.found.iter().map(|mode| Found {
            value: if is_tone { mode.hertz() } else { mode.size },
            // A tone is the root of what is solved for.
            solver: if is_tone { mode.off / 2.0 } else { mode.off },
            grid: problem.grid,
            fill: problem.fill.clone(),
            nodes: modes.nodes.clone(),
            shape: mode.shape.clone(),
        });
        Ok((found.collect(), steps, needs))
    }

    /// The tones of all hollows, the lowest first.
    fn sound(&self, side: f64, good: f64, said: &mut Vec<String>) -> Looked {
        let air = fluid("air-20").ok_or(Refusal::Unusable("a table without air"))?;
        // Of an ideal gas.
        let speed = (1.4 * 101_325.0 / air.density).sqrt();
        let places: Vec<&StudyPlace> = self.study.held.iter().map(|held| &held.on).collect();
        let called = |at: usize| format!("held {}", at + 1);
        let open = self.model.places(&places, &called, side)?;
        let walls: Vec<Mesh> = self.model.looks_at().map(|body| body.shape.surface.clone()).collect();
        let (hollows, _) = hollows(&walls, &open, side)?;
        said.clear();
        let most = hollows.first().map_or(0.0, |hollow| hollow.volume);
        let heard: Vec<_> = hollows.iter().take_while(|hollow| hollow.volume > most / 100.0).take(HOLLOWS).collect();
        if heard.len() < hollows.len() {
            said.push(format!("It has {} hollows. Only the {} largest were listened to.", hollows.len(), heard.len()));
        }
        let (mut all, mut steps, mut needs) = (vec![], 0, 0);
        for hollow in heard {
            needs = needs.max(hollow.problem.needs_for_modes(TOLD));
            let (tones, modes) = hollow.tones(speed, TOLD, good, self.runner, self.stop)?;
            steps += modes.steps;
            for tone in tones.into_iter().filter(|tone| rules::heard(tone.lasts) != Heard::Not) {
                let (grid, fill) = (hollow.problem.grid, hollow.problem.fill.clone());
                all.push((Found { value: tone.hertz, solver: tone.off, grid, fill, nodes: modes.nodes.clone(), shape: tone.loud }, tone.lasts));
            }
        }
        all.sort_by(|a, b| a.0.value.total_cmp(&b.0.value));
        all.truncate(TOLD);
        if all.first().is_some_and(|(_, lasts)| rules::heard(*lasts) == Heard::Fades) {
            said.push("The lowest tone dies out at once, as in a bowl. It is a colour of the sound more than a tone.".into());
        }
        Ok((all.into_iter().map(|(found, _)| found).collect(), steps, needs))
    }

    /// Values and movements at the points of the drawing.
    fn drawn(&self, found: &Found, moved: Option<f64>, shapes: &[(usize, StudyShape)]) -> Way {
        let Found { grid, fill, nodes, shape, .. } = found;
        let is_solid = shape.len() == 3 * nodes.len();
        let size: Vec<f64> = if is_solid { shape.chunks_exact(3).map(|v| v.iter().map(|v| v * v).sum::<f64>().sqrt()).collect() } else { shape.iter().map(|v| v.abs()).collect() };
        let (most, loudest) = size.iter().copied().enumerate().fold((0.0, 0), |(most, at), (i, v)| if v > most { (v, i) } else { (most, at) });
        let share: Vec<f64> = size.iter().map(|v| if most > 0.0 { v / most } else { 0.0 }).collect();
        let mut parts: Vec<StudyPartField> = self.model.bodies.iter().map(|_| StudyPartField { on_surface: vec![], moves: None }).collect();
        for (i, shape) in shapes {
            parts[*i] = if is_solid { swinging(found, shape, &share, most) } else { StudyPartField { on_surface: study_bytes(heard(found, shape, &share)), moves: None } };
        }
        let inside = Some(study_inside(grid, fill, nodes, &share));
        Way { value: found.value, solver: found.solver, grid: moved, at: grid.at(nodes[loudest]), parts, inside }
    }

    fn outcome(&self, study: u64, answers: Vec<StudyAnswer<Arc<Rung>>>, assumed: Vec<String>) -> StudyOutcome {
        let check = StudyCheck { imbalance: 0.0, residual: 0.0, off: None, steps: 0 };
        let mut outcome = StudyOutcome { study, findings: vec![], fields: vec![], longest: f64::INFINITY, check, assumed, found: vec![] };
        let is_tone = self.study.kind != StudyKind::Buckling;
        let is_many = answers.len() > 1;
        for StudyAnswer { mix, answer: rung, .. } in answers {
            outcome.longest = outcome.longest.min(rung.longest);
            outcome.check.steps += rung.steps;
            outcome.found.extend(rung.said.iter().map(|sentence| match &mix {
                Some(mix) if is_many => format!("{mix}: {sentence}"),
                _ => sentence.clone(),
            }));
            let told = if is_tone { TOLD } else { 1 };
            for (way, name) in rung.ways.iter().zip(if is_tone { TONES } else { ["buckles"; TOLD] }).take(told) {
                outcome.check.residual = outcome.check.residual.max(way.solver);
                let off = StudyOff { solver: Some(way.solver), grid: way.grid };
                let one = |limit| StudyFinding {
                    name: name.into(),
                    mix: mix.clone(),
                    value: way.value,
                    unit: if is_tone { StudyUnit::Hertz } else { StudyUnit::Times },
                    off,
                    range: None,
                    sure: study_sure(way.value, off.whole()),
                    at: Some(study_spot(way.at)),
                    limit,
                };
                let limits: Vec<_> = self.study.expect.iter().filter(|limit| limit.what == name).collect();
                if limits.is_empty() {
                    outcome.findings.push(one(None));
                }
                outcome.findings.extend(limits.into_iter().map(|limit| one(Some(study_against(way.value, off.whole(), limit)))));
                let (parts, inside) = (way.parts.clone(), way.inside.clone());
                outcome.fields.push(StudyField { name: name.into(), mix: mix.clone(), unit: StudyUnit::Times, top: None, frames: 1, parts, inside });
            }
        }
        outcome
    }
}

/// The side of the cubes of the coarsest grid for a solid, in metres.
pub(super) fn first_side(model: &StudyModel) -> Result<f64, StudyFault> {
    let side = model.finest(Physics::Solid, FIRST).map_err(|refusal| study_refused(&refusal))?;
    // Cubes that end where a sheet or a bar ends bend as it does. With half of them empty, it takes a grid twice as
    // fine for the same.
    let [low, high] = model.single()?.shape.bounds();
    let thin = (0..3).map(|x| high[x] - low[x]).fold(f64::INFINITY, f64::min);
    Ok(thin / (thin / side - 1e-6).ceil().max(1.0))
}

/// A grid that begins where the part does.
pub(super) fn beginning(low: [f64; 3], high: [f64; 3], side: f64) -> Result<Grid, Refusal> {
    let grid = Grid::round([0.0; 3], std::array::from_fn(|x| high[x] - low[x]), side)?;
    Ok(Grid { origin: low, ..grid })
}

/// How far each point goes, and where to, so large that it can be seen.
fn swinging(found: &Found, shape: &StudyShape, share: &[f64], most: f64) -> StudyPartField {
    let Found { grid, fill, nodes, shape: moves, .. } = found;
    let [low, high] = shape.bounds();
    let long = (0..3).map(|x| high[x] - low[x]).fold(0.0, f64::max);
    let times = if most > 0.0 { 1e3 * SWINGS * long / most } else { 0.0 };
    let along = |axis: usize| study_on_points(shape, grid, fill, nodes, &moves.iter().skip(axis).step_by(3).map(|v| v * times).collect::<Vec<_>>());
    let [x, y, z] = [along(0), along(1), along(2)];
    StudyPartField {
        on_surface: study_bytes(study_on_points(shape, grid, fill, nodes, share)),
        moves: Some(study_bytes((0..x.len()).flat_map(|i| [x[i], y[i], z[i]]))),
    }
}

/// How loud it is at each point of the walls, and nothing where they face no hollow.
fn heard(found: &Found, shape: &StudyShape, share: &[f64]) -> Vec<f64> {
    let Found { grid, fill, nodes, .. } = found;
    // The air is on the other side of the surface.
    let turned = StudyShape { surface: shape.surface.clone(), facing: shape.facing.iter().map(|v| v.map(|v| -v)).collect() };
    let values = study_on_points(&turned, grid, fill, nodes, share);
    let points = shape.surface.points.iter().zip(&shape.facing).zip(values);
    let is_there = |at: &[f64; 3], facing: &[f64; 3]| {
        [0.6, 1.2].iter().any(|far| fill.of(under(grid, std::array::from_fn(|x| at[x] + far * grid.side * facing[x]), [0.0; 3])) > 0.0)
    };
    points.map(|((at, facing), value)| if value.is_finite() && is_there(at, facing) { value } else { 0.0 }).collect()
}
