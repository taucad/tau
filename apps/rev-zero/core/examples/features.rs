//! Compiles and builds feature lists, builds OpenSCAD files, and prints one JSON object a line for each.
//! Used to check the fixtures and to score language models.
//!
//! `cargo run --release --example features -- [--check | --refused] <file>...`
//! `cargo run --release --example features -- --schema`
//!
//! A `.json` file holds one list, a `.jsonl` file one on each line, and a `.scad` file a program.
//! `--check` fails unless every list builds to the size and the bodies it asks for, with nothing doubtful
//! about it, and can be read back from its program. `--refused` fails unless every list is refused.

use std::panic::{AssertUnwindSafe, catch_unwind};
use std::process::ExitCode;
use std::sync::{Arc, mpsc};
use std::time::Duration;

use rev_zero_core::{
    Engine, ExportFormat, FeatureError, ProjectFile, Verdict, features_of, features_schema, features_to_openscad,
};
use serde_json::{Value, json};

type Error = Box<dyn std::error::Error>;

const ENTRY: &str = "main.scad";
/// A model's program can ask for hours of work.
const LONGEST: Duration = Duration::from_secs(120);
/// Round shapes have 64 sides, and one of an odd count is narrower than its diameter.
const NEAR: f64 = 0.1;

/// Size and volume of a binary STL.
fn measure(stl: &[u8]) -> ([f64; 3], f64) {
    let (mut min, mut max, mut volume) = ([f64::INFINITY; 3], [f64::NEG_INFINITY; 3], 0.0);
    for triangle in stl.get(84..).unwrap_or_default().chunks_exact(50) {
        let corner = |index: usize| -> [f64; 3] {
            std::array::from_fn(|axis| {
                let at = 12 + index * 12 + axis * 4;
                f64::from(f32::from_le_bytes(std::array::from_fn(|byte| triangle[at + byte])))
            })
        };
        let [a, b, c] = [corner(0), corner(1), corner(2)];
        for axis in 0..3 {
            min[axis] = min[axis].min(a[axis]).min(b[axis]).min(c[axis]);
            max[axis] = max[axis].max(a[axis]).max(b[axis]).max(c[axis]);
        }
        volume += (a[0] * (b[1] * c[2] - b[2] * c[1]) + a[1] * (b[2] * c[0] - b[0] * c[2])
            + a[2] * (b[0] * c[1] - b[1] * c[0]))
            / 6.0;
    }
    (std::array::from_fn(|axis| max[axis] - min[axis]), volume)
}

/// `built`, and either what was built or why it was not.
fn build(source: &str) -> Value {
    let engine = Arc::new(Engine::new(256 << 20, None));
    let (done, wait) = mpsc::channel::<()>();
    let watched = Arc::clone(&engine);
    let watch = std::thread::spawn(move || {
        let is_late = wait.recv_timeout(LONGEST) == Err(mpsc::RecvTimeoutError::Timeout);
        if is_late {
            watched.stop();
        }
        is_late
    });
    let found = catch_unwind(AssertUnwindSafe(|| {
        engine.set_entry(ENTRY.to_owned());
        engine.set_files(vec![ProjectFile { path: ENTRY.to_owned(), bytes: Some(source.as_bytes().to_vec()) }]);
        let seen = engine.inspect(source.to_owned(), Vec::new(), None, None, true).map_err(|error| error.to_string())?;
        if seen.parts.is_empty() {
            return Err("The model contains no shape.".to_owned());
        }
        let stl = engine.export(source.to_owned(), Vec::new(), ExportFormat::Stl).map_err(|error| error.to_string())?;
        Ok((seen, measure(&stl)))
    }));
    let _ = done.send(());
    let is_late = watch.join().unwrap_or(false);
    match found {
        Ok(Ok((seen, (size, volume)))) => {
            let round = |value: f64| (value * 1_000.0).round() / 1_000.0;
            let findings: Vec<&str> =
                seen.findings.iter().filter(|f| f.weight != Verdict::Sound).map(|f| f.text.as_str()).collect();
            json!({
                "built": true, "error": null, "bodies": seen.bodies, "size": size.map(round),
                "volume": round(volume), "findings": findings,
            })
        }
        failed => {
            let error = match failed {
                _ if is_late => format!("Took longer than {} seconds.", LONGEST.as_secs()),
                Ok(Err(error)) => error,
                _ => "The engine panicked.".to_owned(),
            };
            json!({ "built": false, "error": error, "bodies": null, "size": null, "volume": null, "findings": [] })
        }
    }
}

/// The report on one list or program. `compiled` is null for a program.
fn report(text: &str, is_program: bool) -> Value {
    let mut found = json!({ "compiled": null, "problems": [], "asked": null });
    let source = if is_program {
        text.to_owned()
    } else {
        match features_to_openscad(text.to_owned()) {
            Ok(model) => {
                let size = serde_json::from_str::<Value>(text).ok().and_then(|list| list.get("size").cloned());
                found["compiled"] = true.into();
                found["asked"] = json!({ "bodies": model.bodies, "size": size });
                model.source
            }
            Err(FeatureError::Problems { problems }) => {
                found["compiled"] = false.into();
                found["problems"] = problems.into();
                String::new()
            }
        }
    };
    let built = if found["compiled"] == false {
        json!({ "built": false, "error": null, "bodies": null, "size": null, "volume": null, "findings": [] })
    } else {
        build(&source)
    };
    if let (Some(found), Value::Object(built)) = (found.as_object_mut(), built) {
        found.extend(built);
    }
    found
}

/// What a fixture gets wrong.
fn fault(found: &Value, text: &str) -> Option<&'static str> {
    let size = |of: &Value, axis: usize| of["size"][axis].as_f64().unwrap_or(f64::NAN);
    let same = |a: &str, b: &str| serde_json::from_str::<Value>(a).ok() == serde_json::from_str::<Value>(b).ok();
    let read_back = |list: &str| {
        let source = features_to_openscad(list.to_owned()).ok()?.source;
        Some((features_of(source.clone())?, source))
    };
    if found["built"] != true {
        Some("it does not build")
    } else if found["bodies"] != found["asked"]["bodies"] {
        Some("it has another number of bodies than it asks for")
    } else if !(0..3).all(|axis| (size(found, axis) - size(&found["asked"], axis)).abs() < NEAR) {
        Some("it has another size than it asks for")
    } else if found["findings"].as_array().is_none_or(|findings| !findings.is_empty()) {
        Some("there is something doubtful about it")
    } else {
        // The list in the program is the same list, and compiles to the same program again.
        let is_kept = read_back(text).is_some_and(|(list, source)| {
            same(&plain(text), &plain(&list)) && read_back(&list).is_some_and(|again| again == (list, source))
        });
        (!is_kept).then_some("its list cannot be read back from its program")
    }
}

/// The list with every number as a decimal, so that 40 and 40.0 are one number.
fn plain(text: &str) -> String {
    fn decimal(value: &mut Value) {
        match value {
            Value::Number(number) => *value = json!(number.as_f64()),
            Value::Array(items) => items.iter_mut().for_each(decimal),
            Value::Object(fields) => fields.values_mut().for_each(decimal),
            _ => {}
        }
    }
    let mut value = serde_json::from_str(text).unwrap_or_default();
    decimal(&mut value);
    value.to_string()
}

fn main() -> Result<ExitCode, Error> {
    let (flags, files): (Vec<String>, Vec<String>) = std::env::args().skip(1).partition(|a| a.starts_with("--"));
    let has = |flag: &str| flags.iter().any(|given| given == flag);
    if let Some(unknown) = flags.iter().find(|flag| !["--schema", "--check", "--refused"].contains(&flag.as_str())) {
        return Err(format!("{unknown} is not an option").into());
    }
    if has("--schema") {
        println!("{}", features_schema());
        return Ok(ExitCode::SUCCESS);
    }
    if files.is_empty() {
        return Err("name a .json, .jsonl or .scad file".into());
    }
    let mut failed = false;
    for file in &files {
        let text = String::from_utf8_lossy(&std::fs::read(file).map_err(|error| format!("{file}: {error}"))?).into_owned();
        let entries: Vec<(Option<usize>, &str)> = if file.ends_with(".jsonl") {
            text.lines().enumerate().filter(|(_, line)| !line.trim().is_empty()).map(|(i, line)| (Some(i + 1), line)).collect()
        } else {
            vec![(None, &text)]
        };
        for (line, text) in entries {
            let mut found = report(text, file.ends_with(".scad"));
            found["file"] = file.as_str().into();
            found["line"] = json!(line);
            println!("{found}");
            let fault = if has("--check") {
                fault(&found, text)
            } else if has("--refused") && found["compiled"] != false {
                Some("it is not refused")
            } else {
                None
            };
            if let Some(fault) = fault {
                eprintln!("{file}{}: {fault}", line.map(|line| format!(":{line}")).unwrap_or_default());
                failed = true;
            }
        }
    }
    Ok(if failed { ExitCode::FAILURE } else { ExitCode::SUCCESS })
}
