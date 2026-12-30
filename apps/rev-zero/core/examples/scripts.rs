//! Runs every study of a folder that is written in TypeScript, compares it with the JSON of the same name, takes it to
//! USD and back, and works its own measures out for a surface whose answer is known. Then it runs scripts that are
//! wrong, and prints what the assistant would read.
//!
//! `cargo run --release --features replicad --example scripts -- examples/study-scripts`

use std::process::ExitCode;
use std::time::Instant;

use rev_zero_core::*;
use serde_json::Value;

type Error = Box<dyn std::error::Error>;

fn bytes(values: impl IntoIterator<Item = f32>) -> Vec<u8> {
    values.into_iter().flat_map(f32::to_le_bytes).collect()
}

fn file(path: &str, text: &str) -> ProjectFile {
    ProjectFile { path: path.to_owned(), bytes: Some(text.as_bytes().to_vec()) }
}

/// A plate of `across` by `across` points that sags by `sag` mm to one side, and another part that nobody looks at.
fn sagged(across: u32, sag: f32) -> (StudySurface, StudyOutcome) {
    let points = || (0..across * across).map(|i| ((i % across) as f32, (i / across) as f32));
    let share = |x: f32| x / (across - 1) as f32;
    let field = |name: &str, unit, values: Vec<u8>, moves: Option<Vec<u8>>| StudyField {
        name: name.to_owned(),
        mix: Some("full".to_owned()),
        unit,
        top: None,
        frames: 1,
        parts: vec![StudyPartField { on_surface: Vec::new(), moves: None }, StudyPartField { on_surface: values, moves }],
        inside: None,
    };
    let down = bytes(points().flat_map(|(x, _)| [0.0, 0.0, -sag * share(x)]));
    let bend = field("bend", StudyUnit::Millimetre, bytes(points().map(|(x, _)| sag * share(x))), Some(down));
    let stress = field("stress", StudyUnit::Megapascal, bytes(points().map(|(_, y)| y)), None);
    let check = StudyCheck { imbalance: 0.0, residual: 0.0, off: None, steps: 0 };
    let outcome = StudyOutcome { study: 0, findings: Vec::new(), longest: 1.0, fields: vec![bend, stress], check, found: Vec::new(), assumed: Vec::new() };
    // The face is the half of the plate with the smaller x. Its points come after the 3 of the other part.
    let half = (0..across * across).filter(|i| i % across <= across / 2).map(|i| i + 3).collect();
    let places = vec![StudyNamedPoints { name: "shelf".to_owned(), points: half }];
    let plate = bytes(points().flat_map(|(x, y)| [x, y, 0.0]));
    (StudySurface { parts: vec![bytes([0.0; 9]), plate], places }, outcome)
}

fn studies(folder: &str) -> Result<bool, Error> {
    let mut names: Vec<String> = Vec::new();
    for entry in std::fs::read_dir(folder)? {
        names.extend(entry?.file_name().to_str().and_then(|name| name.strip_suffix(".ts")).map(str::to_owned));
    }
    names.sort();
    let mut is_fine = !names.is_empty();
    for name in names {
        let path = format!("studies/{name}.ts");
        let files = vec![file(&path, &std::fs::read_to_string(format!("{folder}/{name}.ts"))?)];
        let started = Instant::now();
        let script = study_from_script(path, files.clone())?;
        let took = started.elapsed();
        let text = study_to_json(script.study.clone())?;
        let wanted: Value = serde_json::from_str(&std::fs::read_to_string(format!("{folder}/{name}.json"))?)?;
        let is_same = serde_json::from_str::<Value>(&text)? == wanted
            && study_from_usd(study_to_usd(script.study.clone())?)? == script.study;
        is_fine &= is_same;
        println!("{name}: {:.1} ms, {}", took.as_secs_f64() * 1e3, if is_same { "the same as its JSON and after USD" } else { "CHANGED" });
        script.printed.iter().for_each(|line| println!("  printed: {line}"));
        if !is_same {
            println!("{text}");
        }

        let (across, sag) = (201, 0.8);
        let (surface, outcome) = sagged(across, sag);
        let started = Instant::now();
        let measured = study_measure(&script.study, &outcome, &surface, files.clone())?;
        let took = started.elapsed();
        measured.problems.iter().for_each(|problem| println!("  PROBLEM {problem}"));
        is_fine &= measured.problems.is_empty() && measured.findings.len() == script.study.own.len();
        for found in &measured.findings {
            // The script takes the spread over the shelf, which is half of the plate.
            let is_right = (found.value - f64::from(sag) / 2.0).abs() < 1e-6;
            is_fine &= is_right;
            println!(
                "  {} = {:.4} {} from {} points in {:.1} ms{}",
                found.name,
                found.value,
                study_unit_sign(found.unit),
                across * across,
                took.as_secs_f64() * 1e3,
                if is_right { "" } else { "  WRONG" }
            );
        }
        let before = study_script_name(&script.study, &files)?;
        let mut later = files;
        if let Some(bytes) = &mut later[0].bytes {
            bytes.extend(b"\n// Another line.\n");
        }
        is_fine &= script.study.own.is_empty() || study_script_name(&script.study, &later)? != before;
    }
    Ok(is_fine)
}

/// A script that is wrong, and words that the answer has to have.
const WRONG: &[(&str, &str, &str)] = &[
    ("no default export", "import { study } from 'rev0/study';\nstudy({ name: 'a', kind: 'strength' });\n", "export default"),
    ("a type that is no study", "export default 5;\n", "export default"),
    ("a word that no study knows", "export default { name: 'a', kind: 'strenght' };\n", "“kind” has to be one of"),
    (
        "a direction that is none",
        "import { push, study, top } from 'rev0/study';\n\nexport default study({\n  name: 'a', kind: 'strength',\n  loads: { a: push(top, { donw: 3 }) },\n});\n",
        "line 5: There is no direction “donw”",
    ),
    ("a fault of its own", "const a: any = undefined;\nexport default { name: a.b };\n", "line 2"),
    ("an import that is not there", "import x from 'fs';\nexport default x;\n", "“fs” is not available"),
    ("a loop without an end", "while (true) {}\n", "runs for too long"),
    (
        "an energy that does not double",
        "import { flows, study } from 'rev0/study';\nexport default study({ name: 'a', kind: 'equation', law: flows((u) => Math.abs(u.rates[0] ?? 0)) });\n",
        "The energy has to double",
    ),
    (
        "energy from nothing",
        "import { flows, grad, study } from 'rev0/study';\nexport default study({\n  name: 'a', kind: 'equation',\n  law: flows((u, v) => grad(u)[0]! * grad(v)[1]! + grad(u)[1]! * grad(v)[0]!),\n});\n",
        "energy from nothing",
    ),
    (
        "a unit that is none",
        "import { measure, study } from 'rev0/study';\nmeasure('a', 'furlong', () => 1);\nexport default study({ name: 'a', kind: 'strength' });\n",
        "“unit” has to be one of",
    ),
    (
        "a measure with a name that is taken",
        "import { measure, study } from 'rev0/study';\nmeasure('bend', 'mm', () => 1);\nexport default study({ name: 'a', kind: 'strength' });\n",
        "There is a measure “bend” already",
    ),
];

/// A measure that is wrong, and words that the answer has to have. The others still give their numbers.
const MEASURES: &str = "import { measure, study } from 'rev0/study';
measure('no field', 'K', ({ heat }) => heat.values.length);
measure('no place', 'mm', ({ bend }) => bend.on('lid').values.length);
measure('no number', 'mm', () => Number.NaN);
measure('fine', '×', ({ bend }) => bend.on({ near: [0, 0, 0], within: 1 }).at.length);
export default study({ name: 'a', kind: 'strength' });
";

fn faults() -> Result<bool, Error> {
    let mut is_fine = true;
    for (what, text, words) in WRONG {
        let said = match study_from_script("studies/a.ts".to_owned(), vec![file("studies/a.ts", text)]) {
            Ok(_) => "NOTHING".to_owned(),
            Err(fault) => fault.to_string(),
        };
        let is_right = said.contains(words);
        is_fine &= is_right;
        println!("{what}: {said}{}", if is_right { "" } else { "  WRONG" });
    }
    let files = vec![file("studies/a.ts", MEASURES)];
    let study = study_from_script("studies/a.ts".to_owned(), files.clone())?.study;
    let (surface, outcome) = sagged(11, 1.0);
    let StudyMeasured { findings, problems } = study_measure(&study, &outcome, &surface, files)?;
    problems.iter().for_each(|problem| println!("measure: {problem}"));
    // Three points of the plate are within 1 mm of its corner.
    let is_right = problems.len() == 3 && matches!(findings.as_slice(), [one] if one.name == "fine" && one.value == 3.0);
    println!("the one that is fine: {:?}{}", findings.first().map(|one| one.value), if is_right { "" } else { "  WRONG" });
    Ok(is_fine && is_right)
}

fn main() -> ExitCode {
    let folder = std::env::args().nth(1).unwrap_or_else(|| "examples/study-scripts".to_owned());
    match studies(&folder).and_then(|is_fine| Ok(is_fine & faults()?)) {
        Ok(true) => ExitCode::SUCCESS,
        Ok(false) => ExitCode::FAILURE,
        Err(error) => {
            eprintln!("{error}");
            ExitCode::FAILURE
        }
    }
}
