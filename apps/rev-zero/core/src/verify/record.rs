//! Results on the disk, one file for each test, and the list that is made from them.
//!
//! Nothing here decides: which result stands, what is due and when a part is complete is in `protocol/verify.rs`. A file that
//! was cut short or damaged reads as no result ([`crate::store`]), and then the test runs again.
//!
//! The folder is the app's own and no part of the project. The assistant and other programs can write the files of a project,
//! and whoever can write a result can write a pass.

use std::collections::HashSet;
use std::path::PathBuf;
use std::sync::{Mutex, PoisonError};

use super::TestAsks;
use super::file::hex;
use super::run::judge;
use crate::codec::{Reader, Writer};
use crate::engine::EngineError;
use crate::kernel::{Identity, KeyHasher, ShapeKey};
use crate::protocol::{
    LimitSide, PartStanding, StudyMet, TestAsker, TestCost, TestCount, TestKnown, TestState, count_part, count_together, is_due,
    may_set_aside, own_state, result_stays, standing, test_state,
};
use crate::store::{Kind, Store};

/// A test that a model needs, as it is now.
#[derive(uniffi::Record, Clone, Debug, PartialEq)]
pub struct NeededTest {
    /// Stays the same however the model changes, such as `studies/shelf.json`. Copies of one part share a test by its id.
    pub id: String,
    /// In the person's words: "Holds a full shelf".
    pub title: String,
    /// The part it is about. `None` for the whole model.
    pub part: Option<String>,
    pub asks: TestAsks,
    /// What the numbers of a result have to keep. They are put beside kept numbers, so another limit needs no new run.
    pub limits: Vec<NeededLimit>,
    /// Stands for the question without its limits and without the model: loads, material, measures. A smaller load is seen by
    /// it. `None` when the question cannot be edited.
    pub asked: Option<Vec<u8>>,
    /// Stands for all that it reads of the model now, with the version of the code that works it out. `None` when the app has
    /// no way to test this yet.
    pub now: Option<Vec<u8>>,
    pub cost: TestCost,
}

#[derive(uniffi::Record, Clone, Debug, PartialEq)]
pub struct NeededLimit {
    /// The number it is on, by [`TestNumber::name`]. With several mixes of loads it holds for each of them.
    pub what: String,
    pub side: LimitSide,
    pub value: f64,
}

/// What a whole run found. A run that was stopped finds nothing.
#[derive(uniffi::Record, Clone, Debug, PartialEq)]
pub struct TestResult {
    pub met: StudyMet,
    /// One sentence: "The most stress is 12 MPa, of 40 MPa allowed."
    pub words: String,
    pub numbers: Vec<TestNumber>,
    /// Seconds since 1970.
    pub when: u64,
    pub took_milliseconds: u32,
    /// What came out that no number says, a sentence each.
    #[uniffi(default = [])]
    pub found: Vec<String>,
    /// What was taken for granted, a sentence each. It stays with the numbers, because they mean nothing without it.
    #[uniffi(default = [])]
    pub assumed: Vec<String>,
}

/// A number, and between which two the true one is as far as anybody can say.
#[derive(uniffi::Record, Clone, Debug, PartialEq)]
pub struct TestNumber {
    pub name: String,
    pub value: f64,
    pub unit: String,
    pub least: Option<f64>,
    pub most: Option<f64>,
    pub limit: Option<TestLimit>,
}

#[derive(uniffi::Record, Clone, Debug, PartialEq)]
pub struct TestLimit {
    pub side: LimitSide,
    pub value: f64,
}

/// One line of the list.
#[derive(uniffi::Record, Clone, Debug, PartialEq)]
pub struct ListedTest {
    pub test: NeededTest,
    pub state: TestState,
    /// Of the model as it is when the test passed, failed or is not clear, and of an older one when it is out of date.
    pub result: Option<TestResult>,
    /// The name that the result was worked out from.
    pub read: Option<Vec<u8>>,
    /// It would run now, asked or not.
    pub is_due: bool,
    /// It would run if somebody asked.
    pub is_due_when_asked: bool,
}

#[derive(uniffi::Record, Clone, Debug, PartialEq)]
pub struct TestedPart {
    /// `None` for the tests of the whole.
    pub part: Option<String>,
    pub tests: Vec<ListedTest>,
    pub count: TestCount,
    pub standing: PartStanding,
}

#[derive(uniffi::Record, Clone, Debug, PartialEq)]
pub struct Checklist {
    /// Every part in the order it was given, and then the whole if it has tests of its own.
    pub parts: Vec<TestedPart>,
    /// Studies without a limit. They have an answer and nothing to pass, so no count has them.
    pub questions: Vec<ListedTest>,
    pub count: TestCount,
    pub standing: PartStanding,
}

/// Every result that one project has on this device.
#[derive(uniffi::Object)]
pub struct TestRecord {
    store: Store,
    /// A file is read, changed and written again, by one at a time.
    turn: Mutex<()>,
}

/// Raise it when the layout of a file changes. Of an older file only what the person set aside is read, and its tests run again.
const LAYOUT: u8 = 2;
const ID: Identity = Identity { id: "tested", version: "1" };
/// Results by the name of what they read.
const READ: Identity = Identity { id: "tested-read", version: "1" };

#[derive(Default)]
struct Kept {
    is_set_aside: bool,
    /// The newest first, each with the name that it was worked out from.
    results: Vec<(Vec<u8>, TestResult)>,
}

#[uniffi::export]
impl TestRecord {
    /// `folder` is the project's own and outside its files.
    #[uniffi::constructor]
    pub fn new(folder: String) -> Result<Self, EngineError> {
        let store = Store::new(PathBuf::from(folder)).map_err(|e| EngineError::Internal { reason: e.to_string() })?;
        Ok(Self { store, turn: Mutex::new(()) })
    }

    /// Keeps what a whole run found. `read` is the name of the test when the run began, and not when it ended.
    pub fn keep(&self, id: &str, read: Vec<u8>, result: TestResult) -> Result<(), EngineError> {
        self.keep_found(&read, &result)?;
        self.change(id, |kept| {
            let older = std::mem::take(&mut kept.results);
            let stay = older.into_iter().enumerate().filter(|(place, (name, _))| result_stays(name, *place, &read)).map(|(_, one)| one);
            kept.results = std::iter::once((read.clone(), result)).chain(stay).collect();
        })
    }

    /// Leaves a test out, or takes it in again. Answers whether it was done: only the person may leave one out.
    pub fn set_aside(&self, id: &str, is_aside: bool, by: TestAsker) -> Result<bool, EngineError> {
        if is_aside && !may_set_aside(by) {
            return Ok(false);
        }
        self.change(id, |kept| kept.is_set_aside = is_aside)?;
        Ok(true)
    }

    /// How a model stands. `parts` are the names of all its parts, so that one without any test shows as well.
    pub fn checklist(&self, parts: Vec<String>, tests: Vec<NeededTest>) -> Checklist {
        let (questions, tests): (Vec<_>, Vec<_>) =
            tests.into_iter().partition(|test| test.limits.is_empty() && matches!(test.asks, TestAsks::Study { .. }));
        let mut whole = tests.iter().any(|test| test.part.as_ref().is_none_or(|part| !parts.contains(part)));
        // A model that is one shape has no named parts, and what is asked is asked of the whole.
        whole |= parts.is_empty();
        let mut listed: Vec<ListedTest> = tests.into_iter().map(|test| self.listed(test)).collect();
        let mut rows = Vec::with_capacity(parts.len() + 1);
        for part in &parts {
            let (own, rest) = listed.into_iter().partition(|one| one.test.part.as_ref() == Some(part));
            listed = rest;
            rows.push(tested(Some(part.clone()), own));
        }
        if whole {
            rows.push(tested(None, listed));
        }
        // A part that is there eight times has the same test eight times, and the whole counts it once.
        let mut seen = HashSet::new();
        let count = rows.iter().fold(TestCount::default(), |count, row| {
            let own: Vec<TestState> = row.tests.iter().filter(|one| seen.insert(one.test.id.as_str())).map(|one| one.state).collect();
            // A row is bare only when it has no test at all.
            let bare = row.count.bare;
            count_together(count, TestCount { bare, ..count_part(&own) })
        });
        // A question about a part that is there eight times is one question.
        let mut asked = HashSet::new();
        let questions = questions.into_iter().filter(|test| asked.insert(test.id.clone())).map(|test| self.listed(test)).collect();
        Checklist { parts: rows, questions, count, standing: standing(count) }
    }
}

fn tested(part: Option<String>, tests: Vec<ListedTest>) -> TestedPart {
    let states: Vec<TestState> = tests.iter().map(|one| one.state).collect();
    let count = count_part(&states);
    TestedPart { part, tests, count, standing: standing(count) }
}

impl TestRecord {
    fn listed(&self, test: NeededTest) -> ListedTest {
        let mut kept = self.read(&test.id);
        // Another test may have asked the same: a copy that is a part of its own now, or one with another name.
        if let Some(now) = test.now.as_ref().filter(|now| kept.results.iter().all(|(name, _)| name != *now)) {
            kept.results.extend(self.found(now).map(|result| (now.clone(), result)));
        }
        kept.results.iter_mut().for_each(|(_, result)| judge(&test, result));
        let known = TestKnown { now: test.now.as_deref(), is_set_aside: kept.is_set_aside };
        let named: Vec<(&[u8], StudyMet)> = kept.results.iter().map(|(name, result)| (name.as_slice(), result.met)).collect();
        let state = test_state(&known, &named);
        let state = if test.asks == TestAsks::Rule { own_state(state) } else { state };
        // The result that the state speaks of: the one of the model as it is, or else the newest.
        let at = named.iter().position(|(name, _)| Some(*name) == known.now).unwrap_or(0);
        let (read, result) = (at < kept.results.len()).then(|| kept.results.swap_remove(at)).unzip();
        ListedTest {
            state,
            result,
            read,
            is_due: is_due(state, test.cost, false),
            is_due_when_asked: is_due(state, test.cost, true),
            test,
        }
    }

    /// What anybody found under this name, whichever test it was for: a name has all that was read and how it was worked out.
    pub(super) fn found(&self, read: &[u8]) -> Option<TestResult> {
        let id = hex(read);
        self.store.read(Kind::Tested, key(READ, &id), |bytes| decode(&id, bytes))?.results.pop().map(|(_, result)| result)
    }

    pub(super) fn keep_found(&self, read: &[u8], result: &TestResult) -> Result<(), EngineError> {
        let id = hex(read);
        let kept = Kept { is_set_aside: false, results: vec![(read.to_vec(), result.clone())] };
        self.write(READ, &id, &kept)
    }

    fn write(&self, by: Identity, id: &str, kept: &Kept) -> Result<(), EngineError> {
        self.store.write(Kind::Tested, key(by, id), &encode(id, kept)).map_err(|e| EngineError::Internal { reason: e.to_string() })
    }

    fn change(&self, id: &str, how: impl FnOnce(&mut Kept)) -> Result<(), EngineError> {
        let _turn = self.turn.lock().unwrap_or_else(PoisonError::into_inner);
        let mut kept = self.read(id);
        how(&mut kept);
        self.write(ID, id, &kept)
    }

    fn read(&self, id: &str) -> Kept {
        self.store.read(Kind::Tested, key(ID, id), |bytes| decode(id, bytes)).unwrap_or_default()
    }
}

fn key(by: Identity, id: &str) -> ShapeKey {
    use std::hash::Hash as _;
    let mut hasher = KeyHasher::new(by);
    id.hash(&mut hasher);
    hasher.key()
}

fn encode(id: &str, kept: &Kept) -> Vec<u8> {
    let mut w = Writer::default();
    w.u8(LAYOUT);
    w.bytes(id.as_bytes());
    w.u8(u8::from(kept.is_set_aside));
    w.list(&kept.results, |w, (name, result)| {
        // Every field is named, so that a new one cannot be forgotten here.
        let TestResult { met, words, numbers, when, took_milliseconds, found, assumed } = result;
        w.bytes(name);
        w.u8(match met {
            StudyMet::Yes => 0,
            StudyMet::No => 1,
            StudyMet::TooClose => 2,
        });
        w.bytes(words.as_bytes());
        w.list(numbers, |w, number| {
            let TestNumber { name, value, unit, least, most, limit } = number;
            w.bytes(name.as_bytes());
            w.f64(*value);
            w.bytes(unit.as_bytes());
            w.option(least, |w, least| w.f64(*least));
            w.option(most, |w, most| w.f64(*most));
            w.option(limit, |w, limit| {
                w.u8(u8::from(limit.side == LimitSide::Above));
                w.f64(limit.value);
            });
        });
        w.u64(*when);
        w.u32(*took_milliseconds);
        for sentences in [found, assumed] {
            w.list(sentences, |w, sentence| w.bytes(sentence.as_bytes()));
        }
    });
    w.0
}

fn flag(r: &mut Reader<'_>) -> Option<bool> {
    match r.u8()? {
        0 => Some(false),
        1 => Some(true),
        _ => None,
    }
}

fn decode(id: &str, bytes: &[u8]) -> Option<Kept> {
    let mut r = Reader(bytes);
    let layout = r.u8()?;
    if !(1..=LAYOUT).contains(&layout) || r.text()? != id {
        return None;
    }
    let is_set_aside = flag(&mut r)?;
    if layout < LAYOUT {
        return Some(Kept { is_set_aside, results: Vec::new() });
    }
    let results = r.list(8, |r| {
        let name = r.bytes()?.to_vec();
        let met = match r.u8()? {
            0 => StudyMet::Yes,
            1 => StudyMet::No,
            2 => StudyMet::TooClose,
            _ => return None,
        };
        let words = r.text()?;
        let numbers = r.list(8, |r| {
            Some(TestNumber {
                name: r.text()?,
                value: r.f64()?,
                unit: r.text()?,
                least: r.option(Reader::f64)?,
                most: r.option(Reader::f64)?,
                limit: r.option(|r| {
                    let side = if flag(r)? { LimitSide::Above } else { LimitSide::Below };
                    Some(TestLimit { side, value: r.f64()? })
                })?,
            })
        })?;
        let (when, took_milliseconds) = (r.u64()?, r.u32()?);
        let (found, assumed) = (r.list(8, Reader::text)?, r.list(8, Reader::text)?);
        Some((name, TestResult { met, words, numbers, when, took_milliseconds, found, assumed }))
    })?;
    r.0.is_empty().then_some(Kept { is_set_aside, results })
}
