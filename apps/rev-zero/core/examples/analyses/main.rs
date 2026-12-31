//! Every kind of analysis that Rev0 knows (`docs/analyses.md`), each with a question whose answer is known. The question
//! goes the way of a person's: a model from its source, a study as JSON, and the desk that the app asks. It fails when an
//! answer leaves its band, and when `content/analyses.json`, which the app shows, says something else than was measured.
//!
//! `cargo run --release --example analyses -- [H1 ...]`, and `--write` to write the file anew.

mod ask;
mod electricity;
mod flow;
mod heat;
mod making;
mod strength;
#[path = "../physics/verdict.rs"]
mod verdict;
mod vibration;
mod waiting;

use std::path::Path;
use std::process::ExitCode;
use std::time::Instant;

use ask::Error;
use rev_zero_core::{StudyMet, StudyUnit, study_unit_sign};
use serde_json::{Value, json};
use verdict::{Event, Tally, Verdict, is_inside};

/// What an analysis came to, and what it should have come to.
pub struct Found {
    pub got: f64,
    pub known: f64,
    pub unit: StudyUnit,
}

pub enum How {
    Measured(fn() -> Result<Found, Error>),
    /// Not in the app yet, and what it waits for.
    Waits(&'static str),
}

/// A row of the charter's tables.
pub struct Analysis {
    pub id: &'static str,
    pub group: &'static str,
    pub name: &'static str,
    /// The model in `content/examples` that shows it, once there is one.
    pub example: Option<&'static str>,
    /// What the known answer is, and where it is from.
    pub source: &'static str,
    /// How far off it may be, as a share.
    pub band: f64,
    pub how: How,
}

const EVERY: &[&[Analysis]] = &[strength::STRENGTH, heat::HEAT, vibration::VIBRATION, flow::FLOW, heat::SEEPAGE, electricity::ELECTRICITY, making::MAKING];

/// As many digits as the app shows, so that another processor's last digit changes nothing.
fn shown(value: f64) -> f64 {
    format!("{value:.3e}").parse().unwrap_or(value)
}

/// What the example's own studies say, as a person who opens it would see.
fn example(content: &Path, name: &str, tally: &mut Tally) -> Result<Vec<Value>, Error> {
    let mut rows = vec![];
    for (study, outcome) in ask::example(&content.join("examples").join(name))? {
        for finding in &outcome.findings {
            let met = finding.limit.is_none_or(|limit| limit.met == StudyMet::Yes);
            *tally = tally.after(Event::Measured { is_inside: met && finding.value.is_finite() });
            let unit = study_unit_sign(finding.unit);
            println!("  {} {study}: {} {:.4} {unit}", if met { ' ' } else { '!' }, finding.name, finding.value);
            rows.push(json!({ "study": study, "finding": finding.name, "value": shown(finding.value), "unit": unit }));
        }
    }
    if rows.is_empty() { Err(format!("{name} has no study").into()) } else { Ok(rows) }
}

fn measured(content: &Path, analysis: &Analysis, measure: fn() -> Result<Found, Error>, tally: &mut Tally) -> Result<Value, Error> {
    let Found { got, known, unit } = measure()?;
    let is_fine = is_inside(got, known, (analysis.band * known).abs());
    *tally = tally.after(Event::Measured { is_inside: is_fine });
    let (unit, off) = (study_unit_sign(unit), 100.0 * (got / known - 1.0));
    println!("  {} {got:.5} {unit}, known {known:.5}: {off:+.2}% of {}%", if is_fine { ' ' } else { '!' }, 100.0 * analysis.band);
    let shows = analysis.example.map_or(Ok(vec![]), |name| example(content, name, tally))?;
    Ok(json!({ "measured": shown(got), "known": shown(known), "unit": unit, "shows": shows }))
}

/// Alike but for the last digit of a number. Close to zero there is no last digit to speak of.
fn is_same(one: &Value, other: &Value) -> bool {
    match (one, other) {
        (Value::Number(a), Value::Number(b)) => {
            let (a, b) = (a.as_f64().unwrap_or(f64::NAN), b.as_f64().unwrap_or(f64::NAN));
            is_inside(a, b, (2e-3 * b.abs()).max(1e-6))
        }
        (Value::Array(a), Value::Array(b)) => a.len() == b.len() && a.iter().zip(b).all(|(a, b)| is_same(a, b)),
        (Value::Object(a), Value::Object(b)) => a.len() == b.len() && a.iter().all(|(key, a)| b.get(key).is_some_and(|b| is_same(a, b))),
        _ => one == other,
    }
}

/// The list as the app shows it: what is measured, each group once and in the order of the charter, then what is missing.
fn list(rows: &[Value]) -> Value {
    let (waiting, ready): (Vec<_>, Vec<_>) = rows.iter().partition(|row| row.get("waits").is_some());
    let mut groups: Vec<(&Value, Vec<&Value>)> = vec![];
    for row in ready {
        match groups.iter_mut().find(|(name, _)| *name == &row["group"]) {
            Some((_, rows)) => rows.push(row),
            None => groups.push((&row["group"], vec![row])),
        }
    }
    let groups: Vec<_> = groups.into_iter().map(|(name, rows)| json!({ "name": name, "analyses": rows })).collect();
    json!({ "groups": groups, "waiting": waiting })
}

/// Every row of a list.
fn rows_of(list: &Value) -> impl Iterator<Item = &Value> {
    let groups = list["groups"].as_array().into_iter().flatten().filter_map(|group| group["analyses"].as_array());
    groups.chain(list["waiting"].as_array()).flatten()
}

fn main() -> Result<ExitCode, Error> {
    let mut wanted: Vec<String> = std::env::args().skip(1).collect();
    let writes = wanted.iter().any(|word| word == "--write");
    wanted.retain(|word| word != "--write");
    let every = || EVERY.iter().copied().flatten();
    if let Some(unknown) = wanted.iter().find(|name| !every().any(|analysis| analysis.id == **name)) {
        return Err(format!("there is no analysis {unknown}").into());
    }
    if writes && !wanted.is_empty() {
        return Err("--write needs all of them".into());
    }
    let content = Path::new(env!("CARGO_MANIFEST_DIR")).join("../content");
    let path = content.join("analyses.json");
    let kept: Value = if writes { Value::Null } else { serde_json::from_slice(&std::fs::read(&path)?)? };
    let (mut rows, mut failed, mut waiting) = (vec![], vec![], 0);
    for analysis in every().filter(|analysis| wanted.is_empty() || wanted.iter().any(|name| name == analysis.id)) {
        println!("{} {}", analysis.id, analysis.name);
        let mut row = json!({
            "id": analysis.id, "group": analysis.group, "name": analysis.name, "example": analysis.example,
            "source": analysis.source, "band": analysis.band,
        });
        match analysis.how {
            How::Waits(reason) => {
                println!("    waits: {reason}");
                row["waits"] = reason.into();
                waiting += 1;
            }
            How::Measured(measure) => {
                let (mut tally, clock) = (Tally::default(), Instant::now());
                match measured(&content, analysis, measure, &mut tally) {
                    Ok(Value::Object(more)) => more.into_iter().for_each(|(key, value)| row[key] = value),
                    Ok(_) => {}
                    Err(error) => {
                        println!("  ! {error}");
                        tally = tally.after(Event::Broke);
                    }
                }
                println!("    {:.1} s", clock.elapsed().as_secs_f64());
                if tally.verdict(false) != Verdict::Passes {
                    failed.push(analysis.id);
                }
            }
        }
        let before = rows_of(&kept).find(|row| row["id"] == analysis.id);
        if !writes && !before.is_some_and(|before| is_same(&row, before)) && !failed.contains(&analysis.id) {
            println!("  ! content/analyses.json says something else. Run this with --write and look at what changed.");
            failed.push(analysis.id);
        }
        rows.push(row);
    }
    println!("{} measured, {} of them wrong, {waiting} waiting", rows.len() - waiting, failed.len());
    if !failed.is_empty() {
        println!("WRONG: {}", failed.join(", "));
        return Ok(ExitCode::FAILURE);
    }
    if writes {
        std::fs::write(&path, serde_json::to_string_pretty(&list(&rows))? + "\n")?;
    }
    Ok(ExitCode::SUCCESS)
}
