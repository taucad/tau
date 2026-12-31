//! The checks of a model as a file has them: what is asked, and in an export also what came out.
//!
//! Anybody can write a file, so what one says came out is a report. [`TestSaid`] and [`SaidResult`] are types of their own for
//! that reason: [`super::TestRecord`] takes a [`TestResult`], and nothing here makes one.
//!
//! Nothing here decides: the words, the names and what counts as a report are in `protocol/checks_file.rs`, with their proofs.

use std::collections::{HashMap, HashSet};

use super::{Checklist, ListedTest, TestNumber, TestResult};
use crate::protocol::{SaidState, id_sign, prim_sign, said_of, speaks_of_result};
use crate::reads::resolve;
use crate::study::StudyFault;

const LONGEST_NAME: usize = 200;

/// Who asks for a test, and where it says what is asked.
#[derive(uniffi::Enum, Clone, Debug, PartialEq, Eq)]
pub enum TestAsks {
    /// A study of the project, by its path from the project's root.
    Study { file: String },
    /// A claim of the project, the same way.
    Claim { file: String },
    /// The app asks it by itself, for what the part is: that it is closed, or fits its neighbour.
    Rule,
}

/// The checks of a model. Written as a USD layer ([`super::checks_to_usd`]) or as JSON ([`super::checks_to_json`]), and either
/// gives the other without loss.
#[derive(uniffi::Record, Clone, Debug, Default, PartialEq)]
pub struct ChecksFile {
    /// Every part of the model, so that one without a test shows as well.
    pub parts: Vec<String>,
    pub tests: Vec<WrittenTest>,
}

#[derive(uniffi::Record, Clone, Debug, PartialEq)]
pub struct WrittenTest {
    pub id: String,
    pub title: String,
    /// The parts it is about: copies of one part share a test, because it is one question with one result. Empty for the
    /// whole model.
    pub of: Vec<String>,
    pub asks: TestAsks,
    /// What the writer of the file says came out. `None` in a file that only asks.
    pub said: Option<TestSaid>,
}

/// What somebody says came out of a test. It is shown as said and never counts as passed: only a run on this device does.
#[derive(uniffi::Record, Clone, Debug, PartialEq)]
pub struct TestSaid {
    pub state: SaidState,
    /// There exactly when the state speaks of one.
    pub result: Option<SaidResult>,
}

#[derive(uniffi::Record, Clone, Debug, PartialEq)]
pub struct SaidResult {
    /// The name of what was read. Whoever runs the test on the same model gets the same name, and can compare.
    pub read: Vec<u8>,
    pub words: String,
    pub numbers: Vec<TestNumber>,
    pub when: u64,
    pub took_milliseconds: u32,
    /// What came out that no number says, and what was taken for granted, a sentence each.
    pub found: Vec<String>,
    pub assumed: Vec<String>,
}

/// Why checks cannot be written or read, in sentences that say how to put it right.
#[derive(uniffi::Error, thiserror::Error, Clone, Debug, PartialEq)]
pub enum ChecksFault {
    #[error("{}", .problems.join("\n"))]
    Problems { problems: Vec<String> },
}

impl ChecksFault {
    pub(super) fn one(problem: impl std::fmt::Display) -> Self {
        Self::Problems { problems: vec![problem.to_string()] }
    }
}

impl From<StudyFault> for ChecksFault {
    fn from(StudyFault::Problems { problems }: StudyFault) -> Self {
        Self::Problems { problems }
    }
}

/// How the checks of a model stand, for somebody else to read.
#[uniffi::export]
pub fn checks_report(list: &Checklist) -> ChecksFile {
    file(list, |test| Some(written(test, true)))
}

/// The checks of a script's model. The parts of a script are names and no prims of the file that it is exported as, so the checks
/// say which part they are of and lead to nothing.
#[uniffi::export]
pub fn checks_by_name(mut file: ChecksFile) -> ChecksFile {
    let names = file.parts.iter_mut().chain(file.tests.iter_mut().flat_map(|test| &mut test.of));
    names.for_each(|name| *name = name.trim_start_matches('/').to_owned());
    file
}

/// What the project itself asks, without what came out. This is what goes with its versions: a rule of the app is worked out
/// anew for each of them.
#[uniffi::export]
pub fn checks_asked(list: &Checklist) -> ChecksFile {
    file(list, |test| (test.test.asks != TestAsks::Rule).then(|| written(test, false)))
}

fn file(list: &Checklist, how: impl Fn(&ListedTest) -> Option<WrittenTest>) -> ChecksFile {
    let mut tests: Vec<WrittenTest> = Vec::new();
    let mut places: HashMap<String, usize> = HashMap::new();
    for one in list.parts.iter().flat_map(|row| &row.tests).filter_map(how) {
        // The test of a copy is the same in all but the part. If anything else differs both are kept, and `checked` refuses
        // two tests of one id.
        let known = places.get(&one.id).and_then(|place| tests.get_mut(*place));
        match known.filter(|known| is_of_copy(known, &one)) {
            Some(known) => known.of.extend(one.of),
            None => {
                places.insert(one.id.clone(), tests.len());
                tests.push(one);
            }
        }
    }
    ChecksFile { parts: list.parts.iter().filter_map(|row| row.part.clone()).collect(), tests }
}

fn is_of_copy(known: &WrittenTest, one: &WrittenTest) -> bool {
    let WrittenTest { id, title, of, asks, said } = one;
    !known.of.is_empty() && !of.is_empty() && (&known.id, &known.title, &known.asks, &known.said) == (id, title, asks, said)
}

fn written(listed: &ListedTest, with_result: bool) -> WrittenTest {
    let test = &listed.test;
    let said = with_result.then(|| {
        let state = said_of(listed.state);
        let result = listed.read.as_ref().zip(listed.result.as_ref()).filter(|_| speaks_of_result(state));
        TestSaid { state, result: result.map(|(read, result)| said_result(read, result)) }
    });
    WrittenTest { id: test.id.clone(), title: test.title.clone(), of: test.part.iter().cloned().collect(), asks: test.asks.clone(), said }
}

pub(super) fn said_result(read: &[u8], result: &TestResult) -> SaidResult {
    // Every field is named, so that a new one cannot be forgotten here. Whether it was met is in the state.
    let TestResult { met: _, words, numbers, when, took_milliseconds, found, assumed } = result.clone();
    SaidResult { read: read.to_vec(), words, numbers, when, took_milliseconds, found, assumed }
}

/// The checks if nothing is wrong with them, and otherwise all that is.
pub(super) fn checked(file: ChecksFile) -> Result<ChecksFile, ChecksFault> {
    let mut problems = Vec::new();
    let mut check = |is_fine: bool, problem: &dyn Fn() -> String| {
        if !is_fine {
            problems.push(problem());
        }
    };
    let is_name = |name: &str| !name.trim().is_empty() && name.len() <= LONGEST_NAME && !name.contains(char::is_control);
    let mut seen = HashSet::new();
    for part in &file.parts {
        check(is_name(part), &|| "Every part needs a name on one line.".into());
        check(seen.insert(part), &|| format!("There are two parts “{part}”."));
    }
    seen.clear();
    for test in &file.tests {
        let id = &test.id;
        check(is_name(id), &|| "Every check needs an id on one line.".into());
        check(seen.insert(id), &|| format!("There are two checks “{id}”."));
        check(is_name(&test.title), &|| format!("The check “{id}” needs a name on one line."));
        check(test.of.iter().all(|part| is_name(part)), &|| format!("The check “{id}” is of a part without a name."));
        let is_twice = test.of.iter().enumerate().any(|(place, part)| test.of[..place].contains(part));
        check(!is_twice, &|| format!("The check “{id}” is of one part twice."));
        if let TestAsks::Study { file } | TestAsks::Claim { file } = &test.asks {
            // USD ends the path of a file at an @.
            let is_path = is_name(file) && !file.contains('@') && resolve(file, "").as_ref() == Some(file);
            check(is_path, &|| format!("The check “{id}” is asked in a file of the project, and not in “{file}”."));
        }
        let Some(said) = &test.said else { continue };
        check(said.result.is_some() == speaks_of_result(said.state), &|| {
            if said.result.is_some() {
                format!("The check “{id}” has a result and does not say how it came out.")
            } else {
                format!("The check “{id}” says how it came out and has no result.")
            }
        });
        let Some(SaidResult { read, words: _, numbers, when, took_milliseconds: _, found: _, assumed: _ }) = &said.result else { continue };
        check(!read.is_empty(), &|| format!("The check “{id}” does not say what it read."));
        check(i64::try_from(*when).is_ok(), &|| format!("The check “{id}” ran at no time there is."));
        for number in numbers {
            let limit = number.limit.as_ref().map(|limit| limit.value);
            let all = [Some(number.value), number.least, number.most, limit];
            check(all.into_iter().flatten().all(f64::is_finite), &|| {
                format!("The check “{id}” has “{}” without a number.", number.name)
            });
        }
    }
    if problems.is_empty() { Ok(file) } else { Err(ChecksFault::Problems { problems }) }
}

/// That the checks came back as they were. Nothing leaves here that would be read as something else.
pub(super) fn same(file: &ChecksFile, read: Result<ChecksFile, ChecksFault>) -> Result<(), ChecksFault> {
    if read.is_ok_and(|read| read == *file) {
        Ok(())
    } else {
        Err(ChecksFault::one("These checks would change by being written down. Use plainer names in them."))
    }
}

/// The name of the prim that a test is.
pub(super) fn prim_name(id: &str) -> String {
    let signs = id.bytes().enumerate().map(|(place, byte)| prim_sign(byte, place == 0));
    signs.flat_map(|sign| sign.bytes.into_iter().take(sign.many)).map(char::from).collect()
}

/// The id of the test that a prim is.
pub(super) fn id_of(name: &str) -> Option<String> {
    let (mut rest, mut id) = (name.as_bytes(), Vec::new());
    while !rest.is_empty() {
        let (byte, many) = id_sign(rest, id.is_empty())?;
        id.push(byte);
        rest = rest.get(many..)?;
    }
    String::from_utf8(id).ok()
}

pub(super) fn hex(bytes: &[u8]) -> String {
    bytes.iter().map(|byte| format!("{byte:02x}")).collect()
}

pub(super) fn from_hex(text: &str) -> Option<Vec<u8>> {
    let digits: Vec<u8> = text.chars().map(|sign| sign.to_digit(16).and_then(|it| u8::try_from(it).ok())).collect::<Option<_>>()?;
    let (pairs, []) = digits.as_chunks::<2>() else { return None };
    Some(pairs.iter().map(|[high, low]| high * 16 + low).collect())
}
