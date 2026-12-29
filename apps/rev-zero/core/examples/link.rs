//! Shares a project through a Git server of Tau's and opens the link again, as the app does on two devices.
//!
//! `cargo run --example link -- <empty folder> <address of a project at apps/git-server/scripts/gateway.ts>`
//!
//! The server has to give the version the name that this device gives it. Every answer with a byte changed has to be
//! refused, or be the same files.

use std::io::Write;
use std::path::Path;
use std::process::{Command, Stdio};
use std::time::Instant;

use rev_zero_core::{ProjectFile, SendAnswer, VersionAuthor, VersionHost, VersionLink, VersionReader, Versions, read_sent, read_version_link, version_link_path};

type Error = Box<dyn std::error::Error>;

const FILES: &[(&str, &str)] = &[
    ("main.scad", "use <lib/cup.scad>\ncup(40);\n"),
    ("lib/cup.scad", "module cup(size) difference() { cube(size); translate([2, 2, 2]) cube(size - 4); }\n"),
    ("tau.json", "{\"$schema\":\"https://tau.new/schemas/tau-v1.json\",\"name\":\"Cup\",\"assets\":{\"main\":{\"entryPath\":\"main.scad\"}}}\n"),
    ("é ü.scad", "cube(1);\n"),
];

/// Pipes `input` through a program.
fn through(program: &str, arguments: &[&str], input: &[u8]) -> Result<Vec<u8>, Error> {
    let mut child = Command::new(program).args(arguments).stdin(Stdio::piped()).stdout(Stdio::piped()).spawn()?;
    child.stdin.take().ok_or("no input")?.write_all(input)?;
    let out = child.wait_with_output()?;
    if out.status.success() { Ok(out.stdout) } else { Err(format!("{program} {arguments:?} failed").into()) }
}

fn post(address: &str, body: &[u8]) -> Result<Vec<u8>, Error> {
    through("curl", &["-fsS", "--noproxy", "127.0.0.1,localhost", "--data-binary", "@-", "-H", "content-type: application/x-git-receive-pack-request", address], body)
}

/// Record what is in the folder and send it.
fn send(versions: &Versions, project: &str, time: u64) -> Result<String, Error> {
    let author = VersionAuthor { name: "Ada".into(), mail: "ada@example.com".into(), zone: 60 };
    let made = versions.prepare(&author, time, None)?.ok_or("nothing changed")?;
    versions.finish(&made.content)?;
    if versions.link_name()?.is_some() {
        return Err("a link to what nobody has yet".into());
    }
    let sending = versions.send()?.ok_or("nothing to send")?;
    if read_sent(&post(&format!("{project}.git/git-receive-pack"), &sending.body)?)? != SendAnswer::Done {
        return Err("not taken".into());
    }
    versions.sent(&sending.version)?;
    let name = versions.link_name()?.ok_or("no name")?;
    let theirs = String::from_utf8(post(&format!("{project}/version-name"), format!("{{\"commit\":\"{}\"}}", sending.version).as_bytes())?)?;
    if !theirs.contains(&name) {
        return Err(format!("{name} here, {theirs} there").into());
    }
    Ok(name)
}

fn ask(project: &str, name: &str, folder: &str) -> Result<Vec<u8>, Error> {
    through("gunzip", &["-c"], &post(&format!("{project}/version"), format!("{{\"name\":\"{name}\",\"folder\":\"{folder}\"}}").as_bytes())?)
}

fn sorted(mut files: Vec<ProjectFile>) -> Vec<(String, Vec<u8>)> {
    files.sort_by(|a, b| a.path.cmp(&b.path));
    files.into_iter().map(|file| (file.path, file.bytes.unwrap_or_default())).collect()
}

fn main() -> Result<(), Error> {
    let arguments: Vec<String> = std::env::args().skip(1).collect();
    let (place, project) = (arguments.first().ok_or("name a folder")?, arguments.get(1).ok_or("name a project")?);
    for (path, text) in FILES {
        let path = Path::new(place).join(path);
        std::fs::create_dir_all(path.parent().ok_or("no folder")?)?;
        std::fs::write(path, text)?;
    }
    let versions = Versions::open(place)?;
    let first = send(&versions, project, 1_800_000_000)?;
    let before = sorted(FILES.iter().map(|(path, text)| ProjectFile { path: (*path).into(), bytes: Some(text.as_bytes().to_vec()) }).collect());
    std::fs::write(Path::new(place).join("main.scad"), "cube(9);\n")?;
    let second = send(&versions, project, 1_800_000_100)?;

    let link = VersionLink { host: VersionHost::Tau, repository: format!("proj_{}", "a1".repeat(10) + "b"), version: first.clone(), folder: String::new() };
    let path = version_link_path(link.clone()).ok_or("no link")?;
    if read_version_link(path.clone()) != Some(link) {
        return Err("the link does not read back".into());
    }
    println!("{path}");
    // The older version is what its link opens, whatever came after it.
    let answer = ask(project, &first, "")?;
    let began = Instant::now();
    let reader = VersionReader::whole(first.clone(), String::new(), &answer)?;
    let opened = sorted(reader.files()?);
    println!("{} bytes read in {:.2} ms, starts {:?}", answer.len(), began.elapsed().as_secs_f64() * 1e3, reader.start(None)?);
    if reader.start(None)?.name.as_deref() != Some("Cup") || opened != before {
        return Err("other files".into());
    }
    let inside = VersionReader::whole(first.clone(), "lib".into(), &ask(project, &first, "lib")?)?;
    if sorted(inside.files()?) != [("cup.scad".to_owned(), FILES[1].1.as_bytes().to_vec())] {
        return Err("another folder".into());
    }
    if VersionReader::whole(second, String::new(), &answer).is_ok() {
        return Err("a version under the name of another".into());
    }
    let (mut refused, mut same) = (0, 0);
    for at in 0..answer.len() {
        let mut spoilt = answer.clone();
        spoilt[at] ^= 1;
        match VersionReader::whole(first.clone(), String::new(), &spoilt) {
            Err(_) => refused += 1,
            Ok(reader) if reader.files().is_ok_and(|files| sorted(files) == before) => same += 1,
            Ok(_) => return Err(format!("byte {at} changed the files").into()),
        }
    }
    println!("{refused} changed answers refused, {same} without an effect");
    Ok(())
}
