//! SPIKE ONLY. `acrun run --name <appcontainer> [--lpac] [--timeout <s>] [--cwd <dir>] --out <file> -- <exe> [args]`
//! starts <exe> in an AppContainer derived from the CALLER'S OWN token (no other account, no elevation, no
//! capability), on a private desktop, in a kill-on-close job, and prints one JSON line of facts read from the
//! child's own token. `acrun sid --name <appcontainer>` registers the profile and prints the package SID.
#![cfg(windows)]

use std::ffi::c_void;
use std::ptr::{null, null_mut};

use windows_sys::Win32::Foundation::{
    CloseHandle, GENERIC_WRITE, GetLastError, HANDLE, HANDLE_FLAG_INHERIT, INVALID_HANDLE_VALUE, LocalFree,
    SetHandleInformation, WAIT_TIMEOUT,
};
use windows_sys::Win32::Security::Authorization::{
    ConvertSidToStringSidW, ConvertStringSecurityDescriptorToSecurityDescriptorW, SDDL_REVISION_1,
};
use windows_sys::Win32::Security::Isolation::{CreateAppContainerProfile, DeriveAppContainerSidFromAppContainerName};
use windows_sys::Win32::Security::{
    GetSidSubAuthority, GetSidSubAuthorityCount, GetTokenInformation, PSECURITY_DESCRIPTOR, PSID,
    SECURITY_ATTRIBUTES, SECURITY_CAPABILITIES, TOKEN_GROUPS, TOKEN_MANDATORY_LABEL, TOKEN_QUERY, TOKEN_USER,
    TokenCapabilities, TokenIntegrityLevel, TokenIsAppContainer, TokenUser,
};
use windows_sys::Win32::Storage::FileSystem::{
    CREATE_ALWAYS, CreateFileW, FILE_ATTRIBUTE_NORMAL, FILE_SHARE_READ, FILE_SHARE_WRITE, OPEN_EXISTING,
};
use windows_sys::Win32::System::JobObjects::{
    AssignProcessToJobObject, CreateJobObjectW, JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE,
    JOBOBJECT_EXTENDED_LIMIT_INFORMATION, JobObjectExtendedLimitInformation, SetInformationJobObject,
    TerminateJobObject,
};
use windows_sys::Win32::System::StationsAndDesktops::{
    CloseDesktop, CreateDesktopW, GetProcessWindowStation, GetUserObjectInformationW, UOI_NAME,
};
use windows_sys::Win32::System::Threading::{
    CREATE_SUSPENDED, CREATE_UNICODE_ENVIRONMENT, CreateProcessW, DeleteProcThreadAttributeList,
    EXTENDED_STARTUPINFO_PRESENT, GetCurrentProcess, GetCurrentProcessId, GetExitCodeProcess,
    InitializeProcThreadAttributeList, LPPROC_THREAD_ATTRIBUTE_LIST, OpenProcessToken, PROCESS_INFORMATION,
    ResumeThread, STARTF_USESTDHANDLES, STARTUPINFOEXW, UpdateProcThreadAttribute, WaitForSingleObject,
};

const PROC_THREAD_ATTRIBUTE_HANDLE_LIST: usize = 0x0002_0002;
const PROC_THREAD_ATTRIBUTE_SECURITY_CAPABILITIES: usize = 0x0002_0009;
const PROC_THREAD_ATTRIBUTE_ALL_APPLICATION_PACKAGES_POLICY: usize = 0x0002_000F;
const PROCESS_CREATION_ALL_APPLICATION_PACKAGES_OPT_OUT: u32 = 1;
const GENERIC_ALL: u32 = 0x1000_0000;

fn wide(text: &str) -> Vec<u16> {
    text.encode_utf16().chain(std::iter::once(0)).collect()
}

fn fail(context: &str) -> ! {
    let code = unsafe { GetLastError() };
    eprintln!("acrun: {context} failed: {code} (0x{code:08x})");
    std::process::exit(3)
}

unsafe fn sid_text(sid: PSID) -> String {
    let mut text: *mut u16 = null_mut();
    if unsafe { ConvertSidToStringSidW(sid, &mut text) } == 0 {
        fail("ConvertSidToStringSidW");
    }
    let mut len = 0;
    while unsafe { *text.add(len) } != 0 {
        len += 1;
    }
    let out = String::from_utf16_lossy(unsafe { std::slice::from_raw_parts(text, len) });
    unsafe { LocalFree(text as *mut c_void) };
    out
}

/// Register the AppContainer in the caller's own profile, or derive its SID when it already exists.
fn package_sid(name: &str) -> PSID {
    let name_w = wide(name);
    let mut sid: PSID = null_mut();
    let hr = unsafe {
        CreateAppContainerProfile(name_w.as_ptr(), name_w.as_ptr(), name_w.as_ptr(), null(), 0, &mut sid)
    };
    if hr >= 0 {
        return sid;
    }
    // HRESULT_FROM_WIN32(ERROR_ALREADY_EXISTS)
    if hr as u32 != 0x8007_00B7 {
        eprintln!("acrun: CreateAppContainerProfile failed: 0x{:08x}", hr as u32);
        std::process::exit(3);
    }
    let hr = unsafe { DeriveAppContainerSidFromAppContainerName(name_w.as_ptr(), &mut sid) };
    if hr < 0 {
        eprintln!("acrun: DeriveAppContainerSidFromAppContainerName failed: 0x{:08x}", hr as u32);
        std::process::exit(3);
    }
    sid
}

fn token_buffer(token: HANDLE, class: i32) -> Vec<u64> {
    let mut needed = 0u32;
    unsafe { GetTokenInformation(token, class, null_mut(), 0, &mut needed) };
    let mut buffer = vec![0u64; (needed as usize).div_ceil(8).max(1)];
    if unsafe { GetTokenInformation(token, class, buffer.as_mut_ptr() as *mut c_void, needed, &mut needed) } == 0 {
        fail("GetTokenInformation");
    }
    buffer
}

fn own_user_sid() -> String {
    let mut token: HANDLE = null_mut();
    if unsafe { OpenProcessToken(GetCurrentProcess(), TOKEN_QUERY, &mut token) } == 0 {
        fail("OpenProcessToken(self)");
    }
    let buffer = token_buffer(token, TokenUser);
    let user = unsafe { &*(buffer.as_ptr() as *const TOKEN_USER) };
    let text = unsafe { sid_text(user.User.Sid) };
    unsafe { CloseHandle(token) };
    text
}

fn quote(argument: &str) -> String {
    if !argument.is_empty() && !argument.contains([' ', '\t', '"']) {
        return argument.to_owned();
    }
    let mut out = String::from("\"");
    let mut slashes = 0;
    for ch in argument.chars() {
        match ch {
            '\\' => slashes += 1,
            '"' => {
                out.push_str(&"\\".repeat(slashes * 2 + 1));
                out.push('"');
                slashes = 0;
                continue;
            }
            _ => {
                out.push_str(&"\\".repeat(slashes));
                slashes = 0;
            }
        }
        if ch != '\\' {
            out.push(ch);
        }
    }
    out.push_str(&"\\".repeat(slashes * 2));
    out.push('"');
    out
}

fn json_text(text: &str) -> String {
    let mut out = String::from("\"");
    for ch in text.chars() {
        match ch {
            '"' => out.push_str("\\\""),
            '\\' => out.push_str("\\\\"),
            c if (c as u32) < 0x20 => out.push_str(&format!("\\u{:04x}", c as u32)),
            c => out.push(c),
        }
    }
    out.push('"');
    out
}

fn main() {
    let args: Vec<String> = std::env::args().skip(1).collect();
    let mut name = None;
    let mut lpac = false;
    let mut timeout = 60u32;
    let mut cwd = None;
    let mut out_path = None;
    let mut command: Vec<String> = Vec::new();
    let mode = args.first().cloned().unwrap_or_default();
    let mut index = 1;
    while index < args.len() {
        match args[index].as_str() {
            "--name" => {
                index += 1;
                name = args.get(index).cloned();
            }
            "--lpac" => lpac = true,
            "--timeout" => {
                index += 1;
                timeout = args.get(index).and_then(|v| v.parse().ok()).unwrap_or(60);
            }
            "--cwd" => {
                index += 1;
                cwd = args.get(index).cloned();
            }
            "--out" => {
                index += 1;
                out_path = args.get(index).cloned();
            }
            "--" => {
                command = args[index + 1..].to_vec();
                break;
            }
            other => {
                eprintln!("acrun: unknown argument {other}");
                std::process::exit(2);
            }
        }
        index += 1;
    }
    let Some(name) = name else {
        eprintln!("acrun: --name is required");
        std::process::exit(2);
    };
    let package = package_sid(&name);
    let package_text = unsafe { sid_text(package) };
    if mode == "sid" {
        println!("{package_text}");
        return;
    }
    if mode != "run" || command.is_empty() {
        eprintln!("acrun: usage: acrun run --name <n> [--lpac] [--timeout s] [--cwd d] --out <file> -- <exe> [args]");
        std::process::exit(2);
    }
    let Some(out_path) = out_path else {
        eprintln!("acrun: --out is required");
        std::process::exit(2);
    };
    let user = own_user_sid();

    // A private desktop the person and the package may use, labelled Low so the AppContainer process can attach.
    let mut station = [0u16; 256];
    let mut needed = 0u32;
    if unsafe {
        GetUserObjectInformationW(
            GetProcessWindowStation() as HANDLE,
            UOI_NAME,
            station.as_mut_ptr() as *mut c_void,
            (station.len() * 2) as u32,
            &mut needed,
        )
    } == 0
    {
        fail("GetUserObjectInformationW(window station)");
    }
    let station_len = station.iter().position(|&c| c == 0).unwrap_or(0);
    let station_name = String::from_utf16_lossy(&station[..station_len]);
    let desktop_name = format!("acrun-{}", unsafe { GetCurrentProcessId() });
    let sddl = wide(&format!("D:(A;;GA;;;{user})(A;;GA;;;{package_text})S:(ML;;NW;;;LW)"));
    let mut descriptor: PSECURITY_DESCRIPTOR = null_mut();
    if unsafe {
        ConvertStringSecurityDescriptorToSecurityDescriptorW(sddl.as_ptr(), SDDL_REVISION_1, &mut descriptor, null_mut())
    } == 0
    {
        fail("ConvertStringSecurityDescriptorToSecurityDescriptorW");
    }
    let desktop_attributes = SECURITY_ATTRIBUTES {
        nLength: size_of::<SECURITY_ATTRIBUTES>() as u32,
        lpSecurityDescriptor: descriptor,
        bInheritHandle: 0,
    };
    let desktop_w = wide(&desktop_name);
    let desktop = unsafe { CreateDesktopW(desktop_w.as_ptr(), null(), null(), 0, GENERIC_ALL, &desktop_attributes) };
    if desktop.is_null() {
        fail("CreateDesktopW");
    }
    let mut desktop_path = wide(&format!("{station_name}\\{desktop_name}"));

    // Stdio: NUL in, one file out (opened by the person, handed over by handle).
    let inheritable = SECURITY_ATTRIBUTES {
        nLength: size_of::<SECURITY_ATTRIBUTES>() as u32,
        lpSecurityDescriptor: null_mut(),
        bInheritHandle: 1,
    };
    let nul = unsafe {
        CreateFileW(
            wide("NUL").as_ptr(),
            0x8000_0000,
            FILE_SHARE_READ | FILE_SHARE_WRITE,
            &inheritable,
            OPEN_EXISTING,
            0,
            null_mut(),
        )
    };
    if nul == INVALID_HANDLE_VALUE {
        fail("CreateFileW(NUL)");
    }
    let out = unsafe {
        CreateFileW(
            wide(&out_path).as_ptr(),
            GENERIC_WRITE,
            FILE_SHARE_READ,
            &inheritable,
            CREATE_ALWAYS,
            FILE_ATTRIBUTE_NORMAL,
            null_mut(),
        )
    };
    if out == INVALID_HANDLE_VALUE {
        fail("CreateFileW(out)");
    }
    unsafe { SetHandleInformation(nul, HANDLE_FLAG_INHERIT, HANDLE_FLAG_INHERIT) };
    unsafe { SetHandleInformation(out, HANDLE_FLAG_INHERIT, HANDLE_FLAG_INHERIT) };
    let handles = [nul, out];

    let job = unsafe { CreateJobObjectW(null(), null()) };
    if job.is_null() {
        fail("CreateJobObjectW");
    }
    let mut limits: JOBOBJECT_EXTENDED_LIMIT_INFORMATION = unsafe { std::mem::zeroed() };
    limits.BasicLimitInformation.LimitFlags = JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE;
    if unsafe {
        SetInformationJobObject(
            job,
            JobObjectExtendedLimitInformation,
            &limits as *const _ as *const c_void,
            size_of::<JOBOBJECT_EXTENDED_LIMIT_INFORMATION>() as u32,
        )
    } == 0
    {
        fail("SetInformationJobObject");
    }

    let capabilities = SECURITY_CAPABILITIES {
        AppContainerSid: package,
        Capabilities: null_mut(),
        CapabilityCount: 0,
        Reserved: 0,
    };
    let policy: u32 = PROCESS_CREATION_ALL_APPLICATION_PACKAGES_OPT_OUT;
    let count = if lpac { 3 } else { 2 };
    let mut size = 0usize;
    unsafe { InitializeProcThreadAttributeList(null_mut(), count, 0, &mut size) };
    let mut list_buffer = vec![0u64; size.div_ceil(8)];
    let list = list_buffer.as_mut_ptr() as LPPROC_THREAD_ATTRIBUTE_LIST;
    if unsafe { InitializeProcThreadAttributeList(list, count, 0, &mut size) } == 0 {
        fail("InitializeProcThreadAttributeList");
    }
    let mut set = |attribute: usize, value: *const c_void, len: usize, what: &str| {
        if unsafe { UpdateProcThreadAttribute(list, 0, attribute, value, len, null_mut(), null()) } == 0 {
            fail(what);
        }
    };
    set(
        PROC_THREAD_ATTRIBUTE_SECURITY_CAPABILITIES,
        &capabilities as *const _ as *const c_void,
        size_of::<SECURITY_CAPABILITIES>(),
        "UpdateProcThreadAttribute(SECURITY_CAPABILITIES)",
    );
    set(
        PROC_THREAD_ATTRIBUTE_HANDLE_LIST,
        handles.as_ptr() as *const c_void,
        size_of_val(&handles),
        "UpdateProcThreadAttribute(HANDLE_LIST)",
    );
    if lpac {
        set(
            PROC_THREAD_ATTRIBUTE_ALL_APPLICATION_PACKAGES_POLICY,
            &policy as *const _ as *const c_void,
            size_of::<u32>(),
            "UpdateProcThreadAttribute(ALL_APPLICATION_PACKAGES_POLICY)",
        );
    }

    let mut startup: STARTUPINFOEXW = unsafe { std::mem::zeroed() };
    startup.StartupInfo.cb = size_of::<STARTUPINFOEXW>() as u32;
    startup.StartupInfo.lpDesktop = desktop_path.as_mut_ptr();
    startup.StartupInfo.dwFlags = STARTF_USESTDHANDLES;
    startup.StartupInfo.hStdInput = nul;
    startup.StartupInfo.hStdOutput = out;
    startup.StartupInfo.hStdError = out;
    startup.lpAttributeList = list;

    let mut command_line = wide(&command.iter().map(|a| quote(a)).collect::<Vec<_>>().join(" "));
    let cwd_w = cwd.as_deref().map(wide);
    let mut info: PROCESS_INFORMATION = unsafe { std::mem::zeroed() };
    let ok = unsafe {
        CreateProcessW(
            null(),
            command_line.as_mut_ptr(),
            null(),
            null(),
            1,
            EXTENDED_STARTUPINFO_PRESENT | CREATE_SUSPENDED | CREATE_UNICODE_ENVIRONMENT,
            null(),
            cwd_w.as_ref().map_or(null(), |w| w.as_ptr()),
            &startup.StartupInfo,
            &mut info,
        )
    };
    if ok == 0 {
        let code = unsafe { GetLastError() };
        println!(
            "{{\"started\":false,\"error\":{code},\"package\":{},\"lpac\":{lpac}}}",
            json_text(&package_text)
        );
        std::process::exit(4);
    }
    let assigned = unsafe { AssignProcessToJobObject(job, info.hProcess) } != 0;
    let assign_error = if assigned { 0 } else { unsafe { GetLastError() } };

    // Facts from the token Windows actually gave the child.
    let mut token: HANDLE = null_mut();
    if unsafe { OpenProcessToken(info.hProcess, TOKEN_QUERY, &mut token) } == 0 {
        fail("OpenProcessToken(child)");
    }
    let is_container = token_buffer(token, TokenIsAppContainer)[0] as u32 != 0;
    let label_buffer = token_buffer(token, TokenIntegrityLevel);
    let label = unsafe { &*(label_buffer.as_ptr() as *const TOKEN_MANDATORY_LABEL) };
    let integrity = unsafe {
        let count = *GetSidSubAuthorityCount(label.Label.Sid);
        *GetSidSubAuthority(label.Label.Sid, (count - 1) as u32)
    };
    let caps_buffer = token_buffer(token, TokenCapabilities);
    let caps = unsafe { &*(caps_buffer.as_ptr() as *const TOKEN_GROUPS) }.GroupCount;
    let user_buffer = token_buffer(token, TokenUser);
    let child_user = unsafe { sid_text((&*(user_buffer.as_ptr() as *const TOKEN_USER)).User.Sid) };
    unsafe { CloseHandle(token) };

    unsafe { ResumeThread(info.hThread) };
    let waited = unsafe { WaitForSingleObject(info.hProcess, timeout.saturating_mul(1000)) };
    let timed_out = waited == WAIT_TIMEOUT;
    // Whatever the child left running dies here: the job is the tree boundary.
    unsafe { TerminateJobObject(job, 137) };
    unsafe { WaitForSingleObject(info.hProcess, 10_000) };
    let mut exit = 0u32;
    unsafe { GetExitCodeProcess(info.hProcess, &mut exit) };
    println!(
        "{{\"started\":true,\"exit\":{exit},\"timedOut\":{timed_out},\"package\":{},\"lpac\":{lpac},\"user\":{},\"sameUser\":{},\"appContainer\":{is_container},\"integrityRid\":{integrity},\"capabilities\":{caps},\"jobAssigned\":{assigned},\"jobAssignError\":{assign_error},\"childPid\":{}}}",
        json_text(&package_text),
        json_text(&child_user),
        child_user == user,
        info.dwProcessId
    );
    unsafe {
        DeleteProcThreadAttributeList(list);
        CloseHandle(info.hThread);
        CloseHandle(info.hProcess);
        CloseHandle(job);
        CloseHandle(nul);
        CloseHandle(out);
        CloseDesktop(desktop);
        LocalFree(descriptor as *mut c_void);
    }
}
