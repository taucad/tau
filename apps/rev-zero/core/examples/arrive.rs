//! Projects of one device are opened on others that never had them, over stock Git, as the app does it: fetch, then arrive.
//! Every kind of project has to open the first time, also after a stop at each point on the way, and with a newer version
//! sent since. What does not open has to say what is wrong with which file.
//!
//! cargo run --release --example arrive -- <empty folder>

use std::error::Error;
use std::fs;
use std::io::Write;
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};

use rev_zero_core::{Arrival, ArrivalFault, SendAnswer, VersionAuthor, Versions, read_newest, read_sent, write_manifest};

type Failure = Box<dyn Error>;

fn git(repository: &Path, arguments: &[&str], input: &[u8]) -> Result<Vec<u8>, Failure> {
    let mut child = Command::new("git").current_dir(repository).args(arguments).stdin(Stdio::piped()).stdout(Stdio::piped()).spawn()?;
    child.stdin.take().ok_or("No input")?.write_all(input)?;
    let out = child.wait_with_output()?;
    if out.status.success() { Ok(out.stdout) } else { Err(format!("git {arguments:?} failed").into()) }
}

fn open(folder: &Path) -> Result<Versions, Failure> {
    fs::create_dir_all(folder)?;
    Ok(Versions::open(&folder.to_string_lossy())?)
}

/// The device that has the project sends it as it is now.
fn send(folder: &Path, cloud: &Path) -> Result<(), Failure> {
    let versions = open(folder)?;
    let author = VersionAuthor { name: "One".into(), mail: "a@example.com".into(), zone: 0 };
    versions.finish(&versions.prepare(&author, 1, None)?.ok_or("Nothing changed")?.content)?;
    let sending = versions.send()?.ok_or("Nothing to send")?;
    assert_eq!(read_sent(&git(cloud, &["receive-pack", "--stateless-rpc", "."], &sending.body)?)?, SendAnswer::Done);
    versions.sent(&sending.version)?;
    Ok(())
}

fn fetch(versions: &Versions, cloud: &Path) -> Result<(), Failure> {
    let branches = git(cloud, &["upload-pack", "--stateless-rpc", "--advertise-refs", "."], &[])?;
    let newest = read_newest(&branches)?.ok_or("Nothing there")?;
    if !versions.has(&newest)? {
        versions.take_in(&newest, &git(cloud, &["upload-pack", "--stateless-rpc", "."], &versions.ask(&newest)?)?)?;
    }
    Ok(())
}

/// Where the app stopped the last time.
#[derive(Clone, Copy, Debug)]
enum Stop {
    Never,
    Opened,
    Fetched,
    Noted,
    HalfWritten,
    Written,
}

const STOPS: [Stop; 6] = [Stop::Never, Stop::Opened, Stop::Fetched, Stop::Noted, Stop::HalfWritten, Stop::Written];

fn stop(at: Stop, folder: &Path, cloud: &Path) -> Result<(), Failure> {
    if matches!(at, Stop::Never) {
        return Ok(());
    }
    let versions = open(folder)?;
    if matches!(at, Stop::Opened) {
        return Ok(());
    }
    fetch(&versions, cloud)?;
    if matches!(at, Stop::Fetched) {
        return Ok(());
    }
    versions.note(None)?;
    match at {
        Stop::HalfWritten => fs::write(folder.join("tau.json"), "{")?,
        Stop::Written => _ = versions.land()?,
        _ => {}
    }
    Ok(())
}

fn project(place: &Path, name: &str, files: &[(&str, Vec<u8>)]) -> Result<(PathBuf, PathBuf), Failure> {
    let (cloud, folder) = (place.join(format!("{name}.git")), place.join(name));
    fs::create_dir_all(&cloud)?;
    git(&cloud, &["init", "-q", "--bare", "-b", "main"], &[])?;
    fs::create_dir_all(&folder)?;
    for (path, bytes) in files {
        fs::write(folder.join(path), bytes)?;
    }
    send(&folder, &cloud)?;
    Ok((cloud, folder))
}

fn main() -> Result<(), Failure> {
    let place = PathBuf::from(std::env::args().nth(1).ok_or("Which folder?")?);
    let described = |start: &str| ("tau.json", write_manifest("Catapult".into(), start.into(), None));
    let mut opened = 0;
    for (at, start) in ["main.scad", "main.ts", "catapult.usda", "main.field", "main.circuit.json"].into_iter().enumerate() {
        let (cloud, first) = project(&place, &format!("kind {at}"), &[(start, b"one".to_vec()), described(start)])?;
        let opens = Arrival::Opens { name: "Catapult".into(), start: start.into() };
        let mut devices = Vec::new();
        for (number, at_stop) in STOPS.into_iter().enumerate() {
            // One goes on with the version it began with, the other finds a newer one.
            for hears_more in [false, true] {
                let folder = place.join(format!("device {at} {number} {hears_more}"));
                stop(at_stop, &folder, &cloud)?;
                if hears_more {
                    devices.push((at_stop, folder));
                    continue;
                }
                let versions = open(&folder)?;
                fetch(&versions, &cloud)?;
                assert_eq!(versions.arrive()?, opens, "{start} after a stop: {at_stop:?}");
                assert_eq!(fs::read(folder.join(start))?, b"one");
                assert_eq!(versions.arrive()?, opens, "Again");
                assert!(!versions.is_behind()? && !versions.is_ahead()? && !versions.is_landing()?);
                opened += 1;
            }
        }
        fs::write(first.join(start), b"two")?;
        send(&first, &cloud)?;
        for (at_stop, folder) in devices {
            let versions = open(&folder)?;
            fetch(&versions, &cloud)?;
            assert_eq!(versions.arrive()?, opens, "{start}, newer, after a stop: {at_stop:?}");
            assert_eq!(fs::read(folder.join(start))?, b"two");
            opened += 1;
        }
    }
    let refused = [
        ("a step file", vec![("part.step", b"x".to_vec()), described("part.step")], "part.step", ArrivalFault::Foreign),
        ("no start", vec![described("main.scad")], "main.scad", ArrivalFault::Missing),
        ("no description", vec![("main.scad", b"x".to_vec())], "tau.json", ArrivalFault::Missing),
        ("no sense", vec![("main.scad", b"x".to_vec()), ("tau.json", b"{".to_vec())], "tau.json", ArrivalFault::Unreadable),
    ];
    for (name, files, file, fault) in refused {
        let (cloud, _) = project(&place, name, &files)?;
        let versions = open(&place.join(format!("{name}, elsewhere")))?;
        assert!(versions.arrive().is_err(), "Nothing was fetched yet, and that is not said of the project");
        fetch(&versions, &cloud)?;
        assert_eq!(versions.arrive()?, Arrival::Refused { file: file.into(), fault });
    }
    println!("{opened} devices opened a project they never had, the first time they tried");
    Ok(())
}
