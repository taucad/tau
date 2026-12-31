//! Asks what the assistant's tool `check_model` asks, and prints what it is told: refusals, limits that are kept, broken or not
//! known, and one question of each kind whose answer is known by hand. Each answer is also put where the project's checks look,
//! which have to find it and to judge it alike.
//!
//! `cargo run --release --example told -- <model.scad> '<input as JSON>' [seconds]`, or without arguments the checks that CI runs.

use std::collections::{BTreeMap, BTreeSet};
use std::process::ExitCode;
use std::time::{Duration, Instant};

use rev_zero_core::*;

type Error = Box<dyn std::error::Error>;

const SHELF: &str = "width = 60;\ndepth = 40;\nthick = 4;\nmodule plate() cube([width, depth, thick]);\ncolor(\"#888888\") plate();\n";

/// A board: 5 V, 1 kΩ and a red lamp in a row, whose foot goes to ground through a chip.
const BOARD: &str = include_str!("../../content/examples/led-board/main.circuit.json");

fn drawn(source: String) -> Result<Vec<StudyPlacedPart>, Error> {
    let engine = Engine::new(256 << 20, None);
    // A board is a list, and no model begins as one.
    engine.set_entry(if source.trim_start().starts_with('[') { "main.circuit.json" } else { "main.scad" }.into());
    let build = engine.build(source, vec![], vec![])?;
    let mut meshes: BTreeMap<_, PartMesh> = BTreeMap::new();
    let mut parts = vec![];
    for instance in &build.instances {
        if let Some(mesh) = engine.take_mesh(instance.mesh_key) {
            meshes.insert(instance.mesh_key, mesh);
        }
        let mesh = meshes.get(&instance.mesh_key).ok_or("a part has no mesh")?.clone();
        parts.push(StudyPlacedPart { mesh, transform: instance.transform.clone(), name: instance.name.clone(), material: instance.material.clone(), circuits: build.circuits.clone() });
    }
    Ok(parts)
}

type Known = (&'static str, Vec<StudyPlacedPart>, &'static str, &'static str);

/// Of each kind of analysis a question whose answer is known by hand, or was measured (`examples/analyses`).
fn known() -> Result<Vec<Known>, Error> {
    let part = |name: &str, material: &str, source: &str| -> Result<Vec<StudyPlacedPart>, Error> {
        let mut parts = drawn(source.into())?;
        for part in &mut parts {
            (part.name, part.material) = (Some(name.into()), Some(material.into()));
        }
        Ok(parts)
    };
    let arm = part("Arm", "steel-s235", "cube([100, 20, 5]);")?;
    let block = part("Block", "aluminium-6061-t6", "cube([40, 8, 16]);")?;
    let tongue = part("Tongue", "steel-s235", "cube([60, 10, 2]);")?;
    let disc = |name, low: f64| part(name, "magnet-n42", &format!("translate([0, 0, {low}]) cylinder(d = 10, h = 5, $fn = 64);"));
    let ball = |name, material, hollow: &str, d: f64| part(name, material, &format!("difference() {{ sphere(d = {d}, $fn = 48); {hollow} }}"));
    let balls = [ball("Core", "brass-c360", "", 10.0)?, ball("Nylon", "nylon-12", "sphere(d = 10, $fn = 48);", 20.0)?, ball("Shell", "brass-c360", "sphere(d = 20, $fn = 48);", 24.0)?];
    Ok(vec![
        // F·L³/(3·E·I) is 0.76 mm for 100 N, and 6·F·L/(b·h²) is 120 MPa of the 235 it takes.
        ("an arm that holds", arm.clone(), r#"{"kind":"strength","name":"Holds","expecting":"0.76 mm","held":[{"how":"fixed","on":{"side":"left"}}],
            "loads":{"hand":{"what":"push","on":{"side":"right"},"towards":"down","amount":100}},"expect":{"bend":{"below":1}}}"#,
            "IT KEEPS EVERY LIMIT: Bending is 0.7"),
        // Three times that bends it for good, and nobody asked about that.
        ("an arm that gives way and bends little", arm.clone(), r#"{"kind":"strength","name":"Gives way","expecting":"2.3 mm","held":[{"how":"fixed","on":{"side":"left"}}],
            "loads":{"hand":{"what":"push","on":{"side":"right"},"towards":"down","amount":300}},"expect":{"bend":{"below":5}}}"#,
            "IT DOES NOT KEEP A LIMIT: Safety is 0."),
        ("the same without a limit", arm, r#"{"kind":"strength","name":"Only asks","expecting":"2.3 mm","held":[{"how":"fixed","on":{"side":"left"}}],
            "loads":{"hand":{"what":"push","on":{"side":"right"},"towards":"down","amount":300}}}"#,
            "IT DOES NOT KEEP A LIMIT: Safety is 0."),
        // What is left takes five times the load (`examples/analyses`), which is far more than a hundredth of the block.
        ("a block with too much in it", block.clone(), r#"{"kind":"lightest","name":"Lighter","expecting":"about two thirds","held":[{"how":"fixed","on":{"side":"left"}}],
            "loads":{"hand":{"what":"push","on":{"side":"right"},"towards":"down","amount":400}},"expect":{"safety":{"above":5},"stays":{"below":0.01}}}"#,
            "IT DOES NOT KEEP A LIMIT: Stays is 0.6"),
        // What is left is a sketch of a shape, and nobody can say how strong a sketch is.
        ("the same with room", block, r#"{"kind":"lightest","name":"Sketch","expecting":"about a third","held":[{"how":"fixed","on":{"side":"left"}}],
            "loads":{"hand":{"what":"push","on":{"side":"right"},"towards":"down","amount":400}},"expect":{"stays":{"below":0.9}}}"#,
            "NOT KNOWN: Safety is "),
        // π²·E·I/(4·L²) is 2699 N.
        ("a leg", part("Leg", "steel-s235", "cube([5, 5, 100]);")?, r#"{"kind":"buckling","name":"Stands","expecting":"2.7 times","held":[{"how":"fixed","on":{"side":"bottom"}}],
            "loads":{"weight":{"what":"push","on":{"side":"top"},"towards":"down","amount":1000}},"expect":{"buckles":{"above":2}}}"#,
            "IT KEEPS EVERY LIMIT: Buckles is 2."),
        ("a strip", part("Strip", "aluminium-6061-t6", "cube([100, 12, 4]);")?, r#"{"kind":"tones","name":"Rings","expecting":"326 Hz","held":[{"how":"fixed","on":{"side":"left"}}],
            "expect":{"lowest_tone":{"above":250}}}"#,
            "IT KEEPS EVERY LIMIT: Lowest tone is 3"),
        // A tongue that rings at 464 Hz hardly moves at 50 Hz: 1.566·a/ω² is 0.9 µm.
        ("a tongue on a motor", tongue.clone(), r#"{"kind":"shaking","name":"Shaken","expecting":"0.0009 mm","held":[{"how":"fixed","on":{"side":"left"}}],
            "loads":{"motor":{"what":"shake","amount":[0,0,5,50]}},"expect":{"bend":{"below":0.01}}}"#,
            "IT KEEPS EVERY LIMIT: Bending is 0.0008"),
        // One mass under half a sine that takes 4.43 m/s away in 3 ms (`examples/shake_studies`).
        ("the same in a fall", tongue, r#"{"kind":"knock","name":"Dropped","expecting":"0.66 mm","held":[{"how":"fixed","on":{"side":"left"}}],
            "loads":{"floor":{"what":"fall","amount":[0,0,-1000,3]}},"expect":{"bend":{"below":0.3}}}"#,
            "IT DOES NOT KEEP A LIMIT: Bending is 0.6"),
        // Half a wave fits in 200 mm: 858 Hz.
        ("a pipe", part("Pipe", "pla", "$fn = 48; difference() { translate([0, 0, -3]) cylinder(d = 24, h = 206); cylinder(d = 20, h = 200); }")?,
            r#"{"kind":"sound","name":"Air","expecting":"858 Hz","expect":{"lowest_tone":{"below":700}}}"#, "IT DOES NOT KEEP A LIMIT: Lowest tone is 8"),
        // 32·η·L·v/d² is 7.8 Pa.
        ("oil", part("Tube", "steel-s235", "$fn = 48; rotate([0, 90, 0]) difference() { cylinder(d = 16, h = 30); translate([0, 0, -1]) cylinder(d = 10, h = 32); }")?,
            r#"{"kind":"flow","name":"Oil","expecting":"7.8 Pa","material":"oil-vg46-40","held":[{"how":"open","on":{"side":"right"}}],
            "loads":{"oil":{"what":"stream","on":{"side":"left"},"amount":[0.02,0,0]}},"expect":{"pressure_loss":{"below":20}}}"#,
            "IT KEEPS EVERY LIMIT: Pressure loss is 7.4 to 8."),
        // Water through 50 mm of sand: 0.0003·0.05/1.6e-7 is 93.75 Pa.
        ("sand", part("Sand", "water-20", "cube([20, 20, 50]);")?, r#"{"kind":"seepage","name":"Seeps","expecting":"94 Pa","law":[1.6e-7,0,0,0,1.6e-7,0,0,0,1.6e-7],
            "held":[{"how":"open","on":{"side":"bottom"}}],"loads":{"rain":{"what":"stream","on":{"side":"top"},"towards":"down","amount":0.0003}},
            "expect":{"pressure_loss":{"below":200}}}"#,
            "IT KEEPS EVERY LIMIT: Pressure loss is 9"),
        // 4·π·ε·r·R/(R - r) of nylon is about 3.3 pF.
        ("a ball in a ball", balls.concat(), r#"{"kind":"charge","name":"Charge","expecting":"about 3.3 pF","held":[{"how":"voltage","on":"Core","amount":1000},{"how":"voltage","on":"Shell","amount":0}],
            "expect":{"capacity":{"below":10}}}"#,
            "IT KEEPS EVERY LIMIT: Capacity is 3.2"),
        // The lamp keeps about 1.9 V, and 1 kΩ lets 3.1 mA through for the rest.
        ("a lamp on a board", drawn(BOARD.into())?, r#"{"kind":"circuit","name":"Lamp on","expecting":"3.1 mA","part":"LED1",
            "held":[{"how":"voltage","on":"R1.1","amount":5},{"how":"voltage","on":"U1.1","amount":0}],"expect":{"current":{"below":0.02}}}"#,
            "IT KEEPS EVERY LIMIT: Current is 0.003"),
        ("a lamp that is not on the board", drawn(BOARD.into())?, r#"{"kind":"circuit","name":"Which lamp","expecting":"3.1 mA","part":"LED7",
            "held":[{"how":"voltage","on":"R1.1","amount":5},{"how":"voltage","on":"U1.1","amount":0}]}"#,
            "REFUSED: “LED7” does nothing in the circuit, or is not in it. These do: "),
        // I²·ρ·L/A of copper: 250000 · 1.72e-8 · 0.12 / 1e-4 is 5.2 W.
        ("a bar", part("Bar", "copper-c110", "cube([120, 20, 5]);")?, r#"{"kind":"current","name":"Full load","expecting":"5.2 W","held":[{"how":"voltage","on":{"side":"right"},"amount":0}],
            "loads":{"feed":{"what":"current","on":{"side":"left"},"amount":500}},"expect":{"loss":{"below":3}}}"#,
            "IT DOES NOT KEEP A LIMIT: Loss is 5"),
        // No bound is known for this kind, so a limit is never said to be kept, however far it is.
        ("two magnets", [disc("Lower", 0.0)?, disc("Upper", 8.0)?].concat(), r#"{"kind":"magnetism","name":"Catch","expecting":"8.6 N","loads":{
            "a":{"what":"magnet","on":"Lower","towards":"up","amount":1},"b":{"what":"magnet","on":"Upper","towards":"up","amount":1}},"expect":{"pull":{"above":2}}}"#,
            "NOT KNOWN: Pull is 8."),
        ("a print", part("Plate", "pla", "cube([80, 20, 5]);")?, r#"{"kind":"printing","name":"Warps","expecting":"under a millimetre","expect":{"warp":{"below":20}}}"#,
            "IT KEEPS EVERY LIMIT: Warp is "),
        ("a plank", part("Plank", "oak", "cube([200, 100, 40]);")?, r#"{"kind":"balance","name":"Floats","expecting":"30.5 mm","held":[{"how":"floats"}],"expect":{"draught":{"below":35}}}"#,
            "IT KEEPS EVERY LIMIT: Draught is 30.5 mm"),
        // It falls by source · way / (law · area).
        ("an equation", part("Wall", "pla", "cube([20, 20, 10]);")?, r#"{"kind":"equation","name":"Own","expecting":"250 at the top","law":[1e-3,0,0,0,1e-3,0,0,0,1e-3],
            "held":[{"how":"value","on":{"side":"bottom"},"amount":0}],"loads":{"in":{"what":"source","on":{"side":"top"},"amount":0.01}},"expect":{"highest":{"below":400}}}"#,
            "IT KEEPS EVERY LIMIT: Highest is 25"),
    ])
}

/// Puts an answer where the app does, and asks the project's checks of the same model. They have to find it, and to say the
/// same of its limits.
fn checked(desk: &StudyDesk, record: &TestRecord, parts: &[StudyPlacedPart], told: &StudyTold) -> Result<Vec<String>, Error> {
    let (Some(read), Some(outcome)) = (&told.read, &told.outcome) else {
        return Ok(if told.outcome.is_some() { vec!["the answer has no name".into()] } else { vec![] });
    };
    record.keep(&told.path, read.clone(), study_result(outcome, 1, 1))?;
    let study = study_from_json(told.json.clone())?;
    let asked = AskedStudy { file: told.path.clone(), reads: desk.reads(study.clone(), parts.to_vec()), study };
    let list = record.checklist(vec![], needed_tests(&[], false, &Ways { design: Design::Realistic, picked: Default::default() }, &[asked], &[]));
    let states: Vec<_> = list.parts.iter().flat_map(|part| &part.tests).chain(&list.questions).map(|test| (test.state, test.is_due_when_asked)).collect();
    let is_question = !list.questions.is_empty();
    let [(state, is_due)] = states[..] else { return Ok(vec![format!("the project has {} checks of it", states.len())]) };
    let is_alike = match told.end {
        StudyEnd::Kept => state == TestState::Passed,
        // The engine may know that a limit is broken where the checks only see a number that nobody can place.
        StudyEnd::Broken => is_question || matches!(state, TestState::Failed | TestState::Unclear),
        StudyEnd::Unknown => state == TestState::Unclear,
        StudyEnd::NoLimit => is_question,
    };
    let mut problems = vec![];
    if is_due {
        problems.push("the project's checks would work it out again".into());
    }
    if !is_alike {
        problems.push(format!("the project's checks say {state:?} of it"));
    }
    Ok(problems)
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
    let shelf = drawn(SHELF.into())?;
    let mut all: Vec<_> = cases.into_iter().map(|(name, input, patience, begins)| (name, shelf.clone(), input, patience, begins)).collect();
    for (name, parts, input, begins) in known()? {
        all.push((name, parts, input.into(), 90.0, begins));
    }
    let mut asked: BTreeSet<String> = BTreeSet::new();
    let folder = std::env::temp_dir().join(format!("rev0-told-{}", std::process::id()));
    let record = TestRecord::new(folder.to_string_lossy().into_owned())?;
    let mut is_fine = true;
    for (name, parts, input, patience, begins) in all {
        let began = Instant::now();
        let told = desk.tell_within(&input, parts.clone(), Duration::from_secs_f64(patience));
        let mut problems = vec![];
        if let Ok(told) = &told {
            asked.insert(serde_json::from_str::<serde_json::Value>(&input)?["kind"].as_str().unwrap_or_default().into());
            problems.extend(checked(&desk, &record, &parts, told)?);
        }
        let report = told.map_or_else(|fault| format!("REFUSED: {fault}"), |told| told.report);
        if !report.starts_with(begins) {
            problems.push(format!("it has to begin with “{begins}”"));
        }
        is_fine &= problems.is_empty();
        println!("{} {name} ({:.1} s)\n{report}", if problems.is_empty() { "✓" } else { "✗" }, began.elapsed().as_secs_f64());
        problems.iter().for_each(|problem| println!("PROBLEM: {problem}"));
        println!();
    }
    std::fs::remove_dir_all(&folder)?;
    // A kind that becomes ready needs a question here.
    for kind in study_kinds_ready().into_iter().filter(|kind| !asked.contains(kind)) {
        println!("✗ nothing was asked of {kind}");
        is_fine = false;
    }
    // What the assistant is offered is what can be answered.
    let schema = study_tool_schema();
    is_fine &= ["\"part\"", "\"towards\"", "\"expecting\"", "\"keep\""].iter().all(|word| schema.contains(word)) && !schema.contains("\"of\"") && !schema.contains("“of”");
    println!("schema: {} characters, kinds: {}", schema.chars().count(), study_kinds_ready().join(", "));
    Ok(if is_fine { ExitCode::SUCCESS } else { ExitCode::FAILURE })
}
