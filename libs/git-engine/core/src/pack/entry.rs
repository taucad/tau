use crate::{Error, Kind, ObjectId, Result};

/// What an entry's compressed data is.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum Base {
    /// The object itself.
    None(Kind),
    /// A delta to the entry that starts this many bytes earlier in the same pack.
    Back(u64),
    /// A delta to the object of this name.
    Named(ObjectId),
}

/// The longest header: 10 bytes of size and a name, or 10 of distance.
pub(crate) const LONGEST: usize = 30;

/// Reads an entry's header: its base, its inflated size and the header's length.
pub(crate) fn split_entry(data: &[u8]) -> Result<(Base, u64, usize)> {
    let &first = data.first().ok_or(Error::Truncated)?;
    let mut size = u64::from(first & 0x0f);
    let mut shift = 4;
    let mut at = 1;
    let mut more = first & 0x80 != 0;
    while more {
        // 4 + 8 × 7 = 60 bits.
        if shift > 53 {
            return Err(Error::TooLarge("object size"));
        }
        let &byte = data.get(at).ok_or(Error::Truncated)?;
        size |= u64::from(byte & 0x7f) << shift;
        shift += 7;
        at += 1;
        more = byte & 0x80 != 0;
    }
    let base = match first >> 4 & 7 {
        1 => Base::None(Kind::Commit),
        2 => Base::None(Kind::Tree),
        3 => Base::None(Kind::Blob),
        4 => Base::None(Kind::Tag),
        6 => {
            let &byte = data.get(at).ok_or(Error::Truncated)?;
            at += 1;
            let mut distance = u64::from(byte & 0x7f);
            let mut more = byte & 0x80 != 0;
            while more {
                let &byte = data.get(at).ok_or(Error::Truncated)?;
                at += 1;
                if distance >= 1 << 55 {
                    return Err(Error::TooLarge("delta distance"));
                }
                distance = (distance + 1) << 7 | u64::from(byte & 0x7f);
                more = byte & 0x80 != 0;
            }
            Base::Back(distance)
        }
        7 => {
            let id = ObjectId::read(&data[at..])?;
            at += ObjectId::LENGTH;
            Base::Named(id)
        }
        _ => return Err(Error::Malformed("pack entry kind")),
    };
    Ok((base, size, at))
}

/// Writes a header and returns its length. Sizes are below 2^60 and distances below 2^62.
pub(crate) fn write_entry(base: Base, size: u64, out: &mut [u8; LONGEST]) -> usize {
    let code = match base {
        Base::None(kind) => kind as u8,
        Base::Back(_) => 6,
        Base::Named(_) => 7,
    };
    out[0] = code << 4 | (size & 0x0f) as u8;
    let mut rest = size >> 4;
    let mut at = 1;
    while rest > 0 && at < 10 {
        out[at - 1] |= 0x80;
        out[at] = (rest & 0x7f) as u8;
        rest >>= 7;
        at += 1;
    }
    match base {
        Base::None(_) => {}
        Base::Back(distance) => {
            // Highest seven bits first, each later group one less than its value.
            let mut digits = [0u8; 10];
            let mut first = 9;
            digits[first] = (distance & 0x7f) as u8;
            let mut rest = distance >> 7;
            while rest > 0 && first > 0 {
                rest -= 1;
                first -= 1;
                digits[first] = 0x80 | (rest & 0x7f) as u8;
                rest >>= 7;
            }
            let mut from = first;
            while from < 10 {
                out[at] = digits[from];
                at += 1;
                from += 1;
            }
        }
        Base::Named(id) => {
            out[at..at + ObjectId::LENGTH].copy_from_slice(&id.0);
            at += ObjectId::LENGTH;
        }
    }
    at
}
