//! One object in a file of its own, as `.git/objects/xx/…`.

use crate::id::header;
use crate::{Error, Kind, Level, Limits, Object, ObjectId, Result, Sha1, bytes, zlib};

/// The name and the file content of an object.
pub fn encode(kind: Kind, content: &[u8], level: Level) -> (ObjectId, Vec<u8>) {
    let mut buffer = [0; 32];
    let head = header(kind, content.len(), &mut buffer);
    let mut whole = Vec::with_capacity(head.len() + content.len());
    whole.extend_from_slice(head);
    whole.extend_from_slice(content);
    let mut out = Vec::new();
    zlib::deflate(&whole, level, &mut out);
    (ObjectId::of(kind, content), out)
}

/// Reads such a file and checks it against the name it was found under.
pub fn decode(id: &ObjectId, file: &[u8], limits: &Limits) -> Result<Object> {
    let mut out = zlib::inflate_unsized(file, limits.object_bytes.saturating_add(32))?;
    let end = out.iter().take(32).position(|&byte| byte == 0).ok_or(Error::Malformed("loose header"))?;
    let space = out[..end].iter().position(|&byte| byte == b' ').ok_or(Error::Malformed("loose header"))?;
    let kind = Kind::from_name(&out[..space]).ok_or(Error::Malformed("object kind"))?;
    let size = bytes::decimal(&out[space + 1..end]).ok_or(Error::Malformed("object size"))?;
    out.drain(..=end);
    if out.len() as u64 != size {
        return Err(Error::Malformed("object size"));
    }
    Object { kind, data: out }.checked(id, Sha1::Fast)
}
