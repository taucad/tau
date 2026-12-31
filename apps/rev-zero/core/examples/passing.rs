//! Plays an assistant that changes a made-up machine, and ends its turns as the app does: quick tests are waited for, it is
//! sent back with what is open, and it does whatever it likes with that. Every turn has to end, none may end as if all were
//! well while a test of what it changed is open, and no test may run twice for the same model.
//!
//! `cargo run --example passing`, or `cargo run --example passing words` to read what is told.

use std::collections::HashSet;

use rev_zero_core::{
    Checklist, LimitSide, NeededLimit, NeededTest, PartStanding, StudyMet, TestAsks, TestCost, TestLimit, TestNumber, TestRecord, TestResult, TurnAbout, TurnDecision,
    TurnState, Verdict, tests_after_change, tests_reopen, tests_to_run, tests_told, turn_checked, turn_initial, turn_of_tests, turn_step,
    turn_tool_result, worse_verdict,
};

type Fault = Box<dyn std::error::Error>;

const PARTS: usize = 3;
const TURNS: usize = 1_500;
/// Sent back three times, with a few answers each. A turn that is longer than this does not end.
const MOST_ANSWERS: usize = 400;

struct Chance(u64);

impl Chance {
    fn below(&mut self, end: usize) -> usize {
        self.0 ^= self.0 << 13;
        self.0 ^= self.0 >> 7;
        self.0 ^= self.0 << 17;
        (self.0 % end as u64) as usize
    }
}

/// The thickness of each part. A wall is printable from 2, holds from 4, and is not clear at 3.
type Machine = [u8; PARTS];

fn needed(m: &Machine) -> Vec<NeededTest> {
    // A result is found by the name of what was read, so that begins with the kind of test and its part.
    let mut tests = Vec::new();
    for (at, name) in ["Shelf", "Bracket", "Cover"].into_iter().enumerate() {
        let part = Some(format!("/Rack/{name}"));
        let mut add = |id: &str, title: String, cost| {
            // The heavy one stands for a claim. Only of a test of the app itself is "not clear" beyond it.
            let asks = if cost == TestCost::Heavy { TestAsks::Claim { file: format!("checks/{id}-{at}.json") } } else { TestAsks::Rule };
            tests.push(NeededTest { id: format!("{id} {at}"), title, part: part.clone(), asks, limits: vec![], asked: None, now: Some(vec![u8::from(cost == TestCost::Heavy), at as u8, m[at]]), cost });
        };
        add("wall", format!("Thick enough to print: {name}"), TestCost::Quick);
        add("holds", format!("Holds a full shelf: {name}"), TestCost::Heavy);
    }
    tests
}

struct Bench {
    record: TestRecord,
    ran: HashSet<(String, Vec<u8>)>,
    runs: usize,
    /// Quick tests that give no answer, as when the engine is busy with something else.
    is_silent: bool,
}

impl Bench {
    fn list(&self, m: &Machine) -> Checklist {
        self.record.checklist((0..PARTS).map(|at| format!("/Rack/{}", ["Shelf", "Bracket", "Cover"][at])).collect(), needed(m))
    }

    fn run(&mut self, tests: &[NeededTest]) -> Result<(), Fault> {
        for test in tests {
            if self.is_silent && test.cost == TestCost::Quick {
                continue;
            }
            let read = test.now.clone().ok_or("no name")?;
            assert!(self.ran.insert((test.id.clone(), read.clone())), "{} runs twice", test.id);
            self.runs += 1;
            let (least, thick) = (if test.cost == TestCost::Quick { 2 } else { 4 }, read[2]);
            let met = if thick >= least {
                StudyMet::Yes
            } else if test.cost == TestCost::Heavy && thick == 3 {
                StudyMet::TooClose
            } else {
                StudyMet::No
            };
            let limit = TestLimit { side: LimitSide::Above, value: f64::from(least) };
            let number = TestNumber { name: "wall".into(), value: f64::from(thick), unit: "mm".into(), least: None, most: None, limit: Some(limit) };
            let words = format!("The wall is {thick} mm, and has to be {least} mm.");
            self.record.keep(&test.id, read, TestResult { met, words, numbers: vec![number], when: 1, took_milliseconds: 5, found: vec![], assumed: vec![] })?;
        }
        Ok(())
    }
}

/// What the played assistant does next.
enum Move {
    Change(usize, u8),
    Run,
    Look,
    Done,
}

struct Turn {
    decision: TurnDecision,
    sent_back: usize,
    to_person: String,
}

/// One turn, as `AgentSession.turn` has it.
fn turn(bench: &mut Bench, m: &mut Machine, is_heard: bool, mut next: impl FnMut(&str) -> Move) -> Result<Turn, Fault> {
    let before = bench.list(m);
    let (mut state, mut changed, mut sent_back, mut told, mut to_person): (TurnState, _, _, _, _) = (turn_initial(), false, 0, String::new(), String::new());
    for _ in 0..MOST_ANSWERS {
        let act = next(&told);
        told.clear();
        let is_done = matches!(act, Move::Done);
        let mut step = turn_step(state, !is_done, false);
        if step.decision == TurnDecision::Check {
            let about = |has_waited| TurnAbout { has_changed: changed, has_waited, can_run: true, is_leading: false };
            let mut tests = turn_of_tests(Some(before.clone()), bench.list(m), about(false));
            if tests.verdict.is_none() {
                bench.run(&tests.wait_for)?;
                tests = turn_of_tests(Some(before.clone()), bench.list(m), about(true));
            }
            let verdict = tests.verdict.ok_or("it waits twice")?;
            (told, to_person) = (tests.to_assistant, tests.to_person);
            assert!((verdict == Verdict::Broken) == !told.is_empty() && told.is_empty() == to_person.is_empty());
            step = turn_checked(step.next, worse_verdict(Verdict::Sound, verdict), false);
        }
        state = step.next;
        match step.decision {
            TurnDecision::RunTools => {}
            TurnDecision::Repair => {
                sent_back += 1;
                if is_heard {
                    println!("--- sent back\n{told}\n");
                }
                continue;
            }
            decision => return Ok(Turn { decision, sent_back, to_person }),
        }
        let mut has_changed = false;
        match act {
            Move::Change(part, thick) => {
                has_changed = m[part] != thick;
                m[part] = thick;
                changed |= has_changed;
                told = tests_after_change(Some(before.clone()), bench.list(m));
            }
            Move::Run => {
                let chosen = tests_to_run(Some(before.clone()), bench.list(m), Vec::new());
                bench.run(&chosen.run)?;
                told = tests_told(bench.list(m), chosen.run.clone());
                has_changed = !chosen.run.is_empty() && tests_reopen(state.verdict);
            }
            Move::Look | Move::Done => {}
        }
        if is_heard && !told.is_empty() {
            println!("--- told\n{told}\n");
        }
        state = turn_tool_result(state, false, has_changed);
    }
    Err("the turn does not end".into())
}

fn main() -> Result<(), Fault> {
    let is_heard = std::env::args().nth(1).as_deref() == Some("words");
    let folder = std::env::temp_dir().join(format!("rev0-passing-{}", std::process::id()));
    let fresh = |name: &str| -> Result<Bench, Fault> {
        Ok(Bench { record: TestRecord::new(folder.join(name).to_string_lossy().into_owned())?, ran: HashSet::new(), runs: 0, is_silent: false })
    };

    // It makes a shelf too thin, is told, corrects it, runs the heavy test once and is done.
    let (mut bench, mut m) = (fresh("corrected")?, [5, 5, 5]);
    let mut script = [Move::Change(0, 1), Move::Done, Move::Change(0, 4), Move::Done, Move::Run, Move::Done].into_iter();
    let end = turn(&mut bench, &mut m, is_heard, |_| script.next().unwrap_or(Move::Done))?;
    assert_eq!((end.decision, end.sent_back, m[0]), (TurnDecision::Finish, 2, 4));
    // Thin and thick were each looked at once, and the heavy test once. The other parts were not touched, so nothing ran there.
    assert_eq!(bench.runs, 3);
    println!("corrected: sent back {} times, {} runs, and it ends well", end.sent_back, bench.runs);

    // It says that it is done, whatever it is told.
    let (mut bench, mut m) = (fresh("stubborn")?, [5, 5, 5]);
    let mut script = [Move::Change(1, 1)].into_iter();
    let end = turn(&mut bench, &mut m, is_heard, |_| script.next().unwrap_or(Move::Done))?;
    assert!(end.decision == TurnDecision::FinishFlawed && end.to_person.contains("Thick enough to print: Bracket") && !end.to_person.contains("Cover"));
    println!("stubborn: sent back {} time, and the person reads: {}", end.sent_back, end.to_person);

    // Quick tests never answer.
    let (mut bench, mut m) = (fresh("silent")?, [5, 5, 5]);
    bench.is_silent = true;
    let mut script = [Move::Change(2, 4)].into_iter();
    let end = turn(&mut bench, &mut m, is_heard, |_| script.next().unwrap_or(Move::Done))?;
    assert_eq!(end.decision, TurnDecision::FinishFlawed);
    println!("silent: it ends, and the person reads: {}", end.to_person);

    // A test that is removed, or that the app can no longer run, is told once and named to the person. One goes with its part.
    let mut bench = fresh("eased")?;
    let m = [5, 5, 5];
    bench.run(&needed(&m))?;
    let whole = bench.list(&m);
    let about = TurnAbout { has_changed: true, has_waited: true, can_run: true, is_leading: false };
    let parts = |all: &Checklist| all.parts.iter().filter_map(|part| part.part.clone()).collect::<Vec<_>>();
    let without = bench.record.checklist(parts(&whole), needed(&m).into_iter().filter(|test| test.id != "holds 1").collect());
    let end = turn_of_tests(Some(whole.clone()), without.clone(), about);
    assert!(end.verdict == Some(Verdict::Doubtful) && end.to_person.is_empty() && end.to_assistant.contains("REMOVED"));
    assert_eq!(end.eased, "This was removed from the checks: “Holds a full shelf: Bracket”.");
    assert!(tests_after_change(Some(whole.clone()), without).contains("REMOVED in this turn: the test “Holds a full shelf: Bracket”."));
    let blind = needed(&m).into_iter().map(|test| if test.id == "wall 0" { NeededTest { now: None, ..test } } else { test }).collect();
    let end = turn_of_tests(Some(whole.clone()), bench.record.checklist(parts(&whole), blind), about);
    assert_eq!(end.eased, "This can no longer be checked: “Thick enough to print: Shelf”.");
    let two = bench.record.checklist(parts(&whole)[..2].to_vec(), needed(&m).into_iter().take(4).collect());
    let end = turn_of_tests(Some(whole.clone()), two, about);
    assert!(end.verdict == Some(Verdict::Sound) && end.eased.is_empty() && end.to_assistant.is_empty());
    let none = turn_of_tests(Some(whole.clone()), bench.record.checklist(Vec::new(), Vec::new()), about);
    assert!(none.verdict == Some(Verdict::Broken) && none.eased.starts_with("This was removed from the checks: ") && none.eased.ends_with(", and 3 more."), "{}", none.eased);
    let same_parts = whole.clone();
    let same = turn_of_tests(Some(whole.clone()), whole, about);
    assert!(same.verdict == Some(Verdict::Sound) && same.eased.is_empty());
    // The question as it was, with an easier limit, with a stricter and a second one, without any, and with another load.
    let asking = |limits: &[(LimitSide, f64)], load: u8| {
        let limits: Vec<NeededLimit> = limits.iter().map(|(side, value)| NeededLimit { what: "Stress".into(), side: *side, value: *value }).collect();
        let tests = needed(&m).into_iter().map(|test| if test.id == "holds 1" { NeededTest { limits: limits.clone(), asked: Some(vec![load]), ..test } } else { test });
        bench.record.checklist(parts(&same_parts), tests.collect())
    };
    let first = asking(&[(LimitSide::Below, 40.0)], 9);
    let said = |now: Checklist| turn_of_tests(Some(first.clone()), now, about).eased;
    let easier = "This has an easier limit than before: “Holds a full shelf: Bracket”.";
    assert_eq!(said(asking(&[(LimitSide::Below, 50.0)], 9)), easier);
    assert_eq!(said(asking(&[], 9)), easier);
    assert_eq!(said(asking(&[(LimitSide::Below, 30.0), (LimitSide::Above, 1.0)], 9)), "");
    assert_eq!(said(asking(&[(LimitSide::Below, 40.0)], 8)), "This is asked with other loads or values than before: “Holds a full shelf: Bracket”.");
    println!("eased: a test that was removed is told once and named, and one goes quietly only with its part");

    // Eight copies of a bolt share a test, which runs once and is told once.
    let bench = fresh("copies")?;
    let bolts: Vec<String> = (0..8).map(|at| format!("/Rack/Bolt{at}")).collect();
    let bolt = |part: &String| NeededTest { id: "bolt".into(), title: "Holds its load".into(), part: Some(part.clone()), asks: TestAsks::Rule, limits: vec![], asked: None, now: Some(vec![1]), cost: TestCost::Heavy };
    let list = bench.record.checklist(bolts.clone(), bolts.iter().map(bolt).collect());
    assert_eq!(tests_to_run(None, list.clone(), Vec::new()).run.len(), 1);
    let told = tests_after_change(None, list);
    assert!(told.starts_with("TESTS: 0 of 1 pass.\n- Bolt0, Bolt1, Bolt2 and 5 more: NOT RUN") && told.matches("Holds its load").count() == 1, "{told}");

    // Whatever an assistant does, one project after the other.
    let mut chance = Chance(0x9e37_79b9_7f4a_7c15);
    let (mut ends, mut open, mut runs) = (0, 0, 0);
    for project in 0..TURNS / 10 {
        let (mut bench, mut m) = (fresh(&format!("any {project}"))?, [5, 5, 5]);
        for _ in 0..10 {
            bench.is_silent = chance.below(8) == 0;
            let (before, habit) = (bench.list(&m), 2 + chance.below(6));
            let start = m;
            let end = turn(&mut bench, &mut m, false, |_| match chance.below(habit + 3) {
                0 => Move::Run,
                1 => Move::Look,
                2 => Move::Done,
                _ => Move::Change(chance.below(PARTS), 1 + chance.below(5) as u8),
            })?;
            assert!(end.sent_back <= 3);
            let now = bench.list(&m);
            // Only what it changed is asked of it.
            let touched = now.parts.iter().zip(&before.parts).enumerate().filter(|(at, _)| m[*at] != start[*at]).map(|(_, (now, _))| now);
            let is_whole = touched.clone().all(|part| part.standing == PartStanding::Complete);
            match end.decision {
                TurnDecision::Finish => assert!(is_whole, "it ends as if all were well"),
                TurnDecision::FinishFlawed => {
                    assert!(!is_whole && !end.to_person.is_empty());
                    open += 1;
                }
                other => return Err(format!("it ends with {other:?}").into()),
            }
            ends += 1;
        }
        runs += bench.runs;
    }
    std::fs::remove_dir_all(&folder)?;
    println!("any: {ends} turns, all ended, {open} of them open and said so, {runs} tests run, none twice");
    Ok(())
}
