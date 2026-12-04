//! Command-line parsing for both executables (README "Subcommands"). The launcher serves `status`, `launch`, `restore`,
//! `auto-inherit` and `version`, and hands `setup`, `revoke` and `plan` to the component beside it; the component
//! serves `status`, `setup`, `revoke`, `plan`, `runner` and `version`.

use crate::install::{PROXY_PORTS, parse_ports};

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Command {
    /// `quick`: the install record and the account's profile only, without the network fence or the volume roots.
    Status {
        quick: bool,
    },
    Setup {
        for_user: String,
        proxy_ports: Vec<u16>,
    },
    /// With `for_user`, remove that person's sandbox account and credential, and the whole component with the last
    /// person (charter D13); without it, remove every person and the component.
    Revoke {
        for_user: Option<String>,
    },
    /// What a component payload would do for this person (`current`, `provision`, `upgrade`, `migrate`).
    Plan {
        for_user: String,
    },
    Launch,
    Runner {
        pipe_in: String,
        pipe_out: String,
        launcher_pid: u32,
        /// The protocol of the launcher that started this runner; the runner refuses one outside its range.
        launcher_protocol: u32,
    },
    /// The executable's own protocol numbers as JSON.
    Version,
    Restore {
        journal: String,
    },
    AutoInherit {
        path: String,
    },
}

pub const USAGE: &str = "usage: tau-windows-sandbox <status [--quick] | setup --for-user <SID> [--proxy-ports <ports>] | revoke [--for-user <SID>] | plan --for-user <SID> | launch | restore --journal <path> | auto-inherit --path <folder> | version>";

fn options(args: &[String], allowed: &[&str]) -> Result<Vec<(String, String)>, String> {
    let mut out: Vec<(String, String)> = Vec::new();
    let mut iter = args.iter();
    while let Some(flag) = iter.next() {
        if !allowed.contains(&flag.as_str()) {
            return Err(format!("unknown option {flag:?}"));
        }
        if out.iter().any(|(f, _)| f == flag) {
            return Err(format!("option {flag} given twice"));
        }
        let value = iter.next().ok_or_else(|| format!("option {flag} needs a value"))?;
        out.push((flag.clone(), value.clone()));
    }
    Ok(out)
}

fn take(options: &[(String, String)], flag: &str) -> Option<String> {
    options.iter().find(|(f, _)| f == flag).map(|(_, v)| v.clone())
}

fn is_sid(text: &str) -> bool {
    text.strip_prefix("S-1-").is_some_and(|rest| {
        !rest.is_empty() && rest.split('-').all(|part| !part.is_empty() && part.bytes().all(|b| b.is_ascii_digit()))
    })
}

pub fn parse(args: &[String]) -> Result<Command, String> {
    let (command, rest) = args.split_first().ok_or_else(|| USAGE.to_owned())?;
    match command.as_str() {
        "status" if rest.len() == 1 && rest[0] == "--quick" => Ok(Command::Status { quick: true }),
        "status" | "launch" | "version" if !rest.is_empty() => Err(format!("{command} takes no options")),
        "status" => Ok(Command::Status { quick: false }),
        "revoke" => {
            let opts = options(rest, &["--for-user"])?;
            let for_user = take(&opts, "--for-user");
            if let Some(sid) = for_user.as_deref().filter(|sid| !is_sid(sid)) {
                return Err(format!("--for-user {sid:?} is not a SID"));
            }
            Ok(Command::Revoke { for_user })
        }
        "launch" => Ok(Command::Launch),
        "version" => Ok(Command::Version),
        "plan" => {
            let opts = options(rest, &["--for-user"])?;
            let for_user = take(&opts, "--for-user").ok_or("plan needs --for-user <SID>")?;
            if !is_sid(&for_user) {
                return Err(format!("--for-user {for_user:?} is not a SID"));
            }
            Ok(Command::Plan { for_user })
        }
        "setup" => {
            let opts = options(rest, &["--for-user", "--proxy-ports"])?;
            let for_user = take(&opts, "--for-user").ok_or("setup needs --for-user <SID>")?;
            if !is_sid(&for_user) {
                return Err(format!("--for-user {for_user:?} is not a SID"));
            }
            let proxy_ports = match take(&opts, "--proxy-ports") {
                Some(text) => parse_ports(&text)?,
                None => PROXY_PORTS.to_vec(),
            };
            Ok(Command::Setup { for_user, proxy_ports })
        }
        "runner" => {
            let opts = options(rest, &["--pipe-in", "--pipe-out", "--launcher-pid", "--launcher-protocol"])?;
            let pipe = |flag: &str| -> Result<String, String> {
                let name = take(&opts, flag).ok_or(format!("runner needs {flag}"))?;
                if !name.starts_with("\\\\.\\pipe\\tau-sandbox-") {
                    return Err(format!("{flag} is not a sandbox pipe"));
                }
                Ok(name)
            };
            let launcher_pid = take(&opts, "--launcher-pid")
                .and_then(|pid| pid.parse::<u32>().ok())
                .ok_or("runner needs --launcher-pid <pid>")?;
            let launcher_protocol = take(&opts, "--launcher-protocol")
                .and_then(|protocol| protocol.parse::<u32>().ok())
                .ok_or("runner needs --launcher-protocol <n>")?;
            Ok(Command::Runner {
                pipe_in: pipe("--pipe-in")?,
                pipe_out: pipe("--pipe-out")?,
                launcher_pid,
                launcher_protocol,
            })
        }
        "restore" => {
            let opts = options(rest, &["--journal"])?;
            Ok(Command::Restore { journal: take(&opts, "--journal").ok_or("restore needs --journal <path>")? })
        }
        "auto-inherit" => {
            let opts = options(rest, &["--path"])?;
            Ok(Command::AutoInherit { path: take(&opts, "--path").ok_or("auto-inherit needs --path <folder>")? })
        }
        other => Err(format!("unknown command {other:?}\n{USAGE}")),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn args(text: &[&str]) -> Vec<String> {
        text.iter().map(|s| s.to_string()).collect()
    }

    #[test]
    fn parses_every_subcommand() {
        assert_eq!(parse(&args(&["status"])).unwrap(), Command::Status { quick: false });
        assert_eq!(parse(&args(&["status", "--quick"])).unwrap(), Command::Status { quick: true });
        assert_eq!(parse(&args(&["revoke"])).unwrap(), Command::Revoke { for_user: None });
        assert_eq!(
            parse(&args(&["revoke", "--for-user", "S-1-5-21-1-2-3-1001"])).unwrap(),
            Command::Revoke { for_user: Some("S-1-5-21-1-2-3-1001".into()) }
        );
        assert_eq!(parse(&args(&["launch"])).unwrap(), Command::Launch);
        assert_eq!(parse(&args(&["version"])).unwrap(), Command::Version);
        assert_eq!(
            parse(&args(&["plan", "--for-user", "S-1-5-21-1-2-3-1001"])).unwrap(),
            Command::Plan { for_user: "S-1-5-21-1-2-3-1001".into() }
        );
        assert_eq!(
            parse(&args(&["setup", "--for-user", "S-1-5-21-1-2-3-1001"])).unwrap(),
            Command::Setup { for_user: "S-1-5-21-1-2-3-1001".into(), proxy_ports: PROXY_PORTS.to_vec() }
        );
        assert_eq!(
            parse(&args(&["setup", "--proxy-ports", "5000-5001", "--for-user", "S-1-5-21-1-2-3-1001"])).unwrap(),
            Command::Setup { for_user: "S-1-5-21-1-2-3-1001".into(), proxy_ports: vec![5000, 5001] }
        );
        assert_eq!(
            parse(&args(&["auto-inherit", "--path", "C:\\store"])).unwrap(),
            Command::AutoInherit { path: "C:\\store".into() }
        );
        assert_eq!(
            parse(&args(&["restore", "--journal", "C:\\j.json"])).unwrap(),
            Command::Restore { journal: "C:\\j.json".into() }
        );
        assert_eq!(
            parse(&args(&[
                "runner",
                "--pipe-in",
                "\\\\.\\pipe\\tau-sandbox-ab-in",
                "--pipe-out",
                "\\\\.\\pipe\\tau-sandbox-ab-out",
                "--launcher-pid",
                "42",
                "--launcher-protocol",
                "1"
            ]))
            .unwrap(),
            Command::Runner {
                pipe_in: "\\\\.\\pipe\\tau-sandbox-ab-in".into(),
                pipe_out: "\\\\.\\pipe\\tau-sandbox-ab-out".into(),
                launcher_pid: 42,
                launcher_protocol: 1
            }
        );
    }

    #[test]
    fn refuses_malformed_invocations() {
        for bad in [
            &[][..],
            &["frobnicate"],
            &["status", "--x", "1"],
            &["status", "--quick", "--quick"],
            &["status", "--quick", "1"],
            &["setup"],
            &["setup", "--for-user", "alice"],
            &["setup", "--for-user", "S-1-5-21-1", "--for-user", "S-1-5-21-2"],
            &["setup", "--for-user"],
            &["restore"],
            &["auto-inherit"],
            &[
                "runner",
                "--pipe-in",
                "\\\\.\\pipe\\other",
                "--pipe-out",
                "\\\\.\\pipe\\tau-sandbox-x",
                "--launcher-pid",
                "1",
            ],
            &["runner", "--pipe-in", "\\\\.\\pipe\\tau-sandbox-a", "--pipe-out", "\\\\.\\pipe\\tau-sandbox-b"],
            &[
                "runner",
                "--pipe-in",
                "\\\\.\\pipe\\tau-sandbox-a",
                "--pipe-out",
                "\\\\.\\pipe\\tau-sandbox-b",
                "--launcher-pid",
                "1",
            ],
            &["version", "--x"],
            &["plan"],
            &["plan", "--for-user", "bob"],
            &["revoke", "--for-user"],
            &["revoke", "--for-user", "carol"],
            &["revoke", "--all", "1"],
        ] {
            assert!(parse(&args(bad)).is_err(), "{bad:?}");
        }
    }
}
