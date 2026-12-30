//! Water that seeps through sand, foam or a filter. It obeys the same equation as heat at rest: pressure stands for
//! temperature, and what flows for watts. So a study of it is asked as one of heat, with the bound that is proved there.
//!
//! Nothing here decides: it gives numbers other names. When there is an answer, and when a stream comes in, is in [`rules`].

use super::{Study, StudyCause, StudyFault, StudyHeat, StudyHeld, StudyHold, StudyKind, StudyLimit, StudyLoad, StudyModel, StudyOutcome, StudyPlace, StudyUnit, rules};
use crate::analysis::{Mesh, Physics, Runner, Stop};

/// How it is called in a study, and in the study of heat that stands for it.
const LOSS: (&str, &str) = ("pressure_loss", "hottest");

/// Answers a study of seeping with the solver of heat.
pub(super) fn seepage(heat: &mut StudyHeat, bytes: u64, study: &Study, model: &StudyModel, runner: &dyn Runner, stop: &Stop) -> Result<StudyOutcome, StudyFault> {
    if study.law.is_empty() {
        let help = "Give “law”: 3 rows of 3 numbers, how fast water seeps in m/s where the pressure falls by 1 Pa in 1 m. Sand of 0.4 mm has 1.6e-7.";
        return Err(StudyFault::one(format!("Nobody has said how easily it lets water through. {help}")));
    }
    if study.seconds.is_some() {
        return Err(StudyFault::one("A study of seepage is about water that flows evenly, so it takes no “seconds”."));
    }
    if !rules::has_answer(false, !study.held.is_empty()) {
        return Err(StudyFault::one("Water has no way out. Say with “open” where it leaves."));
    }
    let finest = match study.grid {
        Some(side) => side / 1e3,
        None => model.finest(Physics::Flux, bytes).map_err(|refusal| super::study_refused(&refusal))?,
    };
    // Together, so that an opening beside a stream takes its share of the surface from it.
    let places: Vec<&StudyPlace> = study.held.iter().map(|held| &held.on).chain(study.loads.iter().map(|load| &load.on)).collect();
    let called = |at: usize| match at.checked_sub(study.held.len()) {
        None => format!("held {}", at + 1),
        Some(load) => format!("load “{}”", study.loads[load].name),
    };
    let found = model.places(&places, &called, finest)?;
    let load = |(load, place): (&StudyLoad, &Mesh)| {
        let comes = comes_in(place, &load.amount);
        // Rounding leaves a little of a stream that only runs along the surface.
        let most = load.amount.iter().map(|v| v * v).sum::<f64>().sqrt() * area(place);
        if load.on == StudyPlace::All || !rules::comes_in(comes, most) {
            return Err(StudyFault::one(format!("No water comes in at the load “{}”. Let “stream” point into the part at one of its faces.", load.name)));
        }
        Ok(StudyLoad { what: StudyCause::Warmth, amount: vec![comes], ..load.clone() })
    };
    let limit = |limit: &StudyLimit| StudyLimit { what: if limit.what == LOSS.0 { LOSS.1.into() } else { limit.what.clone() }, ..limit.clone() };
    let asked = Study {
        kind: StudyKind::Heat,
        // The law says it all. With a material named, nothing is said about what the part is made of.
        material: Some("pla".into()),
        held: study.held.iter().map(|held| StudyHeld { how: StudyHold::Temperature, amount: vec![0.0], ..held.clone() }).collect(),
        loads: study.loads.iter().zip(&found[study.held.len()..]).map(load).collect::<Result<_, _>>()?,
        expect: study.expect.iter().map(limit).collect(),
        ..study.clone()
    };
    let mut outcome = heat.answer(&asked, model, runner, stop)?;
    outcome.findings.retain(|finding| finding.name == LOSS.1);
    for finding in &mut outcome.findings {
        (finding.name, finding.unit) = (LOSS.0.into(), StudyUnit::Pascal);
    }
    for field in &mut outcome.fields {
        (field.name, field.unit) = (LOSS.0.into(), StudyUnit::Pascal);
    }
    outcome.assumed = vec![
        "All of it is full of water, which comes in evenly over each place.".into(),
        "The weight of the water is not in the pressure. Water stands on top when the loss is more than 98 Pa for each cm from there to the opening.".into(),
    ];
    if model.looked.len() > 1 {
        outcome.assumed.push("Water seeps through every part equally well.".into());
    }
    Ok(outcome)
}

/// Twice the area of a triangle, along its outer normal.
fn normal(mesh: &Mesh, corners: &[u32; 3]) -> [f64; 3] {
    let [a, b, c] = corners.map(|corner| mesh.points[corner as usize]);
    let (u, v): ([f64; 3], [f64; 3]) = (std::array::from_fn(|x| b[x] - a[x]), std::array::from_fn(|x| c[x] - a[x]));
    std::array::from_fn(|x| u[(x + 1) % 3] * v[(x + 2) % 3] - u[(x + 2) % 3] * v[(x + 1) % 3])
}

fn area(mesh: &Mesh) -> f64 {
    mesh.triangles.iter().map(|corners| normal(mesh, corners).iter().map(|v| v * v).sum::<f64>().sqrt() / 2.0).sum()
}

/// What a stream of this speed brings in through a surface, in m³/s.
fn comes_in(mesh: &Mesh, speed: &[f64]) -> f64 {
    -mesh.triangles.iter().map(|corners| normal(mesh, corners).iter().zip(speed).map(|(n, v)| n * v).sum::<f64>() / 2.0).sum::<f64>()
}
