//! Builds each example of the app that has studies, answers them as the app does, and prints what came out. Fails when one
//! has no answer, does not keep its limits though it should, or is not what a formula says of it.
//!
//! `cargo run --release --example content_studies -- ../content/examples [name…]`

use std::collections::BTreeMap;
use std::f64::consts::PI;
use std::path::Path;
use std::process::ExitCode;
use std::time::Instant;

use rev_zero_core::*;

type Error = Box<dyn std::error::Error>;

/// Those that show a model which does not keep its limits. They have to say so.
const BROKEN: [(&str, &str); 1] = [("servo-on-a-pico", "studies/supply-carries-the-servo.json")];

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

/// What a formula says of an example, where it has a shape that one is for.
struct Known {
    example: &'static str,
    study: &'static str,
    what: &'static str,
    /// The part and the place, in millimetres, where the field is read. Without one it is a finding of this name.
    at: Option<(&'static str, [f64; 3])>,
    mix: Option<&'static str>,
    value: f64,
    band: f64,
}

/// Loads in N, lengths in mm, stress in MPa, with the strengths of the table.
fn known() -> Vec<Known> {
    let row = |example, study, what, value, band| Known { example, study, what, at: None, mix: None, value, band };
    let at = |example, study, what, part, place, value| Known { example, study, what, at: Some((part, place)), mix: None, value, band: 0.05 };
    let peg = PI * 10f64.powi(3) / 32.0;
    let (shelf, weight) = (120.0 / 139.0, 7.8e-6 * 9.81 * 150.0);
    let speed = 12_000.0 * 2.0 * PI / 60.0;
    // Outwards and round, at 60 of 100.
    let most = 7.8e-9 * (speed * 100.0).powi(2) / 8.0;
    let (out, round) = (3.3 * most * (1.0 - 0.36), most * (3.3 - 1.9 * 0.36));
    let even = |a: f64, b: f64| (a * a + b * b - a * b).sqrt();
    let prong = 1.8751f64.powi(2) / (2.0 * PI) * (68.9e9_f64 / (12.0 * 2700.0)).sqrt() * 0.006 / (0.102f64 + 0.42 * 0.006).powi(2);
    let steel_shears = 210e9 / 2.6;
    let squeezed = 9.81 / (0.1 * 0.06) / 37e3;
    vec![
        // An arm of 30 by 5 with an even load, seen from its end.
        Known { mix: Some("books"), ..at("wall-bracket", "full-shelf", "the arm in its middle", "Bracket", [0.0, -60.0, 0.0], (shelf + weight) * 90f64.powi(2) / 2.0 / 125.0) },
        // A bend as a curved bar (Winkler), with what the straight arm brings to it. That is only near.
        Known { mix: Some("books"), ..row("wall-bracket", "full-shelf", "stress", 84.2, 0.12) },
        at("wall-hook", "heavy-coat", "the peg", "Hook", [0.0, -25.0, 5.0], 60.0 * 25.0 / peg),
        // Bent until it yields where it meets the plate. Its radius there is what this leaves out.
        row("wall-hook", "heavy-coat", "safety", 276.0 / (60.0 * 45.0 / peg), 0.15),
        at("snap-clip", "pressed-open", "the arm", "Clip", [20.0, 3.0, 6.0], 7.0 * 20.0 / 18.0),
        // Lamé, for a pipe that is closed at both ends.
        at("gas-bottle", "at-100-bar", "the inside of the wall", "Bottle", [20.0, 0.0, 45.0], 3f64.sqrt() * 10.0 * 625.0 / 225.0),
        // A flat disc without a hole, for steel with a Poisson's ratio of 0.3, well away from the shaft.
        at("flywheel", "at-full-speed", "the wheel between shaft and rim", "Wheel", [60.0, 0.0, 52.0], even(out, round)),
        at("pot-lid", "over-boiling-soup", "the rim", "Lid", [70.0, 0.0, 3.0], lid_rim()),
        at("printed-hook", "lying", "the arm", "Lying", [25.0, 10.0, 6.0], 20.0 * 20.0 / 200.0),
        at("printed-hook", "standing", "the arm", "Standing", [10.0, 66.0, 25.0], 20.0 * 20.0 / 200.0),
        // A prong held at its end, longer by 0.42 of its thickness, which is what a solid yoke gives way.
        row("tuning-fork", "when-struck", "lowest_tone", prong, 0.03),
        // Euler, for a column that is held below and free above.
        row("side-table", "somebody-sits-on-it", "buckles", PI.powi(3) * 210e3 * 14f64.powi(4) / 256.0 / 480f64.powi(2) / 800.0, 0.03),
        // A quarter of a wave each, with what swings along above the end of a pipe with a thin wall.
        row("pan-flute", "blown-across", "lowest_tone", 1046.5, 0.03),
        row("pan-flute", "blown-across", "second_tone", 1046.5 * 1.25, 0.03),
        row("pan-flute", "blown-across", "third_tone", 1046.5 * 1.5, 0.03),
        // Coulomb, for a round bar that is twisted: its skin moves by the turn times its radius.
        row("torsion-bar", "pulled-lever", "bend", 10.0 * 0.1 / (steel_shears * PI * 0.01f64.powi(4) / 32.0) * 5.0, 0.03),
        row("torsion-bar", "pulled-lever", "safety", 235.0 / (3f64.sqrt() * 16.0 * 10.0 / (PI * 0.01f64.powi(3)) / 1e6), 0.05),
        // Hooke, with nothing in the way of the bulge: the corner that is farthest from the walls moves three ways.
        row("sliding-block", "under-1-kg", "bend", squeezed * (30f64.powi(2) + (0.3f64 * 100.0).powi(2) + (0.3f64 * 60.0).powi(2)).sqrt(), 0.02),
        // What is left is as hard as it may be, and no less than that: what it was asked for, or up to a twentieth more.
        row("light-hook", "five-kilos", "safety", 3.08, 0.027),
        // Poisson's equation on a square: 0.07367 of the source times the side squared over the law.
        row("soap-film", "a-breath", "highest", 0.073_67 * 0.2 * 0.1f64.powi(2) / 0.05 * 1000.0, 0.02),
        // Each law of a circuit at work: a capacitor, a lamp, a coil and a diode.
        row("lamp-timer", "lamp-comes-on", "current", lamp_after(2.0)[1], 0.02),
        row("lamp-timer", "half-a-second", "voltage", lamp_after(0.5)[0], 0.02),
        // It swings past 5 V, by what is left after half a turn.
        row("ringing-coil", "switched-on", "voltage", 5.0 * (1.0 + (-PI * 50.0 / (1e6_f64 - 50.0 * 50.0).sqrt()).exp()), 0.02),
        // 1 V for each second.
        row("charger", "three-seconds", "voltage", 0.001 * 3.0 / 1e-3, 0.01),
        row("night-light", "on-a-transformer", "loss", half_waves(), 0.02),
        row("hand-crank-lamp", "once-a-second", "loss", (0.5 * 2.0 * PI).powi(2) / 10.0, 0.01),
    ]
}

/// The current that makes these volts together over a resistor and over what is in a row with it.
fn through(volts: f64, ohms: f64, over: impl Fn(f64) -> f64) -> f64 {
    let (mut low, mut high) = (0.0f64, volts.max(0.0) / ohms);
    for _ in 0..60 {
        let amps = (low + high) / 2.0;
        if over(amps) + ohms * amps < volts { low = amps } else { high = amps }
    }
    low
}

/// kT/q at 27 °C, in volts.
const WARM: f64 = 0.025_865;

/// A small red lamp: 2 V at 20 mA.
fn lamp(amps: f64) -> f64 {
    2.0 * WARM * (amps / 3.2e-19).ln_1p()
}

/// The volts of a capacitor of 4.7 mF that 5 V fill through 220 Ω, with a lamp and 100 Ω beside it, and the amperes of the lamp.
fn lamp_after(seconds: f64) -> [f64; 2] {
    let step = 1e-4;
    let mut volts = 0.0;
    for _ in 0..(seconds / step).round() as usize {
        let half = volts + step / 2.0 * ((5.0 - volts) / 220.0 - through(volts, 100.0, lamp)) / 4.7e-3;
        volts += step * ((5.0 - half) / 220.0 - through(half, 100.0, lamp)) / 4.7e-3;
    }
    [volts, through(volts, 100.0, lamp)]
}

/// The heat of 100 Ω behind a diode and a lamp on 5 V that swing, averaged over a turn.
fn half_waves() -> f64 {
    let many = 10_000;
    let amps = |turn: f64| through(5.0 * (2.0 * PI * turn).sin(), 100.0, |amps| lamp(amps) + 1.752 * WARM * (amps / 2.52e-9).ln_1p());
    (0..many).map(|i| 100.0 * amps((f64::from(i) + 0.5) / f64::from(many)).powi(2)).sum::<f64>() / f64::from(many)
}

/// How hard the cooler rim of a flat round lid is pulled along its edge, in MPa: for a disc that is free to grow it is
/// E α (mean temperature - temperature at the rim). The temperatures are those of rings, in layers through the glass.
fn lid_rim() -> f64 {
    const LAYERS: usize = 12;
    let (conducts, grows, young) = (0.937, 8.3e-6, 72e3);
    let (thick, rim, pot) = (0.006, 0.07, 0.055);
    let step = thick / LAYERS as f64;
    let rings = (rim / step).round() as usize;
    // From the middle of a ring to its skin, and then to the steam or the air.
    let through = |film: f64| 1.0 / (1.0 / film + step / 2.0 / conducts);
    let mut warm = vec![[60.0; LAYERS]; rings];
    // Each ring takes what its neighbours leave it, and a good deal more, so that it settles soon.
    for _ in 0..4000 {
        for i in 0..rings {
            let (inner, middle, outer) = (i as f64 * step, (i as f64 + 0.5) * step, (i as f64 + 1.0) * step);
            for j in 0..LAYERS {
                let (mut takes, mut gets) = (0.0, 0.0);
                let mut beside = |by: f64, degrees: f64| {
                    takes += by;
                    gets += by * degrees;
                };
                match j {
                    0 if middle < pot => beside(through(1000.0) * middle * step, 100.0),
                    0 => beside(through(10.0) * middle * step, 20.0),
                    _ => beside(conducts * middle, warm[i][j - 1]),
                }
                if j + 1 < LAYERS { beside(conducts * middle, warm[i][j + 1]) } else { beside(through(10.0) * middle * step, 20.0) }
                if i > 0 {
                    beside(conducts * inner, warm[i - 1][j]);
                }
                if i + 1 < rings { beside(conducts * outer, warm[i + 1][j]) } else { beside(through(10.0) * outer * step, 20.0) }
                warm[i][j] += 1.9 * (gets / takes - warm[i][j]);
            }
        }
    }
    let ring = |i: usize| warm[i].iter().sum::<f64>() / LAYERS as f64;
    let mean = (0..rings).map(|i| ring(i) * (i as f64 + 0.5)).sum::<f64>() * 2.0 / (rings as f64).powi(2);
    young * grows * (mean - ring(rings - 1))
}

/// The value at the point of the drawing that is nearest to a place.
fn drawn(outcome: &StudyOutcome, parts: &[StudyPlacedPart], name: &str, mix: Option<&str>, at: [f64; 3]) -> Option<f64> {
    let field = outcome.fields.iter().find(|field| field.mix.as_deref() == mix)?;
    let number = |v: &[u8]| f64::from(f32::from_le_bytes([v[0], v[1], v[2], v[3]]));
    let mut nearest = (f64::INFINITY, None);
    for (part, shown) in parts.iter().zip(&field.parts).filter(|(part, _)| part.name.as_deref().is_some_and(|own| own.ends_with(name))) {
        let mesh = fine_mesh(&part.mesh, outcome.longest);
        for (point, value) in mesh.vertices.chunks_exact(24).zip(shown.on_surface.chunks_exact(4)) {
            let p: [f64; 3] = std::array::from_fn(|x| number(&point[4 * x..]));
            let placed = |row: usize| (0..3).map(|c| f64::from(part.transform[c * 4 + row]) * p[c]).sum::<f64>() + f64::from(part.transform[12 + row]);
            let far = (0..3).map(|row| (placed(row) - at[row]).powi(2)).sum::<f64>();
            if far < nearest.0 {
                nearest = (far, Some(number(value)));
            }
        }
    }
    nearest.1
}

fn main() -> Result<ExitCode, Error> {
    let mut arguments = std::env::args().skip(1);
    let folder = arguments.next().ok_or("name the folder of the examples")?;
    let only: Vec<String> = arguments.collect();
    let mut names: Vec<_> = std::fs::read_dir(&folder)?.map(|entry| Ok(entry?.path())).collect::<Result<_, Error>>()?;
    names.sort();
    let mut is_fine = true;
    for example in names.iter().filter(|path| path.join("studies").is_dir()) {
        let name = example.file_name().unwrap_or_default().to_string_lossy().into_owned();
        if !only.is_empty() && !only.contains(&name) {
            continue;
        }
        let mut files = vec![];
        read(example, example, &mut files)?;
        let studies: Vec<(String, Vec<u8>)> =
            files.iter().filter(|file| file.path.starts_with("studies/")).filter_map(|file| Some((file.path.clone(), file.bytes.clone()?))).collect();
        let entry = [format!("{name}.usda"), "main.scad".into(), "main.circuit.json".into()].into_iter().find(|entry| files.iter().any(|file| file.path == *entry)).ok_or("no model")?;
        let source = files.iter().find(|file| file.path == entry).and_then(|file| file.bytes.clone()).ok_or("no model")?;
        let engine = Engine::new(256 << 20, None);
        engine.set_entry(entry);
        engine.set_files(files);
        let build = engine.build(String::from_utf8(source)?, vec![], vec![])?;
        build.warnings.iter().chain(&build.degradations).for_each(|problem| println!("  {problem}"));
        // A mesh is handed out once, and parts that are alike share it.
        let mut meshes: BTreeMap<_, PartMesh> = BTreeMap::new();
        let mut parts = vec![];
        for instance in &build.instances {
            if let Some(mesh) = engine.take_mesh(instance.mesh_key) {
                meshes.insert(instance.mesh_key, mesh);
            }
            let mesh = meshes.get(&instance.mesh_key).ok_or("a part has no mesh")?.clone();
            let (transform, name, material) = (instance.transform.clone(), instance.name.clone(), instance.material.clone());
            parts.push(StudyPlacedPart { mesh, transform, name, material, circuits: build.circuits.clone() });
        }
        let desk = StudyDesk::new(600_000_000);
        for (path, text) in studies {
            let study = study_from_json(String::from_utf8(text)?)?;
            println!("\n{name}, {path}: {}", study.name);
            let began = Instant::now();
            let outcome = match desk.answer(study, parts.clone()) {
                Ok(outcome) => outcome,
                Err(fault) => {
                    println!("! {fault}");
                    is_fine = false;
                    continue;
                }
            };
            println!("  {:.1} s, cubes of {:.2} mm, {} steps", began.elapsed().as_secs_f64(), outcome.longest / 2.0, outcome.check.steps);
            let mut is_kept = true;
            for finding in &outcome.findings {
                let met = finding.limit.map(|limit| limit.met);
                is_kept &= met.is_none_or(|met| met == StudyMet::Yes);
                let percent = |v: Option<f64>| v.map_or("unknown".into(), |v| format!("{:.2}%", 100.0 * v));
                let (solver, grid) = (percent(finding.off.solver), percent(finding.off.grid));
                let range = finding.range.map_or(String::new(), |range| format!("from {:.2} to {:.2}, ", range.lowest, range.highest));
                println!("  {:<10} {:>9.2} {:<3} {range}sums {solver}, grid {grid} {}", finding.name, finding.value, study_unit_sign(finding.unit), met.map_or(String::new(), |met| format!("{met:?}")));
            }
            is_fine &= is_kept != BROKEN.contains(&(name.as_str(), path.as_str()));
            for known in known().iter().filter(|known| known.example == name && path == format!("studies/{}.json", known.study)) {
                let is_it = |finding: &&StudyFinding| finding.name == known.what && finding.mix.as_deref() == known.mix;
                let found = match known.at {
                    Some((part, at)) => drawn(&outcome, &parts, part, known.mix, at),
                    None => outcome.findings.iter().find(is_it).map(|finding| finding.value),
                };
                let off = found.map_or(f64::NAN, |found| found / known.value - 1.0);
                is_fine &= off.abs() <= known.band;
                let mark = if off.abs() <= known.band { ' ' } else { '!' };
                println!("{mark}   a formula for {}: {:.2}, {:+.1}% of {:.0}%", known.what, known.value, 100.0 * off, 100.0 * known.band);
            }
            // How warm the outside of each part is in the end.
            for field in &outcome.fields {
                for (part, shown) in parts.iter().zip(&field.parts).filter(|(_, shown)| !shown.on_surface.is_empty()) {
                    let last = shown.on_surface.len() / field.frames.max(1) as usize;
                    let values = shown.on_surface[shown.on_surface.len() - last..].chunks_exact(4).map(|v| f32::from_le_bytes([v[0], v[1], v[2], v[3]]));
                    let (low, high) = values.fold((f32::INFINITY, f32::NEG_INFINITY), |(low, high), v| (low.min(v), high.max(v)));
                    println!("  {:<24} {low:.1} to {high:.1} {}", part.name.as_deref().unwrap_or("the part"), study_unit_sign(field.unit));
                }
            }
            println!("  in less out {:.1e}", outcome.check.imbalance);
            outcome.found.iter().chain(&outcome.assumed).for_each(|sentence| println!("  {sentence}"));
        }
    }
    Ok(if is_fine { ExitCode::SUCCESS } else { ExitCode::FAILURE })
}
