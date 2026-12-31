//! Which of a part's material is needed: the least share of it that still keeps the study's limits, and where it stays.
//!
//! [`lighter`] finds the stiffest shape for a share of the material. This asks it for one share after the other, cuts what it
//! gives into cubes that stay and cubes that go, and works out how hard those are stressed and how far they bend.
//!
//! Nothing here decides: it lays things out, solves and finds the words. Which share is tried next, and when the search ends, is in
//! [`rules`], and whether a limit is kept in `protocol/limits.rs`.

use std::cmp::Ordering;
use std::collections::HashMap;

use super::keep::Namer;
use super::solid::{study_loaded, study_stuff, study_times, study_volume};
use super::{
    Study, StudyBound, StudyCheck, StudyFault, StudyField, StudyFinding, StudyLimit, StudyModel, StudyOff, StudyOutcome, StudyPart, StudyPartField,
    StudyPoints, StudyStuff, StudyUnit, rules, study_against, study_bytes, study_inside, study_plan_whole, study_refused, study_spot, study_sure,
};
use crate::analysis::{Answer, Fill, Grid, Lighter, Load, Physics, Problem, Refusal, Runner, Stop, Values, inside, lighter, solve};
use crate::laws::hand::spread;
use crate::strength::Stuff;

/// Cubes that are solved for at most. They are solved for about thirty times for each share that is tried.
const CUBES: f64 = 7_000.0;
/// From round to round, how dear a share between nothing and all is. It rises faster than [`Lighter::to`] does, because
/// several shares are tried: a shape comes out up to a tenth less stiff for its weight, in half the time.
const DEAR: [f64; 12] = [1.0, 1.0, 1.0, 1.0, 1.0, 1.0, 1.33, 1.67, 2.0, 2.33, 2.67, 3.0];
const ROUNDS: u32 = 30;
/// As near to a limit as this is near enough.
const CLOSE: f64 = 0.95;
/// How many times the load it has to take where the study does not say.
const USUAL: f64 = 3.0;
/// What an empty cube still carries, so that every node has a place.
const AIR: f64 = 1e-6;
/// No less than this is tried, in thousandths of the material.
const LEAST: u32 = 20;
const ALL: u32 = 1000;
/// The search for a shape ends when too little and enough are one part in so many apart. Its cut, which takes one solve and
/// not thirty, goes on for longer.
const SHARES: u32 = 10;
const CUTS: u32 = 200;

/// What came of one share.
struct Tried {
    /// How much of each cube stayed in the search.
    cloud: Vec<f64>,
    /// The cubes that stay.
    stays: Vec<bool>,
    /// Whether what is pushed hangs together with what is held.
    hangs: bool,
    /// The share of the material in them.
    share: f64,
    /// For each mix, how hard the hardest place is stressed, as a share of what the material takes, and where it is.
    hard: (f64, [f64; 3]),
    /// How far the point that moves furthest moves, in metres, and where it is.
    bend: (f64, [f64; 3]),
    /// How far the loads sink times how large they are, all mixes together, and what no shape of this weight comes below.
    work: f64,
    least: f64,
    residual: f64,
    steps: u32,
}

struct Search<'a> {
    problem: Problem,
    /// The loads that act together, one list for each mix.
    cases: Vec<Vec<Load>>,
    stuff: &'a Stuff,
    /// Cubes that something pushes at. They stay, or there would be nothing to push at.
    pushed: Vec<bool>,
    /// Those and what is held. A stress at the rim of a place says more about the grid than about the part.
    at_rim: Vec<bool>,
    held: Vec<bool>,
    /// Cubes that share a face.
    beside: Vec<[usize; 2]>,
    runner: &'a dyn Runner,
    stop: &'a Stop,
}

pub(super) fn lightest(bytes: u64, study: &Study, model: &StudyModel, runner: &dyn Runner, stop: &Stop) -> Result<StudyOutcome, StudyFault> {
    let refused = |refusal: Refusal| study_refused(&refusal);
    if study.held.is_empty() {
        return Err(StudyFault::one("Nothing holds the part. Say in “held” where it is held."));
    }
    if study.loads.is_empty() {
        return Err(StudyFault::one("Nothing pulls at the part. Say in “loads” what does."));
    }
    let mut assumed = vec![];
    let (stuff, made_of) = study_stuff(study, model.single()?, &mut assumed)?;
    let limits = |what: &str, bound: StudyBound| -> Vec<f64> { study.expect.iter().filter(|limit| limit.what == what && limit.bound == bound).map(|limit| limit.value).collect() };
    let bend = limits("bend", StudyBound::Below).into_iter().reduce(f64::min).map(|bend| bend / 1e3);
    let asked = limits("safety", StudyBound::Above).into_iter().reduce(f64::max);
    let has_strength = stuff.yields.is_some() || stuff.breaks.is_some();
    let safety = asked.or(bend.is_none().then_some(USUAL));
    if !has_strength && safety.is_some() {
        return Err(StudyFault::one(format!("Nobody knows what {} takes before it gives way. Say in “expect” how far it may “bend”.", made_of.name)));
    }
    if safety.is_some() && asked.is_none() {
        assumed.push(format!("It has to take {USUAL} times the load, as the study does not say how many times."));
    }

    let volume = study_volume(&study_loaded(study, model, &stuff, 1e-3)?.mesh);
    let side = match study.grid {
        Some(side) => side / 1e3,
        None => (volume / CUBES).cbrt().max(model.finest(Physics::Solid, bytes).map_err(refused)?),
    };
    let side = study_loaded(study, model, &stuff, side)?.side(side);
    let loaded = study_loaded(study, model, &stuff, side)?;
    let [low, high] = model.single()?.shape.bounds();
    let grid = loaded.grid(low, high, side).map_err(refused)?;
    let mixes: Vec<Option<&String>> = if study.mixes.is_empty() { vec![None] } else { study.mixes.iter().map(|mix| Some(&mix.name)).collect() };
    let each = |mix: &Option<&String>| loaded.with(&study_times(study, *mix)).snapped(&grid).on(&grid);
    let problems = mixes.iter().map(each).collect::<Result<Vec<_>, _>>().map_err(refused)?;
    let cases: Vec<Vec<Load>> = problems.iter().map(|problem| problem.loads.clone()).collect();
    let Some(problem) = problems.into_iter().next() else { return Err(StudyFault::one("The study has no mix of loads.")) };
    let has = |nodes: &[u32]| -> Vec<bool> { problem.fill.cubes.iter().map(|cube| problem.grid.corners(*cube).iter().any(|node| nodes.binary_search(node).is_ok())).collect() };
    let sorted = |nodes: &mut dyn Iterator<Item = u32>| {
        let mut nodes: Vec<u32> = nodes.collect();
        nodes.sort_unstable();
        nodes
    };
    let pushed = has(&sorted(&mut cases.iter().flatten().map(|load| load.node)));
    let held = has(&sorted(&mut problem.held.iter().map(|held| held.node)));
    let at_rim = pushed.iter().zip(&held).map(|(pushed, held)| *pushed || *held).collect();
    let beside = beside(&problem);
    let search = Search { problem, cases, stuff: &stuff, pushed, at_rim, held, beside, runner, stop };

    // How far a shape is from its limits: 1 keeps them exactly, and more does not.
    let over = |tried: &Tried| {
        if !tried.hangs {
            return f64::INFINITY;
        }
        let safety = safety.map_or(0.0, |safety| tried.hard.0 * safety);
        safety.max(bend.map_or(0.0, |bend| tried.bend.0 / bend))
    };
    let whole = search.whole().map_err(refused)?;
    let mut steps = whole.steps;
    let whole_bend = whole.bend.0;
    let is_enough = over(&whole) <= 1.0;
    if !whole.hangs {
        return Err(StudyFault::one("What is pushed hangs on nothing that is held."));
    }
    let mut best = whole;
    if is_enough {
        // First the shape for one share after the other, and then the best of them with its least useful cubes taken off.
        best = search.least(best, LEAST, SHARES, &over, &mut steps, &|_, share| search.keep(share)).map_err(refused)?;
        best = search.least(best, ALL / 2, CUTS, &over, &mut steps, &|best, share| search.trimmed(best, share)).map_err(refused)?;
    }

    let grams = |share: f64| 1e3 * stuff.density * volume * share;
    let mut found = vec![];
    if is_enough {
        let goals = [safety.map(|safety| format!("take {safety} times the load")), bend.map(|bend| format!("bend no further than {} mm", bend * 1e3))];
        let goals = goals.into_iter().flatten().collect::<Vec<_>>().join(" and ");
        found.push(format!("{:.0}% of the material is enough to {goals}: {:.3} g of {:.3} g.", best.share * 100.0, grams(best.share), grams(1.0)));
        if best.least > 0.0 && best.share < 1.0 {
            found.push(format!("No shape of this weight can be more than {:.1} times as stiff as this one.", (best.work / best.least).max(1.0)));
        }
        found.push(format!("It gives way {:.1} times as far as with all of its material.", best.bend.0 / whole_bend));
    } else {
        found.push("Not even all of its material is enough.".into());
    }
    assumed.push(format!(
        "It was worked out in cubes of {:.2} mm. What stays is a sketch of the shape. Draw the part after it, and check that with a study of strength.",
        side * 1e3
    ));
    assumed.push("Stress right beside what holds or pushes the part was passed over.".into());
    if mixes.len() > 1 {
        assumed.push("What stays is for all the mixes, one at a time.".into());
    }

    let mut findings = vec![];
    let mut finding = |name: &str, value: f64, unit: StudyUnit, grid: Option<f64>, at: Option<[f64; 3]>| {
        // What was looked for is as near to its limit as it gets, so whether the finished part keeps it nobody can say yet.
        // That it does on these cubes is in `found`.
        let is_goal = |limit: &StudyLimit| matches!((name, limit.bound), ("safety", StudyBound::Above) | ("bend", StudyBound::Below));
        let limits: Vec<&StudyLimit> = study.expect.iter().filter(|limit| limit.what == name && !(is_enough && is_goal(limit))).collect();
        let sure = if is_enough && ["safety", "bend"].contains(&name) { None } else { study_sure(value, grid) };
        let one = |limit| StudyFinding { name: name.into(), mix: None, value, unit, off: StudyOff { solver: Some(0.0), grid }, range: None, sure, at: at.map(study_spot), limit };
        if limits.is_empty() {
            findings.push(one(None));
        }
        findings.extend(limits.into_iter().map(|limit| one(Some(study_against(value, grid, limit)))));
    };
    finding("stays", best.share, StudyUnit::Times, Some(0.0), None);
    finding("mass", grams(best.share), StudyUnit::Gram, Some(0.0), None);
    if has_strength && best.hard.0 > 0.0 {
        finding("safety", 1.0 / best.hard.0, StudyUnit::Times, None, Some(best.hard.1));
    }
    finding("bend", 1e3 * best.bend.0, StudyUnit::Millimetre, None, Some(best.bend.1));

    let longest = 2e3 * side;
    let Values::Solid(table) = stuff.values() else { unreachable!("a solid") };
    let places = study.held.iter().map(|held| &held.on).chain(study.loads.iter().map(|load| &load.on));
    let part = StudyPart {
        shape: model.name(),
        grid: study.grid.unwrap_or(0.0),
        stuff: vec![StudyStuff { size: stuff.young, ratios: table.iter().flatten().map(|v| v / stuff.young).collect(), density: stuff.density }],
        places: places.map(|place| model.found(place)).collect(),
        judged_by: [stuff.yields, stuff.breaks].iter().map(|v| v.unwrap_or(-1.0)).collect(),
        scripts: [0; 16],
        rest: Namer::new("lightest").done(),
    };
    let check = StudyCheck { imbalance: best.residual, residual: best.residual, off: None, steps };
    let fields = vec![search.field(model, &best, longest)];
    Ok(StudyOutcome { study: study_plan_whole(study, &part).name(), findings, longest, fields, check, found, assumed })
}

impl Search<'_> {
    fn whole(&self) -> Result<Tried, Refusal> {
        let many = self.problem.fill.cubes.len();
        self.tried(vec![1.0; many], vec![true; many], 0.0)
    }

    /// Looks for the least that keeps the limits, from `best`, which does. `make` gives a share of the material, or of the best.
    fn least(
        &self,
        best: Tried,
        too_little: u32,
        fine: u32,
        over: &dyn Fn(&Tried) -> f64,
        steps: &mut u32,
        make: &dyn Fn(&Tried, f64) -> Result<Tried, Refusal>,
    ) -> Result<Tried, Refusal> {
        // Too little, and enough: the share in thousandths, and how far each is from the limits.
        let (mut fails, mut holds) = ((too_little, f64::INFINITY), (ALL, over(&best)));
        let mut found = None;
        while let Some(next) = rules::next_share(fails.0, holds.0, likely(fails, holds), fine, holds.1 >= CLOSE) {
            let tried = match make(&best, f64::from(next) / f64::from(ALL)) {
                // Less than what has to stay.
                Err(Refusal::Unusable(_)) => {
                    fails = (next, f64::INFINITY);
                    continue;
                }
                other => other?,
            };
            *steps += tried.steps;
            let now = over(&tried);
            if now <= 1.0 {
                (found, holds) = (Some(tried), (next, now));
            } else {
                fails = (next, now);
            }
        }
        Ok(found.unwrap_or(best))
    }

    /// The same shape with only so much of its cubes, those that carry most.
    fn trimmed(&self, of: &Tried, share: f64) -> Result<Tried, Refusal> {
        let mut order: Vec<usize> = (0..of.stays.len()).filter(|i| of.stays[*i]).collect();
        order.sort_by(|a, b| (self.pushed[*b], of.cloud[*b]).partial_cmp(&(self.pushed[*a], of.cloud[*a])).unwrap_or(Ordering::Equal));
        let mut stays = vec![false; of.stays.len()];
        order[..(share * order.len() as f64) as usize].iter().for_each(|i| stays[*i] = true);
        self.tried(of.cloud.clone(), stays, of.least)
    }

    /// The best shape with this share of the material.
    fn keep(&self, share: f64) -> Result<Tried, Refusal> {
        let ask = Lighter { keep: self.pushed.clone(), dear: DEAR.to_vec(), settled: 0.05, rounds: ROUNDS, ..Lighter::to(share, 1.5 * self.problem.grid.side) };
        let light = lighter(&self.problem, &self.cases, &ask, self.runner, self.stop)?;
        let stays = light.stays.iter().map(|stays| *stays >= 0.5).collect();
        let tried = self.tried(light.stays, stays, light.least)?;
        Ok(Tried { steps: tried.steps + light.steps, ..tried })
    }

    /// How hard these cubes are stressed and how far they bend, with the others gone.
    fn tried(&self, cloud: Vec<f64>, stays: Vec<bool>, least: f64) -> Result<Tried, Refusal> {
        let whole = &self.problem.fill;
        // From what is held on to all that hangs on it. What does not is no part of the shape.
        let mut hangs: Vec<bool> = stays.iter().zip(&self.held).map(|(stays, held)| *stays && *held).collect();
        let joined: Vec<[usize; 2]> = self.beside.iter().filter(|pair| pair.iter().all(|cube| stays[*cube])).copied().collect();
        spread(&mut hangs, &joined);
        let stays = hangs;
        let full = whole.full.iter().zip(&stays).map(|(full, stays)| if *stays { *full } else { full * AIR as f32 }).collect();
        let mut problem = Problem { fill: Fill { full, cubes: whole.cubes.clone() }, ..self.problem.clone() };
        let much = |of: &dyn Fn(usize) -> bool| (0..stays.len()).filter(|i| of(*i)).map(|i| f64::from(whole.full[i])).sum::<f64>();
        let mut tried = Tried {
            share: much(&|i| stays[i]) / much(&|_| true),
            stays: vec![],
            cloud,
            hangs: self.pushed.iter().zip(&stays).all(|(pushed, stays)| !pushed || *stays),
            hard: (0.0, [0.0; 3]),
            bend: (0.0, [0.0; 3]),
            work: 0.0,
            least,
            residual: 0.0,
            steps: 0,
        };
        if !tried.hangs {
            return Ok(Tried { stays, ..tried });
        }
        let grid = self.problem.grid;
        for case in &self.cases {
            problem.loads.clone_from(case);
            let answer = solve(&problem, None, 1e-5, self.runner, self.stop)?;
            tried.steps += answer.steps;
            tried.residual = tried.residual.max(answer.residual);
            tried.work += case.iter().filter_map(|load| Some(load.amount * answer.at(load.node)?[usize::from(load.axis)])).sum::<f64>();
            for (i, stress) in inside(&problem, &answer, None)?.iter().enumerate().filter(|(i, _)| stays[*i]) {
                let corners = grid.corners(whole.cubes[i]);
                if !self.at_rim[i] {
                    let hard = self.stuff.hard(stress).0;
                    if hard > tried.hard.0 {
                        tried.hard = (hard, middle(&grid, &corners));
                    }
                }
                for node in corners {
                    let far = moves(&answer, node);
                    if far > tried.bend.0 {
                        tried.bend = (far, grid.at(node));
                    }
                }
            }
        }
        Ok(Tried { stays, ..tried })
    }

    /// Where material stays: 1 there, 0 where it can go, and nothing at all there in a cut.
    fn field(&self, model: &StudyModel, best: &Tried, longest: f64) -> StudyField {
        let (grid, fill) = (&self.problem.grid, &self.problem.fill);
        let nodes = self.problem.nodes();
        let mut round = vec![(0.0, 0.0); nodes.len()];
        for (cube, stays) in fill.cubes.iter().zip(&best.stays) {
            for node in grid.corners(*cube) {
                if let Ok(at) = nodes.binary_search(&node) {
                    round[at].0 += f64::from(u8::from(*stays));
                    round[at].1 += 1.0;
                }
            }
        }
        let shares: Vec<f64> = round.iter().map(|(stays, all)| stays / all).collect();
        let mut parts: Vec<StudyPartField> = model.bodies.iter().map(|_| StudyPartField { on_surface: vec![], moves: None }).collect();
        for body in &model.looked {
            let points = StudyPoints::new(&model.bodies[*body].drawn(longest), grid, fill, &nodes);
            parts[*body].on_surface = study_bytes(points.values(&shares));
        }
        let cubes: Vec<u32> = fill.cubes.iter().zip(&best.stays).filter(|(_, stays)| **stays).map(|(cube, _)| *cube).collect();
        let kept = Fill { full: vec![1.0; cubes.len()], cubes };
        let inside = Some(study_inside(grid, &kept, &nodes, &vec![1.0; nodes.len()]));
        StudyField { name: "stays".into(), mix: None, unit: StudyUnit::Times, top: Some(1.0), frames: 1, parts, inside }
    }
}

/// The share at which the limits are just kept, if the two that were tried lie on a straight line on paper with logarithmic
/// scales. In thousandths.
fn likely(fails: (u32, f64), holds: (u32, f64)) -> u32 {
    // In the middle between that and what is near enough.
    let aim = (1.0 + CLOSE) / 2.0;
    let (much, less) = (f64::from(holds.0), f64::from(fails.0));
    let share = if fails.1.is_finite() && fails.1 > holds.1 && holds.1 > 0.0 {
        less * (much / less).powf((fails.1 / aim).ln() / (fails.1 / holds.1).ln())
    } else {
        // Half the material takes about half the load, but nothing is known yet about less than this.
        (much * holds.1 / aim).max((less * much).sqrt())
    };
    share.round() as u32
}

/// The pairs of cubes that share a face.
fn beside(problem: &Problem) -> Vec<[usize; 2]> {
    let (grid, cubes) = (&problem.grid, &problem.fill.cubes);
    let place = |cube: u32| grid.cube_place(cube);
    let at: HashMap<[u32; 3], usize> = cubes.iter().enumerate().map(|(i, cube)| (place(*cube), i)).collect();
    let next = |i: usize, x: usize| {
        let mut to = place(cubes[i]);
        to[x] += 1;
        at.get(&to).map(|other| [i, *other])
    };
    (0..cubes.len()).flat_map(|i| (0..3).map(move |x| (i, x))).filter_map(|(i, x)| next(i, x)).collect()
}

fn moves(answer: &Answer, node: u32) -> f64 {
    answer.at(node).map_or(0.0, |v| v.iter().map(|v| v * v).sum::<f64>().sqrt())
}

fn middle(grid: &Grid, corners: &[u32; 8]) -> [f64; 3] {
    let sum = corners.iter().map(|node| grid.at(*node)).fold([0.0; 3], |sum, at| std::array::from_fn(|x| sum[x] + at[x]));
    sum.map(|v| v / 8.0)
}
