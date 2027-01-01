//! Bringing two versions of a project together. What is not in both is settled by `settle`: by value in Tau's own files, by
//! line in a text, and otherwise by file.

use std::collections::{BTreeMap, BTreeSet};
use std::ops::Range;

use serde_json::{Map, Value};
use similar::{Algorithm, DiffOp, capture_diff_slices};
use tau_git_engine::object::Mode;
use tau_git_engine::tree::Side;
use tau_git_engine::{Kind, Objects};

use super::HistoryError;
use super::repository::Repository;
use crate::bom::file::{FILE, Facts, evened, unevened};
use crate::protocol::{Settled, OldLines, settle, lines_meet};
use crate::shared;

pub(super) type Files = BTreeMap<Vec<u8>, Side>;

/// What this device changed and is not shown, because the cloud has something else there.
#[derive(Clone, Debug, PartialEq, Eq, PartialOrd, Ord, uniffi::Record)]
pub struct SetAside {
    pub path: String,
    /// The value it is about, for a file of values.
    pub value: Option<String>,
}

/// What a clash leaves behind.
#[derive(Clone, Copy, PartialEq, Eq)]
pub(super) enum Leave {
    /// The cloud's.
    Cloud,
    /// Something neither side has. Two earlier versions that contradict each other are no base to compare with, so
    /// whoever changed the same thing since is asked.
    Neither,
}

/// Not in any text, and no value.
const NEITHER: &str = "\0neither\0\n";

/// The files of both, and what this device changed that is not in them.
pub(super) fn merge(repository: &Repository, base: &Files, cloud: &Files, mine: &Files, leave: Leave) -> Result<(Files, Vec<SetAside>), HistoryError> {
    let mut merged = Files::new();
    let mut clashes = Vec::new();
    let paths: BTreeSet<&Vec<u8>> = cloud.keys().chain(mine.keys()).collect();
    for path in paths {
        let sides = [base.get(path), cloud.get(path), mine.get(path)];
        let [old, theirs, ours] = sides;
        let side = match settle(theirs != old, ours != old, theirs == ours) {
            Settled::Cloud => theirs.copied(),
            Settled::Mine => ours.copied(),
            Settled::Clash => {
                let name = String::from_utf8_lossy(path).into_owned();
                match both(repository, &name, sides, leave)? {
                    Some((side, values)) => {
                        clashes.extend(values.into_iter().map(|value| SetAside { path: name.clone(), value }));
                        side
                    }
                    None => {
                        clashes.push(SetAside { path: name, value: None });
                        theirs.copied()
                    }
                }
            }
        };
        if let Some(side) = side {
            merged.insert(path.clone(), side);
        }
    }
    // A name is a file on one side and a folder on the other.
    let blocked: Vec<Vec<u8>> = merged.keys().filter(|path| cloud.get(*path).is_none() && !fits(path, &merged)).cloned().collect();
    for path in blocked {
        merged.remove(&path);
        clashes.push(SetAside { path: String::from_utf8_lossy(&path).into_owned(), value: None });
    }
    Ok((merged, clashes))
}

/// Whether no file has the name of a folder this one is in, and this one has not the name of a folder.
fn fits(path: &[u8], files: &Files) -> bool {
    let inside: Vec<u8> = path.iter().copied().chain(*b"/").collect();
    let is_folder = files.range(inside.clone()..).next().is_some_and(|(other, _)| other.starts_with(&inside));
    let is_in_file = path.iter().enumerate().filter(|(_, byte)| **byte == b'/').any(|(at, _)| files.contains_key(&path[..at]));
    !is_folder && !is_in_file
}

/// A file that both changed, from what is in it, with the values that clash. `None` when only one can be shown whole.
type Both = Option<(Option<Side>, Vec<Option<String>>)>;

fn both(repository: &Repository, path: &str, sides: [Option<&Side>; 3], leave: Leave) -> Result<Both, HistoryError> {
    if sides.iter().flatten().any(|side| !matches!(side.mode, Mode::File | Mode::Program | Mode::GroupFile)) {
        return Ok(None);
    }
    let read = |side: Option<&Side>| side.map(|side| repository.need_kind(&side.id, Kind::Blob)).transpose();
    let texts = [read(sides[0])?, read(sides[1])?, read(sides[2])?];
    let data = if path == "tau.json" || path == FILE || path.starts_with(".tau/parameters/") {
        records(path, &texts, leave)
    } else if let [old, Some(cloud), Some(mine)] = &texts {
        // Added on both sides, all of it is new on both.
        lines(old.as_deref().unwrap_or_default(), cloud, mine, leave).map(|(data, clashed)| (Some(data), if clashed { vec![None] } else { vec![] }))
    } else {
        None
    };
    let Some((data, clashes)) = data else { return Ok(None) };
    let mode = sides[1].or(sides[2]).map_or(Mode::File, |side| side.mode);
    let side = data.map(|data| Ok::<_, HistoryError>(Side { mode, id: repository.store(Kind::Blob, &data)? })).transpose()?;
    Ok(Some((side, clashes)))
}

struct Hunk<'a> {
    span: OldLines,
    new: &'a [&'a [u8]],
}

fn split(text: &[u8]) -> Vec<&[u8]> {
    text.split_inclusive(|byte| *byte == b'\n').collect()
}

fn hunks<'a>(old: &[&[u8]], new: &'a [&'a [u8]]) -> Vec<Hunk<'a>> {
    let mut found: Vec<(Range<usize>, Range<usize>)> = Vec::new();
    for operation in capture_diff_slices(Algorithm::Myers, old, new) {
        if matches!(operation, DiffOp::Equal { .. }) {
            continue;
        }
        let (before, after) = (operation.old_range(), operation.new_range());
        match found.last_mut() {
            Some(last) if last.0.end == before.start && last.1.end == after.start => (last.0.end, last.1.end) = (before.end, after.end),
            _ => found.push((before, after)),
        }
    }
    found.into_iter().map(|(before, after)| Hunk { span: OldLines { start: before.start as u32, end: before.end as u32 }, new: &new[after] }).collect()
}

/// A text with the changes that two made to an older one. Where both changed the same lines the first one's are taken.
#[uniffi::export]
pub fn bring_text(old: &str, first: &str, other: &str) -> String {
    lines(old.as_bytes(), first.as_bytes(), other.as_bytes(), Leave::Cloud)
        .and_then(|(text, _)| String::from_utf8(text).ok())
        .unwrap_or_else(|| first.to_owned())
}

/// The text with the changes of both, and whether one of this device's is missing. `None` when it is no text.
fn lines(old: &[u8], cloud: &[u8], mine: &[u8], leave: Leave) -> Option<(Vec<u8>, bool)> {
    if [old, cloud, mine].iter().any(|text| text.contains(&0) && !text.windows(NEITHER.len()).any(|part| part == NEITHER.as_bytes())) {
        return None;
    }
    let [old, cloud, mine] = [old, cloud, mine].map(split);
    let mut taken = hunks(&old, &cloud);
    let neither = [NEITHER.as_bytes()];
    let mut clashed = false;
    for change in hunks(&old, &mine) {
        let met: Vec<usize> = (0..taken.len()).filter(|at| lines_meet(taken[*at].span, change.span)).collect();
        match met.as_slice() {
            [] => taken.push(change),
            [one] if taken[*one].span == change.span && taken[*one].new == change.new => {}
            _ => {
                clashed = true;
                if leave == Leave::Neither {
                    met.iter().for_each(|at| taken[*at].new = &neither);
                }
            }
        }
    }
    taken.sort_by_key(|hunk| hunk.span);
    let mut text: Vec<u8> = Vec::new();
    let mut at = 0;
    for hunk in &taken {
        // The last line of a text may have no end, and what follows it now is a line of its own.
        for line in old[at..hunk.span.start as usize].iter().chain(hunk.new) {
            add(&mut text, line);
        }
        at = hunk.span.end as usize;
    }
    old[at..].iter().for_each(|line| add(&mut text, line));
    Some((text, clashed))
}

fn add(text: &mut Vec<u8>, line: &[u8]) {
    if text.last().is_some_and(|byte| *byte != b'\n') {
        text.push(b'\n');
    }
    text.extend_from_slice(line);
}

/// `None` when the file is gone.
type Text = Option<Vec<u8>>;

/// What a project says of its pieces with the changes that two made to an older one, word by word. Where both changed the same
/// word, or one cannot be read, the first one's is taken. `None` is no file.
#[uniffi::export]
pub fn bring_facts(old: Option<Vec<u8>>, first: Option<Vec<u8>>, other: Option<Vec<u8>>) -> Option<Vec<u8>> {
    join_facts(old, first.clone(), other).unwrap_or(first)
}

/// The same, and `None` when one cannot be read.
pub(crate) fn join_facts(old: Option<Vec<u8>>, first: Option<Vec<u8>>, other: Option<Vec<u8>>) -> Option<Option<Vec<u8>>> {
    records(FILE, &[old, first, other], Leave::Cloud).map(|(text, _)| text)
}

/// The same for an idea that is taken in, `None` when somebody has to choose: both changed the same word, or one cannot be read.
pub(crate) fn meet_facts(old: Option<Vec<u8>>, first: Option<Vec<u8>>, other: Option<Vec<u8>>) -> Option<Option<Vec<u8>>> {
    records(FILE, &[old, first, other], Leave::Cloud).filter(|(_, clashes)| clashes.is_empty()).map(|(text, _)| text)
}

/// The facts of a project, word by word. `None` when one cannot be read.
fn facts(texts: &[Text; 3], leave: Leave) -> Option<(Text, Vec<Option<String>>)> {
    let read = |text: &Text| Facts::read(text.as_deref()).ok();
    let [old, cloud, mine] = evened([read(&texts[0])?, read(&texts[1])?, read(&texts[2])?]);
    let mut clashes = Vec::new();
    let merged = value(Some(&old), Some(&cloud), Some(&mine), leave, &mut Vec::new(), &mut clashes)?;
    let text = unevened(merged).map(|merged| shared::text(&merged));
    Facts::read(text.as_deref()).is_ok().then_some((text, clashes))
}

/// `tau.json`, `bom.json` or a file of values, field by field. `None` when one cannot be read, or the two make none that can.
fn records(path: &str, texts: &[Text; 3], leave: Leave) -> Option<(Text, Vec<Option<String>>)> {
    if path == FILE {
        return facts(texts, leave);
    }
    let is_values = path != "tau.json";
    let read = |text: &Text| match text {
        Some(text) => shared::object(text),
        // Without a file, a model has its own values.
        None if is_values => shared::object(shared::NO_VALUES.as_bytes()),
        None => Some(Map::new()),
    };
    let [old, cloud, mine] = [read(&texts[0])?, read(&texts[1])?, read(&texts[2])?].map(Value::Object);
    let mut clashes = Vec::new();
    let merged = value(Some(&old), Some(&cloud), Some(&mine), leave, &mut Vec::new(), &mut clashes)?;
    let data = shared::text(&merged);
    let is_right = leave == Leave::Neither || if is_values { shared::read_values(data.clone()).is_some() } else { shared::read_manifest(data.clone()).is_some() };
    let is_empty = is_values && shared::object(shared::NO_VALUES.as_bytes()).map(Value::Object).as_ref() == Some(&merged);
    is_right.then_some((if is_empty { None } else { Some(data) }, clashes))
}

fn value(old: Option<&Value>, cloud: Option<&Value>, mine: Option<&Value>, leave: Leave, place: &mut Vec<String>, clashes: &mut Vec<Option<String>>) -> Option<Value> {
    match (settle(cloud != old, mine != old, cloud == mine), cloud, mine) {
        (Settled::Cloud, ..) => cloud.cloned(),
        (Settled::Mine, ..) => mine.cloned(),
        (Settled::Clash, Some(Value::Object(theirs)), Some(Value::Object(ours))) => {
            let mut merged = Map::new();
            for name in theirs.keys().chain(ours.keys().filter(|name| !theirs.contains_key(*name))) {
                place.push(name.clone());
                if let Some(value) = value(old.and_then(|old| old.get(name)), theirs.get(name), ours.get(name), leave, place, clashes) {
                    merged.insert(name.clone(), value);
                }
                place.pop();
            }
            Some(Value::Object(merged))
        }
        (Settled::Clash, ..) => {
            clashes.push(place.last().cloned());
            match leave {
                Leave::Cloud => cloud.cloned(),
                Leave::Neither => Some(NEITHER.into()),
            }
        }
    }
}
