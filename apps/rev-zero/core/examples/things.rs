//! Builds every real thing of `content/things` and holds it against what is published about it: its size and its weight.
//!
//! `cargo run --release --example things -- ../content/things`

use std::path::Path;
use std::process::ExitCode;

use rev_zero_core::materials::material;
use rev_zero_core::{Engine, ProjectFile};
use serde_json::Value;

type Error = Box<dyn std::error::Error>;

/// In millimetres. A round shape has straight sides, so it is a little narrower than its circle.
const NEAR: f64 = 0.15;
/// A weight that follows from shape and substance, against the published one.
const SHARE: f64 = 0.1;

/// The number after `name` in the text of an assembly.
fn stated(text: &str, name: &str) -> Option<f64> {
    text.lines().find_map(|line| line.trim().strip_prefix(name)?.trim().strip_prefix('=')?.trim().parse().ok())
}

fn numbers(value: &Value) -> Vec<f64> {
    value.as_array().into_iter().flatten().filter_map(Value::as_f64).collect()
}

/// What was measured, in words, and what is wrong with it.
fn check(folder: &Path, thing: &Value) -> Result<(String, Vec<String>), Error> {
    let entry = thing["entry"].as_str().ok_or("it has no entry")?;
    let text = std::fs::read_to_string(folder.join(entry))?;
    let mut files = vec![ProjectFile { path: entry.to_owned(), bytes: Some(text.clone().into_bytes()) }];
    for path in thing["files"].as_array().into_iter().flatten().filter_map(Value::as_str) {
        files.push(ProjectFile { path: path.to_owned(), bytes: Some(std::fs::read(folder.join(path))?) });
    }
    let engine = Engine::new(256 << 20, None);
    engine.set_entry(entry.to_owned());
    engine.set_files(files);
    let build = engine.build(text.clone(), Vec::new(), Vec::new())?;
    let seen = engine.inspect(text.clone(), Vec::new(), None, None, true)?;

    let mut wrong: Vec<String> = build.warnings.iter().chain(&build.degradations).cloned().collect();
    let edge = |upper: bool, axis: usize| {
        let ends = seen.parts.iter().map(|part| if upper { part.max[axis] } else { part.min[axis] });
        if upper { ends.fold(f64::NEG_INFINITY, f64::max) } else { ends.fold(f64::INFINITY, f64::min) }
    };
    let size: [f64; 3] = std::array::from_fn(|axis| edge(true, axis) - edge(false, axis));
    let published: Vec<f64> = numbers(&thing["size"]).iter().zip(numbers(&thing["over"])).map(|(size, over)| size + over).collect();
    if published.len() != 3 || !size.iter().zip(&published).all(|(is, should)| (is - should).abs() < NEAR) {
        wrong.push(format!("its size should be {published:?}"));
    }
    if edge(false, 2).abs() > NEAR {
        wrong.push(format!("it does not stand on the ground, but at {:.2}", edge(false, 2)));
    }
    let volume = seen.volume.ok_or("its volume cannot be measured")?;
    let grams = thing["grams"].as_f64().ok_or("it has no weight")?;
    if thing["sources"].as_array().is_none_or(Vec::is_empty) {
        wrong.push("it has no source".to_owned());
    }
    let substances: Vec<&str> = text.lines().filter_map(|line| line.trim().strip_prefix("custom string tau:material:id = \"")?.strip_suffix('"')).collect();
    for id in substances.iter().filter(|id| material(id).is_none()) {
        wrong.push(format!("{id} is not in the table of materials"));
    }
    let weight = match (stated(&text, "float physics:mass"), substances.first().and_then(|id| material(id))) {
        (Some(mass), _) => {
            if (mass * 1e3 - grams).abs() > 1e-6 {
                wrong.push(format!("the assembly says {mass} kg and the list {grams} g"));
            }
            format!("{grams} g as published, which makes {:.0} kg/m³", grams / volume * 1e6)
        }
        (None, Some(substance)) => {
            let found = substance.density * volume * 1e-6;
            if (found / grams - 1.0).abs() > SHARE {
                wrong.push(format!("it should weigh {grams} g"));
            }
            format!("{found:.2} g of {}, {grams} g as published", substance.id)
        }
        _ => return Err("neither its mass nor what it is made of is stated".into()),
    };
    let words = format!(
        "{:.2} × {:.2} × {:.2} mm, {:.2} cm³, {weight}; {} triangles in {:.0} ms",
        size[0], size[1], size[2], volume / 1e3, build.triangle_count, build.milliseconds
    );
    Ok((words, wrong))
}

fn main() -> Result<ExitCode, Error> {
    let folder = std::env::args().nth(1).ok_or("name the folder of the things")?;
    let folder = Path::new(&folder);
    let list: Value = serde_json::from_str(&std::fs::read_to_string(folder.join("things.json"))?)?;
    let mut failed = false;
    for thing in list.as_array().into_iter().flatten().flat_map(|group| group["things"].as_array().into_iter().flatten()) {
        let name = thing["id"].as_str().unwrap_or("?");
        let (words, wrong) = check(folder, thing).unwrap_or_else(|error| (String::new(), vec![error.to_string()]));
        println!("{name}: {words}");
        for problem in wrong {
            failed = true;
            eprintln!("{name}: {problem}");
        }
    }
    Ok(if failed { ExitCode::FAILURE } else { ExitCode::SUCCESS })
}
