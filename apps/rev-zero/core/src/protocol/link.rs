//! A link to one exact version of a project: which text is one, and what of that version may be opened.
//!
//! The link is `/s/git~<place>-<repository>.<version>[.<folder>]`, as Tau writes it on the web. The version is a hash of
//! it: Git's own name for it on GitHub, and in Tau the SHA-256 name that Git defines for the same content. So whatever
//! arrives is compared with the link itself, and the place it names is only where to ask. Each version has one spelling.
//! The folder is in base64url, and is missing for the repository's own.

/// The most bytes a folder's path may have, and the most names in it. Tau's limits on the web are the same.
pub const FOLDER_BYTES: usize = 1024;
pub const FOLDER_DEPTH: usize = 32;
/// The most files and folders that are opened from a link.
pub const LINK_FILES: u32 = 200;
pub const LINK_FOLDERS: u32 = 800;

/// Who keeps the version.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum LinkHost {
    GitHub,
    Tau,
}

/// How many digits the name of a version has.
pub const fn version_digits(host: LinkHost) -> usize {
    match host {
        LinkHost::GitHub => 40,
        LinkHost::Tau => 64,
    }
}

/// The parts of a link, as it spells them.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct LinkParts<'a> {
    /// GitHub's number for it, or Tau's id of the project.
    pub repository: &'a [u8],
    /// In hexadecimal digits.
    pub version: &'a [u8],
    /// Still in base64url. Empty for the repository's own folder.
    pub folder: &'a [u8],
}

/// Take what stands after `github-` or `tau-` apart. `None` when it does not name a version, whose name has `digits`
/// digits.
pub fn link_parts(text: &[u8], host: LinkHost, digits: usize) -> Option<LinkParts<'_>> {
    let mut dot = 0;
    while dot < text.len() && text[dot] != b'.' && dot <= PROJECT_BYTES {
        dot += 1;
    }
    let is_there = match host {
        LinkHost::GitHub => is_repository(&text[..dot]),
        LinkHost::Tau => is_project(&text[..dot]),
    };
    let end = dot + 1 + digits;
    if !is_there || text.len() < end || text[dot] != b'.' {
        return None;
    }
    let version = &text[dot + 1..end];
    if !version.iter().all(|byte| matches!(byte, b'0'..=b'9' | b'a'..=b'f')) {
        return None;
    }
    let folder = match text.len() - end {
        0 => &text[end..],
        1 => return None,
        _ if text[end] == b'.' => &text[end + 1..],
        _ => return None,
    };
    Some(LinkParts { repository: &text[..dot], version, folder })
}

/// What of the same text says which project it is, whatever the version: what stands before the version's dot, and the folder with
/// the dot before it. The parts of a project are one library under all its versions, so its library is named by this.
pub fn link_source(text: &[u8], host: LinkHost, digits: usize) -> Option<(&[u8], &[u8])> {
    let parts = link_parts(text, host, digits)?;
    let end = parts.repository.len();
    Some((&text[..end], &text[end + 1 + digits..]))
}

/// The number of a library that is a project, for parts that are taken from one version of it.
///
/// It is how many versions there are up to that one, itself among them. A later version has all of an earlier one behind it and
/// itself, so its number is higher. An answer from Tau has no version but the one asked for, so nothing can be `counted`. The
/// person asked for exactly that one, so it goes in after `held`, the highest number that the project has from this library.
pub fn link_number(counted: Option<u64>, held: Option<u64>) -> u64 {
    match (counted, held) {
        (Some(count), _) => count,
        (None, Some(held)) => held.saturating_add(1),
        (None, None) => 1,
    }
}

/// Whether another project's copy of a part from the app's library can be what it says. `there` is the number in its line, `here`
/// the number of this app's library, and `is_same` whether that has the part at the same pin.
///
/// One number is one state of the library, so a copy that says this one and differs was made by somebody else. Of a state that
/// this app does not have nothing can be said.
pub fn link_copy_ok(there: u64, here: Option<u64>, is_same: bool) -> bool {
    is_same || here != Some(there)
}

/// What brings a part and a project together that hold two states of another part.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum LinkUpdate {
    /// Take the other part from there too.
    Together,
    /// Update it there, and take the part again.
    There,
    /// Update it here first, with what keeps it as it is.
    Here,
}

/// How a clash is settled: by an update, and whether by an own copy of what is here as well. `there` and `here` are the numbers of
/// the two states, `goes_together` says that taking both would be carried out, and `is_needed` that a part from a library needs the
/// state that is here. An own copy does not help that one.
pub fn link_remedies(there: u64, here: u64, goes_together: bool, is_needed: bool) -> (LinkUpdate, bool) {
    let update = if there <= here {
        LinkUpdate::There
    } else if goes_together {
        LinkUpdate::Together
    } else {
        LinkUpdate::Here
    };
    (update, !is_needed)
}

/// How long Tau's id of a project is: `proj_` and 21 letters or digits.
pub const PROJECT_BYTES: usize = 26;

fn is_project(id: &[u8]) -> bool {
    id.len() == PROJECT_BYTES && id.starts_with(b"proj_") && id[5..].iter().all(u8::is_ascii_alphanumeric)
}

/// Whether it is a number as GitHub gives one to each repository, no larger than the web can hold exactly.
fn is_repository(digits: &[u8]) -> bool {
    if !digits.iter().all(u8::is_ascii_digit) {
        return false;
    }
    const LARGEST: &[u8; 16] = b"9007199254740991";
    match digits.len() {
        0 => false,
        1..=15 => digits[0] != b'0',
        16 => digits[0] != b'0' && digits <= LARGEST.as_slice(),
        _ => false,
    }
}

/// Up to four letters of base64url as up to three bytes, and how many. `None` for letters that no bytes are written as.
pub fn folder_bytes(letters: &[u8]) -> Option<([u8; 3], usize)> {
    let mut bits = 0u32;
    for at in 0..4 {
        bits = bits << 6 | if at < letters.len() { letter_value(letters[at])? } else { 0 };
    }
    let [_, a, b, c] = bits.to_be_bytes();
    let count = match letters.len() {
        // What is left over has to be nothing, or two spellings would mean the same.
        2 if b == 0 && c == 0 => 1,
        3 if c == 0 => 2,
        4 => 3,
        _ => return None,
    };
    Some(([a, b, c], count))
}

/// Up to three bytes as letters of base64url: one more letter than there are bytes.
pub fn folder_letters(bytes: &[u8]) -> [u8; 4] {
    let at = |index: usize| bytes.get(index).copied().unwrap_or(0);
    let bits = u32::from_be_bytes([0, at(0), at(1), at(2)]);
    [18, 12, 6, 0].map(|shift| letter(bits >> shift & 63))
}

fn letter_value(letter: u8) -> Option<u32> {
    let value = match letter {
        b'A'..=b'Z' => letter - b'A',
        b'a'..=b'z' => letter - b'a' + 26,
        b'0'..=b'9' => letter - b'0' + 52,
        b'-' => 62,
        b'_' => 63,
        _ => return None,
    };
    Some(u32::from(value))
}

fn letter(value: u32) -> u8 {
    match value as u8 {
        value @ 0..=25 => b'A' + value,
        value @ 26..=51 => b'a' + value - 26,
        value @ 52..=61 => b'0' + value - 52,
        62 => b'-',
        _ => b'_',
    }
}

/// Whether a path may be used to write a file inside a project's folder: it cannot lead out of it, and every part of
/// it has a name. Both the folder in a link and each path in what it opens have to pass.
pub fn stays_inside(path: &[u8]) -> bool {
    if path.len() > FOLDER_BYTES {
        return false;
    }
    // How long the present name is, and whether it is dots only.
    let (mut length, mut is_dots, mut depth) = (0usize, true, 1usize);
    for byte in path {
        match byte {
            b'/' => {
                if length == 0 || is_dots && length <= 2 {
                    return false;
                }
                (length, is_dots, depth) = (0, true, depth + 1);
            }
            0..=31 | 127 | b'\\' => return false,
            byte => (length, is_dots) = (length + 1, is_dots && *byte == b'.'),
        }
    }
    length > 0 && !(is_dots && length <= 2) && depth <= FOLDER_DEPTH
}

/// How much of a version has been taken so far.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct LinkWalk {
    pub files: u32,
    pub folders: u32,
}

/// What a folder of the version names.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum LinkEntry {
    Folder,
    File,
    /// A link to another file, or another repository. What it leads to is not part of this version.
    Elsewhere,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum LinkStep {
    /// Take it, with what has been taken so far.
    Take(LinkWalk),
    /// It is the app's or Tau's own, and not the model's.
    Skip,
    /// Nothing of this version is opened.
    Refuse(LinkRefusal),
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum LinkRefusal {
    /// A path that could be written outside the project.
    Unsafe,
    Elsewhere,
    TooMany,
}

/// Decide about one entry. `is_private` means its path belongs to the app or to Tau.
pub fn link_step(walk: LinkWalk, entry: LinkEntry, path: &[u8], is_private: bool) -> LinkStep {
    if !stays_inside(path) {
        return LinkStep::Refuse(LinkRefusal::Unsafe);
    }
    if is_private {
        return LinkStep::Skip;
    }
    match entry {
        LinkEntry::Elsewhere => LinkStep::Refuse(LinkRefusal::Elsewhere),
        LinkEntry::File if walk.files < LINK_FILES => LinkStep::Take(LinkWalk { files: walk.files + 1, ..walk }),
        LinkEntry::Folder if walk.folders < LINK_FOLDERS => LinkStep::Take(LinkWalk { folders: walk.folders + 1, ..walk }),
        _ => LinkStep::Refuse(LinkRefusal::TooMany),
    }
}

/// Where the next object ends in what Tau answers, and where its content starts and what kind it is. Objects come one
/// after another, each in the form Git hashes: `<kind> <length>`, a zero byte and the content. `None` when there is no
/// whole object, or its length is not spelt as Git spells it.
pub fn framed(bytes: &[u8]) -> Option<(FramedKind, usize, usize)> {
    let (kind, mut at) = match bytes {
        [b'c', b'o', b'm', b'm', b'i', b't', b' ', ..] => (FramedKind::Commit, 7),
        [b't', b'r', b'e', b'e', b' ', ..] => (FramedKind::Tree, 5),
        [b'b', b'l', b'o', b'b', b' ', ..] => (FramedKind::Blob, 5),
        _ => return None,
    };
    let first = at;
    let mut length = 0usize;
    // Nine digits are more than anything that is opened, and never too many for a number.
    while at < bytes.len() && at < first + 9 && bytes[at].is_ascii_digit() {
        length = length * 10 + usize::from(bytes[at] - b'0');
        at += 1;
    }
    if at == first || at >= bytes.len() || bytes[at] != 0 || bytes[first] == b'0' && at > first + 1 {
        return None;
    }
    let start = at + 1;
    if length > bytes.len() - start { None } else { Some((kind, start, start + length)) }
}

/// The kinds of object that a version in a link consists of.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum FramedKind {
    Commit,
    Tree,
    Blob,
}
