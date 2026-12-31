//! Runs model files, says what each gave, and checks that building it again from nothing gives the
//! same shapes and triangles, and that every part is where its copy of a shape is put. `cargo run --release -p rev-zero-replicad --example run -- <main.ts>...`
//!
//! `--values <file>` before a model gives it those values, as JSON: `{ "length": 20 }`. Without it a model has its own.

use std::hash::{Hash as _, Hasher as _};
use std::path::Path;
use std::process::ExitCode;
use std::time::Instant;

use rev_zero_replicad::{Engine, Error, Mesh, Piece, Program, Shape};

fn main() -> ExitCode {
    let engine = Engine::default();
    let mut good = true;
    let mut values = "{}".to_owned();
    let mut words = std::env::args().skip(1);
    while let Some(path) = words.next() {
        if path == "--values" {
            let file = words.next().unwrap_or_default();
            values = match std::fs::read_to_string(&file) {
                Ok(text) => text,
                Err(error) => {
                    eprintln!("--values {file}: {error}");
                    return ExitCode::from(2);
                }
            };
            continue;
        }
        let given = std::mem::replace(&mut values, "{}".to_owned());
        match model(&engine, &path, &given) {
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

fn model(engine: &Engine, path: &str, values: &str) -> Result<(String, bool), Error> {
    let (folder, entry) = path.rsplit_once('/').unwrap_or((".", path));
    let started = Instant::now();
    let program = Program::load(entry, &|name| std::fs::read_to_string(Path::new(folder).join(name)).ok())?;
    let prepared = milliseconds(started);
    let first = build(engine, &program, values)?;
    let again = build(engine, &program, values)?;
    let mut repeats = vec![again.built];
    for _ in 0..4 {
        repeats.push(build(engine, &program, values)?.built);
    }
    repeats.sort_by(f64::total_cmp);
    let kept = engine.trim(usize::MAX) >> 20;
    engine.trim(0);
    let fresh = build(engine, &program, values)?;

    let triangles: usize = first.meshes.iter().map(|mesh| mesh.triangles.len()).sum();
    let volume: f64 = first.meshes.iter().map(volume).sum();
    let line = format!(
        "prepared {prepared:.1}, built {:.1}, again {:.1} to {:.1}, mesh {:.1} ms; {} parts, {triangles} triangles, volume {volume:.1}, kept {kept} MB",
        first.built, repeats[0], repeats[4], first.meshed, first.meshes.len(),
    );
    let line = format!("{line}, sum {:016x}", sum(&first.meshes));
    let (shapes, strays) = copies(engine, &program, values)?;
    let line = format!("{line}, {shapes} different shapes{}", if strays == 0 { String::new() } else { format!("; {strays} PARTS ARE NOT WHERE THEY SHOULD BE") });
    let sides = if program.may_be_flat() { engine.sides(&program, values, &|| false)? } else { Vec::new() };
    let sides: Vec<_> = sides.into_iter().flatten().map(|[x, y, z]| format!("{x:.3} x {y:.3} x {z:.3}")).collect();
    let line = if sides.is_empty() { line } else { format!("{line}, cut from {} mm", sides.join(", ")) };
    Ok((line, first.same(&again) && first.same(&fresh) && strays == 0))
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

fn build(engine: &Engine, program: &Program, values: &str) -> Result<Built, Error> {
    let started = Instant::now();
    let model = engine.run(program, values, &|| false)?;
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

/// How many shapes the parts are copies of, and how many parts do not have the box and the volume of their copies.
fn copies(engine: &Engine, program: &Program, values: &str) -> Result<(usize, usize), Error> {
    let model = engine.run(program, values, &|| false)?;
    let mesh = |shape: &Shape| engine.mesh(&[shape], 0.05, 0.2, &|| false);
    let put = |pieces: &[Piece]| -> Result<Mesh, Error> {
        let mut all = Mesh::default();
        for piece in pieces {
            let [x, y, z] = piece.placed;
            let mirrors = x[0] * (y[1] * z[2] - y[2] * z[1]) - x[1] * (y[0] * z[2] - y[2] * z[0])
                + x[2] * (y[0] * z[1] - y[1] * z[0]) < 0.0;
            let one = mesh(&piece.shape)?;
            let first = all.points.len() as u32;
            let to = |p: &[f64; 3]| piece.placed.map(|row| row[0] * p[0] + row[1] * p[1] + row[2] * p[2] + row[3]);
            all.points.extend(one.points.iter().map(to));
            all.triangles.extend(one.triangles.iter().map(|[a, b, c]| if mirrors { [a, c, b] } else { [a, b, c] }.map(|i| i + first)));
        }
        Ok(all)
    };
    let mut names = std::collections::HashSet::new();
    let mut strays = 0;
    for part in &model.parts {
        let own = mesh(&part.shape)?;
        let near = |other: &Mesh| {
            let (a, b) = (bounds(&own), bounds(other));
            a.iter().zip(&b).all(|(a, b)| (a - b).abs() < 0.1) && (volume(&own) - volume(other)).abs() <= 2e-3 * volume(&own).abs() + 1e-6
        };
        names.insert(part.whole.name);
        let is_right = near(&put(std::slice::from_ref(&part.whole))?) && (part.pieces.is_empty() || near(&put(&part.pieces)?));
        strays += usize::from(!is_right);
    }
    Ok((names.len(), strays))
}

fn bounds(mesh: &Mesh) -> [f64; 6] {
    let mut bounds = [f64::INFINITY; 6];
    for point in &mesh.points {
        for axis in 0..3 {
            bounds[axis] = bounds[axis].min(point[axis]);
            bounds[axis + 3] = bounds[axis + 3].min(-point[axis]);
        }
    }
    bounds
}

/// One number for all the triangles, to see whether a change of OpenCascade changed any.
fn sum(meshes: &[Mesh]) -> u64 {
    let mut hasher = std::hash::DefaultHasher::new();
    for mesh in meshes {
        // To a tenth of a nanometre, for the reason `same` gives.
        mesh.points.iter().flatten().for_each(|c| ((c * 1e7).round() as i64).hash(&mut hasher));
        mesh.triangles.hash(&mut hasher);
    }
    hasher.finish()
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
