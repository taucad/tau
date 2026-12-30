//! Recording a version: what changed in the files since the last one, and the commit that says so.

use std::collections::{BTreeMap, HashMap};
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::{Mutex, MutexGuard};
use std::time::SystemTime;

use tau_git_engine::commit::{Draft, Person, signature};
use tau_git_engine::names256::Names;
use tau_git_engine::object::{Commit, Mode, entries, is_unsafe_name};
use tau_git_engine::tree::{Side, edit};
use tau_git_engine::{Kind, MemoryObjects, ObjectId, Objects};

use super::HistoryError;
use super::merge::Files;
use super::repository::Repository;

/// What every project's history starts with, the same on every device, so that any two histories of a project meet.
pub(super) const START: Draft<'static> = Draft {
    tree: ObjectId([
        0x4b, 0x82, 0x5d, 0xc6, 0x42, 0xcb, 0x6e, 0xb9, 0xa0, 0x60, 0xe5, 0x4b, 0xf8, 0xd6, 0x92, 0x88, 0xfb, 0xee, 0x49, 0x04,
    ]),
    parents: &[],
    author: TAU,
    committer: TAU,
    message: "Start\n",
};
const TAU: Person<'static> = Person { name: "Tau", mail: "noreply@tau.new", time: 0, zone: 0 };

/// Goes before the version whose question this one answers.
pub(super) const ANSWERS: &str = "Answers: ";

/// Only for this device, or drawn again on any other. They are not looked at, whether an earlier version has them or not.
const OWN: &[&str] = &[
    ".rev0", ".agents", ".context", ".scene", "project.json", "thumbnail.png", "turntable.plist", "tile.plist",
];
/// What of Tau's own folder is part of a version (`path-registry.ts`).
const SHARED: &[&str] = &["parameters", "machines"];

#[derive(Clone, Debug, uniffi::Record)]
pub struct VersionAuthor {
    pub name: String,
    pub mail: String,
    /// Minutes ahead of UTC.
    pub zone: i16,
}

/// A file that is not as it was.
#[derive(Clone, Debug, PartialEq, Eq, uniffi::Record)]
pub struct Change {
    pub path: String,
    pub is_there: bool,
}

/// A version that lacks only a signature, or the decision to go without.
#[derive(Clone, Debug, uniffi::Record)]
pub struct Prepared {
    /// The commit as it is signed.
    pub content: Vec<u8>,
    pub changes: Vec<Change>,
}

/// A file as it was when it was last read.
#[derive(Clone, Copy)]
struct Seen {
    size: u64,
    modified: SystemTime,
    side: Side,
}

#[derive(Default)]
pub(super) struct State {
    /// The newest version and its files. Empty until it is first asked for.
    pub head: Option<ObjectId>,
    pub files: Files,
    seen: HashMap<Vec<u8>, Seen>,
}

/// The versions of one project.
#[derive(uniffi::Object)]
pub struct Versions {
    pub(super) project: PathBuf,
    pub(super) repository: Repository,
    state: Mutex<State>,
    /// The versions and files that were named in SHA-256 for a seal.
    pub(super) names: Mutex<Names>,
}

#[uniffi::export]
impl Versions {
    /// The repository in the project's folder, which is made if there is none.
    #[uniffi::constructor(name = "new")]
    pub fn open(folder: &str) -> Result<Self, HistoryError> {
        let project = PathBuf::from(folder);
        let repository = Repository::open(&project)?;
        Ok(Self { project, repository, state: Mutex::default(), names: Mutex::default() })
    }

    /// Where the project is.
    pub fn folder(&self) -> String {
        self.project.to_string_lossy().into_owned()
    }

    /// The version that the files are now, or `None` when they are as the newest one has them. Nothing points to it
    /// before `finish`. With `answers`, the version that asks something, there is always one.
    pub fn prepare(&self, author: &VersionAuthor, now: u64, answers: Option<String>) -> Result<Option<Prepared>, HistoryError> {
        let mut state = self.state();
        let head = self.catch_up(&mut state)?;
        // The files may be of two versions.
        if self.repository.target()?.is_some() {
            return Err(HistoryError::Stale);
        }
        let mut edits = Vec::new();
        let mut there = BTreeMap::new();
        self.look(&self.project, &mut Vec::new(), &mut state, &mut there)?;
        for (path, side) in &there {
            if state.files.get(path) != Some(side) {
                edits.push((path.clone(), Some(*side)));
            }
        }
        // What is not looked at stays as the version has it.
        edits.extend(state.files.iter().filter(|(path, side)| !there.contains_key(*path) && side.mode != Mode::Submodule && !is_own(path)).map(|(path, _)| (path.clone(), None)));
        if edits.is_empty() && answers.is_none() {
            return Ok(None);
        }
        let changes: Vec<Change> = edits.iter().map(|(path, side)| Change { path: String::from_utf8_lossy(path).into_owned(), is_there: side.is_some() }).collect();
        let commit = self.repository.need_kind(&head, Kind::Commit)?;
        let mut made = MemoryObjects::default();
        // Git has no empty folder, so a project whose files are all gone has the empty tree.
        made.insert(Kind::Tree, Vec::new());
        let (tree, _) = edit(&self.repository, &mut made, Some(Commit::parse(&commit)?.tree), edits)?;
        for (_, object) in made.iter() {
            self.repository.store(object.kind, &object.data)?;
        }
        let person = Person { name: &author.name, mail: &author.mail, time: now, zone: author.zone };
        let mut message = message(&changes, state.files.is_empty());
        if let Some(asking) = answers {
            message += &format!("\n{ANSWERS}{asking}\n");
        }
        let content = Draft { tree, parents: &[head], author: person, committer: person, message: &message }.write()?;
        Ok(Some(Prepared { content, changes }))
    }

    /// Make a prepared version the newest one. `commit` is its content, with a signature or without. Returns its name.
    pub fn finish(&self, commit: &[u8]) -> Result<String, HistoryError> {
        let mut state = self.state();
        let head = self.catch_up(&mut state)?;
        let (content, _) = signature(commit);
        let version = Commit::parse(&content)?;
        // Another version may have become the newest while this one was signed.
        if version.parents().collect::<Vec<_>>() != [head] {
            return Err(HistoryError::Stale);
        }
        if !self.repository.contains(&version.tree)? {
            return Err(tau_git_engine::Error::Missing(version.tree).into());
        }
        let id = self.repository.store(Kind::Commit, commit)?;
        self.repository.set_head(id)?;
        self.catch_up(&mut state)?;
        Ok(id.to_string())
    }

    /// The newest version, when there is more than the start.
    pub fn newest(&self) -> Result<Option<String>, HistoryError> {
        let head = self.repository.head()?;
        Ok(head.filter(|id| START.write().is_ok_and(|start| *id != ObjectId::of(Kind::Commit, &start))).map(|id| id.to_string()))
    }
}

impl Versions {
    pub(super) fn state(&self) -> MutexGuard<'_, State> {
        self.state.lock().unwrap_or_else(|poisoned| poisoned.into_inner())
    }

    /// The newest version, with its files read into `state`. A new repository gets its start.
    pub(super) fn catch_up(&self, state: &mut State) -> Result<ObjectId, HistoryError> {
        let head = match self.repository.head()? {
            Some(head) => head,
            None => {
                self.repository.store(Kind::Tree, &[])?;
                let start = self.repository.store(Kind::Commit, &START.write()?)?;
                self.repository.set_head(start)?;
                start
            }
        };
        if state.head != Some(head) {
            let files = self.files_of(head)?;
            (state.head, state.files) = (Some(head), files);
        }
        Ok(head)
    }

    pub(super) fn files_of(&self, version: ObjectId) -> Result<Files, HistoryError> {
        let commit = self.repository.need_kind(&version, Kind::Commit)?;
        let mut files = Files::new();
        self.list(Commit::parse(&commit)?.tree, &mut Vec::new(), &mut files)?;
        Ok(files)
    }

    // ponytail: every version's whole list is read again, which is fine for a project of a few hundred files. A large
    // repository wants the changed folders only: `tree::changes`.
    pub(super) fn list(&self, tree: ObjectId, path: &mut Vec<u8>, files: &mut Files) -> Result<(), HistoryError> {
        let data = self.repository.need_kind(&tree, Kind::Tree)?;
        for entry in entries(&data) {
            let entry = entry?;
            let length = path.len();
            step_into(path, entry.name);
            if entry.mode == Mode::Tree {
                self.list(entry.id, path, files)?;
            } else {
                files.insert(path.clone(), Side { mode: entry.mode, id: entry.id });
            }
            path.truncate(length);
        }
        Ok(())
    }

    /// Every file of the project that a version has, with its content stored.
    pub(super) fn look(&self, folder: &Path, path: &mut Vec<u8>, state: &mut State, there: &mut Files) -> Result<(), HistoryError> {
        for entry in fs::read_dir(folder)? {
            let entry = entry?;
            // Every name on Apple's disks is Unicode.
            let Some(name) = entry.file_name().to_str().map(str::to_owned) else { continue };
            // Git takes no file that some system could read as its own folder.
            if is_unsafe_name(name.as_bytes()) {
                continue;
            }
            let length = path.len();
            step_into(path, name.as_bytes());
            if !is_own(path) {
                let kind = entry.file_type()?;
                if kind.is_dir() {
                    // Another repository inside this one is that one's.
                    if state.files.get(path.as_slice()).is_none_or(|side| side.mode != Mode::Submodule) {
                        self.look(&entry.path(), path, state, there)?;
                    }
                } else if kind.is_file() || kind.is_symlink() {
                    let side = self.side(&entry, kind.is_symlink(), path, state)?;
                    there.insert(path.clone(), side);
                }
            }
            path.truncate(length);
        }
        Ok(())
    }

    /// Reads a file only if it may have changed since it was last read.
    fn side(&self, entry: &fs::DirEntry, is_link: bool, path: &[u8], state: &mut State) -> Result<Side, HistoryError> {
        let about = entry.metadata()?;
        let (size, modified) = (about.len(), about.modified()?);
        if let Some(seen) = state.seen.get(path).filter(|seen| seen.size == size && seen.modified == modified) {
            return Ok(seen.side);
        }
        let began = SystemTime::now();
        let data = if is_link { fs::read_link(entry.path())?.into_os_string().into_encoded_bytes() } else { fs::read(entry.path())? };
        // Whether a file is a program is not a thing the app changes.
        let mode = match state.files.get(path).map(|side| side.mode) {
            _ if is_link => Mode::Link,
            Some(mode @ (Mode::Program | Mode::GroupFile)) => mode,
            _ => Mode::File,
        };
        let id = self.repository.store(Kind::Blob, &data)?;
        let side = Side { mode, id };
        // Written within the last moment, it may be written again and keep its time.
        if began.duration_since(modified).is_ok_and(|age| age.as_millis() > 10) {
            state.seen.insert(path.to_vec(), Seen { size, modified, side });
        }
        Ok(side)
    }
}

/// One line about a version, for whoever reads the history with Git.
fn message(changes: &[Change], is_first: bool) -> String {
    let what = |change: &Change| match change.path.as_str() {
        "tau.json" => "the project's description".to_owned(),
        path if path.starts_with(".tau/parameters/") => "the values".to_owned(),
        path => path.replace(|letter: char| letter.is_control(), " "),
    };
    match changes {
        [] => "Keep what is shown\n".into(),
        _ if is_first => "First version\n".into(),
        [one] if !one.is_there => format!("Remove {}\n", what(one)),
        [one] => format!("Change {}\n", what(one)),
        [one, rest @ ..] => format!("Change {} and {} more\n", what(one), rest.len()),
    }
}

fn step_into(path: &mut Vec<u8>, name: &[u8]) {
    if !path.is_empty() {
        path.push(b'/');
    }
    path.extend_from_slice(name);
}

/// Whether a path is only for this device.
pub(super) fn is_own(path: &[u8]) -> bool {
    let mut names = path.split(|byte| *byte == b'/');
    let first = names.next().unwrap_or_default();
    let is_in_shared = |name: &[u8]| SHARED.iter().any(|shared| shared.as_bytes() == name);
    // `.git` and the Finder's notes are nobody's content in any folder.
    path.split(|byte| *byte == b'/').any(|name| name == b".git" || name == b".DS_Store")
        || OWN.iter().any(|own| own.as_bytes() == first)
        || (first == b".tau" && names.next().is_some_and(|name| !is_in_shared(name)))
}
