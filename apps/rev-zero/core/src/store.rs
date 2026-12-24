//! Finished geometry on disk: one file for each shape and one for each saved build.
//!
//! A file is named by the key of what it holds, so it is never out of date, only unused. It is
//! written beside its place and renamed into it, and carries a digest of its contents. A file
//! that was cut short or damaged reads as absent, and costs one rebuild.

use std::fs::{self, File};
use std::io::{Read, Write};
use std::path::{Path, PathBuf};
use std::time::SystemTime;

use sha2::{Digest, Sha256};

use crate::kernel::ShapeKey;
use crate::protocol::{keep_stored, storage_budget};

/// Raise it when the layout of a file changes.
const MAGIC: &[u8; 8] = b"rev0geo1";
const HEADER: usize = 8 + 32;
/// The ending of a file that is still being written.
const UNFINISHED: &str = "part";

#[derive(Clone, Copy)]
pub(crate) enum Kind {
    Shape,
    Build,
}

impl Kind {
    fn ending(self) -> &'static str {
        match self {
            Self::Shape => "shape",
            Self::Build => "build",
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
        let unfinished = path.with_extension(UNFINISHED);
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
    let ending = path.extension().and_then(|ending| ending.to_str());
    ending.is_some_and(|e| e == Kind::Shape.ending() || e == Kind::Build.ending() || e == UNFINISHED)
}
