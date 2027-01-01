//! Builds a folder the way the app builds a project, and says what was reused.
//!
//! `cargo run --release --example project -- <folder> [entry] [--watch] [--inspect] [--full] [--weigh] [--bom] [--bom-table <file>] [--trials] [--for <design>] [--make <part>=<way>]... [<name>=<value>...] [--export <file>]`

use std::collections::BTreeMap;
use std::path::Path;
use std::time::Duration;

use rev_zero_core::{
    Design, Engine, ExportFormat, ParameterOverride, ProjectFile, Ways, control_trials, part_way_named, trial_finding,
    weight_claim, worked_words,
};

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
    let mut arguments: Vec<String> = std::env::args().skip(1).collect();
    let table = arguments.iter().position(|a| a == "--bom-table").and_then(|at| arguments.drain(at..(at + 2).min(arguments.len())).nth(1));
    let export = arguments.iter().position(|a| a == "--export").map(|at| arguments.drain(at..).nth(1));
    let design = arguments.iter().position(|a| a == "--for").and_then(|at| arguments.drain(at..(at + 2).min(arguments.len())).nth(1));
    let design = design.map(|name| match name.as_str() {
        "3d-printing" => Design::Printing,
        "resin-printing" => Design::Resin,
        "sheet-metal" => Design::SheetMetal,
        "cnc-machining" => Design::Machining,
        "woodworking" => Design::Woodworking,
        _ => Design::Realistic,
    });
    let mut picked = std::collections::HashMap::new();
    while let Some(at) = arguments.iter().position(|a| a == "--make") {
        let said = arguments.drain(at..(at + 2).min(arguments.len())).nth(1).unwrap_or_default();
        let (part, way) = said.split_once('=').ok_or("say --make <part>=<way>")?;
        picked.insert(format!("piece:{part}"), part_way_named(way).ok_or("there is no such way")?);
    }
    let ways = Ways { design: design.unwrap_or(Design::Realistic), picked };
    let export = export.map(|file| file.ok_or("name a file to export to")).transpose()?;
    let set: Vec<ParameterOverride> = arguments
        .extract_if(.., |a| !a.starts_with("--") && a.contains('='))
        .filter_map(|a| a.split_once('=').map(|(n, v)| ParameterOverride { name: n.to_owned(), literal: v.to_owned() }))
        .collect();
    let watch = arguments.iter().any(|a| a == "--watch");
    let inspect = arguments.iter().any(|a| a == "--inspect");
    let full = arguments.iter().any(|a| a == "--full") || design.is_some() || !ways.picked.is_empty();
    let trials = arguments.iter().any(|a| a == "--trials");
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
            if known.is_empty() {
                for control in engine.controls(text.clone(), Vec::new()).ok_or("the parameters cannot be read")? {
                    let about = control.summary.map(|text| format!(", {text}")).unwrap_or_default();
                    println!("  {} = {}: {:?}{about}", control.name, control.literal, control.control);
                }
            }
            if let Some(file) = &export {
                let format = match file.rsplit_once('.').map(|(_, ending)| ending) {
                    Some("usdz") => ExportFormat::Usdz,
                    Some("xml") => ExportFormat::Mjcf,
                    Some("3mf") => ExportFormat::ThreeMf,
                    Some("obj") => ExportFormat::Obj,
                    Some("step" | "stp") => ExportFormat::Step,
                    Some("dxf") => ExportFormat::Dxf,
                    _ => ExportFormat::Stl,
                };
                std::fs::write(file, engine.export(text.clone(), set.clone(), format)?)?;
            }
            if inspect {
                let started = std::time::Instant::now();
                let found = engine.inspect(text.clone(), set.clone(), None, Some(ways.clone()), full)?;
                let first = started.elapsed();
                engine.inspect(text.clone(), set.clone(), None, Some(ways.clone()), full)?;
                println!("checked in {first:.1?}, and again in {:.1?}", started.elapsed() - first);
                println!("{}", found.summary);
                found.findings.iter().for_each(|f| println!("  {:?}: {}", f.weight, f.text));
                found.making.iter().for_each(|text| println!("  To make it: {text}"));
            }
            if arguments.iter().any(|a| a == "--weigh") {
                let started = std::time::Instant::now();
                let found = engine.weigh(text.clone(), set.clone(), ways.clone())?;
                for part in &found.parts {
                    let name = part.name.as_deref().unwrap_or("the model");
                    let material = part.material.as_deref().unwrap_or("no material");
                    let own = if part.is_own_way { ", of its own" } else { "" };
                    println!("  {name}: {material}, {:?}{own}, {:?}, takes {:?} {}", part.way, part.weight, part.taken, part.gap.map(|gap| format!("{gap:?}")).unwrap_or_default());
                }
                println!("weight: {:?}, {:?}, in {:?}", found.whole, weight_claim(found.whole), started.elapsed());
                println!("takes: {:?}", found.taken);
            }
            if arguments.iter().any(|a| a == "--bom") {
                let started = std::time::Instant::now();
                let list = engine.bom(text.clone(), set.clone(), files.get("bom.json").cloned(), ways.design)?;
                println!("bom: {}", serde_json::to_string_pretty(&serde_json::from_str::<serde_json::Value>(&list.json)?)?);
                println!("{} lines in {:.1?}", list.entries.len(), started.elapsed());
                if let Some(file) = &table {
                    std::fs::write(file, rev_zero_core::bom_table(&list, "project"))?;
                }
            }
            if trials {
                let controls = engine.controls(text.clone(), Vec::new()).unwrap_or_default();
                let before = engine.inspect(text.clone(), set.clone(), None, Some(ways.clone()), full)?;
                for trial in control_trials(controls.clone(), set.clone()) {
                    let mut values: Vec<_> = set.iter().filter(|value| value.name != trial.name).cloned().collect();
                    values.push(trial.clone());
                    let started = std::time::Instant::now();
                    match engine.inspect(text.clone(), values, None, None, false) {
                        Ok(after) => {
                            let found = trial_finding(controls.clone(), trial.clone(), before.clone(), after);
                            println!("  tried {} = {} in {:.0?}", trial.name, trial.literal, started.elapsed());
                            found.iter().for_each(|f| println!("    {}", f.text));
                        }
                        Err(error) => println!("  {} = {}: {error}", trial.name, trial.literal),
                    }
                }
            }
            match engine.build(text.clone(), set.clone(), held.clone()) {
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
                    for part in &build.parts {
                        println!("  part {} × {}: {}", part.title, part.names.len(), part.names.join(", "));
                    }
                    for h in &build.handles {
                        let (way, parts) = (if h.turns { "turns" } else { "slides" }, h.parts.join(", "));
                        println!("  a hand on {parts} {way} {} ({} to {})", h.control, h.min, h.max);
                    }
                    for problem in build.warnings.iter().chain(&build.degradations) {
                        println!("  ! {problem}");
                    }
                    held.extend(build.instances.iter().map(|i| i.mesh_key).filter(|k| engine.take_mesh(*k).is_some()));
                }
                Err(error) => println!("  {error}"),
            }
            // After the build, because some of it is measured on the finished model.
            let facts = engine.facts(text, set.clone());
            for worked in facts.worked {
                println!("  {} is {}", worked.name.clone(), worked_words(worked, ".".into()).text);
            }
            for rule in facts.rules {
                println!("  {}: {}", if rule.holds { "holds" } else { "does not hold" }, rule.name);
            }
            for limit in facts.limits {
                println!("  {} at {} {} because of: {}", limit.parameter, if limit.is_most { "most" } else { "least" }, limit.at, limit.rule);
            }
            known = files;
        }
        if !watch {
            return Ok(());
        }
        std::thread::sleep(Duration::from_millis(100));
    }
}
