//! The assistant's tool `check_model` (D378 to D380): its question in the words of the family, and the answer in sentences.
//!
//! Nothing here decides: whether the limits are kept, which picture is shown and when to give up is in
//! `protocol/study_end.rs`. This reads what the tool was given into a [`Study`], and writes down what came out of it.

use std::sync::mpsc::{RecvTimeoutError, channel};
use std::time::Duration;

use serde_json::{Map, Value, json};

use super::{
    CAUSES, KINDS, Study, StudyBound, StudyDesk, StudyFault, StudyFinding, StudyKind, StudyLimit, StudyOutcome, StudyPlacedPart, kind_row,
    study_from_json, study_schema, study_title, study_to_json,
};
use crate::protocol::{LimitSide, STUDY_PATIENCE, StudyEnd, StudyMet, study_end_step, study_heard, study_kept, study_shown};
use crate::reports::plain_name;

/// The sides of the family of tools, as `try_model` has them, and which way each is.
const TOWARDS: [(&str, [f64; 3]); 6] = [
    ("left", [-1.0, 0.0, 0.0]),
    ("right", [1.0, 0.0, 0.0]),
    ("front", [0.0, -1.0, 0.0]),
    ("behind", [0.0, 1.0, 0.0]),
    ("up", [0.0, 0.0, 1.0]),
    ("down", [0.0, 0.0, -1.0]),
];
/// Names that a refusal lists.
const NAMES: usize = 40;

/// What the assistant is told.
#[derive(uniffi::Record, Clone, Debug, PartialEq)]
pub struct StudyTold {
    pub end: StudyEnd,
    /// The answer first, then what was measured, what was assumed and what was not looked at.
    pub report: String,
    /// `None` when it was given up.
    pub outcome: Option<StudyOutcome>,
    /// Which of the outcome's fields the picture beside the answer shows.
    pub shown: Option<u32>,
    /// What was asked, in a few words.
    pub name: String,
    /// The question as the project keeps it, and where.
    pub json: String,
    pub path: String,
}

/// Which way a side is.
fn way(side: &str) -> Option<[f64; 3]> {
    TOWARDS.iter().find(|(word, _)| *word == side).map(|(_, way)| *way)
}

/// The input of the tool. It is the schema of a study, so a kind that a lane sets ready is offered without a word here.
#[uniffi::export]
pub fn study_tool_schema() -> String {
    let mut schema: Value = serde_json::from_str(&study_schema(false)).unwrap_or_default();
    let Some(fields) = schema.get_mut("properties").and_then(Value::as_object_mut) else { return schema.to_string() };
    fields.remove("of");
    // The engine finds its grid and the app its picture. Each word more costs attention in every conversation.
    fields.remove("grid");
    fields.remove("pictures");
    let text = |about: &str| json!({ "type": "string", "description": about });
    fields.insert("part".into(), text("The part it is about, by its name. Leave out for the whole model."));
    fields.insert("expecting".into(), text("What comes of it if the model is right, with numbers, from a sum by hand where there is one."));
    fields.insert(
        "keep".into(),
        json!({
            "type": "boolean",
            "description": "Keep the question in the project, as one of its checks: run_checks runs it again after a change, and the person finds it under “Checks” with the colours on the model. Do it once the model is right. A question of the same name is replaced.",
        }),
    );
    if let Some(load) = fields.get_mut("loads").and_then(|loads| loads.pointer_mut("/additionalProperties/properties")).and_then(Value::as_object_mut) {
        let sides = TOWARDS.map(|(word, _)| word);
        load.insert(
            "towards".into(),
            json!({ "type": "string", "enum": sides, "description": "Which way, with one number as the amount: 300 N down. Leave out to give three numbers along x, y and z. The front faces -Y." }),
        );
    }
    if let Some(expect) = fields.get_mut("expect").and_then(Value::as_object_mut) {
        expect.insert("description".into(), "What the answer has to be. Without a limit you only get numbers.".into());
    }
    schema["required"] = json!(["name", "kind", "expecting"]);
    schema.to_string()
}

/// What the tool was given, as a study.
fn asked(input: &str) -> Result<Study, StudyFault> {
    let mut value: Value = serde_json::from_str(input).map_err(|error| StudyFault::one(format!("This is not JSON: {error}.")))?;
    let Some(fields) = value.as_object_mut() else { return Err(StudyFault::one("The question has to be an object.")) };
    for own in ["expecting", "keep"] {
        fields.remove(own);
    }
    if let Some(part) = fields.remove("part").filter(|part| part.as_str() != Some("")) {
        fields.insert("of".into(), part);
    }
    let mut problems = vec![];
    // The reader of studies knows words that the app cannot work out yet, and would offer them.
    let ready = study_kinds_ready();
    if fields.get("kind").is_some_and(|kind| !ready.iter().any(|word| kind == word.as_str())) {
        problems.push(format!("“kind” has to be one of: {}.", ready.join(", ")));
    }
    for (name, load) in fields.get_mut("loads").and_then(Value::as_object_mut).into_iter().flatten() {
        let Some(load) = load.as_object_mut() else { continue };
        if let Err(problem) = pointed(load) {
            problems.push(format!("load “{name}”: {problem}"));
        }
    }
    if !problems.is_empty() {
        return Err(StudyFault::Problems { problems });
    }
    study_from_json(value.to_string())
}

/// `300` and `down` become `[0, 0, -300]`.
fn pointed(load: &mut Map<String, Value>) -> Result<(), String> {
    let Some(side) = load.remove("towards") else { return Ok(()) };
    let sides = || TOWARDS.map(|(word, _)| word).join(", ");
    let Some(way) = side.as_str().and_then(way) else { return Err(format!("“towards” has to be one of: {}.", sides())) };
    let what = load.get("what").and_then(Value::as_str).unwrap_or_default();
    if !CAUSES.iter().any(|row| row.word == what && row.is_direction) {
        return Err(format!("“{what}” has no direction, so leave out “towards”."));
    }
    let Some(amount) = load.get("amount").and_then(Value::as_f64) else { return Err("with “towards” the amount is one number.".into()) };
    // There is one zero, or the same load would have two names.
    load.insert("amount".into(), way.map(|part| part * amount + 0.0).to_vec().into());
    Ok(())
}

/// Three digits that count, or whole.
fn said(value: f64) -> String {
    if !value.is_finite() {
        return "no number".into();
    }
    if value == 0.0 {
        return "0".into();
    }
    let digits = (2 - value.abs().log10().floor() as i32).clamp(0, 9) as usize;
    let text = format!("{value:.digits$}");
    let text = if text.contains('.') { text.trim_end_matches('0').trim_end_matches('.') } else { &text };
    if text == "-0" { "0".into() } else { text.into() }
}

fn amount(finding: &StudyFinding) -> String {
    let unit = finding.unit.sign();
    match finding.range {
        Some(range) => format!("{} to {} {unit}", said(range.lowest), said(range.highest)),
        None => format!("{} {unit}", said(finding.value)),
    }
}

fn percent(share: f64) -> String {
    if share < 0.001 { "less than 0.1%".into() } else { format!("{}%", said((share * 1e3).ceil() / 10.0)) }
}

/// How far off a number can be, in words.
fn off(finding: &StudyFinding) -> String {
    match (finding.off.solver, finding.off.grid) {
        (Some(solver), Some(grid)) => format!("off by {} at most, as far as the grid shows", percent(solver + grid)),
        (None, Some(grid)) => format!("off by {} from the grid, and nobody can say how much from the sums", percent(grid)),
        _ => "nobody can say how far off".into(),
    }
}

/// Whether this number keeps the limit, by the one rule for it.
fn kept(finding: &StudyFinding, limit: &StudyLimit) -> StudyMet {
    let (lowest, highest) = finding.range.map_or((finding.value, finding.value), |range| (range.lowest, range.highest));
    let off = finding.off.whole().map(|share| (lowest.abs() * share, highest.abs() * share));
    let side = if limit.bound == StudyBound::Above { LimitSide::Above } else { LimitSide::Below };
    study_kept(lowest, highest, off, side, limit.value)
}

fn title(finding: &StudyFinding) -> String {
    study_title(&finding.name, finding.mix.clone())
}

fn wanted(limit: &StudyLimit, unit: &str) -> String {
    let side = if limit.bound == StudyBound::Above { "above" } else { "below" };
    format!("{side} {} {unit}", said(limit.value))
}

/// What an analysis of this kind leaves out, whatever it is asked.
fn unseen(kind: StudyKind) -> &'static str {
    match kind {
        StudyKind::Strength => "knocks, creep over months, screws and glue, and flaws from printing or casting.",
        StudyKind::Buckling => "a part that is bent or dented before it is loaded, which gives way earlier.",
        StudyKind::Tones => "how loud a tone is and how long it lasts.",
        StudyKind::Sound => "how loud a tone is, and that the walls ring too.",
        StudyKind::Heat => "whether the material stands this warmth, how air moves by itself round the part, and the sun.",
        StudyKind::Flow => "a surface that gives way to the stream, and noise.",
        StudyKind::Seepage => "a filter that clogs, and grains that are washed away.",
        StudyKind::Charge => "sparks from edges finer than the grid, damp and dirt.",
        StudyKind::Current => "contacts between parts, and that a hot conductor conducts worse.",
        StudyKind::Magnetism => "iron that is full, and what moves.",
        StudyKind::Lightest => "whether it can be made, and loads that were not named.",
        StudyKind::Printing => "how well it sticks to the bed, and supports.",
        StudyKind::Balance => "a push, and ground that gives way.",
        StudyKind::Equation => "whether the equation is the right one.",
    }
}

/// The answer in the order that every tool of this family keeps.
fn told(study: Study, json: String, outcome: StudyOutcome) -> StudyTold {
    // The engine gives a number once for each limit on it.
    let mut numbers: Vec<&StudyFinding> = vec![];
    for finding in &outcome.findings {
        if !numbers.iter().any(|other| other.name == finding.name && other.mix == finding.mix) {
            numbers.push(finding);
        }
    }
    let field = |finding: &StudyFinding| outcome.fields.iter().position(|field| field.name == finding.name && field.mix == finding.mix).map(|at| at as u32);
    let mut end = StudyEnd::NoLimit;
    let (mut broken, mut unsure, mut fine) = (vec![], vec![], vec![]);
    let (mut shows_broken, mut shows_unsure) = (None, None);
    for limit in &study.expect {
        let mut of_it = numbers.iter().filter(|finding| finding.name == limit.what).peekable();
        if of_it.peek().is_none() {
            end = study_end_step(end, None);
            unsure.push(format!("{} was asked for, and this analysis gives no number for it", study_title(&limit.what, None)));
        }
        for finding in of_it {
            let judged = outcome.findings.iter().filter(|other| other.name == finding.name && other.mix == finding.mix).filter_map(|other| other.limit.as_ref());
            let engine = judged.filter(|against| against.bound == limit.bound && against.value == limit.value).map(|against| against.met).next();
            let met = study_heard(kept(finding, limit), engine);
            end = study_end_step(end, Some(met));
            let what = format!("{} is {}", title(finding), amount(finding));
            let wanted = wanted(limit, finding.unit.sign());
            match met {
                StudyMet::Yes => fine.push(format!("{what}, and has to be {wanted}")),
                StudyMet::No => {
                    broken.push(format!("{what}, and has to be {wanted}"));
                    shows_broken = shows_broken.or(field(finding));
                }
                StudyMet::TooClose => {
                    unsure.push(format!("{what}, which has to be {wanted}, and it is {}", off(finding)));
                    shows_unsure = shows_unsure.or(field(finding));
                }
            }
        }
    }
    let mut lines = vec![match end {
        StudyEnd::NoLimit => "NO LIMIT WAS GIVEN, so nothing was compared. These are only numbers.".into(),
        StudyEnd::Kept => format!("IT KEEPS EVERY LIMIT: {}.", fine.join("; ")),
        StudyEnd::Broken => format!("IT DOES NOT KEEP {}: {}.", if broken.len() == 1 { "A LIMIT" } else { "ITS LIMITS" }, broken.join("; ")),
        StudyEnd::Unknown => format!("NOT KNOWN: {}.", unsure.join("; ")),
    }];
    if end == StudyEnd::Broken {
        lines.extend(unsure.iter().map(|line| format!("Not known either: {line}.")));
    }
    lines.push("Measured:".into());
    lines.extend(numbers.iter().map(|finding| {
        let at = finding.at.map(|spot| format!(" At ({}, {}, {}) mm.", said(spot.x), said(spot.y), said(spot.z)));
        format!("- {}: {}, {}.{}", title(finding), amount(finding), off(finding), at.unwrap_or_default())
    }));
    lines.extend(outcome.assumed.iter().map(|sentence| format!("ASSUMED: {sentence}")));
    lines.push(format!("NOT CHECKED: {}", unseen(study.kind)));
    lines.push("It is a simulation and an estimate, no promise, so never call the model safe. Tell the person what was assumed.".into());
    match end {
        StudyEnd::Broken => lines.push("Change the model where the worst spot is, and check it again before you say that it is done. Do not move a limit that the person gave.".into()),
        StudyEnd::Unknown => lines.push("Change the model until it is clear of the limit, or say to the person that it is not known.".into()),
        StudyEnd::Kept | StudyEnd::NoLimit => {}
    }
    let shown = study_shown(shows_broken, shows_unsure, outcome.fields.len() as u32);
    StudyTold { end, report: lines.join("\n"), outcome: Some(outcome), shown, path: path(&study), name: study.name, json }
}

fn path(study: &Study) -> String {
    format!("studies/{}.json", plain_name(&study.name).unwrap_or_else(|| kind_row(study.kind).word.into()))
}

/// A refusal in the tool's own words, with what there is to choose from.
fn refused(fault: StudyFault, parts: &[String]) -> StudyFault {
    let StudyFault::Problems { mut problems } = fault;
    for problem in &mut problems {
        *problem = problem.replace("“of”", "“part”");
    }
    if problems.iter().any(|problem| problem.contains("no part")) {
        let more = parts.len().saturating_sub(NAMES);
        let more = if more > 0 { format!(" and {more} more") } else { String::new() };
        problems.push(match parts {
            [] => "No part of the model has a name. Use a side or a point.".into(),
            _ => format!("There are: {}{more}.", parts.iter().take(NAMES).cloned().collect::<Vec<_>>().join(", ")),
        });
    }
    StudyFault::Problems { problems }
}

#[uniffi::export]
impl StudyDesk {
    /// Answers what the assistant's tool was given, which can take a minute, so never on the main thread. A question that takes longer is given
    /// up, and the answer says so.
    pub fn tell(&self, input: String, parts: Vec<StudyPlacedPart>) -> Result<StudyTold, StudyFault> {
        self.tell_within(&input, parts, Duration::from_secs(STUDY_PATIENCE))
    }
}

impl StudyDesk {
    pub fn tell_within(&self, input: &str, parts: Vec<StudyPlacedPart>, patience: Duration) -> Result<StudyTold, StudyFault> {
        let mut names: Vec<String> = vec![];
        for name in parts.iter().filter_map(|part| part.name.as_deref()) {
            let name = name.rsplit('/').next().unwrap_or(name);
            if !names.iter().any(|other| other == name) {
                names.push(name.into());
            }
        }
        let study = asked(input).map_err(|fault| refused(fault, &names))?;
        let json = study_to_json(study.clone())?;
        let (done, waits) = channel::<()>();
        let (answer, is_late) = std::thread::scope(|scope| {
            let clock = scope.spawn(move || {
                let is_late = waits.recv_timeout(patience) == Err(RecvTimeoutError::Timeout);
                if is_late {
                    self.stop();
                }
                is_late
            });
            let answer = self.answer(study.clone(), parts);
            drop(done);
            (answer, clock.join().unwrap_or(false))
        });
        match answer {
            Ok(outcome) => Ok(told(study, json, outcome)),
            Err(_) if is_late => {
                let help = "Ask for less: one part of the model, a rougher accuracy such as 0.1, or fewer loads";
                let report = format!("NOT KNOWN: it was not worked out within {} s. {help}. Nothing can be said about the model from this.", patience.as_secs());
                Ok(StudyTold { end: StudyEnd::Unknown, report, outcome: None, shown: None, path: path(&study), name: study.name, json })
            }
            Err(fault) => Err(refused(fault, &names)),
        }
    }
}

/// What the tool can work out today, for its description: `heat` and what that is.
#[uniffi::export]
pub fn study_kinds_ready() -> Vec<String> {
    KINDS.iter().filter(|row| row.is_ready).map(|row| row.word.to_owned()).collect()
}
