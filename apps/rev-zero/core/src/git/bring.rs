//! Bringing in what other devices made: the version that both together become, and then the project's files.
//!
//! The order is proved (`libs/git-engine`, and `specs/sync`): the version is noted, the files are written, and only then is
//! it the newest here. Whatever stops in between is done again from the note.

use std::collections::{BTreeSet, HashSet};
use std::fs;
use std::os::unix::fs::symlink;

use serde_json::json;
use tau_git_engine::commit::{Draft, Person};
use tau_git_engine::object::{Commit, Mode, is_unsafe_name};
use tau_git_engine::tree::{Side, edit};
use tau_git_engine::{Kind, MemoryObjects, ObjectId, Objects, history};

use super::HistoryError;
use super::merge::{SetAside, Files, Leave, merge};
use super::record::{Change, START, VersionAuthor, Versions, is_own};
use super::repository::write_new;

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

#[derive(Clone, Debug, uniffi::Record)]
pub struct Landed {
    pub version: String,
    /// It is a version of its own, which other devices do not have.
    pub is_merge: bool,
    pub changes: Vec<Change>,
}

#[uniffi::export]
impl Versions {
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
        let base = self.shared(self.bases(head, cloud)?)?;
        let theirs = self.files_of(cloud)?;
        let (files, clashes) = if whole {
            let paths: BTreeSet<&Vec<u8>> = base.keys().chain(state.files.keys()).collect();
            let mine = paths.into_iter().filter(|path| state.files.get(*path) != base.get(*path) && state.files.get(*path) != theirs.get(*path));
            (theirs.clone(), mine.map(|path| SetAside { path: String::from_utf8_lossy(path).into_owned(), value: None }).collect())
        } else {
            merge(&self.repository, &base, &theirs, &state.files, Leave::Cloud)?
        };
        let commit = self.repository.need_kind(&cloud, Kind::Commit)?;
        let paths: BTreeSet<&Vec<u8>> = files.keys().chain(theirs.keys()).collect();
        let edits: Vec<(Vec<u8>, Option<Side>)> =
            paths.into_iter().filter(|path| files.get(*path) != theirs.get(*path)).map(|path| (path.clone(), files.get(path).copied())).collect();
        let mut made = MemoryObjects::default();
        made.insert(Kind::Tree, Vec::new());
        let (tree, _) = edit(&self.repository, &mut made, Some(Commit::parse(&commit)?.tree), edits)?;
        for (_, object) in made.iter() {
            self.repository.store(object.kind, &object.data)?;
        }
        let mut message = String::from("Bring together what two devices changed\n");
        for (at, clash) in clashes.iter().enumerate() {
            message += if at == 0 { "\n" } else { "" };
            message += &format!("{ASIDE}{}\n", json!([clash.path, clash.value]));
        }
        let person = Person { name: &author.name, mail: &author.mail, time: now, zone: author.zone };
        // The cloud's line goes on, and this device's joins it.
        let content = Draft { tree, parents: &[cloud, head], author: person, committer: person, message: &message }.write()?;
        Ok(Meeting::Merge { content, clashes })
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
        let (Some(cloud), Some(head)) = (self.repository.cloud()?, self.repository.head()?) else { return Ok(false) };
        Ok(!self.holds(head, cloud)?)
    }

    /// Whether this device's newest version has something the cloud's had not when it was last heard of.
    pub fn is_ahead(&self) -> Result<bool, HistoryError> {
        let (Some(cloud), Some(head)) = (self.repository.cloud()?, self.repository.head()?) else { return Ok(true) };
        Ok(!self.holds(cloud, head)?)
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
            files = merge(&self.repository, &before, &self.files_of(next)?, &files, Leave::Neither)?.0;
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
                Ok(symlink(name(&to)?, &place)?)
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
