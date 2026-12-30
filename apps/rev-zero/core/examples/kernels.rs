//! Builds models of exact shapes with both kernels, and compares what each says the parts' volumes are (D477).
//!
//! `cargo run --release --features replicad --example kernels -- <model.ts>...`
//!
//! A model that `SolidGrad` cannot build is said and is no failure, because it says so to a person too. A volume that
//! differs is one.

use std::path::Path;
use std::process::ExitCode;
use std::time::Instant;

use rev_zero_core::{Engine, Maker, ProjectFile, exact_text};

type Error = Box<dyn std::error::Error>;

/// Replicad works its volumes out in steps, and is itself up to this far off on a twisted wall.
const APART: f64 = 2e-4;

struct Told {
    volumes: Vec<f64>,
    triangles: u64,
    milliseconds: f64,
}

fn build(path: &Path, maker: Maker) -> Result<Told, Error> {
    let folder = path.parent().ok_or("no folder")?;
    let model = path.file_stem().and_then(|name| name.to_str()).ok_or("no name")?;
    // The volumes come from the kernel's own exact shapes, not from the triangles.
    let text = format!(
        "import {{ measureVolume }} from 'replicad';
import * as all from './{model}';
export const defaultParams = (all as any).defaultParams;
export default function main(p: any) {{
  const made = ((all as any).default ?? (all as any).main)(p);
  for (const one of [made?.shapes ?? made].flat(Infinity)) console.log(`Volume ${{measureVolume(one.shape ?? one)}}`);
  return made;
}}
"
    );
    let entry = "both-kernels.ts";
    let text = exact_text(text, None, maker);
    let mut files = vec![ProjectFile { path: entry.to_owned(), bytes: Some(text.clone().into_bytes()) }];
    gather(folder, folder, &mut files)?;
    let engine = Engine::new(256 << 20, None);
    engine.set_entry(entry.to_owned());
    engine.set_files(files);
    let started = Instant::now();
    let build = engine.build(text, Vec::new(), Vec::new())?;
    let milliseconds = started.elapsed().as_secs_f64() * 1e3;
    let volumes = build.echoes.iter().filter_map(|line| line.strip_prefix("Volume ")?.parse().ok()).collect();
    Ok(Told { volumes, triangles: build.triangle_count.into(), milliseconds })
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
        let usual = match build(Path::new(&path), Maker::Replicad) {
            Ok(usual) => usual,
            Err(error) => {
                println!("{path}: Replicad does not build it: {error}");
                agree = false;
                continue;
            }
        };
        let second = match build(Path::new(&path), Maker::SolidGrad) {
            Ok(second) => second,
            Err(error) => {
                println!("{path}: not with SolidGrad: {error}");
                continue;
            }
        };
        let apart = usual.volumes.iter().zip(&second.volumes).map(|(a, b)| (a - b).abs() / a.abs().max(1e-9)).fold(0.0, f64::max);
        let is_same = !usual.volumes.is_empty() && usual.volumes.len() == second.volumes.len() && apart <= APART;
        agree &= is_same;
        println!(
            "{path}: {} volumes, at most {:.4}% apart{}; Replicad {:.0} ms and {} triangles, SolidGrad {:.0} ms and {}",
            usual.volumes.len(),
            apart * 100.0,
            if is_same { "" } else { ", THEY DIFFER" },
            usual.milliseconds,
            usual.triangles,
            second.milliseconds,
            second.triangles,
        );
    }
    if agree { ExitCode::SUCCESS } else { ExitCode::FAILURE }
}
