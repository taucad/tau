//! Hashes the files of a package with SHA-256, and the list that a pin is the hash of.
//!
//! Nothing here decides: what stands in the list, what a pin is and which files belong to a package are in
//! `protocol/part_pin.rs`, and what a build may take is in `protocol/part_lock.rs`.

use std::path::Path;
use std::{fs, io};

use sha2::{Digest, Sha256};

use super::index::Index;
use crate::protocol::{
    PartAdded, PartFile, PartHash, PartLine, PartLock, PartNeed, PartPin, PartUnfit, part_file_ok, part_library_name,
    part_listing, part_resolve,
};

/// What is in a package's folder.
#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct Folder {
    /// The files of the package, in the order of their names.
    pub files: Vec<PartFile>,
    /// What else is there: `cases.json`, folders, links, and what a system leaves behind.
    pub others: Vec<String>,
}

pub fn hash_of(bytes: &[u8]) -> PartHash {
    PartHash(Sha256::digest(bytes).into())
}

/// The pin of a package with these files, which needs these packages at these pins.
pub fn pin_of(files: &[PartFile], needs: &[(String, PartPin)]) -> PartPin {
    PartPin(hash_of(&part_listing(files, needs)))
}

/// Reads and hashes every file of a package. A link is not followed.
pub fn read_folder(folder: &Path) -> io::Result<Folder> {
    let mut read = Folder::default();
    for entry in fs::read_dir(folder)? {
        let entry = entry?;
        let name = entry.file_name().to_string_lossy().into_owned();
        if entry.file_type()?.is_file() && part_file_ok(name.as_bytes()) {
            read.files.push(PartFile { hash: hash_of(&fs::read(entry.path())?), name });
        } else {
            read.others.push(name);
        }
    }
    read.files.sort_by(|a, b| a.name.cmp(&b.name));
    read.others.sort();
    Ok(read)
}

/// What a build may take under `name`, whose folder has these files.
pub fn resolve<'a>(lock: PartLock<'a>, name: &str, found: &[PartFile]) -> Result<&'a PartLine, PartUnfit> {
    part_resolve(lock, &name.to_owned(), found, |line| {
        let needs = lock.needs.iter().filter(|need| need.by == line.name);
        let needs: Option<Vec<_>> = needs.map(|need| Some((need.name.clone(), need.pin?))).collect();
        Some(pin_of(&line.added.as_ref()?.files, &needs?))
    })
}

/// What a library offers to a plan: its packages, and what they need.
pub fn offered(index: &Index) -> (Vec<PartLine>, Vec<PartNeed>) {
    let (mut lines, mut needs) = (Vec::with_capacity(index.parts.len()), Vec::new());
    for (id, part) in &index.parts {
        let name = format!("{}/{id}", index.library);
        let need = |(need, pin): (&String, &PartPin)| PartNeed { by: name.clone(), name: need.clone(), pin: Some(*pin) };
        needs.extend(part.needs.iter().map(need));
        let files = part.files.iter().map(|(name, hash)| PartFile { name: name.clone(), hash: *hash }).collect();
        lines.push(PartLine { name, added: Some(PartAdded { pin: part.pin, number: index.number, files }) });
    }
    (lines, needs)
}

/// What the library at this address is called in `parts/`. `from` is the address without a version, and `known` what the lock file
/// has.
pub fn library_name(label: &str, from: &str, known: &[(String, String)]) -> Result<String, String> {
    part_library_name(label, from, hash_of(from.as_bytes()), known)
}
