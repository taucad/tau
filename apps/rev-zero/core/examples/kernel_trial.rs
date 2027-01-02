//! Times models with both kernels as Settings does on a device, and prints the same lines.
//!
//! `cargo run --release --features replicad --example kernel_trial -- <folder>/main.ts...`
//!
//! `LOOKS=SolidGrad,OneRate` does only those.

use std::path::Path;
use std::process::ExitCode;
use std::time::Instant;

use rev_zero_core::{KernelTrial, ProjectFile, kernel_looks};

type Error = Box<dyn std::error::Error>;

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

fn time(path: &Path) -> Result<bool, Error> {
    let folder = path.parent().ok_or("no folder")?;
    let entry = path.file_name().and_then(|name| name.to_str()).ok_or("no name")?;
    let mut files = Vec::new();
    gather(folder, folder, &mut files)?;
    let trial = KernelTrial::new(files, entry.to_owned());
    let mut is_right = true;
    let wanted = std::env::var("LOOKS").ok();
    for look in kernel_looks() {
        if wanted.as_ref().is_some_and(|wanted| !wanted.split(',').any(|it| it == format!("{look:?}"))) {
            continue;
        }
        for line in trial.look(look)? {
            is_right &= !line.contains("WRONG");
            println!("{line}");
        }
    }
    Ok(is_right)
}

fn main() -> ExitCode {
    let mut is_right = true;
    for path in std::env::args().skip(1) {
        println!("{path}");
        let began = Instant::now();
        match time(Path::new(&path)) {
            Ok(right) => is_right &= right,
            Err(error) => {
                println!("does not work: {error}");
                is_right = false;
            }
        }
        println!("  {:.1} s in all\n", began.elapsed().as_secs_f64());
    }
    if is_right { ExitCode::SUCCESS } else { ExitCode::FAILURE }
}
