//! The two things that systems do differently with a file. Everything else in the core is the same on all of them.

use std::{fs::File, io, path::Path};

/// The file is with the disk. Rust's own way makes Apple's drives empty all they hold, for every single file.
#[cfg(unix)]
pub(super) fn hand_over(file: &File) -> io::Result<()> {
    Ok(rustix::fs::fsync(file)?)
}

#[cfg(not(unix))]
pub(super) fn hand_over(file: &File) -> io::Result<()> {
    file.sync_all()
}

#[cfg(unix)]
pub(super) fn link(to: &str, place: &Path) -> io::Result<()> {
    std::os::unix::fs::symlink(to, place)
}

/// Windows makes a link only for a person it allows to. Otherwise this fails, and nothing else is written in its place.
#[cfg(windows)]
pub(super) fn link(to: &str, place: &Path) -> io::Result<()> {
    std::os::windows::fs::symlink_file(to, place)
}
