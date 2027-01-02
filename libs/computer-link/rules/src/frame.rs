//! The frame of the link: what stands inside one sealed record (LC-I8, LC-D12).
//!
//! ```text
//! version 1   kind 1   length 2, high byte first   body 0 to 65 515
//! ```
//!
//! One record holds one frame and nothing after it. These four bytes stay where they are in every version, so that an
//! older side can still say which of the two is older. What a body means is not said here.

/// The header's length.
pub const HEAD: usize = 4;
/// The longest body. A Noise message has at most 65 535 bytes, and its seal takes 16 of them.
pub const BODY: usize = 65_535 - 16 - HEAD;
pub const LONGEST: usize = HEAD + BODY;

/// The versions of the link that a side speaks, both ends included. 0 is no version.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[cfg_attr(kani, derive(kani::Arbitrary))]
pub struct Versions {
    pub least: u8,
    pub most: u8,
}

/// Which side is to be updated.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Older {
    Mine,
    Theirs,
}

/// The highest version that both sides speak, or which side is too old for the other. Both sides come to the same.
/// A range that holds no version counts as the older side.
pub fn agree(mine: Versions, theirs: Versions) -> Result<u8, Older> {
    if !mine.is_range() {
        return Err(Older::Mine);
    }
    if !theirs.is_range() || theirs.most < mine.least {
        return Err(Older::Theirs);
    }
    if mine.most < theirs.least {
        return Err(Older::Mine);
    }
    Ok(if mine.most < theirs.most {
        mine.most
    } else {
        theirs.most
    })
}

impl Versions {
    /// The one version that was agreed. From then on a frame of any other is refused.
    pub const fn only(version: u8) -> Versions {
        Versions {
            least: version,
            most: version,
        }
    }

    pub const fn is_range(self) -> bool {
        0 < self.least && self.least <= self.most
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[cfg_attr(kani, derive(kani::Arbitrary))]
#[repr(u8)]
pub enum Kind {
    /// The first record of a side: its versions, and where it stands.
    Hello = 1,
    Record = 2,
    /// The side ends the session, and the body says why.
    Close = 3,
}

impl Kind {
    fn read(byte: u8) -> Option<Kind> {
        Some(match byte {
            1 => Kind::Hello,
            2 => Kind::Record,
            3 => Kind::Close,
            _ => return None,
        })
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Frame<'a> {
    pub version: u8,
    pub kind: Kind,
    pub body: &'a [u8],
}

/// Why bytes are no frame.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Refusal {
    /// There is no whole header.
    Short,
    /// The version is not one of those that are spoken here.
    Version(u8),
    Kind(u8),
    /// The header names a longer body than a frame can have.
    Long,
    /// The body is not as long as the header says.
    Length,
}

/// The frame that the bytes of one record are.
pub fn read(bytes: &[u8], spoken: Versions) -> Result<Frame<'_>, Refusal> {
    let Some((&[version, kind, high, low], body)) = bytes.split_first_chunk::<HEAD>() else {
        return Err(Refusal::Short);
    };
    if !spoken.is_range() || version < spoken.least || version > spoken.most {
        return Err(Refusal::Version(version));
    }
    let Some(kind) = Kind::read(kind) else {
        return Err(Refusal::Kind(kind));
    };
    let length = u16::from_be_bytes([high, low]) as usize;
    if length > BODY {
        return Err(Refusal::Long);
    }
    if length != body.len() {
        return Err(Refusal::Length);
    }
    Ok(Frame { version, kind, body })
}

/// The header of a frame with a body of this length. The frame is these bytes and then the body, in one record. The shell
/// puts the two together, so that no body is copied here.
pub fn head(version: u8, kind: Kind, length: usize) -> Result<[u8; HEAD], Refusal> {
    if version == 0 {
        return Err(Refusal::Version(0));
    }
    if length > BODY {
        return Err(Refusal::Long);
    }
    let [high, low] = (length as u16).to_be_bytes();
    Ok([version, kind as u8, high, low])
}
