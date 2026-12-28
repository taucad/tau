//! Git's bytes, without I/O.
//!
//! Bytes from outside are untrusted here: every length is checked, sizes are bounded by [`Limits`], and an object is
//! handed out only after its hash matched its name. The caller owns files, network and storage, and passes slices.
//!
//! The rules of client and server are not here. They are generated from Lean.

mod bytes;
pub mod commit;
pub mod delta;
mod error;
pub mod history;
mod id;
pub mod loose;
pub mod names256;
pub mod object;
pub mod pack;
mod store;
pub mod tree;
mod zlib;

#[cfg(kani)]
mod proofs;

pub use error::{Error, Result};
pub use id::{Kind, ObjectId, ObjectId256, Sha1};
pub use store::{MemoryObjects, Object, Objects, Overlay};
pub use zlib::Level;

/// What a stranger's bytes may cost. A size over a limit is refused before memory is taken for it.
#[derive(Clone, Copy, Debug)]
pub struct Limits {
    /// The largest single object, inflated.
    pub object_bytes: u64,
    /// The most objects in one pack.
    pub objects: u32,
    /// The most bytes all objects of one pack may have together, inflated.
    pub total_bytes: u64,
    /// The longest chain of deltas.
    pub delta_depth: u32,
    /// How many inflated bytes one pass may keep in memory. Above it, objects are inflated a second time.
    pub kept_bytes: usize,
}

impl Default for Limits {
    fn default() -> Self {
        Self {
            object_bytes: 512 << 20,
            objects: 20_000_000,
            total_bytes: 256 << 30,
            delta_depth: 4096,
            kept_bytes: 128 << 20,
        }
    }
}
