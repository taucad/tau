//! Asks physics about a model as the assistant does, and prints the answer that it gets.
//!
//! `cargo run --release --features physics --example attempt -- <folder> <entry> stand|tilt|pull|drive [towards=<side>] [most=<number>]
//! [part=<name>] [seconds=<number>] [with=<folder>:<entry>:<turned x,y,z>:<at x,y,z>:<name>]`

use std::collections::BTreeMap;
use std::path::Path;
use std::time::Instant;

use rev_zero_core::{
    Attempt, AttemptAsk, AttemptKind, AttemptSide, Build, Engine, ProjectFile, TrialThing, attempt_guest,
};

type Error = Box<dyn std::error::Error>;

fn read(root: &Path, folder: &Path, under: &str, out: &mut BTreeMap<String, Vec<u8>>) -> Result<(), Error> {
    for entry in std::fs::read_dir(folder)? {
        let path = entry?.path();
        if path.is_dir() {
            read(root, &path, under, out)?;
        } else {
            out.insert(format!("{under}{}", path.strip_prefix(root)?.to_string_lossy()), std::fs::read(&path)?);
        }
    }
    Ok(())
}

fn built(files: &[ProjectFile], entry: &str) -> Result<Build, Error> {
    let source = files.iter().find(|file| file.path == entry).and_then(|file| file.bytes.clone()).ok_or("no such file")?;
    let engine = Engine::new(1 << 28, None);
    engine.set_entry(entry.to_owned());
    engine.set_files(files.to_vec());
    Ok(engine.build(String::from_utf8(source)?, Vec::new(), Vec::new())?)
}

fn three(text: &str) -> Result<Vec<f64>, Error> {
    Ok(text.split(',').map(str::parse).collect::<Result<_, _>>()?)
}

fn main() -> Result<(), Error> {
    let arguments: Vec<String> = std::env::args().skip(1).collect();
    let [folder, entry, kind, set @ ..] = &arguments[..] else { return Err("name a folder, the file to start with and a kind".into()) };
    let kind = match kind.as_str() {
        "stand" => AttemptKind::Stand,
        "tilt" => AttemptKind::Tilt,
        "pull" => AttemptKind::Pull,
        "drive" => AttemptKind::Drive,
        _ => return Err("stand, tilt, pull or drive".into()),
    };
    let mut ask = AttemptAsk { kind, part: None, towards: AttemptSide::Front, most: if kind == AttemptKind::Tilt { 45.0 } else { 20.0 }, seconds: 1.0 };
    let mut files = BTreeMap::new();
    read(Path::new(folder), Path::new(folder), "", &mut files)?;
    let mut guests = Vec::new();
    for (name, value) in set.iter().filter_map(|word| word.split_once('=')) {
        match name {
            "part" => ask.part = Some(value.to_owned()),
            "most" => ask.most = value.parse()?,
            "seconds" => ask.seconds = value.parse()?,
            "towards" => {
                ask.towards = match value {
                    "left" => AttemptSide::Left,
                    "right" => AttemptSide::Right,
                    "behind" => AttemptSide::Behind,
                    "up" => AttemptSide::Up,
                    "down" => AttemptSide::Down,
                    _ => AttemptSide::Front,
                }
            }
            "with" => {
                let [from, entry, turned, at, name] = value.split(':').collect::<Vec<_>>()[..] else { return Err("with has five parts".into()) };
                read(Path::new(from), Path::new(from), "things/", &mut files)?;
                guests.push((format!("things/{entry}"), three(turned)?, three(at)?, name.to_owned()));
            }
            _ => return Err(format!("{name} is not known").into()),
        }
    }
    let files: Vec<_> = files.into_iter().map(|(path, bytes)| ProjectFile { path, bytes: Some(bytes) }).collect();
    let mut instances = built(&files, entry)?.instances;
    let mut things = vec![TrialThing { item: "1".into(), name: "The model".into(), model: entry.clone(), values: Vec::new(), place: None }];
    for (model, turned, at, name) in guests {
        let guest = attempt_guest(files.clone(), model.clone(), built(&files, &model)?.instances, turned, at)?;
        instances.extend(guest.instances);
        things.push(TrialThing { item: name.clone(), name, model, values: Vec::new(), place: Some(guest.place) });
    }
    let began = Instant::now();
    let attempt = Attempt::new(files, things, instances, ask)?;
    let read = began.elapsed();
    while !attempt.go_on() {}
    let answer = attempt.answer();
    println!("{}", answer.report);
    println!("[read in {read:.2?}, answered after {:.2?}; {} parts are bent; picture from {:.0?} to {:.0?}]", began.elapsed(), answer.shapes.len(), answer.bounds.min, answer.bounds.max);
    Ok(())
}
