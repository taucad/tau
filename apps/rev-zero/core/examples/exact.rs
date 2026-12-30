//! Says how far the triangles of Replicad models are from the exact faces, as a number that is proved, and fails where nothing
//! was found that shows one. `cargo run --release --features replicad --example exact -- <main.ts>...`
//!
//! A part with free-form faces has no number yet. All others have to have one.

use std::path::Path;
use std::process::ExitCode;
use std::time::Instant;

use rev_zero_core::{FaceStray, exact_volume, face_stray, skin_stray};
use rev_zero_replicad::{Engine, Error, Program};

/// Ticks in a millimetre.
const TICKS: f64 = 262_144.0;

fn model(engine: &Engine, path: &str) -> Result<(String, bool), Error> {
    // From the folder above, because some models share a file with those beside them. The library is the app's own.
    let above = Path::new(path).ancestors().nth(2).unwrap_or(Path::new("."));
    let entry = Path::new(path).strip_prefix(above).unwrap_or(Path::new(path)).to_string_lossy();
    let library = Path::new(env!("CARGO_MANIFEST_DIR"));
    let read = |name: &str| {
        let ours = name.find("workshop/").map(|at| library.join(&name[at..]));
        std::fs::read_to_string(above.join(name)).or_else(|e| std::fs::read_to_string(ours.ok_or(e)?)).ok()
    };
    let program = Program::load(&entry, &read)?;
    let model = engine.run(&program, "{}", &|| false)?;
    let shapes: Vec<_> = model.parts.iter().map(|part| &part.shape).collect();
    // As fine as the app shows them.
    let (asked, turn) = ((engine.size(&shapes)? / 8_000.0).clamp(0.001, 50.0), 12_f64.to_radians());
    let (mut most, mut free, mut open, mut spent) = (0_u32, 0, 0, 0.0);
    let (mut skin, mut freely, mut unknown) = (0_u32, 0, 0);
    let (mut measured, mut low, mut high) = (0, 0.0, 0.0);
    for shape in &shapes {
        let mesh = engine.mesh_with_edges(&[*shape], asked, turn, &|| false)?;
        let started = Instant::now();
        match face_stray(&mesh) {
            FaceStray::Within(ticks) => most = most.max(ticks),
            FaceStray::FreeForm => free += 1,
            FaceStray::Open => open += 1,
        }
        if let Some([least, greatest]) = exact_volume(&mesh) {
            measured += 1;
            low += least;
            high += greatest;
        }
        // The skin may stray further than the faces, by its edges.
        for face in skin_stray(&mesh) {
            match face {
                FaceStray::Within(ticks) => skin = skin.max(ticks),
                FaceStray::FreeForm => freely += 1,
                FaceStray::Open => unknown += 1,
            }
        }
        spent += started.elapsed().as_secs_f64() * 1_000.0;
    }
    let known = shapes.len() - free - open;
    let within = if known == 0 { "nothing known".to_owned() } else { format!("within {:.4} mm", f64::from(most) / TICKS) };
    let line = format!("{within}, asked for {asked:.4}; {known} of {} parts, {free} with free-form faces, {open} open; {spent:.1} ms", shapes.len());
    let line = format!("{line}\n    with edges within {:.4} mm, {freely} faces with something free-form, {unknown} open", f64::from(skin) / TICKS);
    let line = format!("{line}\n    {measured} parts hold {low:.3} to {high:.3} mm³");
    Ok((line, open == 0))
}

fn main() -> ExitCode {
    let engine = Engine::default();
    let mut is_fine = true;
    for path in std::env::args().skip(1) {
        let (line, is_known) = model(&engine, &path).unwrap_or_else(|error| (format!("FAILED {error:?}"), false));
        is_fine &= is_known;
        println!("{path}: {line}");
    }
    if is_fine { ExitCode::SUCCESS } else { ExitCode::FAILURE }
}
