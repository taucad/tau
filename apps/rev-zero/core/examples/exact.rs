//! Says how far the triangles of Replicad models are from the exact faces, as a number that is proved, and fails where nothing
//! was found that shows one. `cargo run --release --features replicad --example exact -- <main.ts>...`
//!
//! A part with free-form faces has no number yet. All others have to have one.
//!
//! First it checks claims about a bearing whose exact shape is known: what is true of that has to be told, and what is false of it
//! must not be. With `--claims` it makes some up about each model that is named, and says how much of its exact shape is known.

use std::path::Path;
use std::process::ExitCode;
use std::time::Instant;

use rev_zero_core::{CheckedClaim, Claim, ClaimAnswer, ClaimKind, ClaimRegion, ExactClaim, FaceStray, ProjectFile, claims_told, exact_volume, face_stray, skin_stray};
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

const BEARING: &str = "
import { makeBox, makeCylinder, makeSphere } from 'replicad';
export const defaultParams = { bore: 20, thick: 12, high: 36 };
export default function main({ bore, thick, high }: typeof defaultParams) {
  const block = makeBox([-40, -thick / 2, 0], [40, thick / 2, high]);
  const hole = makeCylinder(bore / 2, 2 * thick, [0, -thick, high / 2], [0, 1, 0]);
  return [block.cut(hole), makeSphere(8).translate([0, 0, 60])];
}
";

const LOFTED: &str = "
import { drawCircle, drawRectangle } from 'replicad';
export const defaultParams = { size: 20 };
export default function main({ size }: typeof defaultParams) {
  return drawRectangle(size, size).sketchOnPlane('XY').loftWith(drawCircle(size / 3).sketchOnPlane('XY', 30));
}
";

fn words(text: &str) -> Vec<String> {
    text.split_whitespace().map(str::to_owned).collect()
}

fn check(text: &str, claims: Vec<Claim>, files: Vec<ProjectFile>) -> Result<Vec<CheckedClaim>, String> {
    let engine = rev_zero_core::Engine::new(256 << 20, None);
    engine.set_entry("main.ts".to_owned());
    engine.set_files(files);
    engine.check_claims(text.to_owned(), Vec::new(), claims, false).map_err(|error| error.to_string())
}

/// Claims about shapes that are known, with what is true of the exact one. The last number is the widest border that will do, and
/// none where the exact shape does not keep the claim.
fn known() -> bool {
    use ClaimKind::{Free, Solid, Weighs, Within};
    let block = |from: &str, to: &str| ClaimRegion::Box { from: words(from), to: words(to) };
    let rod = |diameter: &str| ClaimRegion::Rod { from: words("0 -10 high/2"), to: words("0 10 high/2"), diameter: diameter.to_owned() };
    let wall = |diameter: &str, hole: &str| ClaimRegion::Tube {
        from: words("0 -thick/2 high/2"),
        to: words("0 thick/2 high/2"),
        diameter: diameter.to_owned(),
        hole: hole.to_owned(),
    };
    let ball = |diameter: &str| ClaimRegion::Ball { center: words("0 0 60"), diameter: diameter.to_owned() };
    let volume = |least: &str, most: &str| ClaimRegion::Volume { least: least.to_owned(), most: most.to_owned() };
    let cases = [
        ("the wall round the bore", Solid, wall("bore + 15", "bore"), Some(0.01)),
        ("the wall up to the top", Solid, wall("bore + 16", "bore"), Some(0.01)),
        ("a wall that is too thick", Solid, wall("bore + 16.1", "bore"), None),
        ("a wall that begins in the bore", Solid, wall("bore + 15", "bore - 0.5"), None),
        ("a shaft fits", Free, rod("bore - 0.3"), Some(0.01)),
        ("a thicker shaft fits", Free, rod("bore - 0.02"), Some(0.02)),
        ("a shaft that is too thick", Free, rod("bore + 0.1"), None),
        ("the block is full up to its skin", Solid, block("-40 -thick/2 0", "-bore/2 thick/2 high"), Some(0.01)),
        ("the ball", Solid, ball("15.5"), Some(0.01)),
        ("a larger ball", Solid, ball("16.05"), None),
        ("all of it is within", Within, block("-40 -8 0", "40 8 68"), Some(0.02)),
        ("all of it is within less", Within, block("-40 -8 0", "40 8 67.9"), None),
        ("nothing beside it", Free, block("41 -5 0", "50 5 30"), Some(0.01)),
    ];
    let mut is_fine = true;
    let claims = cases.iter().map(|(name, kind, region, _)| Claim { name: (*name).to_owned(), kind: *kind, region: region.clone() });
    // 80 by 12 by 36 without a bore of 20, and a ball of 16.
    let volume_is = 34_560.0 - 1_200.0 * std::f64::consts::PI + 2_048.0 / 3.0 * std::f64::consts::PI;
    let claims = claims.chain([Claim { name: "its volume".to_owned(), kind: Weighs, region: volume("32900", "33000") }]).collect();
    let started = Instant::now();
    let checked = check(BEARING, claims, Vec::new()).unwrap_or_else(|error| panic!("the bearing: {error}"));
    println!("{}\n    {:.0} ms", claims_told(checked.clone()).person, started.elapsed().as_secs_f64() * 1_000.0);
    for ((name, .., most), one) in cases.iter().zip(&checked) {
        let is_right = match (&one.exact, most) {
            (Some(ExactClaim::Within { by }), Some(most)) => by <= most,
            (None | Some(ExactClaim::Unknown { .. }), None) => true,
            _ => false,
        };
        if !is_right {
            println!("WRONG {name}: {:?}, {:?}", one.answer, one.exact);
            is_fine = false;
        }
    }
    let is_there = matches!(checked.last().and_then(|one| one.exact.as_ref()), Some(ExactClaim::Volume { least, most }) if *least <= volume_is && volume_is <= *most && most - least < 50.0);
    if !is_there {
        println!("WRONG its volume: {:?}, and it is {volume_is}", checked.last());
    }
    let lofted = check(LOFTED, vec![Claim { name: "a loft".to_owned(), kind: Solid, region: block("-2 -2 1", "2 2 29") }], Vec::new());
    let is_open = matches!(&lofted, Ok(all) if matches!(&all[0].exact, Some(ExactClaim::Unknown { reason }) if reason.contains("free-form")) && all[0].answer == ClaimAnswer::Kept);
    if !is_open {
        println!("WRONG a loft: {lofted:?}");
    }
    is_fine && is_there && is_open
}

/// Claims about any model, made up from its size: within it, its volume, and balls of material and of air all over.
fn made_up(path: &str) -> Result<String, String> {
    use ClaimKind::{Free, Solid, Weighs, Within};
    let folder = Path::new(path).parent().unwrap_or(Path::new("."));
    let mut files = Vec::new();
    // Some models share a file with those beside them, so the folder above is looked in as well.
    for (at, inside) in [(folder, ""), (folder.parent().unwrap_or(folder), "../")] {
        for entry in std::fs::read_dir(at).map_err(|error| error.to_string())?.flatten() {
            let name = entry.file_name().to_string_lossy().into_owned();
            if name.ends_with(".ts") {
                files.push(ProjectFile { path: format!("{inside}{name}"), bytes: std::fs::read(entry.path()).ok() });
            }
        }
    }
    let text = std::fs::read_to_string(path).map_err(|error| error.to_string())?;
    let engine = rev_zero_core::Engine::new(256 << 20, None);
    engine.set_entry("main.ts".to_owned());
    engine.set_files(files.clone());
    let seen = engine.inspect(text.clone(), Vec::new(), None, None, true).map_err(|error| error.to_string())?;
    let side = |axis: usize| {
        let low = seen.parts.iter().map(|part| part.min[axis]).fold(f64::INFINITY, f64::min);
        (low, seen.parts.iter().map(|part| part.max[axis]).fold(f64::NEG_INFINITY, f64::max))
    };
    let sides = [side(0), side(1), side(2)];
    let written = |by: f64| {
        let end = |of: fn(&(f64, f64), f64) -> f64| sides.iter().map(|side| of(side, by).to_string()).collect();
        ClaimRegion::Box { from: end(|side, by| side.0 - by), to: end(|side, by| side.1 + by) }
    };
    let mut claims = vec![
        Claim { name: "within".to_owned(), kind: Within, region: written(0.01) },
        Claim { name: "volume".to_owned(), kind: Weighs, region: ClaimRegion::Volume { least: "0".to_owned(), most: "1e12".to_owned() } },
    ];
    let small = sides.iter().map(|(low, high)| high - low).fold(f64::INFINITY, f64::min);
    for place in 0..125 {
        let at = |axis: usize, step: usize| sides[axis].0 + (sides[axis].1 - sides[axis].0) * ((place / step % 5) as f64 + 0.5) / 5.0;
        let center = vec![at(0, 1).to_string(), at(1, 5).to_string(), at(2, 25).to_string()];
        let diameter = (small / [8.0, 20.0][place % 2]).to_string();
        for kind in [Solid, Free] {
            claims.push(Claim { name: "ball".to_owned(), kind, region: ClaimRegion::Ball { center: center.clone(), diameter: diameter.clone() } });
        }
    }
    let started = Instant::now();
    let checked = check(&text, claims, files)?;
    let took = started.elapsed().as_secs_f64();
    let balls = || checked[2..].iter().filter(|one| one.answer == ClaimAnswer::Kept);
    let mut borders: Vec<f64> = balls().filter_map(|one| if let Some(ExactClaim::Within { by }) = one.exact { Some(by) } else { None }).collect();
    borders.sort_by(f64::total_cmp);
    let why = checked.iter().find_map(|one| if let Some(ExactClaim::Unknown { reason }) = &one.exact { Some(reason.as_str()) } else { None });
    Ok(format!(
        "of {} balls {} are proved for the exact shape, within {:.4} mm for half and {:.4} for all; within {:?}; volume {:?}; {:?}; {took:.1} s{}",
        balls().count(),
        borders.len(),
        borders.get(borders.len() / 2).unwrap_or(&f64::NAN),
        borders.last().unwrap_or(&f64::NAN),
        checked[0].exact,
        checked[1].exact,
        checked[1].answer,
        why.map(|why| format!("; {why}")).unwrap_or_default(),
    ))
}

fn main() -> ExitCode {
    let engine = Engine::default();
    let mut is_fine = known();
    let paths = || std::env::args().skip(1).filter(|word| word != "--claims");
    if std::env::args().any(|word| word == "--claims") {
        for path in paths() {
            println!("{path}: {}", made_up(&path).unwrap_or_else(|error| format!("FAILED {}", error.chars().take(150).collect::<String>())));
        }
        return if is_fine { ExitCode::SUCCESS } else { ExitCode::FAILURE };
    }
    for path in paths() {
        let (line, is_known) = model(&engine, &path).unwrap_or_else(|error| (format!("FAILED {error:?}"), false));
        is_fine &= is_known;
        println!("{path}: {line}");
    }
    if is_fine { ExitCode::SUCCESS } else { ExitCode::FAILURE }
}
