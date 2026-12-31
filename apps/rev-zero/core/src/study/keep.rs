//! Works a study out with as few solves as it takes.
//!
//! A solver never sees the study. It is given one load at a time, of size 1 and in a material whose stiffness is 1, and
//! what it answers is kept under the name of exactly that ([`StudyCase`]). A study is then a sum of kept answers. So a
//! larger load, another mix and a stiffer material of the same kind cost an addition, and an answer never depends on
//! what was asked before it. `specs/study/KeptAnswers.lean` proves that the sum is the answer, and how far off it can be.

use std::collections::HashMap;
use std::hash::Hasher as _;
use std::sync::Arc;

use super::{Study, StudyCause, StudyHeld, StudyHold, StudyLoad, StudyPlace, cause_row, hold_row, kind_row};
use crate::kernel::{Identity, KeyHasher};
use crate::protocol::{
    StudyAsked, StudyCase, StudyNeed, StudyPrepared, StudyWork, keep_stored, study_need, study_prepared,
    study_pulls, study_size_divides, study_work,
};

/// Names something for good, on every device. Two things with one name are the same.
pub type StudyName = [u8; 16];

/// What the model says of the part that a study is about.
#[derive(Clone, Debug, PartialEq)]
pub struct StudyPart {
    /// Its shape, without where it stands.
    pub shape: StudyName,
    /// The side of a cube of the grid, in millimetres.
    pub grid: f64,
    /// What it is made of. More than one for a part with several materials, in the order of its regions.
    pub stuff: Vec<StudyStuff>,
    /// Whatever decides where a place of the study is and is not in the study itself: the part that touches there, or a
    /// named face. In the order of `held`, then of `loads`. `None` for a place that the shape alone decides.
    pub places: Vec<Option<StudyName>>,
    /// Strengths and other values that an answer is only compared with.
    pub judged_by: Vec<f64>,
    /// The scripts of the study's own measures ([`super::study_script_name`]).
    pub scripts: StudyName,
    /// Names, colours and the other parts.
    pub rest: StudyName,
}

/// A material, as one kind of study sees it. For a law of the study's own `size` is its first number, and `ratios` are all
/// of them divided by that.
#[derive(Clone, Debug, PartialEq)]
pub struct StudyStuff {
    /// What the whole matrix grows with: stiffness in MPa, or what it conducts.
    pub size: f64,
    /// Whatever else is in the matrix, such as Poisson's ratio.
    pub ratios: Vec<f64>,
    /// kg/m³, for gravity and spinning.
    pub density: f64,
}

/// One problem for a solver.
#[derive(Clone, Debug, PartialEq)]
pub enum StudySolve {
    /// What is imposed where the part is held, and no load.
    Imposed,
    /// The load at this place of the study's list, in this direction and of size 1, with nothing imposed. A density
    /// counts as the share of the first material's, and speed of turning as its square.
    Load { index: usize, direction: Vec<f64> },
    /// The study as it stands, with its own sizes and everything imposed, and each load so many times. For kinds where
    /// twice the load is not twice the answer, so there is one for each mix.
    Whole { times: Vec<f64> },
}

/// An answer, and what is known of it.
pub struct StudySolved<A> {
    pub answer: A,
    pub bytes: u64,
    /// How far off it can be, as its check bounds it: the root of the energy of its error, or another measure for which a
    /// sum is never more than its parts together, such as the largest error anywhere.
    pub off: f64,
    /// The same of the answer itself.
    pub size: f64,
}

/// What works a problem out. `Ready` is a part on its grid with all that was prepared for it.
pub trait StudySolver {
    type Ready;
    type Answer;
    type Error;
    fn prepare(&self) -> Result<Self::Ready, Self::Error>;
    /// Solves to a share `good`. `from` is an answer to begin at: a rougher one of the same problem, or that of an
    /// older shape, whose grid may be another. A solver that was stopped gives an error and never half an answer.
    fn solve(
        &self,
        ready: &Self::Ready,
        what: &StudySolve,
        from: Option<&Self::Answer>,
        good: f64,
    ) -> Result<StudySolved<Self::Answer>, Self::Error>;
    /// Each answer times its number, all added, and the size of that.
    fn add(&self, ready: &Self::Ready, parts: &[(&Self::Answer, f64)]) -> Result<(Self::Answer, f64), Self::Error>;
}

/// A mix of loads, worked out.
pub struct StudyAnswer<A> {
    /// `None` for all loads at once, when the study names no mix.
    pub mix: Option<String>,
    pub answer: A,
    /// How far off it is at most, as a share. `None` when loads cancel so nearly that nobody can say.
    pub off: Option<f64>,
}

/// What was done, so that a run can show what it saved.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct StudyCount {
    pub prepared: u32,
    pub solved: u32,
    /// Solves that went on from an answer that was not good enough.
    pub improved: u32,
    pub added: u32,
}

struct Kept<A> {
    solved: Arc<StudySolved<A>>,
    last_used: u64,
}

/// The answers that are kept, within a budget. `R` is what a solver prepares, and only the last one of those is kept,
/// because it is much larger than an answer.
pub struct StudyKeep<R, A> {
    budget: u64,
    ready: Option<(StudyPrepared<StudyName>, Arc<R>)>,
    answers: HashMap<StudyCase<StudyName>, Kept<A>>,
    /// The last answer to a load of this name, whatever the shape was. A solve can begin there.
    last: HashMap<StudyName, StudyCase<StudyName>>,
    uses: u64,
    pub count: StudyCount,
}

/// Every solve that a study needs, by name, and how the answers go together.
#[derive(Clone, Debug)]
pub struct StudyPlan {
    pub asked: StudyAsked<StudyName>,
    solves: Vec<StudySolve>,
    mixes: Vec<(Option<String>, Vec<f64>)>,
    /// The same after the shape has changed.
    alike: Vec<StudyName>,
    accuracy: f64,
    /// No part may be further off than this. If it is good enough for all of them, [`StudyKeep::answers`] sees.
    enough: f64,
}

/// No solve is asked for less than this. A phone's single precision hardly gives it.
const FINEST: f64 = 2e-6;
/// Times that a mix is made better before the answer is given as it is.
const MOST_ROUNDS: u32 = 3;
const IDENTITY: Identity = Identity { id: "study", version: "1" };

/// A hash that every device agrees on, over numbers and texts with their lengths.
pub(crate) struct Namer(KeyHasher);

impl Namer {
    pub(crate) fn new(what: &str) -> Self {
        Self(KeyHasher::new(IDENTITY)).text(what)
    }

    pub(crate) fn bytes(mut self, bytes: &[u8]) -> Self {
        self.0.write_usize(bytes.len());
        self.0.write(bytes);
        self
    }

    pub(crate) fn whole(mut self, value: i64) -> Self {
        self.0.write_u64(value as u64);
        self
    }

    pub(crate) fn text(mut self, text: &str) -> Self {
        self.0.write_usize(text.len());
        self.0.write(text.as_bytes());
        self
    }

    pub(super) fn numbers(mut self, values: &[f64]) -> Self {
        self.0.write_usize(values.len());
        // There is one zero.
        values.iter().for_each(|value| self.0.write_u64((value + 0.0).to_bits()));
        self
    }

    pub(super) fn name(mut self, name: &StudyName) -> Self {
        self.0.write(name);
        self
    }

    pub(crate) fn count(mut self, count: usize) -> Self {
        self.0.write_usize(count);
        self
    }

    pub(super) fn maybe<T>(self, value: Option<T>, with: impl FnOnce(Self, T) -> Self) -> Self {
        match value {
            Some(value) => with(self.count(1), value),
            None => self.count(0),
        }
    }

    pub(super) fn short(self) -> u64 {
        let [a, b, c, d, e, f, g, h, ..] = self.done();
        u64::from_le_bytes([a, b, c, d, e, f, g, h])
    }

    pub(crate) fn done(self) -> StudyName {
        self.0.key().0
    }
}

fn name_place(namer: Namer, place: &StudyPlace, came_to: Option<&StudyName>) -> Namer {
    let namer = match place {
        StudyPlace::All => namer.text("all"),
        // Under another name it is the same place if it comes to the same.
        StudyPlace::Named { .. } if came_to.is_some() => namer.text("found"),
        StudyPlace::Named { name } => namer.text("named").text(name),
        StudyPlace::Near { x, y, z, within } => namer.text("near").numbers(&[*x, *y, *z, *within]),
        StudyPlace::Side { side } => namer.text("side").count(*side as usize),
    };
    namer.maybe(came_to, Namer::name)
}

/// The part of an amount that is in the matrix, and the part that is imposed.
fn split(held: &StudyHeld) -> (&[f64], &[f64]) {
    match held.how {
        // The heat that a film takes away for each degree is in the matrix. Its temperature is not.
        // What a surface radiates is in every round of its solve.
        // What is fixed to a part changes the tones, and how fast they fade does not.
        StudyHold::Radiates | StudyHold::Weighs => (&held.amount, &[]),
        StudyHold::Film => held.amount.split_at_checked(1).map_or((&[], &[]), |(degrees, rest)| (rest, degrees)),
        _ => (&[], &held.amount),
    }
}

/// How large a load is, and which way it goes.
fn sized(load: &StudyLoad) -> (f64, Vec<f64>) {
    let largest = load.amount.iter().fold(0.0_f64, |most, value| most.max(value.abs()));
    if largest == 0.0 {
        return (0.0, load.amount.clone());
    }
    // The sign is part of the size, so that a pull is a push the other way and costs no solve of its own.
    let sign = load.amount.iter().find(|value| **value != 0.0).map_or(1.0, |value| value.signum());
    let direction = load.amount.iter().map(|value| value / largest * sign).collect();
    (largest * sign, direction)
}

/// What has to be solved for a study of this part, and under which names. `study` is one that
/// [`super::study_problems`] finds nothing wrong with.
pub fn study_plan(study: &Study, part: &StudyPart) -> StudyPlan {
    plan(study, part, true)
}

/// The same for a part whose material makes twice the load not twice the answer, such as water that freezes.
pub fn study_plan_whole(study: &Study, part: &StudyPart) -> StudyPlan {
    plan(study, part, false)
}

fn plan(study: &Study, part: &StudyPart, may_add: bool) -> StudyPlan {
    // Every field is named, so that a new one cannot be forgotten here. Whatever a solver sees is in a name below.
    // The material, a law of the study's own and the grid are in `part`, as they turned out. A circuit in its states has no plan.
    let Study { name, of, kind, material: _, law: _, held, loads, mixes, own, expect, accuracy, grid: _, seconds, pictures, states: _ } = study;
    let StudyPart { shape, grid, stuff, places, judged_by, scripts, rest } = part;
    let row = kind_row(*kind);
    let has_film = held.iter().any(|held| held.how == StudyHold::Film);
    // Twice as warm is sixteen times the radiation.
    let is_linear = may_add && row.is_linear && held.iter().all(|held| held.how != StudyHold::Radiates);
    // Over time the material also has to warm up, which does not grow with what it conducts.
    let divides = study_size_divides(is_linear && seconds.is_none(), has_film);
    let first = stuff.first();
    let size = first.map_or(1.0, |stuff| stuff.size);
    let density = first.map_or(1.0, |stuff| stuff.density);
    let place_of = |index: usize| places.get(index).and_then(Option::as_ref);

    let mut matrix = Namer::new("held").text(row.word).maybe(*seconds, |namer, seconds| namer.numbers(&[seconds])).count(held.len());
    let mut imposed = Namer::new("imposed").count(held.len());
    let mut is_imposed = false;
    for (index, held) in held.iter().enumerate() {
        let (in_matrix, on_top) = split(held);
        matrix = name_place(matrix.text(hold_row(held.how).word).numbers(in_matrix), &held.on, place_of(index));
        imposed = imposed.numbers(on_top);
        is_imposed |= on_top.iter().any(|value| *value != 0.0);
    }
    let mut ratio = Namer::new("ratio").count(stuff.len());
    for stuff in stuff {
        ratio = ratio.numbers(&[stuff.size / size]).numbers(&stuff.ratios);
    }
    let densities: Vec<f64> = stuff.iter().map(|stuff| stuff.density / density).collect();

    let mut pulls = Vec::new();
    let mut solves = Vec::new();
    let mut factors = Vec::new();
    for (index, load) in loads.iter().enumerate() {
        let (mut amount, direction) = sized(load);
        let mut namer = Namer::new("load").text(cause_row(load.what).word).numbers(&direction);
        if load.what == StudyCause::Spin {
            amount *= amount;
        }
        if matches!(load.what, StudyCause::Gravity | StudyCause::Spin) {
            amount *= density;
            namer = namer.numbers(&densities);
        }
        pulls.push(name_place(namer, &load.on, place_of(held.len() + index)).done());
        solves.push(StudySolve::Load { index, direction });
        factors.push(if divides { amount / size } else { amount });
    }
    // How many times each load is taken in each mix.
    let taken: Vec<(Option<String>, Vec<f64>)> = if mixes.is_empty() {
        vec![(None, vec![1.0; loads.len()])]
    } else {
        let times = |load: &StudyLoad, of: &[super::StudyPortion]| {
            of.iter().find(|portion| portion.load == load.name).map_or(0.0, |portion| portion.times)
        };
        mixes.iter().map(|mix| (Some(mix.name.clone()), loads.iter().map(|load| times(load, &mix.of)).collect())).collect()
    };
    let mut sizes = Namer::new("sizes").numbers(&factors).count(taken.len());
    for (mix, times) in &taken {
        sizes = sizes.maybe(mix.as_deref(), Namer::text).numbers(times);
    }
    let sizes = sizes.done();
    let mut limits = Namer::new("limits").numbers(judged_by).name(scripts).count(own.len());
    for own in own {
        limits = limits.text(&own.name).text(own.unit.sign()).text(&own.from);
    }
    limits = limits.count(expect.len());
    for limit in expect {
        limits = limits.text(&limit.what).count(limit.bound as usize).numbers(&[limit.value]);
    }
    limits = limits.count(pictures.len());
    for picture in pictures {
        limits = limits.text(picture);
    }

    let mut plan = StudyPlan {
        asked: StudyAsked {
            engine: Namer::new("engine").done(),
            shape: *shape,
            grid: Namer::new("grid").numbers(&[*grid]).done(),
            held: matrix.done(),
            ratio: ratio.done(),
            size: Namer::new("size").numbers(&[size]).done(),
            divides,
            imposed: is_imposed.then(|| imposed.done()),
            loads: pulls,
            mix: Namer::new("mix").name(&sizes).numbers(&[*accuracy]).done(),
            limits: limits.done(),
            rest: Namer::new("rest").text(name).name(rest).done(),
        },
        solves,
        mixes: Vec::new(),
        alike: Vec::new(),
        accuracy: *accuracy,
        // The share is of the exact answer and not of this one, and a little is left for rounding.
        enough: accuracy / (1.0 + accuracy),
    };
    let alike = |load: &str| Namer::new("alike").text(row.word).maybe(of.as_deref(), Namer::text).text(load).done();
    plan.alike = loads.iter().map(|load| alike(&load.name)).collect();
    if is_linear {
        for (mix, times) in taken {
            let parts = times.iter().zip(&factors).map(|(times, factor)| times * factor);
            // What is imposed is there once, whatever the material.
            plan.mixes.push((mix, is_imposed.then_some(1.0).into_iter().chain(parts).collect()));
        }
        if is_imposed {
            plan.solves.insert(0, StudySolve::Imposed);
            plan.alike.insert(0, alike(""));
        }
    } else {
        // One solve for each mix. It sees everything but the other mixes, so all of that is in its name.
        let count = taken.len();
        let pulls = std::mem::take(&mut plan.asked.loads);
        let imposed = plan.asked.imposed.take();
        plan.solves.clear();
        plan.alike.clear();
        for (index, (mix, times)) in taken.into_iter().enumerate() {
            let amounts: Vec<f64> = times.iter().zip(&factors).map(|(times, factor)| times * factor).collect();
            let mut whole = Namer::new("whole").numbers(&[size, density]).numbers(&densities).numbers(&amounts);
            for pull in pulls.iter().chain(&imposed) {
                whole = whole.name(pull);
            }
            plan.asked.loads.push(whole.done());
            plan.alike.push(alike(mix.as_deref().unwrap_or_default()));
            plan.solves.push(StudySolve::Whole { times });
            plan.mixes.push((mix, (0..count).map(|other| f64::from(other == index)).collect()));
        }
    }
    plan
}

impl StudyPlan {
    /// Asks for sums that are better than the study says, for a solver that also has a grid to answer for. It is
    /// no other question, so [`StudyPlan::name`] stays.
    pub fn be_within(&mut self, accuracy: f64) {
        self.accuracy = accuracy;
        self.enough = accuracy / (1.0 + accuracy);
    }

    /// The name of all that decides the result, for [`crate::StudyRun`].
    pub fn name(&self) -> u64 {
        // Every field is named, so that a new one cannot be forgotten here.
        let StudyAsked { engine, shape, grid, held, ratio, size, divides: _, imposed, loads, mix, limits, rest: _ } = &self.asked;
        let mut namer = Namer::new("result").maybe(imposed.as_ref(), Namer::name).count(loads.len());
        for name in [engine, shape, grid, held, ratio, size, mix, limits].into_iter().chain(loads) {
            namer = namer.name(name);
        }
        namer.short()
    }
}

fn millionths(share: f64) -> u32 {
    // Rounded up, so that an answer never passes for a better one. Past the end it is as bad as can be said.
    (share * 1e6).ceil() as u32
}

impl<R, A> StudyKeep<R, A> {
    /// `budget` is in bytes, from `memory_plan`.
    pub fn new(budget: u64) -> Self {
        Self { budget, ready: None, answers: HashMap::new(), last: HashMap::new(), uses: 0, count: StudyCount::default() }
    }

    /// What a study would cost now. `shown` is what the result on screen was made from. Loads that nearly cancel can
    /// take a better solve where this says that adding is enough.
    pub fn work(&self, plan: &StudyPlan, shown: Option<&StudyAsked<StudyName>>) -> StudyWork {
        let is_ready = |prepared: &StudyPrepared<StudyName>| self.ready.as_ref().is_some_and(|(kept, _)| kept == prepared);
        study_work(&plan.asked, shown, is_ready, |case| self.need(case, plan.enough) == StudyNeed::Reuse)
    }

    fn need(&self, case: &StudyCase<StudyName>, good: f64) -> StudyNeed {
        let off = self.answers.get(case).map(|kept| kept.solved.off / kept.solved.size.max(f64::MIN_POSITIVE));
        study_need(off.map(millionths), (good * 1e6) as u32)
    }

    /// The study, worked out: one answer for each of its mixes. Every solve that came to its end is kept, also when a
    /// later one is stopped.
    pub fn answers<S>(&mut self, plan: &StudyPlan, solver: &S) -> Result<Vec<StudyAnswer<A>>, S::Error>
    where
        S: StudySolver<Ready = R, Answer = A>,
    {
        let cases: Vec<StudyCase<StudyName>> = study_pulls(&plan.asked).collect();
        let ready = self.prepared(plan, solver)?;
        // Of loads that do not pull against each other, the sum is good enough when each is this much better. A solve costs
        // little more for it, and a second one much.
        let mut aim = (plan.enough / (cases.len().max(1) as f64).sqrt()).max(FINEST);
        let mut enough = plan.enough;
        let mut round = 1;
        loop {
            let mut solved = Vec::with_capacity(cases.len());
            for (at, case) in cases.iter().enumerate() {
                solved.push(self.one(plan, at, case, (enough, aim), &ready, solver)?);
            }
            let mut answers = Vec::with_capacity(plan.mixes.len());
            let mut worst = 1.0_f64;
            for (mix, times) in &plan.mixes {
                let parts: Vec<(&A, f64)> = solved.iter().map(|one| &one.answer).zip(times.iter().copied()).collect();
                let (answer, size) = solver.add(&ready, &parts)?;
                self.count.added += 1;
                let off: f64 = solved.iter().zip(times).map(|(one, times)| one.off * times.abs()).sum();
                let share = share_off(off, size);
                worst = worst.max(share.unwrap_or(f64::INFINITY) / plan.accuracy);
                answers.push(StudyAnswer { mix: mix.clone(), answer, off: share });
            }
            if worst <= 1.0 || round == MOST_ROUNDS || cases.is_empty() {
                self.tidy();
                return Ok(answers);
            }
            // Loads that nearly cancel need better answers than each by itself. Half of what is missing, to be sure.
            enough = (enough / (2.0 * worst).min(1_000.0)).max(FINEST);
            aim = enough;
            round += 1;
        }
    }

    /// The part on its grid, prepared for this plan unless it is already.
    pub fn prepared<S>(&mut self, plan: &StudyPlan, solver: &S) -> Result<Arc<R>, S::Error>
    where
        S: StudySolver<Ready = R, Answer = A>,
    {
        let prepared = study_prepared(&plan.asked);
        if let Some((kept, ready)) = &self.ready
            && *kept == prepared
        {
            return Ok(Arc::clone(ready));
        }
        // The old one goes first. Two would not fit a phone.
        self.ready = None;
        let ready = Arc::new(solver.prepare()?);
        self.count.prepared += 1;
        self.ready = Some((prepared, Arc::clone(&ready)));
        Ok(ready)
    }

    fn one<S>(
        &mut self,
        plan: &StudyPlan,
        at: usize,
        case: &StudyCase<StudyName>,
        (enough, aim): (f64, f64),
        ready: &R,
        solver: &S,
    ) -> Result<Arc<StudySolved<A>>, S::Error>
    where
        S: StudySolver<Ready = R, Answer = A>,
    {
        self.uses += 1;
        let need = self.need(case, enough);
        if need == StudyNeed::Reuse
            && let Some(kept) = self.answers.get_mut(case)
        {
            kept.last_used = self.uses;
            return Ok(Arc::clone(&kept.solved));
        }
        let start = match need {
            StudyNeed::Improve => Some(case),
            _ => self.last.get(&plan.alike[at]),
        };
        let start = start.and_then(|case| self.answers.get(case)).map(|kept| Arc::clone(&kept.solved));
        let solved = Arc::new(solver.solve(ready, &plan.solves[at], start.as_ref().map(|start| &start.answer), aim * 0.999)?);
        match need {
            StudyNeed::Improve => self.count.improved += 1,
            _ => self.count.solved += 1,
        }
        self.answers.insert(*case, Kept { solved: Arc::clone(&solved), last_used: self.uses });
        self.last.insert(plan.alike[at], *case);
        Ok(solved)
    }

    /// Lets go of what was not used for longest until the rest fits.
    fn tidy(&mut self) {
        let mut order: Vec<_> = self.answers.iter().map(|(case, kept)| (kept.last_used, kept.solved.bytes, *case)).collect();
        order.sort_unstable_by_key(|(last_used, ..)| std::cmp::Reverse(*last_used));
        let mut total = 0;
        for (_, bytes, case) in order {
            match keep_stored(total, bytes, self.budget) {
                Some(with) => total = with,
                None => {
                    self.answers.remove(&case);
                }
            }
        }
        self.last.retain(|_, case| self.answers.contains_key(case));
    }

    /// For a memory warning, and for a project that is closed.
    pub fn clear(&mut self) {
        self.ready = None;
        self.answers.clear();
        self.last.clear();
    }

    /// Bytes of the answers that are kept.
    pub fn bytes(&self) -> u64 {
        self.answers.values().map(|kept| kept.solved.bytes).sum()
    }
}

/// How far off a sum is, as a share of the exact answer that nobody has seen: `good_enough` in `KeptAnswers.lean`. `off`
/// bounds the root of the energy of the error, and `size` is that of the sum. `None` when nothing can be said.
fn share_off(off: f64, size: f64) -> Option<f64> {
    if off == 0.0 {
        return Some(0.0);
    }
    // The two roots were rounded to the nearest number, so both are taken a little to the bad side.
    let (off, size) = (off * (1.0 + 1e-9), size * (1.0 - 1e-9));
    (off < size).then(|| off / (size - off))
}
