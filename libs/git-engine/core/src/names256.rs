//! SHA-256 names for a repository whose own names are SHA-1.
//!
//! The rules are Git's, from its hash function transition and `object-file-convert.c`: an object's SHA-256 name is the
//! hash of the same object with every name in it replaced by that object's SHA-256 name. Any tool that knows them
//! computes the same names, so a signature over one covers all content behind it without relying on SHA-1.

use crate::commit::add_header;
use crate::object::{Commit, Mode, entries};
use crate::{Error, Kind, ObjectId, ObjectId256, Objects, Result, bytes};
use std::borrow::Cow;
use std::collections::HashMap;

/// The names worked out so far. Keep it between saves: only new objects are then hashed.
#[derive(Default)]
pub struct Names {
    names: HashMap<ObjectId, ObjectId256>,
}

impl Names {
    /// The names a caller stored before. They are trusted, so they must come from [`Self::iter`] on this device.
    pub fn from_known(known: impl IntoIterator<Item = (ObjectId, ObjectId256)>) -> Self {
        Self { names: known.into_iter().collect() }
    }

    pub fn iter(&self) -> impl Iterator<Item = (&ObjectId, &ObjectId256)> {
        self.names.iter()
    }

    pub fn get(&self, id: &ObjectId) -> Option<ObjectId256> {
        self.names.get(id).copied()
    }

    /// The SHA-256 name of an object. Reads whatever behind it has no name yet: everything the first time, and after a
    /// save only what the save made.
    pub fn name(&mut self, objects: &dyn Objects, id: ObjectId) -> Result<ObjectId256> {
        // Not recursive: history is long. An object stays until everything it refers to is named.
        let mut open = vec![id];
        while let Some(&next) = open.last() {
            if self.names.contains_key(&next) {
                open.pop();
                continue;
            }
            let object = objects.need(&next)?;
            let before = open.len();
            crate::object::links(object.kind, &object.data, |link| {
                if !self.names.contains_key(&link.id) {
                    open.push(link.id);
                }
            })?;
            if open.len() == before {
                let name = self.convert(object.kind, &object.data)?;
                self.names.insert(next, name);
                open.pop();
            }
        }
        self.known(&id)
    }

    fn known(&self, id: &ObjectId) -> Result<ObjectId256> {
        self.names.get(id).copied().ok_or(Error::Missing(*id))
    }

    /// Names one object. Everything it refers to must be named.
    pub fn convert(&self, kind: Kind, data: &[u8]) -> Result<ObjectId256> {
        Ok(ObjectId256::of(kind, &self.content(kind, data)?))
    }

    /// The content that the SHA-256 name is the hash of. Everything the object refers to must be named.
    pub fn content<'a>(&self, kind: Kind, data: &'a [u8]) -> Result<Cow<'a, [u8]>> {
        Ok(match kind {
            Kind::Blob => data.into(),
            Kind::Tree => self.tree(data)?.into(),
            Kind::Commit => self.commit(data)?.into(),
            Kind::Tag => self.tag(data)?.into(),
        })
    }

    fn tree(&self, data: &[u8]) -> Result<Vec<u8>> {
        let mut out = Vec::with_capacity(data.len() * 3 / 2);
        for entry in entries(data) {
            let entry = entry?;
            if entry.mode == Mode::Submodule {
                return Err(Error::Submodule(entry.id));
            }
            out.extend_from_slice(entry.mode.text());
            out.push(b' ');
            out.extend_from_slice(entry.name);
            out.push(0);
            out.extend_from_slice(&self.known(&entry.id)?.0);
        }
        Ok(out)
    }

    fn commit(&self, data: &[u8]) -> Result<Vec<u8>> {
        let commit = Commit::parse(data)?;
        let mut out = Vec::with_capacity(data.len() + 128);
        out.extend_from_slice(format!("tree {}\n", self.known(&commit.tree)?).as_bytes());
        for parent in commit.parents() {
            out.extend_from_slice(format!("parent {}\n", self.known(&parent)?).as_bytes());
        }
        for (role, person) in [(&b"author "[..], commit.author), (b"committer ", commit.committer)] {
            out.extend_from_slice(role);
            out.extend_from_slice(person);
            out.push(b'\n');
        }
        let mut rest = commit.headers;
        while !rest.is_empty() {
            let (first, mut after) = bytes::line(rest).ok_or(Error::Malformed("commit"))?;
            while after.first() == Some(&b' ') {
                after = bytes::line(after).ok_or(Error::Malformed("commit"))?.1;
            }
            let whole = &rest[..rest.len() - after.len()];
            if first.starts_with(b"mergetag ") {
                let mut tag = Vec::with_capacity(whole.len());
                for line in whole[b"mergetag".len()..].split_inclusive(|&byte| byte == b'\n') {
                    tag.extend_from_slice(&line[1..]);
                }
                let tag = self.tag(&tag)?;
                add_header(b"mergetag", tag.strip_suffix(b"\n").unwrap_or(&tag), &mut out);
            } else if first.starts_with(b"encoding ") || first.starts_with(b"gpgsig") {
                out.extend_from_slice(whole);
            } else {
                // Git refuses it as well: an unknown header may hold a name.
                return Err(Error::UnknownHeader);
            }
            rest = after;
        }
        // The empty line and the message, or nothing.
        let head = data.len() - commit.message.len();
        let gap = usize::from(data[..head].ends_with(b"\n\n"));
        out.extend_from_slice(&data[head - gap..]);
        Ok(out)
    }

    /// A tag's own signature is over its SHA-1 form, so it moves into a header, and one over the SHA-256 form moves from
    /// its header to the end.
    fn tag(&self, data: &[u8]) -> Result<Vec<u8>> {
        const BAD: Error = Error::Malformed("tag");
        let (object, rest) = bytes::line(data).ok_or(BAD)?;
        let target = object.strip_prefix(b"object ").and_then(ObjectId::from_hex).ok_or(BAD)?;
        let end = signature_start(rest);
        let (body, ours) = rest.split_at(end);
        let (mut payload, mut other) = (Vec::with_capacity(body.len()), Vec::new());
        let mut left = body;
        let (mut is_other, mut is_dropped) = (false, false);
        while !left.is_empty() && left[0] != b'\n' {
            let (line, after) =
                left.split_at(left.iter().position(|&byte| byte == b'\n').map_or(left.len(), |at| at + 1));
            if line[0] != b' ' {
                is_other = line.starts_with(b"gpgsig-sha256 ");
                is_dropped = !is_other && line.starts_with(b"gpgsig");
            }
            if is_other {
                other.extend_from_slice(if line[0] == b' ' { &line[1..] } else { &line[b"gpgsig-sha256 ".len()..] });
            } else if !is_dropped {
                payload.extend_from_slice(line);
            }
            left = after;
        }
        let mut out = format!("object {}\n", self.known(&target)?).into_bytes();
        out.extend_from_slice(&payload);
        if !ours.is_empty() {
            add_header(b"gpgsig", ours.strip_suffix(b"\n").unwrap_or(ours), &mut out);
        }
        out.extend_from_slice(left);
        out.extend_from_slice(&other);
        Ok(out)
    }
}

/// Where the last armored signature starts, or the end.
fn signature_start(data: &[u8]) -> usize {
    const HEADS: [&[u8]; 4] = [
        b"-----BEGIN PGP SIGNATURE-----",
        b"-----BEGIN PGP MESSAGE-----",
        b"-----BEGIN SIGNED MESSAGE-----",
        b"-----BEGIN SSH SIGNATURE-----",
    ];
    let (mut at, mut found) = (0, data.len());
    for line in data.split_inclusive(|&byte| byte == b'\n') {
        if HEADS.iter().any(|head| line.starts_with(head)) {
            found = at;
        }
        at += line.len();
    }
    found
}
