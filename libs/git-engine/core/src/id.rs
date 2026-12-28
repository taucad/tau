use crate::{Error, Result};
use std::fmt;
use std::hash::{Hash, Hasher};

/// The four kinds of object, with their numbers in a pack.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
#[repr(u8)]
pub enum Kind {
    Commit = 1,
    Tree = 2,
    Blob = 3,
    Tag = 4,
}

impl Kind {
    pub const fn name(self) -> &'static str {
        match self {
            Self::Commit => "commit",
            Self::Tree => "tree",
            Self::Blob => "blob",
            Self::Tag => "tag",
        }
    }

    pub fn from_name(name: &[u8]) -> Option<Self> {
        match name {
            b"commit" => Some(Self::Commit),
            b"tree" => Some(Self::Tree),
            b"blob" => Some(Self::Blob),
            b"tag" => Some(Self::Tag),
            _ => None,
        }
    }
}

/// Reads exactly `N` bytes written as lower-case hex.
pub(crate) fn unhex<const N: usize>(text: &[u8]) -> Option<[u8; N]> {
    fn digit(byte: u8) -> Option<u8> {
        match byte {
            b'0'..=b'9' => Some(byte - b'0'),
            b'a'..=b'f' => Some(byte - b'a' + 10),
            _ => None,
        }
    }
    if text.len() != N * 2 {
        return None;
    }
    let mut out = [0; N];
    for (at, byte) in out.iter_mut().enumerate() {
        *byte = digit(text[at * 2])? << 4 | digit(text[at * 2 + 1])?;
    }
    Some(out)
}

macro_rules! object_id {
    ($(#[$doc:meta])* $name:ident, $length:literal) => {
        $(#[$doc])*
        #[derive(Clone, Copy, PartialEq, Eq, PartialOrd, Ord)]
        #[repr(transparent)]
        pub struct $name(pub [u8; $length]);

        impl $name {
            pub const LENGTH: usize = $length;

            pub fn from_hex(text: &[u8]) -> Option<Self> {
                unhex(text).map(Self)
            }

            /// The name at the start of `data`.
            pub fn read(data: &[u8]) -> Result<Self> {
                data.first_chunk().map(|bytes| Self(*bytes)).ok_or(Error::Truncated)
            }
        }

        // The bytes already are a hash: eight of them spread well in any table.
        impl Hash for $name {
            fn hash<H: Hasher>(&self, state: &mut H) {
                let b = &self.0;
                state.write_u64(u64::from_le_bytes([b[8], b[9], b[10], b[11], b[12], b[13], b[14], b[15]]));
            }
        }

        impl fmt::Display for $name {
            fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
                self.0.iter().try_for_each(|byte| write!(f, "{byte:02x}"))
            }
        }

        impl fmt::Debug for $name {
            fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
                fmt::Display::fmt(self, f)
            }
        }
    };
}

object_id!(
    /// Git's name for an object: SHA-1 over its kind, size and content.
    ObjectId,
    20
);
object_id!(
    /// The name of the same object under Git's published SHA-256 conversion.
    ObjectId256,
    32
);

/// How SHA-1 is computed.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Sha1 {
    /// With the processor's instructions. For content this device or server made, or has admitted before.
    Fast,
    /// As stock Git does: also refuses content that was made to collide. For content a stranger sends.
    Checked,
}

/// `<kind> <size>\0`, which Git hashes before the content.
pub(crate) fn header(kind: Kind, size: usize, out: &mut [u8; 32]) -> &[u8] {
    let name = kind.name().as_bytes();
    let mut digits = [0u8; 20];
    let mut first = digits.len();
    let mut rest = size;
    loop {
        first -= 1;
        digits[first] = b'0' + (rest % 10) as u8;
        rest /= 10;
        if rest == 0 {
            break;
        }
    }
    let length = digits.len() - first;
    out[..name.len()].copy_from_slice(name);
    out[name.len()] = b' ';
    out[name.len() + 1..name.len() + 1 + length].copy_from_slice(&digits[first..]);
    out[name.len() + 1 + length] = 0;
    &out[..name.len() + length + 2]
}

impl ObjectId {
    /// Names content this device or server made.
    pub fn of(kind: Kind, content: &[u8]) -> Self {
        use sha1::Digest;
        let mut buffer = [0; 32];
        let mut hash = sha1::Sha1::new();
        hash.update(header(kind, content.len(), &mut buffer));
        hash.update(content);
        Self(hash.finalize().into())
    }

    pub(crate) fn compute(kind: Kind, content: &[u8], how: Sha1) -> Result<Self> {
        if how == Sha1::Fast {
            return Ok(Self::of(kind, content));
        }
        use sha1_checked::Digest;
        let mut buffer = [0; 32];
        let mut hash = sha1_checked::Sha1::new();
        hash.update(header(kind, content.len(), &mut buffer));
        hash.update(content);
        let result = hash.try_finalize();
        if result.has_collision() { Err(Error::Collision) } else { Ok(Self((*result.hash()).into())) }
    }
}

impl ObjectId256 {
    /// Names content whose own links are already SHA-256 names. See [`crate::names256`].
    pub fn of(kind: Kind, content: &[u8]) -> Self {
        use sha2::Digest;
        let mut buffer = [0; 32];
        let mut hash = sha2::Sha256::new();
        hash.update(header(kind, content.len(), &mut buffer));
        hash.update(content);
        Self(hash.finalize().into())
    }
}

/// Plain SHA-1, for the checksum at the end of a pack or an index.
pub(crate) fn sha1(parts: &[&[u8]]) -> [u8; 20] {
    use sha1::Digest;
    let mut hash = sha1::Sha1::new();
    parts.iter().for_each(|part| hash.update(part));
    hash.finalize().into()
}
