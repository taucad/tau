//! Packs: many objects in one file, with an index beside it.

mod entry;
mod index;
mod ingest;
mod read;
mod similar;
mod tidy;
mod write;

pub use index::{Index, Place, find_many};
pub use ingest::{Ingest, Ingested, Seen};
pub use read::{Pack, Packs};
pub use tidy::tidy;
pub use write::{Built, Choice, Item, build, join};

#[cfg(kani)]
pub(crate) use entry::LONGEST;
pub(crate) use entry::{Base, split_entry, write_entry};
pub(crate) use index::{Row, write_index};

/// `PACK`, version 2 and the number of objects.
pub(crate) const HEAD: usize = 12;
/// The SHA-1 of everything before it.
pub(crate) const TAIL: usize = 20;

pub(crate) fn head(count: u32) -> [u8; HEAD] {
    let [a, b, c, d] = count.to_be_bytes();
    [b'P', b'A', b'C', b'K', 0, 0, 0, 2, a, b, c, d]
}

/// The number of objects a pack says it holds.
pub fn count(data: &[u8]) -> crate::Result<u32> {
    if data.len() < HEAD + TAIL {
        return Err(crate::Error::Truncated);
    }
    if !data.starts_with(b"PACK\0\0\0\x02") && !data.starts_with(b"PACK\0\0\0\x03") {
        return Err(crate::Error::Malformed("pack header"));
    }
    crate::bytes::be32(data, 8)
}
