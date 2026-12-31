//! Takes made-up checks from USD to JSON and back, and lays the checks of an assembly over its export, as USD composes them.
//!
//! `cargo run --example checks -- <folder of an assembly> <entry> [<folder to write to>]`
//!
//! `scripts/checks.py` opens what it writes with OpenUSD's own reader and rules.

use std::path::{Path, PathBuf};

use openusd::usd::Stage;
use openusd::vt::Value;
use rev_zero_core::*;

type Error = Box<dyn std::error::Error>;

const LISTS: usize = 400;

struct Chance(u64);

impl Chance {
    fn below(&mut self, end: usize) -> usize {
        self.0 ^= self.0 << 13;
        self.0 ^= self.0 >> 7;
        self.0 ^= self.0 << 17;
        (self.0 % end as u64) as usize
    }

    fn pick<'a>(&mut self, from: &[&'a str]) -> &'a str {
        from[self.below(from.len())]
    }

    fn number(&mut self) -> f64 {
        match self.below(6) {
            0 => 0.0,
            1 => 0.1 + 0.2,
            2 => -1.0 / 3.0,
            3 => f64::MIN_POSITIVE,
            4 => f64::MAX,
            _ => f64::from_bits((self.0 & 0x000f_ffff_ffff_ffff) | 0x4010_0000_0000_0000),
        }
    }
}

/// Texts that a file could trip over.
const TEXTS: &[&str] = &[
    "stress", "Holds a full shelf", "It “holds” 300 N", "a \"quote\" and a \\ slash", "'''\"\"\"", "@studies/x@", "</Bracket>", "ü µm² ≤ 3", "1", "#usda 1.0", "{ } [ ] ( )", "$x", "a\tb",
];
const IDS: &[&str] = &["closed", "holds shelf", "holds_shelf", "holds__shelf", "holds-shelf", "studies/shelf.json", "7 fits", "_", "ü", "a_2fb", "a/b", "A", "a"];
const PATHS: &[&str] = &["/Machine", "/Machine/Arm", "/Machine/Arm/Bolt_1", "/Machine/Base", "/Other"];
const NAMES: &[&str] = &["Arm", "the lid", "/not a path", "/Machine/", "ü"];

fn some(chance: &mut Chance, from: &[&str]) -> Vec<String> {
    from.iter().filter(|_| chance.below(3) > 0).map(|&text| text.to_owned()).collect()
}

fn sentences(chance: &mut Chance) -> Vec<String> {
    (0..chance.below(3)).map(|_| chance.pick(TEXTS).to_owned()).collect()
}

fn made_up(chance: &mut Chance) -> Checklist {
    // A model has paths for its parts, or names, or, if something went wrong, both.
    let parts = match chance.below(4) {
        0 => some(chance, NAMES),
        1 => [some(chance, PATHS), some(chance, NAMES)].concat(),
        _ => some(chance, PATHS),
    };
    let line = |chance: &mut Chance| chance.pick(&TEXTS[..TEXTS.len() - 1]).to_owned();
    let mut rows: Vec<TestedPart> = parts.into_iter().map(Some).chain([None]).map(row).collect();
    for id in some(chance, IDS) {
        let state = match chance.below(9) {
            0 => TestState::Passed,
            1 => TestState::Failed,
            2 => TestState::Unclear,
            3 => TestState::Outdated { was: StudyMet::Yes },
            4 => TestState::Outdated { was: StudyMet::No },
            5 => TestState::Outdated { was: StudyMet::TooClose },
            6 => TestState::NotRun,
            7 => TestState::Beyond,
            _ => TestState::SetAside,
        };
        let has = !matches!(state, TestState::NotRun | TestState::Beyond);
        let numbers = (0..chance.below(3)).map(|_| TestNumber {
            name: line(chance),
            value: chance.number(),
            unit: chance.pick(&["MPa", "", "W/(m²·K)"]).to_owned(),
            least: (chance.below(2) == 0).then(|| chance.number()),
            most: (chance.below(2) == 0).then(|| chance.number()),
            limit: match chance.below(3) {
                0 => None,
                1 => Some(TestLimit { side: LimitSide::Above, value: chance.number() }),
                _ => Some(TestLimit { side: LimitSide::Below, value: chance.number() }),
            },
        });
        let result = TestResult { met: StudyMet::Yes, numbers: numbers.collect(), words: chance.pick(TEXTS).to_owned(), when: chance.0 >> 12, took_milliseconds: chance.0 as u32, found: sentences(chance), assumed: sentences(chance) };
        let asks = match chance.below(3) {
            0 => TestAsks::Rule,
            1 => TestAsks::Claim { file: "checks/a wall.json".into() },
            _ => TestAsks::Study { file: "studies/shelf.usda".into() },
        };
        let at = chance.below(rows.len());
        // The whole also has the tests of parts that are gone.
        let part = rows[at].part.clone().or_else(|| (chance.below(3) == 0).then(|| "/Gone".to_owned()));
        let test = NeededTest { id, title: line(chance), part, asks, limits: vec![], asked: None, now: Some(vec![1]), cost: TestCost::Quick };
        let read = has.then(|| (0..=chance.below(16)).map(|_| chance.0 as u8).collect());
        let one = ListedTest { test, state, result: has.then_some(result), read, is_due: false, is_due_when_asked: false };
        // Copies of a part share its test.
        if one.test.part.is_some() && one.test.part == rows[at].part {
            for copy in rows.iter_mut().skip(at + 1).filter(|row| row.part.is_some()) {
                if chance.below(3) == 0 {
                    copy.tests.push(ListedTest { test: NeededTest { part: copy.part.clone(), ..one.test.clone() }, ..one.clone() });
                }
            }
        }
        rows[at].tests.push(one);
    }
    Checklist { parts: rows, questions: vec![], count: TestCount::default(), standing: PartStanding::Open }
}

fn row(part: Option<String>) -> TestedPart {
    TestedPart { part, tests: Vec::new(), count: TestCount::default(), standing: PartStanding::Open }
}

/// Both forms, each made from the other.
fn round(file: &ChecksFile) -> Result<(), Error> {
    let (usd, json) = (checks_to_usd(file.clone())?, checks_to_json(file.clone())?);
    assert_eq!(&checks_from_json(json.clone())?, file);
    assert_eq!(&checks_from_usd(usd.clone())?, file);
    assert_eq!(checks_to_json(checks_from_usd(usd.clone())?)?, json);
    assert_eq!(checks_to_usd(checks_from_json(json)?)?, usd);
    Ok(())
}

fn forms() -> Result<(), Error> {
    let mut chance = Chance(0x9e37_79b9_7f4a_7c15);
    let mut tests = 0;
    for _ in 0..LISTS {
        let list = made_up(&mut chance);
        let report = checks_report(&list);
        tests += report.tests.len();
        round(&report)?;
        // Each test stands in the file once, and leads to every copy that has it.
        for row in list.parts.iter().filter(|row| row.part.is_some()) {
            let own = report.tests.iter().filter(|test| test.of.iter().any(|part| Some(part) == row.part.as_ref()));
            assert_eq!(own.count(), row.tests.len());
        }
        let asked = checks_asked(&list);
        assert!(asked.tests.iter().all(|test| test.said.is_none() && test.asks != TestAsks::Rule));
        round(&asked)?;
    }
    println!("{LISTS} lists with {tests} tests went from USD to JSON and back without a change");
    Ok(())
}

/// Files that say too little or two things at once.
fn refusals() -> Result<(), Error> {
    let result = SaidResult { read: vec![0xab, 0xcd], words: "It holds.".into(), numbers: Vec::new(), when: 1, took_milliseconds: 1, found: vec![], assumed: vec![] };
    let said = Some(TestSaid { state: SaidState::Passed, result: Some(result) });
    let test = WrittenTest { id: "holds".into(), title: "Holds".into(), of: vec!["/A".into()], asks: TestAsks::Rule, said };
    let good = ChecksFile { parts: vec!["/A".into()], tests: vec![test] };
    round(&good)?;
    let bad = |how: fn(&mut ChecksFile)| {
        let mut file = good.clone();
        how(&mut file);
        assert!(checks_to_usd(file.clone()).is_err() && checks_to_json(file.clone()).is_err(), "{file:?} was written");
    };
    bad(|file| file.tests.push(file.tests[0].clone()));
    bad(|file| file.tests[0].of.push("/A".into()));
    bad(|file| file.parts.push("/A".into()));
    bad(|file| file.tests[0].id = String::new());
    bad(|file| file.tests[0].said.as_mut().unwrap().result = None);
    bad(|file| file.tests[0].said.as_mut().unwrap().state = SaidState::NotRun);
    bad(|file| file.tests[0].said.as_mut().unwrap().result.as_mut().unwrap().read.clear());
    bad(|file| file.tests[0].asks = TestAsks::Study { file: "../elsewhere.usda".into() });
    let mut taken = good.clone();
    taken.parts = vec!["/Checks/A".into()];
    assert!(checks_to_usd(taken).is_err(), "A part is where the checks go");

    let (usd, json) = (checks_to_usd(good.clone())?, checks_to_json(good)?);
    for (from, to) in [("\"passed\"", "\"fine\""), ("abcd", "abc"), ("\"rule\"", "\"study\""), ("def \"holds\"", "def \"holds_shelf\"")] {
        assert!(usd.contains(from), "{from} is not in {usd}");
        assert!(checks_from_usd(usd.replace(from, to)).is_err(), "{to} was read");
    }
    for (from, to) in [("\"passed\"", "\"fine\""), ("abcd", "abc"), ("\"checks\": 1", "\"checks\": 2"), ("\"took\"", "\"tock\"")] {
        assert!(json.contains(from), "{from} is not in {json}");
        assert!(checks_from_json(json.replace(from, to)).is_err(), "{to} was read");
    }
    println!("Files that say too little, or two things at once, are refused");
    Ok(())
}

/// The record that lies beside a shared study, for every study there is an example of and for made-up results.
fn records() -> Result<(), Error> {
    let mut chance = Chance(0x2545_f491_4f6c_dd1d);
    let (mut many, mut states) = (0, std::collections::HashSet::new());
    for entry in std::fs::read_dir(Path::new(env!("CARGO_MANIFEST_DIR")).join("examples/study-files"))? {
        let path = entry?.path();
        if path.extension().is_none_or(|kind| kind != "json") {
            continue;
        }
        let study = study_from_json(std::fs::read_to_string(&path)?)?;
        let file = format!("studies/{}", path.file_name().ok_or("no name")?.to_string_lossy());
        for round in 0..40 {
            let mut study = study.clone();
            if round % 4 == 0 {
                study.expect.clear();
            }
            let mut numbers: Vec<TestNumber> = Vec::new();
            for limit in &study.expect {
                let value = limit.value * [0.5, 1.0, 2.0][chance.below(3)];
                let name = study_title(&limit.what, None);
                if numbers.iter().all(|number| number.name != name) {
                    let sure = chance.below(4) > 0;
                    // The limit on it is an old one, which may not come through.
                    let old = Some(TestLimit { side: LimitSide::Below, value: 1e300 });
                    numbers.push(TestNumber { name, value, unit: "MPa".into(), least: sure.then_some(value - 0.1), most: sure.then_some(value + 0.1), limit: old });
                }
            }
            let (found, assumed) = (sentences(&mut chance), sentences(&mut chance));
            // What the result says of itself is not believed.
            let result = TestResult { met: StudyMet::Yes, words: chance.pick(TEXTS).into(), numbers, when: 1, took_milliseconds: 1, found, assumed };
            let version = (chance.below(2) == 0).then(|| "3f2a91c04b".to_owned());
            let asked = AskedStudy { file: file.clone(), study: study.clone(), reads: Some(vec![7; 16]) };
            let text = study_record(&asked, result.clone(), version.clone())?;
            let read = study_record_from_json(&text)?;
            assert_eq!((&read.version, read.result.tests.len()), (&version, 1));
            assert_eq!(study_to_json(read.study)?, study_to_json(study.clone())?);
            let said = read.result.tests[0].said.as_ref().ok_or("nothing is said")?;
            let came = said.result.as_ref().ok_or("there is no result")?;
            assert_eq!((&came.read, &came.found, &came.assumed), (&vec![7; 16], &result.found, &result.assumed));
            // As the list of tests has it, from the same study.
            let kept = std::env::temp_dir().join(format!("rev0-records-{}", std::process::id()));
            let record = TestRecord::new(kept.to_string_lossy().into_owned())?;
            let plain = TestResult { numbers: result.numbers.iter().map(|number| TestNumber { limit: None, ..number.clone() }).collect(), ..result };
            record.keep(&file, vec![7; 16], plain)?;
            let ways = Ways { design: Design::Realistic, picked: std::collections::HashMap::new() };
            let list = record.checklist(vec![], needed_tests(&[], false, &ways, &[AskedStudy { study: Study { of: None, ..study.clone() }, ..asked.clone() }], &[]));
            std::fs::remove_dir_all(&kept)?;
            if study.expect.is_empty() {
                assert_eq!(said.state, SaidState::Answered);
                assert!(came.numbers.iter().all(|number| number.limit.is_none()));
            } else {
                let one = &list.parts[0].tests[0];
                assert_eq!((said.state, one.state), match one.state {
                    TestState::Passed => (SaidState::Passed, TestState::Passed),
                    TestState::Failed => (SaidState::Failed, TestState::Failed),
                    _ => (SaidState::Unclear, TestState::Unclear),
                });
                let listed = one.result.as_ref().ok_or("nothing was kept")?;
                assert_eq!((&came.numbers, &came.found, &came.assumed), (&listed.numbers, &listed.found, &listed.assumed));
            }
            states.insert(format!("{:?}", said.state));
            many += 1;
            for (from, to) in [("\"record\": 1", "\"record\": 2"), ("\"note\"", "\"nota\""), ("\"study\": {", "\"studio\": {")] {
                assert!(text.contains(from), "{from} is not in {text}");
                assert!(study_record_from_json(&text.replacen(from, to, 1)).is_err(), "{to} was read");
            }
            // Nobody can say what it was worked out from.
            assert!(study_record(&AskedStudy { reads: None, ..asked }, result_of_nothing(), None).is_err());
        }
    }
    assert_eq!(states.len(), 4, "{states:?}");
    println!("{many} records of studies were read back as they were, and say what the list of tests says");
    Ok(())
}

fn result_of_nothing() -> TestResult {
    TestResult { met: StudyMet::Yes, words: String::new(), numbers: vec![], when: 1, took_milliseconds: 1, found: vec![], assumed: vec![] }
}

fn files(root: &Path, folder: &Path, out: &mut Vec<ProjectFile>) -> Result<(), Error> {
    for entry in std::fs::read_dir(folder)? {
        let path = entry?.path();
        if path.is_dir() {
            files(root, &path, out)?;
        } else {
            let name = path.strip_prefix(root)?.to_string_lossy().replace('\\', "/");
            out.push(ProjectFile { path: name, bytes: Some(std::fs::read(&path)?) });
        }
    }
    Ok(())
}

/// An assembly with a study that failed and one that nobody ran, exported with its checks beside it.
fn assembly(folder: &Path, entry: &str, out: &Path) -> Result<(), Error> {
    let mut all = Vec::new();
    files(folder, folder, &mut all)?;
    let engine = Engine::new(256 << 20, None);
    engine.set_entry(entry.to_owned());
    engine.set_files(all);
    let source = std::fs::read_to_string(folder.join(entry))?;
    let parts: Vec<String> = engine.weigh(source.clone(), Vec::new(), Ways { design: Design::Realistic, picked: std::collections::HashMap::new() })?.parts.into_iter().filter_map(|part| part.name).collect();
    let model = engine.export(source, Vec::new(), ExportFormat::Usdz)?;

    let kept = std::env::temp_dir().join(format!("rev0-checks-{}", std::process::id()));
    let record = TestRecord::new(kept.join("one").to_string_lossy().into_owned())?;
    let need = |id: &str, title: &str, part: &String, asks| NeededTest { id: id.into(), title: title.into(), part: Some(part.clone()), asks, limits: vec![], asked: None, now: Some(vec![0x5f, 0x1c]), cost: TestCost::Quick };
    let mut tests: Vec<NeededTest> = parts.iter().map(|part| need(&format!("closed {part}"), "Is closed", part, TestAsks::Rule)).collect();
    // Two parts are copies of each other, and share the test.
    if let [first, second, ..] = tests.as_mut_slice() {
        second.id.clone_from(&first.id);
    }
    // One part has nothing asked of it, which shows as well.
    tests.pop();
    tests.push(need("holds", "Holds 2 kg", &parts[0], TestAsks::Study { file: "studies/holds.usda".into() }));
    tests.push(need("wall", "Has walls of 2 mm", &parts[0], TestAsks::Claim { file: "checks/wall.json".into() }));
    let number = TestNumber { name: "stress".into(), value: 52.5, unit: "MPa".into(), least: Some(51.0), most: Some(54.0), limit: Some(TestLimit { side: LimitSide::Below, value: 40.0 }) };
    for test in tests.iter().filter(|test| test.id != "wall") {
        let failed = test.id == "holds";
        let met = if failed { StudyMet::No } else { StudyMet::Yes };
        let (words, numbers) = if failed { ("The most stress is 53 MPa, of 40 MPa allowed.", vec![number.clone()]) } else { ("It is closed.", Vec::new()) };
        record.keep(&test.id, vec![0x5f, 0x1c], TestResult { met, words: words.into(), numbers, when: 1_798_606_260, took_milliseconds: 5_200, found: vec![], assumed: vec![] })?;
    }
    let list = record.checklist(parts.clone(), tests.clone());
    assert_eq!(list.standing, PartStanding::Failing);
    let report = checks_report(&list);
    let layer = checks_over_model(report.clone(), "model.usdz", &model)?;
    assert_eq!(checks_from_usd(layer.clone())?, report);

    // What is asked for and is not in the model is not written over it.
    let mut lost = report.clone();
    lost.parts.push("/Nowhere".into());
    assert!(checks_over_model(lost, "model.usdz", &model).is_err());

    // Somebody writes into the file that all is well. The app reads it, and still has to run every test itself.
    let forged = checks_from_usd(layer.replace("\"failed\"", "\"passed\""))?;
    assert!(forged.tests.iter().filter_map(|test| test.said.as_ref()).all(|said| said.state != SaidState::Failed));
    let fresh = TestRecord::new(kept.join("other").to_string_lossy().into_owned())?.checklist(parts.clone(), tests);
    assert!(fresh.count.passed == 0 && fresh.standing == PartStanding::Open);
    std::fs::remove_dir_all(&kept)?;

    std::fs::create_dir_all(out.join("studies"))?;
    std::fs::create_dir_all(out.join("checks"))?;
    std::fs::write(out.join("model.usdz"), &model)?;
    std::fs::write(out.join("checks.usda"), &layer)?;
    std::fs::write(out.join("checks.json"), checks_to_json(report)?)?;
    let study = r#"{ "name": "Holds 2 kg", "kind": "strength", "held": [{ "how": "fixed", "on": { "side": "bottom" } }], "loads": { "weight": { "what": "push", "on": { "side": "top" }, "amount": [0, 0, -19.6] } }, "expect": { "stress": { "below": 40 } } }"#;
    std::fs::write(out.join("studies/holds.usda"), study_to_usd(study_from_json(study.into())?)?)?;
    std::fs::write(out.join("checks/wall.json"), "{}\n")?;

    // As another USD program has it: the model's own prims, and on each the way to its checks.
    let stage = Stage::builder().open(&out.join("checks.usda").to_string_lossy())?;
    assert!(stage.composition_errors().is_empty(), "{:?}", stage.composition_errors());
    for part in &parts {
        let prim = stage.prim(part.as_str())?;
        assert!(prim.type_name()?.is_some_and(|name| !name.is_empty()), "{part} is not the model's");
        let leads: Vec<String> = prim.relationship("tau:checks").targets()?.iter().map(ToString::to_string).collect();
        for path in &leads {
            assert!(stage.prim(path.as_str())?.attribute("tau:check:state").get::<Value>()?.is_some());
        }
        let own = list.parts.iter().find(|row| row.part.as_ref() == Some(part)).map_or(0, |row| row.tests.len());
        assert_eq!(leads.len(), own);
    }
    println!("{} parts of {entry} lead to their checks, and a file that says “passed” passes nothing", parts.len());
    Ok(())
}

fn main() -> Result<(), Error> {
    let arguments: Vec<String> = std::env::args().skip(1).collect();
    let [folder, entry, rest @ ..] = arguments.as_slice() else { return Err("name the folder of an assembly and its file".into()) };
    forms()?;
    refusals()?;
    records()?;
    let kept = std::env::temp_dir().join(format!("rev0-checks-out-{}", std::process::id()));
    assembly(Path::new(folder), entry, &rest.first().map_or_else(|| kept.clone(), PathBuf::from))?;
    if kept.exists() {
        std::fs::remove_dir_all(kept)?;
    }
    Ok(())
}
