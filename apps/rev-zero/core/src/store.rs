//! Finished geometry on disk: one file for each shape and one for each saved build.
//!
//! A file is named by the key of what it holds, so it is never out of date, only unused. It is
//! written beside its place and renamed into it, and carries a digest of its contents. A file
//! that was cut short or damaged reads as absent, and costs one rebuild.

use std::fs::{self, File};
use std::io::{Read, Write};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::time::{Duration, SystemTime};

use sha2::{Digest, Sha256};

use crate::kernel::ShapeKey;
use crate::protocol::{keep_stored, storage_budget};

/// Raise it when the layout of a file changes.
const MAGIC: &[u8; 8] = b"rev0geo1";
const HEADER: usize = 8 + 32;
/// The ending of a file that is still being written.
const UNFINISHED: &str = "part";

#[derive(Clone, Copy, PartialEq, Eq)]
pub(crate) enum Kind {
    Shape,
    Build,
    /// Why a kernel could not make a shape.
    Failure,
    /// What a task of a scene asked and answered, the newest first.
    Facts,
    /// What came of one test of a model, the newest first.
    Tested,
}

const KINDS: [Kind; 5] = [Kind::Shape, Kind::Build, Kind::Failure, Kind::Facts, Kind::Tested];

/// One file of the store.
pub(crate) struct Stored {
    pub kind: Kind,
    pub key: ShapeKey,
    pub bytes: u64,
    pub used: SystemTime,
}

impl Kind {
    fn ending(self) -> &'static str {
        match self {
            Self::Shape => "shape",
            Self::Build => "build",
            Self::Failure => "failure",
            Self::Facts => "facts",
            Self::Tested => "tested",
        }
    }
}

pub(crate) struct Store {
    folder: PathBuf,
}

fn digest(key: ShapeKey, contents: &[u8]) -> [u8; 32] {
    // The key is part of it, so a file that was moved to another name does not match.
    Sha256::new().chain_update(key.0).chain_update(contents).finalize().into()
}

impl Store {
    pub fn new(folder: PathBuf) -> std::io::Result<Self> {
        fs::create_dir_all(&folder)?;
        Ok(Self { folder })
    }

    fn path(&self, kind: Kind, key: ShapeKey) -> PathBuf {
        self.folder.join(format!("{key:?}.{}", kind.ending()))
    }

    /// Hand the contents to `decode` if they are whole, and mark the file as used today.
    pub fn read<T>(&self, kind: Kind, key: ShapeKey, decode: impl FnOnce(&[u8]) -> Option<T>) -> Option<T> {
        let path = self.path(kind, key);
        let mut file = File::options().read(true).write(true).open(&path).ok()?;
        let mut bytes = Vec::with_capacity(usize::try_from(file.metadata().ok()?.len()).ok()?);
        file.read_to_end(&mut bytes).ok()?;
        let value = bytes
            .split_first_chunk::<8>()
            .filter(|(magic, _)| *magic == MAGIC)
            .and_then(|(_, rest)| rest.split_first_chunk::<32>())
            .filter(|(expected, contents)| **expected == digest(key, contents))
            .and_then(|(_, contents)| decode(contents));
        if value.is_some() {
            // Only the order of clearing out depends on the time, so a failure is harmless.
            let _ = file.set_modified(SystemTime::now());
        } else {
            let _ = fs::remove_file(&path);
        }
        value
    }

    pub fn write(&self, kind: Kind, key: ShapeKey, contents: &[u8]) -> std::io::Result<()> {
        let path = self.path(kind, key);
        // Another project may be writing the same one now.
        static WRITTEN: AtomicU64 = AtomicU64::new(0);
        let count = WRITTEN.fetch_add(1, Ordering::Relaxed);
        let unfinished = path.with_extension(format!("{}-{count}.{UNFINISHED}", std::process::id()));
        let written = File::create(&unfinished).and_then(|mut file| {
            let mut header = Vec::with_capacity(HEADER);
            header.extend_from_slice(MAGIC);
            header.extend_from_slice(&digest(key, contents));
            file.write_all(&header)?;
            file.write_all(contents)
        });
        written.and_then(|()| fs::rename(&unfinished, &path)).inspect_err(|_| {
            let _ = fs::remove_file(&unfinished);
        })
    }

    /// Everything here that is whole.
    pub fn list(&self) -> Vec<Stored> {
        let mut stored = Vec::new();
        for entry in fs::read_dir(&self.folder).into_iter().flatten().flatten() {
            let path = entry.path();
            let Ok(about) = entry.metadata() else { continue };
            let Some((kind, key)) = named(&path) else {
                // What the app was stopped in. Nothing takes an hour to write.
                let since = about.modified().ok().and_then(|written| written.elapsed().ok());
                if ours(&path) && since.is_some_and(|since| since > Duration::from_secs(3600)) {
                    let _ = fs::remove_file(&path);
                }
                continue;
            };
            stored.push(Stored { kind, key, bytes: about.len(), used: about.modified().unwrap_or(SystemTime::UNIX_EPOCH) });
        }
        stored
    }

    pub fn remove(&self, kind: Kind, key: ShapeKey) {
        let _ = fs::remove_file(self.path(kind, key));
    }

    /// Delete the files used longest ago until the rest fits the budget for this much free space.
    pub fn tidy(&self, free: u64) {
        let mut files: Vec<(SystemTime, u64, PathBuf)> = Vec::new();
        for entry in fs::read_dir(&self.folder).into_iter().flatten().flatten() {
            let path = entry.path();
            let Ok(about) = entry.metadata() else { continue };
            if ours(&path) {
                files.push((about.modified().unwrap_or(SystemTime::UNIX_EPOCH), about.len(), path));
            }
        }
        files.sort_unstable_by(|a, b| b.cmp(a));
        let budget = storage_budget(free, files.iter().map(|(_, size, _)| size).sum());
        let mut total = 0;
        for (_, size, path) in files {
            match keep_stored(total, size, budget) {
                Some(with) => total = with,
                None => {
                    let _ = fs::remove_file(path);
                }
            }
        }
    }
}

fn ours(path: &Path) -> bool {
    path.extension().is_some_and(|ending| ending == UNFINISHED) || named(path).is_some()
}

/// What the name of a file says is in it.
fn named(path: &Path) -> Option<(Kind, ShapeKey)> {
    let ending = path.extension()?.to_str()?;
    let kind = KINDS.into_iter().find(|kind| kind.ending() == ending)?;
    let name = path.file_stem()?.to_str().filter(|name| name.len() == 32 && name.is_ascii())?;
    let mut key = [0; 16];
    for (at, byte) in key.iter_mut().enumerate() {
        *byte = u8::from_str_radix(&name[2 * at..2 * at + 2], 16).ok()?;
    }
    Some((kind, ShapeKey(key)))
}
