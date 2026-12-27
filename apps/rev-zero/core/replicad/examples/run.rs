//! Runs model files, says what each gave, and checks that building it again from nothing gives the
//! same shapes and triangles. `cargo run --release -p rev-zero-replicad --example run -- <main.ts>...`

use std::path::Path;
use std::process::ExitCode;
use std::time::Instant;

use rev_zero_replicad::{Engine, Error, Mesh, Program};

fn main() -> ExitCode {
    let engine = Engine::default();
    let mut good = true;
    for path in std::env::args().skip(1) {
        match model(&engine, &path) {
            Ok((line, repeats)) => {
                good &= repeats;
                println!("{path}: {line}{}", if repeats { "" } else { "; BUILT AGAIN DIFFERENTLY" });
            }
            Err(error) => {
                good = false;
                println!("{path}: FAILED {error:?}");
            }
        }
    }
    if good { ExitCode::SUCCESS } else { ExitCode::FAILURE }
}

fn model(engine: &Engine, path: &str) -> Result<(String, bool), Error> {
    let (folder, entry) = path.rsplit_once('/').unwrap_or((".", path));
    let started = Instant::now();
    let program = Program::load(entry, &|name| std::fs::read_to_string(Path::new(folder).join(name)).ok())?;
    let prepared = milliseconds(started);
    let first = build(engine, &program)?;
    let again = build(engine, &program)?;
    let mut repeats = vec![again.built];
    for _ in 0..4 {
        repeats.push(build(engine, &program)?.built);
    }
    repeats.sort_by(f64::total_cmp);
    let kept = engine.trim(usize::MAX) >> 20;
    engine.trim(0);
    let fresh = build(engine, &program)?;

    let triangles: usize = first.meshes.iter().map(|mesh| mesh.triangles.len()).sum();
    let volume: f64 = first.meshes.iter().map(volume).sum();
    let line = format!(
        "prepared {prepared:.1}, built {:.1}, again {:.1} to {:.1}, mesh {:.1} ms; {} parts, {triangles} triangles, volume {volume:.1}, kept {kept} MB",
        first.built, repeats[0], repeats[4], first.meshed, first.meshes.len(),
    );
    Ok((line, first.same(&again) && first.same(&fresh)))
}

struct Built {
    names: Vec<[u8; 16]>,
    meshes: Vec<Mesh>,
    built: f64,
    meshed: f64,
}

impl Built {
    fn same(&self, other: &Self) -> bool {
        // Points may differ in the last digits: OpenCascade evaluates a spline from where it last was.
        let near = |(p, q): (&[f64; 3], &[f64; 3])| p.iter().zip(q).all(|(p, q)| (p - q).abs() < 1e-9);
        let equal = |(a, b): (&Mesh, &Mesh)| {
            a.triangles == b.triangles && a.points.len() == b.points.len() && a.points.iter().zip(&b.points).all(near)
        };
        self.names == other.names && self.meshes.len() == other.meshes.len() && self.meshes.iter().zip(&other.meshes).all(equal)
    }
}

fn build(engine: &Engine, program: &Program) -> Result<Built, Error> {
    let started = Instant::now();
    let model = engine.run(program, "{}", &|| false)?;
    let built = milliseconds(started);
    let started = Instant::now();
    // As fine as the app shows it.
    let size = engine.size(&model.parts.iter().map(|part| &part.shape).collect::<Vec<_>>())?;
    let (stray, turn) = (size / 8_000.0, 12_f64.to_radians());
    let meshes = model.parts.iter().map(|part| engine.mesh(&[&part.shape], stray, turn, &|| false));
    let meshes = meshes.collect::<Result<_, _>>()?;
    let names = model.parts.iter().map(|part| part.name).collect();
    Ok(Built { names, meshes, built, meshed: milliseconds(started) })
}

fn milliseconds(from: Instant) -> f64 {
    from.elapsed().as_secs_f64() * 1e3
}

fn volume(mesh: &Mesh) -> f64 {
    let corners = mesh.triangles.iter().map(|t| t.map(|i| mesh.points[i as usize]));
    corners.map(|[a, b, c]| {
        (a[0] * (b[1] * c[2] - b[2] * c[1]) + a[1] * (b[2] * c[0] - b[0] * c[2]) + a[2] * (b[0] * c[1] - b[1] * c[0])) / 6.0
    }).sum()
}
