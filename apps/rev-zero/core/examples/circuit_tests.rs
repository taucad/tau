//! The tests of the worked example, `content/examples/servo-on-a-pico`, in the project's checklist as the app makes it: the parts
//! are drawn, the list is made, what is due runs, and the example is edited.
//!
//! `cargo run --release --example circuit_tests` prints the list and which tests of the circuit run after each edit. It fails when
//! what is kept differs from what a new record finds, when an edit that is taken back runs anything, when the list does not come
//! back from USD as it was written, or when a line differs from `circuit_tests.txt`. `-- --write` writes that anew.

use std::collections::{BTreeSet, HashMap};
use std::fmt::Write as _;
use std::fs;
use std::path::{Path, PathBuf};
use std::process::ExitCode;

use rev_zero_core::{
    AskedStudy, Build, Checklist, Design, DrawnPiece, Engine, ExportFormat, LimitSide, ListedTest, PartMesh, ProjectFile, StudyDesk, StudyPlacedPart, TestAsks, TestPiece, TestRecord, TestState, Ways,
    checks_by_name, checks_from_usd, checks_over_model, checks_report, checks_to_usd, mesh_name, needed_tests, study_from_json, study_from_usd, study_result, study_to_json, study_to_usd, tested_parts,
};

type Done<T> = Result<T, Box<dyn std::error::Error>>;

const PROJECT: &str = "../content/examples/servo-on-a-pico";
const ENTRY: &str = "servo-on-a-pico.usda";
const LIBRARY: &str = "../content/electronics";
const KEPT: &str = "examples/circuit_tests.txt";

/// What a person does to the example, as words that are changed in its file.
const EDITS: [(&str, &[(&str, &str)]); 12] = [
    ("The orange wire goes to another hole of the same strip", &[("</Bench/Board/Pins/a20>", "</Bench/Board/Pins/b20>")]),
    ("The servo is moved on the table", &[("double3 xformOp:translate = (80, -20, 0)", "double3 xformOp:translate = (90, -30, 0)")]),
    ("The orange wire is taken out", &[("rel tau:elec:pin:seat = </Bench/Servo/Pins/SIG>", "")]),
    ("The red wire is taken out", &[("rel tau:elec:pin:seat = </Bench/Servo/Pins/VCC>", "")]),
    ("The brown wire is taken out", &[("rel tau:elec:pin:seat = </Bench/Servo/Pins/GND>", "")]),
    ("The capacitor is a larger one", &[("capacitance = 0.00047", "capacitance = 0.001")]),
    ("The port may give 1.5 A", &[(HOST, "@./electronics/usb-host.usda@\n    )\n    {\n        double tau:elec:source:current:max = 1.5\n")]),
    ("The servo is made for 4 V", &[(SERVO, "@./electronics/sg90.usda@\n    )\n    {\n        double tau:elec:rating:voltage:min = 4\n")]),
    ("The port gives 4.9 V at the least", &[(HOST, "@./electronics/usb-host.usda@\n    )\n    {\n        double tau:elec:source:voltage:min = 4.9\n")]),
    ("A resistor is plugged into empty rows", &[("    # The three jumpers:", RESISTOR)]),
    ("The orange wire is on the servo's red pin", &[("rel tau:elec:pin:seat = </Bench/Servo/Pins/SIG>", "rel tau:elec:pin:seat = </Bench/Board/Pins/i1>")]),
    ("A pin of the file has a name that nobody knows", &[("tau:elec:part:polarised", "tau:elec:part:polarized")]),
];
const HOST: &str = "@./electronics/usb-host.usda@\n    )\n    {\n";
const SERVO: &str = "@./electronics/sg90.usda@\n    )\n    {\n";
const RESISTOR: &str = "    def Xform \"R1\" (
        prepend apiSchemas = [\"TauElecPartAPI\"]
    )
    {
        uniform token tau:elec:part:kind = \"resistor\"
        double tau:elec:part:resistance = 1000

        def Scope \"Pins\"
        {
            def Xform \"A\" (
                prepend apiSchemas = [\"TauElecPinAPI\"]
            )
            {
                rel tau:elec:pin:seat = </Bench/Board/Pins/a40>
            }

            def Xform \"B\" (
                prepend apiSchemas = [\"TauElecPinAPI\"]
            )
            {
                rel tau:elec:pin:seat = </Bench/Board/Pins/a45>
            }
        }
    }

    # The three jumpers:";

struct Bench {
    engine: Engine,
    meshes: HashMap<u64, PartMesh>,
    desk: StudyDesk,
    studies: Vec<(String, String)>,
    ways: Ways,
}

/// The model as it is after an edit.
struct Drawn {
    pieces: Vec<DrawnPiece>,
    circuits: Vec<String>,
}

impl Bench {
    fn draw(&mut self, text: &str) -> Done<Drawn> {
        let Build { instances, circuits, .. } = self.engine.build(text.to_owned(), vec![], self.meshes.keys().copied().collect())?;
        for one in &instances {
            if let Some(mesh) = self.engine.take_mesh(one.mesh_key) {
                self.meshes.insert(one.mesh_key, mesh);
            }
        }
        let piece = |one: rev_zero_core::Instance| -> Done<DrawnPiece> {
            let mesh = self.meshes.get(&one.mesh_key).ok_or("a mesh is missing")?.clone();
            Ok(DrawnPiece { piece: TestPiece { part: one.name, within: one.within, mesh: mesh_name(mesh.clone()), transform: one.transform, material: one.material, made: one.made }, mesh })
        };
        Ok(Drawn { pieces: instances.into_iter().filter(|one| one.beside.is_none()).map(piece).collect::<Done<_>>()?, circuits })
    }

    fn placed(drawn: &Drawn) -> Vec<StudyPlacedPart> {
        let mut circuits = drawn.circuits.clone();
        let of = |one: &DrawnPiece| StudyPlacedPart { mesh: one.mesh.clone(), transform: one.piece.transform.clone(), name: one.piece.part.clone(), material: one.piece.material.clone(), circuits: std::mem::take(&mut circuits) };
        drawn.pieces.iter().map(of).collect()
    }

    fn list(&self, record: &TestRecord, drawn: &Drawn) -> Done<Checklist> {
        let pieces: Vec<TestPiece> = drawn.pieces.iter().map(|one| one.piece.clone()).collect();
        let mut parts: Vec<String> = Vec::new();
        for name in pieces.iter().filter_map(|piece| piece.part.clone()) {
            if !parts.contains(&name) {
                parts.push(name);
            }
        }
        let asked = |(file, text): &(String, String)| -> Done<AskedStudy> {
            let study = study_from_json(text.clone())?;
            Ok(AskedStudy { file: file.clone(), reads: self.desk.reads(study.clone(), Self::placed(drawn)), study })
        };
        let asked = self.studies.iter().map(asked).collect::<Done<Vec<_>>>()?;
        Ok(record.checklist(parts, needed_tests(&pieces, true, &self.ways, &asked, &drawn.circuits)))
    }

    /// Runs what is due when somebody asks, and says which of it is of the circuit.
    fn work(&self, record: &TestRecord, drawn: &Drawn) -> Done<BTreeSet<String>> {
        let pieces: Vec<TestPiece> = drawn.pieces.iter().map(|one| one.piece.clone()).collect();
        let (mut once, mut run) = (BTreeSet::new(), BTreeSet::new());
        for one in all(&self.list(record, drawn)?).into_iter().filter(|one| one.is_due_when_asked) {
            if !once.insert(one.test.id.clone()) {
                continue;
            }
            if let TestAsks::Study { file } = &one.test.asks {
                let (_, text) = self.studies.iter().find(|(own, _)| own == file).ok_or("a study is gone")?;
                let read = one.test.now.clone().ok_or("it cannot run")?;
                let outcome = self.desk.answer_of(study_from_json(text.clone())?, Self::placed(drawn), read.clone())?;
                record.keep(&one.test.id, read, study_result(&outcome, 1, 0))?;
            } else {
                let looks = tested_parts(&one.test, &pieces);
                let handed: Vec<DrawnPiece> = drawn.pieces.iter().filter(|one| looks.contains(&one.piece.part)).cloned().collect();
                record.run_rule(&one.test, &handed, &drawn.circuits, 1)?;
            }
            if is_of_circuit(&one) {
                run.insert(one.test.title);
            }
        }
        Ok(run)
    }
}

fn all(list: &Checklist) -> Vec<ListedTest> {
    list.parts.iter().flat_map(|part| part.tests.clone()).chain(list.questions.clone()).collect()
}

/// The app's own tests of a shape, that it is closed and the like, are not counted here.
fn is_of_circuit(one: &ListedTest) -> bool {
    !["closed", "one-piece", "clear", "prints", "resin", "cut", "flat"].contains(&one.test.id.split('/').next().unwrap_or_default())
}

/// Each test of the circuit once, with the parts whose list it is in.
fn of_circuit(list: &Checklist) -> Vec<(ListedTest, Vec<String>)> {
    let mut rows: Vec<(ListedTest, Vec<String>)> = Vec::new();
    for one in all(list).into_iter().filter(is_of_circuit) {
        let part = one.test.part.clone().unwrap_or_else(|| "the whole".into());
        match rows.iter_mut().find(|(known, _)| known.test.id == one.test.id) {
            Some((_, parts)) => parts.push(part),
            None => rows.push((one, vec![part])),
        }
    }
    rows
}

fn sign(state: TestState) -> &'static str {
    match state {
        TestState::Passed => "Passed",
        TestState::Failed => "Failed",
        TestState::Unclear => "Not clear",
        TestState::Outdated { .. } => "Out of date",
        TestState::NotRun => "Not run",
        TestState::Beyond => "Nobody can say",
        TestState::SetAside => "Set aside",
    }
}

fn write_list(out: &mut String, list: &Checklist) -> Done<()> {
    let rows = of_circuit(list);
    for (one, parts) in &rows {
        writeln!(out, "  {}: {} [{}]", sign(one.state), one.test.title, parts.join(", "))?;
        let result = one.result.as_ref();
        for text in result.into_iter().flat_map(|result| [&result.words].into_iter().chain(&result.found).chain(&result.assumed)) {
            writeln!(out, "    {text}")?;
        }
        for number in result.into_iter().flat_map(|result| &result.numbers) {
            let limit = number.limit.as_ref().map_or(String::new(), |limit| format!(", {} {}", if limit.side == LimitSide::Above { "at least" } else { "at most" }, limit.value));
            writeln!(out, "    {}: {:.4} {}{limit}", number.name, number.value, number.unit)?;
        }
    }
    let count = |state: TestState| rows.iter().filter(|(one, _)| one.state == state).count();
    let (passed, failed) = (count(TestState::Passed), count(TestState::Failed));
    writeln!(out, "  {} tests of the circuit: {passed} passed, {failed} failed, {} neither.\n", rows.len(), rows.len() - passed - failed)?;
    Ok(())
}

/// A list that a new record makes of the model has to say the same.
fn compare(bench: &Bench, kept: &Path, record: &TestRecord, drawn: &Drawn, at: &str) -> Done<Checklist> {
    let list = bench.list(record, drawn)?;
    let new = TestRecord::new(kept.to_string_lossy().into_owned())?;
    bench.work(&new, drawn)?;
    let plain = |list: &Checklist| -> Vec<ListedTest> {
        let mut all = all(list);
        for one in &mut all {
            // Of a question that has no answer now, an older one is kept, and a new record has none.
            if one.test.now.is_none() {
                (one.result, one.read) = (None, None);
            }
            one.result.iter_mut().for_each(|result| result.took_milliseconds = 0);
        }
        all
    };
    let (had, found) = (plain(&list), plain(&bench.list(&new, drawn)?));
    fs::remove_dir_all(kept)?;
    if let Some((had, found)) = had.iter().zip(&found).find(|(had, found)| had != found) {
        return Err(format!("{at}: what is kept is not what a new run finds\n{had:#?}\n{found:#?}").into());
    }
    if let Some(open) = had.iter().find(|one| one.is_due_when_asked) {
        return Err(format!("{at}: {} is still due", open.test.title).into());
    }
    Ok(list)
}

fn files() -> Done<Vec<ProjectFile>> {
    let mut files = Vec::new();
    for (folder, before) in [(PROJECT, ""), (LIBRARY, "electronics/")] {
        for file in fs::read_dir(folder)? {
            let path = file?.path();
            if path.is_file() {
                files.push(ProjectFile { path: format!("{before}{}", path.file_name().ok_or("no name")?.to_string_lossy()), bytes: Some(fs::read(&path)?) });
            }
        }
    }
    Ok(files)
}

fn written() -> Done<String> {
    let folder: PathBuf = std::env::temp_dir().join(format!("rev0-circuit-tests-{}", std::process::id()));
    let mut studies = Vec::new();
    let asked = Path::new(PROJECT).join("studies");
    if asked.is_dir() {
        for file in fs::read_dir(asked)? {
            let path = file?.path();
            let text = fs::read_to_string(&path)?;
            let study = study_from_json(text.clone())?;
            if study_from_usd(study_to_usd(study.clone())?)? != study || study_from_json(study_to_json(study.clone())?)? != study {
                return Err(format!("{} does not come back as it was written", path.display()).into());
            }
            studies.push((format!("studies/{}", path.file_name().ok_or("no name")?.to_string_lossy()), text));
        }
    }
    let engine = Engine::new(256 << 20, None);
    engine.set_entry(ENTRY.to_owned());
    engine.set_files(files()?);
    let mut bench = Bench { engine, meshes: HashMap::new(), desk: StudyDesk::new(64 << 20), studies, ways: Ways { design: Design::Realistic, picked: HashMap::new() } };
    let text = fs::read_to_string(Path::new(PROJECT).join(ENTRY))?;
    let record = TestRecord::new(folder.join("kept").to_string_lossy().into_owned())?;
    let new = folder.join("new");

    let mut out = String::from("The circuit of servo-on-a-pico in the project's checklist\n\n");
    let first = bench.draw(&text)?;
    bench.work(&record, &first)?;
    let list = compare(&bench, &new, &record, &first, "as it comes")?;
    write_list(&mut out, &list)?;

    // Beside the model and by itself the list is USD, as every other.
    let report = checks_by_name(checks_report(&list));
    if checks_from_usd(checks_to_usd(report.clone())?)? != report {
        return Err("the list does not come back from USD as it was written".into());
    }
    let over = checks_over_model(checks_report(&list), "model.usdz", &bench.engine.export(text.clone(), vec![], ExportFormat::Usdz)?)?;
    if let Some((lost, _)) = of_circuit(&list).iter().find(|(one, _)| !over.contains(&one.test.title)) {
        return Err(format!("over the model, {} is not there", lost.test.title).into());
    }
    writeln!(out, "In USD the list is the same when it is read again, and over the model it has each of these tests.\n")?;

    writeln!(out, "What runs again after an edit")?;
    for (what, changes) in EDITS {
        let mut edited = text.clone();
        for (from, to) in changes {
            if edited.matches(from).count() != 1 {
                return Err(format!("{ENTRY} should have “{from}” once").into());
            }
            edited = edited.replace(from, to);
        }
        let drawn = bench.draw(&edited)?;
        let run = bench.work(&record, &drawn)?;
        writeln!(out, "\n{what}: {}", if run.is_empty() { "nothing runs".into() } else { format!("{} run", run.len()) })?;
        run.iter().try_for_each(|title| writeln!(out, "  - {title}"))?;
        let now = compare(&bench, &new, &record, &drawn, what)?;
        let before: HashMap<String, (ListedTest, Vec<String>)> = of_circuit(&list).into_iter().map(|one| (one.0.test.id.clone(), one)).collect();
        for (one, _) in of_circuit(&now) {
            let was = before.get(&one.test.id).map(|(was, _)| was.state);
            if was != Some(one.state) {
                let words = one.result.as_ref().map_or("", |result| result.words.as_str());
                writeln!(out, "  Now {}: {}. {words}", sign(one.state).to_lowercase(), one.test.title)?;
            }
        }
        let back = bench.draw(&text)?;
        let again = bench.work(&record, &back)?;
        if !again.is_empty() {
            return Err(format!("{what}: taking it back runs {again:?}").into());
        }
    }
    writeln!(out, "\nTaken back, each of them runs nothing.")?;
    fs::remove_dir_all(&folder)?;
    Ok(out)
}

fn main() -> ExitCode {
    let out = match written() {
        Ok(out) => out,
        Err(problem) => {
            eprintln!("{problem}");
            return ExitCode::FAILURE;
        }
    };
    print!("{out}");
    if std::env::args().any(|word| word == "--write") {
        return fs::write(KEPT, out).map_or(ExitCode::FAILURE, |()| ExitCode::SUCCESS);
    }
    if fs::read_to_string(KEPT).is_ok_and(|kept| kept == out) {
        ExitCode::SUCCESS
    } else {
        eprintln!("It differs from {KEPT}. If that is right, write it anew with -- --write.");
        ExitCode::FAILURE
    }
}
