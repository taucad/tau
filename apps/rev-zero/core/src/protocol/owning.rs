//! Whose a file in a project's folder is (D445). The store, the versions and the assistant all go by this one list.

/// Only for this device, or drawn again on any other.
const DEVICE: [&[u8]; 8] = [
    b".rev0", b".agents", b".context", b".scene", b"project.json", b"thumbnail.png", b"turntable.plist", b"tile.plist",
];
/// Nobody's content, in any folder: what Git and the Finder leave there.
const NOBODY: [&[u8]; 2] = [b".git", b".DS_Store"];
/// What of Tau's own folder goes to other devices (`path-registry.ts`).
const TAUS: [&[u8]; 2] = [b"parameters", b"machines"];

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum FileOwner {
    /// The model reads it, and it goes into every version.
    Model,
    /// It goes into every version, and the model does not read it: what Tau describes the project with, and hidden files
    /// that somebody else's tools go by.
    Project,
    /// It never leaves this device.
    Device,
}

/// Whether the part of `path` that begins at `at` is called `name`.
fn is_called(path: &[u8], at: usize, name: &[u8]) -> bool {
    let end = at + name.len();
    if end > path.len() || end < path.len() && path[end] != b'/' {
        return false;
    }
    let mut place = 0;
    while place < name.len() {
        if path[at + place] != name[place] {
            return false;
        }
        place += 1;
    }
    true
}

fn is_one_of(path: &[u8], at: usize, names: &[&[u8]]) -> bool {
    let mut place = 0;
    while place < names.len() {
        if is_called(path, at, names[place]) {
            return true;
        }
        place += 1;
    }
    false
}

/// `path` goes from the project's folder, without a stroke before it.
pub fn file_owner(path: &[u8]) -> FileOwner {
    let is_hidden = !path.is_empty() && path[0] == b'.';
    let mut at = 0;
    while at < path.len() {
        if (at == 0 || path[at - 1] == b'/') && path[at] == b'.' && is_one_of(path, at, &NOBODY) {
            return FileOwner::Device;
        }
        at += 1;
    }
    let is_foreign_to_tau = is_hidden && is_called(path, 0, b".tau") && path.len() > 4 && !is_one_of(path, 5, &TAUS);
    if is_foreign_to_tau || is_one_of(path, 0, &DEVICE) {
        FileOwner::Device
    } else if is_hidden || path == b"tau.json" {
        FileOwner::Project
    } else {
        FileOwner::Model
    }
}
