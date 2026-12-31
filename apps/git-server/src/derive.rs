//! What is worked out from the stored objects for others to use: which large files a repository needs, and a list of
//! the files at a branch's tip.

use crate::graph::text;
use crate::refusal::Refusal;
use crate::repository::{Repositories, Snapshot, StoredPack};
use bytes::Bytes;
use flate2::{Compression, write::GzEncoder};
use rayon::prelude::*;
use std::collections::{BTreeSet, HashMap, HashSet};
use std::io::Write;
use std::sync::Arc;
use tau_git_engine::object::{Commit, Mode, entries};
use tau_git_engine::{Kind, ObjectId, Objects, Result};

/// The names of large files, sorted. Each is the SHA-256 of its content, in hex.
pub type Pointers = Arc<Vec<String>>;

/// A pointer to a large file is a small text file.
const POINTER_BYTES: usize = 1024;
const POINTER_HEAD: &[u8] = b"version https://git-lfs.github.com/spec/v1";

/// The large file that a blob stands for, and its size as written.
pub fn pointer(blob: &[u8]) -> Option<(String, Option<u64>)> {
    if blob.len() > POINTER_BYTES || !blob.starts_with(POINTER_HEAD) {
        return None;
    }
    let mut lines = blob.split(|&byte| byte == b'\n');
    let oid = lines.find_map(|line| line.strip_prefix(b"oid sha256:").filter(|hex| is_hash(hex)))?;
    let size = lines.next().and_then(|line| line.strip_prefix(b"size "));
    let size = size.and_then(|digits| std::str::from_utf8(digits).ok()?.parse().ok());
    Some((String::from_utf8_lossy(oid).into_owned(), size))
}

fn is_hash(text: &[u8]) -> bool {
    text.len() == 64 && text.iter().all(|byte| matches!(byte, b'0'..=b'9' | b'a'..=b'f'))
}

/// The file beside a pack that has its pointers. Kept outside `packs/`, where the older server's sweep would take it
/// for a pack that no manifest lists.
pub fn pointers_key(pack_key: &str) -> String {
    let name = pack_key.strip_prefix("packs/").and_then(|name| name.strip_suffix(".pack")).unwrap_or(pack_key);
    format!("pointers/{name}.txt")
}

/// Every large file that the listed packs point to.
///
/// A pack keeps what it once got, so this can name a file that only a removed branch used. It never leaves one out that
/// is in use, and what is named is what is kept.
pub async fn large_files(
    repositories: &Repositories,
    folder: &str,
    snapshot: &Snapshot,
) -> std::result::Result<Vec<String>, Refusal> {
    let mut all = BTreeSet::new();
    for held in &snapshot.packs {
        let pointers = match held.pointers.get() {
            Some(known) => known.clone(),
            None => {
                let found = Arc::new(read_pointers(repositories, folder, held).await?);
                held.pointers.get_or_init(|| found).clone()
            }
        };
        all.extend(pointers.iter().cloned());
    }
    Ok(all.into_iter().collect())
}

async fn read_pointers(
    repositories: &Repositories,
    folder: &str,
    held: &Arc<StoredPack>,
) -> std::result::Result<Vec<String>, Refusal> {
    match held.listed.pointers {
        Some(0) => return Ok(Vec::new()),
        Some(count) => {
            if let Some(found) = repositories.storage.get(folder, &pointers_key(&held.listed.key)).await? {
                let bytes = found.bytes().await?;
                let names: Vec<String> = bytes
                    .split(|&byte| byte == b'\n')
                    .filter(|name| is_hash(name))
                    .map(|name| text(name).into())
                    .collect();
                if names.len() == count as usize {
                    return Ok(names);
                }
            }
        }
        None => {}
    }
    // Written by the older server: read the pack.
    let held = held.clone();
    let scan = move || -> Result<Vec<String>> {
        let pack = &held.pack;
        let found: Result<BTreeSet<String>> = (0..pack.index().len())
            .into_par_iter()
            .filter_map(|row| match pack.kind(row) {
                Ok(Kind::Blob) => pack.read_row(row).map(|blob| pointer(&blob.data).map(|(oid, _)| oid)).transpose(),
                Ok(_) => None,
                Err(error) => Some(Err(error)),
            })
            .collect();
        Ok(found?.into_iter().collect())
    };
    Ok(tokio::task::spawn_blocking(scan).await??)
}

/// A blob's size, and the large file it stands for.
#[derive(Clone, Debug)]
pub struct BlobFacts {
    size: usize,
    pointer: Option<(String, u64)>,
}

/// The largest list that is kept. Whoever reads lists does without beyond it.
const LISTING_BYTES: usize = 4 << 20;

pub fn listing_key(commit: &ObjectId) -> String {
    format!("listings/{commit}.tsv.gz")
}

/// Lists the files of a commit, in the form of `apps/libs/api-git-core/src/store/listing.ts`. `known` spares reading
/// files that were listed before, and gets the new ones. Nothing if the list is too long.
pub fn listing(
    objects: &dyn Objects,
    commit: ObjectId,
    known: &mut HashMap<ObjectId, BlobFacts>,
) -> Result<Option<Bytes>> {
    let data = objects.need_kind(&commit, Kind::Commit)?;
    let tree = Commit::parse(&data)?.tree;
    let mut files = Vec::new();
    walk(objects, tree, &mut Vec::new(), &mut |mode, id, path| files.push((mode, id, path.to_vec())))?;
    let mut unread: Vec<ObjectId> = files
        .iter()
        .filter(|(mode, id, _)| *mode != Mode::Submodule && !known.contains_key(id))
        .map(|file| file.1)
        .collect();
    unread.sort_unstable();
    unread.dedup();
    let read: Vec<(ObjectId, BlobFacts)> = unread
        .into_par_iter()
        .map(|id| {
            let blob = objects.need(&id)?.data;
            let pointer = pointer(&blob).and_then(|(oid, size)| Some((oid, size?)));
            Ok((id, BlobFacts { size: blob.len(), pointer }))
        })
        .collect::<Result<_>>()?;
    known.extend(read);
    let mut out = GzEncoder::new(Vec::new(), Compression::new(6));
    let mut write = |text: &str| out.write_all(text.as_bytes()).expect("memory takes every write");
    write(&format!("tau-head-listing\t1\t{commit}\t{tree}"));
    for (mode, id, path) in &files {
        let facts = known.get(id).filter(|_| *mode != Mode::Submodule);
        let size = facts.map_or("-".into(), |facts| facts.size.to_string());
        let (oid, bytes) = facts
            .and_then(|facts| facts.pointer.as_ref())
            .map_or((String::new(), String::new()), |(oid, size)| (oid.clone(), size.to_string()));
        let path = text(path).replace('\\', "\\\\").replace('\t', "\\t").replace('\n', "\\n").replace('\r', "\\r");
        write(&format!("\n{}\t{id}\t{size}\t{oid}\t{bytes}\t{path}", text(mode.text())));
    }
    let bytes = out.finish().expect("memory takes every write");
    // Only what is listed now: files that are gone would add up.
    let listed: HashSet<ObjectId> = files.iter().map(|file| file.1).collect();
    known.retain(|id, _| listed.contains(id));
    Ok((bytes.len() <= LISTING_BYTES).then(|| bytes.into()))
}

/// Calls `see` for every file below a folder, in Git's order. Folders themselves are left out.
pub fn walk(
    objects: &dyn Objects,
    tree: ObjectId,
    path: &mut Vec<u8>,
    see: &mut dyn FnMut(Mode, ObjectId, &[u8]),
) -> Result<()> {
    if path.len() > 64 << 10 {
        return Err(tau_git_engine::Error::TooLarge("path"));
    }
    let data = objects.need_kind(&tree, Kind::Tree)?;
    for entry in entries(&data) {
        let entry = entry?;
        let length = path.len();
        if length > 0 {
            path.push(b'/');
        }
        path.extend_from_slice(entry.name);
        match entry.mode {
            Mode::Tree => walk(objects, entry.id, path, see)?,
            mode => see(mode, entry.id, path),
        }
        path.truncate(length);
    }
    Ok(())
}
