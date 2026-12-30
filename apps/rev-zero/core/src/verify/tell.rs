//! What the assistant is told of the tests of a model, and what the person is told when a turn ends with something open.
//!
//! Nothing here decides: what sends the assistant back, what is waited for, which parts are its work and what may run is in
//! `protocol/verify.rs`, with its proofs. This hands those rules the list and puts their answers into words. A title comes from the project, so it is always quoted, in one line and cut short.

use std::collections::HashSet;

use super::{Checklist, ListedTest, NeededTest, TestedPart};
use crate::protocol::{
    PartStanding, TestCost, TestCount, TestEased, TestState, Verdict, count_part, count_together, eased_verdict, is_touched, limit_eased, standing, test_eased,
    tests_verdict, worse_verdict,
};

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
    /// Others changed the model for it, so every part is its work.
    pub is_leading: bool,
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
    /// Tests that ask less than when the turn began. The person reads this however the turn ends. Empty when there are none.
    pub eased: String,
}

/// `before` is the list when the turn began. The parts that stand as they stood then are not the work of this turn. Without it
/// every part is, and nobody can say what was eased.
#[uniffi::export]
pub fn turn_of_tests(before: Option<Checklist>, now: Checklist, about: TurnAbout) -> TurnOfTests {
    let own = own_parts(before.as_ref().filter(|_| !about.is_leading), &now);
    let due: Vec<NeededTest> = tests(&own).filter(|one| one.is_due).map(|one| one.test.clone()).collect();
    let count = count_of(&own);
    // A turn that touched no part has nothing to answer for.
    let changed = about.has_changed && !own.is_empty();
    let quick = u32::try_from(due.len()).unwrap_or(u32::MAX);
    let verdict = tests_verdict(changed, count, quick, about.has_waited);
    let is_open = verdict == Some(Verdict::Broken);
    let eased = if about.has_changed { eased(before.as_ref(), &now) } else { Vec::new() };
    let mut told = Vec::new();
    if is_open {
        told.push(format!("What you changed does not pass its tests yet:\n{}\n{}", lines(&own), advice(&own, about.can_run)));
    }
    if !eased.is_empty() {
        told.push(format!("{}\nPut back what the person did not ask you to change. The app tells them of it either way.", eased_lines(&eased)));
    }
    TurnOfTests {
        wait_for: if verdict.is_none() { due } else { Vec::new() },
        verdict: verdict.map(|tests| worse_verdict(tests, eased_verdict(about.has_changed, eased.len()))),
        to_assistant: told.join("\n\n"),
        to_person: if is_open { for_person(&own) } else { String::new() },
        eased: eased_for_person(&eased),
    }
}

/// How the tests stand after a change: a count, a line for each part that is not complete, and a line for each test that asks
/// less than before. Empty for a model without tests.
#[uniffi::export]
pub fn tests_after_change(before: Option<Checklist>, now: Checklist) -> String {
    let own = own_parts(before.as_ref(), &now);
    let eased = eased_lines(&eased(before.as_ref(), &now));
    if tests(&own).next().is_none() {
        return eased;
    }
    let eased = if eased.is_empty() { eased } else { format!("\n{eased}") };
    let has_heavy = tests(&own).any(is_heavy_due);
    let later = if has_heavy { "\nHeavy tests take long. Run each once, when the shape is settled and no other test fails." } else { "" };
    format!("{}{eased}{later}", lines(&own))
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

/// What each test of then asks less now. A test that the person had set aside is not missed.
fn eased<'a>(before: Option<&'a Checklist>, now: &Checklist) -> Vec<(TestEased, &'a ListedTest)> {
    let Some(before) = before else { return Vec::new() };
    let then: Vec<&TestedPart> = before.parts.iter().collect();
    tests(&then)
        .filter(|one| one.state != TestState::SetAside)
        .filter_map(|one| {
            let was_about = before.parts.iter().filter(|part| part.tests.iter().any(|test| test.test.id == one.test.id));
            // Without named parts the list is about the whole, and nobody can say that one was taken out.
            let part_stays = was_about.into_iter().any(|old| old.part.is_none() || now.parts.iter().all(|part| part.part.is_none()) || now.parts.iter().any(|part| part.part == old.part));
            let is = now.parts.iter().flat_map(|part| &part.tests).find(|test| test.test.id == one.test.id).map(|test| &test.test);
            let is_looser = is.is_some_and(|is| has_looser_limit(&one.test, is));
            let is_other = is.is_some_and(|is| is.asked != one.test.asked);
            test_eased(part_stays, one.test.now.is_some(), is.map(|is| is.now.is_some()), is_looser, is_other).map(|how| (how, one))
        })
        .collect()
}

/// A new limit only asks for more. One number may have a limit on each side, and a limit that changed its side is gone.
fn has_looser_limit(then: &NeededTest, now: &NeededTest) -> bool {
    then.limits.iter().any(|old| {
        let same = now.limits.iter().filter(|new| new.what == old.what && new.side == old.side);
        // Of several on one side the strictest holds, so one that is as strict is enough.
        same.map(|new| (new.side, new.value)).all(|new| limit_eased((old.side, old.value), Some(new)))
    })
}

fn eased_lines(eased: &[(TestEased, &ListedTest)]) -> String {
    let line = |(how, one): &(TestEased, &ListedTest)| match how {
        TestEased::Gone => format!("REMOVED in this turn: the test {}.", title(one)),
        TestEased::Untestable => format!("CANNOT BE TESTED since this turn: {}.", title(one)),
        TestEased::Looser => format!("EASIER since this turn: the limit of {}.", title(one)),
        TestEased::Other => format!("ASKED DIFFERENTLY since this turn: the loads or other values of {}.", title(one)),
    };
    let mut said: Vec<String> = eased.iter().take(MOST_PARTS).map(line).collect();
    if eased.len() > MOST_PARTS {
        said.push(format!("And {} more tests ask less than before.", eased.len() - MOST_PARTS));
    }
    said.join("\n")
}

/// It says what changed and not who was right: a project does not record who set a limit.
fn eased_for_person(eased: &[(TestEased, &ListedTest)]) -> String {
    let mut said = Vec::new();
    for (words, how) in [
        ("was removed from the checks", TestEased::Gone),
        ("can no longer be checked", TestEased::Untestable),
        ("has an easier limit than before", TestEased::Looser),
        ("is asked with other loads or values than before", TestEased::Other),
    ] {
        let those: Vec<&ListedTest> = eased.iter().filter(|(is, _)| *is == how).map(|(_, one)| *one).collect();
        if !those.is_empty() {
            said.push(format!("This {words}: {}.", named(&those)));
        }
    }
    said.join(" ")
}

/// The first few by name, and the number of the others.
fn named(those: &[&ListedTest]) -> String {
    let names = those.iter().take(MOST_NAMED).map(|one| title(one)).collect::<Vec<_>>().join(", ");
    if those.len() > MOST_NAMED { format!("{names}, and {} more", those.len() - MOST_NAMED) } else { names }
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
        ("does not pass", open.iter().copied().filter(|one| one.state == TestState::Failed).collect::<Vec<_>>()),
        ("is too close to call", open.iter().copied().filter(|one| one.state == TestState::Unclear).collect()),
        ("has not been checked since the last change", open.iter().copied().filter(|one| matches!(one.state, TestState::Outdated { .. })).collect()),
        ("has not been checked yet", open.iter().copied().filter(|one| one.state == TestState::NotRun).collect()),
    ] {
        if those.is_empty() {
            continue;
        }
        said.push(format!("This {words}: {}.", named(&those)));
    }
    if bare > 0 {
        said.push(if bare == 1 { "Nothing is checked of one part yet.".into() } else { format!("Nothing is checked of {bare} parts yet.") });
    }
    said.join(" ")
}
