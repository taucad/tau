//! Works out a study of strength: its places become what holds a part and what pulls at it, each load is solved by itself
//! and kept, and each mix of them is looked at closely where the part is stressed hardest ([`crate::strength`]).
//!
//! Nothing here decides: it splits a study into its warmth and its loads, solves, adds up and finds the words. Whether a part takes
//! its load, when a solve is good enough and what is too hot to be judged are rules in `protocol/strength.rs`.

use std::sync::Arc;

use super::keep::Namer;
use super::solid::{study_loaded, study_stuff, study_times, study_volume};
use super::{
    Study, StudyAnswer, StudyBound, StudyCause, StudyCheck, StudyFault, StudyField, StudyFinding, StudyHeat, StudyHold, StudyKeep, StudyKind, StudyLimit,
    StudyModel, StudyOff, StudyOutcome, StudyPart, StudyPartField, StudyPlace, StudySolve, StudySolved, StudySolver, StudyStuff,
    StudyUnit, StudyWarmth, study_against, study_sure, study_bytes, study_inside, study_on_points, study_plan, study_refused, study_spot,
};
use crate::analysis::{Answer, Grid, Part, Physics, Refusal, Runner, Stop, Values, Warm, check, drawn, grows, inside, near, solve};
use crate::materials::{Family, Material};
use crate::protocol::{StrengthState, strength_again, strength_met, strength_warm};
use crate::strength::{GivesWay, Hardest, Heated, Lasts, Loaded, Strength, Stuff, Work, even, ends, wider};

/// More than this makes a study slow and no better, because the hardest place gets a finer grid of its own.
const BYTES: u64 = 24 << 20;
/// How far off the sum of a mix may be. The rest of the study's accuracy is for the grid.
const SUMS: f64 = 2e-3;
/// Of a study's accuracy, what a closer look at the hardest place may still change.
const LOOKS: f64 = 0.6;
/// Studies of strength, with the answers that are kept from one to the next.
pub struct StudyStrength {
    keep: StudyKeep<Ready, Bent>,
    /// How the last warmth moved the part. The next one is often near.
    warmed: Option<Bent>,
    bytes: u64,
}

/// How a part moves under one load.
pub(super) struct Bent {
    fine: Answer,
    /// With cubes twice as wide. `None` where the part is too thin for them.
    rough: Option<Answer>,
    /// The load on each value of `fine`, in newtons.
    acts: Vec<f64>,
    is_proved: bool,
    /// What no holding force and no load make up for, as a share of the load.
    unanswered: f64,
}

impl Bent {
    /// The root of the work that its load does.
    fn energy(&self) -> f64 {
        self.acts.iter().zip(&self.fine.field).map(|(a, v)| a * v).sum::<f64>().max(0.0).sqrt()
    }
}

/// Nothing of a load is in here, because this is kept from one study to the next.
pub(super) struct Ready {
    grid: Grid,
}

pub(super) struct OnGrid<'a> {
    pub study: &'a Study,
    pub model: &'a StudyModel<'a>,
    pub stuff: &'a Stuff,
    /// The study's loads as they are written, on the material as it is.
    pub part: &'a Loaded,
    /// For each mix, or one for all of them.
    pub heated: Vec<Heated>,
    /// What the material is divided by.
    pub size: f64,
    /// Metres.
    pub side: f64,
    pub runner: &'a dyn Runner,
    pub stop: &'a Stop,
}

pub(super) enum Failed {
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

impl StudyStrength {
    /// `bytes` are for the grids and for the answers that are kept, together.
    pub fn new(bytes: u64) -> Self {
        Self { keep: StudyKeep::new(bytes / 4), warmed: None, bytes: (bytes / 4).min(BYTES) }
    }

    /// Solves that were done since the start, and answers that were added up from kept ones.
    pub fn counts(&self) -> (u32, u32) {
        (self.keep.count.solved + self.keep.count.improved, self.keep.count.added)
    }

    /// For a memory warning.
    pub fn clear(&mut self) {
        self.keep.clear();
        self.warmed = None;
    }

    /// Answers a study that [`super::study_problems`] finds nothing wrong with. `heat` works out how warm the part is.
    pub fn answer(&mut self, study: &Study, model: &StudyModel, heat: &mut StudyHeat, runner: &dyn Runner, stop: &Stop) -> Result<StudyOutcome, StudyFault> {
        let warmth = warmth(study)?;
        let asked = without_warmth(study);
        if asked.held.is_empty() {
            return Err(StudyFault::one("Nothing holds the part. Say in “held” where it is held."));
        }
        let mut assumed = vec![];
        let body = model.single()?;
        let (stuff, made_of) = study_stuff(&asked, body, &mut assumed)?;
        let hot = match &warmth {
            Some(warmth) => Some(Hot::new(study, warmth, &stuff, heat.answered(warmth, model, runner, stop)?, made_of)?),
            None => None,
        };
        let side = match study.grid {
            Some(side) => side / 1e3,
            None => model.finest(Physics::Solid, self.bytes).map_err(|refusal| study_refused(&refusal))?,
        };
        let side = study_loaded(&asked, model, &stuff, side)?.side(side);
        let part = part(&asked, model, &stuff);
        let mut plan = study_plan(&asked, &StudyPart { grid: side * 1e3, ..part.clone() });
        plan.be_within(SUMS);
        let size = if plan.asked.divides { stuff.young } else { 1.0 };
        let loaded = study_loaded(&asked, model, &stuff, side)?;
        let mut name = study_plan(&asked, &StudyPart { grid: study.grid.unwrap_or(0.0), ..part }).name();
        let mut heated = vec![];
        if let Some(hot) = &hot {
            hot.said(study, &mut assumed);
            heated = hot.heated(asked.mixes.len().max(1));
            name = Namer::new("warm").numbers(&[hot.grows, hot.rest]).count(name as usize).count(hot.outcome.study as usize).short();
        }
        let solver = OnGrid { study: &asked, model, stuff: &stuff, part: &loaded, heated, size, side, runner, stop };
        let answers = self.keep.answers(&plan, &solver)?;
        let ready = self.keep.prepared(&plan, &solver)?;
        let mut outcome = solver.outcome(name, &ready, answers, &mut self.warmed, assumed)?;
        if let Some(hot) = hot {
            outcome.findings.extend(hot.outcome.findings.into_iter().filter(|finding| WARM.contains(&finding.name.as_str())));
        }
        Ok(outcome)
    }
}

/// What a study of strength also says when the part is warm.
const WARM: [&str; 2] = ["hottest", "coldest"];
/// As warm as a room, where nothing says otherwise.
const ROOM: f64 = 20.0;

fn is_warmth(how: StudyHold) -> bool {
    !matches!(how, StudyHold::Fixed | StudyHold::Slides)
}

/// The study of heat that is in one of strength.
fn warmth(study: &Study) -> Result<Option<Study>, StudyFault> {
    let is_ours = |limit: &&StudyLimit| WARM.contains(&limit.what.as_str());
    let takes = |how| is_warmth(how) && how != StudyHold::Starts;
    let is_warm = study.held.iter().any(|held| takes(held.how)) || study.loads.iter().any(|load| load.what == StudyCause::Warmth);
    if !is_warm {
        if let Some(limit) = study.expect.iter().find(is_ours) {
            return Err(StudyFault::one(format!("“{}” needs something that warms or cools the part, such as “temperature” or “film” in “held”.", limit.what)));
        }
        if study.held.iter().any(|held| held.how == StudyHold::Starts) || study.seconds.is_some() {
            return Err(StudyFault::one("“starts” and “seconds” need something that warms or cools the part, such as “temperature” or “film” in “held”."));
        }
        return Ok(None);
    }
    let loads: Vec<_> = study.loads.iter().filter(|load| load.what == StudyCause::Warmth).cloned().collect();
    let warmth = Study {
        kind: StudyKind::Heat,
        law: vec![],
        // Without time it does not matter where it started.
        held: study.held.iter().filter(|held| is_warmth(held.how) && (study.seconds.is_some() || held.how != StudyHold::Starts)).cloned().collect(),
        mixes: if loads.is_empty() { vec![] } else { only(study, |cause| cause == StudyCause::Warmth) },
        loads,
        expect: study.expect.iter().filter(is_ours).cloned().collect(),
        grid: None,
        ..study.clone()
    };
    let problems = super::study_problems(&Study { mixes: vec![], own: vec![], ..warmth.clone() });
    if problems.is_empty() { Ok(Some(warmth)) } else { Err(StudyFault::Problems { problems }) }
}

/// The same study in the cold.
fn without_warmth(study: &Study) -> Study {
    Study {
        held: study.held.iter().filter(|held| !is_warmth(held.how)).cloned().collect(),
        loads: study.loads.iter().filter(|load| load.what != StudyCause::Warmth).cloned().collect(),
        mixes: only(study, |cause| cause != StudyCause::Warmth),
        expect: study.expect.iter().filter(|limit| !WARM.contains(&limit.what.as_str())).cloned().collect(),
        seconds: None,
        ..study.clone()
    }
}

/// The mixes with only some of their loads.
fn only(study: &Study, takes: impl Fn(StudyCause) -> bool) -> Vec<super::StudyMix> {
    let is_in = |name: &str| study.loads.iter().any(|load| load.name == name && takes(load.what));
    study.mixes.iter().map(|mix| super::StudyMix { name: mix.name.clone(), of: mix.of.iter().filter(|portion| is_in(&portion.load)).cloned().collect() }).collect()
}

/// How warm the part is.
struct Hot {
    outcome: StudyOutcome,
    warmth: Arc<StudyWarmth>,
    grows: f64,
    family: Family,
    /// Where the part has no stress, in °C.
    rest: f64,
    hottest: f64,
    /// See [`Heated::off`].
    off: Option<f64>,
}

impl Hot {
    fn new(study: &Study, warmth: &Study, stuff: &Stuff, (outcome, warm): (StudyOutcome, StudyWarmth), made_of: &Material) -> Result<Self, StudyFault> {
        let Some(grows) = stuff.grows else {
            return Err(StudyFault::one(format!("Nobody knows how much {} grows when it gets warm. Name another material with “material”.", made_of.name)));
        };
        let starts = study.held.iter().find(|held| held.how == StudyHold::Starts).and_then(|held| held.amount.first().copied());
        let coldest = warmth.held.iter().filter_map(|held| held.amount.first().copied()).fold(f64::INFINITY, f64::min);
        let rest = starts.unwrap_or(if study.seconds.is_some() { coldest } else { ROOM });
        let all = || warm.degrees.iter().flatten().copied();
        let (least, most) = (all().fold(f64::INFINITY, f64::min), all().fold(f64::NEG_INFINITY, f64::max));
        // What a temperature that is wrong by so much would do where nothing can give way to it.
        let wrong = outcome.findings.iter().filter(|finding| WARM.contains(&finding.name.as_str()));
        let wrong = wrong.map(|finding| Some(finding.value.abs() * (finding.off.grid? + finding.off.solver.unwrap_or(0.0)))).try_fold(0.0_f64, |most, off| Some(most.max(off?)));
        let sums = ROUGH[0] * (most - least) + ROUGH[1] * (most - rest).abs().max((least - rest).abs());
        let push = stuff.young * grows / (1.0 - stuff.poisson);
        let keeps = match made_of.family {
            Family::Metal => 150.0,
            Family::Glass | Family::Ceramic | Family::Stone => 300.0,
            _ => 45.0,
        };
        Ok(Self { outcome, warmth: Arc::new(warm), grows, family: made_of.family, rest, hottest: most, off: strength_warm(most, keeps, wrong.map(|wrong| push * (wrong + sums))) })
    }

    fn said(&self, study: &Study, assumed: &mut Vec<String>) {
        for sentence in &self.outcome.assumed {
            if !assumed.contains(sentence) {
                assumed.push(sentence.clone());
            }
        }
        assumed.push(format!("At {} °C it was taken to have no stress of its own.", self.rest));
        if matches!(self.family, Family::Wood) {
            assumed.push("Wood grows several times more across its grain than along it. One value was taken for all directions.".into());
        }
        if self.off.is_none() {
            assumed.push(format!("It gets {:.0} °C hot. The strength in the table is that at room temperature, and nobody has said what is left of it.", self.hottest));
        }
        if study.seconds.is_some() {
            assumed.push("The stress is that at the end of “seconds”. On the way there it can have been higher.".into());
        }
        if !study.loads.iter().all(|load| load.what == StudyCause::Warmth) {
            assumed.push("“safety” counts the loads and the warmth together, both so many times.".into());
        }
    }

    fn heated(&self, mixes: usize) -> Vec<Heated> {
        let one = |mix: usize| {
            let (warmth, rest) = (Arc::clone(&self.warmth), self.rest);
            let above = move |at| warmth.degrees.get(mix).and_then(|degrees| warm_at(&warmth, degrees, at)).map_or(0.0, |degrees| degrees - rest);
            Heated { warm: Warm { growth: grows(self.grows), above: Arc::new(above) }, off: self.off }
        };
        // Where no warmth is in the mixes, it is the same in all of them.
        (0..mixes).map(|mix| one(mix.min(self.warmth.degrees.len().saturating_sub(1)))).collect()
    }
}

/// How many °C a place has. A cube goes on as far as the next one would, so that what is just outside is no colder or
/// warmer than the slope says.
fn warm_at(warmth: &StudyWarmth, degrees: &[f64], at: [f64; 3]) -> Option<f64> {
    let (grid, nodes) = (warmth.grid(), warmth.nodes());
    let corners = near(grid, warmth.fill(), at, [0.0; 3])?;
    let low = grid.at(corners[0].0);
    let within: [f64; 3] = std::array::from_fn(|x| ((at[x] - low[x]) / grid.side).clamp(-1.0, 2.0));
    let mut sum = 0.0;
    for (corner, (node, _)) in corners.iter().enumerate() {
        let share: f64 = (0..3).map(|x| if corner >> x & 1 == 1 { within[x] } else { 1.0 - within[x] }).product();
        sum += share * degrees.get(nodes.binary_search(node).ok()?)?;
    }
    Some(sum)
}

/// How far off sums over a warm part were at most: a share of how much warmer one place is than another, and of how much
/// warmer all of it is (`cargo run -p rev-zero-analysis --example holds`).
const ROUGH: [f64; 2] = [5e-3, 2e-4];

fn part(study: &Study, model: &StudyModel, stuff: &Stuff) -> StudyPart {
    let Values::Solid(table) = stuff.values() else { unreachable!("a solid") };
    // The rest of the surface ends where another place begins, so all the places are in the name of the rest.
    let all = study.held.iter().map(|held| &held.on).chain(study.loads.iter().map(|load| &load.on));
    let text = all.clone().map(|place| format!("{place:?} {:?}", model.found(place))).collect::<Vec<_>>().join("\n");
    let places = all.map(|place| match place {
        StudyPlace::All => Some(Namer::new("rest").text(&text).done()),
        _ => model.found(place),
    });
    let across = stuff.across.and_then(|across| across.breaks);
    StudyPart {
        shape: model.name(),
        grid: 0.0,
        stuff: vec![StudyStuff {
            size: stuff.young,
            ratios: table.iter().flatten().map(|v| v / stuff.young).collect(),
            density: stuff.density,
        }],
        places: places.collect(),
        judged_by: [stuff.yields, stuff.breaks, across].iter().map(|v| v.unwrap_or(-1.0)).chain(stuff.trials.iter().flatten().copied()).collect(),
        scripts: [0; 16],
        rest: [0; 16],
    }
}

impl OnGrid<'_> {
    pub fn work(&self, good: f64) -> Work<'_> {
        Work { runner: self.runner, stop: self.stop, good, settled: (LOOKS * self.study.accuracy).max(0.005) }
    }

    /// Solves for one load, in a material that is divided by the plan's size, until the bound on its error is small enough.
    fn bent(&self, part: &Part, grid: &Grid, before: Option<&Bent>, good: f64) -> Result<StudySolved<Bent>, Failed> {
        let problem = part.clone().snapped(grid).on(grid)?;
        let mut from = before.map(|before| before.fine.clone());
        let mut ask = (good * 1e-2).min(1e-5);
        let (fine, off, size, is_proved, acts) = loop {
            let now = solve(&problem, from.as_ref(), ask, self.runner, self.stop)?;
            let acts = problem.loads_on(&now.nodes)?;
            let work: f64 = acts.iter().zip(&now.field).map(|(a, v)| a * v).sum();
            let size = work.max(0.0).sqrt();
            // There is no bound for what is not alike in every direction. What is left of the load stands for it.
            let bound = match check(&problem, &now) {
                Err(Refusal::Unusable(_)) => None,
                other => Some(other?),
            };
            let gap = bound.and_then(|bound| Some((bound.most? - bound.least).max(0.0).sqrt()));
            let off = gap.unwrap_or(10.0 * now.residual * size);
            let less = (0.2 * good * size / off).powi(2);
            // Asked for more than rounding leaves room for, a solve ends with what there is.
            let again = if off <= good * size || now.residual > ask { None } else { strength_again(ask, less) };
            let Some(next) = again else { break (now, off, size, gap.is_some(), acts) };
            ask = next;
            from = Some(now);
        };
        // From an answer to the same question this takes no step.
        let first = before.and_then(|before| before.rough.as_ref());
        let rough = match part.clone().snapped(&wider(grid)).on(&wider(grid)).and_then(|problem| solve(&problem, first, 1e-4, self.runner, self.stop)) {
            Err(Refusal::Stopped) => return Err(Refusal::Stopped.into()),
            other => other.ok(),
        };
        let numbers = 2 * fine.field.len() + rough.as_ref().map_or(0, |rough| rough.field.len());
        Ok(StudySolved { answer: Bent { unanswered: fine.residual, fine, rough, acts, is_proved }, bytes: 8 * numbers as u64 + 1_000, off, size })
    }

    /// With what the warmth does on top.
    fn warmed(&self, ready: &Ready, heated: &Heated, cold: Bent, sums: Option<f64>, last: &mut Option<Bent>) -> Result<(Bent, Option<f64>), Failed> {
        let mut part = self.part.with(&vec![0.0; self.part.loads.len()]);
        part.warm = Some(heated.warm.clone());
        if let Values::Solid(table) = &mut part.material {
            table.iter_mut().flatten().for_each(|v| *v /= self.size);
        }
        let warm = self.bent(&part, &ready.grid, last.as_ref(), SUMS / 2.0)?;
        let is_cold = cold.fine.nodes.is_empty();
        let (sum, size) = if is_cold { self.sum(&[(&warm.answer, 1.0)])? } else { self.sum(&[(&cold, 1.0), (&warm.answer, 1.0)])? };
        let of_cold = if is_cold { Some(0.0) } else { sums.map(|share| share * cold.energy()) };
        *last = Some(warm.answer);
        Ok((sum, of_cold.map(|off| (off + warm.off) / size).filter(|share| share.is_finite())))
    }

    fn sum(&self, parts: &[(&Bent, f64)]) -> Result<(Bent, f64), Failed> {
        let empty = |answer: &Answer| Answer { nodes: answer.nodes.clone(), field: vec![0.0; answer.field.len()], steps: 0, residual: 0.0 };
        let Some((first, _)) = parts.first() else {
            if !self.heated.is_empty() {
                let nothing = Answer { nodes: vec![], field: vec![], steps: 0, residual: 0.0 };
                return Ok((Bent { fine: nothing, rough: None, acts: vec![], is_proved: true, unanswered: 0.0 }, 0.0));
            }
            return Err(StudyFault::one("Nothing pulls at the part. Say in “loads” what does.").into());
        };
        let mut sum = Bent {
            fine: empty(&first.fine),
            rough: first.rough.as_ref().map(empty),
            acts: vec![0.0; first.acts.len()],
            is_proved: true,
            unanswered: 0.0,
        };
        let add = |all: &mut [f64], more: &[f64], times: f64| all.iter_mut().zip(more).for_each(|(a, m)| *a += times * m);
        for (bent, times) in parts {
            add(&mut sum.fine.field, &bent.fine.field, *times);
            // The energy of a sum is that in the scaled material, in which each answer was found.
            add(&mut sum.acts, &bent.acts, *times);
            sum.rough = sum.rough.take().zip(bent.rough.as_ref()).map(|(mut all, more)| {
                add(&mut all.field, &more.field, *times);
                all
            });
            sum.fine.steps += bent.fine.steps;
            sum.is_proved &= bent.is_proved;
            sum.unanswered = sum.unanswered.max(bent.unanswered);
        }
        let size = sum.energy();
        Ok((sum, size))
    }

    fn outcome(&self, study: u64, ready: &Ready, answers: Vec<StudyAnswer<Bent>>, warmed: &mut Option<Bent>, mut assumed: Vec<String>) -> Result<StudyOutcome, Failed> {
        let longest = 2e3 * self.side;
        let shapes: Vec<_> = self.model.looks_at().map(|piece| piece.drawn(longest)).collect();
        let mut outcome = StudyOutcome {
            study,
            findings: vec![],
            fields: vec![],
            longest,
            check: StudyCheck { imbalance: 0.0, residual: 0.0, off: Some(0.0), steps: 0 },
            found: vec![],
            assumed: vec![],
        };
        assumed.push("Each load is spread evenly over its place, and what holds the part does not give way.".into());
        let is_many = answers.len() > 1;
        for (at, StudyAnswer { mix, answer: mut bent, off: mut sums }) in answers.into_iter().enumerate() {
            let heated = self.heated.get(at);
            // Warmth that is alike everywhere pushes hard and may stress nothing, so its sums have to be better.
            let mut good = 1e-3;
            let hot;
            let mut part = self.part;
            if let Some(heated) = heated {
                (bent, sums) = self.warmed(ready, heated, bent, sums, warmed)?;
                hot = Loaded { heated: Some(heated.clone()), ..self.part.clone() };
                part = &hot;
                good = 1e-5;
            }
            let strength = part.mixed(&ready.grid, Some(&bent.fine), bent.rough.as_ref(), &study_times(self.study, mix.as_ref()), self.work(good))?;
            let sums = sums.filter(|_| bent.is_proved);
            let named = |sentence: String| match &mix {
                Some(mix) if is_many => format!("{mix}: {sentence}"),
                _ => sentence,
            };
            if let Some(hardest) = &strength.hardest {
                self.found(hardest, &mut |sentence| outcome.found.push(named(sentence.into())));
                self.said(hardest, &mut |sentence| assumed.push(named(sentence.into())));
            }
            self.findings(&strength, mix.as_ref(), sums, &mut outcome.findings);
            outcome.fields.push(self.field(&strength, mix.clone(), &shapes)?);
            let check = &mut outcome.check;
            check.imbalance = check.imbalance.max(bent.unanswered);
            check.residual = check.residual.max(strength.solved.answer.residual);
            check.off = check.off.zip(sums).map(|(most, off)| most.max(off));
            check.steps += bent.fine.steps + strength.solved.answer.steps;
        }
        let grams = 1e3 * self.stuff.density * study_volume(&self.part.mesh);
        self.finding(&mut outcome.findings, "mass", None, grams, StudyUnit::Gram, StudyOff { solver: Some(0.0), grid: Some(0.0) }, None);
        outcome.assumed = assumed;
        Ok(outcome)
    }

    /// What it does when it does not take the load.
    pub fn gives_way(&self, hardest: &Hardest, say: &mut dyn FnMut(&str)) {
        if hardest.state == Some(StrengthState::Over) {
            say(match hardest.way {
                GivesWay::Bends => "It stays bent under this load. How far it bends then is more than the number here.",
                GivesWay::Breaks => "It breaks under this load.",
                GivesWay::Parts => "It splits between its layers or along its grain under this load.",
            });
        }
    }

    /// What the numbers do not say by themselves.
    fn found(&self, hardest: &Hardest, say: &mut dyn FnMut(&str)) {
        self.gives_way(hardest, say);
        // The trials were made along the layers.
        if hardest.state == Some(StrengthState::Under) && hardest.way != GivesWay::Parts && self.heated.is_empty() {
            let often = |many: f64| {
                let round = 10f64.powi(many.log10().floor() as i32 - 1);
                let many = ((many / round).round() * round) as u64;
                let digits = many.to_string();
                let groups: Vec<&str> = digits.as_bytes().rchunks(3).rev().filter_map(|three| std::str::from_utf8(three).ok()).collect();
                groups.join(",")
            };
            match self.stuff.lasts(hardest.stress) {
                Lasts::Unknown => {}
                Lasts::Fewer(many) => say(&format!("If all of this is put on and taken off again and again, it lasts fewer than {} times.", often(many))),
                Lasts::AtLeast(many) => say(&format!("If all of this is put on and taken off again and again, it lasts at least {} times. Nobody tried longer.", often(many))),
                Lasts::About(many) => say(&format!("If all of this is put on and taken off again and again, it lasts about {} times. Pieces that are alike differ several times over.", often(many))),
            }
        }
    }

    /// How the number of the hardest place was read, and what it leaves open.
    pub fn said(&self, hardest: &Hardest, say: &mut dyn FnMut(&str)) {
        if hardest.spot.is_corner {
            say(if hardest.off.is_some() {
                "The hardest place is a sharp inner corner. The stress was read a little beside it, as is usual for welds."
            } else {
                "The hardest place is a sharp inner corner, and this material does not forgive one. Give it a radius, and then somebody can say what it takes."
            });
        } else if hardest.spot.edge.is_some() {
            say("The hardest place is where the part is held. The stress was read a little beside it and carried on to it.");
        } else if hardest.spot.off.is_none() {
            say("The stress at the hardest place went on growing the closer it was looked at, so nobody can say how high it is.");
        } else if hardest.off.is_none() && !hardest.is_crushed && self.heated.iter().all(|heated| heated.off.is_some()) {
            say("With larger cubes this part gives no answer to compare with, so nobody can say how far off its stress is.");
        }
        if hardest.is_crushed {
            say("It is pressed harder than it can be pulled. It takes more when it is pressed, but the table does not say how much.");
        }
    }

    pub fn findings(&self, strength: &Strength, mix: Option<&String>, sums: Option<f64>, findings: &mut Vec<StudyFinding>) {
        if let Some(hardest) = &strength.hardest {
            let off = StudyOff { solver: sums, grid: hardest.off };
            let at = Some(hardest.spot.at);
            if let Some(times) = hardest.times {
                let first = findings.len();
                self.finding(findings, "safety", mix, times, StudyUnit::Times, off, at);
                // Whether it takes the load at all is told also when nobody asked for more.
                if let [finding] = &mut findings[first..]
                    && finding.limit.is_none()
                {
                    // A print has no proved bound for the sums. What is left of its load stands for it.
                    let met = strength_met(hardest.state, sums.is_some() || self.stuff.across.is_some());
                    finding.limit = Some(super::StudyAgainst { bound: StudyBound::Above, value: 1.0, met });
                }
            }
            self.finding(findings, "stress", mix, hardest.stress / 1e6, StudyUnit::Megapascal, off, at);
        }
        let (far, at) = strength.bend;
        self.finding(findings, "bend", mix, 1e3 * far, StudyUnit::Millimetre, StudyOff { solver: sums, grid: strength.bend_off }, Some(at));
    }

    #[allow(clippy::too_many_arguments)]
    fn finding(&self, findings: &mut Vec<StudyFinding>, name: &str, mix: Option<&String>, value: f64, unit: StudyUnit, off: StudyOff, at: Option<[f64; 3]>) {
        let limits: Vec<&StudyLimit> = self.study.expect.iter().filter(|limit| limit.what == name).collect();
        // A print has no proved bound for the sums, and what they leave is far below what the grid does.
        let whole = off.grid.map(|grid| grid + off.solver.unwrap_or(SUMS));
        let one = |limit| StudyFinding { name: name.into(), mix: mix.cloned(), value, unit, off, range: None, sure: study_sure(value, whole), at: at.map(study_spot), limit };
        if limits.is_empty() {
            findings.push(one(None));
        }
        findings.extend(limits.into_iter().map(|limit| one(Some(study_against(value, whole, limit)))));
    }

    pub fn field(&self, strength: &Strength, mix: Option<String>, shapes: &[super::StudyShape]) -> Result<StudyField, Failed> {
        let solved = &strength.solved;
        let (problem, answer) = (&solved.problem, &solved.answer);
        let (grid, fill, nodes) = (&problem.grid, &problem.fill, &answer.nodes);
        let of = |stress: &[f64; 6]| if self.stuff.yields.is_none() && self.stuff.breaks.is_some() { ends(stress)[1].max(0.0) } else { even(stress) } / 1e6;
        // At a node, the mean of the cubes round it, each as much as it is full.
        let mut sums = vec![(0.0, 0.0); nodes.len()];
        for ((cube, full), stress) in fill.cubes.iter().zip(&fill.full).zip(inside(problem, answer, solved.part.warmth(problem).as_ref())?) {
            let (full, stress) = (f64::from(*full), of(&stress));
            for node in grid.corners(*cube) {
                if let Ok(at) = nodes.binary_search(&node) {
                    sums[at].0 += full * stress;
                    sums[at].1 += full;
                }
            }
        }
        let means: Vec<f64> = sums.into_iter().map(|(sum, all)| sum / all).collect();
        let axes = [0, 1, 2].map(|axis| answer.field.iter().skip(axis).step_by(3).copied().collect::<Vec<_>>());
        let mut parts: Vec<StudyPartField> = self.model.bodies.iter().map(|_| StudyPartField { on_surface: vec![], moves: None }).collect();
        for (piece, shape) in self.model.looked.iter().zip(shapes) {
            let points = &shape.surface.points;
            let near = study_on_points(shape, grid, fill, nodes, &means);
            let exact = drawn(grid, &solved.bits, &solved.stress, points, &shape.facing);
            let on_surface = study_bytes(exact.iter().zip(near).map(|(exact, near)| exact.as_ref().map_or(near, of)));
            let [x, y, z] = axes.each_ref().map(|axis| study_on_points(shape, grid, fill, nodes, axis));
            let moves = study_bytes((0..points.len()).flat_map(|i| [x[i], y[i], z[i]]).map(|v| v * 1e3));
            parts[*piece] = StudyPartField { on_surface, moves: Some(moves) };
        }
        Ok(StudyField {
            name: "stress".into(),
            mix,
            unit: StudyUnit::Megapascal,
            top: strength.hardest.map(|hardest| hardest.stress / 1e6),
            frames: 1,
            parts,
            inside: Some(study_inside(grid, fill, nodes, &means)),
        })
    }
}

impl StudySolver for OnGrid<'_> {
    type Ready = Ready;
    type Answer = Bent;
    type Error = Failed;

    fn prepare(&self) -> Result<Ready, Failed> {
        let [low, high] = self.model.single()?.shape.bounds();
        Ok(Ready { grid: self.part.grid(low, high, self.side)? })
    }

    fn solve(&self, ready: &Ready, what: &StudySolve, from: Option<&Bent>, good: f64) -> Result<StudySolved<Bent>, Failed> {
        let StudySolve::Load { index, .. } = what else {
            return Err(StudyFault::one("The engine cannot use this study.").into());
        };
        // The load of size 1 in this direction is the one that is written, divided by its size, and so is its material.
        let load = &self.study.loads[*index];
        let largest = load.amount.iter().fold(0.0_f64, |most, v| most.max(v.abs()));
        let sign = load.amount.iter().find(|v| **v != 0.0).map_or(1.0, |v| v.signum());
        let written = match load.what {
            StudyCause::Gravity => largest * sign * self.stuff.density,
            StudyCause::Spin => largest * largest * self.stuff.density,
            _ => largest * sign,
        };
        let all: Vec<f64> = (0..self.study.loads.len()).map(|i| if i == *index { 1.0 / written } else { 0.0 }).collect();
        let mut part = self.part.with(&all);
        if let Values::Solid(table) = &mut part.material {
            table.iter_mut().flatten().for_each(|v| *v /= self.size);
        }
        self.bent(&part, &ready.grid, from, good)
    }

    fn add(&self, _: &Ready, parts: &[(&Bent, f64)]) -> Result<(Bent, f64), Failed> {
        debug_assert_eq!(self.part.loads.len(), parts.len());
        self.sum(parts)
    }
}
