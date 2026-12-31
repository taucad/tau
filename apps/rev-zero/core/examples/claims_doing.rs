//! Checks claims about what models do and how they are made: hinges, slides, ways out, tools that reach, walls and printing.
//! Each true claim stands beside a false neighbour. It times them, and fails when one is not answered as it must be.
//!
//! `cargo run --release --example claims_doing [word in the name]`
//! `cargo run --release --example claims_doing -- --all [name]` looks at the app's own examples, whatever comes out.

use std::path::Path;
use std::time::Instant;

use rev_zero_core::{Claim, ClaimAnswer, ClaimKind, ClaimRegion, Engine, ProjectFile, claims_told};

fn words(text: &str) -> Vec<String> {
    text.split_whitespace().map(str::to_owned).collect()
}

fn hinge(parts: [&str; 2], from: &str, to: &str, [start, end]: [&str; 2], gap: &str) -> ClaimRegion {
    let [one, other] = parts.map(str::to_owned);
    ClaimRegion::Hinge { one, other, from: words(from), to: words(to), start: start.to_owned(), end: end.to_owned(), gap: gap.to_owned() }
}

fn slide(parts: [&str; 2], by: &str, gap: &str) -> ClaimRegion {
    let [one, other] = parts.map(str::to_owned);
    ClaimRegion::Slide { one, other, by: words(by), gap: gap.to_owned() }
}

fn way(part: &str, toward: &str, gap: &str) -> ClaimRegion {
    ClaimRegion::Way { part: part.to_owned(), toward: words(toward), gap: gap.to_owned() }
}

fn assembly(gap: &str) -> ClaimRegion {
    ClaimRegion::Assembly { gap: gap.to_owned() }
}

fn reach(at: &str, toward: &str, [diameter, length, holder]: [&str; 3]) -> ClaimRegion {
    ClaimRegion::Reach { at: words(at), toward: words(toward), diameter: diameter.to_owned(), length: length.to_owned(), holder: holder.to_owned() }
}

fn walls(least: &str) -> ClaimRegion {
    ClaimRegion::Walls { part: None, least: least.to_owned() }
}

/// The same of one part.
fn of(part: &str, mut region: ClaimRegion) -> ClaimRegion {
    if let ClaimRegion::Walls { part: one, .. } | ClaimRegion::Print { part: one, .. } = &mut region {
        *one = Some(part.to_owned());
    }
    region
}

fn print(up: &str, angle: &str) -> ClaimRegion {
    ClaimRegion::Print { part: None, up: words(up), angle: angle.to_owned() }
}

/// A leaf on a pin between two ears, over a floor that it meets when it turns too far.
const HINGE: &str = "
play = 0.2; // [0.05:0.05:1]
$fn = 96;
module leaf() { difference() { union() { rotate([90, 0, 0]) cylinder(d = 12, h = 10, center = true); translate([0, -5, -2]) cube([30, 10, 4]); } rotate([90, 0, 0]) cylinder(d = 6 + 2 * play, h = 11, center = true); } }
module base() { rotate([90, 0, 0]) cylinder(d = 6, h = 24, center = true); for (side = [-1, 1]) translate([0, side * (8 + play), 0]) rotate([90, 0, 0]) cylinder(d = 12, h = 6, center = true); translate([-20, -12, -12]) cube([60, 24, 4]); for (side = [-1, 1]) translate([-6, side * (8 + play) - 3, -12]) cube([12, 6, 12]); }
base();
leaf();
";

/// A box with a drawer, and a pot whose lid has a lip.
const DRAWER: &str = "
play = 0.3;
module box() { difference() { translate([0, 0, 0]) cube([60, 40, 24]); translate([2, -1, 2]) cube([56, 39, 20]); } }
module drawer() { translate([2 + play, 0, 2 + play]) difference() { cube([56 - 2 * play, 37, 20 - 2 * play]); translate([2, 2, 2]) cube([52 - 2 * play, 33, 40]); } }
module pot() { translate([100, 0, 0]) difference() { cylinder(d = 40, h = 30, $fn = 72); translate([0, 0, 2]) cylinder(d = 36, h = 40, $fn = 72); } }
module lid() { translate([100, 0, 30.02]) { cylinder(d = 40, h = 2, $fn = 72); translate([0, 0, -3]) cylinder(d = 36 - 2 * play, h = 3.5, $fn = 72); } }
box();
drawer();
pot();
lid();
";

/// A ball in a cage, which no straight way leads out of, and a peg on a slant.
const CAGE: &str = "
module cage() { difference() { cube(30, center = true); cube(24, center = true); for (turn = [[0, 0, 0], [90, 0, 0], [0, 90, 0]]) rotate(turn) cylinder(d = 14, h = 40, center = true, $fn = 48); } }
module ball() { sphere(d = 18, $fn = 48); }
module block() { translate([60, 0, 0]) difference() { cube(30, center = true); rotate([0, 30, 0]) cylinder(d = 8.4, h = 60, $fn = 48); } }
module peg() { translate([60, 0, 0]) rotate([0, 30, 0]) translate([0, 0, 0.1]) cylinder(d = 8, h = 30, $fn = 48); }
cage();
ball();
block();
peg();
";

/// A plate with a deep pocket, and a wall beside a slot.
const PLATE: &str = "
wall = 1.2;
difference() {
  cube([80, 40, 20]);
  translate([10, 10, 5]) cube([20, 20, 20]);
  translate([30 + wall, 10, 12]) cube([10, 20, 20]);
  translate([60, 20, -1]) cylinder(d = 6, h = 30, $fn = 48);
}
";

/// An arm that leans out, a flat one, and a hole through an upright.
const LEAN: &str = "
flat = false;
module foot() { translate([-10, -10, 0]) cube([20, 20, 30]); }
module arm() { rotate([90, 0, 0]) linear_extrude(20, center = true) polygon([[9, 8], [9, 30], [31, 30]]); }
module shelf() { translate([9, -10, 25]) cube([15, 20, 5]); }
foot();
if (flat) shelf(); else arm();
";

const SHELF: &str = "
translate([-10, -10, 0]) cube([20, 20, 30]);
translate([9, -10, 25]) cube([15, 20, 5]);
";

/// A cone on its tip beside a post, and a ball on the bed.
const DROP: &str = "
cylinder(d = 10, h = 40, $fn = 24);
translate([0, 0, 20]) cylinder(d1 = 10, d2 = 34, h = 12, $fn = 24);
translate([0, 0, 32]) cylinder(d1 = 34, d2 = 0, h = 17, $fn = 24);
";

const POINT: &str = "
cylinder(d = 10, h = 40, $fn = 24);
translate([0, 0, 40]) cylinder(d = 30, h = 3, $fn = 24);
translate([12, 0, 30]) cylinder(d1 = 0, d2 = 5, h = 10.5, $fn = 24);
";

fn gather(root: &Path, folder: &Path, files: &mut Vec<ProjectFile>) {
    for path in std::fs::read_dir(folder).into_iter().flatten().flatten().map(|entry| entry.path()) {
        if path.is_dir() {
            gather(root, &path, files);
        } else if let (Ok(inside), Ok(bytes)) = (path.strip_prefix(root), std::fs::read(&path)) {
            files.push(ProjectFile { path: inside.to_string_lossy().into_owned(), bytes: Some(bytes) });
        }
    }
}

/// An engine with one of the app's own examples, and the text that it begins with. None when it does not build here.
fn example(name: &str) -> Option<(Engine, String)> {
    let folder = Path::new(env!("CARGO_MANIFEST_DIR")).join("../content/examples").join(name);
    let mut files = Vec::new();
    gather(&folder, &folder, &mut files);
    let mut paths: Vec<String> = files.iter().map(|file| file.path.clone()).collect();
    paths.sort_by_key(|path| (*path != format!("{name}.usda"), !path.starts_with("main.")));
    let entry = paths.into_iter().next()?;
    let text = files.iter().find(|file| file.path == entry).and_then(|file| String::from_utf8(file.bytes.clone()?).ok())?;
    let engine = Engine::new(256 << 20, None);
    engine.set_entry(entry);
    engine.set_files(files);
    Some((engine, text))
}

/// What is found about each of the app's own examples. What must come out is not known beforehand.
fn look_at_all(asked: &str) {
    let root = format!("{}/../content/examples", env!("CARGO_MANIFEST_DIR"));
    let folders = std::fs::read_dir(&root).unwrap_or_else(|e| panic!("{root}: {e}")).flatten();
    let mut names: Vec<String> = folders.map(|folder| folder.file_name().to_string_lossy().into_owned()).filter(|name| name.contains(asked)).collect();
    names.sort();
    for name in names {
        let Some((engine, text)) = example(&name) else { continue };
        for (name_of, kind, region) in [("goes together", ClaimKind::Moves, assembly("0.005")), ("walls", ClaimKind::Made, walls("0.8")), ("prints", ClaimKind::Made, print("0 0 1", "45"))] {
            let claim = Claim { name: name_of.to_owned(), kind, region };
            let start = Instant::now();
            let Ok(checked) = engine.check_claims(text.clone(), Vec::new(), vec![claim], false) else { break };
            let took = start.elapsed().as_secs_f64() * 1000.0;
            let pieces = checked[0].pieces;
            println!("{name}: {took:.0} ms, {pieces} looks. {}", claims_told(checked).person.lines().next().unwrap_or_default());
        }
    }
}

fn main() {
    use ClaimKind::{Made, Moves};
    let asked = std::env::args().nth(1).unwrap_or_default();
    if asked == "--all" {
        return look_at_all(&std::env::args().nth(2).unwrap_or_default());
    }
    let (leaf, sides) = (["base", "leaf"], ["box", "drawer"]);
    let models: Vec<(&str, &str, Vec<(&str, ClaimKind, ClaimRegion, bool)>)> = vec![
        ("hinge", HINGE, vec![
            ("it opens upright", Moves, hinge(leaf, "0 0 0", "0 1 0", ["0", "-90"], "0.1"), true),
            ("it opens all the way over", Moves, hinge(leaf, "0 0 0", "0 1 0", ["0", "-180"], "play - 0.02"), true),
            ("it opens with more play than it has", Moves, hinge(leaf, "0 0 0", "0 1 0", ["0", "-180"], "play + 0.02"), false),
            ("it folds down to the floor", Moves, hinge(leaf, "0 0 0", "0 1 0", ["0", "11"], "0.1"), true),
            ("it folds down through the floor", Moves, hinge(leaf, "0 0 0", "0 1 0", ["0", "15"], "0.1"), false),
            ("it goes round and round", Moves, hinge(leaf, "0 0 0", "0 1 0", ["0", "360"], "0.1"), false),
            ("about a line beside the pin", Moves, hinge(leaf, "0.5 0 0", "0.5 1 0", ["0", "-90"], "0.05"), false),
            ("from upright to over", Moves, hinge(leaf, "0 0 0", "0 1 0", ["-90", "-170"], "0.1"), true),
        ]),
        ("drawer", DRAWER, vec![
            ("it opens", Moves, slide(sides, "0 -36 0", "play - 0.01"), true),
            ("it goes in further", Moves, slide(sides, "0 1.5 0", "0.1"), false),
            ("it opens on a slant", Moves, slide(sides, "1 -36 0", "0.1"), false),
            ("the drawer comes out", Moves, way("drawer", "0 -1 0", "play - 0.01"), true),
            ("the drawer comes out at the back", Moves, way("drawer", "0 1 0", "0.1"), false),
            ("all of it prints as it stands", Made, print("0 0 1", "45"), false),
            ("the drawer prints", Made, of("drawer", print("0 0 1", "45")), true),
            ("the box prints", Made, of("box", print("0 0 1", "45")), false),
            ("the box prints on its back", Made, of("box", print("0 -1 0", "45")), true),
            ("the walls of the drawer", Made, of("drawer", walls("1.95")), true),
            ("the walls of the drawer, thicker", Made, of("drawer", walls("2.05")), false),
            ("the lid comes off", Moves, way("lid", "0 0 1", "0.005"), true),
            ("the lid comes off sideways", Moves, way("lid", "1 0 0", "0.005"), false),
            ("it all goes together", Moves, assembly("0.005"), true),
        ]),
        ("cage", CAGE, vec![
            ("the peg comes out", Moves, way("peg", "sin(30) 0 cos(30)", "0.1"), true),
            ("the peg comes out upright", Moves, way("peg", "0 0 1", "0.1"), false),
            ("the ball comes out", Moves, way("ball", "0 0 1", "0.1"), false),
        ]),
        ("plate", PLATE, vec![
            ("a mill reaches the pocket", Made, walls("wall - 0.01"), true),
            ("walls that are thicker", Made, walls("wall + 0.1"), false),
            ("a cutter reaches the floor", Moves, reach("20 20 5", "0 0 1", ["6", "20", "30"]), true),
            ("a cutter that is too short", Moves, reach("20 20 5", "0 0 1", ["6", "12", "30"]), false),
            ("a cutter that is too thick", Moves, reach("20 20 5", "0 0 1", ["21", "20", "30"]), false),
            ("a cutter from the side", Moves, reach("20 20 5", "1 0 0", ["6", "20", "30"]), false),
            ("a drill goes through", Moves, reach("60 20 0", "0 0 1", ["5.9", "30", "20"]), true),
            ("it prints lying", Made, print("0 0 1", "45"), true),
            ("it prints on its side", Made, print("0 1 0", "45"), false),
        ]),
        ("lean", LEAN, vec![
            ("the arm prints", Made, print("0 0 1", "45"), true),
            ("the arm prints steeper", Made, print("0 0 1", "40"), false),
            ("the arm prints on its head", Made, print("0 0 -1", "45"), true),
        ]),
        ("shelf", SHELF, vec![("the shelf prints", Made, print("0 0 1", "45"), false), ("on its side", Made, print("0 1 0", "45"), true)]),
        ("drop", DROP, vec![("a cone that widens", Made, print("0 0 1", "45"), true), ("a cone that widens, steeper", Made, print("0 0 1", "40"), false)]),
        ("point", POINT, vec![("a tip that hangs", Made, print("0 0 1", "45"), false)]),
        ("scissor-lift", "", vec![
            ("the first pin turns in its hole", Moves, hinge(["Base", "Lower"], "0 0 16", "0 -1 16", ["-17", "25"], "0.15"), true),
            ("it turns with more play than it has", Moves, hinge(["Base", "Lower"], "0 0 16", "0 -1 16", ["-17", "25"], "0.25"), false),
            ("the arms go down through the base", Moves, hinge(["Base", "Lower"], "0 0 16", "0 -1 16", ["-17", "-40"], "0.15"), false),
        ]),
        ("drawer-box", "", vec![
            ("the drawer runs in its slot", Moves, slide(["Case", "Drawer/Tray"], "0 30 0", "0.9"), true),
            ("the drawer goes through the back", Moves, slide(["Case", "Drawer/Tray"], "0 32 0", "0.9"), false),
        ]),
    ];
    let (mut wrong, mut count, mut slowest) = (0, 0, (0.0, String::new()));
    for (model, source, cases) in models {
        // Without a source of its own it is one of the app's examples.
        let (engine, source) = if source.is_empty() { example(model).unwrap_or_else(|| panic!("{model} is not there")) } else { (Engine::new(256 << 20, None), source.to_owned()) };
        for (name, kind, region, holds) in cases.into_iter().filter(|(name, ..)| format!("{model} {name}").contains(&asked)) {
            let claim = Claim { name: name.to_owned(), kind, region };
            let start = Instant::now();
            let checked = engine.check_claims(source.clone(), Vec::new(), vec![claim], false).unwrap_or_else(|e| panic!("{model}, {name}: {e:?}"));
            let took = start.elapsed().as_secs_f64() * 1000.0;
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
            let pieces = checked[0].pieces;
            let told = claims_told(checked);
            println!("{} {model}: {took:.0} ms, {pieces} looks. {}", if is_right { "ok   " } else { "WRONG" }, told.person.lines().next().unwrap_or_default());
        }
    }
    println!("{} of {count} as expected, slowest {:.0} ms: {}", count - wrong, slowest.0, slowest.1);
    if wrong > 0 {
        std::process::exit(1);
    }
}
