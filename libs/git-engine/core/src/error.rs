use crate::ObjectId;
use std::fmt;

pub type Result<T> = std::result::Result<T, Error>;

/// Why bytes were refused.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Error {
    /// The input ended inside something.
    Truncated,
    /// The bytes are not what the named thing looks like.
    Malformed(&'static str),
    /// A size, count or depth is over the caller's limit.
    TooLarge(&'static str),
    /// The bytes do not have the hash they were stored or sent under.
    WrongHash,
    /// The object was made to collide with another under SHA-1.
    Collision,
    /// An object needed here is not present.
    Missing(ObjectId),
    /// A commit header that Git's conversion to SHA-256 names refuses, because it may hold a name.
    UnknownHeader,
    /// A link to a commit in another repository, which has no SHA-256 name here.
    Submodule(ObjectId),
}

impl fmt::Display for Error {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::Truncated => f.write_str("the data ends too early"),
            Self::Malformed(what) => write!(f, "malformed {what}"),
            Self::TooLarge(what) => write!(f, "over the limit: {what}"),
            Self::WrongHash => f.write_str("the content does not match its hash"),
            Self::Collision => f.write_str("the content is a SHA-1 collision attack"),
            Self::Missing(id) => write!(f, "object {id} is missing"),
            Self::UnknownHeader => f.write_str("a commit header without a defined SHA-256 form"),
            Self::Submodule(id) => write!(f, "{id} is a commit of another repository"),
        }
    }
}

impl std::error::Error for Error {}
