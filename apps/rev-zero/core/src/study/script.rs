//! Studies written in TypeScript, and measures of the project's own.
//!
//! A script gives a study as the same data that the JSON has, so it goes through the same checks, and what runs later
//! does not know where it came from. A measure is a function that turns a result into one number. It stays in the script,
//! and the study names it ([`StudyOwn`](super::StudyOwn)). The helpers are in `replicad/js/study.ts`.
//!
//! Scripts run where Replicad's run, so an app without Replicad has none (feature `replicad`).

use super::{Study, StudyFault, StudyFinding, StudyOutcome};
use crate::engine::ProjectFile;

/// A study that a script gave, and what it printed.
#[derive(uniffi::Record, Clone, Debug, PartialEq)]
pub struct StudyScript {
    pub study: Study,
    pub printed: Vec<String>,
}

/// The surface that the fields of an outcome are on, for measures that look at a place.
#[derive(uniffi::Record, Clone, Debug, PartialEq)]
pub struct StudySurface {
    /// x, y and z of each point in millimetres of the model, as little-endian `f32`. One list for each placed part, of the
    /// mesh that the outcome's fields belong to.
    pub parts: Vec<Vec<u8>>,
    pub places: Vec<StudyNamedPoints>,
}

/// A face, or where another part touches.
#[derive(uniffi::Record, Clone, Debug, PartialEq)]
pub struct StudyNamedPoints {
    pub name: String,
    /// Which points, counted through all the parts.
    pub points: Vec<u32>,
}

/// What the measures of the project's own gave.
#[derive(uniffi::Record, Clone, Debug, PartialEq)]
pub struct StudyMeasured {
    /// Nobody knows how far off these are, and `limit` is empty. Whoever judges the other findings judges these.
    pub findings: Vec<StudyFinding>,
    /// Why a measure gave nothing, in sentences.
    pub problems: Vec<String>,
}

/// The study in the script at `path`. `files` are those of the project that it can import.
#[uniffi::export]
pub fn study_from_script(path: String, files: Vec<ProjectFile>) -> Result<StudyScript, StudyFault> {
    run::study(&path, &files)
}

/// Works out the study's own measures for each mix of `outcome`.
#[uniffi::export]
pub fn study_measure(
    study: &Study,
    outcome: &StudyOutcome,
    surface: &StudySurface,
    files: Vec<ProjectFile>,
) -> Result<StudyMeasured, StudyFault> {
    if study.own.is_empty() {
        return Ok(StudyMeasured { findings: Vec::new(), problems: Vec::new() });
    }
    run::measure(study, outcome, surface, &files)
}

/// Names every script that the study's measures are made of, for [`StudyPart::scripts`](super::StudyPart::scripts).
pub fn study_script_name(study: &Study, files: &[ProjectFile]) -> Result<super::StudyName, StudyFault> {
    if study.own.is_empty() { Ok([0; 16]) } else { run::name(study, files) }
}

#[cfg(not(feature = "replicad"))]
mod run {
    use super::*;

    fn none<T>() -> Result<T, StudyFault> {
        Err(StudyFault::one("This version of Rev0 does not run scripts. Write the study as JSON, without measures of its own."))
    }

    pub fn study(_: &str, _: &[ProjectFile]) -> Result<StudyScript, StudyFault> {
        none()
    }

    pub fn measure(_: &Study, _: &StudyOutcome, _: &StudySurface, _: &[ProjectFile]) -> Result<StudyMeasured, StudyFault> {
        none()
    }

    pub fn name(_: &Study, _: &[ProjectFile]) -> Result<super::super::StudyName, StudyFault> {
        none()
    }
}

#[cfg(feature = "replicad")]
mod run {
    use std::collections::{BTreeMap, BTreeSet};
    use std::sync::LazyLock;

    use rev_zero_replicad::{Engine, Error, Program};
    use serde_json::{Map, Value, json};

    use super::*;
    use crate::source::line_of;
    use crate::study::keep::Namer;
    use crate::study::{StudyField, StudyName, StudyOff, StudyOwn, study_from_json};

    /// Studies make no shapes, so this one keeps none and does not grow.
    static ENGINE: LazyLock<Engine> = LazyLock::new(Engine::default);

    fn read(files: &[ProjectFile], path: &str) -> Option<String> {
        let file = files.iter().find(|file| file.path == path)?;
        Some(std::str::from_utf8(file.bytes.as_deref()?).ok()?.to_owned())
    }

    fn program(path: &str, files: &[ProjectFile]) -> Result<Program, StudyFault> {
        Program::study(path, &|path| read(files, path)).map_err(|error| fault(error, files))
    }

    fn ask(program: &Program, asked: &Value, files: &[ProjectFile]) -> Result<(Value, Vec<String>), StudyFault> {
        let (answer, printed) = ENGINE.ask(program, &asked.to_string(), &|| false).map_err(|error| fault(error, files))?;
        let answer = serde_json::from_str(&answer).map_err(|_| StudyFault::one("The script gave no answer."))?;
        Ok((answer, printed))
    }

    fn fault(error: Error, files: &[ProjectFile]) -> StudyFault {
        StudyFault::one(match error {
            Error::Script { path, fault } => match fault.offset {
                Some(at) => format!("{path}, line {}: {}", line_of(&read(files, &path).unwrap_or_default(), at), fault.reason),
                None => format!("{path}: {}", fault.reason),
            },
            Error::Failed(reason) | Error::Unfinished(reason) => reason,
            Error::Stopped => "The script was stopped.".to_owned(),
            Error::OutOfMemory => "There was not enough memory.".to_owned(),
        })
    }

    pub fn study(path: &str, files: &[ProjectFile]) -> Result<StudyScript, StudyFault> {
        let (mut answer, printed) = ask(&program(path, files)?, &Value::Null, files)?;
        let own: Map<String, Value> = answer["own"]
            .as_array()
            .into_iter()
            .flatten()
            .filter_map(|own| Some((own["name"].as_str()?.to_owned(), json!({ "unit": own["unit"], "from": path }))))
            .collect();
        let mut study = answer["study"].take();
        if let Some(study) = study.as_object_mut()
            && !own.is_empty()
        {
            study.insert("own".into(), own.into());
        }
        Ok(StudyScript { study: study_from_json(study.to_string())?, printed })
    }

    /// Numbers for a script. It has no other way to say that there is none.
    fn numbers(bytes: &[u8]) -> Vec<Value> {
        let (values, _) = bytes.as_chunks::<4>();
        let number = |value: &[u8; 4]| Some(f32::from_le_bytes(*value)).filter(|value| value.is_finite());
        values.iter().map(|value| number(value).map_or(Value::Null, Value::from)).collect()
    }

    /// The last moment of a list that has several after each other.
    fn last(bytes: &[u8], frames: u32) -> &[u8] {
        let one = bytes.len() / frames.max(1) as usize;
        &bytes[bytes.len() - one..]
    }

    /// A field over the points of every part, one after the other. A part that the study does not look at has no values.
    fn field(field: &StudyField, surface: &StudySurface) -> Result<Value, StudyFault> {
        if field.parts.len() != surface.parts.len() {
            return Err(StudyFault::one("The result is of another model."));
        }
        let has_moves = field.parts.iter().any(|part| part.moves.is_some());
        let (mut values, mut moves) = (Vec::new(), Vec::new());
        for (part, points) in field.parts.iter().zip(&surface.parts) {
            let count = points.len() / 12;
            for (from, to, each) in [(Some(&part.on_surface), &mut values, 1), (part.moves.as_ref(), &mut moves, 3)] {
                let found = from.map_or(&[][..], |bytes| last(bytes, field.frames));
                match found.len() {
                    0 => to.extend(std::iter::repeat_n(Value::Null, count * each)),
                    length if length == 4 * count * each => to.extend(numbers(found)),
                    _ => return Err(StudyFault::one("The result is of another model.")),
                }
            }
        }
        Ok(json!({ "values": values, "moves": has_moves.then_some(moves) }))
    }

    pub fn measure(
        study: &Study,
        outcome: &StudyOutcome,
        surface: &StudySurface,
        files: &[ProjectFile],
    ) -> Result<StudyMeasured, StudyFault> {
        let mut mixes: Vec<&Option<String>> = Vec::new();
        for field in &outcome.fields {
            if !mixes.contains(&&field.mix) {
                mixes.push(&field.mix);
            }
        }
        let results = mixes.iter().map(|mix| {
            let fields = outcome.fields.iter().filter(|field| &&field.mix == mix);
            fields.map(|one| Ok((one.name.clone(), field(one, surface)?))).collect::<Result<Map<_, _>, StudyFault>>()
        });
        let results: Vec<_> = results.collect::<Result<_, _>>()?;
        let places: Map<String, Value> =
            surface.places.iter().map(|place| (place.name.clone(), place.points.as_slice().into())).collect();
        let points: Vec<Value> = surface.parts.iter().flat_map(|points| numbers(points)).collect();
        let asked = json!({ "points": points, "places": places, "results": results });

        let mut scripts: BTreeMap<&str, Vec<&StudyOwn>> = BTreeMap::new();
        for own in &study.own {
            scripts.entry(&own.from).or_default().push(own);
        }
        let (mut findings, mut problems) = (Vec::new(), Vec::new());
        for (path, wanted) in scripts {
            let (answer, _) = ask(&program(path, files)?, &asked, files)?;
            for own in wanted {
                let gave = answer.as_array().into_iter().flatten().find(|it| it["name"] == own.name.as_str());
                let Some(gave) = gave.and_then(|gave| gave["gave"].as_array()) else {
                    problems.push(format!("{path} has no measure “{}” any more.", own.name));
                    continue;
                };
                for (mix, gave) in mixes.iter().zip(gave) {
                    let Some(value) = gave["value"].as_f64() else {
                        let problem = gave["problem"].as_str().unwrap_or("A measure gave nothing.");
                        problems.push(mix.as_ref().map_or(problem.to_owned(), |mix| format!("{problem} ({mix})")));
                        continue;
                    };
                    let off = StudyOff { solver: None, grid: None };
                    let mix = (*mix).clone();
                    findings.push(StudyFinding { name: own.name.clone(), mix, value, unit: own.unit, off, range: None, sure: None, at: None, limit: None });
                }
            }
        }
        Ok(StudyMeasured { findings, problems })
    }

    pub fn name(study: &Study, files: &[ProjectFile]) -> Result<StudyName, StudyFault> {
        let mut paths = BTreeSet::new();
        for own in &study.own {
            paths.extend(program(&own.from, files)?.files().map(str::to_owned));
        }
        let mut namer = Namer::new("scripts").count(paths.len());
        for path in &paths {
            namer = namer.text(path).text(&read(files, path).unwrap_or_default());
        }
        Ok(namer.done())
    }
}
