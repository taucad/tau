//! Writes the physics of a model as a file for MuJoCo.
//!
//! `cargo run --release --example world -- <folder> <entry> <folder to write to> [<name>=<value>...]`

use std::collections::BTreeMap;
use std::path::Path;

use rev_zero_core::world::{mjcf, world};
use rev_zero_core::{ParameterOverride, ProjectFile};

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
    let [folder, entry, out, set @ ..] = &arguments[..] else {
        return Err("name a folder, the file to start with and a folder to write to".into());
    };
    let set: Vec<ParameterOverride> = set
        .iter()
        .filter_map(|a| a.split_once('=').map(|(n, v)| ParameterOverride { name: n.to_owned(), literal: v.to_owned() }))
        .collect();
    let mut files = BTreeMap::new();
    read(Path::new(folder), Path::new(folder), &mut files)?;
    let files = files.into_iter().map(|(path, bytes)| ProjectFile { path, bytes: Some(bytes) }).collect();
    let (world, warnings) = world(files, entry, &set)?;
    for body in &world.bodies {
        println!("  {} ({:?}): {:.3} g, {} shapes", body.name, body.kind, body.mass.kilograms * 1e3, body.shapes.len());
    }
    for joint in &world.joints {
        println!("  {}: {:?} from {:.4}", joint.name, joint.motion, joint.position);
    }
    for tie in &world.ties {
        println!("  {}: {:?}", tie.name, tie.hold);
    }
    for warning in &warnings {
        println!("  ! {warning}");
    }
    let written = mjcf(&world);
    std::fs::create_dir_all(out)?;
    std::fs::write(Path::new(out).join("model.xml"), written.text)?;
    for (name, bytes) in written.files {
        std::fs::write(Path::new(out).join(name), bytes)?;
    }
    Ok(())
}
