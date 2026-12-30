//! Works out a study of heat: its places become films, sources and surfaces that radiate, on one grid after the other
//! until the next one would hardly change the answer.
//!
//! Nothing here decides: it lays things out, solves and adds up. When a grid is fine enough, when to solve again, what can
//! freeze and which place takes the surface is in `heat/rules.rs` and `study/rules.rs`. Whatever is taken for granted about a
//! material is a sentence in the answer.

use std::cell::OnceCell;
use std::ops::Range;
use std::sync::{Arc, Mutex, PoisonError};

use super::{
    Study, StudyAnswer, StudyBody, StudyCheck, StudyFault, StudyField, StudyFinding, StudyHold, StudyKeep, StudyModel, StudyOff,
    StudyOn, StudyOutcome, StudyPart, StudyPoints, StudyPartField, StudyPlace, StudySolve, StudySolved, StudySolver, StudyStuff, StudyUnit, study_against, study_sure,
    study_bytes, study_flux_law, study_inside, study_plan, study_plan_whole, study_refused, study_shares, study_spot,
    rules::{self, Takes},
};
use crate::analysis::{Answer, Cpu, Fill, Film, Grid, Load, Mesh, Physics, Problem, Refusal, Runner, Stop, Values};
use crate::heat::rules::{asks_next, can_freeze, is_fine_enough, still_moves, worse};
use crate::heat::{self, Bound, Keeps, Melts, Radiating, Work};
use crate::materials::{Family, material};

/// What a part is taken to be made of when nobody has said.
const USUAL: &str = "pla";
/// J/(kg·K), for a plastic whose source does not give it. Common plastics lie between 1,000 and 2,000.
const PLASTIC_HOLDS: f64 = 1_500.0;
/// A liquid that is warmer in one place than in another stirs itself, and passes heat on about this many times better than
/// it does at rest. Exactly how well hardly matters: it is nearly equally warm everywhere.
const STIRS: f64 = 100.0;
/// Pictures of a study over time, besides the one at the start.
const MOMENTS: usize = 12;
/// Steps in time on each grid, and as many again twice as short. What they are off by falls with the square of their
/// number, so on half the cubes they need not double.
const STEPS: [usize; LEVELS] = [8, 8, 12, 16, 24];
/// Grids, each with cubes half as large as the one before.
const LEVELS: usize = 5;

/// Studies of heat, with the answers that are kept from one to the next.
pub struct StudyHeat {
    keeps: [StudyKeep<Ready, Warm>; LEVELS],
    bytes: u64,
}

/// One answer, in kelvin above the coldest thing that the study names.
struct Warm {
    /// A value for each node, for one moment after the other.
    frames: Vec<Vec<f64>>,
    /// How many kelvin any of them can be off at most.
    off: f64,
    /// What still went into warming the part up in the last step, in watts.
    keeps: f64,
    /// What each surface that radiates gives off, in watts.
    radiates: Vec<f64>,
    steps: u32,
    residual: f64,
    /// The share of the water that is ice at the end. `None` when there is none that could freeze.
    frozen: Option<f64>,
    /// Whether `off` is a proved bound.
    is_proved: bool,
}

/// A material, as heat sees it.
struct Stuff {
    conducts: [[f64; 3]; 3],
    /// J/(m³·K). 0 when time does not matter.
    stores: f64,
    /// For water, when the study has something cold enough. Then `conducts` and `stores` are those of ice.
    melts: Option<Melts>,
}

struct Ready {
    /// Its films have no temperature yet, see [`OnGrid::films`]. What conducts is divided by the plan's size where the plan says so.
    problem: Problem,
    /// See [`super::StudyGridded`].
    made_of: Vec<Vec<(usize, f64)>>,
    /// J/(m³·K) of each of those.
    stores: Vec<f64>,
    nodes: Vec<u32>,
    /// The films of each hold.
    films: Vec<Range<usize>>,
    radiating: Vec<(Mesh, f64)>,
    /// Surfaces kept at a temperature, each with its place among the holds.
    kept: Vec<(StudyOn, usize)>,
    limits: Mutex<Option<Bound>>,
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

/// A study on one grid.
struct OnGrid<'a> {
    study: &'a Study,
    model: &'a StudyModel<'a>,
    stuff: &'a [Stuff],
    /// What the materials are divided by.
    size: f64,
    /// Metres.
    side: f64,
    steps: usize,
    room: f64,
    runner: &'a dyn Runner,
    stop: &'a Stop,
    /// Where each load is on the surface, `None` inside. It is not in [`Ready`], which is kept when only a load moves.
    sources: OnceCell<Vec<Option<Mesh>>>,
}

/// A part as the picture shows it, with points close enough for the grid.
struct Drawn {
    /// Its place in [`StudyModel::bodies`].
    body: usize,
    points: Vec<[f64; 3]>,
    from: StudyPoints,
    /// Points on a surface that is kept at something. The nodes next to them are not on it.
    kept: Vec<(usize, f64)>,
}

impl Drawn {
    fn values(&self, of: &[f64]) -> Vec<f64> {
        let mut values: Vec<f64> = self.from.values(of).collect();
        self.kept.iter().for_each(|(point, value)| values[*point] = *value);
        values
    }
}

/// What came out on one grid, for one mix.
struct Found {
    mix: Option<String>,
    warm: Warm,
    share_off: Option<f64>,
    hottest: ([f64; 3], f64),
    coldest: ([f64; 3], f64),
    gives: f64,
    /// What a flow is compared with to see whether the grid is fine enough. At the end of a study over time next to nothing
    /// may be left of it, so there it is what the air would take from the warmest that anything ever was.
    flows: f64,
    imbalance: f64,
}

impl StudyHeat {
    /// `bytes` are for the grids and for the answers that are kept, together.
    pub fn new(bytes: u64) -> Self {
        Self { keeps: std::array::from_fn(|_| StudyKeep::new(bytes / 10)), bytes: bytes / 2 }
    }

    /// Solves that were done since the start, and answers that were added up from kept ones.
    pub fn counts(&self) -> (u32, u32) {
        let count = |of: fn(&super::StudyCount) -> u32| self.keeps.iter().map(|keep| of(&keep.count)).sum();
        (count(|c| c.solved + c.improved), count(|c| c.added))
    }

    /// For a memory warning.
    pub fn clear(&mut self) {
        self.keeps.iter_mut().for_each(StudyKeep::clear);
    }

    /// Answers a study that [`super::study_problems`] finds nothing wrong with.
    pub fn answer(&mut self, study: &Study, model: &StudyModel, runner: &dyn Runner, stop: &Stop) -> Result<StudyOutcome, StudyFault> {
        self.answered(study, model, runner, stop).map(|(outcome, _)| outcome)
    }

    /// The same with how warm it is inside for each mix, for a study of what that warmth does.
    pub fn answered(&mut self, study: &Study, model: &StudyModel, runner: &dyn Runner, stop: &Stop) -> Result<(StudyOutcome, StudyWarmth), StudyFault> {
        let takes = |how| matches!(how, StudyHold::Temperature | StudyHold::Film | StudyHold::Radiates);
        if !rules::has_answer(study.seconds.is_some(), study.held.iter().any(|held| takes(held.how))) {
            return Err(StudyFault::one(
                "Nothing takes the heat away, so it would get hotter for ever. Add a film, such as 20 °C and 10 W/(m²·K) for air in a room.",
            ));
        }
        let mut assumed = vec![];
        let stuff = stuff(study, model, &mut assumed)?;
        assume(study, model, &mut assumed);
        let part = part(study, model, &stuff);
        let planned = if stuff.iter().any(|stuff| stuff.melts.is_some()) { study_plan_whole } else { study_plan };
        let sides = match study.grid {
            Some(side) => vec![side / 250.0, side / 500.0, side / 1e3],
            None => {
                // The bound for a law that differs by direction needs a second part on the same grid.
                let share = if study_flux_law(study).is_none_or(|law| heat::rules::is_alike(&law)) { 1 } else { 2 };
                let finest = model.finest(Physics::Flux, self.bytes / share).map_err(|refusal| study_refused(&refusal))?;
                (0..LEVELS).rev().map(|level| finest * f64::from(1 << level)).collect()
            }
        };
        let temperatures = study.held.iter().filter_map(|held| held.amount.first().copied());
        let room = temperatures.fold(f64::INFINITY, f64::min);
        let mut last: Option<OneGrid> = None;
        let mut steps: Option<Vec<Moved>> = None;
        for (level, side) in sides.iter().enumerate() {
            let is_last = level + 1 == sides.len();
            let mut plan = planned(study, &StudyPart { grid: side * 1e3, ..part.clone() });
            // Half of the accuracy is for the grid.
            plan.be_within(study.accuracy / 4.0);
            let size = if plan.asked.divides { part.stuff[0].size } else { 1.0 };
            let solver = OnGrid { study, model, stuff: &stuff, size, side: *side, steps: STEPS[level], room, runner, stop, sources: OnceCell::new() };
            let keep = &mut self.keeps[level];
            let answers = match keep.answers(&plan, &solver) {
                Ok(answers) => answers,
                // The next grid may be fine enough for it.
                Err(Failed::Refused(Refusal::Empty)) if !is_last => continue,
                Err(failed) => return Err(failed.into()),
            };
            let ready = keep.prepared(&plan, &solver)?;
            let drawn = solver.drawn(&ready);
            let found: Vec<Found> = answers.into_iter().map(|answer| solver.found(&ready, &drawn, answer)).collect::<Result<_, Failed>>()?;
            let is_here = |part: usize| ready.problem.region.iter().any(|kind| ready.made_of[usize::from(*kind)].iter().any(|(it, _)| *it == part));
            let is_whole = (0..model.looked.len()).all(is_here);
            let before = last.replace((ready, drawn, found));
            let (.., now) = last.as_ref().ok_or_else(|| StudyFault::one("There is no answer."))?;
            let step = before.as_ref().map(|(.., before)| moved(before, now));
            // Two coarse grids can agree by chance, so it takes three, and half of what the step before changed counts too.
            let changes = usize::from(step.is_some()) + usize::from(steps.is_some());
            let moved = step.clone().map(|step| match &steps {
                Some(before) => step.iter().zip(before).map(|(now, before)| now.or_half(before)).collect(),
                None => step,
            });
            steps = step;
            let is_enough = moved.as_ref().is_some_and(|moved: &Vec<Moved>| is_fine_enough(is_whole, changes, moved.iter().map(|m| m.share).fold(0.0, worse), study.accuracy));
            if !is_enough && !is_last {
                continue;
            }
            if !is_whole {
                return Err(StudyFault::one("One of the parts is too thin to be seen on the finest grid. Look at it alone, with “of”."));
            }
            let name = planned(study, &StudyPart { grid: study.grid.unwrap_or(0.0), ..part }).name();
            let last = last.ok_or_else(|| StudyFault::one("There is no answer."))?;
            let degrees = last.2.iter().map(|found| found.warm.last().iter().map(|v| v + room).collect()).collect();
            let warmth = StudyWarmth { ready: Arc::clone(&last.0), degrees };
            return Ok((solver.outcome(name, last, moved, assumed), warmth));
        }
        Err(StudyFault::one("The part is too thin for the finest grid."))
    }
}

type Shared = Arc<Ready>;

/// How warm a part is inside, on the finest grid that a study used. [`crate::analysis::near`] reads it at any place.
pub struct StudyWarmth {
    ready: Shared,
    /// In °C, for each mix and then for each of [`StudyWarmth::nodes`]. After `seconds`, where the study has them.
    pub degrees: Vec<Vec<f64>>,
}

impl StudyWarmth {
    pub fn grid(&self) -> &Grid {
        &self.ready.problem.grid
    }

    pub fn fill(&self) -> &Fill {
        &self.ready.problem.fill
    }

    pub fn nodes(&self) -> &[u32] {
        &self.ready.nodes
    }
}

/// All that came out on one grid.
type OneGrid = (Shared, Vec<Drawn>, Vec<Found>);

/// How far the numbers of a mix moved from one grid to the next.
#[derive(Clone, Copy)]
struct Moved {
    hottest: f64,
    coldest: f64,
    gives: f64,
    frozen: f64,
    /// The most of them, as a share of all the warmth there is.
    share: f64,
}

impl Moved {
    /// The larger of this change and half of the one before it.
    fn or_half(&self, before: &Moved) -> Moved {
        let most = |of: fn(&Moved) -> f64| still_moves(of(self), of(before));
        Moved { hottest: most(|m| m.hottest), coldest: most(|m| m.coldest), gives: most(|m| m.gives), frozen: most(|m| m.frozen), share: most(|m| m.share) }
    }
}

fn moved(before: &[Found], now: &[Found]) -> Vec<Moved> {
    before
        .iter()
        .zip(now)
        .map(|(before, now)| {
            let (hottest, coldest) = ((now.hottest.1 - before.hottest.1).abs(), (now.coldest.1 - before.coldest.1).abs());
            let gives = (now.gives - before.gives).abs();
            let frozen = (now.warm.frozen.unwrap_or(0.0) - before.warm.frozen.unwrap_or(0.0)).abs();
            let share = worse(worse(worse(hottest, coldest) / now.warm.size().max(f64::MIN_POSITIVE), gives / now.flows.max(f64::MIN_POSITIVE)), frozen);
            Moved { hottest, coldest, gives, frozen, share: if hottest + coldest + gives + frozen == 0.0 { 0.0 } else { share } }
        })
        .collect()
}

impl Warm {
    /// The warmest that anything is, above the coldest thing named.
    fn size(&self) -> f64 {
        self.frames.iter().flatten().fold(0.0, |most, v| most.max(v.abs()))
    }

    fn last(&self) -> &[f64] {
        self.frames.last().map_or(&[], Vec::as_slice)
    }
}

/// What each part is made of, and a sentence for whatever nobody has said.
fn stuff(study: &Study, model: &StudyModel, assumed: &mut Vec<String>) -> Result<Vec<Stuff>, StudyFault> {
    // What the study says for itself comes before anything that a part is made of.
    let law = study_flux_law(study);
    let alike = |conducts: f64| law.unwrap_or(std::array::from_fn(|i| std::array::from_fn(|j| if i == j { conducts } else { 0.0 })));
    let of = |body: &StudyBody| -> Result<Stuff, StudyFault> {
        if let Some(fluid) = body.fluid {
            assumed.push(format!("{} stirs itself, so it was taken to be nearly equally warm everywhere inside.", body.called()));
            let conducts = alike(STIRS * fluid.conductivity);
            let coldest = study.held.iter().filter_map(|held| held.amount.first()).fold(f64::INFINITY, |least, v| least.min(*v));
            if let Some(ice) = fluid.frozen
                && can_freeze(study.seconds.is_some(), coldest, ice.at)
            {
                assumed.push(format!("{} keeps its volume when it freezes.", body.called()));
                let stores = [ice.specific_heat, fluid.specific_heat].map(|heat| heat * fluid.density);
                let melts = Melts { at: ice.at, takes: ice.takes * fluid.density, stores, liquid: STIRS * fluid.conductivity };
                return Ok(Stuff { conducts: alike(ice.conductivity), stores: stores[0], melts: Some(melts) });
            }
            return Ok(Stuff { melts: None, conducts, stores: if study.seconds.is_some() { fluid.density * fluid.specific_heat } else { 0.0 } });
        }
        let made_of = match &study.material {
            Some(id) => material(id).ok_or_else(|| StudyFault::one(format!("There is no material “{id}” in the table.")))?,
            None => match body.material {
                Some(material) => material,
                None => {
                    let usual = material(USUAL).ok_or_else(|| StudyFault::one("The table of materials is empty."))?;
                    assumed.push(format!("Nobody has said what {} is made of, so {} was taken.", body.called(), usual.name));
                    usual
                }
            },
        };
        let lacks = |what: &str| StudyFault::one(format!("Nobody knows {what} of {}. Name another material with “material”.", made_of.name));
        let conducts = match law {
            Some(law) => law,
            None => {
                let conducts = made_of.heat.conductivity.ok_or_else(|| lacks("how well heat goes through"))?;
                if made_of.heat.conductivity_along.is_some() {
                    assumed.push(format!("{} conducts better along its grain or fibres. What it conducts across them was taken for all directions.", made_of.name));
                }
                alike(conducts)
            }
        };
        let stores = match (study.seconds, made_of.heat.specific_heat) {
            (None, _) => 0.0,
            (_, Some(holds)) => holds * made_of.density,
            (_, None) if made_of.family == Family::Plastic => {
                assumed.push(format!("No source gives how much heat {} holds, so {PLASTIC_HOLDS} J/(kg·K) was taken. Plastics have 1000 to 2000.", made_of.name));
                PLASTIC_HOLDS * made_of.density
            }
            _ => return Err(lacks("how much heat a gram holds")),
        };
        Ok(Stuff { conducts, stores, melts: None })
    };
    let stuff = model.looks_at().map(of).collect();
    let mut said = std::collections::BTreeSet::new();
    assumed.retain(|sentence| said.insert(sentence.clone()));
    stuff
}

/// What the study leaves out and the answer takes for granted.
fn assume(study: &Study, model: &StudyModel, assumed: &mut Vec<String>) {
    if model.looked.len() > 1 {
        assumed.push("Where parts touch, heat goes through as if they were one piece.".into());
    }
    let is_rest = |held: &super::StudyHeld| held.on == StudyPlace::All && held.how != StudyHold::Starts;
    if !study.held.iter().any(is_rest) {
        assumed.push("No heat passes the surfaces that the study says nothing about.".into());
    }
    let has_start = |part: usize| study.held.iter().any(|held| held.how == StudyHold::Starts && model.whole(&held.on).is_some_and(|parts| parts.contains(&part)));
    if study.seconds.is_some() && !(0..model.looked.len()).all(has_start) {
        assumed.push("What has no “starts” is as warm at the start as the coldest thing that the study names.".into());
    }
    if study.held.iter().any(|held| held.how == StudyHold::Film) {
        assumed.push("Air or water takes away as much as the study says, everywhere alike.".into());
    }
}

fn part(study: &Study, model: &StudyModel, stuff: &[Stuff]) -> StudyPart {
    // How well it conducts along x stands for its size, and the rest is told by its ratios to that.
    let of = |stuff: &Stuff| {
        let size = stuff.conducts[0][0];
        let ratios = stuff.conducts.iter().flatten().map(|v| v / size).chain([stuff.stores, stuff.melts.map_or(0.0, |melts| melts.takes)]).collect();
        StudyStuff { size, ratios, density: 1.0 }
    };
    // The rest of the surface ends where a load begins, so that place is in the name of whatever holds the rest.
    let loads = study.loads.iter().map(|load| format!("{:?} {:?}", load.on, model.found(&load.on))).collect::<Vec<_>>().join("\n");
    let held = study.held.iter().map(|held| match held.on {
        StudyPlace::All if !study.loads.is_empty() => Some(super::keep::Namer::new("rest").text(&loads).done()),
        _ => model.found(&held.on),
    });
    StudyPart {
        shape: model.name(),
        grid: 0.0,
        stuff: stuff.iter().map(of).collect(),
        places: held.chain(study.loads.iter().map(|load| model.found(&load.on))).collect(),
        judged_by: vec![],
        scripts: [0; 16],
        rest: [0; 16],
    }
}

impl OnGrid<'_> {
    fn work(&self, good: f64) -> Work<'_> {
        // Ice that melts and surfaces that radiate make a new problem of every round, which is more to hand over than to solve.
        let is_new = self.stuff.iter().any(|stuff| stuff.melts.is_some()) || self.study.held.iter().any(|held| held.how == StudyHold::Radiates);
        Work { runner: if is_new { &Cpu } else { self.runner }, stop: self.stop, good }
    }

    /// The place of each hold and of each load on the surface. What radiates and what air passes are the same surface, so
    /// neither takes it from the other.
    fn places(&self) -> Result<(Vec<Mesh>, Vec<Option<Mesh>>), StudyFault> {
        let (held, loads) = (&self.study.held, &self.study.loads);
        let find = |leaves: StudyHold| -> Result<Vec<(usize, Mesh)>, StudyFault> {
            let is_inside = |i: usize| i >= held.len() && self.model.whole(&loads[i - held.len()].on).is_some();
            let takes_part = |i: &usize| held.get(*i).is_none_or(|h| rules::is_looked_for(takes(h.how), takes(leaves))) && !is_inside(*i);
            let which: Vec<usize> = (0..held.len() + loads.len()).filter(takes_part).collect();
            let places: Vec<&StudyPlace> = which.iter().map(|i| held.get(*i).map_or_else(|| &loads[*i - held.len()].on, |h| &h.on)).collect();
            let called = |at: usize| match which[at].checked_sub(held.len()) {
                None => format!("held {}", which[at] + 1),
                Some(load) => format!("load “{}”", loads[load].name),
            };
            Ok(which.iter().copied().zip(self.model.places(&places, &called, self.side)?).collect())
        };
        let mut holds = vec![Mesh::default(); held.len()];
        let mut sources = vec![None; loads.len()];
        for (i, place) in find(StudyHold::Radiates)? {
            match i.checked_sub(held.len()) {
                None => holds[i] = place,
                Some(load) => sources[load] = Some(place),
            }
        }
        if held.iter().any(|h| h.how == StudyHold::Radiates) {
            for (i, place) in find(StudyHold::Film)? {
                if held.get(i).is_some_and(|h| h.how == StudyHold::Radiates) {
                    holds[i] = place;
                }
            }
        }
        Ok((holds, sources))
    }

    /// The films with the temperatures that this study says.
    fn films(&self, ready: &Ready) -> Vec<Film> {
        let mut films = ready.problem.film.clone();
        for (held, range) in self.study.held.iter().zip(&ready.films) {
            films[range.clone()].iter_mut().for_each(|film| film.toward = held.amount[0]);
        }
        films
    }

    /// 1 W at a load's place, or times `watts`.
    fn source(&self, ready: &Ready, load: usize, watts: f64) -> Result<Vec<Load>, Failed> {
        let problem = &ready.problem;
        let sources = match self.sources.get() {
            Some(sources) => sources,
            None => {
                let found = self.places()?.1;
                self.sources.get_or_init(|| found)
            }
        };
        if let Some(place) = &sources[load] {
            return Ok(heat::warmed(&study_shares(place, &problem.grid, &problem.fill)?, watts));
        }
        let inside = self.model.whole(&self.study.loads[load].on).unwrap_or_default();
        let share = |i: usize| ready.made_of[usize::from(problem.region[i])].iter().filter(|(part, _)| inside.contains(part)).map(|(_, share)| share).sum::<f64>();
        let full = |i: usize| f64::from(problem.fill.full[i]) * share(i);
        let volume = (0..problem.fill.cubes.len()).map(full).sum::<f64>() * problem.grid.side.powi(3);
        if volume <= 0.0 {
            return Err(Refusal::Empty.into());
        }
        let each: Vec<f64> = (0..problem.fill.cubes.len()).map(|i| share(i) * watts / volume).collect();
        Ok(heat::made(problem, &each)?)
    }

    /// How warm each node is at the start, above the room. A node between two parts has what both bring to it.
    fn start(&self, ready: &Ready) -> Result<Vec<f64>, Failed> {
        let mut starts = vec![None; self.stuff.len()];
        // On a part by its name comes after all of it.
        let mut held: Vec<_> = self.study.held.iter().filter(|held| held.how == StudyHold::Starts).collect();
        held.sort_by_key(|held| held.on != StudyPlace::All);
        for held in held {
            let Some(parts) = self.model.whole(&held.on) else {
                return Err(StudyFault::one("“starts” is on all of it or on a part by its name, and not on a place of its surface.").into());
            };
            parts.iter().for_each(|part| starts[*part] = held.amount.first().copied());
        }
        let starts: Vec<f64> = starts.into_iter().map(|start| start.unwrap_or(self.room)).collect();
        let region = |i: usize| usize::from(ready.problem.region[i]);
        let brings = |(part, share): &(usize, f64)| share * self.stuff[*part].stores * (starts[*part] - self.room);
        let stores = heat::lumped(&ready.problem, &ready.nodes, |i| ready.stores[region(i)])?;
        let holds = heat::lumped(&ready.problem, &ready.nodes, |i| ready.made_of[region(i)].iter().map(brings).sum())?;
        Ok(holds.iter().zip(&stores).map(|(holds, stores)| if *stores > 0.0 { holds / stores } else { 0.0 }).collect())
    }

    /// The solve is made better until the bound on its error is a small enough share of how warm it gets.
    fn steady(&self, ready: &Ready, problem: &Problem, from: Option<&Warm>, good: f64) -> Result<Warm, Failed> {
        let pushes = problem.films_on(&ready.nodes)?.1;
        let acts: Vec<f64> = problem.loads_on(&ready.nodes)?.iter().zip(&pushes).map(|(load, push)| load + push).collect();
        let mut from = from.filter(|from| from.last().len() == ready.nodes.len()).map(|from| answer(ready, from.last()));
        let mut limits = ready.limits.lock().unwrap_or_else(PoisonError::into_inner);
        // Never less, so that heat in and heat out agree as well.
        let mut ask = (good * 0.1).min(1e-6);
        let mut steps = 0;
        loop {
            let now = match limits.as_mut() {
                Some(limits) => limits.steady(acts.clone(), from.as_ref(), self.work(ask))?,
                None => heat::steady(problem, from.as_ref(), self.work(ask))?,
            };
            steps += now.steps;
            let size = now.field.iter().fold(0.0_f64, |most, v| most.max(v.abs()));
            // Without a bound, what is left of the load stands for the error, and the result says that nothing is proved.
            let off = match limits.as_mut() {
                Some(limits) => limits.off(&acts, &now, self.work(1e-2))?.into_iter().fold(0.0, worse),
                None => 10.0 * now.residual * size,
            };
            let Some(next) = asks_next(off, good * size, ask, LEAST) else {
                return Ok(Warm { off, is_proved: limits.is_some(), frozen: None, keeps: 0.0, radiates: vec![], steps, residual: now.residual, frames: vec![now.field] });
            };
            ask = next;
            from = Some(now);
        }
    }

    /// Follows it twice, the second time with steps half as long. What that changes is about what is still missing, so it is
    /// added once more. One run needs many more steps for the same.
    fn over_time(&self, ready: &Ready, problem: &Problem, start: Vec<f64>, seconds: f64, good: f64) -> Result<Warm, Failed> {
        let mut ask = good * 1e-3;
        loop {
            let once = self.follow(ready, problem, &start, seconds, self.steps, ask)?;
            let twice = self.follow(ready, problem, &start, seconds, 2 * self.steps, ask)?;
            let (warm, size) = self.add(ready, &[(&twice, 2.0), (&once, -1.0)])?;
            match asks_next(warm.off, good * size, ask, LEAST) {
                Some(next) => ask = next,
                None => return Ok(warm),
            }
        }
    }

    fn follow(&self, ready: &Ready, problem: &Problem, start: &[f64], seconds: f64, steps: usize, ask: f64) -> Result<Warm, Failed> {
        let stores = &ready.stores;
        let holds = heat::lumped(problem, &ready.nodes, |i| stores[usize::from(problem.region[i])])?;
        let mut frames: Vec<Vec<f64>> = vec![];
        let mut before = (0.0, start.to_vec());
        let mut keeps = 0.0;
        let end = heat::follow(problem, stores, answer(ready, start), &heat::step_sizes(seconds, steps), true, self.work(ask), &mut |now| {
            // Pictures are evenly spread, and steps are not.
            while frames.len() <= MOMENTS {
                let at = seconds * frames.len() as f64 / MOMENTS as f64;
                if at > now.seconds * (1.0 + 1e-9) {
                    break;
                }
                let long = now.seconds - before.0;
                let share = if long > 0.0 { ((at - before.0) / long).min(1.0) } else { 1.0 };
                frames.push(before.1.iter().zip(&now.warm.field).map(|(a, b)| a + share * (b - a)).collect());
            }
            if now.seconds > before.0 {
                let more = now.warm.field.iter().zip(&before.1).zip(&holds).map(|((now, before), holds)| holds * (now - before));
                keeps = more.sum::<f64>() / (now.seconds - before.0);
                before = (now.seconds, now.warm.field.clone());
            }
        })?;
        let mut warm = Warm { off: 0.0, is_proved: end.off.is_some(), frozen: None, keeps, radiates: vec![], steps: end.warm.steps, residual: end.warm.residual, frames };
        warm.off = end.off.unwrap_or_else(|| 10.0 * end.warm.residual * warm.size());
        Ok(warm)
    }

    fn found(&self, ready: &Ready, drawn: &[Drawn], answer: StudyAnswer<Warm>) -> Result<Found, Failed> {
        let StudyAnswer { mix, answer: warm, off: share_off } = answer;
        let problem = &ready.problem;
        let last = warm.last();
        // In the middle of full cubes and on the surface. A corner of a cube may lie outside the part.
        let mut spots: Vec<([f64; 3], f64)> = vec![];
        for (cube, full) in problem.fill.cubes.iter().zip(&problem.fill.full) {
            if *full > 0.999 {
                for node in problem.grid.corners(*cube) {
                    spots.extend(ready.nodes.binary_search(&node).ok().map(|i| (problem.grid.at(node), last[i])));
                }
            }
        }
        for part in drawn {
            spots.extend(part.points.iter().copied().zip(part.values(last)).filter(|(_, v)| v.is_finite()));
        }
        let pick = |is_better: fn(f64, f64) -> bool| spots.iter().copied().reduce(|best, spot| if is_better(spot.1, best.1) { spot } else { best });
        let none = || StudyFault::one("The part is too thin for this grid.");
        let hottest = pick(|a, b| a > b).ok_or_else(none)?;
        let coldest = pick(|a, b| a < b).ok_or_else(none)?;
        let times = |load: &super::StudyLoad| match self.study.mixes.iter().find(|m| Some(&m.name) == mix.as_ref()) {
            Some(mix) => mix.of.iter().find(|portion| portion.load == load.name).map_or(0.0, |portion| portion.times),
            None => 1.0,
        };
        let put_in: f64 = self.study.loads.iter().map(|load| times(load) * load.amount[0]).sum();
        let films = self.films(ready);
        let film = |film: &Film| ready.nodes.binary_search(&film.node).map_or(0.0, |i| film.pull * self.size * (last[i] + self.room - film.toward));
        let flows: Vec<f64> = ready.films.iter().map(|range| films[range.clone()].iter().map(film).sum()).chain(warm.radiates.iter().copied()).collect();
        let gives: f64 = flows.iter().map(|flow| flow.max(0.0)).sum();
        let most: f64 = ready.films.iter().flat_map(|range| &problem.film[range.clone()]).map(|film| film.pull * self.size).sum();
        let flowing: f64 = if self.study.seconds.is_some() { most * warm.size() } else { 0.0 };
        let through = (put_in.abs() + warm.keeps.abs() + flows.iter().map(|flow| flow.abs()).sum::<f64>()) / 2.0;
        let left = put_in - warm.keeps - flows.iter().sum::<f64>();
        Ok(Found { mix, share_off, hottest, coldest, gives, flows: flowing.max(gives), imbalance: if through > 0.0 { (left / through).abs() } else { 0.0 }, warm })
    }

    fn drawn(&self, ready: &Ready) -> Vec<Drawn> {
        let problem = &ready.problem;
        let one = |body: &usize| {
            let shape = self.model.bodies[*body].drawn(self.longest());
            let mut kept = vec![];
            for (place, held) in &ready.kept {
                let degrees = self.study.held[*held].amount[0];
                let points = shape.surface.points.iter().zip(&shape.facing).enumerate();
                kept.extend(points.filter(|(_, (at, facing))| place.has(**at, **facing)).map(|(i, _)| (i, degrees - self.room)));
            }
            Drawn { body: *body, from: StudyPoints::new(&shape, &problem.grid, &problem.fill, &ready.nodes), kept, points: shape.surface.points }
        };
        self.model.looked.iter().map(one).collect()
    }

    /// Millimetres.
    fn longest(&self) -> f64 {
        2e3 * self.side
    }

    fn outcome(&self, study: u64, (ready, drawn, found): OneGrid, moved: Option<Vec<Moved>>, assumed: Vec<String>) -> StudyOutcome {
        // A surface that radiates has no proved bound, and neither has a law that differs by direction over time.
        let is_proved = found.iter().all(|found| found.warm.is_proved);
        let (mut findings, mut fields) = (vec![], vec![]);
        for (i, found) in found.iter().enumerate() {
            let moved = moved.as_ref().map(|moved| moved[i]);
            let kelvin = is_proved.then_some(found.warm.off);
            let row = |name: &str, value: f64, unit, solver: Option<f64>, grid: Option<f64>, at: Option<[f64; 3]>| {
                let share = |by: Option<f64>| by.map(|by| if by == 0.0 { 0.0 } else { by / value.abs() }).filter(|share| share.is_finite());
                let off = StudyOff { solver: share(solver), grid: share(grid) };
                let limits = self.study.expect.iter().filter(|limit| limit.what == name).collect::<Vec<_>>();
                let one = |limit| StudyFinding {
                    name: name.into(),
                    mix: found.mix.clone(),
                    value,
                    unit,
                    off,
                    range: None,
                    sure: study_sure(value, off.whole()),
                    at: at.map(study_spot),
                    limit,
                };
                if limits.is_empty() { vec![one(None)] } else { limits.into_iter().map(|limit| one(Some(study_against(value, off.whole(), limit)))).collect() }
            };
            findings.extend(row("hottest", found.hottest.1 + self.room, StudyUnit::Celsius, kelvin, moved.map(|m| m.hottest), Some(found.hottest.0)));
            findings.extend(row("coldest", found.coldest.1 + self.room, StudyUnit::Celsius, kelvin, moved.map(|m| m.coldest), Some(found.coldest.0)));
            // No bound is proved for a flow.
            findings.extend(row("gives_off", found.gives, StudyUnit::Watt, None, moved.map(|m| m.gives), None));
            if let Some(frozen) = found.warm.frozen {
                findings.extend(row("frozen", frozen, StudyUnit::Times, None, moved.map(|m| m.frozen), None));
            }
            fields.push(self.field(&ready, found, &drawn));
        }
        let most = |of: &dyn Fn(&Found) -> f64| found.iter().map(of).fold(0.0, f64::max);
        let check = StudyCheck {
            imbalance: most(&|found| found.imbalance),
            residual: most(&|found| found.warm.residual),
            off: is_proved.then(|| found.iter().map(|found| found.share_off).try_fold(0.0_f64, |most, off| Some(most.max(off?)))).flatten(),
            steps: found.iter().map(|found| found.warm.steps).max().unwrap_or(0),
        };
        StudyOutcome { study, findings, fields, longest: self.longest(), check, found: vec![], assumed }
    }

    fn field(&self, ready: &Ready, found: &Found, drawn: &[Drawn]) -> StudyField {
        let mut parts: Vec<StudyPartField> = self.model.bodies.iter().map(|_| StudyPartField { on_surface: vec![], moves: None }).collect();
        let mut inside: Option<super::StudyInside> = None;
        for frame in &found.warm.frames {
            for part in drawn {
                parts[part.body].on_surface.extend(study_bytes(part.values(frame).into_iter().map(|v| v + self.room)));
            }
            let degrees: Vec<f64> = frame.iter().map(|v| v + self.room).collect();
            let now = study_inside(&ready.problem.grid, &ready.problem.fill, &ready.nodes, &degrees);
            match &mut inside {
                Some(inside) => inside.values.extend(now.values),
                None => inside = Some(now),
            }
        }
        let frames = found.warm.frames.len() as u32;
        StudyField { name: "hottest".into(), mix: found.mix.clone(), unit: StudyUnit::Celsius, frames, top: None, parts, inside }
    }
}

fn takes(how: StudyHold) -> Takes {
    match how {
        StudyHold::Film => Takes::Film,
        StudyHold::Radiates => Takes::Radiates,
        StudyHold::Starts => Takes::Starts,
        _ => Takes::Other,
    }
}

/// No solve is asked for less than this share of its load.
const LEAST: f64 = 1e-11;

fn answer(ready: &Ready, field: &[f64]) -> Answer {
    Answer { nodes: ready.nodes.clone(), field: field.to_vec(), steps: 0, residual: 0.0 }
}

impl StudySolver for OnGrid<'_> {
    type Ready = Ready;
    type Answer = Warm;
    type Error = Failed;

    fn prepare(&self) -> Result<Ready, Failed> {
        let (holds, sources) = self.places()?;
        self.sources.get_or_init(|| sources);
        let gridded = self.model.on_grid(self.side)?;
        // Where two parts meet in a cube, heat goes through one and then the other, so what holds it back adds up.
        let conducts = |of: &Vec<(usize, f64)>| match of[..] {
            [(part, _)] => self.stuff[part].conducts,
            _ => std::array::from_fn(|i| std::array::from_fn(|j| if i == j { 1.0 / of.iter().map(|(part, share)| share / self.stuff[*part].conducts[i][i]).sum::<f64>() } else { 0.0 })),
        };
        let material = gridded.made_of.iter().map(|of| Values::Flux(conducts(of).map(|row| row.map(|v| v / self.size)))).collect();
        let stores = gridded.made_of.iter().map(|of| of.iter().map(|(part, share)| share * self.stuff[*part].stores).sum()).collect();
        let (grid, fill, region) = (gridded.grid, gridded.fill, gridded.region);
        let mut problem = Problem { grid, fill, region, physics: Physics::Flux, material, held: vec![], loads: vec![], film: vec![] };
        let (mut films, mut kept, mut radiating) = (vec![], vec![], vec![]);
        for (i, (held, place)) in self.study.held.iter().zip(holds).enumerate() {
            let first = problem.film.len();
            match (held.how, held.amount.as_slice()) {
                _ if place.triangles.is_empty() => {}
                (StudyHold::Temperature, [degrees]) => {
                    let more = heat::kept(&place, &problem, *degrees)?;
                    problem.film.extend(more);
                    kept.push((StudyOn::new(place), i));
                }
                (StudyHold::Film, [degrees, takes]) => {
                    let shares = study_shares(&place, &problem.grid, &problem.fill)?;
                    problem.film.extend(heat::films(&shares, takes / self.size, *degrees));
                }
                (StudyHold::Radiates, [_, share]) => radiating.push((place, *share)),
                _ => {}
            }
            // Another temperature is no reason to prepare all of this again, so none may stay in it.
            problem.film[first..].iter_mut().for_each(|film| film.toward = 0.0);
            films.push(first..problem.film.len());
        }
        let is_steady = self.study.seconds.is_none() && radiating.is_empty();
        let limits = if is_steady { heat::bound_at_rest(&problem, self.work(1e-3))? } else { None };
        let nodes = problem.nodes();
        Ok(Ready { problem, made_of: gridded.made_of, stores, nodes, films, radiating, kept, limits: Mutex::new(limits) })
    }

    fn solve(&self, ready: &Ready, what: &StudySolve, from: Option<&Warm>, good: f64) -> Result<StudySolved<Warm>, Failed> {
        let mut problem = ready.problem.clone();
        problem.film = self.films(ready);
        // Everything counts from the coldest thing named, so that a load alone finds 0 all around it.
        let toward = |film: &mut Film, is_imposed: bool| film.toward = if is_imposed { film.toward - self.room } else { 0.0 };
        let mut start = vec![0.0; ready.nodes.len()];
        match what {
            StudySolve::Imposed => {
                problem.film.iter_mut().for_each(|film| toward(film, true));
                if self.study.seconds.is_some() {
                    start = self.start(ready)?;
                }
            }
            StudySolve::Load { index, direction } => {
                problem.film.iter_mut().for_each(|film| toward(film, false));
                problem.loads = self.source(ready, *index, direction[0])?;
            }
            StudySolve::Whole { times } => {
                for (index, (load, times)) in self.study.loads.iter().zip(times).enumerate() {
                    if *times != 0.0 {
                        problem.loads.extend(self.source(ready, index, load.amount[0] * times)?);
                    }
                }
                let warm = match self.study.seconds {
                    Some(seconds) => self.freezing(ready, &problem, seconds)?,
                    None => self.radiating(ready, &problem)?,
                };
                return Ok(self.solved(warm));
            }
        }
        let is_nothing = start.iter().all(|v| *v == 0.0) && problem.loads.is_empty() && problem.film.iter().all(|film| film.toward == 0.0);
        let frames = if self.study.seconds.is_some() { MOMENTS + 1 } else { 1 };
        let warm = match self.study.seconds {
            _ if is_nothing => Warm { frames: vec![start; frames], off: 0.0, is_proved: true, frozen: None, keeps: 0.0, radiates: vec![], steps: 0, residual: 0.0 },
            None => self.steady(ready, &problem, from, good)?,
            Some(seconds) => self.over_time(ready, &problem, start, seconds, good)?,
        };
        Ok(self.solved(warm))
    }

    fn add(&self, ready: &Ready, parts: &[(&Warm, f64)]) -> Result<(Warm, f64), Failed> {
        let frames = parts.iter().map(|(warm, _)| warm.frames.len()).max().unwrap_or(1);
        let mut sum = Warm { frames: vec![vec![0.0; ready.nodes.len()]; frames], off: 0.0, is_proved: true, frozen: None, keeps: 0.0, radiates: vec![], steps: 0, residual: 0.0 };
        for (warm, times) in parts.iter().filter(|(_, times)| *times != 0.0) {
            for (sum, frame) in sum.frames.iter_mut().zip(&warm.frames) {
                sum.iter_mut().zip(frame).for_each(|(sum, value)| *sum += times * value);
            }
            sum.off += times.abs() * warm.off * (1.0 + 1e-15);
            sum.is_proved &= warm.is_proved;
            sum.keeps += times * warm.keeps;
            sum.steps += warm.steps;
            sum.residual = sum.residual.max(warm.residual);
            sum.frozen = sum.frozen.or(warm.frozen);
            if !warm.radiates.is_empty() {
                sum.radiates.clone_from(&warm.radiates);
            }
        }
        let size = sum.size();
        Ok((sum, size))
    }
}

impl OnGrid<'_> {
    fn radiating(&self, ready: &Ready, problem: &Problem) -> Result<Warm, Failed> {
        let surfaces: Vec<Radiating> = ready.radiating.iter().map(|(surface, emits)| Radiating { surface, emits: *emits }).collect();
        let mut rooms = self.study.held.iter().filter(|held| held.how == StudyHold::Radiates).map(|held| held.amount[0]);
        let room = rooms.next().unwrap_or(self.room);
        if rooms.any(|other| other != room) {
            return Err(StudyFault::one("Surfaces radiate into one room, so give all of them the same temperature round them.").into());
        }
        let found = heat::radiate(problem, &surfaces, room, None, self.work(1e-7))?;
        let field = found.warm.field.iter().map(|v| v - self.room).collect();
        Ok(Warm { frames: vec![field], off: found.moved, is_proved: false, frozen: None, keeps: 0.0, radiates: found.gives, steps: found.warm.steps, residual: found.warm.residual })
    }

    /// Water that freezes, and what is round it. Temperatures are in °C here.
    fn freezing(&self, ready: &Ready, problem: &Problem, seconds: f64) -> Result<Warm, Failed> {
        let keeps = |of: &Vec<(usize, f64)>| {
            let mut keeps = Keeps { stores: 0.0, melts: None };
            for (part, share) in of {
                match self.stuff[*part].melts {
                    None => keeps.stores += share * self.stuff[*part].stores,
                    Some(melts) => {
                        let before = keeps.melts.map_or((0.0, [0.0; 2]), |melts| (melts.takes, melts.stores));
                        let stores = [0, 1].map(|phase| before.1[phase] + share * melts.stores[phase]);
                        // In a cube that something else shares, heat goes through both one after the other.
                        let holds_back: f64 = of
                            .iter()
                            .map(|(part, share)| share / self.stuff[*part].melts.map_or(self.stuff[*part].conducts[0][0], |melts| melts.liquid))
                            .sum();
                        keeps.melts = Some(Melts { takes: before.0 + share * melts.takes, stores, liquid: 1.0 / holds_back, ..melts });
                    }
                }
            }
            keeps
        };
        let keeps: Vec<Keeps> = ready.made_of.iter().map(keeps).collect();
        let start: Vec<f64> = self.start(ready)?.iter().map(|v| v + self.room).collect();
        // As many steps between two pictures each time.
        let each = (2 * self.steps).div_ceil(MOMENTS);
        let step = seconds / (each * MOMENTS) as f64;
        let mut frames = vec![];
        let (mut count, mut held, mut stored) = (0, 0.0, 0.0);
        let end = heat::melt(problem, &keeps, &answer(ready, &start), step, each * MOMENTS, self.work(1e-6), &mut |now| {
            if count % each == 0 {
                frames.push(now.warm.field.iter().map(|v| v - self.room).collect());
            }
            let heat = now.heat.iter().sum::<f64>();
            stored = (heat - held) / step;
            held = heat;
            count += 1;
        })?;
        let water = |i: usize| keeps[usize::from(problem.region[i])].melts.map_or(0.0, |melts| melts.takes);
        let water = heat::lumped(problem, &ready.nodes, water)?;
        let ice: f64 = water.iter().zip(&end.liquid).map(|(water, liquid)| water * (1.0 - liquid)).sum();
        let all: f64 = water.iter().sum();
        Ok(Warm {
            frames,
            off: 0.0,
            is_proved: false,
            frozen: (all > 0.0).then(|| ice / all),
            keeps: stored,
            radiates: vec![],
            steps: end.warm.steps,
            residual: end.warm.residual,
        })
    }

    fn solved(&self, warm: Warm) -> StudySolved<Warm> {
        let numbers: usize = warm.frames.iter().map(Vec::len).sum();
        let size = warm.size();
        StudySolved { bytes: 8 * numbers as u64 + 200, off: warm.off, size, answer: warm }
    }
}
