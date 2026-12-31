//! Changes a made-up machine at random and tests it as the app does, and compares each list with one that is worked out from
//! nothing. Counts the runs: no question may be worked out twice, a change may make due only what reads it, and closing the
//! project may lose nothing.
//!
//! `cargo run --example checklist`

use std::collections::{HashMap, HashSet};
use std::path::PathBuf;

use rev_zero_core::{LimitSide, NeededTest, PartStanding, StudyMet, TestAsker, TestAsks, TestCost, TestLimit, TestNumber, TestRecord, TestResult, TestState};

const PARTS: usize = 12;
const STEPS: usize = 400;

/// Every part has a shape, a material and a place, all small numbers.
#[derive(Clone, PartialEq)]
struct Machine {
    shape: [u8; PARTS],
    stuff: [u8; PARTS],
    place: [i8; PARTS],
}

struct Chance(u64);

impl Chance {
    fn below(&mut self, end: usize) -> usize {
        self.0 ^= self.0 << 13;
        self.0 ^= self.0 >> 7;
        self.0 ^= self.0 << 17;
        (self.0 % end as u64) as usize
    }
}

fn part(at: usize) -> String {
    format!("/Machine/Part{at}")
}

/// What a machine needs, and what each test reads. The first number says how it is worked out.
fn needed(m: &Machine) -> Vec<NeededTest> {
    let mut tests = Vec::new();
    let mut add = |id: String, part: Option<String>, now: Vec<u8>, cost| tests.push(NeededTest { title: id.clone(), id, part, asks: TestAsks::Claim { file: String::new() }, limits: vec![], asked: None, now: Some(now), cost });
    for at in 0..PARTS {
        add(format!("closed {at}"), Some(part(at)), vec![1, m.shape[at]], TestCost::Quick);
        add(format!("holds {at}"), Some(part(at)), vec![2, m.shape[at], m.stuff[at]], TestCost::Heavy);
        for other in at + 1..PARTS {
            // How one lies to the other, and only of those that are near.
            let apart = m.place[other] - m.place[at];
            if apart.abs() <= 1 {
                add(format!("fit {at} {other}"), Some(part(at)), vec![3, m.shape[at], m.shape[other], apart as u8], TestCost::Quick);
            }
        }
    }
    add("weight".into(), None, [4].iter().chain(&m.shape).chain(&m.stuff).copied().collect(), TestCost::Quick);
    tests
}

/// A made-up solver. It sees what the test reads, and nothing else.
fn run(test: &NeededTest) -> StudyMet {
    let sum = test.now.iter().flatten().copied().fold(7_u32, |sum, byte| sum.wrapping_mul(31).wrapping_add(u32::from(byte)));
    match sum % 11 {
        0 => StudyMet::No,
        1 => StudyMet::TooClose,
        _ => StudyMet::Yes,
    }
}

fn found(test: &NeededTest) -> TestResult {
    let limit = TestLimit { side: LimitSide::Below, value: 40.0 };
    let number = TestNumber { name: "stress".into(), value: 12.5, unit: "MPa".into(), least: Some(12.0), most: None, limit: Some(limit) };
    TestResult { met: run(test), words: format!("{:?}", test.now), numbers: vec![number], when: 1, took_milliseconds: 5, found: vec![], assumed: vec![] }
}

fn main() -> Result<(), Box<dyn std::error::Error>> {
    let folder: PathBuf = std::env::temp_dir().join(format!("rev0-checklist-{}", std::process::id()));
    let place = || folder.to_string_lossy().into_owned();
    let names: Vec<String> = (0..PARTS).map(part).collect();
    let mut chance = Chance(0x9e37_79b9_7f4a_7c15);
    let mut machine = Machine { shape: [0; PARTS], stuff: [0; PARTS], place: std::array::from_fn(|at| 2 * at as i8) };
    let mut record = TestRecord::new(place())?;
    let mut done: HashSet<Vec<u8>> = HashSet::new();
    let mut earlier: Vec<Machine> = Vec::new();
    let (mut runs, mut asked) = (0, 0);

    for step in 0..STEPS {
        // Nothing is tested before the first change.
        let tested = earlier.last().map(needed).unwrap_or_default();
        let before: HashMap<String, Option<Vec<u8>>> = tested.into_iter().map(|test| (test.id, test.now)).collect();
        let at = chance.below(PARTS);
        let mut is_undo = false;
        match chance.below(6) {
            0 | 1 => machine.shape[at] = chance.below(4) as u8,
            2 => machine.stuff[at] = chance.below(3) as u8,
            3 => machine.place[at] = chance.below(24) as i8,
            // The whole machine goes elsewhere, which no test reads.
            4 => machine.place.iter_mut().for_each(|place| *place += 1),
            _ if earlier.is_empty() => {}
            _ => {
                machine = earlier[earlier.len() - 1 - chance.below(earlier.len().min(6))].clone();
                is_undo = true;
            }
        }
        if step % 50 == 49 {
            record = TestRecord::new(place())?;
        }
        let tests = needed(&machine);
        asked += tests.len();
        let list = record.checklist(names.clone(), tests.clone());
        for one in list.parts.iter().flat_map(|part| &part.tests) {
            let now = one.test.now.clone().ok_or("no name")?;
            if one.is_due_when_asked {
                assert!(before.get(&one.test.id) != Some(&one.test.now), "{} runs without a reason", one.test.id);
                assert!(!is_undo, "{} runs after an undo", one.test.id);
                // Another part of this shape was tested a moment ago, and it is the same question.
                let anew = record.checklist(vec![], vec![one.test.clone()]);
                if !anew.parts[0].tests[0].is_due_when_asked {
                    continue;
                }
                assert!(done.insert(now.clone()), "{} runs twice", one.test.id);
                record.keep(&one.test.id, now, found(&one.test))?;
                runs += 1;
            }
        }
        // Now every test has an answer, and it is the one that a run from nothing gives.
        let list = record.checklist(names.clone(), tests.clone());
        assert_eq!(list.parts.iter().map(|part| part.tests.len()).sum::<usize>(), tests.len());
        for one in list.parts.iter().flat_map(|part| &part.tests) {
            let truth = match run(&one.test) {
                StudyMet::Yes => TestState::Passed,
                StudyMet::No => TestState::Failed,
                StudyMet::TooClose => TestState::Unclear,
            };
            assert_eq!((one.state, &one.result), (truth, &Some(found(&one.test))), "{}", one.test.id);
        }
        let is_whole = tests.iter().all(|test| run(test) == StudyMet::Yes);
        assert_eq!(list.standing == PartStanding::Complete, is_whole);
        earlier.push(machine.clone());
    }

    // Two copies of a part share a test, which is counted once and makes neither bare.
    let wheel = |part: &str| NeededTest { id: "wheel".into(), title: "Holds".into(), part: Some(part.into()), asks: TestAsks::Claim { file: String::new() }, limits: vec![], asked: None, now: Some(vec![1]), cost: TestCost::Quick };
    let twice = record.checklist(vec!["/A".into(), "/B".into()], vec![wheel("/A"), wheel("/B")]);
    assert!(twice.count.not_run == 1 && twice.count.bare == 0 && twice.parts.iter().all(|part| part.tests.len() == 1));

    // A part that nothing is asked of shows, and only a person leaves a test out.
    let alone = record.checklist(vec!["/New".into()], vec![]);
    assert_eq!(alone.standing, PartStanding::Open);
    assert!(!record.set_aside("weight", true, TestAsker::Assistant)?);
    assert!(record.set_aside("weight", true, TestAsker::Person)?);
    let list = record.checklist(names, needed(&machine));
    assert!(list.count.set_aside == 1 && list.standing != PartStanding::Complete);

    // A damaged file is no result.
    for file in std::fs::read_dir(&folder)? {
        let path = file?.path();
        let bytes = std::fs::read(&path)?;
        std::fs::write(&path, &bytes[..bytes.len() - 1])?;
    }
    let list = record.checklist(vec![], needed(&machine));
    assert!(list.count.not_run as usize == needed(&machine).len());
    std::fs::remove_dir_all(&folder)?;
    println!("{STEPS} changes: {asked} tests asked, {runs} run, none twice, and every list as if worked out from nothing");
    Ok(())
}
