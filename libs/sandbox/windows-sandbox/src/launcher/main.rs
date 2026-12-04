//! `tau-windows-sandbox`: the launcher, the half of Tau's Windows sandbox that ships in the app and may change with
//! every update (charter D4). It runs as the person: `status`, `launch`, `restore`, `auto-inherit` and `version`. It
//! starts the installed component's runner as the sandbox account and joins it by the launcher protocol, never by
//! comparing bytes. `setup`, `revoke` and `plan` belong to the component; the launcher hands them to the
//! `tau-sandbox-component.exe` beside it, so callers that still name the launcher keep working.
//!
//! See README.md for the model, the subcommands, the install record and the framed launch protocol.

// The portable modules exist for the Windows subcommands; on other hosts only their tests use them.
#![cfg_attr(not(windows), allow(dead_code))]

mod journal;
mod overlap;
mod stamp;
mod tree;
#[cfg(windows)]
mod win;

// The shared modules, under the names the launcher's own modules use (`crate::frame`, ...).
#[allow(unused_imports)]
use tau_windows_sandbox::{appcontainer, cli, cmdline, frame, install, paths, protocol, spec};

use cli::Command;

/// The component executable the launcher hands `setup`, `revoke` and `plan` to, beside the launcher.
const COMPONENT_FILE: &str = "tau-sandbox-component.exe";

fn main() {
    let args: Vec<String> = std::env::args().skip(1).collect();
    let command = match cli::parse(&args) {
        Ok(command) => command,
        Err(message) => {
            eprintln!("tau-windows-sandbox: {message}");
            std::process::exit(2);
        }
    };
    #[cfg(windows)]
    if let Err(err) = win::util::ensure_system_environment() {
        eprintln!("tau-windows-sandbox: the system environment cannot be completed: {err}");
    }
    std::process::exit(dispatch(command, &args));
}

/// What the launcher says of itself: `status` adds it, and `version` prints it.
fn identity() -> serde_json::Map<String, serde_json::Value> {
    let mut identity = serde_json::Map::new();
    identity.insert("launcherProtocol".to_owned(), stamp::launcher_protocol().into());
    identity
}

/// Run the component beside this launcher with the same arguments, its stdio inherited, and answer its exit code.
fn delegate(args: &[String]) -> i32 {
    let component = match std::env::current_exe() {
        Ok(path) => path.with_file_name(COMPONENT_FILE),
        Err(err) => {
            eprintln!("tau-windows-sandbox: this executable's own path is unknown: {err}");
            return 1;
        }
    };
    match std::process::Command::new(&component).args(args).status() {
        Ok(status) => status.code().unwrap_or(1),
        Err(err) => {
            eprintln!("tau-windows-sandbox: {} could not be started: {err}", component.display());
            1
        }
    }
}

#[cfg(windows)]
fn dispatch(command: Command, args: &[String]) -> i32 {
    match command {
        Command::Status { quick } => win::record::status(quick, &identity()),
        Command::Setup { .. } | Command::Revoke { .. } | Command::Plan { .. } => delegate(args),
        Command::Launch => win::launch::run(),
        Command::Runner { .. } => {
            eprintln!("tau-windows-sandbox: the runner is the component's ({COMPONENT_FILE})");
            2
        }
        Command::Restore { journal } => win::restore::run(&journal),
        Command::AutoInherit { path } => win::store::run(&path),
        Command::Version => {
            println!("{}", serde_json::Value::Object(identity()));
            0
        }
    }
}

#[cfg(not(windows))]
fn dispatch(command: Command, _args: &[String]) -> i32 {
    match command {
        Command::Status { .. } => {
            let mut value = identity();
            value.insert("installed".to_owned(), false.into());
            println!("{}", serde_json::Value::Object(value));
            0
        }
        Command::Version => {
            println!("{}", serde_json::Value::Object(identity()));
            0
        }
        _ => {
            eprintln!("tau-windows-sandbox: this command runs only on Windows");
            2
        }
    }
}
