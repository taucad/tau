//! How far a part warps when it is printed, from how much its plastic shrinks as it cools.
//!
//! When the part comes off the bed decides nearly all of it, and nobody knows that before. So unless the study says when, there
//! are two answers: off the bed too soon, and on it to the end.
//!
//! Nothing here decides: it lays things out, solves and adds up. In what steps a print grows, and when it comes off the bed
//! too soon, is in [`rules`], and whether a limit is kept in `protocol/limits.rs`.

use super::keep::Namer;
use super::on_grid::bounds;
use super::rules;
use super::{
    Study, StudyAgainst, StudyBound, StudyCheck, StudyFault, StudyField, StudyFinding, StudyHold, StudyModel, StudyOff, StudyOutcome, StudyPart,
    StudyPartField, StudyPoints, StudyRange, StudyStuff, StudyUnit, study_bytes, study_inside, study_plan_whole, study_refused, study_spot,
};
use crate::analysis::printed::{Printed, Printing, printed};
use crate::analysis::{Physics, Refusal, Runner, Stop, Values};
use crate::materials::{Material, material};
use crate::protocol::{LimitSide, within};

const USUAL: &str = "pla";
/// °C.
const ROOM: f64 = 20.0;
/// Cubes that are solved for at most. A print is solved about as often as it has steps.
const CUBES: f64 = 100_000.0;
/// The layers of a usual print, in metres.
const LAYER: f64 = 0.2e-3;
const STEPS: u32 = 24;
/// What a printer, its bed and its chamber add to or take from a warp, as a share. A limit counts as kept only with that
/// much to spare.
const UNSURE: f64 = 0.5;

struct OnGrid {
    gridded: super::StudyGridded,
    /// One for each height at which it comes off the bed.
    prints: Vec<Printed>,
}

pub(super) fn printing(bytes: u64, study: &Study, model: &StudyModel, runner: &dyn Runner, stop: &Stop) -> Result<StudyOutcome, StudyFault> {
    if study.seconds.is_some() {
        return Err(StudyFault::one("A study of printing is about the finished part, so it takes no “seconds”."));
    }
    let refused = |refusal: Refusal| study_refused(&refusal);
    let mut assumed = vec![];
    let made_of = made_of(study, model, &mut assumed)?;
    let lacks = |what: &str| StudyFault::one(format!("Nobody knows {what} {}. Name PLA, PETG, ABS or polycarbonate with “material”.", made_of.name));
    let young = made_of.young.ok_or_else(|| lacks("how stiff"))?;
    let grows = made_of.heat.expansion.ok_or_else(|| lacks("the shrinkage of"))?;
    let sets_at = made_of.heat.sets_at.ok_or_else(|| lacks("the temperature that hardens"))?;
    let poisson = made_of.poisson.unwrap_or(0.35);
    let shrinks = grows * (sets_at - ROOM);

    let [low, high] = bounds(model.looks_at().flat_map(|body| &body.shape.surface.points));
    let height = high[2] - low[2];
    let sticks = study.held.iter().find(|held| held.how == StudyHold::Sticks).and_then(|held| held.amount.first()).map(|high| high / 1e3);
    let leaves: Vec<f64> = sticks.map_or_else(|| vec![rules::loose_at(height), height], |sticks| vec![sticks.min(height)]);
    let first = leaves[0];
    let side = match study.grid {
        Some(side) => side / 1e3,
        None => {
            let finest = model.finest(Physics::Solid, bytes).map_err(refused)?;
            let volume = model.looks_at().map(|body| Ok(crate::analysis::balance::weight(&body.shape.surface, 1.0)?.kilograms)).sum::<Result<f64, Refusal>>();
            let many = volume.map_err(refused)? / (first / 4.0).powi(3);
            (first / f64::from(rules::layers_until_loose(many, CUBES))).max(finest)
        }
    };
    // A whole number of cubes until it comes off, and an even one, so that cubes twice as large do as well.
    let layers = (first / side).round().max(1.0);
    let side = first / if layers > 1.0 { 2.0 * (layers / 2.0).ceil() } else { 1.0 };
    let has_coarse = layers > 1.0;
    // Cubes twice as large are laid down twice as thick.
    let at_once = rules::grows_by((height / side).ceil() as u32, STEPS);
    let to_come = rules::still_to_come(side * f64::from(at_once), LAYER);
    let values = Values::stiff(young, poisson);
    let on_grid = |side: f64| -> Result<OnGrid, Refusal> {
        let gridded = model.on_grid(side)?;
        let layers = (height / side).ceil() as u32;
        let print = |leaves: &f64| {
            let lets_go = if *leaves >= height { layers + 1 } else { ((leaves / side).round() as u32).max(1) };
            let how = Printing { material: values, shrinks: [shrinks; 3], at_once, lets_go };
            printed(gridded.grid, &gridded.fill, &how, 1e-4, runner, stop)
        };
        let prints = leaves.iter().map(print).collect::<Result<Vec<_>, _>>()?;
        Ok(OnGrid { gridded, prints })
    };
    let coarse = match has_coarse.then(|| on_grid(2.0 * side)) {
        Some(Ok(coarse)) => Some(coarse),
        // Too thin for it.
        None | Some(Err(Refusal::Empty | Refusal::Loose(_))) => None,
        Some(Err(refusal)) => return Err(refused(refusal)),
    };
    let fine = on_grid(side).map_err(refused)?;

    // Each answer for the layers of a printer, which are thinner than the cubes, and how much that added.
    let warps: Vec<(f64, Option<f64>)> = fine
        .prints
        .iter()
        .enumerate()
        .map(|(i, print)| {
            let warp = print.warp * 1e3;
            let more = coarse.as_ref().map(|coarse| to_come * (warp - coarse.prints[i].warp * 1e3));
            ((warp + more.unwrap_or(0.0)).max(0.0), more.map(f64::abs))
        })
        .collect();
    let worst = (0..warps.len()).max_by(|a, b| warps[*a].0.total_cmp(&warps[*b].0)).unwrap_or(0);
    let (value, moved) = warps[worst];
    let least = |by: &dyn Fn(f64, f64) -> f64, from: f64, pick: fn(f64, f64) -> f64| warps.iter().map(|(warp, moved)| by(*warp, moved.unwrap_or(*warp))).fold(from, pick);
    let (lowest, highest) = (least(&|warp, _| warp, f64::INFINITY, f64::min), least(&|warp, _| warp, 0.0, f64::max));
    let (can_be, may_be) = (
        least(&|warp, moved| (warp * (1.0 - UNSURE) - moved).max(0.0), f64::INFINITY, f64::min),
        least(&|warp, moved| warp * (1.0 + UNSURE) + moved, 0.0, f64::max),
    );
    let print = &fine.prints[worst];
    let (grid, fill) = (&fine.gridded.grid, &fine.gridded.fill);
    let foot = print.moved.nodes.iter().zip(print.moved.field.as_chunks::<3>().0);
    let bottom = print.moved.nodes.first().map_or(low[2], |n| grid.at(*n)[2]);
    let lifts = foot.filter(|(n, _)| grid.at(**n)[2] == bottom).max_by(|a, b| a.1[2].total_cmp(&b.1[2])).map(|(n, _)| study_spot(grid.at(*n)));
    let finding = |limit| StudyFinding {
        name: "warp".into(),
        mix: None,
        value,
        unit: StudyUnit::Millimetre,
        off: StudyOff { solver: None, grid: moved.filter(|_| value > 0.0).map(|moved| moved / value) },
        sure: Some(StudyRange { lowest: can_be, highest: may_be }),
        range: (warps.len() > 1).then_some(StudyRange { lowest, highest }),
        at: lifts,
        limit,
    };
    let limits: Vec<_> = study.expect.iter().filter(|limit| limit.what == "warp").collect();
    let against = |limit: &super::StudyLimit| {
        let side = if limit.bound == StudyBound::Above { LimitSide::Above } else { LimitSide::Below };
        StudyAgainst { bound: limit.bound, value: limit.value, met: within(can_be, may_be, side, limit.value) }
    };
    let findings = if limits.is_empty() { vec![finding(None)] } else { limits.into_iter().map(|limit| finding(Some(against(limit)))).collect() };

    let longest = 2e3 * side;
    let drawn: Vec<(usize, StudyPoints)> = model
        .looked
        .iter()
        .map(|body| (*body, StudyPoints::new(&model.bodies[*body].drawn(longest), grid, fill, &print.moved.nodes)))
        .collect();
    let called = |i: usize| match leaves[i] {
        leaves if leaves >= height => "on the bed to the end".to_owned(),
        leaves => format!("off the bed at {} mm", (leaves * 1e4).round() / 10.0),
    };
    let field = |(i, print): (usize, &Printed)| {
        // As large as the number that is shown.
        let size = if print.warp > 0.0 { warps[i].0 / print.warp } else { 1e3 };
        let along: [Vec<f64>; 3] = std::array::from_fn(|x| print.moved.field.as_chunks::<3>().0.iter().map(|v| v[x] * size).collect());
        let mut parts: Vec<StudyPartField> = model.bodies.iter().map(|_| StudyPartField { on_surface: vec![], moves: None }).collect();
        for (body, points) in &drawn {
            let [x, y, z] = std::array::from_fn(|axis| points.values(&along[axis]).collect::<Vec<f64>>());
            let moves = study_bytes(x.iter().zip(&y).zip(&z).flat_map(|((x, y), z)| [*x, *y, *z]));
            parts[*body] = StudyPartField { on_surface: study_bytes(z), moves: Some(moves) };
        }
        let inside = Some(study_inside(grid, fill, &print.moved.nodes, &along[2]));
        StudyField { name: "warp".into(), mix: (leaves.len() > 1).then(|| called(i)), unit: StudyUnit::Millimetre, top: None, frames: 1, parts, inside }
    };
    // The worse one first, which is the one that the finding points at.
    let mut fields: Vec<StudyField> = fine.prints.iter().enumerate().map(field).collect();
    fields.swap(0, worst);

    if leaves.len() > 1 {
        let of = |i: usize| format!("{} mm {}", (warps[i].0 * 100.0).round() / 100.0, called(i));
        assumed.push(format!("When it comes off the bed decides how far it warps: {}, and {}.", of(0), of(1)));
    }
    assumed.push(format!(
        "It is printed solid, standing as it does in the model, and each layer shrinks by {:.2}%: what {} does from {sets_at} °C, where it turns hard, to a room of {ROOM} °C.",
        shrinks * 100.0,
        made_of.name
    ));
    assumed.push("A warm chamber, supports, and plastic that gives way while it is warm are left out. Take the number as a guide: a printer can easily be half of it off.".into());
    if model.looked.len() > 1 {
        assumed.push("All parts are printed together as one piece. Name one with “of” to look at it alone.".into());
    }
    let stuff = vec![StudyStuff { size: young, ratios: vec![poisson, shrinks], density: 1.0 }];
    let part = StudyPart { shape: model.name(), grid: study.grid.unwrap_or(0.0), stuff, places: vec![None; study.held.len()], judged_by: vec![], scripts: [0; 16], rest: Namer::new("printing").done() };
    let check = StudyCheck {
        imbalance: 0.0,
        residual: fine.prints.iter().map(|print| print.moved.residual).fold(0.0, f64::max),
        off: None,
        steps: fine.prints.iter().map(|print| print.moved.steps).max().unwrap_or(0),
    };
    Ok(StudyOutcome { study: study_plan_whole(study, &part).name(), findings, longest, fields, check, found: vec![], assumed })
}

fn made_of(study: &Study, model: &StudyModel, assumed: &mut Vec<String>) -> Result<&'static Material, StudyFault> {
    let named = |id: &str| material(id).ok_or_else(|| StudyFault::one(format!("There is no material “{id}” in the table.")));
    if let Some(id) = &study.material {
        return named(id);
    }
    let mut found = model.looks_at().map(|body| body.material);
    let first = found.next().flatten();
    if found.any(|other| other.map(|m| m.id) != first.map(|m| m.id)) {
        return Err(StudyFault::one("The parts are of different materials. Name one part with “of”, or the plastic of all of them with “material”."));
    }
    if let Some(material) = first {
        return Ok(material);
    }
    let usual = named(USUAL)?;
    assumed.push(format!("Nobody has said what it is made of, so {} was taken.", usual.name));
    Ok(usual)
}
