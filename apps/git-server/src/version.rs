//! One exact version for a link: found by its SHA-256 name, and sent as the objects that prove it.
//!
//! A commit's SHA-256 name contains its parents' names, so naming one takes the names of all its history. They are kept
//! in the bucket, and only what is new is hashed.

use crate::graph;
use crate::limits;
use crate::refusal::Refusal;
use crate::repository::Snapshot;
use bytes::Bytes;
use flate2::{Compression, write::GzEncoder};
use sha2::{Digest, Sha256};
use std::collections::{HashMap, HashSet, VecDeque};
use std::io::Write;
use tau_git_engine::names256::Names;
use tau_git_engine::object::{Commit, Mode, entries};
use tau_git_engine::{Error, Kind, ObjectId, ObjectId256, Objects, Result};

pub const NAMES_KEY: &str = "names/sha256";
const ROW: usize = ObjectId::LENGTH + ObjectId256::LENGTH;

#[derive(serde::Deserialize)]
pub struct VersionAsked {
    pub name: String,
    /// Its path from the top, or empty for all of it.
    pub folder: String,
}

#[derive(serde::Deserialize)]
pub struct VersionNameAsked {
    pub commit: String,
}

/// Both names of every object, one after another, and a hash over all of them. A damaged file counts as none.
pub fn read_names(file: &[u8]) -> Names {
    let Some((rows, hash)) = file.split_last_chunk::<32>() else { return Names::default() };
    if Sha256::digest(rows)[..] != hash[..] {
        return Names::default();
    }
    let rows = rows.as_chunks::<ROW>().0.iter().filter_map(|row| {
        let (old, new) = row.split_at(ObjectId::LENGTH);
        Some((ObjectId::read(old).ok()?, ObjectId256::read(new).ok()?))
    });
    Names::from_known(rows)
}

pub fn write_names(names: &Names) -> Bytes {
    let mut file: Vec<u8> = names.iter().flat_map(|(old, new)| old.0.into_iter().chain(new.0)).collect();
    let hash = Sha256::digest(&file);
    file.extend_from_slice(&hash);
    file.into()
}

/// The commits that a branch or tag of the project leads to. What Tau keeps beside them, such as chats, is in no link.
fn tips(open: &Snapshot) -> Result<Vec<ObjectId>> {
    let mut tips = Vec::new();
    for (name, held) in open.manifest().iter().flat_map(|manifest| &manifest.refs) {
        if name.starts_with("refs/heads/") || name.starts_with("refs/tags/") {
            tips.extend(graph::peel_to_commit(open, held.oid)?);
        }
    }
    Ok(tips)
}

/// Names every commit that can have a name, parents first. Git defines none for a commit with a header it does not know
/// or with a submodule, nor for any that comes after one.
pub fn add_names(open: &Snapshot, names: &mut Names) -> Result<()> {
    let mut next = tips(open)?;
    let mut waiting: HashMap<ObjectId, usize> = HashMap::new();
    let mut children: HashMap<ObjectId, Vec<ObjectId>> = HashMap::new();
    let mut ready = VecDeque::new();
    while let Some(id) = next.pop() {
        if waiting.contains_key(&id) || names.get(&id).is_some() {
            continue;
        }
        let parents: HashSet<ObjectId> = graph::node(open, &id)?.parents.into_iter().collect();
        let mut left = 0;
        for parent in parents {
            if names.get(&parent).is_none() {
                left += 1;
                children.entry(parent).or_default().push(id);
                next.push(parent);
            }
        }
        waiting.insert(id, left);
        if left == 0 {
            ready.push_back(id);
        }
    }
    while let Some(id) = ready.pop_front() {
        match names.name(open, id) {
            Ok(_) => {}
            Err(Error::UnknownHeader | Error::Submodule(_)) => continue,
            Err(error) => return Err(error),
        }
        for child in children.remove(&id).unwrap_or_default() {
            let left = waiting.entry(child).or_default();
            *left -= 1;
            if *left == 0 {
                ready.push_back(child);
            }
        }
    }
    Ok(())
}

fn is_served(open: &Snapshot, commit: ObjectId) -> Result<bool> {
    graph::reaches(open, tips(open)?, &HashSet::from([commit]))
}

pub fn name(open: &Snapshot, names: &Names, commit: ObjectId) -> std::result::Result<ObjectId256, Refusal> {
    if !is_served(open, commit)? {
        return Err(Refusal::no_version());
    }
    names.get(&commit).ok_or_else(|| {
        let message = "Git defines no SHA-256 name for this version, because it or one before it has an undecided \
                       conflict or a submodule.";
        Refusal::new(422, "GIT_VERSION_HAS_NO_NAME", message)
    })
}

/// The commit, the folders on the way to `folder`, and everything below it, each object once: its kind, a space, its
/// length, a zero byte and its content with SHA-256 names, one after another and compressed as a whole.
pub fn pack(open: &Snapshot, names: &Names, name: ObjectId256, folder: &str) -> std::result::Result<Bytes, Refusal> {
    let found = names.iter().find(|(_, held)| **held == name).map(|(id, _)| *id);
    let Some(commit) = found.filter(|id| open.read(id).is_ok_and(|held| held.is_some_and(|o| o.kind == Kind::Commit)))
    else {
        return Err(Refusal::no_version());
    };
    if !is_served(open, commit)? {
        return Err(Refusal::no_version());
    }
    let mut out = Out { names, seen: HashSet::new(), size: 0, zip: GzEncoder::new(Vec::new(), Compression::new(6)) };
    let data = open.need_kind(&commit, Kind::Commit)?;
    out.add(commit, Kind::Commit, &data)?;
    let mut at = Commit::parse(&data)?.tree;
    for part in folder.split('/').filter(|_| !folder.is_empty()) {
        let data = open.need_kind(&at, Kind::Tree)?;
        out.add(at, Kind::Tree, &data)?;
        let below = entries(&data).find(|entry| entry.as_ref().map_or(true, |entry| entry.name == part.as_bytes()));
        match below.transpose()? {
            Some(entry) if entry.mode == Mode::Tree => at = entry.id,
            _ => return Err(Refusal::no_version()),
        }
    }
    let mut next = vec![at];
    while let Some(id) = next.pop() {
        if out.seen.contains(&id) {
            continue;
        }
        let object = open.need(&id)?;
        out.add(id, object.kind, &object.data)?;
        if object.kind == Kind::Tree {
            for entry in entries(&object.data) {
                next.push(entry?.id);
            }
        }
    }
    Ok(out.zip.finish().map_err(Refusal::failed)?.into())
}

struct Out<'a> {
    names: &'a Names,
    seen: HashSet<ObjectId>,
    size: usize,
    zip: GzEncoder<Vec<u8>>,
}

impl Out<'_> {
    fn add(&mut self, id: ObjectId, kind: Kind, data: &[u8]) -> std::result::Result<(), Refusal> {
        if !self.seen.insert(id) {
            return Ok(());
        }
        let content = self.names.content(kind, data)?;
        let head = format!("{} {}\0", kind.name(), content.len());
        self.size += head.len() + content.len();
        if self.size > limits::VERSION_BYTES {
            return Err(Refusal::new(413, "GIT_VERSION_TOO_LARGE", "This version is too large to open from a link."));
        }
        self.zip.write_all(head.as_bytes()).and_then(|()| self.zip.write_all(&content)).map_err(Refusal::failed)
    }
}
