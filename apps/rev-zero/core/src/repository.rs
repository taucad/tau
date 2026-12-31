//! A repository on GitHub as a place to open a project from and to send its changes back to.
//!
//! Like [`VersionReader`](crate::VersionReader), this only says what to ask and reads the answers. The app carries them.
//! What is sent is made from the repository's own folders with only the project's changed files put in, so everything
//! else in it, also what Rev0 cannot open, stays as it is to the byte.

use std::collections::{BTreeMap, BTreeSet, HashMap, HashSet};
use std::sync::{Arc, Mutex, MutexGuard, PoisonError};

use tau_git_engine::commit::{Draft, Person};
use tau_git_engine::object::{Commit, Mode, entries};
use tau_git_engine::pack::{Item, build};
use tau_git_engine::tree::{Side, edit};
use tau_git_engine::{Kind, Level, MemoryObjects, ObjectId, Objects};
use tau_git_signing::commit;

use crate::engine::ProjectFile;
use crate::protocol::{FolderFacts, FolderOffer, WorkGround, after_bringing, after_sending, folder_offer, stays_inside};
use crate::VersionError;
use crate::shared::{read_manifest, read_values, values_path, write_manifest, write_values};
use crate::source::ParameterOverride;
use crate::version::{FILES, MANIFEST, PROJECT, TREES, fetch, is_plain_model, is_shared, packed_objects, walk};

// MARK: Branches

/// A branch and the version it stands at.
#[derive(uniffi::Record, Clone, Debug, PartialEq, Eq)]
pub struct Branch {
    pub name: String,
    pub version: String,
}

#[derive(uniffi::Record, Clone, Debug, Default, PartialEq, Eq)]
pub struct Branches {
    /// The repository's main branch. `None` when nothing was ever put in it.
    pub main: Option<Branch>,
    /// Those that were asked for and exist, and all of Rev0's own.
    pub others: Vec<Branch>,
}

const HEADS: &str = "refs/heads/";
/// Rev0's own branches start with this.
const OWN: &str = "rev0/";

/// Asks where the main branch stands, and Rev0's own, and one more by its name.
#[uniffi::export]
pub fn branches_request(also: Option<String>) -> Vec<u8> {
    let mut body = line("command=ls-refs\n");
    body.extend(line("object-format=sha1\n"));
    body.extend_from_slice(b"0001");
    body.extend(line("symrefs\n"));
    body.extend(line("ref-prefix HEAD\n"));
    body.extend(line(&format!("ref-prefix {HEADS}{OWN}\n")));
    if let Some(name) = also {
        body.extend(line(&format!("ref-prefix {HEADS}{name}\n")));
    }
    body.extend_from_slice(b"0000");
    body
}

#[uniffi::export]
pub fn read_branches(answer: Vec<u8>) -> Result<Branches, VersionError> {
    let mut found = Branches::default();
    for text in lines(&answer)? {
        let text = std::str::from_utf8(text).map_err(|_| VersionError::Damaged)?.trim_end_matches('\n');
        if text.starts_with("ERR ") {
            return Err(VersionError::Missing);
        }
        let mut words = text.split(' ');
        let (Some(version), Some(name)) = (words.next(), words.next()) else { return Err(VersionError::Damaged) };
        if ObjectId::from_hex(version.as_bytes()).is_none() {
            return Err(VersionError::Damaged);
        }
        let branch = |name: &str| Branch { name: name.to_owned(), version: version.to_owned() };
        if name == "HEAD" {
            let target = words.find_map(|word| word.strip_prefix("symref-target:")?.strip_prefix(HEADS));
            found.main = target.map(branch);
        } else if let Some(name) = name.strip_prefix(HEADS) {
            found.others.push(branch(name));
        }
    }
    Ok(found)
}

/// A name for Rev0's own branch that nobody has yet: `rev0/` and the project's name in plain letters.
#[uniffi::export]
pub fn own_branch(project: String, taken: Vec<String>) -> String {
    let plain: String = project.chars().map(|letter| if letter.is_ascii_alphanumeric() { letter.to_ascii_lowercase() } else { '-' }).collect();
    let words: Vec<&str> = plain.split('-').filter(|word| !word.is_empty()).collect();
    let name: String = words.join("-").chars().take(50).collect();
    let name = format!("{OWN}{}", if name.is_empty() { "model" } else { name.trim_end_matches('-') });
    // `a` and `a/b` cannot both be branches, and some systems take capitals for small letters.
    let is_taken = |name: &str| {
        taken.iter().any(|other| {
            let other = other.to_lowercase();
            other == name || other.starts_with(&format!("{name}/"))
        })
    };
    std::iter::once(name.clone()).chain((2..).map(|number| format!("{name}-{number}"))).find(|name| !is_taken(name)).unwrap_or(name)
}

// MARK: Models

/// A model in a repository that can be opened as a project.
#[derive(uniffi::Record, Clone, Debug, PartialEq, Eq)]
pub struct RepositoryModel {
    /// Empty for the repository's own folder.
    pub folder: String,
    /// The file it starts in, or `None` when the folder says so itself.
    pub entry: Option<String>,
}

/// More than anybody looks through.
const MODELS: usize = 2000;

/// Asks for all folders of a version, without the files.
#[uniffi::export]
pub fn folders_request(version: String) -> Result<Vec<u8>, VersionError> {
    let version = ObjectId::from_hex(version.as_bytes()).ok_or(VersionError::Missing)?;
    Ok(fetch(&[version], true))
}

/// The models in a version, by folder and name.
#[uniffi::export]
pub fn find_models(version: String, answer: Vec<u8>) -> Result<Vec<RepositoryModel>, VersionError> {
    let version = ObjectId::from_hex(version.as_bytes()).ok_or(VersionError::Missing)?;
    let mut objects = MemoryObjects::default();
    packed_objects(&answer, TREES, |kind, _| kind != Kind::Blob, |_, kind, data| {
        objects.insert(kind, data);
    })?;
    let root = Commit::parse(&objects.need_kind(&version, Kind::Commit)?)?.tree;
    let mut found = Vec::new();
    // What is inside a project is part of it, unless it is one itself.
    let mut waiting = vec![(root, String::new(), false)];
    while let Some((tree, folder, is_inside)) = waiting.pop() {
        let data = objects.need_kind(&tree, Kind::Tree)?;
        let (mut facts, mut models) = (FolderFacts { is_project: false, has_main: false, models: 0 }, Vec::new());
        let mut folders = Vec::new();
        for entry in entries(&data) {
            let entry = entry?;
            // What has no plain name could not be opened.
            let Ok(name) = std::str::from_utf8(entry.name) else { continue };
            let path = if folder.is_empty() { name.to_owned() } else { format!("{folder}/{name}") };
            if name.starts_with('.') || name == "node_modules" || !stays_inside(path.as_bytes()) {
                continue;
            }
            match entry.mode {
                Mode::Tree => folders.push((entry.id, path)),
                Mode::File | Mode::GroupFile | Mode::Program => {
                    facts.is_project |= name == MANIFEST;
                    facts.has_main |= matches!(name, "main.scad" | "main.field");
                    if is_plain_model(name) {
                        models.push(name.to_owned());
                    }
                }
                Mode::Link | Mode::Submodule => {}
            }
        }
        facts.models = u32::try_from(models.len()).unwrap_or(u32::MAX);
        let offer = folder_offer(facts, is_inside);
        waiting.extend(folders.into_iter().map(|(id, path)| (id, path, is_inside || offer == FolderOffer::Project)));
        match offer {
            FolderOffer::Project => found.push(RepositoryModel { folder, entry: None }),
            FolderOffer::EachModel => found.extend(models.into_iter().map(|entry| RepositoryModel { folder: folder.clone(), entry: Some(entry) })),
            FolderOffer::Nothing => {}
        }
        if found.len() > MODELS {
            return Err(VersionError::TooLarge);
        }
    }
    found.sort_by(|a, b| (&a.folder, &a.entry).cmp(&(&b.folder, &b.entry)));
    Ok(found)
}

// MARK: Sending

/// Who the repository will say made the change.
#[derive(uniffi::Record, Clone, Debug, PartialEq, Eq)]
pub struct ChangeAuthor {
    pub name: String,
    pub mail: String,
    /// Seconds since 1970.
    pub time: u64,
    /// Minutes ahead of UTC.
    pub zone: i16,
}

/// The project as it is now.
#[derive(uniffi::Record, Clone, Debug, PartialEq)]
pub struct ChangedProject {
    pub name: String,
    pub files: Vec<ProjectFile>,
    /// The file the model starts in.
    pub entry: String,
    /// The repository does not say that this is where it starts.
    pub is_entry_new: bool,
    pub overrides: HashMap<String, String>,
}

/// A new version of the repository that can still be signed.
#[derive(uniffi::Object)]
pub struct UnsignedChange {
    content: Vec<u8>,
    /// Everything GitHub does not have yet, but for the version itself.
    objects: Vec<(ObjectId, Kind, Vec<u8>)>,
}

#[uniffi::export]
impl UnsignedChange {
    /// The version as Git keeps it, for whoever signs it.
    pub fn content(&self) -> Vec<u8> {
        self.content.clone()
    }

    /// `content` is what [`UnsignedChange::content`] gave, with a signature or as it was. Anything else is refused.
    pub fn finish(&self, content: Vec<u8>) -> Result<PreparedChange, VersionError> {
        if !commit::split(&content).is_ok_and(|(unsigned, _)| unsigned == self.content) {
            return Err(VersionError::Damaged);
        }
        let version = ObjectId::of(Kind::Commit, &content);
        let mut items: Vec<Item<'_>> = self.objects.iter().map(|(id, kind, data)| Item { id: *id, kind: *kind, data, like: None }).collect();
        items.push(Item { id: version, kind: Kind::Commit, data: &content, like: None });
        Ok(PreparedChange { version: version.to_string(), pack: build(&items, false, Level::Fast)?.pack })
    }
}

/// A new version of the repository, ready to be sent.
#[derive(uniffi::Record, Clone, Debug, PartialEq, Eq)]
pub struct PreparedChange {
    pub version: String,
    /// Everything GitHub does not have yet.
    pub pack: Vec<u8>,
}

#[derive(Default)]
struct Base {
    objects: MemoryObjects,
    root: Option<ObjectId>,
    /// What the project took from the version, by path from its folder.
    files: HashMap<String, ObjectId>,
}

/// Turns what changed in a project into a new version of its repository.
///
/// Ask for [`ChangeMaker::request`] until there is none, handing each answer to [`ChangeMaker::receive`]. Then
/// [`ChangeMaker::make`] the change.
#[derive(uniffi::Object)]
pub struct ChangeMaker {
    version: ObjectId,
    folder: String,
    base: Mutex<Base>,
}

#[uniffi::export]
impl ChangeMaker {
    /// `version` is the one the project was opened from or last sent, and `folder` the project's in it.
    #[uniffi::constructor]
    pub fn new(version: String, folder: String) -> Result<Self, VersionError> {
        let version = ObjectId::from_hex(version.as_bytes()).ok_or(VersionError::Missing)?;
        if !folder.is_empty() && !stays_inside(folder.as_bytes()) {
            return Err(VersionError::NoFolder);
        }
        Ok(Self { version, folder, base: Mutex::default() })
    }

    pub fn request(&self) -> Option<Vec<u8>> {
        let base = self.base();
        if base.root.is_none() {
            return Some(fetch(&[self.version], true));
        }
        let missing = base.missing();
        (!missing.is_empty()).then(|| fetch(&missing, false))
    }

    pub fn receive(&self, answer: Vec<u8>) -> Result<(), VersionError> {
        let mut base = self.base();
        let base = &mut *base;
        if base.root.is_some() {
            let wanted = base.missing();
            packed_objects(&answer, FILES, |_, id| wanted.contains(&id), |_, kind, data| {
                base.objects.insert(kind, data);
            })?;
            return if !base.missing().is_empty() { Err(VersionError::Damaged) } else { Ok(()) };
        }
        let mut held = HashMap::new();
        packed_objects(&answer, TREES, |kind, _| kind != Kind::Blob, |id, kind, data| drop(held.insert(id, (kind, data))))?;
        let (tree, files) = walk(&held, self.version, &self.folder)?;
        if !tree.findings.is_empty() {
            return Err(VersionError::Obstructed);
        }
        base.files = files.into_iter().map(|file| (file.path, file.object)).collect();
        for (kind, data) in held.into_values() {
            base.objects.insert(kind, data);
        }
        base.root = ObjectId::from_hex(tree.root.as_bytes());
        Ok(())
    }

    /// The new version, or `None` when the repository has all of it already. `also` is another version that the project's
    /// work contains and this one may not. Where the branch still stands `at` that, there is a new version in any case, so
    /// that the branch goes forward.
    pub fn make(&self, project: ChangedProject, also: Option<String>, at: Option<String>, author: ChangeAuthor, message: String) -> Result<Option<Arc<UnsignedChange>>, VersionError> {
        let base = self.base();
        let root = base.root.ok_or(VersionError::Missing)?;
        let is_joining = also.is_some() && also == at;
        let also = also.map(|also| ObjectId::from_hex(also.as_bytes()).ok_or(VersionError::Missing)).transpose()?;
        let mut made = MemoryObjects::default();
        let mut edits: BTreeMap<String, Option<ObjectId>> = BTreeMap::new();
        let mut present: HashSet<&str> = HashSet::new();
        for file in &project.files {
            let Some(bytes) = &file.bytes else { continue };
            if !stays_inside(file.path.as_bytes()) {
                return Err(VersionError::Obstructed);
            }
            present.insert(&file.path);
            let object = ObjectId::of(Kind::Blob, bytes);
            if base.files.get(&file.path) != Some(&object) {
                made.insert(Kind::Blob, bytes.clone());
                edits.insert(file.path.clone(), Some(object));
            }
        }
        // The app keeps these apart from the model's files, so that they are not among them does not mean they are gone.
        let is_apart = |path: &str| path == PROJECT || is_shared(path);
        edits.extend(base.files.keys().filter(|path| !present.contains(path.as_str()) && !is_apart(path)).map(|path| (path.clone(), None)));
        base.shared(&project, |path, content| {
            edits.insert(path, content.map(|content| made.insert(Kind::Blob, content)));
        })?;
        if edits.is_empty() && !is_joining {
            return Ok(None);
        }

        let modes = self.modes(&base, root)?;
        let edits = edits.into_iter().map(|(path, object)| {
            let mode = modes.get(&path).copied().unwrap_or(Mode::File);
            let path = if self.folder.is_empty() { path } else { format!("{}/{path}", self.folder) };
            (path.into_bytes(), object.map(|id| Side { mode, id }))
        });
        let (tree, _) = edit(&base.objects, &mut made, Some(root), edits)?;
        if tree == root && !is_joining {
            return Ok(None);
        }
        let person = Person { name: &author.name, mail: &author.mail, time: author.time, zone: author.zone };
        let parents: Vec<ObjectId> = std::iter::once(self.version).chain(also).collect();
        let draft = Draft { tree, parents: &parents, author: person, committer: person, message: &message };
        let objects = made
            .iter()
            .filter(|(id, _)| !base.objects.contains(id).unwrap_or(false))
            .map(|(id, object)| (*id, object.kind, object.data.to_vec()))
            .collect();
        Ok(Some(Arc::new(UnsignedChange { content: draft.write()?, objects })))
    }
}

impl ChangeMaker {
    fn base(&self) -> MutexGuard<'_, Base> {
        self.base.lock().unwrap_or_else(PoisonError::into_inner)
    }

    /// How the repository marks each of the project's files, such as one that is also a program.
    fn modes(&self, base: &Base, root: ObjectId) -> Result<HashMap<String, Mode>, VersionError> {
        let mut at = root;
        for name in self.folder.split('/').filter(|name| !name.is_empty()) {
            let data = base.objects.need_kind(&at, Kind::Tree)?;
            let next = entries(&data).filter_map(Result::ok).find(|entry| entry.name == name.as_bytes() && entry.mode == Mode::Tree);
            at = next.ok_or(VersionError::NoFolder)?.id;
        }
        let mut modes = HashMap::new();
        for path in base.files.keys() {
            let (folders, name) = path.rsplit_once('/').unwrap_or(("", path));
            let mut tree = Some(at);
            for folder in folders.split('/').filter(|folder| !folder.is_empty()) {
                let Some(id) = tree else { break };
                let data = base.objects.need_kind(&id, Kind::Tree)?;
                tree = entries(&data).filter_map(Result::ok).find(|entry| entry.name == folder.as_bytes()).map(|entry| entry.id);
            }
            let Some(id) = tree else { continue };
            let data = base.objects.need_kind(&id, Kind::Tree)?;
            if let Some(entry) = entries(&data).filter_map(Result::ok).find(|entry| entry.name == name.as_bytes()) {
                modes.insert(path.clone(), entry.mode);
            }
        }
        Ok(modes)
    }
}

impl Base {
    /// Tau's files that are not here yet.
    fn missing(&self) -> Vec<ObjectId> {
        let shared = self.files.iter().filter(|(path, _)| is_shared(path)).map(|(_, object)| *object);
        shared.filter(|object| !self.objects.contains(object).unwrap_or(false)).collect::<BTreeSet<_>>().into_iter().collect()
    }

    fn content(&self, path: &str) -> Result<Option<Vec<u8>>, VersionError> {
        self.files.get(path).map(|object| Ok(self.objects.need_kind(object, Kind::Blob)?)).transpose()
    }

    /// Hands over Tau's files that have something new to say, by path. What else is in them stays, and a file of that name that is
    /// not Tau's is left alone.
    fn shared(&self, project: &ChangedProject, mut say: impl FnMut(String, Option<Vec<u8>>)) -> Result<(), VersionError> {
        let before = self.content(MANIFEST)?;
        let is_new = match &before {
            Some(bytes) => read_manifest(bytes.clone()).is_some_and(|manifest| project.is_entry_new || manifest.name != project.name),
            // A repository that says enough without one does not get one.
            None => project.is_entry_new,
        };
        if is_new {
            say(MANIFEST.to_owned(), Some(write_manifest(project.name.clone(), project.entry.clone(), before)));
        }

        let path = values_path(project.entry.clone());
        let before = self.content(&path)?;
        let known = match &before {
            Some(bytes) => read_values(bytes.clone()),
            None => Some(Vec::new()),
        };
        let mut values: Vec<ParameterOverride> =
            project.overrides.iter().map(|(name, literal)| ParameterOverride { name: name.clone(), literal: literal.clone() }).collect();
        values.sort_by(|one, other| one.name.cmp(&other.name));
        if known.is_some_and(|known| known != values) {
            let file = write_values(values, before.clone()).file;
            if file != before {
                say(path, file);
            }
        }
        Ok(())
    }
}

/// The versions that the next change is made from (`after_bringing`).
#[derive(uniffi::Record, Clone, Debug, PartialEq, Eq)]
pub struct ChangeGround {
    pub version: String,
    pub also: Option<String>,
}

/// After what others put in a branch was brought into the project. `stand` is the last version of the branch that the
/// project contained, and `news` where the branch is now.
#[uniffi::export]
pub fn ground_after_bringing(ground: ChangeGround, stand: &str, news: String) -> ChangeGround {
    let WorkGround { version, also } = after_bringing(WorkGround { version: ground.version, also: ground.also }, &stand.to_owned(), news);
    ChangeGround { version, also }
}

/// After a branch moved to a version that the project sent. `is_new` when it was made for this.
#[uniffi::export]
pub fn ground_after_sending(ground: ChangeGround, version: String, is_new: bool) -> ChangeGround {
    let WorkGround { version, also } = after_sending(WorkGround { version: ground.version, also: ground.also }, version, is_new);
    ChangeGround { version, also }
}

/// Asks GitHub to move a branch from one version to another, or to make it. GitHub refuses when it does not stand at
/// `from`. `change` is what it does not have yet, if there is anything.
#[uniffi::export]
pub fn push_request(branch: String, from: Option<String>, to: String, change: Option<Vec<u8>>) -> Result<Vec<u8>, VersionError> {
    let from = from.unwrap_or_else(|| "0".repeat(40));
    let is_plain = |name: &str| !name.is_empty() && !name.bytes().any(|byte| byte <= b' ' || byte == 127);
    if [&from, &to].iter().any(|id| ObjectId::from_hex(id.as_bytes()).is_none()) || !is_plain(&branch) {
        return Err(VersionError::Missing);
    }
    let mut body = line(&format!("{from} {to} {HEADS}{branch}\0 report-status object-format=sha1\n"));
    body.extend_from_slice(b"0000");
    body.extend(match change {
        Some(pack) => pack,
        None => build(&[], false, Level::Fast)?.pack,
    });
    Ok(body)
}

#[derive(uniffi::Enum, Clone, Debug, PartialEq, Eq)]
pub enum PushAnswer {
    Moved,
    /// Somebody else was there first.
    Late,
    /// GitHub's own reason.
    Refused { reason: String },
}

#[uniffi::export]
pub fn read_push(answer: Vec<u8>) -> Result<PushAnswer, VersionError> {
    let mut is_moved = false;
    for text in lines(&answer)? {
        let text = String::from_utf8_lossy(text);
        let text = text.trim_end_matches('\n');
        let refused = |reason: &str| Ok(PushAnswer::Refused { reason: reason.to_owned() });
        if let Some(reason) = text.strip_prefix("unpack ") {
            if reason != "ok" {
                return refused(reason);
            }
        } else if let Some(rest) = text.strip_prefix("ng ") {
            let reason = rest.split_once(' ').map_or("", |(_, reason)| reason);
            let is_late = ["fetch first", "stale info", "failed to update ref", "reference already exists", "cannot lock ref"].iter().any(|word| reason.contains(word));
            return if is_late { Ok(PushAnswer::Late) } else { refused(reason) };
        } else if text.starts_with("ok ") {
            is_moved = true;
        } else if let Some(reason) = text.strip_prefix("ERR ") {
            return refused(reason);
        }
    }
    if is_moved { Ok(PushAnswer::Moved) } else { Err(VersionError::Damaged) }
}

// MARK: Lines

fn line(text: &str) -> Vec<u8> {
    format!("{:04x}{text}", text.len() + 4).into_bytes()
}

/// The lines of an answer, without the marks between its sections.
fn lines(answer: &[u8]) -> Result<Vec<&[u8]>, VersionError> {
    let mut found = Vec::new();
    let mut rest = answer;
    while !rest.is_empty() {
        let digits = rest.get(..4).and_then(|digits| std::str::from_utf8(digits).ok()).ok_or(VersionError::Damaged)?;
        let length = usize::from_str_radix(digits, 16).map_err(|_| VersionError::Damaged)?;
        if length >= 4 {
            found.push(rest.get(4..length).ok_or(VersionError::Damaged)?);
        }
        rest = &rest[length.max(4)..];
    }
    Ok(found)
}
