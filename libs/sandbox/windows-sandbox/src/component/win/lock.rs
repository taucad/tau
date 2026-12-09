//! One `setup` or `revoke` at a time on a machine.
//!
//! Both read the install record, change the machine, and write the record back from what they read. Two at once (two
//! people's installers approved together) could each write a record without the other's person. So each holds the
//! machine's setup lock, a named mutex, from before it reads the record until it has written it. A process that dies
//! abandons the lock and the next waiter takes it; what it left half done, the next `setup` repairs.
//!
//! The name is in the global namespace, where any user can create an object. Only a mutex owned by Administrators or
//! SYSTEM is taken as the lock: one a standard user created first (to hold every setup off) is refused by name, and no
//! setup or revoke changes anything.

use std::time::Duration;

use windows_sys::Win32::Foundation::{WAIT_ABANDONED, WAIT_OBJECT_0};
use windows_sys::Win32::Security::Authorization::{GetSecurityInfo, SE_KERNEL_OBJECT};
use windows_sys::Win32::Security::{OWNER_SECURITY_INFORMATION, PSECURITY_DESCRIPTOR, PSID, SECURITY_ATTRIBUTES};
use windows_sys::Win32::System::Threading::{CreateMutexW, ReleaseMutex, WaitForSingleObject};

use super::setup::with_descriptor;
use super::sid::Sid;
use super::util::{Error, Local, Owned, Result, check_status, wide};
use crate::install::is_trusted_owner;

const NAME: &str = "Global\\tau.sandbox.setup";
/// Owned by Administrators; only SYSTEM and Administrators may open it.
const SDDL: &str = "O:BAD:P(A;;GA;;;SY)(A;;GA;;;BA)";
/// Longer than a setup takes (a profile and an account, firewall rules, filters and the volume roots).
const WAIT: Duration = Duration::from_secs(600);

/// The machine's setup lock, held until dropped, on the thread that took it.
pub struct SetupLock {
    handle: Owned,
}

impl Drop for SetupLock {
    fn drop(&mut self) {
        unsafe { ReleaseMutex(self.handle.raw()) };
    }
}

fn owner_of(handle: &Owned) -> Result<String> {
    let mut owner: PSID = std::ptr::null_mut();
    let mut sd: PSECURITY_DESCRIPTOR = std::ptr::null_mut();
    check_status(
        unsafe {
            GetSecurityInfo(
                handle.raw(),
                SE_KERNEL_OBJECT,
                OWNER_SECURITY_INFORMATION,
                &mut owner,
                std::ptr::null_mut(),
                std::ptr::null_mut(),
                std::ptr::null_mut(),
                &mut sd,
            )
        },
        "GetSecurityInfo(setup lock)",
    )?;
    let _sd = Local(sd);
    if owner.is_null() {
        return Ok(String::from("(none)"));
    }
    Ok(unsafe { Sid::copy_from(owner) }?.to_sddl())
}

/// Take the machine's setup lock, waiting up to ten minutes for another `setup` or `revoke` to finish.
pub fn acquire() -> Result<SetupLock> {
    let name = wide(NAME);
    let handle = with_descriptor(SDDL, |sd| {
        let attributes = SECURITY_ATTRIBUTES {
            nLength: size_of::<SECURITY_ATTRIBUTES>() as u32,
            lpSecurityDescriptor: sd,
            bInheritHandle: 0,
        };
        Owned::new(unsafe { CreateMutexW(&attributes, 0, name.as_ptr()) }, "CreateMutexW(setup lock)")
    })?;
    let owner = owner_of(&handle)?;
    if !is_trusted_owner(&owner) {
        return Err(Error::msg(format!(
            "the sandbox's setup lock {NAME} is owned by {owner}, not by Administrators or SYSTEM; nothing was changed"
        )));
    }
    match unsafe { WaitForSingleObject(handle.raw(), WAIT.as_millis() as u32) } {
        WAIT_OBJECT_0 | WAIT_ABANDONED => Ok(SetupLock { handle }),
        _ => Err(Error::msg(format!(
            "another setup or revoke of the sandbox ran for over {} minutes; nothing was changed",
            WAIT.as_secs() / 60
        ))),
    }
}
