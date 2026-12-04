//! Converting a v1 install (charter W6), the last step of the `setup` that migrates it.
//!
//! A helper from before the launcher protocol installed one shared `TauSandbox` account, its profile, firewall rules
//! and WFP filters scoped to that account, the volume capability's root grants, and `%ProgramData%\Tau\Sandbox`
//! (`install::LEGACY_ACCOUNT`, `install::legacy_dirs`). `setup` re-scopes the rules and filters to the group in place
//! (same names and keys) and keeps the volume grants (same capability); once the person's own account and the v2
//! record are in place, [`retire`] removes the rest: the profile, then the account, then the folder. The account is
//! this machine's own `TauSandbox` only, never a domain account of that name; while it stays, `plan` and `status` find
//! the v1 install and the next `setup` retries, so a failure before it is gone fails `setup`. The folder goes only
//! when it and `Tau` above it are real folders owned by Administrators or SYSTEM, the same test the protected layout
//! passes (`layout.rs`): anyone may create a folder under `%ProgramData%`, and one that is a link or someone else's is
//! left as it is, and said so. Nothing read from the v1 record names what is removed.

use std::fs;
use std::path::Path;

use serde_json::{Value, json};
use windows_sys::Win32::Storage::FileSystem::{
    FILE_ATTRIBUTE_DIRECTORY, FILE_ATTRIBUTE_REPARSE_POINT, FILE_READ_ATTRIBUTES, FILE_SHARE_READ, FILE_SHARE_WRITE,
    READ_CONTROL, SYNCHRONIZE,
};

use super::account;
use super::layout::{attributes, open_no_follow, owner};
use super::profile;
use super::sid::Sid;
use super::util::{Error, Owned, Result, program_data};
use crate::install::{LEGACY_ACCOUNT, LegacyRecord, RECORD_FILE, is_trusted_owner, legacy_dirs};

/// Open a v1 folder itself, never what a link there names, and hold it (no `FILE_SHARE_DELETE`, so it cannot be renamed
/// or replaced meanwhile). `Ok(None)` when absent; `Err` with the reason it is not a folder `setup` may remove.
fn hold(path: &str) -> std::result::Result<Option<Owned>, String> {
    let access = READ_CONTROL | FILE_READ_ATTRIBUTES | SYNCHRONIZE;
    let handle = match open_no_follow(path, access, FILE_SHARE_READ | FILE_SHARE_WRITE) {
        Ok(Some(handle)) => handle,
        Ok(None) => return Ok(None),
        Err(err) => return Err(err.to_string()),
    };
    let attributes = attributes(&handle, path).map_err(|err| err.to_string())?;
    if attributes & FILE_ATTRIBUTE_REPARSE_POINT != 0 {
        return Err(format!("{path} is a reparse point (a junction or a symbolic link)"));
    }
    if attributes & FILE_ATTRIBUTE_DIRECTORY == 0 {
        return Err(format!("{path} is not a folder"));
    }
    let owner = owner(&handle, path).map_err(|err| err.to_string())?;
    if !is_trusted_owner(&owner) {
        return Err(format!("{path} is owned by {owner}, not by Administrators or SYSTEM"));
    }
    Ok(Some(handle))
}

/// The v1 record, from a folder [`hold`] accepted: who it served, for the report.
fn read_record(install: &str) -> Value {
    match fs::read(Path::new(install).join(RECORD_FILE)) {
        Ok(bytes) => match LegacyRecord::parse(&bytes) {
            Ok(record) => json!({ "forUser": record.for_user, "accountSid": record.account_sid }),
            Err(err) => json!({ "unreadable": err }),
        },
        Err(err) if err.kind() == std::io::ErrorKind::NotFound => Value::Null,
        Err(err) => json!({ "unreadable": err.to_string() }),
    }
}

/// Remove everything inside the held folder, then the folder; links inside are removed themselves, never followed
/// (`fs::remove_dir_all`).
fn remove_held(path: &str, handle: Owned) -> std::io::Result<()> {
    for entry in fs::read_dir(path)? {
        let entry = entry?;
        if entry.file_type()?.is_dir() {
            fs::remove_dir_all(entry.path())?;
        } else {
            fs::remove_file(entry.path())?;
        }
    }
    drop(handle);
    fs::remove_dir(path)
}

/// `%ProgramData%\Tau\Sandbox`: removed when it and `Tau` are real folders Administrators or SYSTEM own, else left and
/// the reason given. `Tau` goes too when nothing else is left in it.
fn retire_folder() -> Value {
    let program_data = match program_data() {
        Ok(path) => path,
        Err(err) => return json!({ "state": "left", "reason": format!("%ProgramData% cannot be resolved: {err}") }),
    };
    let (vendor, install) = legacy_dirs(&program_data);
    let left = |reason: String| json!({ "path": install, "state": "left", "reason": reason });
    let vendor_handle = match hold(&vendor) {
        Ok(Some(handle)) => handle,
        Ok(None) => return json!({ "path": install, "state": "absent" }),
        Err(reason) => return left(reason),
    };
    let install_handle = match hold(&install) {
        Ok(Some(handle)) => handle,
        Ok(None) => return json!({ "path": install, "state": "absent" }),
        Err(reason) => return left(reason),
    };
    let record = read_record(&install);
    let mut value = match remove_held(&install, install_handle) {
        Ok(()) => json!({ "path": install, "state": "removed" }),
        Err(err) => left(format!("{install} could not be removed: {err}")),
    };
    if !record.is_null() {
        value["record"] = record;
    }
    drop(vendor_handle);
    // Only when empty: anything else under `Tau` is not the sandbox's.
    let _ = fs::remove_dir(&vendor);
    value
}

/// Remove what a v1 install leaves once `setup` has served the person from the v2 layout: the `TauSandbox` account's
/// profile, then the account, then `%ProgramData%\Tau\Sandbox` (see the module). Only this machine's own `TauSandbox`
/// is the v1 account ([`Sid::lookup_local`]); a domain account of that name, and its cached profile, are never touched.
/// `Ok(None)` when there was no v1 install; otherwise what was done, for `setup`'s answer. Fails when the profile or
/// the account cannot be removed, before anything else goes: the account stays, `plan` and `status` still find a v1
/// install, and the next `setup` retries. The account's sign-in list entry, which outlives it harmlessly, and a folder
/// left behind are reported, never an error.
pub fn retire() -> Result<Option<Value>> {
    let account = Sid::lookup_local(LEGACY_ACCOUNT)?;
    let mut unhide_error = None;
    if let Some(sid) = &account {
        let failed =
            |err: Error| Error::msg(format!("the v1 sandbox account {LEGACY_ACCOUNT} could not be removed: {err}"));
        profile::remove(sid).map_err(failed)?;
        account::delete_user(LEGACY_ACCOUNT).map_err(failed)?;
        if let Err(err) = account::unhide(LEGACY_ACCOUNT) {
            eprintln!(
                "tau-sandbox-component setup: {LEGACY_ACCOUNT} was removed, but not its sign-in list entry: {err}"
            );
            unhide_error = Some(err.to_string());
        }
    }
    let folder = retire_folder();
    if account.is_none() && folder["state"] == "absent" {
        return Ok(None);
    }
    if folder["state"] == "left" {
        eprintln!(
            "tau-sandbox-component setup: the v1 install folder was left in place: {}",
            folder["reason"].as_str().unwrap_or_default()
        );
    }
    let mut value = json!({
        "account": { "name": LEGACY_ACCOUNT, "state": if account.is_some() { "removed" } else { "absent" } },
        "folder": folder,
    });
    if let Some(err) = unhide_error {
        value["account"]["unhide"] = err.into();
    }
    Ok(Some(value))
}
