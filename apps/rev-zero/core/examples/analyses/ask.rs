//! Asks as the app does: the engine draws the model from its source, and the desk answers the study.

use std::collections::BTreeMap;
use std::path::Path;

use rev_zero_core::*;

pub type Error = Box<dyn std::error::Error>;

/// What the app gives a desk on a phone of 4 GB, or less.
const BYTES: u64 = 600_000_000;

fn drawn(entry: &str, files: Vec<ProjectFile>) -> Result<Vec<StudyPlacedPart>, Error> {
    let source = files.iter().find(|file| file.path == entry).and_then(|file| file.bytes.clone()).ok_or("no model")?;
    let engine = Engine::new(256 << 20, None);
    engine.set_entry(entry.into());
    engine.set_files(files);
    let build = engine.build(String::from_utf8(source)?, vec![], vec![])?;
    if let Some(problem) = build.warnings.iter().chain(&build.degradations).next() {
        return Err(problem.to_string().into());
    }
    // A mesh is handed out once, and parts that are alike share it.
    let mut meshes: BTreeMap<_, PartMesh> = BTreeMap::new();
    let placed = build.instances.iter().map(|instance| {
        if let Some(mesh) = engine.take_mesh(instance.mesh_key) {
            meshes.insert(instance.mesh_key, mesh);
        }
        let mesh = meshes.get(&instance.mesh_key).ok_or("a part has no mesh")?.clone();
        Ok(StudyPlacedPart { mesh, transform: instance.transform.clone(), name: instance.name.clone(), material: instance.material.clone(), circuits: build.circuits.clone() })
    });
    placed.collect()
}

/// A part by its name, its material and its source in OpenSCAD.
pub fn part(name: &str, material: &str, source: &str) -> Result<Vec<StudyPlacedPart>, Error> {
    let file = ProjectFile { path: "main.scad".into(), bytes: Some(source.into()) };
    let mut parts = drawn("main.scad", vec![file])?;
    for part in &mut parts {
        (part.name, part.material) = (Some(name.into()), Some(material.into()));
    }
    Ok(parts)
}

/// What a study finds, by its word.
pub fn ask(parts: Vec<StudyPlacedPart>, study: &str, word: &str) -> Result<(f64, StudyUnit), Error> {
    ask_within(BYTES, parts, study, word)
}

/// The same on the grid that fits so many bytes.
pub fn ask_within(bytes: u64, parts: Vec<StudyPlacedPart>, study: &str, word: &str) -> Result<(f64, StudyUnit), Error> {
    found(bytes, parts, study, word)?.into_iter().next().ok_or_else(|| format!("nothing was found of {word}").into())
}

/// What it finds by that word in every mix of the loads.
pub fn every(parts: Vec<StudyPlacedPart>, study: &str, word: &str) -> Result<Vec<(f64, StudyUnit)>, Error> {
    found(BYTES, parts, study, word)
}

/// What a study finds of a circuit board, by its word.
pub fn on_board(wiring: &str, study: &str, word: &str) -> Result<(f64, StudyUnit), Error> {
    let board = StudyPlacedPart { circuits: vec![wiring.into()], ..part("Board", "fr4", "cube([20, 10, 1.6]);")?.remove(0) };
    let outcome = StudyDesk::new(BYTES).answer(study_from_json(study.into())?, vec![board])?;
    outcome.findings.iter().find(|finding| finding.name == word).map(|finding| (finding.value, finding.unit)).ok_or_else(|| format!("nothing was found of {word}").into())
}

/// All that a study says.
pub fn answered(parts: Vec<StudyPlacedPart>, study: &str) -> Result<StudyOutcome, Error> {
    outcome(BYTES, parts, study)
}

fn outcome(bytes: u64, parts: Vec<StudyPlacedPart>, study: &str) -> Result<StudyOutcome, Error> {
    Ok(StudyDesk::new(bytes).answer(study_from_json(study.into())?, parts)?)
}

fn found(bytes: u64, parts: Vec<StudyPlacedPart>, study: &str, word: &str) -> Result<Vec<(f64, StudyUnit)>, Error> {
    Ok(outcome(bytes, parts, study)?.findings.iter().filter(|finding| finding.name == word).map(|finding| (finding.value, finding.unit)).collect())
}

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

/// Every study of an example of the app, with its name.
pub fn example(folder: &Path) -> Result<Vec<(String, StudyOutcome)>, Error> {
    let mut files = vec![];
    read(folder, folder, &mut files)?;
    files.sort_by(|a, b| a.path.cmp(&b.path));
    let studies: Vec<_> = files.iter().filter(|file| file.path.starts_with("studies/")).filter_map(|file| file.bytes.clone()).collect();
    let name = folder.file_name().unwrap_or_default().to_string_lossy();
    let entry = [format!("{name}.usda"), "main.scad".into(), "main.circuit.json".into()].into_iter().find(|entry| files.iter().any(|file| file.path == *entry)).ok_or("no model")?;
    let parts = drawn(&entry, files)?;
    let desk = StudyDesk::new(BYTES);
    let answers = studies.into_iter().map(|text| {
        let study = study_from_json(String::from_utf8(text)?)?;
        Ok((study.name.clone(), desk.answer(study, parts.clone())?))
    });
    answers.collect()
}
