//! What a package of the parts warehouse may be called, and the pin that names one content of it.
//!
//! A pin is the SHA-256 of a text that lists the package's files and what it needs, so one pin names a package with everything in
//! it (docs/decisions/warehouse.md, D702 and D703). `warehouse/pin.rs` does the hashing.

use super::part_hash_text;

/// The longest name of a library or of a part, in bytes.
pub const PART_NAME_MOST: usize = 64;

/// The SHA-256 of one file.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct PartHash(pub [u8; 32]);

/// The SHA-256 of a package's listing: its files, and the pins of what it needs. Two pins are the same or not. Neither is newer.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct PartPin(pub PartHash);

/// One file of a package.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct PartFile<M = String, H = PartHash> {
    pub name: M,
    pub hash: H,
}

/// Whether a library or a part may be called this: small letters without marks, digits, `_` and `-`, with a letter or a
/// digit first.
///
/// So a name is one folder of a path and never leaves it, and it is the same name on a disk that takes `A` for `a`.
pub fn part_name_ok(name: &[u8]) -> bool {
    let plain = |byte: &u8| byte.is_ascii_lowercase() || byte.is_ascii_digit();
    name.len() <= PART_NAME_MOST
        && name.first().is_some_and(plain)
        && name.iter().all(|byte| plain(byte) || matches!(byte, b'_' | b'-'))
}

/// Whether this is `<library>/<part>`, and nothing else.
pub fn part_place_ok(place: &[u8]) -> bool {
    let Some(at) = place.iter().position(|byte| *byte == b'/') else { return false };
    part_name_ok(&place[..at]) && part_name_ok(&place[at + 1..])
}

/// Whether a file of this name belongs to its package: a stem out of the letters of a name, and the ending of USD or of a
/// language for models. A device that does not read that language builds another model of the part (D727).
///
/// `cases.json`, which says what a part of the library must measure, does not, and neither does what a system leaves in a folder.
pub fn part_file_ok(name: &[u8]) -> bool {
    let Some(at) = name.iter().position(|byte| *byte == b'.') else { return false };
    let (stem, ending) = name.split_at(at);
    let kernel = ending == b".ts" || ending == b".scad" || ending == b".field" || ending == b".kcl" || ending == b".py";
    let letter = |byte: &u8| byte.is_ascii_lowercase() || byte.is_ascii_digit() || matches!(byte, b'_' | b'-');
    (kernel || ending == b".usda") && !stem.is_empty() && stem.len() <= PART_NAME_MOST && stem.iter().all(letter)
}

/// The text that a package's pin is the SHA-256 of: for each file its hash, two spaces, its name and a line feed, and for each
/// need the same with its pin and `@<library>/<part>`. The lines are in the order of the bytes of the names.
///
/// `sha256sum` prints the lines of files like this, so the pin of a part that needs nothing can be checked by hand.
pub fn part_listing(files: &[PartFile], needs: &[(String, PartPin)]) -> Vec<u8> {
    let mut text = Vec::new();
    for (name, hash) in part_listed(files, needs) {
        text.extend_from_slice(&part_hash_text(hash));
        text.extend_from_slice(b"  ");
        text.extend_from_slice(&name);
        text.push(b'\n');
    }
    text
}

/// The names and hashes of that text, in its order.
pub fn part_listed(files: &[PartFile], needs: &[(String, PartPin)]) -> Vec<(Vec<u8>, PartHash)> {
    let mut lines = Vec::with_capacity(files.len() + needs.len());
    for file in files {
        lines.push((file.name.as_bytes().to_vec(), file.hash));
    }
    for (place, pin) in needs {
        let mut name = Vec::with_capacity(place.len() + 1);
        name.push(b'@');
        name.extend_from_slice(place.as_bytes());
        lines.push((name, pin.0));
    }
    part_sorted(lines, |a, b| a.0 < b.0)
}

/// In order. A package has at most 64 files, and a project few packages, so the simplest sort does.
pub fn part_sorted<T>(mut list: Vec<T>, before: impl Fn(&T, &T) -> bool) -> Vec<T> {
    for end in 1..list.len() {
        let mut at = end;
        while at > 0 && before(&list[at], &list[at - 1]) {
            list.swap(at, at - 1);
            at -= 1;
        }
    }
    list
}

/// What `parts/` calls a library that is neither the app's nor the project's own, or the name that would be taken twice.
///
/// It is made from what the source is called when something is first added from it, and from the hash of the source's address
/// without a version. The lock file keeps it: `known` has every library's name and address, and an address that is there
/// keeps its name whatever the source is called now.
pub fn part_library_name(label: &str, from: &str, hash: PartHash, known: &[(String, String)]) -> Result<String, String> {
    if let Some((name, _)) = known.iter().find(|(_, known)| known == from) {
        return Ok(name.clone());
    }
    let (made, length) = part_library_made(label, hash);
    let name: String = made.iter().take(length).map(|byte| char::from(*byte)).collect();
    if known.iter().any(|(taken, _)| *taken == name) { Err(name) } else { Ok(name) }
}

/// The label in small letters with `-` for what no name has, after `lib` if a name cannot begin like that, and before eight digits
/// of the hash. So it is neither `rev0` nor `own`. The second number says how many of the bytes it has.
pub fn part_library_made(label: &str, hash: PartHash) -> ([u8; PART_NAME_MOST], usize) {
    let (mut name, mut length) = ([0; PART_NAME_MOST], 0);
    let mut add = |byte: u8| {
        name[length] = byte;
        length += 1;
    };
    let mut letters = label.chars().take(LABEL_MOST).map(|letter| match letter.to_ascii_lowercase() {
        small @ ('a'..='z' | '0'..='9' | '_' | '-') => small as u8,
        _ => b'-',
    });
    let first = letters.next();
    if !first.is_some_and(|first| first.is_ascii_alphanumeric()) {
        b"lib".iter().for_each(|byte| add(*byte));
    }
    first.into_iter().chain(letters).for_each(&mut add);
    add(b'-');
    part_hash_text(hash)[..8].iter().for_each(|byte| add(*byte));
    (name, length)
}

/// How much of a source's own name is in the name of its library.
const LABEL_MOST: usize = 40;

/// What a variant is called whose label is this.
pub fn part_variant_name(label: &str) -> String {
    label.chars().map(part_variant_letter).collect()
}

/// What stands in a variant's name for a character of its label: `M2.5` is the variant `M2_5`, because OpenUSD takes no dot.
pub fn part_variant_letter(letter: char) -> char {
    if letter.is_ascii_alphanumeric() || matches!(letter, '_' | '-') { letter } else { '_' }
}
