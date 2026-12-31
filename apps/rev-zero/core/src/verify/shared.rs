//! `study.json`: the record of one study, which lies beside its report wherever that is shared.
//!
//! ```json
//! {
//!   "record": 1,
//!   "note": "An estimate worked out by an app. It does not replace a test of the real thing.",
//!   "version": "3f2a91c0…",
//!   "study": { "study": 1, "name": "Holds a full shelf", "kind": "strength", … },
//!   "result": { "checks": 1, "parts": [], "tests": { "studies/holds.json": { "state": "passed", … } } }
//! }
//! ```
//!
//! `study` is the whole question, as [`study_from_json`] reads it, because who opens a link has no other file of the project.
//! `result` is what came out as [`checks_from_json`] reads it, with one test in it: the numbers, how sure they are, what was
//! assumed and the name of what was read. `version` is the version of the project that has the model.
//!
//! Nothing here decides: what the record says of a result is in `protocol/checks_file.rs`, with its proof.

use serde_json::{Map, Value, json};

use super::file::said_result;
use super::list::asked_test;
use super::run::judge;
use super::{AskedStudy, ChecksFault, ChecksFile, TestResult, TestSaid, WrittenTest, checks_from_json, checks_to_json};
use crate::protocol::study_said;
use crate::study::{Study, study_from_json, study_to_json};

/// Raise it when an older reader would misread what is written.
const VERSION: u64 = 1;
const NOTE: &str = "An estimate worked out by an app. It does not replace a test of the real thing.";

/// What a `study.json` says.
#[derive(Clone, Debug, PartialEq)]
pub struct StudyRecord {
    /// `None` when no version of the project is known to have this model.
    pub version: Option<String>,
    pub study: Study,
    pub result: ChecksFile,
}

/// The record of a study with what came out of it. `asked.reads` is the name of what the result was worked out from. The
/// limits are those of `asked` and of nothing else, so the record never has a verdict on a limit that it does not show.
#[uniffi::export]
pub fn study_record(asked: &AskedStudy, mut result: TestResult, version: Option<String>) -> Result<String, ChecksFault> {
    let test = asked_test(asked);
    let read = test.now.as_deref().ok_or_else(|| ChecksFault::one("The app cannot work this study out, so there is no record of it."))?;
    result.numbers.iter_mut().for_each(|number| number.limit = None);
    judge(&test, &mut result);
    let said = TestSaid { state: study_said(!test.limits.is_empty(), result.met), result: Some(said_result(read, &result)) };
    let of: Vec<String> = asked.study.of.iter().cloned().collect();
    let checks = ChecksFile { parts: of.clone(), tests: vec![WrittenTest { id: test.id, title: test.title, of, asks: test.asks, said: Some(said) }] };

    let study = study_to_json(asked.study.clone())?;
    let mut out = Map::new();
    out.insert("record".into(), VERSION.into());
    out.insert("note".into(), NOTE.into());
    out.extend(version.as_deref().map(|version| ("version".into(), version.into())));
    out.insert("study".into(), value(&study)?);
    out.insert("result".into(), value(&checks_to_json(checks.clone())?)?);
    let text = format!("{:#}\n", Value::Object(out));
    // Read back before anybody gets it, as every file of a study is.
    let meant = StudyRecord { version, study: study_from_json(study)?, result: checks };
    if study_record_from_json(&text)? != meant {
        return Err(ChecksFault::one("This record would change by being written down. Use plainer names in the study."));
    }
    Ok(text)
}

/// The record in a `study.json`. Like every file it says what somebody wrote, and is no evidence.
pub fn study_record_from_json(text: &str) -> Result<StudyRecord, ChecksFault> {
    let all = value(text)?;
    let object = all.as_object().ok_or_else(|| ChecksFault::one("A record has to be an object."))?;
    if let Some(key) = object.keys().find(|key| !["record", "note", "version", "study", "result"].contains(&key.as_str())) {
        return Err(ChecksFault::one(format!("A record has no “{key}”.")));
    }
    if object.get("record") != Some(&json!(VERSION)) {
        return Err(ChecksFault::one(format!("This record is of another version, and this app reads version {VERSION}.")));
    }
    let version = match object.get("version") {
        None => None,
        Some(Value::String(version)) => Some(version.clone()),
        Some(_) => return Err(ChecksFault::one("The “version” of a record has to be text.")),
    };
    let part = |key: &str| object.get(key).map(Value::to_string).ok_or_else(|| ChecksFault::one(format!("A record needs “{key}”.")));
    Ok(StudyRecord { version, study: study_from_json(part("study")?)?, result: checks_from_json(part("result")?)? })
}

fn value(text: &str) -> Result<Value, ChecksFault> {
    serde_json::from_str(text).map_err(|error| ChecksFault::one(format!("This is not JSON: {error}.")))
}
