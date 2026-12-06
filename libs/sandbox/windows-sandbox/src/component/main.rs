//! `tau-sandbox-component`: the machine half of Tau's Windows sandbox (charter D4), installed once per machine by an
//! elevated `setup` and changed only when privileged behaviour must change. It holds the runner the launcher starts
//! as the sandbox account, `setup` and `revoke` (elevated), `plan` and `status`. It serves every launcher whose
//! protocol lies in `OLDEST_SUPPORTED_LAUNCHER..=PROTOCOL`; its version is `COMPONENT_VERSION` (`version.rs`), and
//! CI fails when its source changes without a version bump (C02, `component-versions.json`). It is built
//! reproducibly (`/Brepro`, path remapping; `libs/sandbox/scripts/build-windows-sandbox.mts`).
//!
//! See README.md for the model, the subcommands, the install record and the framed launch protocol.

// The portable modules exist for the Windows subcommands; on other hosts only their tests use them.
#![cfg_attr(not(windows), allow(dead_code))]

mod version;
#[cfg(windows)]
mod win;

// The shared modules, under the names the component's own modules use (`crate::frame`, ...).
#[allow(unused_imports)]
use tau_windows_sandbox::{appcontainer, cli, cmdline, frame, install, paths, protocol, spec};

use cli::Command;

/// What the component says of itself: `version` prints it.
fn identity() -> serde_json::Value {
    serde_json::json!({
        "componentVersion": version::COMPONENT_VERSION,
        "protocol": protocol::PROTOCOL,
        "oldestSupportedLauncher": protocol::OLDEST_SUPPORTED_LAUNCHER,
    })
}

fn main() {
    let args: Vec<String> = std::env::args().skip(1).collect();
    let command = match cli::parse(&args) {
        Ok(command) => command,
        Err(message) => {
            eprintln!("tau-sandbox-component: {message}");
            std::process::exit(2);
        }
    };
    #[cfg(windows)]
    if let Err(err) = win::util::ensure_system_environment() {
        eprintln!("tau-sandbox-component: the system environment cannot be completed: {err}");
    }
    std::process::exit(dispatch(command));
}

#[cfg(windows)]
fn dispatch(command: Command) -> i32 {
    match command {
        Command::Status { quick } => win::record::status(quick, &serde_json::Map::new()),
        Command::Setup { for_user, proxy_ports } => {
            match win::setup::setup(&win::setup::SetupOptions { for_user, proxy_ports }) {
                Ok(win::setup::SetupOutcome { record, migrated }) => {
                    // `setup` does not turn Windows Firewall on (machine policy); it says when it is off,
                    // since `launch` refuses until it is on.
                    let mut value = serde_json::to_value(&record).unwrap_or_default();
                    // A v1 install it converted (charter W6): what of it went, and a folder it had to leave.
                    if let Some(migrated) = migrated {
                        value["migrated"] = migrated;
                    }
                    match win::record::fence(Some(&record)) {
                        Ok(fence) => {
                            value["firewallEnabled"] = fence.firewall_enabled().into();
                            value["rulesPresent"] = fence.rules_present().into();
                            if !fence.firewall_enabled() {
                                let message = install::firewall_off_message(&fence.off_profiles);
                                eprintln!("tau-sandbox-component setup: {message}");
                                value["warning"] = message.into();
                            }
                        }
                        Err(err) => eprintln!("tau-sandbox-component setup: the network fence cannot be read: {err}"),
                    }
                    println!("{value}");
                    0
                }
                Err(err) => {
                    eprintln!("tau-sandbox-component setup: {err}");
                    1
                }
            }
        }
        Command::Revoke { for_user } => match win::setup::revoke(for_user.as_deref()) {
            Ok(remaining) => {
                // What is left: `{"installed":false}` once the component is gone, else the persons it still serves.
                let answer = match remaining {
                    Some(record) => serde_json::json!({ "installed": true, "persons": record.persons }),
                    None => serde_json::json!({ "installed": false }),
                };
                println!("{answer}");
                0
            }
            Err(err) => {
                eprintln!("tau-sandbox-component revoke: {err}");
                1
            }
        },
        Command::Plan { for_user } => {
            println!("{}", win::setup::plan(&for_user).as_str());
            0
        }
        Command::Runner { pipe_in, pipe_out, launcher_pid, launcher_protocol } => {
            win::runner::run(&win::runner::RunnerArgs { pipe_in, pipe_out, launcher_pid, launcher_protocol })
        }
        Command::Version => {
            println!("{}", identity());
            0
        }
        Command::Launch | Command::Restore { .. } | Command::AutoInherit { .. } => {
            eprintln!(
                "tau-sandbox-component: launch, restore and auto-inherit are the launcher's (tau-sandbox-launcher.exe)"
            );
            2
        }
    }
}

#[cfg(not(windows))]
fn dispatch(command: Command) -> i32 {
    match command {
        Command::Status { .. } => {
            println!("{{\"installed\":false}}");
            0
        }
        Command::Version => {
            println!("{}", identity());
            0
        }
        _ => {
            eprintln!("tau-sandbox-component: this command runs only on Windows");
            2
        }
    }
}
