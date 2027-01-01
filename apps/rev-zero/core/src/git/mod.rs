//! A project's versions, in a Git repository in its own folder that any Git can read.
//!
//! What the bytes are is `tau-git-engine`'s, and when something happens `tau-git-rules`'. This is what lies between them
//! and the disk.

mod bring;
mod disk;
mod merge;
mod parts;
mod question;
mod record;
mod repository;
mod seal;
mod wire;
mod work;

pub use bring::{Arrival, Elsewhere, Found, Landed, Meeting};
pub use merge::{SetAside, bring_facts, bring_text};
pub(crate) use merge::{join_facts, meet_facts};
pub use question::{OtherFile, OtherVersion};
pub use record::{Change, Prepared, VersionAuthor, Versions};
pub use seal::{Unsealed, is_seal_due, seal_pause};
pub use wire::{SendAnswer, Sending, read_newest, read_sent};
pub use work::{Work, WorkEvent, WorkStep};

#[derive(Debug, thiserror::Error, uniffi::Error)]
pub enum HistoryError {
    #[error("The project's versions could not be read or written: {0}")]
    Disk(String),
    #[error("The project's versions are damaged: {0}")]
    Damaged(String),
    #[error("Another version was recorded meanwhile.")]
    Stale,
}

impl From<std::io::Error> for HistoryError {
    fn from(error: std::io::Error) -> Self {
        Self::Disk(error.to_string())
    }
}

impl From<tau_git_engine::Error> for HistoryError {
    fn from(error: tau_git_engine::Error) -> Self {
        Self::Damaged(error.to_string())
    }
}
