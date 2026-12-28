//! Opens a link to a version the way the app does, and says what is in it.
//!
//! `cargo run --release --example version -- <path of the link> <address of the repository> [--spoil]`
//!
//! `--spoil` changes one byte of each answer first, which has to be refused.

use std::io::Write;
use std::process::{Command, Stdio};

use rev_zero_core::{VersionReader, read_version_link, version_link_path};

type Error = Box<dyn std::error::Error>;

fn post(address: &str, body: &[u8]) -> Result<Vec<u8>, Error> {
    let mut curl = Command::new("curl")
        .args(["-fsS", "--data-binary", "@-", "-H", "git-protocol: version=2"])
        .args(["-H", "content-type: application/x-git-upload-pack-request", &format!("{address}/git-upload-pack")])
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .spawn()?;
    curl.stdin.take().ok_or("no input")?.write_all(body)?;
    let answer = curl.wait_with_output()?;
    if answer.status.success() { Ok(answer.stdout) } else { Err("GitHub did not answer".into()) }
}

fn main() -> Result<(), Error> {
    let arguments: Vec<String> = std::env::args().skip(1).collect();
    let (path, address) = (arguments.first().ok_or("name a link")?, arguments.get(1).ok_or("name a repository")?);
    let spoils = arguments.iter().any(|argument| argument == "--spoil");
    let link = read_version_link(path.clone()).ok_or("that is not a link to a version")?;
    if version_link_path(link.clone()).as_ref() != Some(path) {
        return Err("the link has a second spelling".into());
    }
    let reader = VersionReader::new(link.version, link.folder)?;
    while let Some(request) = reader.request() {
        let began = std::time::Instant::now();
        let mut answer = post(address, &request)?;
        let arrived = began.elapsed();
        if spoils {
            let middle = answer.len() / 2;
            answer[middle] ^= 1;
        }
        reader.receive(answer.clone())?;
        println!("{} bytes in {} ms, read in {:.1} ms", answer.len(), arrived.as_millis(), (began.elapsed() - arrived).as_secs_f64() * 1e3);
    }
    let tree = reader.tree().ok_or("no folders")?;
    println!("{} entries, findings: {:?}", tree.entries.len(), tree.findings);
    println!("{:?}", reader.start(None)?);
    for file in reader.files()? {
        println!("{:>9}  {}", file.bytes.map_or(0, |bytes| bytes.len()), file.path);
    }
    Ok(())
}
