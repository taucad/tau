//! Opens a project from a repository, changes it and sends it back, the way the app does.
//!
//! `cargo run --release --example repository -- <address of the repository>` lists its models. With
//! `<folder> <file> <text> [<name>=<value>]` after it, that text becomes the file's, or takes it away when it is `-`,
//! and the change is sent to a branch of Rev0's own.

use std::io::Write;
use std::process::{Command, Stdio};

use rev_zero_core::*;

type Error = Box<dyn std::error::Error>;

fn post(address: &str, service: &str, body: &[u8]) -> Result<Vec<u8>, Error> {
    let mut curl = Command::new("curl")
        .args(["-fsS", "--data-binary", "@-"])
        .args(if service == "git-upload-pack" { &["-H", "git-protocol: version=2"][..] } else { &[] })
        .args(["-H", &format!("content-type: application/x-{service}-request"), &format!("{address}/{service}")])
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .spawn()?;
    curl.stdin.take().ok_or("no input")?.write_all(body)?;
    let answer = curl.wait_with_output()?;
    if answer.status.success() { Ok(answer.stdout) } else { Err("no answer".into()) }
}

fn main() -> Result<(), Error> {
    let arguments: Vec<String> = std::env::args().skip(1).collect();
    let address = arguments.first().ok_or("name a repository")?;
    let read = |body: &[u8]| post(address, "git-upload-pack", body);
    let branches = read_branches(read(&branches_request(None))?)?;
    let main = branches.main.ok_or("the repository is empty")?;
    println!("main: {main:?}, others: {:?}", branches.others);
    let [_, folder, file, text, values @ ..] = &arguments[..] else {
        for model in find_models(main.version.clone(), read(&folders_request(main.version)?)?)? {
            println!("{model:?}");
        }
        return Ok(());
    };

    let reader = VersionReader::new(main.version.clone(), folder.clone())?;
    while let Some(request) = reader.request() {
        reader.receive(read(&request)?)?;
    }
    println!("findings: {:?}", reader.tree().ok_or("no folders")?.findings);
    let (mut files, mut start) = (reader.files()?, reader.start(None)?);
    println!("{start:?}");
    // The app keeps Tau's own files apart from the model's.
    files.retain(|one| one.path != *file && one.path != "tau.json" && !one.path.starts_with('.'));
    if text != "-" {
        files.push(ProjectFile { path: file.clone(), bytes: Some(text.clone().into_bytes()) });
    }
    // `<name>=` takes a value away.
    start.overrides.extend(values.iter().filter_map(|value| value.split_once('=')).map(|(name, value)| (name.to_owned(), value.to_owned())));
    start.overrides.retain(|_, value| !value.is_empty());

    let maker = ChangeMaker::new(main.version.clone(), folder.clone())?;
    while let Some(request) = maker.request() {
        maker.receive(read(&request)?)?;
    }
    let project = ChangedProject {
        name: start.name.unwrap_or("Test: Größe 2".into()), files, entry: start.entry.unwrap_or_default(), is_entry_new: false, overrides: start.overrides,
    };
    let author = ChangeAuthor { name: "Ada".into(), mail: "ada@example.com".into(), time: 1_800_000_000, zone: 60 };
    let name = own_branch(project.name.clone(), branches.others.into_iter().map(|branch| branch.name).collect());
    let Some(change) = maker.make(project, None, None, author, "Change it\n".into())? else {
        println!("nothing changed");
        return Ok(());
    };
    assert!(change.finish(b"tree 1\n\nAnother".to_vec()).is_err(), "only the version itself may be sent");
    // No real key: Git only has to take the form. Whether it holds is GnuPG's to say, in `libs/git-engine/signing`.
    let key = AccountKey::new(1, &[7; 64])?;
    let change = change.finish(key.version(change.content(), 1).finish(&[9; 64])?)?;
    println!("{name}: {} in {} bytes", change.version, change.pack.len());
    let send = |from: Option<String>, change: PreparedChange| -> Result<PushAnswer, Error> {
        Ok(read_push(post(address, "git-receive-pack", &push_request(name.clone(), from, change.version, Some(change.pack))?)?)?)
    };
    println!("sent: {:?}", send(None, change.clone())?);
    println!("again as new: {:?}", send(None, change.clone())?);
    println!("from another version: {:?}", send(Some(main.version), change)?);
    Ok(())
}
