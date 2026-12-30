//! Asks what the assistant's tool `check_model` asks, and prints what it is told.
//!
//! `cargo run --release --example told -- <model.scad> '<input as JSON>' [seconds]`, or without arguments the checks that CI runs.

use std::collections::BTreeMap;
use std::process::ExitCode;
use std::time::{Duration, Instant};

use rev_zero_core::*;

type Error = Box<dyn std::error::Error>;

const SHELF: &str = "width = 60;\ndepth = 40;\nthick = 4;\nmodule plate() cube([width, depth, thick]);\ncolor(\"#888888\") plate();\n";

fn drawn(source: String) -> Result<Vec<StudyPlacedPart>, Error> {
    let engine = Engine::new(256 << 20, None);
    engine.set_entry("main.scad".into());
    let build = engine.build(source, vec![], vec![])?;
    let mut meshes: BTreeMap<_, PartMesh> = BTreeMap::new();
    let mut parts = vec![];
    for instance in &build.instances {
        if let Some(mesh) = engine.take_mesh(instance.mesh_key) {
            meshes.insert(instance.mesh_key, mesh);
        }
        let mesh = meshes.get(&instance.mesh_key).ok_or("a part has no mesh")?.clone();
        parts.push(StudyPlacedPart { mesh, transform: instance.transform.clone(), name: instance.name.clone(), material: instance.material.clone() });
    }
    Ok(parts)
}

fn main() -> Result<ExitCode, Error> {
    let mut arguments = std::env::args().skip(1);
    let desk = StudyDesk::new(600_000_000);
    if arguments.len() == 1 {
        println!("{:#}", serde_json::from_str::<serde_json::Value>(&study_tool_schema())?);
        return Ok(ExitCode::SUCCESS);
    }
    if let (Some(file), Some(input)) = (arguments.next(), arguments.next()) {
        let patience = arguments.next().map_or(Ok(90.0), |text| text.parse())?;
        println!("{}", desk.tell_within(&input, drawn(std::fs::read_to_string(file)?)?, Duration::from_secs_f64(patience)).map_or_else(|fault| format!("REFUSED: {fault}"), |told| told.report));
        return Ok(ExitCode::SUCCESS);
    }
    // A plate that is kept at 20 °C underneath and gets 6 W from above. In between it falls by watts times way over what
    // conducts times area: 6 · 0.004 / (0.18 · 0.0024) is 55.6 K for PLA, so it is 75.6 °C at the top.
    let ask = |more: &str| {
        format!(
            r#"{{"kind":"heat","name":"Warm plate","expecting":"75.6 °C on top","held":[{{"how":"temperature","on":{{"side":"bottom"}},"amount":20}}],
            "loads":{{"lamp":{{"what":"warmth","on":{{"side":"top"}},"amount":6}}}}{more}}}"#
        )
    };
    let limit = |value: f64| ask(&format!(r#","expect":{{"hottest":{{"below":{value}}}}}"#));
    let cases: Vec<(&str, String, f64, &str)> = vec![
        ("no limit", ask(""), 90.0, "NO LIMIT WAS GIVEN"),
        ("kept", limit(150.0), 90.0, "IT KEEPS EVERY LIMIT: Hottest is 75.7 °C, "),
        ("broken", limit(60.0), 90.0, "IT DOES NOT KEEP A LIMIT: Hottest is "),
        ("no bound", ask(r#","expect":{"gives_off":{"above":1}}"#), 90.0, "NOT KNOWN: Gives off is 6 W"),
        ("both", ask(r#","expect":{"hottest":{"below":60},"gives_off":{"above":1}}"#), 90.0, "IT DOES NOT KEEP A LIMIT"),
        ("no number", ask(r#","expect":{"frozen":{"above":0.5}}"#), 90.0, "NOT KNOWN: Frozen was asked for"),
        ("no time", ask(r#","grid":0.4,"accuracy":0.001"#), 0.0, "NOT KNOWN: it was not worked out"),
        ("no such part", ask(r#","part":"Lid""#), 90.0, "REFUSED: The model has no part called “Lid”."),
        ("a direction for heat", ask("").replace(r#""amount":6"#, r#""towards":"down","amount":6"#), 90.0, "REFUSED: load “lamp”: “warmth” has no direction"),
        ("a kind that is not there", ask("").replace("\"heat\"", "\"magic\""), 90.0, "REFUSED: “kind” has to be one of"),
    ];
    let parts = drawn(SHELF.into())?;
    let mut is_fine = true;
    for (name, input, patience, begins) in cases {
        let began = Instant::now();
        let told = desk.tell_within(&input, parts.clone(), Duration::from_secs_f64(patience)).map_or_else(|fault| format!("REFUSED: {fault}"), |told| told.report);
        let is_right = told.starts_with(begins);
        is_fine &= is_right;
        println!("{} {name} ({:.1} s)\n{told}\n", if is_right { "✓" } else { "✗" }, began.elapsed().as_secs_f64());
    }
    // What the assistant is offered is what can be answered.
    let schema = study_tool_schema();
    is_fine &= ["\"part\"", "\"towards\"", "\"expecting\"", "\"keep\""].iter().all(|word| schema.contains(word)) && !schema.contains("\"of\"");
    println!("schema: {} characters, kinds: {}", schema.chars().count(), study_kinds_ready().join(", "));
    Ok(if is_fine { ExitCode::SUCCESS } else { ExitCode::FAILURE })
}
