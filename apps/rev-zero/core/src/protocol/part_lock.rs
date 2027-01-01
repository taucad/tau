//! What a project holds of the parts warehouse: `parts/lock.json`, and what a build may take by it.
//!
//! One line for each package. The line of an added one has its pin, its files with their hashes, its library's number and the pins
//! of what it needs. The line of a part of the project's own says only what it needs, by name
//! (docs/decisions/warehouse.md, D704 and D705). `warehouse/store.rs` reads and writes the text of the file.

use super::{PartFile, PartHash, PartPin, part_file_ok, part_name_ok, part_place_ok, part_some, part_sorted};

/// The library of the project's own parts.
pub const PART_OWN: &str = "own";

#[cfg(not(kani))]
mod list {
    /// A mark for each line. The proofs put a list of a fixed size in its place, `proofs/src/warehouse_list.rs`, because one that
    /// grows costs the prover more than the rules themselves.
    pub type PartMarks = Vec<bool>;
    /// A number for each line.
    pub type PartPlaces = Vec<usize>;
}
#[cfg(kani)]
#[path = "../../proofs/src/warehouse_list.rs"]
mod list;
pub use list::{PartMarks, PartPlaces};

/// The packages that a project holds. What a library offers is said in the same way.
///
/// What names a package and a content, and what its files are, can be anything, and the proofs use small numbers: the rules only
/// ask whether two are the same. The needs of all packages are one list, so that a rule goes through it once.
#[derive(Debug, PartialEq, Eq)]
pub struct PartLock<'a, N = String, P = PartPin, F = Vec<PartFile>> {
    /// One for each package.
    pub lines: &'a [PartLine<N, P, F>],
    pub needs: &'a [PartNeed<N, P>],
}

impl<N, P, F> Clone for PartLock<'_, N, P, F> {
    fn clone(&self) -> Self {
        *self
    }
}

impl<N, P, F> Copy for PartLock<'_, N, P, F> {}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct PartLine<N = String, P = PartPin, F = Vec<PartFile>> {
    /// `<library>/<part>`.
    pub name: N,
    /// Nothing for a part of the project's own: the person edits it, so it is held to nothing.
    pub added: Option<PartAdded<P, F>>,
}

/// What was added.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct PartAdded<P = PartPin, F = Vec<PartFile>> {
    pub pin: P,
    /// Rises with every state of the library. A pin cannot say which of two contents is newer.
    pub number: u64,
    pub files: F,
}

/// One package needs another.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct PartNeed<N = String, P = PartPin> {
    pub by: N,
    pub name: N,
    /// Nothing if `by` is a part of the project's own: that goes by whatever the project holds.
    pub pin: Option<P>,
}

/// The files of a package, for a rule that only counts them.
pub trait PartFiles {
    fn count(&self) -> usize;
}

impl PartFiles for Vec<PartFile> {
    fn count(&self) -> usize {
        self.len()
    }
}

impl<N, P: Copy, F> PartLine<N, P, F> {
    pub fn pin(&self) -> Option<P> {
        self.added.as_ref().map(|added| added.pin)
    }
}

impl<N: PartialEq, P: Copy + PartialEq> PartNeed<N, P> {
    /// Whether this line is what is needed.
    pub fn is_met_by<F>(&self, line: &PartLine<N, P, F>) -> bool {
        line.name == self.name && (self.pin.is_none() || line.pin() == self.pin)
    }
}

/// One line as the file has it: every field that was read, before anything is believed. A name that the file has twice is here
/// twice. `M` is a name and `T` the text of a pin or a hash.
#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct PartEntry<M = String, T = String> {
    pub name: M,
    pub pin: Option<T>,
    /// The field `at`.
    pub number: Option<u64>,
    /// Each file's name and hash.
    pub files: Option<Vec<(M, T)>>,
    /// Each need's name and pin.
    pub needs: Vec<(M, Option<T>)>,
}

/// A name of the lock file. The proofs have small numbers for it.
pub trait PartName: Clone + PartialOrd {
    fn is_place(&self) -> bool;
    fn is_own(&self) -> bool;
    fn is_file(&self) -> bool;
}

impl PartName for String {
    fn is_place(&self) -> bool {
        part_place_ok(self.as_bytes())
    }

    fn is_own(&self) -> bool {
        self.strip_prefix(PART_OWN).is_some_and(|rest| rest.starts_with('/'))
    }

    fn is_file(&self) -> bool {
        part_file_ok(self.as_bytes())
    }
}

/// How the lock file writes a pin or a hash.
pub trait PartText<V>: Sized {
    fn write(value: V) -> Self;
    fn read(&self) -> Option<V>;
}

impl PartText<PartPin> for String {
    fn write(pin: PartPin) -> Self {
        letters(&part_pin_text(pin))
    }

    fn read(&self) -> Option<PartPin> {
        part_pin_read(self.as_bytes())
    }
}

impl PartText<PartHash> for String {
    fn write(hash: PartHash) -> Self {
        letters(&part_hash_text(hash))
    }

    fn read(&self) -> Option<PartHash> {
        part_hash_read(self.as_bytes())
    }
}

/// A line with its files.
pub type PartListed<N = String, P = PartPin, M = String, H = PartHash> = PartLine<N, P, Vec<PartFile<M, H>>>;

/// The lines and the needs of a lock file.
pub type PartRead<N = String, P = PartPin, H = PartHash> = (Vec<PartListed<N, P, N, H>>, Vec<PartNeed<N, P>>);

/// What the file says, or the name at which it cannot be read.
pub fn part_lock_parse<N: PartName, T: PartText<P> + PartText<H>, P: Copy, H>(
    entries: &[PartEntry<N, T>],
) -> Result<PartRead<N, P, H>, N> {
    let count = entries.iter().map(|entry| entry.needs.len()).sum();
    let (mut lines, mut needs) = (Vec::with_capacity(entries.len()), Vec::with_capacity(count));
    for (at, entry) in entries.iter().enumerate() {
        let twice = part_some(at, |before| entries[before].name == entry.name);
        let line = if twice { None } else { entry_read(entry, &mut needs) };
        lines.push(line.ok_or_else(|| entry.name.clone())?);
    }
    Ok((lines, needs))
}

/// What the file is to say, in the order of the names.
pub fn part_lock_print<N: PartName, T: PartText<P> + PartText<H>, P: Copy, H: Copy>(
    lock: PartLock<N, P, Vec<PartFile<N, H>>>,
) -> Vec<PartEntry<N, T>> {
    let mut entries = Vec::with_capacity(lock.lines.len());
    for line in lock.lines {
        let mut needs = Vec::with_capacity(lock.needs.len());
        for need in lock.needs {
            if need.by == line.name {
                needs.push((need.name.clone(), need.pin.map(T::write)));
            }
        }
        let files = line.added.as_ref().map(|added| {
            let mut files = Vec::with_capacity(added.files.len());
            for file in &added.files {
                files.push((file.name.clone(), T::write(file.hash)));
            }
            part_sorted(files, |a, b| a.0 < b.0)
        });
        entries.push(PartEntry {
            name: line.name.clone(),
            pin: line.pin().map(T::write),
            number: line.added.as_ref().map(|added| added.number),
            files,
            needs: part_sorted(needs, |a, b| a.0 < b.0),
        });
    }
    part_sorted(entries, |a, b| a.name < b.name)
}

/// The names and addresses of the libraries that two lock files have, for one that comes from both.
///
/// Every one of either is there, also if nothing of it is held now: a library keeps the name that it was given once. A name
/// has a part of the hash of its address in it, so one name with two addresses means that somebody wrote in a file by hand.
/// The first says then what it is.
pub fn part_libraries_joined<N: Clone + PartialEq>(first: &[(N, N)], other: &[(N, N)]) -> Vec<(N, N)> {
    let mut joined = Vec::with_capacity(first.len() + other.len());
    for (name, from) in first {
        joined.push((name.clone(), from.clone()));
    }
    for (name, from) in other {
        if !part_some(first.len(), |at| first[at].0 == *name) {
            joined.push((name.clone(), from.clone()));
        }
    }
    joined
}

/// The line of one entry, whose needs join the others. Nothing if it cannot be read.
fn entry_read<N: PartName, T: PartText<P> + PartText<H>, P: Copy, H>(
    entry: &PartEntry<N, T>,
    all: &mut Vec<PartNeed<N, P>>,
) -> Option<PartListed<N, P, N, H>> {
    if !entry.name.is_place() {
        return None;
    }
    let own = entry.name.is_own();
    let added = match (&entry.pin, entry.number, &entry.files) {
        (None, None, None) if own => None,
        (Some(pin), Some(number), Some(files)) if !own => Some(PartAdded { pin: pin.read()?, number, files: files_read(files)? }),
        _ => return None,
    };
    for (at, (name, pin)) in entry.needs.iter().enumerate() {
        let twice = part_some(at, |before| entry.needs[before].0 == *name);
        let pin = match pin {
            Some(pin) => Some(pin.read()?),
            None => None,
        };
        if twice || !name.is_place() || pin.is_some() == own {
            return None;
        }
        all.push(PartNeed { by: entry.name.clone(), name: name.clone(), pin });
    }
    Some(PartLine { name: entry.name.clone(), added })
}

fn files_read<N: PartName, T: PartText<H>, H>(written: &[(N, T)]) -> Option<Vec<PartFile<N, H>>> {
    let mut files = Vec::with_capacity(written.len());
    for (at, (name, hash)) in written.iter().enumerate() {
        if part_some(at, |before| written[before].0 == *name) || !name.is_file() {
            return None;
        }
        files.push(PartFile { name: name.clone(), hash: hash.read()? });
    }
    Some(files)
}

/// Why a build may not take a package.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum PartUnfit<N = String, M = String> {
    /// The project does not hold it.
    Missing,
    /// The files that the line lists are not those of its pin, so the lock file was changed by hand.
    Relisted,
    /// This file was changed, is gone, or is not one that was added.
    Changed(M),
    /// This is needed, and is not held at the pin needed.
    Open(N),
}

/// What a build may take under a name, or why it may take nothing.
///
/// `found` has the files of the folder whose name `part_file_ok` lets into a package, and `pin_of` is the pin that the listing
/// of a line hashes to. Neither the library nor the network is asked. A part of the project's own is taken as it is.
pub fn part_resolve<'a, N, P, M, H>(
    lock: PartLock<'a, N, P, Vec<PartFile<M, H>>>,
    name: &N,
    found: &[PartFile<M, H>],
    pin_of: impl Fn(&PartListed<N, P, M, H>) -> Option<P>,
) -> Result<&'a PartListed<N, P, M, H>, PartUnfit<N, M>>
where
    N: Clone + PartialEq,
    P: Copy + PartialEq,
    M: Clone + PartialEq,
    H: PartialEq,
{
    let line = lock.lines.iter().find(|line| line.name == *name).ok_or(PartUnfit::Missing)?;
    if let Some(added) = &line.added {
        if pin_of(line) != Some(added.pin) {
            return Err(PartUnfit::Relisted);
        }
        let same = |a: &[PartFile<M, H>], b: &[PartFile<M, H>]| match a.iter().find(|file| !b.contains(file)) {
            Some(file) => Err(PartUnfit::Changed(file.name.clone())),
            None => Ok(()),
        };
        same(&added.files, found)?;
        same(found, &added.files)?;
    }
    match lock.needs.iter().find(|need| need.by == *name && !lock.lines.iter().any(|held| need.is_met_by(held))) {
        Some(need) => Err(PartUnfit::Open(need.name.clone())),
        None => Ok(line),
    }
}

/// What the project calls its own copy of a part.
pub fn part_own_name(place: &str) -> Option<String> {
    let (_, part) = place.split_once('/')?;
    part_name_ok(part.as_bytes()).then(|| format!("{PART_OWN}/{part}"))
}

fn letters(text: &[u8]) -> String {
    let mut letters = String::with_capacity(text.len());
    for byte in text {
        letters.push(char::from(*byte));
    }
    letters
}

/// What a pin begins with.
const PIN_BEGINS: &[u8; 7] = b"sha256:";
const DIGITS: &[u8; 16] = b"0123456789abcdef";

/// A hash as 64 digits, the letters small.
pub fn part_hash_text(hash: PartHash) -> [u8; 64] {
    let mut text = [0; 64];
    for (at, byte) in hash.0.iter().enumerate() {
        text[2 * at] = DIGITS[usize::from(byte >> 4)];
        text[2 * at + 1] = DIGITS[usize::from(byte & 15)];
    }
    text
}

/// The hash that a text writes, or nothing for a text that is not exactly the 64 digits of one.
pub fn part_hash_read(text: &[u8]) -> Option<PartHash> {
    if text.len() != 64 {
        return None;
    }
    let mut hash = [0; 32];
    for (at, byte) in hash.iter_mut().enumerate() {
        *byte = digit(text[2 * at])? << 4 | digit(text[2 * at + 1])?;
    }
    Some(PartHash(hash))
}

/// `sha256:` and the hash.
pub fn part_pin_text(pin: PartPin) -> [u8; 71] {
    let mut text = [0; 71];
    text[..7].copy_from_slice(PIN_BEGINS);
    text[7..].copy_from_slice(&part_hash_text(pin.0));
    text
}

pub fn part_pin_read(text: &[u8]) -> Option<PartPin> {
    part_hash_read(text.strip_prefix(PIN_BEGINS)?).map(PartPin)
}

fn digit(byte: u8) -> Option<u8> {
    match byte {
        b'0'..=b'9' => Some(byte - b'0'),
        b'a'..=b'f' => Some(byte - b'a' + 10),
        _ => None,
    }
}
