//! Checks claims about models that are triangles, times them, and fails when one is not answered as it must be.
//!
//! `cargo run --release --example claims_solid [word in the name]`

use std::path::Path;
use std::time::Instant;

use rev_zero_core::{Claim, ClaimAnswer, ClaimKind, ClaimRegion, Engine, InspectedPart, ProjectFile};

fn words(text: &str) -> Vec<String> {
    text.split_whitespace().map(str::to_owned).collect()
}

fn rod(from: &str, to: &str, diameter: &str) -> ClaimRegion {
    ClaimRegion::Rod { from: words(from), to: words(to), diameter: diameter.to_owned() }
}

fn tube(from: &str, to: &str, diameter: &str, hole: &str) -> ClaimRegion {
    ClaimRegion::Tube { from: words(from), to: words(to), diameter: diameter.to_owned(), hole: hole.to_owned() }
}

fn block(from: &str, to: &str) -> ClaimRegion {
    ClaimRegion::Box { from: words(from), to: words(to) }
}

fn ball(center: &str, diameter: &str) -> ClaimRegion {
    ClaimRegion::Ball { center: words(center), diameter: diameter.to_owned() }
}

const BEARING: &str = "
bore = 20; // [16:0.5:24]
bolt = 5; // [4:0.1:8]
gap = 26; // [24:0.5:28]
thick = 12; // [8:1:16]
/* [Hidden] */
high = bore + 16;
$fn = 96;
difference() {
  translate([-40, -thick / 2, 0]) cube([80, thick, high]);
  translate([0, 0, high / 2]) rotate([90, 0, 0]) cylinder(d = bore, h = 2 * thick, center = true);
  for (side = [-1, 1]) translate([side * gap, 0, -1]) { cylinder(d = bolt, h = high + 2); translate([0, 0, high - 3]) cylinder(d1 = bolt, d2 = bolt + 8, h = 4.01); }
}
";

const BOX: &str = "
width = 60; // [40:1:100]
wall = 2; // [1:0.1:4]
$fn = 64;
difference() {
  minkowski() { translate([-width / 2 + 4, -26, 4]) cube([width - 8, 52, 24]); sphere(4); }
  translate([-width / 2 + wall, -30 + wall, wall]) cube([width - 2 * wall, 60 - 2 * wall, 40]);
}
translate([100, 0, 0]) sphere(d = 20);
";

const HINGE: &str = "
play = 0.2; // [0.05:0.05:1]
$fn = 96;
module leaf() { difference() { union() { rotate([90, 0, 0]) cylinder(d = 12, h = 10, center = true); translate([0, -5, -6]) cube([30, 10, 3]); } pin(6 + 2 * play, 11); } }
module pin(d, h) { rotate([90, 0, 0]) cylinder(d = d, h = h, center = true); }
module clip() { pin(6, 24); for (side = [-1, 1]) translate([0, side * (11 + play), 0]) pin(12, 12); }
leaf();
clip();
";

/// A ball that is loose in a closed room, one in a cup, and a cone over a cone.
const LOOSE: &str = "
$fn = 64;
module room() { difference() { cube(30, center = true); sphere(d = 20); } }
module ball() { sphere(d = 16); }
module cup() { translate([60, 0, 0]) difference() { sphere(d = 24); sphere(d = 20.4); translate([0, 0, 15]) cube(30, center = true); } }
module eye() { translate([60, 0, 0]) sphere(d = 20); }
module cone() { translate([120, 0, 0]) cylinder(d1 = 30, d2 = 0, h = 30); }
module hat() { translate([120, 0, 0.5]) difference() { cylinder(d1 = 36, d2 = 0, h = 36); translate([0, 0, -0.01]) cylinder(d1 = 30, d2 = 0, h = 30); } }
room();
ball();
cup();
eye();
cone();
hat();
";

fn pair(one: &str, other: &str, gap: &str) -> ClaimRegion {
    ClaimRegion::Parts { one: one.to_owned(), other: other.to_owned(), gap: gap.to_owned() }
}

fn volume(least: &str, most: &str) -> ClaimRegion {
    ClaimRegion::Volume { least: least.to_owned(), most: most.to_owned() }
}

const BLOCKS: &str = "
side = 10;
cube(side);
translate([20, 0, 0]) difference() { cube(side); translate([2, 2, 2]) cube(5); }
";

const STAR: &str = "
points = 9; // [3:1:12]
$fn = 200;
linear_extrude(height = 30, twist = 120, slices = 120) difference() {
  union() { circle(18); for (i = [0 : points - 1]) rotate(i * 360 / points) translate([18, 0]) circle(4, $fn = 48); }
  circle(12);
}
";

/// The app's own examples: whether each can be checked at all, and whether what they measure is what they stay within.
fn own(asked: &str) -> (usize, usize) {
    let root = format!("{}/../content/examples", env!("CARGO_MANIFEST_DIR"));
    let mut folders: Vec<_> = std::fs::read_dir(&root).unwrap_or_else(|e| panic!("{root}: {e}")).flatten().map(|folder| folder.path()).collect();
    folders.sort();
    let (mut wrong, mut count) = (0, 0);
    for folder in folders {
        let name = folder.file_name().unwrap_or_default().to_string_lossy().into_owned();
        if !format!("own {name}").contains(asked) {
            continue;
        }
        let mut files = Vec::new();
        gather(&folder, &folder, &mut files);
        let paths: Vec<String> = files.iter().map(|file| file.path.clone()).collect();
        let entry = paths.iter().find(|path| **path == format!("{name}.usda")).or_else(|| paths.iter().find(|path| path.starts_with("main.")));
        let Some(entry) = entry.or(paths.first()).cloned() else { continue };
        let Some(text) = files.iter().find(|file| file.path == entry).and_then(|file| String::from_utf8(file.bytes.clone()?).ok()) else { continue };
        // Those that are formulas have an example of their own.
        if entry.ends_with(".field") {
            continue;
        }
        let engine = Engine::new(256 << 20, None);
        engine.set_entry(entry.clone());
        engine.set_files(files);
        let seen = match engine.inspect(text.clone(), Vec::new(), None, None, true) {
            Ok(seen) => seen,
            Err(error) => {
                println!("      own {name}: {entry} does not build here: {}", error.to_string().chars().take(120).collect::<String>());
                continue;
            }
        };
        // An assembly leaves out what a kernel that is not here would make, and says nothing when that is all of it.
        if cfg!(not(feature = "replicad")) && seen.parts.is_empty() && paths.iter().any(|path| path.ends_with(".ts")) {
            println!("      own {name}: {entry} has only exact shapes, which do not build here");
            continue;
        }
        let sides = |of: fn(f64, f64) -> f64, end: fn(&InspectedPart) -> &Vec<f64>, start: f64, by: f64| -> Vec<String> {
            (0..3).map(|axis| (seen.parts.iter().map(|part| end(part)[axis]).fold(start, of) + by).to_string()).collect()
        };
        let around = |by: f64| ClaimRegion::Box {
            from: sides(f64::min, |part| &part.min, f64::INFINITY, -by),
            to: sides(f64::max, |part| &part.max, f64::NEG_INFINITY, by),
        };
        let above = ClaimRegion::Box {
            from: [&around(0.0)].iter().flat_map(|_| [sides(f64::min, |part| &part.min, f64::INFINITY, 0.0)[0].clone(), sides(f64::min, |part| &part.min, f64::INFINITY, 0.0)[1].clone(), sides(f64::max, |part| &part.max, f64::NEG_INFINITY, 0.01)[2].clone()]).collect(),
            to: sides(f64::max, |part| &part.max, f64::NEG_INFINITY, 5.0),
        };
        let claims = [
            ("within its size", ClaimKind::Within, around(0.01), true),
            ("within less", ClaimKind::Within, around(-0.1), false),
            ("free above", ClaimKind::Free, above, true),
            ("free all over", ClaimKind::Free, around(0.0), false),
            ("full all over", ClaimKind::Solid, around(0.0), false),
        ];
        let asked: Vec<Claim> = claims.iter().map(|(name, kind, region, _)| Claim { name: (*name).to_owned(), kind: *kind, region: region.clone() }).collect();
        let start = Instant::now();
        let checked = engine.check_claims(text.clone(), Vec::new(), asked, false).unwrap_or_else(|e| panic!("{name}: {e:?}"));
        let took = start.elapsed().as_secs_f64() * 1000.0;
        for ((what, .., holds), checked) in claims.iter().zip(&checked) {
            let is_right = match checked.answer {
                ClaimAnswer::Kept => *holds,
                ClaimAnswer::Broken { .. } => !holds,
                ClaimAnswer::Open { .. } => false,
            };
            count += 1;
            wrong += usize::from(!is_right);
            if !is_right {
                println!("WRONG own {name}: {what}: {:?}", checked.answer);
            }
        }
        // Pairs of parts: too close or not, it is decided. Those that are one piece have no gap.
        let parts: Vec<_> = seen.parts.iter().take(9).collect();
        let pairs: Vec<_> = (0..parts.len()).flat_map(|one| (one + 1..parts.len()).map(move |other| (one, other))).collect();
        let claims = pairs.iter().map(|(one, other)| Claim { name: String::new(), kind: ClaimKind::Apart, region: pair(&parts[*one].name, &parts[*other].name, "0.05") });
        let start = Instant::now();
        let gaps = engine.check_claims(text, Vec::new(), claims.collect(), false).unwrap_or_else(|e| panic!("{name}: {e:?}"));
        let all = start.elapsed().as_secs_f64() * 1000.0;
        let mut told: Vec<String> = Vec::new();
        for ((one, other), checked) in pairs.iter().zip(&gaps) {
            let (is_right, answer) = match &checked.answer {
                ClaimAnswer::Kept => (true, "apart".to_owned()),
                ClaimAnswer::Broken { by, .. } => (true, format!("only {:.4}", 0.05 - by)),
                ClaimAnswer::Open { reason } => (reason.contains("one piece"), reason.clone()),
            };
            count += 1;
            wrong += usize::from(!is_right);
            told.push(format!("{}{} and {}: {answer}", if is_right { "" } else { "WRONG " }, parts[*one].name, parts[*other].name));
        }
        if !gaps.is_empty() {
            println!("      own {name}: {} pairs of parts, {all:.0} ms", gaps.len());
        }
        told.sort_by_key(|line| !line.starts_with("WRONG"));
        told.iter().take(3).for_each(|line| println!("            {line}"));
        println!("      own {name}: {entry}, {took:.0} ms with its measuring, {} triangles", checked[1].pieces);
    }
    (wrong, count)
}

fn gather(root: &Path, folder: &Path, files: &mut Vec<ProjectFile>) {
    for path in std::fs::read_dir(folder).into_iter().flatten().flatten().map(|entry| entry.path()) {
        if path.is_dir() {
            gather(root, &path, files);
        } else if let (Ok(inside), Ok(bytes)) = (path.strip_prefix(root), std::fs::read(&path)) {
            files.push(ProjectFile { path: inside.to_string_lossy().into_owned(), bytes: Some(bytes) });
        }
    }
}

fn main() {
    use ClaimKind::{Apart, Free, Solid, Weighs, Within};
    let asked = std::env::args().nth(1).unwrap_or_default();
    let models: [(&str, &str, Vec<(&str, ClaimKind, ClaimRegion, bool)>); 6] = [
        ("blocks", BLOCKS, vec![
            ("its volume, with a hollow", Weighs, volume("2 * side * side * side - 125", "1875"), true),
            ("a little more", Weighs, volume("1875.001", "1900"), false),
            ("a little less", Weighs, volume("0", "1874.999"), false),
        ]),
        ("bearing", BEARING, vec![
            ("a shaft fits", Free, rod("0 -10 high/2", "0 10 high/2", "bore - 0.02"), true),
            ("a shaft that is too thick", Free, rod("0 -10 high/2", "0 10 high/2", "bore + 0.1"), false),
            ("a bolt fits", Free, rod("gap 0 -5", "gap 0 high+5", "bolt - 0.01"), true),
            ("a bolt that is too thick", Free, rod("gap 0 -5", "gap 0 high+5", "bolt + 0.2"), false),
            ("a bolt beside the hole", Free, rod("gap+1 0 -5", "gap+1 0 high+5", "bolt - 0.01"), false),
            ("a wall round the bore", Solid, tube("0 -thick/2 high/2", "0 thick/2 high/2", "bore + 16", "bore"), true),
            ("a wall that is too thick", Solid, tube("0 -thick/2 high/2", "0 thick/2 high/2", "bore + 16.2", "bore"), false),
            ("a wall round the bolt", Solid, tube("gap 0 0", "gap 0 high-4", "bolt + 6", "bolt"), true),
            ("a wall up to the top", Solid, tube("gap 0 0", "gap 0 high", "bolt + 6", "bolt"), false),
            ("the head sinks in", Free, rod("gap 0 high-0.01", "gap 0 high+2", "bolt + 7.9"), true),
            ("a clear ring in the bore", Free, tube("0 -8 high/2", "0 8 high/2", "bore - 0.02", "10"), true),
            ("a clear ring that is too wide", Free, tube("0 -8 high/2", "0 8 high/2", "bore + 0.1", "10"), false),
            ("within its box", Within, block("-40 -thick/2 0", "40 thick/2 high"), true),
            ("within a smaller box", Within, block("-40 -thick/2 0", "40 thick/2 high-0.1"), false),
            ("full between the holes", Solid, block("bore/2+0.1 -thick/2 1", "gap-bolt/2-0.1 thick/2 high-4"), true),
            ("full up to the sunk head", Solid, block("bore/2+0.1 -thick/2 1", "gap-bolt/2-0.1 thick/2 high-3.1"), false),
            ("full across a hole", Solid, block("bore/2+0.1 -thick/2 1", "gap thick/2 high-3.1"), false),
            ("nothing far away", Free, block("100 100 100", "110 110 110"), true),
            ("free inside the material", Free, ball("bore/2+4 0 4", "2"), false),
            ("full where there is nothing", Solid, ball("0 0 high/2", "2"), false),
            ("full in the material", Solid, ball("bore/2+4 0 4", "2"), true),
        ]),
        ("box", BOX, vec![
            ("a board fits", Free, block("-width/2+wall -30+wall wall", "width/2-wall 30-wall 30"), true),
            ("a board that is too long", Free, block("-width/2+wall -30+wall wall", "width/2-wall+0.1 30-wall 30"), false),
            ("the floor is there", Solid, block("-width/2+4 -26 0.005", "width/2-4 26 wall"), true),
            ("a thicker floor", Solid, block("-width/2+4 -26 0.005", "width/2-4 26 wall+0.1"), false),
            ("the ball", Solid, ball("100 0 0", "19.9"), true),
            ("a larger ball", Solid, ball("100 0 0", "20.1"), false),
            ("in a ball", Within, ball("100 0 0", "20.1"), false),
            ("both within", Within, block("-width/2 -30 -10", "110 30 32"), true),
        ]),
        ("star", STAR, vec![
            ("a rod fits", Free, rod("0 0 0", "0 0 30", "23.95"), true),
            ("a thicker rod", Free, rod("0 0 0", "0 0 30", "24.1"), false),
            ("the ring is full", Solid, tube("0 0 0", "0 0 30", "35.9", "24"), true),
            ("a wider ring", Solid, tube("0 0 0", "0 0 30", "38", "24"), false),
            ("in a pipe", Within, rod("0 0 0", "0 0 30", "44"), true),
            ("in a narrower pipe", Within, rod("0 0 0", "0 0 30", "43.9"), false),
        ]),
        ("hinge", HINGE, vec![
            ("it turns", Apart, pair("leaf", "clip", "play - 0.01"), true),
            ("it turns with more play", Apart, pair("leaf", "clip", "play + 0.01"), false),
        ]),
        ("loose", LOOSE, vec![
            ("the ball is loose", Apart, pair("room", "ball", "1.97"), true),
            ("the ball is looser", Apart, pair("ball", "room", "2.01"), false),
            ("the eye turns", Apart, pair("eye", "cup", "0.19"), true),
            ("the eye turns with more play", Apart, pair("eye", "cup", "0.21"), false),
            ("the hat comes off", Apart, pair("hat", "cone", "0.2"), true),
            ("the hat is wider", Apart, pair("hat", "cone", "0.25"), false),
            ("one of several", Apart, pair("eye", "cup", "0.1"), true),
            ("far apart", Apart, pair("ball", "hat", "80"), true),
            ("not so far", Apart, pair("ball", "eye", "42.5"), false),
        ]),
    ];
    let (mut wrong, mut count, mut slowest) = (0, 0, (0.0, String::new()));
    for (model, source, cases) in models {
        let engine = Engine::new(256 << 20, None);
        let cases: Vec<_> = cases.into_iter().filter(|(name, ..)| format!("{model} {name}").contains(&asked)).collect();
        if cases.is_empty() {
            continue;
        }
        for (name, kind, region, holds) in cases {
            let claim = Claim { name: name.to_owned(), kind, region };
            let start = Instant::now();
            let checked = engine.check_claims(source.to_owned(), Vec::new(), vec![claim], false);
            let took = start.elapsed().as_secs_f64() * 1000.0;
            let checked = checked.unwrap_or_else(|e| panic!("{model}, {name}: {e:?}"));
            let is_right = match &checked[0].answer {
                ClaimAnswer::Kept => holds,
                ClaimAnswer::Broken { .. } => !holds,
                ClaimAnswer::Open { .. } => false,
            };
            count += 1;
            wrong += usize::from(!is_right);
            if took > slowest.0 {
                slowest = (took, format!("{model} {name}"));
            }
            println!("{} {model}: {name}: {took:.0} ms, {} triangles, {:?}", if is_right { "ok   " } else { "WRONG" }, checked[0].pieces, checked[0].answer);
        }
    }
    let (more_wrong, more) = own(&asked);
    (wrong, count) = (wrong + more_wrong, count + more);
    println!("{} of {count} as expected, slowest {:.0} ms: {}", count - wrong, slowest.0, slowest.1);
    if wrong > 0 {
        std::process::exit(1);
    }
}
