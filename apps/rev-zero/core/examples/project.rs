//! Builds a folder the way the app builds a project, and says what was reused.
//!
//! `cargo run --release --example project -- <folder> [entry] [--watch]`

use std::collections::BTreeMap;
use std::path::Path;
use std::time::Duration;

use rev_zero_core::{Engine, ProjectFile};

type Error = Box<dyn std::error::Error>;

fn read(root: &Path, folder: &Path, out: &mut BTreeMap<String, Vec<u8>>) -> Result<(), Error> {
    for entry in std::fs::read_dir(folder)? {
        let path = entry?.path();
        if path.is_dir() {
            read(root, &path, out)?;
        } else {
            out.insert(path.strip_prefix(root)?.to_string_lossy().replace('\\', "/"), std::fs::read(&path)?);
        }
    }
    Ok(())
}

fn main() -> Result<(), Error> {
    let arguments: Vec<String> = std::env::args().skip(1).collect();
    let watch = arguments.iter().any(|a| a == "--watch");
    let mut plain = arguments.iter().filter(|a| !a.starts_with("--"));
    let folder = plain.next().ok_or("name a folder")?;
    let entry = plain.next().map_or("main.scad", String::as_str);

    let engine = Engine::new(256 << 20, None);
    engine.set_entry(entry.to_owned());
    let mut known = BTreeMap::new();
    let mut held = Vec::new();
    loop {
        let mut files = BTreeMap::new();
        read(Path::new(folder), Path::new(folder), &mut files)?;
        if files != known {
            let gone = known.keys().filter(|path| !files.contains_key(*path));
            let changes: Vec<ProjectFile> = gone
                .map(|path| ProjectFile { path: path.clone(), bytes: None })
                .chain(files.iter().filter(|(path, bytes)| known.get(*path) != Some(bytes)).map(|(path, bytes)| {
                    ProjectFile { path: path.clone(), bytes: Some(bytes.clone()) }
                }))
                .collect();
            println!("changed: {}", changes.iter().map(|c| c.path.as_str()).collect::<Vec<_>>().join(", "));
            engine.set_files(changes);
            let text = String::from_utf8(files.get(entry).ok_or("the entry file is missing")?.clone())?;
            match engine.build(text, Vec::new(), held.clone()) {
                Ok(build) => {
                    println!(
                        "  {:.1} ms: ran {} files, built {} shapes, reused {}; {} parts, {} triangles",
                        build.milliseconds,
                        build.planned_files,
                        build.rebuilt_parts,
                        build.reused_parts,
                        build.instances.len(),
                        build.triangle_count
                    );
                    println!("  depends on {}", build.read_files.join(", "));
                    for problem in build.warnings.iter().chain(&build.degradations) {
                        println!("  ! {problem}");
                    }
                    held.extend(build.instances.iter().map(|i| i.mesh_key).filter(|k| engine.take_mesh(*k).is_some()));
                }
                Err(error) => println!("  {error}"),
            }
            known = files;
        }
        if !watch {
            return Ok(());
        }
        std::thread::sleep(Duration::from_millis(100));
    }
}
