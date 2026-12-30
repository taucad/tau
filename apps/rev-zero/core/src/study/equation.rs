//! An equation of the project's own, for one number at every place: what flows is the study's law times the slope of that
//! number, and nothing is lost on the way. That is the equation of heat at rest, so it is asked as one: the
//! number stands for the temperature, and what a source puts in for watts. The bound of heat holds here too, for a law
//! that is the same in every direction.
//!
//! Nothing here decides: it gives numbers other names, and when there is an answer is in [`rules`].

use super::{Study, StudyCause, StudyFault, StudyHeat, StudyHeld, StudyHold, StudyKind, StudyLimit, StudyLoad, StudyModel, StudyOutcome, StudyUnit, rules};
use crate::analysis::{Runner, Stop};

/// How each measure is called in the study, and in the study of heat that stands for it.
const NAMES: [(&str, &str); 2] = [("highest", "hottest"), ("lowest", "coldest")];

/// Answers it with the solver of heat.
pub(super) fn equation(heat: &mut StudyHeat, study: &Study, model: &StudyModel, runner: &dyn Runner, stop: &Stop) -> Result<StudyOutcome, StudyFault> {
    if study.seconds.is_some() {
        return Err(StudyFault::one("An equation of your own is about what it comes to in the end, so it takes no “seconds”."));
    }
    if !rules::has_answer(false, !study.held.is_empty()) {
        return Err(StudyFault::one("Nothing keeps the number anywhere, so there is no one answer. Say with “value” where it is kept, and at what."));
    }
    let limit = |limit: &StudyLimit| {
        let what = NAMES.iter().find(|(name, _)| *name == limit.what).map_or(limit.what.as_str(), |(_, heat)| heat);
        StudyLimit { what: what.into(), ..limit.clone() }
    };
    let asked = Study {
        kind: StudyKind::Heat,
        // The law says it all. With a material named, nothing is said about what the part is made of.
        material: Some("pla".into()),
        held: study.held.iter().map(|held| StudyHeld { how: StudyHold::Temperature, ..held.clone() }).collect(),
        loads: study.loads.iter().map(|load| StudyLoad { what: StudyCause::Warmth, ..load.clone() }).collect(),
        expect: study.expect.iter().map(limit).collect(),
        ..study.clone()
    };
    let mut outcome = heat.answer(&asked, model, runner, stop)?;
    outcome.findings.retain_mut(|finding| {
        let Some((name, _)) = NAMES.iter().find(|(_, heat)| *heat == finding.name) else { return false };
        (finding.name, finding.unit) = ((*name).into(), StudyUnit::Times);
        true
    });
    for field in &mut outcome.fields {
        (field.name, field.unit) = (NAMES[0].0.into(), StudyUnit::Times);
    }
    outcome.assumed = vec!["Nothing passes the surfaces that the study says nothing about.".into()];
    if model.looked.len() > 1 {
        outcome.assumed.push("The law is the same in every part, and where parts touch they are as if they were one piece.".into());
    }
    Ok(outcome)
}
