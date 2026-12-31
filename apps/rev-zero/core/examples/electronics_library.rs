//! The parts of circuits that come with the app, and the worked example made of them: `content/electronics` and
//! `content/examples/servo-on-a-pico`. It fails when a number has no source and is not marked as assumed, when the example does not
//! open and draw with every part, when its wires do not reach their seats, or when a rule of wiring has not passed. Then it
//! wires the example wrongly, and fails when the board may still move.
//!
//! `cargo run --release --example electronics_library` holds what it found against `electronics_library.txt`, and with
//! `-- --write` it keeps it.

use std::collections::{BTreeMap, BTreeSet};
use std::fmt::Write as _;
use std::fs;
use std::path::Path;
use std::process::ExitCode;

use rev_zero_core::electronics::circuit::{Bench, Circuit, Kind, Stands, may_move};
use rev_zero_core::electronics::wiring::meant;
use rev_zero_core::electronics::wiring_rules::{Names, RULES, rule, safety, sentence};
use rev_zero_core::electronics::{Basis, Found, find, part_name, pin_name, sentences, wired_as_meant};
use rev_zero_core::{Engine, PartMesh, ProjectFile, library_file};
use rev_zero_link::board::{PICO_W, kind_of};
use rev_zero_link::hmac::sum;
use rev_zero_link::table;

#[path = "electronics_library/read.rs"]
mod example;
use example::{Done, ENTRY, LIBRARY, PROJECT, read};

const KEPT: &str = "examples/electronics_library.txt";
/// The sum of the design's table, whose pulse states what the servo takes.
const SUM: &str = "b591d34c86afb1958e78fa05578236f9";
/// What a person sees in the list of parts.
const PARTS: [&str; 10] = [
    "/Bench/Board/Body", "/Bench/C1/Body", "/Bench/Host/Plug", "/Bench/Pico/Body", "/Bench/Pointer/Needle", "/Bench/Servo/Body/Case",
    "/Bench/Servo/Horn/Arm", "/Bench/WireGround", "/Bench/WirePower", "/Bench/WireSignal",
];

/// Everything but the wiring is as it has to be, so that the wiring alone answers: the four rules of safety, and what the nets say.
fn moves(circuit: &Circuit, found: &Found) -> bool {
    let safety = safety(circuit, &found.sets, &found.laws);
    let as_meant = wired_as_meant(circuit, &found.sets);
    may_move(&Bench { is_allowed: true, safety, as_meant, is_same_kind: true, is_same_program: true, is_confirmed: true })
}

// ---- What is checked

fn check_numbers(out: &mut String) -> Done<()> {
    let bench = read(&[])?;
    let model = &bench.model;
    writeln!(out, "{}: {} parts, {} pins, {} numbers", bench.path, model.circuit.parts.len(), model.circuit.pins.len(), model.sources_of_numbers.len())?;
    let mut known: BTreeMap<&str, usize> = BTreeMap::new();
    let mut assumed: BTreeMap<(&str, &str), BTreeSet<&str>> = BTreeMap::new();
    let mut unsaid = Vec::new();
    for number in &model.sources_of_numbers {
        match number.basis() {
            Basis::Known => *known.entry(&number.source).or_default() += 1,
            Basis::Assumed => {
                assumed.entry((&number.name, &number.source)).or_default().insert(&number.path);
            }
            Basis::Unsaid => unsaid.push(format!("{}.{}", number.path, number.name)),
        }
    }
    writeln!(out, "\nFrom a sheet:")?;
    for (source, many) in known {
        writeln!(out, "  {many} from {source}")?;
    }
    writeln!(out, "\nAssumed:")?;
    for ((name, why), at) in assumed {
        let first = at.first().copied().unwrap_or_default();
        let others = if at.len() > 1 { format!(" and {} more", at.len() - 1) } else { String::new() };
        writeln!(out, "  {name} of {first}{others}: {}", if why.is_empty() { "no reason given" } else { why })?;
    }
    if unsaid.is_empty() { Ok(()) } else { Err(format!("no source, and not marked as assumed: {}", unsaid.join(", ")).into()) }
}

fn check_rules(out: &mut String) -> Done<()> {
    let bench = read(&[])?;
    let (model, root) = (&bench.model, bench.path.as_str());
    let circuit = &model.circuit;
    let found = find(circuit).map_err(|_| "a regulator feeds itself")?;
    let wrong = sentences(model, root, &meant(circuit, &found.sets));
    writeln!(out, "\nWired as meant: {}", if wrong.is_empty() { "yes" } else { "NO" })?;
    let mut has_failed = !wrong.is_empty();
    for one in RULES {
        let stands = rule(one, circuit, &found.sets, &found.laws).0;
        writeln!(out, "  {}: {stands:?}{}", one.id(), if one.is_safety() { ", of safety" } else { "" })?;
        has_failed |= stands != Stands::Passed;
    }
    let may = moves(circuit, &found);
    writeln!(out, "Board may move: {}", if may { "yes" } else { "NO" })?;

    let servo = circuit.parts.iter().find_map(|part| part.actuator).ok_or("there is no servo")?;
    let [board] = model.boards.as_slice() else { return Err("the example has one board".into()) };
    let [program] = bench.programs.as_slice() else { return Err("the example has one program".into()) };
    let table = program.table(circuit)?;
    let mut bytes = [0; table::BYTES];
    let length = table::write(&table, &mut bytes);
    let sum: String = sum(&bytes[..length]).iter().map(|byte| format!("{byte:02x}")).collect();
    writeln!(out, "Program: {length} bytes, sum {sum}")?;
    writeln!(out, "The servo takes pulses of {} to {} s", servo.pulse[0], servo.pulse[1])?;
    let sent = [table.value[1].least, table.value[1].most];
    writeln!(out, "The program sends {} to {} millionths of a second at most", sent[0], sent[1])?;
    if has_failed || !may {
        return Err("the design says: wired as meant, twelve rules passed, and the board may move".into());
    }
    if sum != SUM {
        return Err(format!("the sum of the program should be {SUM}").into());
    }
    if sent != servo.pulse.map(|seconds| (seconds * 1e6).round() as i64) {
        return Err("the program's pulse should state the ends that the servo's sheet has".into());
    }
    if kind_of(&board.kind) != Some(PICO_W) {
        return Err("the board should be a Pico W".into());
    }
    Ok(())
}

/// The corners of a mesh where it stands in the model.
fn corners(mesh: &PartMesh, transform: &[f32]) -> Vec<[f64; 3]> {
    let number = |bytes: &[u8]| f64::from(f32::from_le_bytes([bytes[0], bytes[1], bytes[2], bytes[3]]));
    let place = |corner: &[u8]| {
        let at: [f64; 3] = std::array::from_fn(|axis| number(&corner[4 * axis..]));
        std::array::from_fn(|row| (0..3).map(|column| f64::from(transform[4 * column + row]) * at[column]).sum::<f64>() + f64::from(transform[12 + row]))
    };
    mesh.vertices.chunks_exact(24).map(place).collect()
}

/// The example as the app opens it.
fn check_drawn(out: &mut String) -> Done<()> {
    for part in fs::read_dir(LIBRARY)? {
        let name = part?.file_name().to_string_lossy().into_owned();
        // Every project has the file, or the part would be nowhere.
        let path = format!("electronics/{name}");
        if library_file(path.clone()) != Some(fs::read_to_string(Path::new(LIBRARY).join(&name))?) {
            return Err(format!("{path} is not among the files of core/src/electronics/library.rs").into());
        }
    }
    let engine = Engine::new(256 << 20, None);
    engine.set_entry(ENTRY.to_owned());
    let mut files = Vec::new();
    for file in fs::read_dir(PROJECT)? {
        let file = file?;
        if !file.file_type()?.is_file() {
            continue;
        }
        files.push(ProjectFile { path: file.file_name().to_string_lossy().into_owned(), bytes: Some(fs::read(file.path())?) });
    }
    engine.set_files(files);
    let text = fs::read_to_string(Path::new(PROJECT).join(ENTRY))?;
    let build = engine.build(text.clone(), Vec::new(), Vec::new())?;
    if let Some(problem) = build.warnings.iter().chain(&build.degradations).next() {
        return Err(problem.clone().into());
    }
    let mut listed: Vec<&str> = build.parts.iter().flat_map(|part| &part.names).map(String::as_str).collect();
    listed.sort_unstable();
    writeln!(out, "\nOpened, with {} parts in the list: {}", listed.len(), listed.join(", "))?;
    if listed != PARTS {
        return Err(format!("the list of parts should have {}", PARTS.join(", ")).into());
    }

    let bench = read(&[])?;
    let wires = bench.model.circuit.parts.iter().filter(|part| part.kind == Kind::Wire).count();
    let cords = bench.cords();
    if wires != 3 || cords.len() != 3 {
        return Err(format!("{wires} wires and {} cords, and it should be three", cords.len()).into());
    }
    for cord in cords {
        let path = &bench.model.part_paths[cord.part as usize];
        let shape = build.instances.iter().find(|one| one.name.as_ref() == Some(path)).ok_or("a wire is not drawn")?;
        let mesh = engine.take_mesh(shape.mesh_key).ok_or("a wire has no mesh")?;
        let corners = corners(&mesh, &shape.transform);
        for end in cord.ends {
            // The nearest corner is as far away as the cord is thick, and a cord's end lies in its seat.
            let near = corners.iter().map(|at| at.iter().zip(end).map(|(a, b)| (a - b).powi(2)).sum::<f64>().sqrt()).fold(f64::INFINITY, f64::min);
            if near > 1.0 {
                return Err(format!("{path} ends {near:.1} mm from its seat").into());
            }
        }
        writeln!(out, "{path} goes from {:.2?} to {:.2?}", cord.ends[0], cord.ends[1])?;
    }

    let open = engine.circuits(text, Vec::new());
    let [one] = open.circuits.as_slice() else { return Err(format!("the app should find one circuit: {:?}", open.problems).into()) };
    writeln!(out, "\nWhat the app says is plugged where:")?;
    for line in &one.plugged {
        writeln!(out, "  {line}")?;
    }
    writeln!(out, "{} numbers, {} assumed, {} without a source", one.numbers, one.assumed, one.unsaid)?;
    if !open.problems.is_empty() || !one.says_both || !one.not_as_meant.is_empty() || one.unsaid > 0 {
        return Err(format!("the app should have nothing against the example: {open:?}").into());
    }
    if one.rules.len() != 12 || one.rules.iter().any(|rule| rule.stands != Stands::Passed) {
        return Err("the app should say that twelve rules passed".into());
    }
    Ok(())
}

/// The example wired wrongly, whether the four rules of safety pass all the same, and what is changed. Each must be told as not as
/// meant, and in none may the board move. In the last one 5 V harm nothing, so the four rules pass and what the nets say stops it.
fn check_mistakes(out: &mut String) -> Done<()> {
    type Mistake = (&'static str, bool, &'static [(&'static str, &'static str)]);
    const MISTAKES: [Mistake; 4] = [
        ("the red wire in the Pico's 3.3 V", false, &[("</Bench/Board/Pins/j1>", "</Bench/Board/Pins/j5>")]),
        ("the brown wire in no hole of the ground", false, &[("</Bench/Board/Pins/j3>", "</Bench/Board/Pins/j30>")]),
        ("the orange wire one hole further", false, &[("</Bench/Board/Pins/a20>", "</Bench/Board/Pins/a19>")]),
        ("the orange wire in the 5 V", true, &[("</Bench/Board/Pins/a20>", "</Bench/Board/Pins/g1>")]),
    ];
    for (what, passes, changes) in MISTAKES {
        let bench = read(changes)?;
        let (model, root) = (&bench.model, bench.path.as_str());
        let found = find(&model.circuit).map_err(|_| "a regulator feeds itself")?;
        let wrong = sentences(model, root, &meant(&model.circuit, &found.sets));
        let is_safe = safety(&model.circuit, &found.sets, &found.laws) == [Stands::Passed; 4];
        let now = moves(&model.circuit, &found);
        writeln!(out, "\n{what}: the rules of safety {}, and the board {} move", if is_safe { "pass" } else { "do not pass" }, if now { "may" } else { "may not" })?;
        for line in &wrong {
            writeln!(out, "  {line}")?;
        }
        let names = Names { pin: &|pin| pin_name(model, root, pin), part: &|part| part_name(model, root, part).to_owned() };
        for one in RULES {
            let (stands, findings) = rule(one, &model.circuit, &found.sets, &found.laws);
            for finding in &findings {
                writeln!(out, "  {} {stands:?}: {}", one.id(), sentence(&model.circuit, finding, &names))?;
            }
        }
        if wrong.is_empty() {
            return Err(format!("{what}: nothing says that this is not as meant").into());
        }
        if now {
            return Err(format!("{what}: the board may move").into());
        }
        if is_safe != passes {
            return Err(format!("{what}: the rules of safety {}", if is_safe { "pass" } else { "do not pass" }).into());
        }
    }
    Ok(())
}

fn run() -> Done<()> {
    let mut out = String::new();
    let done = check_numbers(&mut out).and_then(|()| check_rules(&mut out)).and_then(|()| check_drawn(&mut out)).and_then(|()| check_mistakes(&mut out));
    print!("{out}");
    done?;
    if std::env::args().any(|word| word == "--write") {
        fs::write(KEPT, out)?;
    } else if fs::read_to_string(KEPT)? != out {
        return Err(format!("this is not what {KEPT} keeps").into());
    }
    Ok(())
}

fn main() -> ExitCode {
    match run() {
        Ok(()) => ExitCode::SUCCESS,
        Err(error) => {
            eprintln!("{error}");
            ExitCode::FAILURE
        }
    }
}
