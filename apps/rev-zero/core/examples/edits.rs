//! Times the questions that an assistant asks while it changes a model: the first check, the same check again, and a
//! check after each file was changed, with the memory a phone gives.
//!
//! Nothing here decides: it only asks and reads the clock.
//!
//! `cargo run --release --features replicad --example edits -- <folder> <entry> [megabytes]`

use std::path::{Path, PathBuf};
use std::time::Instant;

use rev_zero_core::{Engine, ProjectFile};

type Error = Box<dyn std::error::Error>;

fn read(root: &Path, folder: &Path, out: &mut Vec<(String, Vec<u8>)>) -> Result<(), Error> {
    for entry in std::fs::read_dir(folder)? {
        let path = entry?.path();
        if path.is_dir() {
            read(root, &path, out)?;
        } else {
            out.push((path.strip_prefix(root)?.to_string_lossy().replace('\\', "/"), std::fs::read(&path)?));
        }
    }
    Ok(())
}

fn main() -> Result<(), Error> {
    let mut arguments = std::env::args().skip(1);
    let folder = PathBuf::from(arguments.next().ok_or("name a folder")?);
    let entry = arguments.next().ok_or("name the file it starts from")?;
    let megabytes: u64 = arguments.next().map_or(Ok(64), |text| text.parse())?;
    let engine = Engine::new(megabytes << 20, None);
    engine.set_entry(entry.clone());
    let mut files = Vec::new();
    read(&folder, &folder, &mut files)?;
    files.sort();
    let text = |files: &[(String, Vec<u8>)]| -> Result<String, Error> {
        let (_, bytes) = files.iter().find(|(path, _)| *path == entry).ok_or("the file it starts from is missing")?;
        Ok(String::from_utf8(bytes.clone())?)
    };
    engine.set_files(files.iter().map(|(path, bytes)| ProjectFile { path: path.clone(), bytes: Some(bytes.clone()) }).collect());
    let ask = |what: &str, files: &[(String, Vec<u8>)]| -> Result<(), Error> {
        let started = Instant::now();
        engine.inspect(text(files)?, Vec::new(), None, None, false)?;
        println!("{:9.1} ms  {what}", started.elapsed().as_secs_f64() * 1e3);
        Ok(())
    };
    ask("the first check", &files)?;
    ask("again", &files)?;
    for at in 0..files.len() {
        if !files[at].0.ends_with(".ts") {
            continue;
        }
        // The least a change can be. Whatever this costs is work that was done before.
        files[at].1.extend_from_slice(b"\n// Changed\n");
        engine.set_files(vec![ProjectFile { path: files[at].0.clone(), bytes: Some(files[at].1.clone()) }]);
        ask(&format!("after a change of {}", files[at].0), &files)?;
    }
    ask("again", &files)
}
