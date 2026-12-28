//! New commits, with room for a signature.

use crate::{Error, ObjectId, Result};

/// Who did it, and when.
#[derive(Clone, Copy, Debug)]
pub struct Person<'a> {
    pub name: &'a str,
    pub mail: &'a str,
    /// Seconds since 1970.
    pub time: u64,
    /// Minutes ahead of UTC.
    pub zone: i16,
}

#[derive(Clone, Copy, Debug)]
pub struct Draft<'a> {
    pub tree: ObjectId,
    pub parents: &'a [ObjectId],
    pub author: Person<'a>,
    pub committer: Person<'a>,
    /// Text in UTF-8. Ends with a newline by convention; it is written as given.
    pub message: &'a str,
}

impl Draft<'_> {
    /// The commit without a signature: also exactly the bytes that are signed.
    pub fn write(&self) -> Result<Vec<u8>> {
        if self.message.contains('\0') {
            return Err(Error::Malformed("commit message"));
        }
        let mut out = format!("tree {}\n", self.tree);
        self.parents.iter().for_each(|parent| out.push_str(&format!("parent {parent}\n")));
        for (role, person) in [("author", &self.author), ("committer", &self.committer)] {
            let sign = if person.zone < 0 { '-' } else { '+' };
            let zone = person.zone.unsigned_abs();
            let (name, mail) = (clean(person.name), clean(person.mail));
            // `name <` with a single space even when there is no name.
            let gap = if name.is_empty() { "" } else { " " };
            let (hours, minutes) = (zone / 60, zone % 60);
            out.push_str(&format!("{role} {name}{gap}<{mail}> {} {sign}{hours:02}{minutes:02}\n", person.time));
        }
        out.push('\n');
        out.push_str(self.message);
        Ok(out.into_bytes())
    }
}

/// What Git leaves out of names: the characters that end them, and dots, commas and the like around them.
fn clean(text: &str) -> String {
    let is_edge = |c: char| c <= ' ' || matches!(c, '.' | ',' | ':' | ';' | '<' | '>' | '"' | '\\' | '\'');
    text.trim_matches(is_edge).chars().filter(|c| !matches!(c, '\0' | '\n' | '<' | '>')).collect()
}

/// Puts an armored signature over `unsigned` into it. Git reads it back as the header `gpgsig`.
pub fn sign(unsigned: &[u8], signature: &str) -> Result<Vec<u8>> {
    let end = unsigned.windows(2).position(|pair| pair == b"\n\n").ok_or(Error::Malformed("commit"))? + 1;
    let mut out = Vec::with_capacity(unsigned.len() + signature.len() + 64);
    out.extend_from_slice(&unsigned[..end]);
    add_header(b"gpgsig", signature.trim_end_matches('\n').as_bytes(), &mut out);
    out.extend_from_slice(&unsigned[end..]);
    Ok(out)
}

/// A header over several lines: each line after the first starts with a space.
pub(crate) fn add_header(name: &[u8], text: &[u8], out: &mut Vec<u8>) {
    out.extend_from_slice(name);
    for line in text.split(|&byte| byte == b'\n') {
        out.push(b' ');
        out.extend_from_slice(line);
        out.push(b'\n');
    }
}

/// Takes a commit apart: the bytes that were signed, and the signature, if it has one.
pub fn signature(commit: &[u8]) -> (Vec<u8>, Option<Vec<u8>>) {
    let (mut payload, mut signature) = (Vec::with_capacity(commit.len()), Vec::new());
    let mut rest = commit;
    // Which header the current line belongs to: the signature, another hash's signature, or any other.
    let (mut is_ours, mut is_other) = (false, false);
    while !rest.is_empty() && rest[0] != b'\n' {
        let end = rest.iter().position(|&byte| byte == b'\n').map_or(rest.len(), |at| at + 1);
        let (line, after) = rest.split_at(end);
        if line[0] != b' ' {
            is_ours = line.starts_with(b"gpgsig ");
            is_other = !is_ours && line.starts_with(b"gpgsig");
        }
        if is_ours {
            signature.extend_from_slice(if line[0] == b' ' { &line[1..] } else { &line[7..] });
        } else if !is_other {
            payload.extend_from_slice(line);
        }
        rest = after;
    }
    payload.extend_from_slice(rest);
    (payload, if signature.is_empty() { None } else { Some(signature) })
}
