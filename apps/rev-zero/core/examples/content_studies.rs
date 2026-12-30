//! Builds each example of the app that has studies, answers them as the app does, and prints what came out. Fails when one
//! has no answer or does not keep its limits.
//!
//! `cargo run --release --example content_studies -- ../content/examples [name…]`

use std::path::Path;
use std::collections::BTreeMap;
use std::process::ExitCode;
use std::time::Instant;

use rev_zero_core::*;

type Error = Box<dyn std::error::Error>;

fn read(root: &Path, folder: &Path, out: &mut Vec<ProjectFile>) -> Result<(), Error> {
    for entry in std::fs::read_dir(folder)? {
        let path = entry?.path();
        if path.is_dir() {
            read(root, &path, out)?;
        } else {
            let name = path.strip_prefix(root)?.to_string_lossy().replace('\\', "/");
            out.push(ProjectFile { path: name, bytes: Some(std::fs::read(&path)?) });
        }
    }
    Ok(())
}

fn main() -> Result<ExitCode, Error> {
    let mut arguments = std::env::args().skip(1);
    let folder = arguments.next().ok_or("name the folder of the examples")?;
    let only: Vec<String> = arguments.collect();
    let mut names: Vec<_> = std::fs::read_dir(&folder)?.map(|entry| Ok(entry?.path())).collect::<Result<_, Error>>()?;
    names.sort();
    let mut is_fine = true;
    for example in names.iter().filter(|path| path.join("studies").is_dir()) {
        let name = example.file_name().unwrap_or_default().to_string_lossy().into_owned();
        if !only.is_empty() && !only.contains(&name) {
            continue;
        }
        let mut files = vec![];
        read(example, example, &mut files)?;
        let studies: Vec<(String, Vec<u8>)> =
            files.iter().filter(|file| file.path.starts_with("studies/")).filter_map(|file| Some((file.path.clone(), file.bytes.clone()?))).collect();
        let entry = [format!("{name}.usda"), "main.scad".into()].into_iter().find(|entry| files.iter().any(|file| file.path == *entry)).ok_or("no model")?;
        let source = files.iter().find(|file| file.path == entry).and_then(|file| file.bytes.clone()).ok_or("no model")?;
        let engine = Engine::new(256 << 20, None);
        engine.set_entry(entry);
        engine.set_files(files);
        let build = engine.build(String::from_utf8(source)?, vec![], vec![])?;
        build.warnings.iter().chain(&build.degradations).for_each(|problem| println!("  {problem}"));
        // A mesh is handed out once, and parts that are alike share it.
        let mut meshes: BTreeMap<_, PartMesh> = BTreeMap::new();
        let mut parts = vec![];
        for instance in &build.instances {
            if let Some(mesh) = engine.take_mesh(instance.mesh_key) {
                meshes.insert(instance.mesh_key, mesh);
            }
            let mesh = meshes.get(&instance.mesh_key).ok_or("a part has no mesh")?.clone();
            let (transform, name, material) = (instance.transform.clone(), instance.name.clone(), instance.material.clone());
            parts.push(StudyPlacedPart { mesh, transform, name, material });
        }
        let desk = StudyDesk::new(600_000_000);
        for (path, text) in studies {
            let study = study_from_json(String::from_utf8(text)?)?;
            println!("\n{name}, {path}: {}", study.name);
            let began = Instant::now();
            let outcome = match desk.answer(study, parts.clone()) {
                Ok(outcome) => outcome,
                Err(fault) => {
                    println!("! {fault}");
                    is_fine = false;
                    continue;
                }
            };
            println!("  {:.1} s, cubes of {:.2} mm, {} steps", began.elapsed().as_secs_f64(), outcome.longest / 2.0, outcome.check.steps);
            for finding in &outcome.findings {
                let met = finding.limit.map(|limit| limit.met);
                is_fine &= met.is_none_or(|met| met == StudyMet::Yes);
                let percent = |v: Option<f64>| v.map_or("unknown".into(), |v| format!("{:.2}%", 100.0 * v));
                let (solver, grid) = (percent(finding.off.solver), percent(finding.off.grid));
                let range = finding.range.map_or(String::new(), |range| format!("from {:.2} to {:.2}, ", range.lowest, range.highest));
                println!("  {:<10} {:>9.2} {:<3} {range}sums {solver}, grid {grid} {}", finding.name, finding.value, study_unit_sign(finding.unit), met.map_or(String::new(), |met| format!("{met:?}")));
            }
            // How warm the outside of each part is in the end.
            for field in &outcome.fields {
                for (part, shown) in parts.iter().zip(&field.parts) {
                    let last = shown.on_surface.len() / field.frames.max(1) as usize;
                    let values = shown.on_surface[shown.on_surface.len() - last..].chunks_exact(4).map(|v| f32::from_le_bytes([v[0], v[1], v[2], v[3]]));
                    let (low, high) = values.fold((f32::INFINITY, f32::NEG_INFINITY), |(low, high), v| (low.min(v), high.max(v)));
                    println!("  {:<24} {low:.1} to {high:.1} {}", part.name.as_deref().unwrap_or("the part"), study_unit_sign(field.unit));
                }
            }
            println!("  in less out {:.1e}", outcome.check.imbalance);
            outcome.assumed.iter().for_each(|sentence| println!("  {sentence}"));
        }
    }
    Ok(if is_fine { ExitCode::SUCCESS } else { ExitCode::FAILURE })
}
