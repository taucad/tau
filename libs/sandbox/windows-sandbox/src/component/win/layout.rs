//! The protected layout under `%ProgramFiles%\Tau\Sandbox` (charter D5, I4), as `setup` checks and creates it.
//!
//! [`Layout::inspect`] runs before `setup` changes anything. It opens each folder of the layout that exists, outermost
//! first, without following a reparse point (`FILE_FLAG_OPEN_REPARSE_POINT`), and refuses one that is a reparse point
//! (a junction or a symbolic link), not a folder, or owned by anyone but Administrators or SYSTEM; the files `setup`
//! later replaces must not be reparse points either. Every folder it accepts stays open, without `FILE_SHARE_DELETE`,
//! until `setup` ends, so nobody can rename, delete or replace it in between. [`Layout::ensure`] then creates each
//! missing folder with its security descriptor from the first instant, checks it the same way, and writes every
//! folder's owner and protected DACL (`install::folder_sddl`) through the open handle.

use std::path::{Path, PathBuf};

use windows_sys::Win32::Foundation::{
    ERROR_FILE_NOT_FOUND, ERROR_PATH_NOT_FOUND, GetLastError, HANDLE, INVALID_HANDLE_VALUE,
};
use windows_sys::Win32::Security::Authorization::{
    ConvertStringSecurityDescriptorToSecurityDescriptorW, GetSecurityInfo, SDDL_REVISION_1, SE_FILE_OBJECT,
    SetSecurityInfo,
};
use windows_sys::Win32::Security::{
    ACL, DACL_SECURITY_INFORMATION, GetSecurityDescriptorDacl, GetSecurityDescriptorOwner, OWNER_SECURITY_INFORMATION,
    PROTECTED_DACL_SECURITY_INFORMATION, PSECURITY_DESCRIPTOR, PSID, SECURITY_ATTRIBUTES,
};
use windows_sys::Win32::Storage::FileSystem::{
    CreateDirectoryW, CreateFileW, FILE_ATTRIBUTE_DIRECTORY, FILE_ATTRIBUTE_REPARSE_POINT, FILE_ATTRIBUTE_TAG_INFO,
    FILE_FLAG_BACKUP_SEMANTICS, FILE_FLAG_OPEN_REPARSE_POINT, FILE_READ_ATTRIBUTES, FILE_SHARE_DELETE, FILE_SHARE_READ,
    FILE_SHARE_WRITE, FileAttributeTagInfo, GetFileInformationByHandleEx, OPEN_EXISTING, READ_CONTROL, SYNCHRONIZE,
    WRITE_DAC, WRITE_OWNER,
};

use super::sid::Sid;
use super::util::{Error, Local, Owned, Result, check, check_status, wide};
use crate::install::{self, Folder, is_trusted_owner};

/// What `setup` needs on a folder of the layout: its owner and DACL, read and written, and its attributes.
const FOLDER_ACCESS: u32 = READ_CONTROL | WRITE_DAC | WRITE_OWNER | FILE_READ_ATTRIBUTES | SYNCHRONIZE;

pub struct Layout {
    folders: [(Folder, String); 4],
    /// The folders checked so far, outermost first, each held open without `FILE_SHARE_DELETE`.
    held: Vec<(Folder, Owned)>,
}

/// A refusal that leaves the machine as it was.
fn refuse(path: &str, why: &str) -> Error {
    Error::msg(format!(
        "setup refuses {path}: {why}; nothing was changed. Only Administrators or SYSTEM may own the sandbox's folders \
         under %ProgramFiles%, and none of them may be a junction or a symbolic link."
    ))
}

/// Open `path` itself, never what a reparse point there names. `None` when it does not exist.
pub(super) fn open_no_follow(path: &str, access: u32, share: u32) -> Result<Option<Owned>> {
    let path_w = wide(path);
    let handle: HANDLE = unsafe {
        CreateFileW(
            path_w.as_ptr(),
            access,
            share,
            std::ptr::null(),
            OPEN_EXISTING,
            FILE_FLAG_BACKUP_SEMANTICS | FILE_FLAG_OPEN_REPARSE_POINT,
            std::ptr::null_mut(),
        )
    };
    if handle == INVALID_HANDLE_VALUE {
        return match unsafe { GetLastError() } {
            ERROR_FILE_NOT_FOUND | ERROR_PATH_NOT_FOUND => Ok(None),
            code => Err(Error::code(format!("open {path} without following a reparse point"), code)),
        };
    }
    Ok(Some(Owned(handle)))
}

pub(super) fn attributes(handle: &Owned, path: &str) -> Result<u32> {
    let mut info = FILE_ATTRIBUTE_TAG_INFO { FileAttributes: 0, ReparseTag: 0 };
    check(
        unsafe {
            GetFileInformationByHandleEx(
                handle.raw(),
                FileAttributeTagInfo,
                (&mut info as *mut FILE_ATTRIBUTE_TAG_INFO).cast(),
                size_of::<FILE_ATTRIBUTE_TAG_INFO>() as u32,
            )
        },
        &format!("GetFileInformationByHandleEx({path})"),
    )?;
    Ok(info.FileAttributes)
}

pub(super) fn owner(handle: &Owned, path: &str) -> Result<String> {
    let mut owner: PSID = std::ptr::null_mut();
    let mut sd: PSECURITY_DESCRIPTOR = std::ptr::null_mut();
    check_status(
        unsafe {
            GetSecurityInfo(
                handle.raw(),
                SE_FILE_OBJECT,
                OWNER_SECURITY_INFORMATION,
                &mut owner,
                std::ptr::null_mut(),
                std::ptr::null_mut(),
                std::ptr::null_mut(),
                &mut sd,
            )
        },
        &format!("GetSecurityInfo({path})"),
    )?;
    let _sd = Local(sd);
    if owner.is_null() {
        return Ok(String::from("(none)"));
    }
    Ok(unsafe { Sid::copy_from(owner) }?.to_sddl())
}

/// A folder of the layout must be a real folder owned by Administrators or SYSTEM.
fn check_folder(handle: &Owned, path: &str) -> Result<()> {
    let attributes = attributes(handle, path)?;
    if attributes & FILE_ATTRIBUTE_REPARSE_POINT != 0 {
        return Err(refuse(path, "it is a reparse point (a junction or a symbolic link)"));
    }
    if attributes & FILE_ATTRIBUTE_DIRECTORY == 0 {
        return Err(refuse(path, "it is not a folder"));
    }
    let owner = owner(handle, path)?;
    if !is_trusted_owner(&owner) {
        return Err(refuse(path, &format!("it is owned by {owner}")));
    }
    Ok(())
}

/// A file `setup` replaces must not be a reparse point (or a folder).
fn check_file(path: &str) -> Result<()> {
    let share = FILE_SHARE_READ | FILE_SHARE_WRITE | FILE_SHARE_DELETE;
    let Some(handle) = open_no_follow(path, FILE_READ_ATTRIBUTES | SYNCHRONIZE, share)? else { return Ok(()) };
    let attributes = attributes(&handle, path)?;
    if attributes & FILE_ATTRIBUTE_REPARSE_POINT != 0 {
        return Err(refuse(path, "it is a reparse point (a junction or a symbolic link)"));
    }
    if attributes & FILE_ATTRIBUTE_DIRECTORY != 0 {
        return Err(refuse(path, "it is a folder, not a file"));
    }
    Ok(())
}

fn with_descriptor<T>(sddl: &str, f: impl FnOnce(PSECURITY_DESCRIPTOR) -> Result<T>) -> Result<T> {
    let sddl_w = wide(sddl);
    let mut sd: PSECURITY_DESCRIPTOR = std::ptr::null_mut();
    check(
        unsafe {
            ConvertStringSecurityDescriptorToSecurityDescriptorW(
                sddl_w.as_ptr(),
                SDDL_REVISION_1,
                &mut sd,
                std::ptr::null_mut(),
            )
        },
        "ConvertStringSecurityDescriptorToSecurityDescriptorW",
    )?;
    let sd = Local(sd);
    f(sd.0)
}

/// Give the folder open as `handle` the owner and protected DACL of `sddl`. Inheritable ACEs reach the files inside,
/// and stop at a protected child.
fn apply(handle: &Owned, path: &str, sddl: &str) -> Result<()> {
    with_descriptor(sddl, |sd| {
        let (mut owner, mut defaulted): (PSID, i32) = (std::ptr::null_mut(), 0);
        check(unsafe { GetSecurityDescriptorOwner(sd, &mut owner, &mut defaulted) }, "GetSecurityDescriptorOwner")?;
        let (mut present, mut dacl): (i32, *mut ACL) = (0, std::ptr::null_mut());
        check(
            unsafe { GetSecurityDescriptorDacl(sd, &mut present, &mut dacl, &mut defaulted) },
            "GetSecurityDescriptorDacl",
        )?;
        check_status(
            unsafe {
                SetSecurityInfo(
                    handle.raw(),
                    SE_FILE_OBJECT,
                    OWNER_SECURITY_INFORMATION | DACL_SECURITY_INFORMATION | PROTECTED_DACL_SECURITY_INFORMATION,
                    owner,
                    std::ptr::null_mut(),
                    dacl,
                    std::ptr::null(),
                )
            },
            &format!("SetSecurityInfo({path})"),
        )
    })
}

impl Layout {
    /// Check every folder and file of the layout that exists under `program_files`, changing nothing.
    pub fn inspect(program_files: &str) -> Result<Self> {
        let mut layout = Self { folders: install::folders(program_files), held: Vec::new() };
        for (folder, path) in layout.folders.clone() {
            let Some(handle) = open_no_follow(&path, FOLDER_ACCESS, FILE_SHARE_READ | FILE_SHARE_WRITE)? else { break };
            check_folder(&handle, &path)?;
            layout.held.push((folder, handle));
        }
        let mut files = vec![install::runner_path(program_files), install::record_path(program_files)];
        files.push(format!("{}.tmp", install::record_path(program_files)));
        for file in files {
            check_file(&file)?;
        }
        Ok(layout)
    }

    pub fn path(&self, folder: Folder) -> PathBuf {
        let (_, path) = self.folders.iter().find(|(f, _)| *f == folder).expect("every folder is in the layout");
        PathBuf::from(path)
    }

    /// A person's credential file must not be a reparse point either. Changes nothing.
    pub fn inspect_credential(&self, credential: &Path) -> Result<()> {
        check_file(&credential.to_string_lossy())
    }

    /// Create every missing folder with its security descriptor, check each, and give every folder its owner and
    /// protected DACL. `group_sid` is the sandbox group, which may execute the runner.
    pub fn ensure(&mut self, group_sid: &str) -> Result<()> {
        for (index, (folder, path)) in self.folders.clone().into_iter().enumerate() {
            let sddl = install::folder_sddl(folder, group_sid);
            if self.held.len() == index {
                with_descriptor(&sddl, |sd| {
                    let attributes = SECURITY_ATTRIBUTES {
                        nLength: size_of::<SECURITY_ATTRIBUTES>() as u32,
                        lpSecurityDescriptor: sd,
                        bInheritHandle: 0,
                    };
                    // Fails when anything appeared at `path` since `inspect`, which is then refused below or here.
                    check(
                        unsafe { CreateDirectoryW(wide(&path).as_ptr(), &attributes) },
                        &format!("CreateDirectoryW({path})"),
                    )
                })?;
                let handle = open_no_follow(&path, FOLDER_ACCESS, FILE_SHARE_READ | FILE_SHARE_WRITE)?
                    .ok_or_else(|| Error::msg(format!("{path} vanished after setup created it")))?;
                check_folder(&handle, &path)?;
                self.held.push((folder, handle));
            }
            let (_, handle) = &self.held[index];
            apply(handle, &path, &sddl)?;
        }
        Ok(())
    }
}
