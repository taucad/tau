//! Tests every part of an example as the app does: builds it, makes the list, runs what is due and changes one part. Then only
//! what reads that part may run again.
//!
//! `cargo run --release --example tested -- ../content/examples [name]`

use std::collections::{BTreeMap, HashMap};
use std::path::Path;
use std::time::Instant;

use rev_zero_core::{bom_piece,
    AskedStudy, Build, Checklist, Design, DrawnPiece, Engine, ExportFormat, LimitSide, PartMesh, PartStanding, PartWay, ProjectFile, StudyBound, StudyCheck, StudyDesk, StudyFinding, StudyMet,
    SaidState, StudyOff, StudyOutcome, StudyPlacedPart, StudyRange, StudyUnit, TestPiece, TestRecord, TestState, Ways, checks_by_name, checks_from_usd, checks_over_model, checks_report, mesh_name, needed_tests, study_from_json, study_record, study_record_from_json, study_result, tested_parts,
};

type Error = Box<dyn std::error::Error>;

fn read(root: &Path, folder: &Path, out: &mut BTreeMap<String, Vec<u8>>) -> Result<(), Error> {
    for entry in std::fs::read_dir(folder)? {
        let path = entry?.path();
        if path.is_dir() {
            read(root, &path, out)?;
        } else {
            out.insert(path.strip_prefix(root)?.to_string_lossy().into_owned(), std::fs::read(&path)?);
        }
    }
    Ok(())
}

struct Bench {
    engine: Engine,
    entry: String,
    text: String,
    meshes: HashMap<u64, PartMesh>,
    record: TestRecord,
    /// Its parts are joined, and all the same it is asked which are in each other: many pairs to try the names on.
    is_strict: bool,
    ways: Ways,
}

impl Bench {
    fn build(&mut self) -> Result<Vec<DrawnPiece>, Error> {
        let Build { instances, .. } = self.engine.build(self.text.clone(), vec![], self.meshes.keys().copied().collect())?;
        for one in &instances {
            if let Some(mesh) = self.engine.take_mesh(one.mesh_key) {
                self.meshes.insert(one.mesh_key, mesh);
            }
        }
        let own = instances.into_iter().filter(|one| one.beside.is_none());
        own.map(|one| {
            let mesh = self.meshes.get(&one.mesh_key).ok_or("a mesh is missing")?.clone();
            Ok(DrawnPiece { piece: TestPiece { part: one.name, within: one.within, mesh: mesh_name(mesh.clone()), transform: one.transform, material: one.material, made: one.made }, mesh })
        })
        .collect()
    }

    fn list(&self, drawn: &[DrawnPiece]) -> Checklist {
        let pieces: Vec<TestPiece> = drawn.iter().map(|one| one.piece.clone()).collect();
        let mut parts: Vec<String> = Vec::new();
        for name in pieces.iter().filter_map(|piece| piece.part.clone()) {
            if !parts.contains(&name) {
                parts.push(name);
            }
        }
        self.record.checklist(parts, needed_tests(&pieces, self.entry.ends_with(".usda") || self.is_strict, &self.ways, &[], &[]))
    }

    /// Runs what is due, and says which.
    fn work(&self, drawn: &[DrawnPiece]) -> Result<Vec<String>, Error> {
        let pieces: Vec<TestPiece> = drawn.iter().map(|one| one.piece.clone()).collect();
        let mut run: Vec<String> = Vec::new();
        for one in self.list(drawn).parts.iter().flat_map(|part| &part.tests).filter(|one| one.is_due) {
            if run.contains(&one.test.id) {
                continue;
            }
            let looks = tested_parts(&one.test, &pieces);
            let handed: Vec<DrawnPiece> = drawn.iter().filter(|one| looks.contains(&one.piece.part)).cloned().collect();
            self.record.run_rule(&one.test, &handed, &[], 1)?;
            run.push(one.test.id.clone());
        }
        Ok(run)
    }
}

/// The whole project is made in one way, as far as materials and names allow.
fn all_by(design: Design) -> Ways {
    Ways { design, picked: HashMap::new() }
}

fn main() -> Result<(), Error> {
    let mut arguments = std::env::args().skip(1);
    let root = arguments.next().ok_or("name the folder of the examples")?;
    let only = arguments.next();
    let kept = std::env::temp_dir().join(format!("rev0-tested-{}", std::process::id()));
    let entries = [("gearbox", "gearbox.usda"), ("phone-stand", "phone-stand.usda"), ("quadcopter", "main.scad"), ("heat-exchanger", "heat-exchanger.usda")];
    // Exact shapes are only there with their kernel, which CI builds elsewhere.
    let exact = [("chicken-coop", "chicken-coop.usda")].into_iter().filter(|_| cfg!(feature = "replicad"));
    for (name, entry) in entries.into_iter().chain(exact).filter(|(name, _)| only.as_deref().is_none_or(|only| only == *name)) {
        let folder = Path::new(&root).join(name);
        let mut files = BTreeMap::new();
        read(&folder, &folder, &mut files)?;
        let text = String::from_utf8(files.get(entry).ok_or("the entry file is missing")?.clone())?;
        let mut bench = Bench {
            engine: Engine::new(256 << 20, None),
            entry: entry.to_owned(),
            text,
            meshes: HashMap::new(),
            record: TestRecord::new(kept.join(name).to_string_lossy().into_owned())?,
            is_strict: name == "quadcopter",
            ways: all_by(Design::Printing),
        };
        bench.engine.set_entry(bench.entry.clone());
        bench.engine.set_files(files.iter().map(|(path, bytes)| ProjectFile { path: path.clone(), bytes: Some(bytes.clone()) }).collect());
        let drawn = bench.build()?;
        let started = Instant::now();
        let first = bench.work(&drawn)?;
        let took = started.elapsed();
        let list = bench.list(&drawn);
        println!("{name}: {} parts, {} tests run in {took:?}, {:?}", list.parts.len(), first.len(), list.standing);
        let open = list.parts.iter().flat_map(|part| &part.tests).filter(|one| one.state != TestState::Passed);
        for one in open.take(4) {
            println!("  {:?} {}: {}", one.state, one.test.id, one.result.as_ref().map_or("", |result| &result.words));
        }
        assert!(bench.work(&drawn)?.is_empty(), "something runs twice");

        // For somebody else: the model as USDZ, and over it a layer that says how each part stands.
        let model = bench.engine.export(bench.text.clone(), vec![], ExportFormat::Usdz)?;
        let is_script = !bench.entry.ends_with(".usda");
        let report = if is_script { checks_by_name(checks_report(&list)) } else { checks_report(&list) };
        let layer = checks_over_model(report.clone(), "model.usdz", &model)?;
        assert_eq!(checks_from_usd(layer)?, report, "a check is lost on the way out");
        println!("  exported with {} checks", report.tests.len());

        // Copies of a part stand in one group, and there no two tests may read the same.
        let mut titles: Vec<&str> = list.parts.iter().flat_map(|part| &part.tests).filter(|one| one.test.id.starts_with("clear/")).map(|one| one.test.title.as_str()).filter(|title| !title.starts_with("It ")).collect();
        println!("  copies: {:?}", titles.iter().take(3).collect::<Vec<_>>());
        titles.sort_unstable();
        assert!(titles.windows(2).all(|two| two[0] != two[1]), "two copies cannot be told apart");

        // With another way picked for every part, whatever it is of, only the question about that way is new.
        for (way, rule) in [(PartWay::Printing, "prints/"), (PartWay::Resin, "resin/"), (PartWay::Machining, "cut/"), (PartWay::Woodworking, "wood/")] {
            bench.ways.picked = drawn.iter().map(|one| (bom_piece(one.piece.part.clone(), one.piece.within.clone()), way)).collect();
            let started = Instant::now();
            let run = bench.work(&drawn)?;
            println!("  {way:?}: {} tests run in {:?}", run.len(), started.elapsed());
            assert!((!run.is_empty() || way == PartWay::Printing) && run.iter().all(|id| id.starts_with(rule)), "{run:?}");
            let list = bench.list(&drawn);
            for one in list.parts.iter().flat_map(|part| &part.tests).filter(|one| one.test.id.starts_with(rule)).take(3) {
                println!("    {:?} {}: {}", one.state, one.test.id, one.result.as_ref().map_or("", |result| &result.words));
            }
        }
        bench.ways = all_by(Design::Printing);
        assert!(bench.work(&drawn)?.is_empty(), "the first design runs something again");

        // A part that the person has made in another way is asked about that one alone, and one that is bought about none. What
        // was found for the design is there when the pick goes.
        let made = |list: &Checklist, part: &str| -> Vec<String> {
            let own = list.parts.iter().filter(|one| one.part.as_deref() == Some(part)).flat_map(|one| &one.tests);
            own.map(|one| one.test.id.split('/').next().unwrap_or_default().to_owned()).filter(|rule| ["prints", "resin", "cut", "flat", "wood"].contains(&&**rule)).collect()
        };
        let one = bench.list(&drawn).parts.iter().filter_map(|part| part.part.clone()).find(|part| made(&bench.list(&drawn), part) == ["prints"]);
        if let Some(one) = one {
            for (way, asked) in [(PartWay::Machining, vec!["cut"]), (PartWay::SheetMetal, vec!["flat"]), (PartWay::Woodworking, vec!["wood"]), (PartWay::Bought, vec![])] {
                bench.ways.picked = HashMap::from([(bom_piece(Some(one.clone()), None), way)]);
                let list = bench.list(&drawn);
                assert_eq!(made(&list, &one), asked, "{one} by {way:?}");
                assert!(bench.work(&drawn)?.iter().all(|id| id.starts_with("cut/")), "a pick runs something else again");
            }
            println!("  {one}: asked about its own way");
            bench.ways = all_by(Design::Printing);
            assert!(bench.work(&drawn)?.is_empty(), "a pick that went runs something again");
        } else {
            println!("  nothing of it is printed");
        }

        // Carried across the room, which no test reads.
        let mut away = drawn.clone();
        for one in &mut away {
            one.piece.transform.iter_mut().skip(12).zip([250.0, -125.0, 64.0]).for_each(|(at, by)| *at += by);
        }
        let again = bench.work(&away)?;
        println!("  all of it moved: {} of {} run again", again.len(), first.len());
        // Only the noise of a place can do that, and only between parts.
        assert!(again.len() * 20 <= first.len() && again.iter().all(|id| id.starts_with("clear/")), "{again:?}");

        // Handed another model than its name is of, such as after a change in between, a test keeps nothing.
        let list = bench.list(&drawn);
        let parts_of = |one: &DrawnPiece| one.piece.part.clone();
        for one in list.parts.iter().flat_map(|part| &part.tests).filter(|one| one.test.now.is_some()).take(12) {
            let mut other = drawn.clone();
            let own = other.iter_mut().find(|piece| parts_of(piece) == one.test.part).ok_or("a test of no part")?;
            own.mesh.vertices[0] ^= 1;
            assert!(bench.record.run_rule(&one.test, &other, &[], 1).is_err(), "{} took a mesh that is not named", one.test.id);
            let own = other.iter_mut().find(|piece| parts_of(piece) == one.test.part).ok_or("a test of no part")?;
            own.piece.mesh = mesh_name(own.mesh.clone());
            assert!(bench.record.run_rule(&one.test, &other, &[], 1).is_err(), "{} kept a result of another part", one.test.id);
        }

        // The first part alone moves up a hair: its shape was tested, so only what is about its neighbours can run.
        let mut lifted = drawn.clone();
        let moved = lifted.first().ok_or("nothing is drawn")?.piece.part.clone();
        lifted.iter_mut().filter(|one| one.piece.part == moved).for_each(|one| one.piece.transform[14] += 0.02);
        let again = bench.work(&lifted)?;
        println!("  one part moved: {} of {} run again", again.len(), first.len());
        assert!(again.iter().all(|id| id.starts_with("clear/")), "{again:?}");
        assert!(bench.work(&drawn)?.is_empty(), "an undo runs something");
    }
    // A limit that changed is put beside the numbers that are there.
    let record = TestRecord::new(kept.join("studies").to_string_lossy().into_owned())?;
    let mut study = study_from_json(include_str!("study-files/heat-sink.json").to_owned())?;
    let what = study.expect.first().ok_or("the study has no limit")?.what.clone();
    study.expect.retain(|limit| limit.bound == StudyBound::Below);
    let asked = |study: &rev_zero_core::Study| needed_tests(&[], false, &all_by(Design::Realistic), &[AskedStudy { file: "studies/heat-sink.json".into(), study: study.clone(), reads: Some(vec![7; 16]) }], &[]);
    study.of = None;
    let found = StudyFinding { name: what, mix: None, value: 60.0, unit: StudyUnit::Celsius, off: StudyOff { solver: Some(0.01), grid: Some(0.04) }, range: None, sure: Some(StudyRange { lowest: 57.0, highest: 63.0 }), at: None, limit: None };
    let check = StudyCheck { imbalance: 0.0, residual: 0.0, off: None, steps: 1 };
    let outcome = StudyOutcome { study: 1, findings: vec![found], longest: 1.0, fields: vec![], check, found: vec![], assumed: vec![] };
    record.keep("studies/heat-sink.json", vec![7; 16], study_result(&outcome, 1, 900))?;
    for (value, state) in [(70.0, TestState::Passed), (61.0, TestState::Unclear), (50.0, TestState::Failed)] {
        study.expect[0].value = value;
        let list = record.checklist(vec![], asked(&study));
        let one = &list.parts[0].tests[0];
        assert!(one.state == state && !one.is_due_when_asked && one.test.limits[0].side == LimitSide::Below, "{:?} for {value}", one.state);
    }
    study.expect.clear();
    let list = record.checklist(vec![], asked(&study));
    assert!(list.questions.len() == 1 && list.questions[0].state == TestState::Unclear && list.standing == PartStanding::Open);
    answered(&kept)?;
    std::fs::remove_dir_all(&kept)?;
    Ok(())
}

/// Studies whose engines know how sure an answer is in ways of their own. The list has to come to the engine's verdict, and to
/// that of another limit without asking the engine again.
fn answered(kept: &Path) -> Result<(), Error> {
    let desk = StudyDesk::new(400_000_000);
    let mut engine = Engine::new(64 << 20, None);
    let studies = [
        ("warp", "cube([60, 12, 6]);", r#"{ "name": "Warps", "kind": "printing", "expect": { "warp": { "below": 50 } }, "grid": 1 }"#),
        ("bend", "cube([60, 12, 6]);", r#"{ "name": "Bends", "kind": "strength", "held": [{ "how": "fixed", "on": { "side": "left" } }], "loads": { "hand": { "what": "push", "on": { "side": "right" }, "amount": [0, 0, -5] } }, "expect": { "bend": { "below": 50 } }, "accuracy": 0.2, "grid": 1 }"#),
    ];
    for (what, model, text) in studies {
        let build = engine.build(model.to_owned(), vec![], vec![])?;
        let one = build.instances.into_iter().next().ok_or("nothing is drawn")?;
        let mesh = engine.take_mesh(one.mesh_key).ok_or("a mesh is missing")?;
        let parts = vec![StudyPlacedPart { mesh, transform: one.transform, name: Some("Bar".into()), material: Some("pla".into()), circuits: vec![] }];
        let mut study = study_from_json(text.to_owned())?;
        let read = desk.reads(study.clone(), parts.clone()).ok_or("the study cannot be asked")?;
        let started = Instant::now();
        let outcome = desk.answer_of(study.clone(), parts.clone(), read.clone())?;
        let met = outcome.findings.iter().find(|one| one.name == what).and_then(|one| one.limit).ok_or("the limit was not looked at")?.met;
        assert_eq!(met, StudyMet::Yes, "{what}");
        let record = TestRecord::new(kept.join(what).to_string_lossy().into_owned())?;
        let file = format!("studies/{what}.json");
        record.keep(&file, read.clone(), study_result(&outcome, 1, 1))?;
        for (value, state) in [(50.0, TestState::Passed), (1e-9, TestState::Failed)] {
            study.expect[0].value = value;
            assert_eq!(desk.reads(study.clone(), parts.clone()), Some(read.clone()), "a limit is in the name");
            let list = record.checklist(vec![], needed_tests(&[], false, &all_by(Design::Realistic), &[AskedStudy { file: file.clone(), study: study.clone(), reads: Some(read.clone()) }], &[]));
            let one = &list.parts[0].tests[0];
            assert!(one.state == state, "{what} below {value}: {:?}", one.state);
            // What is shared of it: the same verdict, and all that the engine took for granted.
            let asked = AskedStudy { file: file.clone(), study: study.clone(), reads: Some(read.clone()) };
            let text = study_record(&asked, one.result.clone().ok_or("nothing was kept")?, Some("3f2a91c04b".into()))?;
            let shared = study_record_from_json(&text)?.result.tests.remove(0).said.ok_or("nothing is said")?;
            assert_eq!(shared.state == SaidState::Passed, state == TestState::Passed);
            let came = shared.result.ok_or("there is no result")?;
            assert!(!outcome.assumed.is_empty() && came.assumed == outcome.assumed && came.found == outcome.found && came.read == read);
            assert!(!text.to_lowercase().split(|sign: char| !sign.is_alphabetic()).any(|word| word == "safe"), "{text}");
        }
        println!("{what}: {} in {:?}, and the list says the same as the engine", study_result(&outcome, 1, 1).words, started.elapsed());
    }
    Ok(())
}
