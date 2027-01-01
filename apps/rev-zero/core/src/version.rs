//! One exact version of a project, read straight from github.com or from Tau.
//!
//! [`VersionReader`] says what to ask GitHub for and takes the answers, and the app only carries both. An object is
//! kept under the hash of its own bytes and used only when the version, or something the version names, asks for that
//! hash. So whoever answers can leave something out, which is an error, and can never put in anything else.
//!
//! GitHub is asked in Git's protocol and names objects with SHA-1. Tau answers at once with all objects of the version,
//! under their SHA-256 names ([`VersionReader::whole`]).
//!
//! What may be opened is decided by the rules in `protocol/link.rs`.

use std::collections::{HashMap, HashSet};
use std::sync::{Mutex, MutexGuard, PoisonError};

use tau_git_engine::object::{Commit, Mode, entries, is_unsafe_name};
use tau_git_engine::pack::Ingest;
use tau_git_engine::{Error, Kind, Limits, ObjectId, ObjectId256, Sha1};

use crate::engine::ProjectFile;
use crate::shared::{read_manifest, read_values, values_path};
use crate::protocol::{
    FramedKind, LinkEntry, LinkHost, LinkRefusal, LinkStep, LinkWalk, StartKind, folder_bytes, folder_letters, framed, link_parts, link_source, link_step, start_kind, stays_inside,
    version_digits,
};

/// Who keeps a version that a link names.
#[derive(uniffi::Enum, Clone, Copy, Debug, PartialEq, Eq)]
pub enum VersionHost {
    GitHub,
    Tau,
}

/// Names one version of a project.
#[derive(uniffi::Record, Clone, Debug, PartialEq, Eq)]
pub struct VersionLink {
    pub host: VersionHost,
    /// GitHub's number for the repository, which stays when it is renamed, or Tau's id of the project.
    pub repository: String,
    /// The commit in hexadecimal digits: Git's 40 on GitHub, and the 64 of its SHA-256 name in Tau.
    pub version: String,
    /// The project's folder in it. Empty for the repository's own.
    pub folder: String,
}

const LINK: &str = "/s/git~";
const HOSTS: [(VersionHost, LinkHost, &str); 2] = [(VersionHost::GitHub, LinkHost::GitHub, "github-"), (VersionHost::Tau, LinkHost::Tau, "tau-")];

/// The version that the path of an address names, or `None` when it is not such a link.
#[uniffi::export]
pub fn read_version_link(path: String) -> Option<VersionLink> {
    let text = path.strip_prefix(LINK)?;
    let (host, rule, rest) = HOSTS.iter().find_map(|(host, rule, name)| Some((*host, *rule, text.strip_prefix(name)?)))?;
    let parts = link_parts(rest.as_bytes(), rule, version_digits(rule))?;
    let mut folder = Vec::new();
    for letters in parts.folder.chunks(4) {
        let (bytes, count) = folder_bytes(letters)?;
        folder.extend_from_slice(&bytes[..count]);
    }
    if !folder.is_empty() && !stays_inside(&folder) {
        return None;
    }
    let text = |bytes: &[u8]| String::from_utf8(bytes.to_vec()).ok();
    Some(VersionLink { host, repository: text(parts.repository)?, version: text(parts.version)?, folder: text(&folder)? })
}

/// What the lock file of a project says of the project that a link names, as a library of parts: the link without its version. `None`
/// when no link can name it.
pub(crate) fn link_from(link: &VersionLink) -> Option<String> {
    let path = version_link_path(link.clone())?;
    let (_, rule, host) = HOSTS.iter().find(|(host, ..)| *host == link.host)?;
    let (project, folder) = link_source(path.strip_prefix(LINK)?.strip_prefix(host)?.as_bytes(), *rule, version_digits(*rule))?;
    let text = |bytes: &[u8]| String::from_utf8(bytes.to_vec()).ok();
    Some(format!("git~{host}{}{}", text(project)?, text(folder)?))
}

/// The path of the link to a version, or `None` when no link can name it.
#[uniffi::export]
pub fn version_link_path(link: VersionLink) -> Option<String> {
    let (_, _, host) = HOSTS.iter().find(|(host, ..)| *host == link.host)?;
    let mut path = format!("{LINK}{host}{}.{}", link.repository, link.version);
    if !link.folder.is_empty() {
        path.push('.');
        for bytes in link.folder.as_bytes().chunks(3) {
            path.extend(folder_letters(bytes)[..=bytes.len()].iter().map(|letter| char::from(*letter)));
        }
    }
    (read_version_link(path.clone()).as_ref() == Some(&link)).then_some(path)
}

/// Why nothing of a version is opened.
#[derive(uniffi::Enum, Clone, Copy, Debug, PartialEq, Eq)]
pub enum VersionObstacle {
    /// A part of it is another repository.
    OtherRepository,
    /// A file that only points at another one.
    Pointer,
    /// A file that is kept outside Git, so that only its description is here.
    LargeFile,
    /// A name that could not be written, or would be written somewhere else.
    Name,
    /// Two names that some devices take for the same one.
    SameName,
    /// More files or folders than are opened.
    TooMany,
}

#[derive(uniffi::Record, Clone, Debug, PartialEq, Eq)]
pub struct VersionFinding {
    pub path: String,
    pub obstacle: VersionObstacle,
}

/// Something a folder of the version names, whether or not it was read.
#[derive(uniffi::Record, Clone, Debug, PartialEq, Eq)]
pub struct VersionEntry {
    /// From the repository's own folder. Bytes, because Git allows names that are no text.
    pub path: Vec<u8>,
    /// As Git writes it, such as `100644`.
    pub mode: String,
    /// The object's name in hexadecimal digits.
    pub object: String,
}

/// What a version consists of.
#[derive(uniffi::Record, Clone, Debug, Default, PartialEq, Eq)]
pub struct VersionTree {
    pub version: String,
    /// The repository's own folder in that version.
    pub root: String,
    /// All entries of each folder on the way to the project's folder, and all in it that belong to the model. None for a
    /// version from Tau, which nothing is made from.
    pub entries: Vec<VersionEntry>,
    /// When there are any, nothing is opened.
    pub findings: Vec<VersionFinding>,
}

/// How a project says it starts.
#[derive(uniffi::Record, Clone, Debug, Default, PartialEq, Eq)]
pub struct VersionStart {
    pub name: Option<String>,
    /// The file the model starts in. `None` when the version has no model that Rev0 can open.
    pub entry: Option<String>,
    /// Values set over the model's own.
    pub overrides: HashMap<String, String>,
}

#[derive(uniffi::Error, thiserror::Error, Clone, Copy, Debug, PartialEq, Eq)]
pub enum VersionError {
    #[error("The repository does not have this version.")]
    Missing,
    #[error("What arrived is not the version this link names.")]
    Damaged,
    #[error("This version is too large to open.")]
    TooLarge,
    #[error("This version does not have the folder this link names.")]
    NoFolder,
    #[error("This version holds something that cannot be opened.")]
    Obstructed,
}

impl From<Error> for VersionError {
    fn from(error: Error) -> Self {
        match error {
            Error::TooLarge(_) => Self::TooLarge,
            _ => Self::Damaged,
        }
    }
}

/// Rev0 kept projects in a file of this name once, so the app does not show one from elsewhere. Nothing reads or changes it.
pub(crate) const PROJECT: &str = "project.json";
pub(crate) const MANIFEST: &str = "tau.json";
/// Where Tau keeps the values that are set over a model's own (`shared.rs`).
const VALUES: &str = ".tau/parameters";
/// Trees are small, and a repository can have very many.
pub(crate) const TREES: Limits = Limits { object_bytes: 16 << 20, objects: 400_000, total_bytes: 64 << 20, delta_depth: 4096, kept_bytes: 32 << 20 };
pub(crate) const FILES: Limits = Limits { object_bytes: 50 << 20, objects: 1000, total_bytes: 50 << 20, delta_depth: 4096, kept_bytes: 32 << 20 };
pub(crate) const POINTER: &[u8] = b"version https://git-lfs.github.com/spec/v1\n";

pub(crate) type Held = HashMap<ObjectId, (Kind, Vec<u8>)>;

pub(crate) struct File {
    /// From the project's folder.
    pub path: String,
    pub object: ObjectId,
}

#[derive(Default)]
struct Reading {
    held: Held,
    /// Set once the version and its folders are here.
    tree: Option<VersionTree>,
    files: Vec<File>,
}

/// Reads one version. Ask for [`VersionReader::request`], send it to the repository's `git-upload-pack`, hand the
/// answer to [`VersionReader::receive`], and go on until there is no request.
#[derive(uniffi::Object)]
pub struct VersionReader {
    version: ObjectId,
    folder: String,
    reading: Mutex<Reading>,
}

#[uniffi::export]
impl VersionReader {
    #[uniffi::constructor]
    pub fn new(version: String, folder: String) -> Result<Self, VersionError> {
        let version = ObjectId::from_hex(version.as_bytes()).ok_or(VersionError::Missing)?;
        if !folder.is_empty() && !stays_inside(folder.as_bytes()) {
            return Err(VersionError::NoFolder);
        }
        Ok(Self { version, folder, reading: Mutex::default() })
    }

    /// One version that Tau has sent as a whole: its objects one after another, with SHA-256 names in them. Nothing is
    /// left to ask for.
    #[uniffi::constructor]
    pub fn whole(version: String, folder: String, answer: &[u8]) -> Result<Self, VersionError> {
        let name = ObjectId256::from_hex(version.as_bytes()).ok_or(VersionError::Missing)?;
        if !folder.is_empty() && !stays_inside(folder.as_bytes()) {
            return Err(VersionError::NoFolder);
        }
        let mut objects = Numbered::read(answer)?;
        let root = objects.top(name)?;
        let (mut tree, files) = walk_from(&objects.held, root, &folder)?;
        (tree.version, tree.entries) = (version, Vec::new());
        tree.root.clear();
        let mut reading = Reading { held: objects.held, tree: Some(tree), files };
        let files: HashSet<ObjectId> = reading.files.iter().map(|file| file.object).collect();
        reading.held.retain(|object, _| files.contains(object));
        reading.arrived()?;
        Ok(Self { version: ObjectId([0; 20]), folder, reading: Mutex::new(reading) })
    }

    /// The next thing to send to GitHub, or `None` when all is here or nothing will be opened.
    pub fn request(&self) -> Option<Vec<u8>> {
        let reading = self.reading();
        let Some(tree) = &reading.tree else { return Some(fetch(&[self.version], true)) };
        let wanted = reading.wanted();
        (tree.findings.is_empty() && !wanted.is_empty()).then(|| fetch(&wanted, false))
    }

    /// Take GitHub's answer to the last request.
    pub fn receive(&self, answer: Vec<u8>) -> Result<(), VersionError> {
        let mut reading = self.reading();
        let is_first = reading.tree.is_none();
        let limits = if is_first { TREES } else { FILES };
        let wanted: HashSet<ObjectId> = reading.wanted().into_iter().collect();
        // Nothing that was not asked for takes room.
        let is_wanted = |kind: Kind, id| if is_first { kind != Kind::Blob } else { wanted.contains(&id) };
        packed_objects(&answer, limits, is_wanted, |id, kind, data| drop(reading.held.insert(id, (kind, data))))?;
        if is_first {
            let (tree, files) = walk(&reading.held, self.version, &self.folder)?;
            (reading.tree, reading.files) = (Some(tree), files);
            // Only the files are asked for from here on.
            reading.held.clear();
        } else {
            reading.arrived()?;
        }
        Ok(())
    }

    /// What the version consists of, once its folders are here.
    pub fn tree(&self) -> Option<VersionTree> {
        self.reading().tree.clone()
    }

    /// The model's files, exactly as the version has them, by path from the project's folder. With them come `tau.json`
    /// and the files of values, so that what they hold beyond Rev0's use is kept.
    pub fn files(&self) -> Result<Vec<ProjectFile>, VersionError> {
        let reading = self.reading();
        reading.check()?;
        let files = reading.files.iter().filter(|file| file.path != PROJECT);
        files.map(|file| Ok(ProjectFile { path: file.path.clone(), bytes: Some(reading.bytes(file)?.to_vec()) })).collect()
    }

    /// Where the model starts: in the file that was `picked`, or as the project says, or else in the one file that can
    /// only be it. The values are those for that file.
    pub fn start(&self, picked: Option<String>) -> Result<VersionStart, VersionError> {
        let reading = self.reading();
        reading.check()?;
        let content = |path: &str| {
            let file = reading.files.iter().find(|file| file.path == path)?;
            Some(reading.bytes(file).ok()?.to_vec())
        };
        let manifest = content(MANIFEST).and_then(read_manifest);
        let has = |path: &str| is_model(path) && reading.files.iter().any(|file| file.path == path);
        let entry = match picked.or_else(|| manifest.as_ref()?.start.clone()) {
            Some(path) => Some(path).filter(|path| has(path)),
            None => ["main.scad", "main.ts", "main.field"].into_iter().find(|path| has(path)).map(str::to_owned).or_else(|| {
                let mut models = reading.files.iter().filter(|file| is_model(&file.path));
                models.next().filter(|_| models.next().is_none()).map(|file| file.path.clone())
            }),
        };
        let values = entry.clone().and_then(|entry| content(&values_path(entry))).and_then(read_values).unwrap_or_default();
        Ok(VersionStart {
            name: manifest.map(|manifest| manifest.name).filter(|name| !name.trim().is_empty()),
            entry,
            overrides: values.into_iter().map(|value| (value.name, value.literal)).collect(),
        })
    }
}

impl VersionReader {
    fn reading(&self) -> MutexGuard<'_, Reading> {
        self.reading.lock().unwrap_or_else(PoisonError::into_inner)
    }
}

impl Reading {
    /// The files that are not here yet, each once.
    fn wanted(&self) -> Vec<ObjectId> {
        let mut seen = HashSet::new();
        self.files.iter().map(|file| file.object).filter(|object| !self.held.contains_key(object) && seen.insert(*object)).collect()
    }

    /// All that was asked for is here, or should be.
    fn arrived(&mut self) -> Result<(), VersionError> {
        let Some(tree) = &mut self.tree else { return Err(VersionError::Missing) };
        // Of a version that is not opened the files do not matter.
        if !tree.findings.is_empty() {
            return Ok(());
        }
        for file in &self.files {
            match self.held.get(&file.object) {
                Some((Kind::Blob, bytes)) if bytes.starts_with(POINTER) => {
                    tree.findings.push(VersionFinding { path: file.path.clone(), obstacle: VersionObstacle::LargeFile });
                }
                Some((Kind::Blob, _)) => {}
                _ => return Err(VersionError::Damaged),
            }
        }
        Ok(())
    }

    fn check(&self) -> Result<(), VersionError> {
        let tree = self.tree.as_ref().ok_or(VersionError::Missing)?;
        if tree.findings.is_empty() { Ok(()) } else { Err(VersionError::Obstructed) }
    }

    fn bytes(&self, file: &File) -> Result<&[u8], VersionError> {
        match self.held.get(&file.object) {
            Some((Kind::Blob, bytes)) => Ok(bytes),
            _ => Err(VersionError::Damaged),
        }
    }
}

/// Whether a model can start in the file.
fn is_model(path: &str) -> bool {
    start_kind(path.as_bytes()).is_some()
}

/// Whether the file can only be a model. A script can be anything, and most that end in `.tsx` are pages of the web.
pub(crate) fn is_plain_model(path: &str) -> bool {
    !path.ends_with(".tsx") && start_kind(path.as_bytes()).is_some_and(|kind| kind != StartKind::Exact)
}

/// Whether a path in a project's folder is the app's or Tau's own. What is hidden is never part of a model, and only the
/// values set over it are taken from there.
fn is_private(path: &[u8]) -> bool {
    let is_values = path.strip_prefix(VALUES.as_bytes()).is_some_and(|rest| rest.starts_with(b"/"));
    path.starts_with(b".") && !is_values && !holds_values(path) || matches!(path, b"thumbnail.png" | b"turntable.plist")
}

fn holds_values(path: &[u8]) -> bool {
    path == b".tau" || path == VALUES.as_bytes()
}

/// Whether a file that was taken is one that Tau describes the project with.
pub(crate) fn is_shared(path: &str) -> bool {
    path == MANIFEST || path.starts_with(VALUES)
}

pub(crate) fn need(held: &Held, object: ObjectId, kind: Kind) -> Result<&[u8], VersionError> {
    held.get(&object).filter(|(found, _)| *found == kind).map(|(_, bytes)| bytes.as_slice()).ok_or(VersionError::Damaged)
}

/// The objects of a version from Tau, under numbers in place of their SHA-256 names, which are longer than the names
/// the walk goes by. An object gets the number of the hash of its own bytes, so a number stands for one name and holds
/// nothing else.
#[derive(Default)]
pub(crate) struct Numbered {
    numbers: HashMap<ObjectId256, ObjectId>,
    pub held: Held,
}

impl Numbered {
    pub fn read(mut answer: &[u8]) -> Result<Self, VersionError> {
        let mut objects = Self::default();
        while !answer.is_empty() {
            let (kind, start, end) = framed(answer).ok_or(VersionError::Damaged)?;
            let kind = match kind {
                FramedKind::Commit => Kind::Commit,
                FramedKind::Tree => Kind::Tree,
                FramedKind::Blob => Kind::Blob,
            };
            let data = &answer[start..end];
            let number = objects.number(ObjectId256::of(kind, data));
            let data = if kind == Kind::Tree { objects.renamed(data)? } else { data.to_vec() };
            objects.held.insert(number, (kind, data));
            answer = &answer[end..];
        }
        Ok(objects)
    }

    fn number(&mut self, name: ObjectId256) -> ObjectId {
        let next = self.numbers.len() as u64;
        *self.numbers.entry(name).or_insert_with(|| {
            let mut number = [0; ObjectId::LENGTH];
            number[8..16].copy_from_slice(&next.to_le_bytes());
            ObjectId(number)
        })
    }

    /// A folder with numbers in place of names.
    fn renamed(&mut self, mut folder: &[u8]) -> Result<Vec<u8>, VersionError> {
        let mut out = Vec::with_capacity(folder.len());
        while !folder.is_empty() {
            let end = folder.iter().position(|&byte| byte == 0).ok_or(VersionError::Damaged)? + 1;
            let (head, rest) = folder.split_at(end);
            let (name, rest) = rest.split_first_chunk().ok_or(VersionError::Damaged)?;
            out.extend_from_slice(head);
            out.extend_from_slice(&self.number(ObjectId256(*name)).0);
            folder = rest;
        }
        Ok(out)
    }

    /// The version's own folder.
    pub fn top(&mut self, version: ObjectId256) -> Result<ObjectId, VersionError> {
        let number = self.number(version);
        let commit = need(&self.held, number, Kind::Commit)?;
        let name = commit.strip_prefix(b"tree ").and_then(|rest| rest.split(|&byte| byte == b'\n').next());
        let name = name.and_then(ObjectId256::from_hex).ok_or(VersionError::Damaged)?;
        Ok(self.number(name))
    }
}

pub(crate) fn walk(held: &Held, version: ObjectId, folder: &str) -> Result<(VersionTree, Vec<File>), VersionError> {
    let root = Commit::parse(need(held, version, Kind::Commit)?)?.tree;
    let (mut tree, files) = walk_from(held, root, folder)?;
    tree.version = version.to_string();
    Ok((tree, files))
}

fn walk_from(held: &Held, root: ObjectId, folder: &str) -> Result<(VersionTree, Vec<File>), VersionError> {
    let mut tree = VersionTree { root: root.to_string(), ..VersionTree::default() };
    let mut files = Vec::new();

    let (mut at, mut above) = (root, Vec::new());
    for name in folder.split('/').filter(|name| !name.is_empty()) {
        let mut next = None;
        for entry in entries(need(held, at, Kind::Tree)?) {
            let entry = entry?;
            tree.entries.push(listed(&above, &entry));
            if entry.name == name.as_bytes() && entry.mode == Mode::Tree {
                next = Some(entry.id);
            }
        }
        at = next.ok_or(VersionError::NoFolder)?;
        above.extend_from_slice(name.as_bytes());
        above.push(b'/');
    }

    let mut taken = LinkWalk::default();
    let mut waiting = vec![(at, Vec::new())];
    while let Some((object, inside)) = waiting.pop() {
        let mut names = HashSet::new();
        for entry in entries(need(held, object, Kind::Tree)?) {
            let entry = entry?;
            tree.entries.push(listed(&[above.as_slice(), &inside].concat(), &entry));
            let path = [inside.as_slice(), entry.name].concat();
            let kind = match entry.mode {
                Mode::Tree => LinkEntry::Folder,
                _ if entry.mode.kind() == Some(Kind::Blob) && !is_pointer(entry.mode) => LinkEntry::File,
                _ => LinkEntry::Elsewhere,
            };
            let text = std::str::from_utf8(&path).ok().filter(|_| !is_unsafe_name(entry.name));
            // Lower case is how a device that does not tell them apart would compare two names.
            let is_new = names.insert(String::from_utf8_lossy(entry.name).to_lowercase());
            let obstacle = match (text, link_step(taken, kind, &path, is_private(&path))) {
                (None, _) | (_, LinkStep::Refuse(LinkRefusal::Unsafe)) => VersionObstacle::Name,
                (_, LinkStep::Refuse(LinkRefusal::Elsewhere)) if is_pointer(entry.mode) => VersionObstacle::Pointer,
                (_, LinkStep::Refuse(LinkRefusal::Elsewhere)) => VersionObstacle::OtherRepository,
                (_, LinkStep::Refuse(LinkRefusal::TooMany)) => VersionObstacle::TooMany,
                _ if !is_new => VersionObstacle::SameName,
                // Sending a value would put a folder in its place.
                _ if kind == LinkEntry::File && holds_values(&path) => VersionObstacle::Name,
                (_, LinkStep::Skip) => continue,
                (Some(path), LinkStep::Take(next)) => {
                    taken = next;
                    match kind {
                        LinkEntry::Folder => waiting.push((entry.id, [path.as_bytes(), b"/"].concat())),
                        _ => files.push(File { path: path.to_owned(), object: entry.id }),
                    }
                    continue;
                }
            };
            tree.findings.push(VersionFinding { path: String::from_utf8_lossy(&path).into_owned(), obstacle });
            if obstacle == VersionObstacle::TooMany {
                return Ok((tree, files));
            }
        }
    }
    Ok((tree, files))
}

fn is_pointer(mode: Mode) -> bool {
    mode.text() == b"120000"
}

fn listed(above: &[u8], entry: &tau_git_engine::object::Entry<'_>) -> VersionEntry {
    VersionEntry {
        path: [above, entry.name].concat(),
        mode: String::from_utf8_lossy(entry.mode.text()).into_owned(),
        object: entry.id.to_string(),
    }
}

/// A fetch of named objects without their history, in version 2 of Git's protocol.
pub(crate) fn fetch(objects: &[ObjectId], without_files: bool) -> Vec<u8> {
    fetch_with(objects, if without_files { &["deepen 1\n", "filter blob:none\n"] } else { &["deepen 1\n"] })
}

/// A fetch of all versions up to this one, without a file or a folder of any.
pub(crate) fn fetch_history(version: ObjectId) -> Vec<u8> {
    fetch_with(&[version], &["filter tree:0\n"])
}

fn fetch_with(objects: &[ObjectId], words: &[&str]) -> Vec<u8> {
    let mut body = Vec::new();
    let mut line = |text: &str| body.extend_from_slice(format!("{:04x}{text}", text.len() + 4).as_bytes());
    line("command=fetch\n");
    line("object-format=sha1\n");
    body.extend_from_slice(b"0001");
    let mut line = |text: &str| body.extend_from_slice(format!("{:04x}{text}", text.len() + 4).as_bytes());
    line("no-progress\n");
    line("ofs-delta\n");
    words.iter().for_each(|word| line(word));
    for object in objects {
        line(&format!("want {object}\n"));
    }
    line("done\n");
    body.extend_from_slice(b"0000");
    body
}

/// Hands over the objects in the answer to a fetch that are wanted, each under the hash of its own bytes.
pub(crate) fn packed_objects(
    answer: &[u8],
    limits: Limits,
    is_wanted: impl Fn(Kind, ObjectId) -> bool + Sync,
    mut take: impl FnMut(ObjectId, Kind, Vec<u8>),
) -> Result<(), VersionError> {
    let pack = packed(answer)?;
    let found = Mutex::new(Vec::new());
    let ingest = Ingest { limits, sha1: Sha1::Checked, strict: false, bases: None };
    ingest.run(&pack, |seen| {
        if is_wanted(seen.kind, seen.id) {
            found.lock().unwrap_or_else(PoisonError::into_inner).push((seen.id, seen.kind, seen.data.to_vec()));
        }
        Ok(())
    })?;
    found.into_inner().unwrap_or_else(PoisonError::into_inner).into_iter().for_each(|(id, kind, data)| take(id, kind, data));
    Ok(())
}

/// The pack in the answer to a fetch: the first band of its `packfile` section.
fn packed(answer: &[u8]) -> Result<Vec<u8>, VersionError> {
    let mut pack = Vec::new();
    let mut is_pack = false;
    let mut rest = answer;
    while !rest.is_empty() {
        let digits = rest.get(..4).and_then(|digits| std::str::from_utf8(digits).ok()).ok_or(VersionError::Damaged)?;
        let length = usize::from_str_radix(digits, 16).map_err(|_| VersionError::Damaged)?;
        // The marks between sections and at the end.
        if length < 4 {
            rest = &rest[4..];
            continue;
        }
        let line = rest.get(4..length).ok_or(VersionError::Damaged)?;
        rest = &rest[length..];
        match line {
            _ if !is_pack && line.starts_with(b"ERR ") => return Err(VersionError::Missing),
            _ if !is_pack => is_pack = line == b"packfile\n",
            [1, bytes @ ..] => pack.extend_from_slice(bytes),
            [3, ..] => return Err(VersionError::Missing),
            _ => {}
        }
    }
    if pack.is_empty() { Err(VersionError::Damaged) } else { Ok(pack) }
}
