//! Makes the shapes that physics works with, measures them, and fails when one does not fit.
//!
//! `cargo run --release --example solids`                            a mug, a phone case, a sheet, a wire and others
//! `cargo run --release --example solids -- <folder> <entry> ...`    only the parts of these projects, with the time each took
//! With `--most <number>` at its end, that many hulls are allowed for a part of a project, and not 64.
//! With `--write <folder>`, what was made is written there for other programs.

use std::collections::BTreeMap;
use std::path::Path;
use std::time::Instant;

use rev_zero_core::solids::{Cut, Hulls, Shape, Solids};
use rev_zero_core::{Engine, ProjectFile};
use serde_json::json;

type Error = Box<dyn std::error::Error>;
type P = [f64; 3];

/// Memory for one model, as the app would give.
const BUDGET: usize = 64 << 20;

const MUG: &str = "difference() { cylinder(d=80, h=95, $fn=96); translate([0, 0, 5]) cylinder(d=72, h=95, $fn=96); }";
/// For a phone of 147 x 71.5 x 8 mm, with 0.2 mm around it, a lip over its edge and a hole for the camera.
const CASE: &str = "
module plate(x, y, z, r) { hull() for (i = [-1, 1], j = [-1, 1]) translate([i * (x / 2 - r), j * (y / 2 - r), 0]) cylinder(r = r, h = z, $fn = 48); }
difference() {
  translate([0, 0, -1.5]) plate(150.4, 74.9, 10.9, 11.7);
  plate(147.4, 71.9, 8.2, 10.2);
  translate([0, 0, 5]) plate(145.4, 69.9, 10, 9.2);
  translate([-50, 15, -5]) plate(36, 36, 10, 8);
}";
const TRAY: &str = "
module plate(x, y, z, r) { hull() for (i = [-1, 1], j = [-1, 1]) translate([i * (x / 2 - r), j * (y / 2 - r), 0]) cylinder(r = r, h = z, $fn = 64); }
difference() { plate(150, 74.5, 10.5, 11.5); translate([0, 0, 1.5]) plate(147, 71.5, 20, 10); }";
/// The same with a hole for a plug, and over it a bridge as thin as the wall.
const SLOT: &str = "
module plate(x, y, z, r) { hull() for (i = [-1, 1], j = [-1, 1]) translate([i * (x / 2 - r), j * (y / 2 - r), 0]) cylinder(r = r, h = z, $fn = 64); }
difference() { plate(150, 74.5, 10.5, 11.5); translate([0, 0, 1.5]) plate(147, 71.5, 20, 10); translate([70, -6, 3.5]) cube([10, 12, 5.5]); }";
const HOOK: &str = "difference() { cylinder(d=40, h=8, $fn=72); translate([0, 0, -1]) cylinder(d=28, h=10, $fn=72); translate([0, 0, -1]) cube(40); }";
const BRACKET: &str = "difference() { cube([60, 30, 40]); translate([2, -1, 2]) cube([60, 32, 40]); }";
const DISH: &str = "difference() { sphere(d=60, $fn=64); sphere(d=57, $fn=64); translate([-50, -50, 0]) cube(100); }";
const TUBE: &str = "difference() { cylinder(d=12, h=80, $fn=48); translate([0, 0, -1]) cylinder(d=8, h=82, $fn=48); }";
const SPONGE: &str = "difference() { cube([80, 50, 25]); translate([40, 25, -1]) cylinder(d=20, h=40, $fn=48); }";
const CABLE: &str = "
r = 30; rise = 12; step = 7.5;
function at(a) = [r * cos(a), r * sin(a), rise * a / 360];
module bead(a) { translate(at(a)) sphere(d = 4, $fn = 24); }
intersection() { cube(200, center = true); union() { for (a = [0 : step : 719]) hull() { bead(a); bead(a + step); } } }";

struct Part {
    name: String,
    key: u64,
    shape: Shape,
}

fn parts(files: Vec<ProjectFile>, entry: &str, source: String) -> Result<Vec<Part>, Error> {
    let engine = Engine::new(256 << 20, None);
    engine.set_entry(entry.to_owned());
    engine.set_files(files);
    let build = engine.build(source, Vec::new(), Vec::new())?;
    let mut parts: Vec<Part> = Vec::new();
    for (i, instance) in build.instances.iter().enumerate() {
        if let Some(mesh) = engine.take_mesh(instance.mesh_key) {
            let name = instance.name.clone().unwrap_or_else(|| format!("part {}", i + 1));
            parts.push(Part { name, key: instance.mesh_key, shape: Shape::of(&mesh) });
        }
    }
    Ok(parts)
}

fn model(source: &str) -> Result<Part, Error> {
    let made = parts(Vec::new(), "main.scad", source.to_owned())?;
    // Colour or place can divide a model. These are of one piece.
    made.into_iter().next().ok_or_else(|| "nothing was built".into())
}

fn project(folder: &str, entry: &str) -> Result<Vec<Part>, Error> {
    fn read(root: &Path, folder: &Path, out: &mut BTreeMap<String, Vec<u8>>) -> Result<(), Error> {
        for entry in std::fs::read_dir(folder)? {
            let path = entry?.path();
            if path.is_dir() {
                read(root, &path, out)?;
            } else {
                out.insert(path.strip_prefix(root)?.to_string_lossy().replace('\\', "/"), std::fs::read(&path)?);
            }
        }
        Ok(())
    }
    let mut files = BTreeMap::new();
    read(Path::new(folder), Path::new(folder), &mut files)?;
    let source = String::from_utf8(files.get(entry).ok_or("the entry file is missing")?.clone())?;
    parts(files.into_iter().map(|(path, bytes)| ProjectFile { path, bytes: Some(bytes) }).collect(), entry, source)
}

/// How far a point is outside a hull: below zero inside.
fn outside(points: &[P], triangles: &[[u32; 3]], p: P) -> f64 {
    let sub = |a: P, b: P| -> P { std::array::from_fn(|i| a[i] - b[i]) };
    triangles
        .iter()
        .filter_map(|t| {
            let [a, b, c] = t.map(|i| points[i as usize]);
            let (u, v) = (sub(b, a), sub(c, a));
            let n = [u[1] * v[2] - u[2] * v[1], u[2] * v[0] - u[0] * v[2], u[0] * v[1] - u[1] * v[0]];
            let long = n.iter().map(|c| c * c).sum::<f64>().sqrt();
            let from = sub(p, a);
            (long > 1e-9).then(|| (0..3).map(|i| n[i] * from[i]).sum::<f64>() / long)
        })
        .fold(f64::NEG_INFINITY, f64::max)
}

fn nearest(hulls: &Hulls, p: P) -> f64 {
    hulls.pieces.iter().map(|hull| outside(&hull.points, &hull.triangles, p)).fold(f64::INFINITY, f64::min)
}

/// Whether the hulls hold every corner of the shape and the middle of every triangle, and how much is left out.
fn left_out(hulls: &Hulls, shape: &Shape) -> f64 {
    let middles = shape.triangles.iter().map(|t| -> P {
        std::array::from_fn(|axis| t.iter().map(|i| shape.points[*i as usize][axis]).sum::<f64>() / 3.0)
    });
    // Of a very fine shape every so many, or the check would take longer than the work.
    let step = 1 + shape.triangles.len() / 20_000;
    shape.points.iter().copied().chain(middles).step_by(step).map(|p| nearest(hulls, p)).fold(0.0, f64::max)
}

struct Checks {
    failed: usize,
}

impl Checks {
    fn say(&mut self, what: &str, is_right: bool, found: String) {
        println!("  {} {what}: {found}", if is_right { "✓" } else { "✗" });
        self.failed += usize::from(!is_right);
    }

    fn near(&mut self, what: &str, found: f64, expected: f64, band: f64) {
        let off = 100.0 * (found / expected - 1.0);
        self.say(what, off.abs() <= band, format!("{found:.4}, expected {expected:.4} ({off:+.2}%, at most {band}%)"));
    }
}

fn timed<T>(work: impl FnOnce() -> T) -> (T, f64) {
    let start = Instant::now();
    (work(), start.elapsed().as_secs_f64() * 1e3)
}

fn write(folder: Option<&str>, name: &str, value: serde_json::Value) -> Result<(), Error> {
    if let Some(folder) = folder {
        std::fs::create_dir_all(folder)?;
        std::fs::write(Path::new(folder).join(format!("{name}.json")), value.to_string())?;
    }
    Ok(())
}

fn hulls(solids: &Solids, part: &Part, within: f64, most: usize) -> Result<(std::sync::Arc<Hulls>, f64), Error> {
    let (made, time) = timed(|| solids.hulls(part.key, &part.shape, within, most));
    Ok((made?, time))
}

/// How long the parts of the projects take, and how close their hulls come.
fn projects(solids: &Solids, arguments: &[String], most: usize) -> Result<(), Error> {
    for pair in arguments.chunks_exact(2) {
        let parts = project(&pair[0], &pair[1])?;
        let name = Path::new(&pair[0]).file_name().unwrap_or_default().to_string_lossy();
        println!("{name}: {} different parts", parts.len());
        let mut whole = 0.0;
        for part in &parts {
            // A hundredth of the part, and never coarser than a millimetre.
            let within = (size(&part.shape) / 100.0).clamp(0.1, 1.0);
            let (made, time) = timed(|| solids.hulls(part.key, &part.shape, within, most));
            whole += time;
            match made {
                Ok(made) => println!(
                    "    {}: {} triangles, {} hulls within {:.2} mm (asked {within:.2}) in {time:.0} ms, {:.4} mm left out",
                    part.name,
                    part.shape.triangles.len(),
                    made.pieces.len(),
                    made.within,
                    left_out(&made, &part.shape)
                ),
                Err(reason) => println!("    {}: {reason}", part.name),
            }
        }
        println!("  {name} took {whole:.0} ms");
    }
    Ok(())
}

fn main() -> Result<(), Error> {
    let mut arguments: Vec<String> = std::env::args().skip(1).collect();
    let to = arguments.iter().position(|a| a == "--write").map(|at| arguments.drain(at..).nth(1));
    let to = to.map(|folder| folder.ok_or("name a folder to write to")).transpose()?;
    let to = to.as_deref();
    let most = arguments.iter().position(|a| a == "--most").and_then(|at| arguments.drain(at..).nth(1));
    let most: usize = most.map_or(Ok(64), |most| most.parse())?;
    let solids = Solids::new(BUDGET);
    if !arguments.is_empty() {
        return projects(&solids, &arguments, most);
    }
    let mut checks = Checks { failed: 0 };

    // For a thing to go in, what is inside must stay empty: `room` is a box or a round hole, from and to.
    let boxes = |low: P, high: P| -> Vec<P> {
        (0..21 * 21 * 21)
            .map(|i| [i % 21, i / 21 % 21, i / 441])
            .map(|at| std::array::from_fn(|axis| low[axis] + (high[axis] - low[axis]) * at[axis] as f64 / 20.0))
            .collect()
    };
    let (pen, phone) = (
        // 9 mm thick, leaning from the bottom to the rim.
        (0..=200).flat_map(|i| {
            let t = f64::from(i) / 200.0;
            (0..16).map(move |j| {
                let (sin, cos) = (f64::from(j) * std::f64::consts::TAU / 16.0).sin_cos();
                [-24.0 + 46.0 * t + 4.5 * cos, 4.5 * sin, 8.0 + 86.0 * t]
            })
        }),
        boxes([-73.5, -35.75 + 10.0, 0.6], [73.5, 35.75 - 10.0, 7.6]),
    );
    for (name, source, within, most, room) in [
        ("mug", MUG, 0.5, 64, pen.collect::<Vec<P>>()),
        ("phone case", CASE, 0.15, 128, phone),
        ("tray", TRAY, 0.15, 64, boxes([-73.2, -25.75, 1.8], [73.2, 25.75, 9.8])),
        ("hook", HOOK, 0.3, 64, boxes([4.0, 4.0, 1.0], [19.0, 19.0, 7.0])),
        ("bracket", BRACKET, 0.1, 64, boxes([2.2, 0.0, 2.2], [60.0, 30.0, 40.0])),
        ("dish", DISH, 0.5, 128, boxes([-12.0, -12.0, -12.0], [12.0, 12.0, -1.0])),
        ("sponge", SPONGE, 0.5, 64, boxes([34.0, 19.0, 0.0], [46.0, 31.0, 25.0])),
    ] {
        let part = model(source)?;
        let (made, time) = hulls(&solids, &part, within, most)?;
        println!("{name}: {} triangles, {} hulls in {time:.0} ms", part.shape.triangles.len(), made.pieces.len());
        checks.say("fits as closely as asked", made.within <= within, format!("{:.3} mm, asked {within}", made.within));
        let out = left_out(&made, &part.shape);
        checks.say("leaves nothing out", out < 0.005, format!("{out:.5} mm"));
        let clear = room.iter().map(|p| nearest(&made, *p)).fold(f64::INFINITY, f64::min);
        checks.say("what belongs in it has room", clear > 0.0, format!("{clear:.2} mm"));
        let (_, again) = timed(|| solids.hulls(part.key, &part.shape, within, most));
        checks.say("is made once", again < 1.0, format!("{again:.3} ms the second time"));
        write(to, name, json!(made.pieces.iter().map(|h| json!({ "points": h.points, "triangles": h.triangles })).collect::<Vec<_>>()))?;
    }

    for (name, source, spacing, band) in
        [("tube", TUBE, 2.0, 3.0), ("sponge", SPONGE, 5.0, 1.0), ("bracket", BRACKET, 5.0, 0.01), ("mug", MUG, 4.0, 3.0), ("phone case", CASE, 4.0, 3.0)]
    {
        let part = model(source)?;
        let (made, time) = timed(|| solids.solid(part.key, &part.shape, spacing, Cut::Along));
        let made = made?;
        println!("{name} as a soft solid: {} points, {} tetrahedra in {time:.0} ms", made.points.len(), made.tetrahedra.len());
        checks.near("holds the volume", made.volume, part.shape.volume(), band);
        write(to, &format!("{name} solid"), json!({ "points": made.points, "elements": made.tetrahedra, "volume": made.volume }))?;
    }

    // What takes dents is cut so that it can flow. None of its pieces may lie over another.
    for (name, source, spacing, band) in [
        ("clay", "translate([-30, -30, 0]) cube([60, 60, 30]);", 6.0, 0.01),
        ("clay ball", "$fn = 48; sphere(r = 25);", 5.0, 3.0),
        ("clay mug", MUG, 4.0, 3.0),
    ] {
        let part = model(source)?;
        let (made, time) = timed(|| solids.solid(part.key, &part.shape, spacing, Cut::Crossed));
        let made = made?;
        println!("{name}, crossed: {} points, {} tetrahedra in {time:.0} ms", made.points.len(), made.tetrahedra.len());
        checks.near("holds the volume", made.volume, part.shape.volume(), band);
        checks.say("no piece is turned over", made.turned == 0, format!("{} are", made.turned));
        write(to, &format!("{name} crossed"), json!({ "points": made.points, "elements": made.tetrahedra, "volume": made.volume }))?;
    }

    let pi = std::f64::consts::PI;
    let tray = 148.5 * 73.0 - (4.0 - pi) * 10.75 * 10.75 + (2.0 * (127.0 + 51.5) + 2.0 * pi * 10.75) * 9.75;
    for (name, source, spacing, thickness, area, band) in [
        ("cloth", "cube([300, 200, 0.5]);", 12.0, 0.5, 60_000.0, 0.01),
        ("tilted plate", "rotate([20, 35, 50]) cube([60, 60, 1.2]);", 4.0, 1.2, 3_600.0, 0.01),
        ("tray", TRAY, 4.0, 1.5, tray, 1.0),
        ("tray with a slot", SLOT, 3.0, 1.5, tray - 12.0 * 5.5, 1.0),
        ("bracket", BRACKET, 4.0, 2.0, 30.0 * (59.0 + 39.0), 0.5),
        ("dish", DISH, 4.0, 1.5, 2.0 * pi * 29.25 * 29.25, 1.0),
        (
            "can",
            "difference() { cylinder(d=66, h=115, $fn=64); translate([0, 0, 0.2]) cylinder(d=65.6, h=114.6, $fn=64); }",
            6.0,
            0.2,
            pi * 65.8 * 114.8 + 2.0 * pi * 32.9 * 32.9,
            1.0,
        ),
    ] {
        let part = model(source)?;
        let (made, time) = timed(|| solids.sheet(part.key, &part.shape, spacing));
        let made = made?;
        println!("{name} as a sheet: {} points, {} triangles in {time:.0} ms", made.points.len(), made.triangles.len());
        checks.near("thickness", made.thickness, thickness, 1.0);
        checks.near("area of the middle", made.area, area, band);
        let slender = made.triangles.iter().map(|t| slenderness(t.map(|i| made.points[i as usize]))).fold(1.0, f64::min);
        let share = if name == "dish" { 0.5 } else { 0.9 };
        checks.say("is a regular grid", made.regularity > share, format!("{:.0}% of the inner points have six neighbours", 100.0 * made.regularity));
        checks.say("no triangle is a sliver", slender > 0.2, format!("the worst has {slender:.2} of an even one"));
        write(to, &format!("{name} sheet"), json!({ "points": made.points, "elements": made.triangles, "thickness": made.thickness }))?;
    }

    let part = model(CASE)?;
    let (made, time) = timed(|| solids.sheet(part.key, &part.shape, 3.0));
    let made = made?;
    println!("phone case as a sheet: {} points, {} triangles in {time:.0} ms", made.points.len(), made.triangles.len());
    checks.near("thickness", made.thickness, 1.5, 1.0);
    // The lip is from 8.2 to 9.4 mm high and leaves 145.4 mm open, and half of the thickness is added by the solver.
    let lip: Vec<&P> = made.points.iter().filter(|p| (8.6..9.0).contains(&p[2]) && p[1].abs() < 25.0 && p[0].abs() < 74.0).collect();
    let far = lip.iter().map(|p| (p[0].abs() - 73.45).abs()).fold(0.0, f64::max);
    checks.say("has its lip, which holds the phone", lip.len() > 25 && far < 0.05, format!("{} points along both ends, {far:.3} mm off", lip.len()));
    write(to, "phone case sheet", json!({ "points": made.points, "elements": made.triangles, "thickness": made.thickness }))?;

    for (name, source, spacing, radius, length, band) in [
        ("rod", "rotate([30, 50, 0]) cylinder(d=3, h=120, $fn=48);", 5.0, 1.5, 120.0, 0.5),
        ("cable", CABLE, 5.0, 2.0, 2.0 * ((2.0 * pi * 30.0).powi(2) + 144.0).sqrt() + 4.0, 1.5),
    ] {
        let part = model(source)?;
        let (made, time) = timed(|| solids.wire(part.key, &part.shape, spacing));
        let made = made?;
        println!("{name} as a wire: {} points in {time:.0} ms", made.points.len());
        checks.near("radius", made.radius, radius, 2.0);
        checks.near("length", made.length, length, band);
        if name == "cable" {
            let off = |p: &P| (p[0].hypot(p[1]) - 30.0).abs();
            let off = made.points[1..made.points.len() - 1].iter().map(off).fold(0.0, f64::max);
            checks.say("runs along the middle", off < 0.1, format!("{off:.3} mm off"));
        }
        write(to, &format!("{name} wire"), json!({ "points": made.points, "radius": made.radius }))?;
    }

    println!("what is no sheet and no wire is refused");
    let block = model("cube(20);")?;
    let (sheet, wire) = (solids.sheet(block.key, &block.shape, 2.0), solids.wire(block.key, &block.shape, 2.0));
    checks.say("a cube", sheet.is_err() && wire.is_err(), format!("{:?}, {:?}", sheet.err(), wire.err()));
    let ring = model("rotate_extrude($fn=48) translate([20, 0]) circle(d=3, $fn=24);")?;
    let wire = solids.wire(ring.key, &ring.shape, 2.0);
    checks.say("a ring as a wire", wire.is_err(), format!("{:?}", wire.err()));
    if checks.failed > 0 { Err(format!("{} checks failed", checks.failed).into()) } else { Ok(()) }
}

fn size(shape: &Shape) -> f64 {
    let side = |axis: usize| {
        let along = || shape.points.iter().map(move |p| p[axis]);
        along().fold(f64::NEG_INFINITY, f64::max) - along().fold(f64::INFINITY, f64::min)
    };
    (0..3).map(side).fold(0.0, f64::max)
}

/// One for a triangle with equal sides, zero for one without area.
fn slenderness([a, b, c]: [P; 3]) -> f64 {
    let far = |a: P, b: P| (0..3).map(|i| (a[i] - b[i]).powi(2)).sum::<f64>().sqrt();
    let [x, y, z] = [far(a, b), far(b, c), far(c, a)];
    let s = (x + y + z) / 2.0;
    let area = (s * (s - x) * (s - y) * (s - z)).max(0.0).sqrt();
    4.0 * 3.0_f64.sqrt() * area / (x * x + y * y + z * z)
}
