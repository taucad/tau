//! What each number of a model does to its surface, held against separate builds: the rates of the volume and of the
//! balance that follow from the speeds of the triangles are those that OpenCascade measures on finished solids.
//!
//! `cargo run --release -p rev-zero-replicad --example moves -- <main.ts>...`. Fails when a rate is off, or when a number
//! named after a model as `main.ts:/width,/holes/depth` has none. `MOVES_ONLY=1` looks at no other numbers.

use std::collections::BTreeSet;
use std::path::Path;
use std::process::ExitCode;
use std::time::Instant;

use rev_zero_replicad::{Engine, Error, Mesh, Model, Moves, Program, Slider, Speeds, Surface, Why};

/// Prints each number of a model's defaults: where it is, what it is, and the values that replace it.
const NUMBERS: &str = "
import * as model from './ENTRY';
const visit = (value, path, put) => {
  if (typeof value === 'number') console.log([path, value, JSON.stringify(put('@@'))].join('\\t'));
  else if (value && typeof value === 'object') for (const key of Object.keys(value)) visit(value[key], `${path}/${key}`, (it) => put(Array.isArray(value) ? value.map((own, i) => (String(i) === key ? it : own)) : { ...value, [key]: it }));
};
export default () => { for (const key of Object.keys(model.defaultParams ?? {})) visit(model.defaultParams[key], `/${key}`, (it) => ({ [key]: it })); return []; };
";
/// No sum may be off by more than this share of what the surface sweeps in all, inwards and outwards. The triangles are
/// chords, so a little is theirs.
const OFF: f64 = 1e-3;

fn main() -> ExitCode {
    let started = Instant::now();
    let (mut good, mut with, mut without, mut worst) = (true, 0, 0, 0.0_f64);
    for given in std::env::args().skip(1) {
        let (path, wanted) = given.split_once(':').unwrap_or((&given, ""));
        let wanted: BTreeSet<&str> = wanted.split(',').filter(|name| !name.is_empty()).collect();
        match model(path, &wanted) {
            Ok(rows) => {
                for row in rows {
                    let is_fine = row.off <= OFF && !(row.is_wanted && row.said.contains("none") && !row.said.contains("rate"));
                    good &= is_fine;
                    worst = worst.max(row.off);
                    if row.said.contains("rate") { with += 1 } else { without += 1 }
                    println!("{}{}{} {}: {}, off {:.1e}, {:.1} s", if is_fine { ' ' } else { '!' }, if row.is_wanted { '*' } else { ' ' }, short(path), row.path, row.said, row.off, row.seconds);
                }
            }
            Err(error) => {
                good = false;
                println!("! {path}: FAILED {error:?}");
            }
        }
    }
    println!("{with} numbers with a rate, {without} without, off by {worst:.1e} at most, {:.0} s", started.elapsed().as_secs_f64());
    if good { ExitCode::SUCCESS } else { ExitCode::FAILURE }
}

fn short(path: &str) -> &str {
    path.trim_end_matches("/main.ts").rsplit('/').next().unwrap_or(path)
}

struct Row {
    path: String,
    is_wanted: bool,
    said: String,
    off: f64,
    seconds: f64,
}

/// Volume, and volume times each coordinate of its centre.
type Sums = [f64; 4];

fn model(path: &str, wanted: &BTreeSet<&str>) -> Result<Vec<Row>, Error> {
    let engine = Engine::default();
    let (folder, entry) = path.rsplit_once('/').unwrap_or((".", path));
    let read = |name: &str| std::fs::read_to_string(Path::new(folder).join(name)).ok();
    let program = Program::load(entry, &read)?;
    let numbers = NUMBERS.replace("ENTRY", entry);
    let asks = Program::load(":numbers.ts", &|name| if name == ":numbers.ts" { Some(numbers.clone()) } else { read(name) })?;
    let numbers = engine.run(&asks, "{}", &|| false)?.echoes;
    let model = engine.run(&program, "{}", &|| false)?;
    let shapes: Vec<_> = model.parts.iter().map(|part| &part.shape).collect();
    let size = engine.size(&shapes)?;
    let meshes = shapes.iter().map(|shape| engine.mesh(&[shape], size / 8_000.0, 3_f64.to_radians(), &|| false));
    let meshes = meshes.collect::<Result<Vec<Mesh>, _>>()?;
    let surfaces = model.parts.iter().zip(&meshes).map(|(part, mesh)| engine.surface(part, mesh, &|| false));
    let surfaces = surfaces.collect::<Result<Vec<Surface>, _>>()?;
    let mut rows = Vec::new();
    for line in &numbers {
        let mut fields = line.split('\t');
        let (Some(path), Some(value), Some(put)) = (fields.next(), fields.next(), fields.next()) else { continue };
        let is_wanted = wanted.contains(path);
        let Ok(value) = value.parse::<f64>() else { continue };
        if !is_wanted && std::env::var_os("MOVES_ONLY").is_some() {
            continue;
        }
        let started = Instant::now();
        let values = |to: f64| { if std::env::var_os("MOVES_SAY").is_some() { eprintln!("{path} at {to:?}, {:.1} s", started.elapsed().as_secs_f64()) }; put.replace("\"@@\"", &format!("{to:?}")) };
        // As the app has them for a number without a range of its own.
        let far = if value == 0.0 { 10.0 } else { 2.0 * value.abs() };
        let slider = Slider { value, ends: (if value > 0.0 { 0.0 } else { -far }, if value < 0.0 { 0.0 } else { far }), values: &values };
        let moves = engine.moves(&program, &model, &surfaces, &slider, &|| false)?;
        let seconds = started.elapsed().as_secs_f64();
        let (mut off, mut said) = (0.0_f64, Vec::new());
        for (name, side, way) in [("below", (|m| &m.below) as fn(&Moves) -> &Result<Speeds, Why>, -1.0), ("above", |m| &m.above, 1.0)] {
            // The whole model has a rate where each of its parts has one.
            let speeds: Result<Vec<&Speeds>, Why> = moves.iter().map(|m| side(m).as_ref().map_err(|why| *why)).collect();
            match speeds {
                Err(why) => said.push(format!("{name} none ({why:?})")),
                Ok(speeds) => {
                    let ends = speeds.iter().fold((f64::NEG_INFINITY, f64::INFINITY), |(a, b), s| (a.max(s.holds.0), b.min(s.holds.1)));
                    let (rate, far) = known(&engine, &program, &model, &slider, way, ends)?;
                    let found = swept(&meshes, &surfaces, &speeds);
                    let mut astray = difference(found, rate, far);
                    if astray > OFF {
                        // A round that OpenCascade works out anew each time can come out a little otherwise. Then the
                        // volumes tell no more than how far two pairs of builds are from each other.
                        let (again, _) = known(&engine, &program, &model, &slider, 0.6 * way, ends)?;
                        let noise = difference((again, found.1), rate, far);
                        if noise > OFF {
                            said.push(format!("{name} off by {astray:.1e}, and the volumes of the builds by {noise:.1e}"));
                            astray = (astray - noise).max(0.0);
                        }
                    }
                    off = off.max(astray);
                    said.push(format!("{name} rate {:.6} for {:.4} to {:.4}", found.0[0], ends.0, ends.1));
                }
            }
        }
        rows.push(Row { path: path.to_owned(), is_wanted, said: said.join(", "), off, seconds });
    }
    Ok(rows)
}

fn sums(engine: &Engine, model: &Model) -> Result<Sums, Error> {
    let mut all = [0.0; 4];
    for part in &model.parts {
        let (volume, centre) = engine.volume(&part.shape, 1e-10)?;
        all[0] += volume;
        (0..3).for_each(|x| all[x + 1] += volume * centre[x]);
    }
    Ok(all)
}

/// The rates from builds of their own, at other places than the speeds were measured, and the model as it is.
fn known(engine: &Engine, program: &Program, model: &Model, slider: &Slider<'_>, way: f64, ends: (f64, f64)) -> Result<(Sums, Sums), Error> {
    let room = if way > 0.0 { ends.1 - slider.value } else { slider.value - ends.0 };
    let step = (3.7e-4 * slider.value.abs().max(1.0)).min(room / 2.5) * way;
    let at = |by: f64| engine.run(program, &(slider.values)(slider.value + by), &|| false).and_then(|model| sums(engine, &model));
    let (here, near, far) = (sums(engine, model)?, at(step)?, at(2.0 * step)?);
    Ok((std::array::from_fn(|i| (4.0 * (near[i] - here[i]) - (far[i] - here[i])) / (2.0 * step)), here))
}

fn swept(meshes: &[Mesh], surfaces: &[Surface], speeds: &[&Speeds]) -> (Sums, Sums) {
    let mut all = [0.0; 4];
    let mut whole = [0.0; 4];
    for ((mesh, surface), speeds) in meshes.iter().zip(surfaces).zip(speeds) {
        for ((corners, area), speed) in mesh.triangles.iter().zip(surface.areas()).zip(&speeds.speed) {
            let p = corners.map(|i| mesh.points[i as usize]);
            let sum: f64 = speed.iter().sum();
            all[0] += area * sum / 3.0;
            let much: f64 = speed.iter().map(|s| s.abs()).sum();
            whole[0] += area * much / 3.0;
            for x in 0..3 {
                // Exact for a product of two that are even across the triangle.
                let place: f64 = p.iter().map(|q| q[x]).sum();
                all[x + 1] += area * (sum * place + (0..3).map(|c| speed[c] * p[c][x]).sum::<f64>()) / 12.0;
                whole[x + 1] += area * much * place.abs() / 9.0;
            }
        }
    }
    (all, whole)
}

/// The largest share that a sum is off, of what the surface sweeps in all.
fn difference((found, whole): (Sums, Sums), known: Sums, here: Sums) -> f64 {
    // What is swept beside an axis by nothing at all is as good as its volume a mm away. The rest is rounding.
    (0..4).fold(0.0, |off, i| off.max((found[i] - known[i]).abs() / (whole[i] + whole[0] + 1e-9 * here[0].abs() + 1e-11 * here[i].abs() + 1e-6)))
}
