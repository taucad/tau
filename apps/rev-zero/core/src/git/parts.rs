//! The parts of the warehouse where two versions of a project are brought together. A copy is no text to be merged line by line,
//! and the lock file says of whole groups of parts what holds (docs/decisions/warehouse.md, D733).
//!
//! Nothing here decides: `protocol/part_meet.rs` says which side's parts are taken and what is asked, and `merge.rs` settles
//! everything else.

use std::collections::{BTreeSet, HashSet, VecDeque};
use std::sync::Arc;

use tau_git_engine::object::{Commit, Mode};
use tau_git_engine::tree::Side;
use tau_git_engine::{Kind, Objects};

use super::HistoryError;
use super::merge::{Files, Leave, SetAside, merge};
use super::record::Versions;
use super::repository::Repository;
use crate::engine::ProjectFile;
use crate::protocol::{PartFile, PartHash, PartSide};
use crate::warehouse::pin::{hash_of, pin_of};
use crate::warehouse::remote::{Found, PartsSource, count};
use crate::warehouse::store::{self, LOCK, Lock, PartUse, PartsQuestion, Tree, is_copy, package_of};

/// Two versions as one.
pub(super) struct Together {
    pub files: Files,
    pub clashes: Vec<SetAside>,
    /// The groups of parts among the clashes. `mine` and `theirs` are as they were given.
    pub questions: Vec<PartsQuestion>,
}

/// The files of a version as the warehouse reads them.
struct Held<'a> {
    repository: &'a Repository,
    files: &'a Files,
}

impl Tree for Held<'_> {
    fn paths(&self) -> Vec<String> {
        let files = self.files.iter().filter(|(_, side)| is_file(side));
        files.filter_map(|(path, _)| String::from_utf8(path.clone()).ok()).collect()
    }

    fn digest(&self, path: &str) -> Option<PartHash> {
        self.read(path).map(|bytes| hash_of(&bytes))
    }

    fn read(&self, path: &str) -> Option<Vec<u8>> {
        let side = self.files.get(path.as_bytes()).filter(|side| is_file(side))?;
        self.repository.need_kind(&side.id, Kind::Blob).ok()
    }
}

fn is_file(side: &Side) -> bool {
    matches!(side.mode, Mode::File | Mode::Program | Mode::GroupFile)
}

fn is_parts(path: &[u8]) -> bool {
    std::str::from_utf8(path).is_ok_and(is_copy)
}

pub(super) fn without_copies(files: &Files) -> Files {
    files.iter().filter(|(path, _)| !is_parts(path)).map(|(path, side)| (path.clone(), *side)).collect()
}

impl Versions {
    /// The files of both, and what this device changed that is not in them.
    pub(super) fn together(&self, base: &Files, cloud: &Files, mine: &Files, leave: Leave) -> Result<Together, HistoryError> {
        let lock = LOCK.as_bytes();
        if ![base, cloud, mine].into_iter().any(|files| files.contains_key(lock)) {
            let (files, clashes) = merge(&self.repository, base, cloud, mine, leave)?;
            return Ok(Together { files, clashes, questions: Vec::new() });
        }
        let (mut files, mut clashes) =
            merge(&self.repository, &without_copies(base), &without_copies(cloud), &without_copies(mine), leave)?;
        let held = |files| Held { repository: &self.repository, files };
        let joined = held(&files);
        let mut uses = store::uses(&joined);
        uses.extend(self.uses_beside());
        let met = store::meet(&held(base), &held(mine), &held(cloud), &joined, &uses, &[]);
        let copies = |files: &Files| -> Files {
            files.iter().filter(|(path, _)| is_parts(path)).map(|(path, side)| (path.clone(), *side)).collect()
        };
        let mut questions = Vec::new();
        let copies = match met {
            // A list that cannot be read is joined with none. The cloud's stays, and the person is asked if there is anything to ask.
            Err(_) => {
                let (old, theirs, ours) = (copies(base), copies(cloud), copies(mine));
                if theirs == old {
                    ours
                } else {
                    if ours != old && ours != theirs {
                        clashes.push(SetAside { path: LOCK.to_owned(), value: None });
                    }
                    theirs
                }
            }
            Ok(mut met) => {
                questions = met.questions;
                let about = questions.iter().filter_map(|question| question.parts.first());
                clashes.extend(about.map(|part| SetAside { path: LOCK.to_owned(), value: Some(part.clone()) }));
                if leave == Leave::Neither {
                    // Two earlier versions contradict each other here, so neither says what later ones began from.
                    let asked = |name: &String| questions.iter().any(|question| question.parts.contains(name));
                    met.lock.lines.retain(|line| !asked(&line.name));
                    met.lock.needs.retain(|need| !asked(&need.by));
                }
                let mut copies = Files::new();
                for (path, side) in met.files {
                    let from = match side {
                        Some(PartSide::Mine) => mine,
                        Some(PartSide::Theirs) => cloud,
                        None => continue,
                    };
                    if let Some(side) = from.get(path.as_bytes()) {
                        copies.insert(path.into_bytes(), *side);
                    }
                }
                let id = self.repository.store(Kind::Blob, met.lock.text().as_bytes())?;
                copies.insert(lock.to_vec(), Side { mode: Mode::File, id });
                copies
            }
        };
        // A copy may come where the other side has a file with the name of its folder, or a folder with its name.
        let within = |inner: &[u8], outer: &[u8]| inner.strip_prefix(outer).is_some_and(|rest| rest.starts_with(b"/"));
        let blocked = files.keys().filter(|path| path.starts_with(b"parts"));
        let blocked = blocked.filter(|path| copies.keys().any(|copy| within(copy, path) || within(path, copy)));
        for path in blocked.cloned().collect::<Vec<_>>() {
            files.remove(&path);
            clashes.push(SetAside { path: String::from_utf8_lossy(&path).into_owned(), value: None });
        }
        files.extend(copies);
        Ok(Together { files, clashes, questions })
    }

    /// What stands beside the model on this device. No other device has that, and no version, so it is read from the files that the
    /// app writes of its scene.
    fn uses_beside(&self) -> Vec<PartUse> {
        const SCENE: &str = ".tau/scene";
        let Ok(folder) = std::fs::read_dir(self.project.join(SCENE)) else { return Vec::new() };
        let files = folder.flatten().filter_map(|entry| {
            let name = entry.file_name().into_string().ok().filter(|name| name.ends_with(".usda"))?;
            Some((format!("{SCENE}/{name}"), std::fs::read(entry.path()).ok()?))
        });
        store::uses(&files.collect::<store::Files>())
    }
}

#[uniffi::export]
impl Versions {
    /// The project's own parts as its newest saved version has them, for adding them to another project. `name` is what the project
    /// is called and `project` its id in Tau, whether Tau has it or not. A change that is not saved is not in it.
    pub fn parts_source(&self, name: String, project: String) -> Result<Arc<PartsSource>, HistoryError> {
        let mut state = self.state();
        let head = self.catch_up(&mut state)?;
        let held = Held { repository: &self.repository, files: &state.files };
        let mut found = Found::default();
        for (path, side) in &state.files {
            let Ok(path) = String::from_utf8(path.clone()) else { continue };
            if found.see(&path, is_file(side)) && let Some(bytes) = held.read(&path) {
                found.files.insert(path, bytes);
            }
        }
        found.counted = Some(count(head, |version| Ok::<_, HistoryError>(self.repository.need_kind(&version, Kind::Commit)?.to_vec()))?);
        let source = PartsSource::of_project(name, &project, found);
        source.map(Arc::new).ok_or_else(|| HistoryError::Damaged("the project's id is not one".to_owned()))
    }

    /// The files of a part as they were added, from the newest saved version that has them so. Empty if none has. It is for putting a
    /// part back that the scene's own history does not have, on a device that got the project from another.
    // ponytail: reads version after version until one fits. Fine for some thousand, and it is asked once for a broken part.
    pub fn copies_of(&self, part: String) -> Result<Vec<ProjectFile>, HistoryError> {
        let mut state = self.state();
        let head = self.catch_up(&mut state)?;
        let now = Held { repository: &self.repository, files: &state.files };
        let Some(lock) = now.read(LOCK).and_then(|bytes| Lock::read(&bytes).ok()) else { return Ok(Vec::new()) };
        let line = lock.lines.iter().find(|line| line.name == part);
        let Some(pin) = line.and_then(|line| line.pin()) else { return Ok(Vec::new()) };
        let needs: Vec<_> = lock.needs.iter().filter(|need| need.by == part).filter_map(|need| Some((need.name.clone(), need.pin?))).collect();
        let (mut seen, mut next, mut tried) = (HashSet::from([head]), VecDeque::from([head]), BTreeSet::new());
        while let Some(version) = next.pop_front() {
            let files = self.files_of(version)?;
            let of_part = files.iter().filter(|(path, _)| {
                let place = std::str::from_utf8(path).ok().filter(|path| is_copy(path)).and_then(package_of);
                place.is_some_and(|(place, _)| place == part)
            });
            let of_part: Files = of_part.map(|(path, side)| (path.clone(), *side)).collect();
            if tried.insert(of_part.values().map(|side| side.id.0).collect::<Vec<_>>()) {
                let held = Held { repository: &self.repository, files: &of_part };
                let read: Vec<(String, Vec<u8>)> = held.paths().into_iter().filter_map(|path| Some((held.read(&path)?, path))).map(|(bytes, path)| (path, bytes)).collect();
                let listed = read.iter().filter_map(|(path, bytes)| Some(PartFile { name: package_of(path)?.1.to_owned(), hash: hash_of(bytes) }));
                if pin_of(&listed.collect::<Vec<_>>(), &needs) == pin {
                    return Ok(read.into_iter().map(|(path, bytes)| ProjectFile { path, bytes: Some(bytes) }).collect());
                }
            }
            let data = self.repository.need_kind(&version, Kind::Commit)?;
            next.extend(Commit::parse(&data)?.parents().filter(|parent| seen.insert(*parent)));
        }
        Ok(Vec::new())
    }
}
