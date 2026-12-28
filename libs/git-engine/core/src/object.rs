//! What is inside commits, trees and tags.

use crate::id::Kind;
use crate::{Error, ObjectId, Result, bytes};

/// A name inside an object, and the kind it must have.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Link {
    pub kind: Kind,
    pub id: ObjectId,
}

/// Calls `see` for every object that `data` refers to, in order and without allocating: a commit's tree and parents, a
/// tree's entries, a tag's target. A submodule link is left out, because its commit is in another repository.
///
/// Fails when `data` is not a well-formed object of that kind.
pub fn links(kind: Kind, data: &[u8], mut see: impl FnMut(Link)) -> Result<()> {
    match kind {
        Kind::Blob => {}
        Kind::Tree => {
            for entry in entries(data) {
                let entry = entry?;
                if let Some(kind) = entry.mode.kind() {
                    see(Link { kind, id: entry.id });
                }
            }
        }
        Kind::Commit => {
            let commit = Commit::parse(data)?;
            see(Link { kind: Kind::Tree, id: commit.tree });
            commit.parents().for_each(|id| see(Link { kind: Kind::Commit, id }));
        }
        Kind::Tag => {
            let tag = Tag::parse(data)?;
            see(Link { kind: tag.kind, id: tag.target });
        }
    }
    Ok(())
}

/// The mode of a tree's entry. Only the forms Git itself writes, and the old group-writable file, are accepted.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Mode {
    Tree,
    File,
    /// `100664`, written by very old versions of Git.
    GroupFile,
    Program,
    Link,
    Submodule,
}

impl Mode {
    pub const fn text(self) -> &'static [u8] {
        match self {
            Self::Tree => b"40000",
            Self::File => b"100644",
            Self::GroupFile => b"100664",
            Self::Program => b"100755",
            Self::Link => b"120000",
            Self::Submodule => b"160000",
        }
    }

    pub const fn from_text(text: &[u8]) -> Option<Self> {
        match text {
            b"40000" => Some(Self::Tree),
            b"100644" => Some(Self::File),
            b"100664" => Some(Self::GroupFile),
            b"100755" => Some(Self::Program),
            b"120000" => Some(Self::Link),
            b"160000" => Some(Self::Submodule),
            _ => None,
        }
    }

    /// The kind of object it names, or nothing for a submodule.
    pub const fn kind(self) -> Option<Kind> {
        match self {
            Self::Tree => Some(Kind::Tree),
            Self::Submodule => None,
            _ => Some(Kind::Blob),
        }
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Entry<'a> {
    pub mode: Mode,
    pub name: &'a [u8],
    pub id: ObjectId,
}

/// The entries of a tree. Stops after the first malformed one.
pub fn entries(data: &[u8]) -> Entries<'_> {
    Entries { rest: data }
}

pub struct Entries<'a> {
    rest: &'a [u8],
}

impl<'a> Iterator for Entries<'a> {
    type Item = Result<Entry<'a>>;

    fn next(&mut self) -> Option<Self::Item> {
        if self.rest.is_empty() {
            return None;
        }
        let entry = split_entry(self.rest);
        self.rest = entry.map_or(&[], |(_, rest)| rest);
        Some(entry.map(|(entry, _)| entry))
    }
}

pub(crate) fn split_entry(data: &[u8]) -> Result<(Entry<'_>, &[u8])> {
    let (mode, name, rest) = split_name(data)?;
    let (id, rest) = rest.split_first_chunk().ok_or(BAD_ENTRY)?;
    Ok((Entry { mode, name, id: ObjectId(*id) }, rest))
}

const BAD_ENTRY: Error = Error::Malformed("tree entry");

/// An entry's mode and name, and what follows them.
pub(crate) fn split_name(data: &[u8]) -> Result<(Mode, &[u8], &[u8])> {
    let space = data.iter().take(7).position(|&byte| byte == b' ').ok_or(BAD_ENTRY)?;
    let mode = Mode::from_text(&data[..space]).ok_or(BAD_ENTRY)?;
    let after = &data[space + 1..];
    let end = after.iter().position(|&byte| byte == 0).ok_or(BAD_ENTRY)?;
    let (name, rest) = (&after[..end], &after[end + 1..]);
    if name.is_empty() || name.contains(&b'/') { Err(BAD_ENTRY) } else { Ok((mode, name, rest)) }
}

/// Git's order of entries: by name, where a folder's name counts as if it ended in `/`.
pub(crate) fn order(a: (&[u8], bool), b: (&[u8], bool)) -> std::cmp::Ordering {
    let common = a.0.len().min(b.0.len());
    let end = |name: &[u8], folder: bool| match name.get(common) {
        Some(&byte) => u16::from(byte) + 1,
        None if folder => u16::from(b'/') + 1,
        None => 0,
    };
    a.0[..common].cmp(&b.0[..common]).then_with(|| end(a.0, a.1).cmp(&end(b.0, b.1)))
}

/// A commit's header. The names are checked and copied, the rest stays where it is.
#[derive(Clone, Copy, Debug)]
pub struct Commit<'a> {
    pub tree: ObjectId,
    /// `parent <hex>\n`, repeated.
    parents: &'a [u8],
    /// `name <mail> time zone`, as written.
    pub author: &'a [u8],
    pub committer: &'a [u8],
    /// Every header after the committer: signature, encoding and others.
    pub headers: &'a [u8],
    pub message: &'a [u8],
}

const PARENT: usize = 7 + 40 + 1;

impl<'a> Commit<'a> {
    pub fn parse(data: &'a [u8]) -> Result<Self> {
        const BAD: Error = Error::Malformed("commit");
        let (first, mut rest) = bytes::line(data).ok_or(BAD)?;
        let tree = first.strip_prefix(b"tree ").and_then(ObjectId::from_hex).ok_or(BAD)?;
        let start = rest;
        while rest.starts_with(b"parent ") {
            let (line, after) = bytes::line(rest).ok_or(BAD)?;
            ObjectId::from_hex(&line[7..]).ok_or(BAD)?;
            rest = after;
        }
        let parents = &start[..start.len() - rest.len()];
        let (author, after) = bytes::line(rest).ok_or(BAD)?;
        let author = author.strip_prefix(b"author ").ok_or(BAD)?;
        let (committer, after) = bytes::line(after).ok_or(BAD)?;
        let committer = committer.strip_prefix(b"committer ").ok_or(BAD)?;
        let mut tail = after;
        // Git accepts a commit that ends with its header.
        while !tail.is_empty() && tail[0] != b'\n' {
            tail = bytes::line(tail).ok_or(BAD)?.1;
        }
        let headers = &after[..after.len() - tail.len()];
        Ok(Self { tree, parents, author, committer, headers, message: tail.get(1..).unwrap_or(&[]) })
    }

    pub fn parents(&self) -> impl ExactSizeIterator<Item = ObjectId> + use<'a> {
        // `parse` has read every one of them.
        self.parents
            .as_chunks::<PARENT>()
            .0
            .iter()
            .map(|line| ObjectId::from_hex(&line[7..47]).expect("a parsed parent"))
    }

    /// Seconds since 1970, or 0 when the line does not say. Only ever used to look at newer commits first.
    pub fn time(&self) -> i64 {
        let end = self.committer.iter().rposition(|&byte| byte == b'>').map_or(0, |at| at + 1);
        let time = self.committer[end..].split(|&byte| byte == b' ').find(|word| !word.is_empty());
        time.and_then(bytes::decimal).and_then(|time| i64::try_from(time).ok()).unwrap_or(0)
    }
}

/// An annotated tag's header.
#[derive(Clone, Copy, Debug)]
pub struct Tag<'a> {
    pub target: ObjectId,
    pub kind: Kind,
    pub name: &'a [u8],
}

impl<'a> Tag<'a> {
    pub fn parse(data: &'a [u8]) -> Result<Self> {
        const BAD: Error = Error::Malformed("tag");
        let (object, rest) = bytes::line(data).ok_or(BAD)?;
        let target = object.strip_prefix(b"object ").and_then(ObjectId::from_hex).ok_or(BAD)?;
        let (kind, rest) = bytes::line(rest).ok_or(BAD)?;
        let kind = kind.strip_prefix(b"type ").and_then(Kind::from_name).ok_or(BAD)?;
        let (name, _) = bytes::line(rest).ok_or(BAD)?;
        Ok(Self { target, kind, name: name.strip_prefix(b"tag ").ok_or(BAD)? })
    }
}

/// Refuses what stock Git's `fsckObjects` refuses as dangerous or broken: trees out of order, with a name twice, or
/// with a name that some file system reads as `.git`, `.` or `..`; people without a proper line; text with a zero byte
/// in its header. [`links`] has the rest of the checks and is called by everything that takes objects in.
///
/// Not covered: the content of `.gitmodules`, because nothing here follows a submodule.
pub fn check(kind: Kind, data: &[u8]) -> Result<()> {
    match kind {
        Kind::Blob => Ok(()),
        Kind::Tree => check_tree(data),
        Kind::Commit => {
            let commit = Commit::parse(data)?;
            check_person(commit.author)?;
            check_person(commit.committer)
        }
        Kind::Tag => {
            let tag = Tag::parse(data)?;
            if tag.name.is_empty() || tag.name.contains(&0) { Err(Error::Malformed("tag name")) } else { Ok(()) }
        }
    }
}

fn check_tree(data: &[u8]) -> Result<()> {
    let mut before: Option<Entry<'_>> = None;
    // Files whose name could come back as a folder: `a`, `a.b`, `a/`. Git's order puts others between them.
    let mut open: Vec<&[u8]> = Vec::new();
    for entry in entries(data) {
        let entry = entry?;
        if is_unsafe_name(entry.name) {
            return Err(Error::Malformed("tree: unsafe name"));
        }
        if let Some(before) = before {
            let folder = |entry: &Entry<'_>| entry.mode == Mode::Tree;
            if order((before.name, folder(&before)), (entry.name, folder(&entry))) != std::cmp::Ordering::Less {
                return Err(Error::Malformed("tree: order"));
            }
        }
        while open.last().is_some_and(|name| !entry.name.starts_with(name)) {
            open.pop();
        }
        if entry.mode == Mode::Tree {
            // Every name still open starts this one, each longer than the one before it.
            if open.last() == Some(&entry.name) {
                return Err(Error::Malformed("tree: name twice"));
            }
        } else {
            open.push(entry.name);
        }
        before = Some(entry);
    }
    Ok(())
}

/// `name <mail> seconds +zone`
fn check_person(line: &[u8]) -> Result<()> {
    const BAD: Error = Error::Malformed("author or committer");
    let open = line.iter().position(|&byte| byte == b'<').ok_or(BAD)?;
    let close = open + 1 + line[open + 1..].iter().position(|&byte| byte == b'>' || byte == b'<').ok_or(BAD)?;
    if line[close] != b'>' || line.contains(&0) || line[..open].contains(&b'>') || (open > 0 && line[open - 1] != b' ')
    {
        return Err(BAD);
    }
    let after = line[close + 1..].strip_prefix(b" ").ok_or(BAD)?;
    let space = after.iter().position(|&byte| byte == b' ').ok_or(BAD)?;
    let (time, zone) = (&after[..space], &after[space + 1..]);
    let zone_ok = zone.len() == 5 && matches!(zone[0], b'+' | b'-') && zone[1..].iter().all(u8::is_ascii_digit);
    if bytes::decimal(time).is_none() || !zone_ok { Err(BAD) } else { Ok(()) }
}

/// Whether a file of this name could be, or lead to, a `.git` folder on Linux, macOS, iOS or Windows.
pub fn is_unsafe_name(name: &[u8]) -> bool {
    if matches!(name, b"" | b"." | b"..") || name.contains(&b'/') {
        return true;
    }
    // Windows: a backslash separates, `:` opens a stream, and spaces and dots at the end are dropped.
    name.split(|&byte| byte == b'\\').any(|part| {
        let part = part.split(|&byte| byte == b':').next().unwrap_or(part);
        let kept = part.iter().rposition(|&byte| byte != b' ' && byte != b'.').map_or(0, |at| at + 1);
        part[..kept].eq_ignore_ascii_case(b".git") || part[..kept].eq_ignore_ascii_case(b"git~1")
    }) || is_git_on_mac(name)
}

/// The Mac's older file system ignores some invisible characters in a name.
fn is_git_on_mac(name: &[u8]) -> bool {
    let mut rest = name;
    let mut wanted = b".git".iter();
    loop {
        rest = match rest {
            [0xe2, 0x80, 0x8c..=0x8f | 0xaa..=0xae, rest @ ..] => rest,
            [0xe2, 0x81, 0xaa..=0xaf, rest @ ..] => rest,
            [0xef, 0xbb, 0xbf, rest @ ..] => rest,
            [byte, rest @ ..] => match wanted.next() {
                Some(want) if byte.eq_ignore_ascii_case(want) => rest,
                _ => return false,
            },
            [] => return wanted.next().is_none(),
        };
    }
}
