//! `setup`, `revoke` and `plan`: the component's privileged half (`setup` and `revoke` run elevated).

use std::fs;
use std::io::Write;
use std::path::{Path, PathBuf};

use windows_sys::Win32::Foundation::GENERIC_WRITE;
use windows_sys::Win32::Security::Authorization::{
    ConvertStringSecurityDescriptorToSecurityDescriptorW, SDDL_REVISION_1,
};
use windows_sys::Win32::Security::{CheckTokenMembership, PSECURITY_DESCRIPTOR, SECURITY_ATTRIBUTES};
use windows_sys::Win32::Storage::FileSystem::{CREATE_NEW, CreateFileW, FILE_ATTRIBUTE_NORMAL};

use super::account;
use super::dpapi;
use super::firewall;
use super::layout::Layout;
use super::pipe::HandleIo;
use super::profile;
use super::record::{install_dir, load_record, system_drive_root};
use super::sid::{ADMINISTRATORS, Sid};
use super::util::{Error, Local, Owned, Result, check, program_files, random_bytes, wide, wipe};
use super::volume;
use super::wfp;
use crate::install::{
    self, ACCOUNT, FIREWALL_RULES, Folder, GROUP, InstallRecord, Plan, RECORD_FILE, RECORD_VERSION, RUNNER_FILE,
    VENDOR_DIR, credential_sddl, password_from, plan_for,
};
use crate::protocol::{OLDEST_SUPPORTED_LAUNCHER, PROTOCOL};
use crate::version::COMPONENT_VERSION;

fn is_elevated_admin() -> Result<bool> {
    let admins = Sid::parse(ADMINISTRATORS)?;
    let mut member = 0;
    check(
        unsafe { CheckTokenMembership(std::ptr::null_mut(), admins.as_psid(), &mut member) },
        "CheckTokenMembership",
    )?;
    Ok(member != 0)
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

/// Create `path` afresh with `sddl` as its DACL from the first instant, then write `bytes`.
fn write_new_protected(path: &Path, sddl: &str, bytes: &[u8]) -> Result<()> {
    remove_if_present(path)?;
    with_descriptor(sddl, |sd| {
        let attributes = SECURITY_ATTRIBUTES {
            nLength: size_of::<SECURITY_ATTRIBUTES>() as u32,
            lpSecurityDescriptor: sd,
            bInheritHandle: 0,
        };
        let path_w = wide(&path.to_string_lossy());
        let handle = Owned::new(
            unsafe {
                CreateFileW(
                    path_w.as_ptr(),
                    GENERIC_WRITE,
                    0,
                    &attributes,
                    CREATE_NEW,
                    FILE_ATTRIBUTE_NORMAL,
                    std::ptr::null_mut(),
                )
            },
            "CreateFileW(credential)",
        )?;
        let mut io = HandleIo(handle.raw());
        io.write_all(bytes)?;
        Ok(())
    })
}

/// Put this component in place as the runner, `<install>\tau-sandbox-component.exe`, by rename: the new copy is written
/// beside it first, and a runner still running a live launch is moved aside rather than overwritten. Both inherit the
/// install folder's DACL. Nothing happens when `setup` runs from the installed runner itself.
fn install_runner(install: &Path) -> Result<PathBuf> {
    let runner = install.join(RUNNER_FILE);
    let current = std::env::current_exe()?;
    if fs::canonicalize(&current).ok().is_some_and(|current| fs::canonicalize(&runner).is_ok_and(|r| r == current)) {
        return Ok(runner);
    }
    // Runners moved aside by an earlier setup, once nothing runs them any more.
    for entry in fs::read_dir(install)?.flatten() {
        if entry.file_name().to_string_lossy().starts_with(&format!("{RUNNER_FILE}.old-")) {
            let _ = fs::remove_file(entry.path());
        }
    }
    let staged = install.join(format!("{RUNNER_FILE}.new"));
    remove_if_present(&staged)?;
    fs::copy(&current, &staged)?;
    let [a, b] = crate::win::util::random_u32s::<2>()?;
    let retired = install.join(format!("{RUNNER_FILE}.old-{a:08x}{b:08x}"));
    match fs::rename(&runner, &retired) {
        Ok(()) => {}
        Err(err) if err.kind() == std::io::ErrorKind::NotFound => {}
        Err(err) => return Err(err.into()),
    }
    fs::rename(&staged, &runner)?;
    let _ = fs::remove_file(&retired);
    Ok(runner)
}

fn remove_if_present(path: &Path) -> Result<()> {
    match fs::remove_file(path) {
        Ok(()) => Ok(()),
        Err(err) if err.kind() == std::io::ErrorKind::NotFound => Ok(()),
        Err(err) => Err(err.into()),
    }
}

pub struct SetupOptions {
    pub for_user: String,
    pub proxy_ports: Vec<u16>,
}

pub fn setup(options: &SetupOptions) -> Result<InstallRecord> {
    if !is_elevated_admin()? {
        return Err(Error::msg("setup must run elevated (as Administrator)"));
    }
    let for_user = Sid::parse(&options.for_user)?;
    let for_user_sddl = for_user.to_sddl();
    // Before anything changes: every folder of the protected layout that exists is a real folder owned by
    // Administrators or SYSTEM, and stays open until setup ends (charter D5, I4; `layout.rs`).
    let program_files = program_files()?;
    let mut layout = Layout::inspect(&program_files)?;
    let credential = PathBuf::from(install::credential_path(&program_files, &for_user_sddl).map_err(Error::msg)?);
    layout.inspect_credential(&credential)?;
    // A component is never downgraded (I7): an older payload leaves a newer install as it is.
    if let Some(installed) = load_record().ok().flatten().and_then(|record| record.component_version)
        && installed > COMPONENT_VERSION
    {
        return Err(Error::msg(format!(
            "component {installed} is installed, newer than this component {COMPONENT_VERSION}; refusing to downgrade it"
        )));
    }

    account::ensure_group(GROUP)?;
    let mut random = random_bytes(32)?;
    let mut password = password_from(&random).into_bytes();
    wipe(&mut random);
    let created = account::ensure_user(ACCOUNT, std::str::from_utf8(&password).unwrap_or_default());
    let protected = created.and_then(|()| dpapi::protect(&password));
    wipe(&mut password);
    let protected = protected?;
    account::add_member(GROUP, ACCOUNT)?;
    if account::is_administrator(ACCOUNT)? {
        account::delete_user(ACCOUNT)?;
        return Err(Error::msg("the sandbox account is a member of Administrators; it was removed, refusing"));
    }
    account::hide_from_sign_in(ACCOUNT)?;
    let account_sid = Sid::lookup(ACCOUNT)?.ok_or_else(|| Error::msg("the sandbox account has no SID"))?;
    let group_sid = Sid::lookup(GROUP)?.ok_or_else(|| Error::msg("the sandbox group has no SID"))?;
    // The account's own profile, so its HKCU is its own hive and not `HKU\.DEFAULT` (`profile.rs`).
    profile::ensure(&account_sid, ACCOUNT)?;

    layout.ensure(&group_sid.to_sddl())?;
    let runner = install_runner(&layout.path(Folder::Install))?;
    write_new_protected(&credential, &credential_sddl(&for_user_sddl), &protected)?;

    // The volume capability's root grants (`volume.rs`). The system drive must take it; another fixed volume
    // that refuses (locked, or not NTFS) is reported and left out.
    let volume_sid = volume::capability_sid()?;
    let system_root = system_drive_root();
    let mut volume_roots = Vec::new();
    for root in volume::fixed_roots() {
        match volume::grant(&root, &volume_sid) {
            Ok(()) => volume_roots.push(root),
            Err(err) if !root.eq_ignore_ascii_case(&system_root) => {
                eprintln!("tau-windows-sandbox setup: {root} not granted to the volume capability: {err}");
            }
            Err(err) => return Err(err),
        }
    }

    let rules = firewall::ensure_rules(&account_sid.to_sddl(), &options.proxy_ports)?;
    let filters = wfp::install(&account_sid.to_sddl(), &options.proxy_ports)?;

    let record = InstallRecord {
        version: RECORD_VERSION,
        account: ACCOUNT.to_owned(),
        account_sid: account_sid.to_sddl(),
        group: GROUP.to_owned(),
        group_sid: group_sid.to_sddl(),
        proxy_ports: options.proxy_ports.clone(),
        firewall_rules: rules,
        wfp_filters: filters,
        for_user: for_user_sddl,
        runner: runner.to_string_lossy().into_owned(),
        volume_capability_sid: Some(volume_sid.to_sddl()),
        volume_roots,
        component_version: Some(COMPONENT_VERSION),
        protocol: Some(PROTOCOL),
        oldest_supported_launcher: Some(OLDEST_SUPPORTED_LAUNCHER),
    };
    let bytes = serde_json::to_vec_pretty(&record).map_err(|err| Error::msg(err.to_string()))?;
    let state = layout.path(Folder::State);
    let record_path = state.join(RECORD_FILE);
    let staged = state.join(format!("{RECORD_FILE}.tmp"));
    fs::write(&staged, &bytes)?;
    fs::rename(&staged, &record_path)?;
    Ok(record)
}

pub fn revoke() -> Result<()> {
    if !is_elevated_admin()? {
        return Err(Error::msg("revoke must run elevated (as Administrator)"));
    }
    let mut errors = Vec::new();
    let mut note = |result: Result<()>| {
        if let Err(err) = result {
            errors.push(err.to_string());
        }
    };
    let record = load_record().ok().flatten();
    // The volume capability's grants: every recorded root, and every fixed root now, in case a record was lost.
    if let Ok(volume_sid) = volume::capability_sid() {
        let mut roots = record.as_ref().map(|r| r.volume_roots.clone()).unwrap_or_default();
        for root in volume::fixed_roots() {
            if !roots.iter().any(|known| known.eq_ignore_ascii_case(&root)) {
                roots.push(root);
            }
        }
        for root in roots {
            note(volume::revoke(&root, &volume_sid));
        }
    }
    let recorded = record.map(|r| r.firewall_rules).unwrap_or_default();
    let mut names: Vec<&str> = FIREWALL_RULES.to_vec();
    for name in &recorded {
        if name.starts_with("tau_sandbox_") && !names.contains(&name.as_str()) {
            names.push(name);
        }
    }
    note(firewall::remove_rules(&names));
    note(wfp::remove());
    match Sid::lookup(ACCOUNT) {
        Ok(Some(sid)) => note(profile::remove(&sid)),
        Ok(None) => {}
        Err(err) => note(Err(err)),
    }
    note(account::delete_user(ACCOUNT));
    note(account::delete_group(GROUP));
    note(account::unhide(ACCOUNT));
    // The install folder and everything in it, then `Tau` if nothing else is left in it. A junction or symbolic link
    // there is removed itself; what it names is never followed.
    if let Ok(dir) = install_dir() {
        match fs::remove_dir_all(&dir) {
            Ok(()) => {}
            Err(err) if err.kind() == std::io::ErrorKind::NotFound => {}
            Err(err) => errors.push(format!("remove {}: {err}", dir.display())),
        }
        if let Some(vendor) = dir.parent().filter(|parent| parent.ends_with(VENDOR_DIR)) {
            let _ = fs::remove_dir(vendor);
        }
    }
    if errors.is_empty() { Ok(()) } else { Err(Error::msg(errors.join("; "))) }
}

/// `plan --for-user <SID>`: what this component, as a payload, would do to the installed sandbox for that person.
/// Runs unelevated; reads the install record only.
pub fn plan(for_user: &str) -> Plan {
    let record = match load_record() {
        Ok(record) => record,
        Err(err) => {
            eprintln!("tau-windows-sandbox plan: the install record is unreadable: {err}");
            None
        }
    };
    plan_for(record.as_ref(), for_user, COMPONENT_VERSION)
}
