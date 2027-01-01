//! Bringing in what other devices made: the version that both together become, and then the project's files.
//!
//! The order is proved (`libs/git-engine`, and `specs/sync`): the version is noted, the files are written, and only then is
//! it the newest here. Whatever stops in between is done again from the note.

use std::collections::{BTreeSet, HashSet};
use std::fs;

use serde_json::json;
use tau_git_engine::commit::{Draft, Person};
use tau_git_engine::object::{Commit, Mode, is_unsafe_name};
use tau_git_engine::tree::{Side, edit};
use tau_git_engine::{Kind, MemoryObjects, ObjectId, Objects, history};

use super::HistoryError;
use super::disk::link;
use super::merge::{SetAside, Files, Leave};
use super::record::{Change, START, State, VersionAuthor, Versions, is_own};
use super::repository::write_new;
use crate::engine::{ENTRY, ProjectFile};
use crate::protocol::{ArrivalFault, ArrivalStep, arrival_step, common, description_fault, start_fault, start_kind};
use crate::shared::{read_manifest, write_manifest};
use crate::version::MANIFEST;

/// Goes before a clash in the message of the version that has it. The version it was set aside from is a parent.
pub(super) const ASIDE: &str = "Set-aside: ";

#[derive(Clone, Debug, uniffi::Enum)]
pub enum Meeting {
    /// This device has it all already.
    Nothing,
    /// Nothing changed here since, so the project becomes that version.
    Take,
    /// Both changed. This is the version of both, which lacks only a signature.
    Merge { content: Vec<u8>, clashes: Vec<SetAside> },
}

/// A project as a repository elsewhere has it in one version.
#[derive(Clone, Debug, uniffi::Record)]
pub struct Found {
    pub files: Vec<ProjectFile>,
    /// The file the model starts in.
    pub start: String,
}

/// What others changed in a repository elsewhere.
#[derive(Clone, Debug, uniffi::Record)]
pub struct Elsewhere {
    /// The last version there that the project's own work contains.
    pub before: Found,
    pub now: Found,
    /// What the project sent since, if that went to another branch. It may have been taken in from there.
    pub sent: Option<Found>,
}

#[derive(Clone, Debug, uniffi::Record)]
pub struct Landed {
    pub version: String,
    /// It is a version of its own, which other devices do not have.
    pub is_merge: bool,
    pub changes: Vec<Change>,
}

/// How a project of another device arrived.
#[derive(Clone, Debug, PartialEq, Eq, uniffi::Enum)]
pub enum Arrival {
    /// All of it is here, and the model starts in that file.
    Opens { name: String, start: String },
    /// All of it is here, and this is wrong with one of its files.
    Refused { file: String, fault: ArrivalFault },
}

/// The version that a project's files are. Only `Versions::arrive` makes one, once they are written, and only from one is
/// anything said about the project.
struct Here(ObjectId);

#[uniffi::export]
impl Versions {
    /// Make a project that was fetched, and has nothing of this device in it, the cloud's newest version. Whatever stopped
    /// before is finished first.
    pub fn arrive(&self) -> Result<Arrival, HistoryError> {
        loop {
            // A cloud that was never heard of is an error, and not a project without files.
            let cloud = self.repository.cloud()?.ok_or_else(|| HistoryError::Damaged("nothing was brought in".into()))?;
            let head = self.repository.head()?;
            match arrival_step(self.is_landing()?, self.holds(head, cloud)?) {
                ArrivalStep::Note => self.note(None)?,
                ArrivalStep::Write => _ = self.land()?,
                ArrivalStep::Read => return self.described(Here(head)),
            }
        }
    }

    /// What this project and the cloud's newest version become together. `whole` takes the cloud's as it is, because the two
    /// did not make a model that works; everything this device changed is a clash then.
    pub fn meet(&self, whole: bool, author: &VersionAuthor, now: u64) -> Result<Meeting, HistoryError> {
        let mut state = self.state();
        let head = self.catch_up(&mut state)?;
        let Some(cloud) = self.repository.cloud()? else { return Ok(Meeting::Nothing) };
        if self.holds(head, cloud)? {
            return Ok(Meeting::Nothing);
        }
        if self.holds(cloud, head)? {
            return Ok(Meeting::Take);
        }
        self.both(&state, head, cloud, whole, author, now)
    }

    /// What this project and a repository elsewhere become together, whose history is not this one's. The version of both is
    /// noted and written like any other. What the repository had and has goes into this history, so that a question about
    /// it can be asked and answered as any other.
    pub fn meet_elsewhere(&self, news: &Elsewhere, whole: bool, author: &VersionAuthor, now: u64) -> Result<Meeting, HistoryError> {
        let mut state = self.state();
        let head = self.catch_up(&mut state)?;
        let mine = state.files.get(MANIFEST.as_bytes()).map(|side| self.repository.need_kind(&side.id, Kind::Blob)).transpose()?;
        let manifest = mine.as_ref().and_then(|bytes| read_manifest(bytes.clone()));
        let take = |found: &Found| -> Result<Files, HistoryError> {
            let mut files = Files::new();
            for file in &found.files {
                let Some(bytes) = &file.bytes else { continue };
                if !is_own(file.path.as_bytes()) {
                    files.insert(file.path.clone().into_bytes(), Side { mode: Mode::File, id: self.repository.store(Kind::Blob, bytes)? });
                }
            }
            // Rev0 describes every project, and the repository may not have it. It says the same then, but for where it starts.
            let is_described = found.files.iter().any(|file| file.path == MANIFEST && file.bytes.clone().and_then(read_manifest).is_some());
            if let Some(manifest) = manifest.as_ref().filter(|_| !is_described) {
                let bytes = write_manifest(manifest.name.clone(), found.start.clone(), mine.clone());
                files.insert(MANIFEST.into(), Side { mode: Mode::File, id: self.repository.store(Kind::Blob, &bytes)? });
            }
            Ok(files)
        };
        let (mut before, theirs) = (take(&news.before)?, take(&news.now)?);
        if let Some(sent) = &news.sent {
            let sent = take(sent)?;
            let paths: BTreeSet<Vec<u8>> = before.keys().chain(sent.keys()).cloned().collect();
            for path in paths {
                match common(before.get(&path), sent.get(&path), theirs.get(&path)).copied() {
                    Some(side) => drop(before.insert(path, side)),
                    None => drop(before.remove(&path)),
                }
            }
        }
        let person = Person { name: "GitHub", mail: "noreply@github.com", time: now, zone: 0 };
        let keep = |tree: ObjectId, parents: &[ObjectId], message: &str| -> Result<ObjectId, HistoryError> {
            self.repository.store(Kind::Commit, &Draft { tree, parents, author: person, committer: person, message }.write()?)
        };
        let start = self.repository.store(Kind::Commit, &START.write()?)?;
        let before = keep(self.tree(&before)?, &[start], "What the repository had\n")?;
        let theirs = keep(self.tree(&theirs)?, &[before], "What the repository has now\n")?;
        // Nothing in it is new. It says that the project began from there.
        let tree = Commit::parse(&self.repository.need_kind(&head, Kind::Commit)?)?.tree;
        let mine = keep(tree, &[head, before], "Begin from what the repository had\n")?;
        let meeting = self.both(&state, mine, theirs, whole, author, now)?;
        // It was brought in before, and the app ended before it wrote that down.
        let is_known = match &meeting {
            Meeting::Merge { content, clashes } => clashes.is_empty() && Commit::parse(content)?.tree == tree,
            _ => false,
        };
        Ok(if is_known { Meeting::Nothing } else { meeting })
    }

    /// Note what the files become next: the version of both, or without one the cloud's newest.
    pub fn note(&self, merge: Option<Vec<u8>>) -> Result<(), HistoryError> {
        let mut state = self.state();
        let head = self.catch_up(&mut state)?;
        let target = match merge {
            Some(commit) => self.repository.store(Kind::Commit, &commit)?,
            None => self.repository.cloud()?.ok_or_else(|| HistoryError::Damaged("nothing was brought in".into()))?,
        };
        // Another version may have become the newest meanwhile, and would be undone.
        if !self.holds(target, head)? {
            return Err(HistoryError::Stale);
        }
        self.repository.set_target(Some(target))
    }

    /// Whether the cloud's newest version, as far as it is here, has something this device's has not.
    pub fn is_behind(&self) -> Result<bool, HistoryError> {
        let Some(cloud) = self.repository.cloud()? else { return Ok(false) };
        Ok(!self.holds(self.repository.head()?, cloud)?)
    }

    /// Whether this device's newest version has something the cloud's had not when it was last heard of.
    pub fn is_ahead(&self) -> Result<bool, HistoryError> {
        let Some(cloud) = self.repository.cloud()? else { return Ok(true) };
        Ok(!self.holds(cloud, self.repository.head()?)?)
    }

    /// Forget what the cloud has. The project goes on as another one there, because this one was deleted.
    pub fn leave_cloud(&self) -> Result<(), HistoryError> {
        self.repository.unset_cloud()
    }

    /// Whether files of a noted version are still to be written.
    pub fn is_landing(&self) -> Result<bool, HistoryError> {
        Ok(self.repository.target()?.is_some())
    }

    /// Write the files of the version that was noted, and make it the newest. `None` when none was.
    pub fn land(&self) -> Result<Option<Landed>, HistoryError> {
        let mut state = self.state();
        let head = self.catch_up(&mut state)?;
        let Some(target) = self.repository.target()? else { return Ok(None) };
        let files = self.files_of(target)?;
        let changed: Vec<&Vec<u8>> = {
            let paths: BTreeSet<&Vec<u8>> = files.keys().chain(state.files.keys()).collect();
            paths.into_iter().filter(|path| files.get(*path) != state.files.get(*path) && !is_own(path) && is_safe(path)).collect()
        };
        // First what goes: a file may stand where a folder comes.
        for path in changed.iter().filter(|path| !files.contains_key(**path)) {
            self.remove(path)?;
        }
        for path in &changed {
            if let Some(side) = files.get(*path) {
                self.write(path, *side)?;
            }
        }
        self.repository.set_head(target)?;
        self.repository.set_target(None)?;
        let changes = changed.iter().map(|path| Change { path: String::from_utf8_lossy(path).into_owned(), is_there: files.contains_key(*path) }).collect();
        self.catch_up(&mut state)?;
        let is_merge = self.repository.cloud()?.is_none_or(|cloud| cloud != target) && target != head;
        Ok(Some(Landed { version: target.to_string(), is_merge, changes }))
    }
}

impl Versions {
    fn described(&self, here: Here) -> Result<Arrival, HistoryError> {
        let files = self.files_of(here.0)?;
        let refused = |file: &str, fault| Ok(Arrival::Refused { file: file.into(), fault });
        let bytes = files.get(MANIFEST.as_bytes()).map(|side| self.repository.need_kind(&side.id, Kind::Blob)).transpose()?;
        let manifest = bytes.clone().and_then(read_manifest);
        if let Some(fault) = description_fault(bytes.is_some(), manifest.is_some()) {
            return refused(MANIFEST, fault);
        }
        let Some(manifest) = manifest else { return refused(MANIFEST, ArrivalFault::Unreadable) };
        let start = manifest.start.unwrap_or_else(|| ENTRY.into());
        match start_fault(start_kind(start.as_bytes()), files.contains_key(start.as_bytes())) {
            Some(fault) => refused(&start, fault),
            None => Ok(Arrival::Opens { name: manifest.name, start }),
        }
    }

    /// The version of both. `mine` has the files that `state` says.
    fn both(&self, state: &State, mine: ObjectId, cloud: ObjectId, whole: bool, author: &VersionAuthor, now: u64) -> Result<Meeting, HistoryError> {
        let base = self.shared(self.bases(mine, cloud)?)?;
        let theirs = self.files_of(cloud)?;
        let (files, clashes) = if whole {
            let paths: BTreeSet<&Vec<u8>> = base.keys().chain(state.files.keys()).collect();
            let mine = paths.into_iter().filter(|path| state.files.get(*path) != base.get(*path) && state.files.get(*path) != theirs.get(*path));
            (theirs.clone(), mine.map(|path| SetAside { path: String::from_utf8_lossy(path).into_owned(), value: None }).collect())
        } else {
            let both = self.together(&base, &theirs, &state.files, Leave::Cloud)?;
            (both.files, both.clashes)
        };
        let commit = self.repository.need_kind(&cloud, Kind::Commit)?;
        let paths: BTreeSet<&Vec<u8>> = files.keys().chain(theirs.keys()).collect();
        let edits: Vec<(Vec<u8>, Option<Side>)> =
            paths.into_iter().filter(|path| files.get(*path) != theirs.get(*path)).map(|path| (path.clone(), files.get(path).copied())).collect();
        let tree = self.edited(Commit::parse(&commit)?.tree, edits)?;
        let mut message = String::from("Bring together what two devices changed\n");
        for (at, clash) in clashes.iter().enumerate() {
            message += if at == 0 { "\n" } else { "" };
            message += &format!("{ASIDE}{}\n", json!([clash.path, clash.value]));
        }
        let person = Person { name: &author.name, mail: &author.mail, time: now, zone: author.zone };
        // The cloud's line goes on, and this device's joins it.
        let content = Draft { tree, parents: &[cloud, mine], author: person, committer: person, message: &message }.write()?;
        Ok(Meeting::Merge { content, clashes })
    }

    /// The folder with these files and no others.
    fn tree(&self, files: &Files) -> Result<ObjectId, HistoryError> {
        self.edited(START.tree, files.iter().map(|(path, side)| (path.clone(), Some(*side))).collect())
    }

    fn edited(&self, tree: ObjectId, edits: Vec<(Vec<u8>, Option<Side>)>) -> Result<ObjectId, HistoryError> {
        let mut made = MemoryObjects::default();
        made.insert(Kind::Tree, Vec::new());
        let (tree, _) = edit(&self.repository, &mut made, Some(tree), edits)?;
        for (_, object) in made.iter() {
            self.repository.store(object.kind, &object.data)?;
        }
        Ok(tree)
    }

    /// Whether everything in the older version is in the newer one's history. That is so of the empty start: a project
    /// that was not made in Rev0 begins with something else, and a device that opens it has nothing of its own yet.
    fn holds(&self, newer: ObjectId, older: ObjectId) -> Result<bool, HistoryError> {
        Ok(older == ObjectId::of(Kind::Commit, &START.write()?) || history::contains(&self.repository, newer, older)?)
    }

    /// The newest versions that both histories hold: neither is behind another.
    // ponytail: walks one whole history and the other down to it. Fine for some thousand versions.
    pub(super) fn bases(&self, one: ObjectId, other: ObjectId) -> Result<Vec<ObjectId>, HistoryError> {
        let behind = |start: ObjectId, stop: &HashSet<ObjectId>| -> Result<(HashSet<ObjectId>, Vec<ObjectId>), HistoryError> {
            let (mut seen, mut met, mut next) = (HashSet::new(), Vec::new(), vec![start]);
            while let Some(id) = next.pop() {
                if !seen.insert(id) {
                    continue;
                }
                if stop.contains(&id) {
                    met.push(id);
                } else {
                    next.extend(Commit::parse(&self.repository.need_kind(&id, Kind::Commit)?)?.parents());
                }
            }
            Ok((seen, met))
        };
        let (all, _) = behind(one, &HashSet::new())?;
        let (_, met) = behind(other, &all)?;
        let mut bases = Vec::new();
        for id in &met {
            let mut is_behind = false;
            for newer in &met {
                is_behind |= newer != id && history::contains(&self.repository, *newer, *id)?;
            }
            if !is_behind {
                bases.push(*id);
            }
        }
        bases.sort_unstable_by_key(|id| id.0);
        Ok(bases)
    }

    /// The files both sides began from. After a device came back from a backup there are two such versions, and they are
    /// brought together first, as Git does.
    pub(super) fn shared(&self, bases: Vec<ObjectId>) -> Result<Files, HistoryError> {
        let mut bases = bases.into_iter();
        let Some(first) = bases.next() else { return Ok(Files::new()) };
        let mut files = self.files_of(first)?;
        for next in bases {
            let before = self.shared(self.bases(first, next)?)?;
            files = self.together(&before, &self.files_of(next)?, &files, Leave::Neither)?.files;
        }
        Ok(files)
    }

    fn remove(&self, path: &[u8]) -> Result<(), HistoryError> {
        let place = self.project.join(name(path)?);
        // It is gone already after a stop, and there may be a folder by now.
        if fs::symlink_metadata(&place).is_ok_and(|about| !about.is_dir()) {
            fs::remove_file(&place)?;
        }
        // Git has no empty folders.
        let mut folder = place.parent();
        while let Some(empty) = folder.filter(|folder| *folder != self.project && fs::remove_dir(folder).is_ok()) {
            folder = empty.parent();
        }
        Ok(())
    }

    fn write(&self, path: &[u8], side: Side) -> Result<(), HistoryError> {
        let place = self.project.join(name(path)?);
        match side.mode {
            // What is in another repository is not brought in.
            Mode::Submodule | Mode::Tree => Ok(()),
            Mode::Link => {
                let to = self.repository.need_kind(&side.id, Kind::Blob)?;
                if fs::symlink_metadata(&place).is_ok() {
                    fs::remove_file(&place)?;
                }
                if let Some(folder) = place.parent() {
                    fs::create_dir_all(folder)?;
                }
                Ok(link(name(&to)?, &place)?)
            }
            Mode::File | Mode::Program | Mode::GroupFile => Ok(write_new(&place, &self.repository.need_kind(&side.id, Kind::Blob)?)?),
        }
    }
}

fn name(path: &[u8]) -> Result<&str, HistoryError> {
    std::str::from_utf8(path).map_err(|_| HistoryError::Damaged("a file's name is no text".into()))
}

/// Not Git's own folder, by any name that a disk takes for it, and not out of the project.
fn is_safe(path: &[u8]) -> bool {
    path.split(|byte| *byte == b'/').all(|name| !name.is_empty() && name != b"." && name != b".." && !is_unsafe_name(name))
}
