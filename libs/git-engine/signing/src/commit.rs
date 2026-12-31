//! Where a signature sits in a Git commit: a header of its own, after all others, that the signature does not cover.

use crate::{Problem, armor};

const HEADER: &[u8] = b"gpgsig ";
/// For a repository that names its objects by SHA-256. Git leaves it out of what is signed, and so does this.
const OTHER: &[u8] = b"gpgsig-sha256 ";

/// The commit with its signature. `unsigned` is the object's content without one; `packet` is from
/// [`Draft::finish`](crate::signature::Draft::finish).
pub fn attach(unsigned: &[u8], packet: &[u8], checksum: bool) -> Result<Vec<u8>, Problem> {
    if split(unsigned)?.1.is_some() {
        return Err(Problem::NotOurs);
    }
    let end = headers_end(unsigned)?;
    let text = armor::write(armor::Label::Signature, packet, checksum);
    let mut out = Vec::with_capacity(unsigned.len() + text.len() + 80);
    out.extend_from_slice(&unsigned[..end]);
    out.extend_from_slice(HEADER);
    out.extend_from_slice(text.trim_end().replace('\n', "\n ").as_bytes());
    out.push(b'\n');
    out.extend_from_slice(&unsigned[end..]);
    Ok(out)
}

/// What was signed, and the signature's packet if there is one.
pub fn split(commit: &[u8]) -> Result<(Vec<u8>, Option<Vec<u8>>), Problem> {
    let end = headers_end(commit)?;
    let mut content = Vec::with_capacity(commit.len());
    let mut signature: Option<Vec<u8>> = None;
    let mut inside = Line::Kept;
    for line in commit[..end].split_inclusive(|byte| *byte == b'\n') {
        if let Some(rest) = line.strip_prefix(b" ") {
            match (inside, signature.as_mut()) {
                (Line::Kept, _) => content.extend_from_slice(line),
                (Line::Signature, Some(text)) => text.extend_from_slice(rest),
                _ => {}
            }
        } else if let Some(rest) = line.strip_prefix(HEADER) {
            if signature.replace(rest.to_vec()).is_some() {
                return Err(Problem::Damaged);
            }
            inside = Line::Signature;
        } else if line.starts_with(OTHER) {
            inside = Line::Dropped;
        } else {
            content.extend_from_slice(line);
            inside = Line::Kept;
        }
    }
    content.extend_from_slice(&commit[end..]);
    let signature = match signature {
        Some(text) => {
            let text = String::from_utf8(text).map_err(|_| Problem::Damaged)?;
            Some(armor::read(armor::Label::Signature, &text)?)
        }
        None => None,
    };
    Ok((content, signature))
}

#[derive(Clone, Copy)]
enum Line {
    Kept,
    Signature,
    Dropped,
}

/// Where the empty line before the message starts.
pub(crate) fn headers_end(commit: &[u8]) -> Result<usize, Problem> {
    commit
        .windows(2)
        .position(|pair| pair == b"\n\n")
        .map(|at| at + 1)
        .ok_or(Problem::Damaged)
}
