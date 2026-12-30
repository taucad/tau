//! What the assistant is told of the tests of a model, and what the person is told when a turn ends with something open.
//!
//! Nothing here decides: what sends the assistant back, what is waited for, which parts are its work and what may run is in
//! `protocol/verify.rs`, with its proofs. This hands those rules the list and puts their answers into words. A title comes from the project, so it is always quoted, in one line and cut short.

use std::collections::HashSet;

use super::{Checklist, ListedTest, NeededTest, TestedPart};
use crate::protocol::{PartStanding, TestCost, TestCount, TestState, Verdict, count_part, count_together, is_touched, standing, tests_verdict};

/// Parts that are told one by one, and tests of each. The rest is counted.
const MOST_PARTS: usize = 12;
const MOST_TESTS: usize = 4;
/// Tests that the person is told by name.
const MOST_NAMED: usize = 3;
/// Copies of a part that are told by name.
const MOST_COPIES: usize = 3;
const LONGEST_TITLE: usize = 80;
const LONGEST_FINDING: usize = 200;

/// What the end of a turn is about.
#[derive(uniffi::Record, Clone, Copy, Debug, PartialEq, Eq)]
pub struct TurnAbout {
    /// The model was changed in this turn, by whoever it is about or by those it leads.
    pub has_changed: bool,
    /// Quick tests were waited for already.
    pub has_waited: bool,
    /// It can ask for heavy tests.
    pub can_run: bool,
}

/// How a turn may end, as far as the tests go.
#[derive(uniffi::Record, Clone, Debug, PartialEq)]
pub struct TurnOfTests {
    /// Quick tests to run first. The turn is asked about again after them.
    pub wait_for: Vec<NeededTest>,
    /// `None` as long as there is something to wait for.
    pub verdict: Option<Verdict>,
    /// Empty when nothing is open.
    pub to_assistant: String,
    pub to_person: String,
}

/// `before` is the list when the turn began. The parts that stand as they stood then are not the work of this turn. Without it
/// every part is.
#[uniffi::export]
pub fn turn_of_tests(before: Option<Checklist>, now: Checklist, about: TurnAbout) -> TurnOfTests {
    let own = own_parts(before.as_ref(), &now);
    let due: Vec<NeededTest> = tests(&own).filter(|one| one.is_due).map(|one| one.test.clone()).collect();
    let count = count_of(&own);
    // A turn that touched no part has nothing to answer for.
    let changed = about.has_changed && !own.is_empty();
    let quick = u32::try_from(due.len()).unwrap_or(u32::MAX);
    let verdict = tests_verdict(changed, count, quick, about.has_waited);
    let is_open = verdict == Some(Verdict::Broken);
    TurnOfTests {
        wait_for: if verdict.is_none() { due } else { Vec::new() },
        verdict,
        to_assistant: if is_open { format!("{}\n{}", lines(&own), advice(&own, about.can_run)) } else { String::new() },
        to_person: if is_open { for_person(&own) } else { String::new() },
    }
}

/// How the tests stand after a change: a count, and a line for each part that is not complete. Empty for a model without tests.
#[uniffi::export]
pub fn tests_after_change(before: Option<Checklist>, now: Checklist) -> String {
    let own = own_parts(before.as_ref(), &now);
    if tests(&own).next().is_none() {
        return String::new();
    }
    let has_heavy = tests(&own).any(is_heavy_due);
    let later = if has_heavy { "\nHeavy tests take long. Run each once, when the shape is settled and no other test fails." } else { "" };
    format!("{}{later}", lines(&own))
}

/// What the assistant asked to run.
#[derive(uniffi::Record, Clone, Debug, PartialEq)]
pub struct TestsChosen {
    pub run: Vec<NeededTest>,
    /// Why some of them do not run. Empty when all do.
    pub left: String,
}

/// `named` are titles or ids. Without any it is what is due in the parts that this turn touched, or in all of them when nothing
/// is due there. A test that has an answer for the model as it is never runs again.
#[uniffi::export]
pub fn tests_to_run(before: Option<Checklist>, now: Checklist, named: Vec<String>) -> TestsChosen {
    let own = own_parts(before.as_ref(), &now);
    let every: Vec<&TestedPart> = now.parts.iter().collect();
    let is_own = named.is_empty() && tests(&own).any(|one| one.is_due_when_asked);
    let all: Vec<&ListedTest> = tests(if is_own { &own } else { &every }).collect();
    let is_named = |one: &ListedTest, name: &String| one.test.id == *name || one.test.title == *name || title(one) == format!("“{name}”");
    let unknown: Vec<String> = named.iter().filter(|name| !all.iter().any(|one| is_named(one, name))).map(|name| format!("“{}”", short(name, LONGEST_TITLE))).collect();
    let wanted: Vec<&ListedTest> = all.into_iter().filter(|one| named.is_empty() || named.iter().any(|name| is_named(one, name))).collect();
    let mut left = Vec::new();
    if !unknown.is_empty() {
        left.push(format!("There is no test called {}.", unknown.join(", ")));
    }
    if !named.is_empty() {
        for one in wanted.iter().filter(|one| !one.is_due_when_asked) {
            left.push(match one.state {
                TestState::Beyond => format!("{} cannot be tested by the app.", title(one)),
                TestState::SetAside => format!("{} was set aside by the person.", title(one)),
                _ => format!("{} has an answer for the model as it is, so it did not run again.", title(one)),
            });
        }
    }
    let run: Vec<NeededTest> = wanted.into_iter().filter(|one| one.is_due_when_asked).map(|one| one.test.clone()).collect();
    if run.is_empty() && left.is_empty() {
        left.push("Nothing is due: every test has an answer for the model as it is.".into());
    }
    TestsChosen { run, left: left.join("\n") }
}

/// What came of tests that ran, and then how everything stands.
#[uniffi::export]
pub fn tests_told(now: Checklist, ran: Vec<NeededTest>) -> String {
    let mut told: Vec<String> = Vec::new();
    let every: Vec<&TestedPart> = now.parts.iter().collect();
    for one in tests(&every).filter(|one| ran.iter().any(|test| test.id == one.test.id)) {
        let words = match one.state {
            TestState::Passed => "PASSES",
            TestState::Failed => "FAILS",
            TestState::Unclear => "NOT CLEAR",
            // It was stopped, or the model changed while it ran.
            _ => "GAVE NO ANSWER",
        };
        told.push(format!("{words}: {}{}", title(one), finding(one)));
    }
    told.push(lines(&every));
    told.join("\n")
}

/// Copies of a part share a test, which is there once here.
fn tests<'a>(parts: &[&'a TestedPart]) -> impl Iterator<Item = &'a ListedTest> {
    let mut seen = HashSet::new();
    parts.iter().flat_map(|part| &part.tests).filter(move |one| seen.insert(one.test.id.as_str()))
}

/// The same as in a [`Checklist`], for some of its parts.
fn count_of(parts: &[&TestedPart]) -> TestCount {
    let states: Vec<TestState> = tests(parts).map(|one| one.state).collect();
    let bare = parts.iter().filter(|part| part.tests.is_empty()).count();
    // With parts and no test at all, each part is counted below.
    let count = if states.is_empty() { TestCount::default() } else { count_part(&states) };
    count_together(count, TestCount { bare: u32::try_from(bare).unwrap_or(u32::MAX), ..TestCount::default() })
}

/// The parts that this turn touched, in their order.
fn own_parts<'a>(before: Option<&Checklist>, now: &'a Checklist) -> Vec<&'a TestedPart> {
    let Some(before) = before else { return now.parts.iter().collect() };
    now.parts
        .iter()
        .filter(|part| {
            let Some(old) = before.parts.iter().find(|old| old.part == part.part) else { return true };
            let read: Vec<_> = part
                .tests
                .iter()
                .map(|one| (old.tests.iter().find(|then| then.test.id == one.test.id).map(|then| &then.test.now), &one.test.now))
                .collect();
            is_touched(&read)
        })
        .collect()
}

fn is_heavy_due(one: &ListedTest) -> bool {
    one.test.cost == TestCost::Heavy && one.is_due_when_asked
}

/// One line, without what could pass for a line of ours.
fn short(text: &str, longest: usize) -> String {
    let line = text.split_whitespace().collect::<Vec<_>>().join(" ").replace(['<', '>', '“', '”'], "'");
    if line.chars().count() <= longest { line } else { format!("{}…", line.chars().take(longest).collect::<String>()) }
}

fn title(one: &ListedTest) -> String {
    format!("“{}”", short(&one.test.title, LONGEST_TITLE))
}

fn finding(one: &ListedTest) -> String {
    match &one.result {
        Some(result) if !result.words.trim().is_empty() => format!(" ({})", short(result.words.trim(), LONGEST_FINDING).trim_end_matches('.')),
        _ => String::new(),
    }
}

/// The worst first. `None` for what is not open.
fn rank(one: &ListedTest) -> Option<u8> {
    match one.state {
        TestState::Failed => Some(0),
        TestState::Unclear => Some(1),
        TestState::Outdated { .. } | TestState::NotRun => Some(if one.test.cost == TestCost::Quick { 2 } else { 3 }),
        TestState::Passed | TestState::Beyond | TestState::SetAside => None,
    }
}

fn open<'a>(tests: impl Iterator<Item = &'a ListedTest>) -> Vec<&'a ListedTest> {
    let mut open: Vec<(u8, &ListedTest)> = tests.filter_map(|one| rank(one).map(|rank| (rank, one))).collect();
    open.sort_by_key(|(rank, _)| *rank);
    open.into_iter().map(|(_, one)| one).collect()
}

fn part_name(part: &TestedPart) -> String {
    part.part.as_ref().map_or("The whole model".into(), |name| short(name.rsplit('/').next().unwrap_or(name), LONGEST_TITLE))
}

fn told(one: &ListedTest) -> String {
    let heavy = if one.test.cost == TestCost::Heavy { ", heavy" } else { "" };
    match one.state {
        TestState::Failed => format!("FAILS {}{}", title(one), finding(one)),
        TestState::Unclear => format!("NOT CLEAR {}{}", title(one), finding(one)),
        TestState::Outdated { .. } => format!("OUT OF DATE {}{heavy}", title(one)),
        _ => format!("NOT RUN {}{heavy}", title(one)),
    }
}

/// Parts with the same open tests, which are copies as a rule.
struct Row<'a> {
    parts: Vec<&'a TestedPart>,
    open: Vec<&'a ListedTest>,
}

impl Row<'_> {
    fn name(&self) -> String {
        let names: Vec<String> = self.parts.iter().take(MOST_COPIES).map(|part| part_name(part)).collect();
        let more = self.parts.len().saturating_sub(MOST_COPIES);
        if more > 0 { format!("{} and {more} more", names.join(", ")) } else { names.join(", ") }
    }
}

/// The parts that are not complete. Those with something that fails come first, or they could be among those that are only
/// counted.
fn rows<'a>(parts: &[&'a TestedPart]) -> Vec<Row<'a>> {
    let mut rows: Vec<Row<'a>> = Vec::new();
    for part in parts.iter().filter(|part| matches!(part.standing, PartStanding::Failing | PartStanding::Open)) {
        let open = open(part.tests.iter());
        match rows.iter_mut().find(|row| row.open.iter().map(|one| &one.test.id).eq(open.iter().map(|one| &one.test.id))) {
            Some(row) => row.parts.push(part),
            None => rows.push(Row { parts: vec![part], open }),
        }
    }
    rows.sort_by_key(|row| row.parts[0].standing != PartStanding::Failing);
    rows
}

/// How many pass, and a line for each part that is not complete.
fn lines(parts: &[&TestedPart]) -> String {
    let (count, all) = (count_of(parts), tests(parts).count());
    let mut said = vec![format!("TESTS: {} of {all} pass.", count.passed)];
    if count.set_aside > 0 {
        said[0] += &format!(" The person set {} aside.", count.set_aside);
    }
    if count.beyond > 0 {
        said[0] += &format!(" The app cannot test {}.", count.beyond);
    }
    let rows = rows(parts);
    for row in rows.iter().take(MOST_PARTS) {
        let mut line = row.open.iter().take(MOST_TESTS).map(|one| told(one)).collect::<Vec<_>>().join("; ");
        if row.open.is_empty() {
            line = "nothing is tested of it".into();
        } else if row.open.len() > MOST_TESTS {
            line += &format!("; and {} more", row.open.len() - MOST_TESTS);
        }
        said.push(format!("- {}: {line}.", row.name()));
    }
    let more: usize = rows.iter().skip(MOST_PARTS).map(|row| row.parts.len()).sum();
    if more > 0 {
        said.push(format!("- And {more} more parts are not complete."));
    }
    said.join("\n")
}

/// What to do about it, for the assistant.
fn advice(parts: &[&TestedPart], can_run: bool) -> String {
    let count = count_of(parts);
    let is_failing = standing(count) == PartStanding::Failing;
    let has_heavy = can_run && tests(parts).any(is_heavy_due);
    let mut said = Vec::new();
    if is_failing {
        said.push("Correct the model until they pass. A limit or a load that the person gave stays as it is, and a test is not made easier to pass it.");
    }
    if count.unclear > 0 {
        said.push("What is not clear lies too close to its limit to say, and would come out the same again: give the model more room there.");
    }
    if has_heavy {
        said.push(if is_failing { "Leave the heavy ones until nothing fails. Then run them once, with run_checks." } else { "Run what is due once, with run_checks." });
    }
    said.push("Only the person can set a test aside. If you cannot make one pass, say plainly which one and why.");
    said.join(" ")
}

/// One or two sentences that name what is open.
fn for_person(parts: &[&TestedPart]) -> String {
    let open = open(tests(parts));
    let bare = count_of(parts).bare;
    let mut said = Vec::new();
    for (words, those) in [
        ("does not pass", open.iter().filter(|one| one.state == TestState::Failed).collect::<Vec<_>>()),
        ("is too close to call", open.iter().filter(|one| one.state == TestState::Unclear).collect()),
        ("has not been checked since the last change", open.iter().filter(|one| matches!(one.state, TestState::Outdated { .. })).collect()),
        ("has not been checked yet", open.iter().filter(|one| one.state == TestState::NotRun).collect()),
    ] {
        if those.is_empty() {
            continue;
        }
        let names = those.iter().take(MOST_NAMED).map(|one| title(one)).collect::<Vec<_>>().join(", ");
        let more = if those.len() > MOST_NAMED { format!(", and {} more", those.len() - MOST_NAMED) } else { String::new() };
        said.push(format!("This {words}: {names}{more}."));
    }
    if bare > 0 {
        said.push(if bare == 1 { "Nothing is checked of one part yet.".into() } else { format!("Nothing is checked of {bare} parts yet.") });
    }
    said.join(" ")
}
