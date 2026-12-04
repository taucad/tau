//! `auto-inherit --path <folder>` (README "Subcommands"): make a folder the person owns, and everything under it,
//! auto-inherited, so objects later created there are too.
//!
//! Tau's dependency store lies under user data, which every shell launch denies whole. On an imaged profile whose
//! folders are not auto-inherited (a hosted runner's), objects Tau unpacks there start without
//! `SE_DACL_AUTO_INHERITED`, a launch's restore gives that back to the objects it journaled, and an object created while
//! a later launch's propagation walks its folder can come out protected, with no grant reaching it (route qualification
//! run 46861860425). Run as the person under the descriptor lock, like a launch's own edits.

use std::os::windows::fs::MetadataExt;

use super::acl;
use super::exclusive;
use crate::paths::normalize_absolute;

const FILE_ATTRIBUTE_REPARSE_POINT: u32 = 0x400;

/// Run `auto-inherit`: print `{"autoInherited":true,"dacl":…}` and exit 0, or the reason on stderr and exit 1.
pub fn run(path: &str) -> i32 {
    let fail = |message: String| {
        eprintln!("tau-windows-sandbox auto-inherit: {message}");
        1
    };
    let path = match normalize_absolute(path) {
        Ok(path) => path,
        Err(err) => return fail(format!("{path:?} is refused: {err}")),
    };
    match std::fs::symlink_metadata(&path) {
        Ok(metadata) if metadata.file_attributes() & FILE_ATTRIBUTE_REPARSE_POINT != 0 => {
            return fail(format!("{path:?} is a link or junction"));
        }
        Ok(metadata) if !metadata.is_dir() => return fail(format!("{path:?} is not a folder")),
        Ok(_) => {}
        Err(err) => return fail(format!("{path:?}: {err}")),
    }
    let _lock = match exclusive::descriptors() {
        Ok(lock) => lock,
        Err(err) => return fail(err.to_string()),
    };
    match acl::auto_inherit(&path) {
        Ok(dacl) => {
            println!("{}", serde_json::json!({ "autoInherited": true, "dacl": dacl }));
            0
        }
        Err(err) => fail(err.to_string()),
    }
}
