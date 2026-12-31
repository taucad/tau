//! Sets several models down in one scene, as the app does, and writes all of it as one file.
//!
//! `cargo run --release --example together -- <file to write> <folder>/<entry>[@<x>,<y>,<z>[,<degrees about Z>]]...`
//!
//! A place is in millimetres. The ending of the file says what it is written for: `xml`, `usdz`, `3mf`, `obj` or `stl`.

use std::path::Path;

use rev_zero_core::{ExportFormat, ProjectFile, SceneChange, SceneHost, SceneItemChange, SceneTrait};

type Error = Box<dyn std::error::Error>;

fn read(root: &Path, folder: &Path, under: &str, out: &mut Vec<ProjectFile>) -> Result<(), Error> {
    for entry in std::fs::read_dir(folder)? {
        let path = entry?.path();
        if path.is_dir() {
            read(root, &path, under, out)?;
        } else {
            let name = path.strip_prefix(root)?.to_string_lossy().replace('\\', "/");
            out.push(ProjectFile { path: format!("{under}/{name}"), bytes: Some(std::fs::read(&path)?) });
        }
    }
    Ok(())
}

/// The first three rows of a transform.
fn place(text: &str) -> Result<Vec<f64>, Error> {
    let numbers = text.split(',').map(str::parse).collect::<Result<Vec<f64>, _>>()?;
    let [x, y, z, ref turn @ ..] = numbers[..] else { return Err("a place has three numbers, or four".into()) };
    let (sin, cos) = turn.first().copied().unwrap_or(0.0).to_radians().sin_cos();
    Ok(vec![cos, -sin, 0.0, x, sin, cos, 0.0, y, 0.0, 0.0, 1.0, z])
}

fn main() -> Result<(), Error> {
    let arguments: Vec<String> = std::env::args().skip(1).collect();
    let [file, things @ ..] = &arguments[..] else { return Err("name a file to write and the models".into()) };
    let format = match file.rsplit_once('.').map(|(_, ending)| ending) {
        Some("xml") => ExportFormat::Mjcf,
        Some("usdz") => ExportFormat::Usdz,
        Some("3mf") => ExportFormat::ThreeMf,
        Some("obj") => ExportFormat::Obj,
        Some("stl") => ExportFormat::Stl,
        _ => return Err("the ending of the file has to say what it is".into()),
    };
    let log = std::env::temp_dir().join(format!("together-{}", std::process::id()));
    let nothing = || SceneChange { files: Vec::new(), start: None, values: Vec::new(), items: Vec::new() };
    let host = SceneHost::open(log.to_string_lossy().into(), None, 256 << 20, "together".into(), b"together".to_vec(), nothing())?;
    for (index, thing) in things.iter().enumerate() {
        let (model, at) = thing.split_once('@').map_or((thing.as_str(), None), |(model, at)| (model, Some(at)));
        let model = Path::new(model);
        let folder = model.parent().ok_or("name the folder of the model too")?;
        let under = folder.file_name().ok_or("name the folder of the model too")?.to_string_lossy();
        let path = format!("{under}/{}", model.file_name().ok_or("name a file")?.to_string_lossy());
        let mut change = nothing();
        read(folder, folder, &under, &mut change.files)?;
        // Every project has the table of materials at its top, and these models are in folders.
        for file in &mut change.files {
            let up = file.bytes.as_ref().and_then(|bytes| std::str::from_utf8(bytes).ok()).map(|text| text.replace("@./surfaces/", "@../surfaces/").replace("@surfaces/", "@../surfaces/"));
            if let (true, Some(up)) = (file.path.ends_with(".usda"), up) {
                file.bytes = Some(up.into_bytes());
            }
        }
        // The first one is what the project starts with.
        let item = if index == 0 {
            change.start = Some(path);
            None
        } else {
            let item = host.new_item();
            for says in [SceneTrait::There { is: true }, SceneTrait::Model { path: Some(path) }] {
                change.items.push(SceneItemChange { item: item.clone(), change: says });
            }
            Some(item)
        };
        println!("{thing}: {:?}", host.change(host.page().view, change)?);
        if let Some(at) = at {
            let item = item.or_else(|| Some(host.page().items.first()?.item.clone())).ok_or("the scene is empty")?;
            let change = SceneChange { items: vec![SceneItemChange { item, change: SceneTrait::Place { rows: Some(place(at)?) } }], ..nothing() };
            println!("{thing}: {:?}", host.change(host.page().view, change)?);
        }
    }
    let name = host.export(format);
    let written = loop {
        if let Some(written) = host.take_export(name)? {
            break written;
        }
        let job = host.next_job().ok_or("nothing is being worked on")?;
        job.run();
        host.finish(job);
    };
    std::fs::write(file, written)?;
    std::fs::remove_dir_all(log)?;
    Ok(())
}
