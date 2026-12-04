//! The installed sandbox as the person sees it: the install record, the account's password, the network fence, the
//! volume-root grants and `status`. Read-only; the launcher and the component both run it as the person.

use std::fs;
use std::path::PathBuf;

use super::dpapi;
use super::firewall;
use super::profile;
use super::sid::{Sid, current_user};
use super::util::{Error, Result, program_files};
use super::volume;
use super::wfp;
use crate::install::{self, InstallRecord, Person};

/// `%ProgramFiles%\Tau\Sandbox`, through the known-folder API (charter D5). Nothing of the sandbox is written to
/// `%ProgramData%` any more; only `setup` reads a v1 record there, to convert and remove it (charter W6).
pub fn install_dir() -> Result<PathBuf> {
    Ok(PathBuf::from(install::install_dir(&program_files()?)))
}

/// The installed runner, which a launch starts as the sandbox account. Found by its protected location, never through a
/// path read from anywhere else (charter D6).
pub fn runner_path() -> Result<PathBuf> {
    Ok(PathBuf::from(install::runner_path(&program_files()?)))
}

/// Whether a v1 install's shared `TauSandbox` account is still there (this machine's own; a domain account of that name
/// is not it): the one sign of a v1 install a standard user
/// cannot fake (a folder under `%ProgramData%` anyone may create). Its `setup` converts it (`plan` answers `migrate`,
/// `status` says `legacyInstall`, which the app reads as `needs-repair`).
pub fn legacy_install() -> bool {
    Sid::lookup_local(install::LEGACY_ACCOUNT).ok().flatten().is_some()
}

/// The install record, `None` when there is none.
pub fn load_record() -> Result<Option<InstallRecord>> {
    let path = PathBuf::from(install::record_path(&program_files()?));
    match fs::read(&path) {
        Ok(bytes) => InstallRecord::parse(&bytes).map(Some).map_err(Error::msg),
        Err(err) if err.kind() == std::io::ErrorKind::NotFound => Ok(None),
        Err(err) => Err(err.into()),
    }
}

/// The running person's sandbox credential file, `state\accounts\<their SID>.bin`.
pub fn credential_path(person: &Sid) -> Result<PathBuf> {
    install::credential_path(&program_files()?, &person.to_sddl()).map(PathBuf::from).map_err(Error::msg)
}

/// The running person's entry in the record: their own sandbox account. `None` when the install does not serve them
/// (another person set it up, and this person has not run setup).
pub fn current_person(record: &InstallRecord) -> Result<Option<Person>> {
    Ok(record.person(&current_user()?.to_sddl()).cloned())
}

/// The running person's sandbox account password, decrypted, from their own credential file, which no other person may
/// read. The caller wipes it after use; it is never printed.
pub fn load_password() -> Result<Vec<u8>> {
    let blob = fs::read(credential_path(&current_user()?)?)?;
    dpapi::unprotect(&blob)
}

/// The network fence as it stands: Windows Firewall per current profile, the four firewall rules and the
/// WFP filters. Read-only; runs as the person.
pub struct Fence {
    /// Current profiles whose firewall is off.
    pub off_profiles: Vec<&'static str>,
    /// Why the rules or filters would not hold; empty when every one is present and enabled.
    pub problems: Vec<String>,
}

impl Fence {
    pub fn firewall_enabled(&self) -> bool {
        self.off_profiles.is_empty()
    }

    pub fn rules_present(&self) -> bool {
        self.problems.is_empty()
    }
}

pub fn fence(record: Option<&InstallRecord>) -> Result<Fence> {
    let state = firewall::state(record.map(|r| r.group_sid.as_str()))?;
    let mut problems = state.rule_problems;
    if let Some(record) = record {
        problems
            .extend(wfp::missing(&record.proxy_ports)?.into_iter().map(|name| format!("WFP filter {name} is missing")));
    }
    Ok(Fence { off_profiles: state.off_profiles, problems })
}

fn with_fence(mut value: serde_json::Value, record: Option<&InstallRecord>) -> serde_json::Value {
    let (enabled, present) = match fence(record) {
        Ok(fence) => {
            if !fence.firewall_enabled() {
                eprintln!("tau-windows-sandbox status: Windows Firewall is off for {}", fence.off_profiles.join(", "));
            }
            for problem in &fence.problems {
                eprintln!("tau-windows-sandbox status: {problem}");
            }
            (fence.firewall_enabled(), fence.rules_present())
        }
        Err(err) => {
            eprintln!("tau-windows-sandbox status: the network fence cannot be read: {err}");
            (false, false)
        }
    };
    value["firewallEnabled"] = enabled.into();
    value["rulesPresent"] = present.into();
    value
}

/// `%SystemDrive%\`, the volume root that must carry the volume capability's grant.
pub fn system_drive_root() -> String {
    let drive = std::env::var("SystemDrive").unwrap_or_else(|_| "C:".to_owned());
    format!("{}\\", drive.trim_end_matches('\\'))
}

/// Whether the record names the volume capability this build derives and every recorded root still carries
/// its grant, the system drive's among them.
pub fn volume_roots_granted(record: &InstallRecord) -> bool {
    let Ok(sid) = volume::capability_sid() else { return false };
    let system_root = system_drive_root();
    record.volume_capability_sid.as_deref().is_some_and(|recorded| recorded.eq_ignore_ascii_case(&sid.to_sddl()))
        && record.volume_roots.iter().any(|root| root.eq_ignore_ascii_case(&system_root))
        && record.volume_roots.iter().all(|root| volume::granted(root, &sid))
}

/// `status`: the install record with `installed`, `currentPerson`, `profilePresent`, `accountPresent`,
/// `volumeRootsGranted` and the network fence. `currentPerson` says whether the record lists the Windows user running
/// `status`; when it does, `account` and `accountSid` name their own sandbox account and `profilePresent` is that
/// account's. `legacyInstall`, with or without a record, says a v1 install is still there for `setup` to convert
/// (charter W6). The record's
/// `componentVersion`, `protocol` and `oldestSupportedLauncher` describe the installed component (absent for a
/// component from before the launcher protocol); `extra` adds what the calling binary knows of itself (the launcher's
/// `launcherProtocol`). `quick` stops after the record and the profile: a host asking only whether
/// setup has run (the services probe, at app start) must not wait on the firewall's COM API and the WFP engine, which a
/// launch checks for itself anyway.
pub fn status(quick: bool, extra: &serde_json::Map<String, serde_json::Value>) -> i32 {
    let mut value = match load_record() {
        Ok(Some(record)) => {
            let mut value = serde_json::to_value(&record).unwrap_or_default();
            value["installed"] = true.into();
            let person = current_person(&record).unwrap_or_else(|err| {
                eprintln!("tau-windows-sandbox status: the current user cannot be resolved: {err}");
                None
            });
            value["currentPerson"] = person.is_some().into();
            if let Some(person) = &person {
                value["account"] = person.account.clone().into();
                value["accountSid"] = person.account_sid.clone().into();
            }
            let account_sid = person.as_ref().and_then(|person| Sid::parse(&person.account_sid).ok());
            value["profilePresent"] = account_sid.as_ref().is_some_and(profile::present).into();
            if quick {
                value
            } else {
                // The current person's account, which `launch` resolves by name, must still be the recorded one: an
                // account removed or recreated under the same name leaves a profile behind, and `launch` refuses it
                // (run setup again). Absent from the record, the person has no account to be present.
                value["accountPresent"] = person
                    .as_ref()
                    .zip(account_sid.as_ref())
                    .is_some_and(|(person, recorded)| {
                        Sid::lookup(&person.account).ok().flatten().as_ref() == Some(recorded)
                    })
                    .into();
                value["volumeRootsGranted"] = volume_roots_granted(&record).into();
                with_fence(value, Some(&record))
            }
        }
        Ok(None) if quick => serde_json::json!({ "installed": false }),
        Ok(None) => with_fence(serde_json::json!({ "installed": false }), None),
        Err(err) => {
            eprintln!("tau-windows-sandbox status: {err}");
            let value = serde_json::json!({ "installed": false });
            if quick { value } else { with_fence(value, None) }
        }
    };
    value["legacyInstall"] = legacy_install().into();
    if let Some(object) = value.as_object_mut() {
        object.extend(extra.iter().map(|(name, field)| (name.clone(), field.clone())));
    }
    println!("{value}");
    0
}
