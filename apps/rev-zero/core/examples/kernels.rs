//! Builds models of exact shapes with both kernels, and compares what each says the parts' volumes are (D477, D479).
//!
//! `cargo run --release --features replicad --example kernels -- <model.ts>...`
//!
//! A model that `SolidGrad` cannot build is said and is no failure, because it says so to a person too. A volume that
//! differs is one.

use std::path::Path;
use std::process::ExitCode;
use std::time::Instant;

use rev_zero_core::{Agreement, Engine, ProjectFile, SecondOpinion};

type Error = Box<dyn std::error::Error>;

fn build(path: &Path) -> Result<SecondOpinion, Error> {
    let folder = path.parent().ok_or("no folder")?;
    let entry = path.file_name().and_then(|name| name.to_str()).ok_or("no name")?;
    let mut files = Vec::new();
    gather(folder, folder, &mut files)?;
    let engine = Engine::new(256 << 20, None);
    engine.set_entry(entry.to_owned());
    engine.set_files(files);
    Ok(engine.second_opinion(std::fs::read_to_string(path)?, Vec::new())?)
}

fn gather(root: &Path, folder: &Path, files: &mut Vec<ProjectFile>) -> Result<(), Error> {
    for entry in std::fs::read_dir(folder)? {
        let path = entry?.path();
        if path.is_dir() {
            gather(root, &path, files)?;
        } else if path.extension().is_some_and(|ending| ending == "ts") {
            let name = path.strip_prefix(root)?.to_string_lossy().replace('\\', "/");
            files.push(ProjectFile { path: name, bytes: Some(std::fs::read(&path)?) });
        }
    }
    Ok(())
}

fn main() -> ExitCode {
    let mut agree = true;
    for path in std::env::args().skip(1) {
        let started = Instant::now();
        let made = match build(Path::new(&path)) {
            Ok(made) => made,
            Err(error) => {
                println!("{path}: does not build: {error}");
                agree = false;
                continue;
            }
        };
        let seconds = started.elapsed().as_secs_f64();
        if let Some(gap) = made.gap {
            println!("{path}: not with {:?}: {gap}; {seconds:.1} s", made.second);
            continue;
        }
        let apart = made.parts.iter().map(|part| (part.first - part.second).abs() / part.first.abs().max(1e-9)).fold(0.0, f64::max);
        agree &= made.whole == Agreement::Same;
        println!("{path}: {:?}, {} volumes, at most {:.4}% apart; {seconds:.1} s", made.whole, made.parts.len(), apart * 100.0);
        for part in made.parts.iter().filter(|part| part.agreement != Agreement::Same) {
            println!("  {}: {} mm³ and {} mm³", part.title, part.first, part.second);
        }
    }
    if agree { ExitCode::SUCCESS } else { ExitCode::FAILURE }
}
