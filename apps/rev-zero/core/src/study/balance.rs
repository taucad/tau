//! What parts weigh together, the slope at which they fall over, and how they lie in water. From the drawn surfaces, with
//! nothing solved.
//!
//! Nothing here decides: it adds up. What counts twice, what comes back in water and which angle is tried next is in
//! [`rules`].

use std::collections::BTreeMap;

use super::keep::Namer;
use super::on_grid::bounds;
use super::rules;
use super::{
    Study, StudyBody, StudyCheck, StudyFault, StudyFinding, StudyHold, StudyModel, StudyOff, StudyOutcome, StudyPart, StudySpot, StudyStuff, StudyUnit,
    study_against, study_sure, study_plan_whole, study_refused, study_spot,
};
use crate::analysis::balance::{Water, Weight, stands, together, weight};
use crate::analysis::{Fill, Grid, Mesh, Refusal, fill};
use crate::materials::{fluid, material};

/// What a part is taken to be made of when nobody has said.
const USUAL: &str = "pla";
/// Further above its lowest point than this, in metres, something does not stand on the floor.
const STANDS: f64 = 0.05e-3;
/// Cubes in the box round it, to find what is hollow. The second is finer, and what changes is about what is missing.
const CUBES: [f64; 2] = [100_000.0, 600_000.0];

pub(super) fn balance(study: &Study, model: &StudyModel) -> Result<StudyOutcome, StudyFault> {
    if study.seconds.is_some() {
        return Err(StudyFault::one("A study of balance is about things at rest, so it takes no “seconds”."));
    }
    let refused = |refusal: Refusal| study_refused(&refusal);
    let mut assumed = vec![];
    let densities: Vec<f64> = model.looks_at().map(|body| density(study, body, &mut assumed)).collect::<Result<_, _>>()?;
    let mut surface = Mesh::default();
    model.looks_at().for_each(|body| super::model::add(&mut surface, &body.shape.surface));
    let [low, high] = bounds(surface.points.iter());
    let long = (0..3).map(|x| high[x] - low[x]).fold(0.0, f64::max);
    let sides = match study.grid {
        Some(side) => [side * 2e-3, side * 1e-3],
        None => {
            // A thin sheet counts as a tenth as thick as it is long, or its cubes would be far too small.
            let volume: f64 = (0..3).map(|x| (high[x] - low[x]).max(long / 10.0)).product();
            CUBES.map(|many| (volume / many).cbrt())
        }
    };
    let (weighs, off, overlaps) = weighed(model, &densities, sides).map_err(refused)?;
    assumed.push("Every part is solid all through, as it is drawn.".into());
    if overlaps {
        assumed.push("Parts that reach into each other were counted once where they do.".into());
    }
    let mut findings = Findings { study, all: vec![] };
    findings.add("mass", weighs.kilograms * 1e3, StudyUnit::Gram, off, Some(study_spot(weighs.middle)));
    if study.held.iter().any(|held| held.how == StudyHold::Floats) {
        if overlaps {
            return Err(StudyFault::one("Parts reach into each other, so it cannot be said how much water they push aside. Join them into one part."));
        }
        assumed.push(format!("The water is fresh, at 20 °C, and still. Nothing soaks it up, and a gap narrower than {gap} mm is closed.", gap = (sides[1] * 1e4).round() / 10.0));
        floats(&mut findings, &surface, weighs, long, sides, &mut assumed)?;
        findings.all.rotate_left(1);
    } else {
        let stands = stands(&surface, weighs.middle, STANDS).map_err(refused)?;
        // In the middle of the edge that it falls over.
        let out = |p: &[f64; 2]| p[0] * stands.towards[0] + p[1] * stands.towards[1];
        let far = stands.foot.iter().map(out).fold(f64::NEG_INFINITY, f64::max);
        let edge: Vec<&[f64; 2]> = stands.foot.iter().filter(|p| far - out(p) < STANDS).collect();
        let middle = |x: usize| edge.iter().map(|p| p[x]).sum::<f64>() / edge.len().max(1) as f64;
        findings.add("tips_at", stands.tips_at, StudyUnit::Degree, off, Some(study_spot([middle(0), middle(1), low[2]])));
        findings.all.rotate_left(1);
        assumed.push("The floor is flat and rough, so it falls over before it slides, and nothing bends or comes loose.".into());
    }
    let stuff = densities.iter().map(|density| StudyStuff { size: 1.0, ratios: vec![*density], density: 1.0 }).collect();
    let part = StudyPart { shape: model.name(), grid: study.grid.unwrap_or(0.0), stuff, places: vec![], judged_by: vec![], scripts: [0; 16], rest: Namer::new("balance").done() };
    Ok(StudyOutcome {
        study: study_plan_whole(study, &part).name(),
        findings: findings.all,
        longest: long * 1e3,
        fields: vec![],
        check: StudyCheck { imbalance: 0.0, residual: 0.0, off: None, steps: 0 },
        found: vec![],
        assumed,
    })
}

struct Findings<'a> {
    study: &'a Study,
    all: Vec<StudyFinding>,
}

impl Findings<'_> {
    /// `off` is a share that is estimated. Nothing is solved for, so nothing is off because of that.
    fn add(&mut self, name: &str, value: f64, unit: StudyUnit, off: Option<f64>, at: Option<StudySpot>) {
        let off = StudyOff { solver: Some(0.0), grid: off };
        let one = |limit| StudyFinding { name: name.into(), mix: None, value, unit, off, range: None, sure: study_sure(value, off.whole()), at, limit };
        let mut limits = self.study.expect.iter().filter(|limit| limit.what == name).peekable();
        if limits.peek().is_none() {
            self.all.push(one(None));
        }
        self.all.extend(limits.map(|limit| one(Some(study_against(value, off.whole(), limit)))));
    }

    /// Something that cannot be said of this part, so only a limit on it is answered, and with the worst there is.
    fn worst(&mut self, name: &str, value: f64, unit: StudyUnit, off: Option<f64>) {
        if self.study.expect.iter().any(|limit| limit.what == name) {
            self.add(name, value, unit, off, None);
        }
    }
}

fn density(study: &Study, body: &StudyBody, assumed: &mut Vec<String>) -> Result<f64, StudyFault> {
    if let Some(fluid) = body.fluid {
        assumed.push(format!("{} does not slosh: it moves with what holds it.", body.called()));
        return Ok(fluid.density);
    }
    let named = |id: &str| material(id).ok_or_else(|| StudyFault::one(format!("There is no material “{id}” in the table.")));
    if let Some(id) = &study.material {
        return Ok(named(id)?.density);
    }
    match body.material {
        Some(material) => Ok(material.density),
        None => {
            let usual = named(USUAL)?;
            let sentence = format!("Nobody has said what {} is made of, so {} was taken.", body.called(), usual.name);
            if !assumed.contains(&sentence) {
                assumed.push(sentence);
            }
            Ok(usual.density)
        }
    }
}

/// The weight of all parts together, how far off it may be, and whether some reach into each other. Each part is weighed
/// exactly, and what two of them both fill is found on a grid and taken off once.
fn weighed(model: &StudyModel, densities: &[f64], sides: [f64; 2]) -> Result<(Weight, Option<f64>, bool), Refusal> {
    let each = model.looks_at().zip(densities).map(|(body, density)| weight(&body.shape.surface, *density)).collect::<Result<Vec<_>, _>>()?;
    let exact = together(&each).ok_or(Refusal::Empty)?;
    if each.len() == 1 {
        return Ok((exact, Some(0.0), false));
    }
    let on_grid = |side: f64| -> Result<(Weight, bool), Refusal> {
        let [low, high] = bounds(model.looks_at().flat_map(|body| &body.shape.surface.points));
        let grid = Grid::round(low, high, side)?;
        let mut cubes: BTreeMap<u32, Vec<(f64, usize)>> = BTreeMap::new();
        for (part, body) in model.looks_at().enumerate() {
            let fill = match fill(&body.shape.surface, &grid) {
                Err(Refusal::Empty) => Fill::default(),
                other => other?,
            };
            fill.cubes.iter().zip(&fill.full).for_each(|(cube, full)| cubes.entry(*cube).or_default().push((f64::from(*full), part)));
        }
        let volume = grid.side.powi(3);
        let (mut apart, mut once, mut all) = (0.0, 0.0, vec![exact]);
        for (cube, mut parts) in cubes {
            // The one that has most of a cube keeps its share, as on every other grid of a study.
            parts.sort_by(|a, b| b.0.total_cmp(&a.0).then(a.1.cmp(&b.1)));
            let at = grid.cube_place(cube);
            let middle = std::array::from_fn(|x| grid.origin[x] + (f64::from(at[x]) + 0.5) * grid.side);
            let mut room = 1.0;
            for (full, part) in parts {
                let stays = full.min(room);
                room -= stays;
                apart += full;
                once += stays;
                all.push(Weight { kilograms: (stays - full) * volume * densities[part], middle });
            }
        }
        Ok((together(&all).ok_or(Refusal::Empty)?, rules::counts_twice(apart, once)))
    };
    let (coarse, _) = on_grid(sides[0])?;
    let (fine, overlaps) = on_grid(sides[1])?;
    if !overlaps {
        return Ok((exact, Some(0.0), false));
    }
    let off = (fine.kilograms / coarse.kilograms - 1.0).abs();
    Ok((fine, Some(off), true))
}

/// How it lies in water, on one grid.
struct Lies {
    carries: f64,
    /// `None` when it finds no rest before it turns over or fills.
    rests: Option<Rests>,
}

struct Rests {
    draught: f64,
    leans: f64,
    comes_back: f64,
}

fn floats(findings: &mut Findings, surface: &Mesh, weighs: Weight, long: f64, sides: [f64; 2], assumed: &mut Vec<String>) -> Result<(), StudyFault> {
    let water = fluid("water-20").ok_or_else(|| StudyFault::one("The table has no water."))?.density;
    let lies = |side: f64| -> Result<Lies, StudyFault> {
        let sea = Water::new(surface, weighs, water, side).map_err(|refusal| study_refused(&refusal))?;
        Ok(Lies { carries: sea.carries(), rests: rests(&sea, 1e-6 * long) })
    };
    let (coarse, fine) = (lies(sides[0])?, lies(sides[1])?);
    let off = |now: f64, before: Option<f64>| before.map(|before| if now == before { 0.0 } else { (now - before).abs() / now.abs() });
    findings.add("carries", fine.carries, StudyUnit::Times, off(fine.carries, Some(coarse.carries)), None);
    match (&fine.rests, coarse.rests) {
        (Some(now), before) => {
            let before = before.as_ref();
            findings.add("draught", now.draught * 1e3, StudyUnit::Millimetre, off(now.draught, before.map(|b| b.draught)), None);
            findings.add("leans", now.leans, StudyUnit::Degree, off(now.leans, before.map(|b| b.leans)), None);
            findings.add("comes_back", now.comes_back, StudyUnit::Degree, off(now.comes_back, before.map(|b| b.comes_back)), None);
        }
        (None, _) => {
            let sinks = fine.carries < 1.0;
            assumed.push(if sinks { "It sinks, so there is no more to say of how it floats." } else { "It turns over or fills before it finds a way to lie." }.into());
            findings.worst("draught", long * 1e3, StudyUnit::Millimetre, None);
            findings.worst("leans", 180.0, StudyUnit::Degree, None);
            findings.worst("comes_back", 0.0, StudyUnit::Degree, Some(0.0));
        }
    }
    Ok(())
}

/// Where it comes to rest when it is put into water as it is drawn, and how far it can be pushed over from there. It is
/// turned about x and about y, each alone.
fn rests(sea: &Water, least: f64) -> Option<Rests> {
    let arm = |axis: usize, degrees: f64| sea.heeled(axis, degrees).map(|heeled| heeled.arm);
    // The last angle that the water still turns on from, starting upright and going the way it is turned.
    let settles = |axis: usize| -> Option<f64> {
        let first = arm(axis, 0.0)?;
        if first.abs() <= least {
            return Some(0.0);
        }
        let way = -first.signum();
        let (mut goes_on, mut stops) = (0.0, None);
        while let Some(next) = rules::next_lean(goes_on, stops) {
            if arm(axis, way * next)? * way < 0.0 { goes_on = next } else { stops = Some(next) }
        }
        stops.map(|stops| way * (goes_on + stops) / 2.0)
    };
    let leans = [settles(0)?, settles(1)?];
    let comes_back = &|axis: usize, way: f64| {
        let (mut back, mut lost) = (0.0, None);
        while let Some(next) = rules::next_lean(back, lost) {
            if rules::turns_back(arm(axis, leans[axis] + way * next).map(|arm| arm * way), least) { back = next } else { lost = Some(next) }
        }
        back
    };
    let ways = [(0, 1.0), (0, -1.0), (1, 1.0), (1, -1.0)];
    let least_back = std::thread::scope(|all| {
        let all = ways.map(|(axis, way)| all.spawn(move || comes_back(axis, way)));
        // One that broke down found nothing that comes back.
        all.map(|one| one.join().unwrap_or(0.0)).into_iter().fold(180.0, f64::min)
    });
    let most = usize::from(leans[1].abs() > leans[0].abs());
    Some(Rests { draught: sea.heeled(most, leans[most])?.draught, leans: leans[most].abs(), comes_back: least_back })
}
