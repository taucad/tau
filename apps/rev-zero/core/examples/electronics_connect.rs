//! The two tools with which an assistant wires a circuit, `look_up_part` and `connect_pins`, on the worked example
//! `content/examples/servo-on-a-pico`. Each of its three wires is taken out and its two pins are joined again, and the circuit is
//! what it was. Then the servo gets the library's own supply with the grounds joined, and what failed on the USB port passes. It
//! fails when a wire goes where something is, when a refusal is missing, or when a line differs from `electronics_connect.txt`.
//!
//! `cargo run --release --example electronics_connect`, and with `-- --write` it keeps what it found.

use std::collections::{BTreeMap, HashMap};
use std::fmt::Write as _;
use std::fs;
use std::process::ExitCode;

use rev_zero_core::electronics::circuit::Stands;
use rev_zero_core::electronics::{OpenCircuit, connect_pins, look_up_part};
use rev_zero_core::{Build, Design, DrawnPiece, Engine, ListedTest, PartMesh, ProjectFile, TestPiece, TestRecord, TestState, Ways, mesh_name, needed_tests, tested_parts};

type Done<T> = Result<T, Box<dyn std::error::Error>>;

const PROJECT: &str = "../content/examples/servo-on-a-pico";
const ENTRY: &str = "servo-on-a-pico.usda";
const KEPT: &str = "examples/electronics_connect.txt";
/// The wires of the example, with their pins as somebody says them.
const WIRES: [(&str, &str, &str); 3] = [("WireSignal", "Pico GP15", "Servo SIG"), ("WirePower", "Pico VBUS", "the Servo's red"), ("WireGround", "/Bench/Pico/Pins/GND38", "Servo brown")];

struct Bench {
    files: Vec<ProjectFile>,
    engine: Engine,
    out: String,
}

impl Bench {
    fn new() -> Done<Self> {
        let mut files = Vec::new();
        for file in fs::read_dir(PROJECT)? {
            let path = file?.path();
            if path.is_file() {
                files.push(ProjectFile { path: path.file_name().ok_or("no name")?.to_string_lossy().into_owned(), bytes: Some(fs::read(&path)?) });
            }
        }
        let engine = Engine::new(256 << 20, None);
        engine.set_entry(ENTRY.to_owned());
        engine.set_files(files.clone());
        Ok(Self { files, engine, out: String::new() })
    }

    fn change(&self, text: &str, from: &str, to: &str, remove: bool) -> Result<(String, String), String> {
        let mut files = self.files.clone();
        files.retain(|file| file.path != ENTRY);
        files.push(ProjectFile { path: ENTRY.to_owned(), bytes: Some(text.as_bytes().to_vec()) });
        let done = connect_pins(files, ENTRY.to_owned(), from.to_owned(), to.to_owned(), remove);
        done.text.map(|text| (text, done.said.clone())).ok_or(done.said)
    }

    /// A change that has to be made.
    fn changed(&mut self, text: &str, from: &str, to: &str, remove: bool) -> Done<String> {
        let (new, said) = self.change(text, from, to, remove).map_err(|why| format!("{from} to {to} was refused: {why}"))?;
        writeln!(self.out, "{} {}\n{}\n", if remove { "OUT" } else { "JOIN" }, both(from, to), indented(&said))?;
        Ok(new)
    }

    /// A change that must not be made.
    fn refused(&mut self, text: &str, from: &str, to: &str, remove: bool, word: &str) -> Done<()> {
        match self.change(text, from, to, remove) {
            Ok((_, said)) => Err(format!("{from} to {to} should be refused: {said}").into()),
            Err(why) if !why.contains(word) => Err(format!("{from} to {to} is refused for another reason than “{word}”: {why}").into()),
            Err(why) => Ok(writeln!(self.out, "NOT {} {}\n{}", if remove { "OUT" } else { "JOINED" }, both(from, to), indented(&why))?),
        }
    }

    /// The circuit as the app tells it.
    fn circuit(&self, text: &str) -> Done<OpenCircuit> {
        let mut open = self.engine.circuits(text.to_owned(), vec![]);
        match (open.circuits.pop(), open.problems.pop()) {
            (Some(one), None) => Ok(one),
            (_, why) => Err(why.unwrap_or_else(|| "there is no circuit".into()).into()),
        }
    }

    /// The tests of the circuit in the project's checklist, each with how it stands and what it found.
    fn tests(&self, text: &str) -> Done<BTreeMap<String, (TestState, String)>> {
        let mut meshes: HashMap<u64, PartMesh> = HashMap::new();
        let Build { instances, circuits, warnings, degradations, .. } = self.engine.build(text.to_owned(), vec![], vec![])?;
        if let Some(problem) = warnings.into_iter().chain(degradations).next() {
            return Err(problem.into());
        }
        for one in &instances {
            if let Some(mesh) = self.engine.take_mesh(one.mesh_key) {
                meshes.insert(one.mesh_key, mesh);
            }
        }
        let piece = |one: rev_zero_core::Instance| -> Done<DrawnPiece> {
            let mesh = meshes.get(&one.mesh_key).ok_or("a mesh is missing")?.clone();
            Ok(DrawnPiece { piece: TestPiece { part: one.name, within: one.within, mesh: mesh_name(mesh.clone()), transform: one.transform, material: one.material, made: one.made }, mesh })
        };
        let drawn: Vec<DrawnPiece> = instances.into_iter().filter(|one| one.beside.is_none()).map(piece).collect::<Done<_>>()?;
        let pieces: Vec<TestPiece> = drawn.iter().map(|one| one.piece.clone()).collect();
        let mut parts: Vec<String> = pieces.iter().filter_map(|piece| piece.part.clone()).collect();
        parts.sort();
        parts.dedup();
        let ways = Ways { design: Design::Realistic, picked: HashMap::new() };
        let folder = std::env::temp_dir().join(format!("rev-zero-connect-{}", std::process::id()));
        let record = TestRecord::new(folder.to_string_lossy().into_owned())?;
        let list = || -> Vec<ListedTest> {
            let list = record.checklist(parts.clone(), needed_tests(&pieces, true, &ways, &[], &circuits));
            list.parts.into_iter().flat_map(|part| part.tests).chain(list.questions).filter(|one| is_of_circuit(one)).collect()
        };
        for one in list().iter().filter(|one| one.is_due_when_asked) {
            let looks = tested_parts(&one.test, &pieces);
            let handed: Vec<DrawnPiece> = drawn.iter().filter(|one| looks.contains(&one.piece.part)).cloned().collect();
            record.run_rule(&one.test, &handed, &circuits, 1)?;
        }
        let found = list().into_iter().map(|one| (one.test.title, (one.state, one.result.map(|result| result.words).unwrap_or_default()))).collect();
        fs::remove_dir_all(folder)?;
        Ok(found)
    }

    fn write_tests(&mut self, what: &str, tests: &BTreeMap<String, (TestState, String)>) -> Done<()> {
        writeln!(self.out, "{what}")?;
        for (title, (state, words)) in tests {
            writeln!(self.out, "  {state:?}: {title}. {words}")?;
        }
        Ok(writeln!(self.out)?)
    }
}

/// The app's own tests of a shape are not asked for here.
fn is_of_circuit(one: &ListedTest) -> bool {
    !["closed", "one-piece", "clear", "prints", "resin", "cut", "flat"].contains(&one.test.id.split('/').next().unwrap_or_default())
}

fn indented(text: &str) -> String {
    text.lines().map(|line| format!("  {line}").trim_end().to_owned()).collect::<Vec<_>>().join("\n")
}

/// The two names of a change, or the one.
fn both(from: &str, to: &str) -> String {
    if to.is_empty() { from.to_owned() } else { format!("{from}, {to}") }
}

fn replaced(text: &str, from: &str, to: &str) -> Done<String> {
    if text.matches(from).count() != 1 {
        return Err(format!("the example should have “{from}” once").into());
    }
    Ok(text.replace(from, to))
}

/// Without the lines of what is plugged where, whose holes may be others.
fn is_as_good(one: &OpenCircuit, other: &OpenCircuit) -> bool {
    let plain = |of: &OpenCircuit| OpenCircuit { plugged: Vec::new(), ..of.clone() };
    plain(one) == plain(other)
}

fn passes(open: &OpenCircuit) -> bool {
    open.says_both && open.not_as_meant.is_empty() && open.rules.len() == 13 && open.rules.iter().all(|rule| rule.stands == Stands::Passed)
}

fn work(bench: &mut Bench) -> Done<()> {
    let example = fs::read_to_string(format!("{PROJECT}/{ENTRY}"))?;
    let first = bench.circuit(&example)?;

    // Each wire out and in again, one after the other, and then all three out before the first is back.
    let mut text = example.clone();
    for (wire, from, to) in WIRES {
        text = bench.changed(&text, wire, "", true)?;
        if passes(&bench.circuit(&text)?) || text.contains(&format!("\"{wire}\"")) {
            return Err(format!("{wire} is still there").into());
        }
        text = bench.changed(&text, from, to, false)?;
        let now = bench.circuit(&text)?;
        if !is_as_good(&first, &now) || now.plugged.len() != first.plugged.len() || !text.contains(&format!("\"{wire}\"")) {
            return Err(format!("with {wire} back the circuit is another: {now:?}").into());
        }
    }
    let mut bare = text.clone();
    for (_, from, to) in WIRES {
        bare = bench.change(&bare, from, to, true)?.0;
    }
    let mut again = bare.clone();
    for (_, from, to) in WIRES {
        again = bench.change(&again, to, from, false)?.0;
    }
    if !is_as_good(&first, &bench.circuit(&again)?) {
        return Err("with all three wires out and back the circuit is another".into());
    }
    // What nobody asked to change is as it was written, comments too.
    if let Some(lost) = example.lines().filter(|line| line.trim_start().starts_with('#')).find(|line| !again.contains(line)) {
        return Err(format!("this comment is gone: {lost}").into());
    }
    if bench.tests(&again)? != bench.tests(&example)? {
        return Err("with its wires back the tests of the example say something else".into());
    }

    let named = bench.changed(&bare, "Board b20", "Servo SIG", false)?;
    if !named.contains("</Bench/Board/Pins/b20>") {
        return Err("a hole that is named should be taken, and no other".into());
    }
    bench.refused(&example, "Board i1", "Board a40", false, "Something is in")?;
    bench.refused(&example, "Board f5", "Board a40", false, "A part lies over")?;
    bench.refused(&example, "Servo SIG", "Pico GP14", false, "Something is in")?;
    bench.refused(&example, "Pico GP15", "Servo SIG", false, "joined already")?;
    bench.refused(&bare, "GND", "Servo SIG", false, "Say which")?;
    bench.refused(&bare, "Pico GP", "Servo SIG", false, "Say which")?;
    bench.refused(&bare, "Pico GP99", "Servo SIG", false, "Its pins are")?;
    bench.refused(&bare, "Arduino D9", "Servo SIG", false, "The parts are")?;
    bench.refused(&example, "WireBlue", "", true, "The wires are")?;
    bench.refused(&example, "Pico GP14", "Servo SIG", true, "No single wire")?;
    // Two holes of its strip lie outside of the Pico.
    let mut full = bare.clone();
    for hole in ["Board a50", "Board a51"] {
        full = bench.changed(&full, "Pico GP15", hole, false)?;
    }
    bench.refused(&full, "Pico GP15", "Servo SIG", false, "Every hole")?;
    writeln!(bench.out)?;

    // The servo with a supply of its own. What is meant is changed first, as an assistant writes it, and then the wires.
    let port = bench.tests(&example)?;
    bench.write_tests("On the port:", &port)?;
    let supply = "    def Xform \"Supply\" (\n        prepend references = @./electronics/supply-5v.usda@\n    )\n    {\n        double3 xformOp:translate = (120, 20, 0)\n        uniform token[] xformOpOrder = [\"xformOp:translate\"]\n    }\n\n    def Xform \"Servo\" (";
    let mut own = replaced(&example, "    def Xform \"Servo\" (", supply)?;
    own = replaced(&own, "                </Bench/Servo/Pins/VCC>,\n", "")?;
    own = replaced(&own, "                </Bench/Servo/Pins/GND>,\n", "                </Bench/Servo/Pins/GND>,\n                </Bench/Supply/Pins/MINUS>,\n")?;
    let servo = "        def Scope \"SERVO_5V\" (\n            prepend apiSchemas = [\"TauElecNetAPI\"]\n        )\n        {\n            uniform token tau:elec:net:role = \"power\"\n            rel tau:elec:net:pins = [</Bench/Supply/Pins/PLUS>, </Bench/Servo/Pins/VCC>]\n        }\n\n        def Scope \"SERVO_SIG\" (";
    own = replaced(&own, "        def Scope \"SERVO_SIG\" (", servo)?;
    own = bench.changed(&own, "Pico VBUS", "Servo VCC", true)?;
    own = bench.changed(&own, "Supply PLUS", "Servo VCC", false)?;
    own = bench.changed(&own, "Supply MINUS", "Pico GND", false)?;
    let now = bench.circuit(&own)?;
    let tests = bench.tests(&own)?;
    bench.write_tests("On a supply of its own:", &tests)?;
    if !passes(&now) {
        return Err(format!("on a supply of its own every rule should pass: {now:?}").into());
    }
    let failed = |tests: &BTreeMap<String, (TestState, String)>| tests.values().filter(|(state, _)| *state != TestState::Passed).count();
    if failed(&port) != 2 || failed(&tests) != 0 {
        return Err("on the port the servo's volts and the port's amperes should fail, and on a supply of its own nothing".into());
    }

    // Which of the two minuses the net names first makes no difference.
    let turned = replaced(&own, "                </Bench/Supply/Pins/MINUS>,\n", "")?;
    let turned = replaced(&turned, "                </Bench/Host/Pins/GND>,\n", "                </Bench/Supply/Pins/MINUS>,\n                </Bench/Host/Pins/GND>,\n")?;
    if !passes(&bench.circuit(&turned)?) {
        return Err("with the supply's minus first in its net the rules say something else".into());
    }

    // A start file in a folder, and one that has the whole bench from another file.
    let mut files = bench.files.clone();
    files.push(ProjectFile { path: "desk/bench.usda".into(), bytes: Some(bare.replace("@./", "@../").into_bytes()) });
    let below = connect_pins(files.clone(), "desk/bench.usda".into(), "Pico GP15".into(), "Servo SIG".into(), false);
    if !below.text.is_some_and(|text| text.contains("def Xform \"WireSignal\" (\n        prepend references = @../electronics/jumper.usda@")) {
        return Err(format!("a wire in a folder: {}", below.said).into());
    }
    let room = format!("#usda 1.0\n(\n    metersPerUnit = 0.001\n    upAxis = \"Z\"\n)\n\ndef \"Desk\" (prepend references = @./{ENTRY}@) {{}}\n");
    files.push(ProjectFile { path: "room.usda".into(), bytes: Some(room.into_bytes()) });
    let there = connect_pins(files.clone(), "room.usda".into(), "Board a50".into(), "Board a55".into(), false);
    let gone = connect_pins(files, "room.usda".into(), "WireSignal".into(), String::new(), true);
    writeln!(bench.out, "IN A ROOM\n{}\n{}\n", indented(there.text.as_deref().unwrap_or(&there.said)), indented(&gone.said))?;
    if there.text.is_none() || gone.text.is_some() {
        return Err("a wire can be put over a circuit of another file, and one that is written there cannot be taken out here".into());
    }

    // What the assistant reads before it does any of this.
    for query in ["", "servo", "5 V", "breadboard", "supply-5v", "jumper", "resistor"] {
        writeln!(bench.out, "LOOK UP “{query}”\n{}\n", look_up_part(query.to_owned()).trim_end())?;
    }
    for file in fs::read_dir("../content/electronics")? {
        let file = format!("electronics/{}", file?.file_name().to_string_lossy());
        if !file.ends_with(".usda") {
            continue;
        }
        let told = look_up_part(file.clone());
        if !told.starts_with(&file) || !told.contains("references = @./electronics/") {
            return Err(format!("{file} is not told: {told}").into());
        }
    }
    let started = std::time::Instant::now();
    let pico = look_up_part("Pico".to_owned());
    eprintln!("Looked up in {:?}", started.elapsed());
    writeln!(bench.out, "LOOK UP “Pico”\n{}", pico.trim_end())?;
    Ok(())
}

fn run() -> Done<()> {
    let mut bench = Bench::new()?;
    let done = work(&mut bench);
    print!("{}", bench.out);
    done?;
    if std::env::args().any(|word| word == "--write") {
        fs::write(KEPT, bench.out)?;
    } else if fs::read_to_string(KEPT)? != bench.out {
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
