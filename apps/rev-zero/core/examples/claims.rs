//! Checks claims about formulas, times them, and fails when one is not answered as it must be.
//!
//! `cargo run --release --example claims [word in the name]`

use std::time::Instant;

use rev_zero_core::{Claim, ClaimAnswer, ClaimKind, ClaimRegion, Engine};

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

/// Nowhere farther off than that, everywhere or in a box.
fn follows(within: &str, from: &str, to: &str) -> ClaimRegion {
    ClaimRegion::Surface { within: within.to_owned(), from: words(from), to: words(to) }
}

fn volume(least: &str, most: &str) -> ClaimRegion {
    ClaimRegion::Volume { least: least.to_owned(), most: most.to_owned() }
}

/// Two balls that melt into one another.
const PEBBLE: &str = "bounds = [[-21, -13, -13], [21, 13, 13]];
function a(p) = norm(p - [8, 0, 0]) - 11;
function b(p) = norm(p + [8, 0, 0]) - 9;
function field(p) = (a(p) + b(p) - sqrt((a(p) - b(p)) * (a(p) - b(p)) + 16)) / 2;";
/// Rounded all round, with two holes that have sharp edges.
const PLATE: &str = "bounds = [[-31, -21, -1], [31, 21, 9]];
function rounded(p, s) = norm([max(abs(p.x) - s.x, 0), max(abs(p.y) - s.y, 0), max(abs(p.z) - s.z, 0)]) - 2;
function field(p) = max(rounded(p - [0, 0, 4], [28, 18, 2]), 5 - norm([p.x - 15, p.y]), 5 - norm([p.x + 15, p.y]));";

/// What only the triangles of a formula can answer: how close they are to it, and how much they hold.
fn mesh_cases() -> Vec<(String, String, Vec<Case>)> {
    use ClaimKind::{Follows, Weighs};
    let case = |name: &str, kind: ClaimKind, region: ClaimRegion, holds: bool| (name.to_owned(), false, kind, region, holds);
    let gyroid = format!("{}/../content/examples/gyroid-ball/main.field", env!("CARGO_MANIFEST_DIR"));
    let gyroid = std::fs::read_to_string(&gyroid).unwrap_or_else(|e| panic!("{gyroid}: {e}"));
    vec![
        ("pebble mesh".to_owned(), PEBBLE.to_owned(), vec![
            case("off by 0.05 at most", Follows, follows("0.05", "", ""), true),
            case("off by 0.005 at most", Follows, follows("0.005", "", ""), false),
            case("off by 0.05 at most in a box", Follows, follows("0.05", "0 -13 0", "8 0 13"), true),
            case("no less than 8 cm³", Weighs, volume("8000", "20000"), true),
            case("off by 0.2 at most", Follows, follows("0.2", "", ""), true),
            case("9 to 10 cm³", Weighs, volume("9000", "10000"), true),
            case("no more than 8 cm³", Weighs, volume("0", "8000"), false),
        ]),
        ("plate mesh".to_owned(), PLATE.to_owned(), vec![
            case("off by 0.5 at most", Follows, follows("0.5", "", ""), true),
            case("off by 0.05 at most", Follows, follows("0.05", "", ""), false),
        ]),
        ("gyroid mesh".to_owned(), gyroid, vec![
            case("off by 0.5 at most in a box", Follows, follows("0.5", "1 1 21", "4 4 24"), true),
            case("off by 0.1 at most", Follows, follows("0.1", "", ""), false),
        ]),
    ]
}

/// Its name, whether it is about every position of the sliders, what it says, where, and whether that is true.
type Case = (String, bool, ClaimKind, ClaimRegion, bool);

/// True, but too hard to decide in the time allowed. They must never be refused.
const HARD: [&str; 2] = ["a bulb fits, always", "in a sleeve, always"];

/// The examples of the app that are formulas, with what a person might ask of them.
fn example_cases() -> Vec<(String, String, Vec<Case>)> {
    use ClaimKind::{Free, Solid, Within};
    let read = |name: &str| {
        let path = format!("{}/../content/examples/{name}", env!("CARGO_MANIFEST_DIR"));
        std::fs::read_to_string(&path).unwrap_or_else(|e| panic!("{path}: {e}"))
    };
    let named = |cases: Vec<(&str, bool, ClaimKind, ClaimRegion, bool)>| {
        cases.into_iter().map(|(name, all, kind, region, holds)| (name.to_owned(), all, kind, region, holds)).collect()
    };
    let models = [
        ("gyroid-ball/main.field", named(vec![
            ("inside the ball", true, Within, ball("0 0 radius", "size"), true),
            ("inside a smaller ball", true, Within, ball("0 0 radius", "size - 0.5"), false),
            ("a hole through the middle", false, Free, rod("0 0 0", "0 0 size", "3"), false),
            ("a solid middle", false, Solid, ball("0 0 radius", "2"), false),
        ])),
        ("lattice-tube/main.field", named(vec![
            ("a rod fits", false, Free, rod("0 0 0", "0 0 height", "45"), true),
            ("a wider rod fits", false, Free, rod("0 0 0", "0 0 height", "45.6"), false),
            ("a rod fits, always", true, Free, rod("0 0 0", "0 0 height", "diameter - 2 * strut - 0.2"), true),
            ("a wider rod fits, always", true, Free, rod("0 0 0", "0 0 height", "diameter - 2 * strut + 0.2"), false),
            ("a solid ring", true, Solid, tube("0 0 0", "0 0 rim", "diameter", "diameter - 2 * strut"), true),
            ("a taller solid ring", true, Solid, tube("0 0 0", "0 0 rim+1", "diameter", "diameter - 2 * strut"), false),
            ("goes into a sleeve", true, Within, rod("0 0 0", "0 0 height", "diameter + 0.1"), true),
        ])),
        ("wave-shade/main.field", named(vec![
            ("a bulb fits", false, Free, rod("0 0 0", "0 0 height", "50"), true),
            ("a larger bulb fits", false, Free, rod("0 0 0", "0 0 height", "53"), false),
            ("a bulb fits, always", true, Free, rod("0 0 0", "0 0 height", "width * 0.7 - 2 * swell - 2 * wall - 2"), true),
            ("a larger bulb fits, always", true, Free, rod("0 0 0", "0 0 height", "width * 0.7 - 2 * swell"), false),
            ("in a sleeve", false, Within, rod("0 0 0", "0 0 height", "width + 2 * swell"), true),
            ("in a sleeve, always", true, Within, rod("0 0 0", "0 0 height", "width + 2 * swell + 2"), true),
            ("in a narrower sleeve", true, Within, rod("0 0 0", "0 0 height", "width + swell"), false),
        ])),
        ("light-bracket/infill.field", named(vec![
            ("stays clear of the arc", true, Free, rod("105.69 -20 -109.49", "105.69 20 -109.49", "214"), true),
            ("a larger arc", true, Free, rod("105.69 -20 -109.49", "105.69 20 -109.49", "215"), false),
        ])),
    ];
    models.into_iter().map(|(name, cases)| (name.to_owned(), read(name), cases)).collect()
}

const BEARING: &str = "
bore = 20.6; // [20.4:0.1:24]
bolt = 6.6; // [6.4:0.1:8]
gap = 26; // [24:0.5:28]
bounds = [[-40, -15, 0], [40, 15, 36]];
step = 1;
function rod(p, r) = norm(p) - r;
function round_box(p) = norm([max(abs(p.x) - 35, 0), max(abs(p.y) - 10, 0)]) - 5;
function field(p) = max(round_box(p), bore / 2 - norm([p.x, p.z - 20]),
  bolt / 2 - norm([p.x - gap, p.y]), bolt / 2 - norm([p.x + gap, p.y]));
";

/// Every step that a formula can be written with, and where along x it leaves material when nothing is shifted.
const STEPS: [(&str, &str, f64, f64); 36] = [
    ("add", "x + 3", -8.0, -3.0),
    ("subtract", "x - 3", -8.0, 3.0),
    ("multiply", "x * x - 9", -3.0, 3.0),
    ("divide", "6 / (x + 11) - 1", -5.0, 8.0),
    ("rest", "(x + 20) % 5 - 2", 0.0, 2.0),
    ("power", "pow(x + 12, 1.5) - 27", -8.0, -3.0),
    ("whole power", "pow(x, 3) - 8", -8.0, 2.0),
    ("min", "min(x - 1, 3 - x)", -8.0, 1.0),
    ("max", "max(x - 3, 1 - x)", 1.0, 3.0),
    ("atan2", "atan2(x, 2) - 45", -8.0, 2.0),
    ("equal", "(floor(x) == 2) ? -1 : 1", 2.0, 3.0),
    ("not equal", "(floor(x) != 2) ? 1 : -1", 2.0, 3.0),
    ("less", "(x < 2) ? -1 : 1", -8.0, 2.0),
    ("at most", "(x <= 2) ? -1 : 1", -8.0, 2.0),
    ("more", "(x > 2) ? -1 : 1", 2.0, 8.0),
    ("at least", "(x >= 2) ? -1 : 1", 2.0, 8.0),
    ("and", "(x > 1 && x < 3) ? -1 : 1", 1.0, 3.0),
    ("or", "(x < 1 || x > 3) ? 1 : -1", 1.0, 3.0),
    ("either", "(x > 0) ? x - 4 : -1", -8.0, 4.0),
    ("not", "!(x > 2) ? 1 : -1", 2.0, 8.0),
    ("minus", "-x - 3", -3.0, 8.0),
    ("abs", "abs(x) - 3", -3.0, 3.0),
    ("sign", "sign(x - 1)", -8.0, 1.0),
    ("sin", "0.5 - sin(30 * x)", 1.0, 5.0),
    ("cos", "0.5 - cos(30 * x)", -2.0, 2.0),
    ("tan", "tan(9 * x) - 1", -8.0, 5.0),
    ("asin", "asin(x / 12) - 30", -8.0, 6.0),
    ("acos", "acos(x / 12) - 60", 6.0, 8.0),
    ("atan", "atan(x) - 45", -8.0, 1.0),
    ("sqrt", "sqrt(x + 12) - 3", -8.0, -3.0),
    ("exp", "exp(x) - 2.718281828", -8.0, 1.0),
    ("ln", "ln(x + 12) - 2.302585093", -8.0, -2.0),
    ("log", "log(x + 12) - 1", -8.0, -2.0),
    ("floor", "floor(x) - 2.5", -8.0, 3.0),
    ("ceil", "ceil(x) - 2.5", -8.0, 2.0),
    ("round", "round(x) - 2.5", -8.0, 2.5),
];

/// One right and one wrong claim of each kind about a formula that uses the step, each 0.1 mm from where the material ends,
/// for every position of a slider that moves it all.
fn step_cases(formula: &str, low: f64, high: f64) -> (String, Vec<Case>) {
    let model = format!(
        "s = 0.3; // [0:0.1:1]\nbounds = [[-12, -2, -2], [12, 2, 2]];\nfunction along(x) = {formula};\n\
         function field(p) = max(max(-7 - (p.x - s), p.x - s - 7), along(p.x - s));"
    );
    // The end that the formula makes, and which way is out of the material.
    let (end, out) = if high < 7.0 { (high, 1.0) } else { (low, -1.0) };
    let slab = |a: f64, b: f64| block(&format!("{}+s -1 -1", a.min(b)), &format!("{}+s 1 1", a.max(b)));
    let cases = [
        ("free", true, ClaimKind::Free, 0.1, 0.9),
        ("free", false, ClaimKind::Free, -0.1, 0.9),
        ("solid", true, ClaimKind::Solid, -0.9, -0.1),
        ("solid", false, ClaimKind::Solid, -0.9, 0.1),
    ];
    let cases = cases.map(|(name, holds, kind, from, to)| {
        (format!("{name} {holds}"), true, kind, slab(end + out * from, end + out * to), holds)
    });
    (model, cases.into())
}

fn main() {
    use ClaimKind::{Free, Solid, Within};
    let cases: Vec<(&str, bool, ClaimKind, ClaimRegion, bool)> = vec![
        ("shaft of 20 passes", true, Free, rod("0 -30 20", "0 30 20", "20"), true),
        ("shaft of the bore passes", true, Free, rod("0 -30 20", "0 30 20", "bore"), true),
        ("shaft of 20.5 passes", true, Free, rod("0 -30 20", "0 30 20", "20.5"), false),
        ("bolt passes", true, Free, rod("gap 0 -5", "gap 0 50", "6"), true),
        ("bolt at 26 passes", true, Free, rod("26 0 -5", "26 0 50", "6"), false),
        ("bolt at 26 passes", false, Free, rod("26 0 -5", "26 0 50", "6"), true),
        ("wall over the bore", true, Solid, tube("0 -15 20", "0 15 20", "bore + 8", "bore"), true),
        ("wall of 5 over the bore", true, Solid, tube("0 -15 20", "0 15 20", "bore + 10", "bore"), false),
        ("foot is solid", true, Solid, block("-18 -14 0", "18 14 7"), true),
        ("foot of 9 is solid", true, Solid, block("-18 -14 0", "18 14 9"), false),
        ("fits", true, Within, block("-40 -15 0", "40 15 36"), true),
        ("fits in less", true, Within, block("-39.9 -15 0", "40 15 36"), false),
    ];
    let engine = Engine::new(64 << 20, None);
    engine.set_entry("main.field".to_owned());
    let cases = cases.into_iter().map(|(name, all, kind, region, holds)| (name.to_owned(), all, kind, region, holds)).collect();
    let mut models = vec![("bearing".to_owned(), BEARING.to_owned(), cases)];
    for (name, formula, low, high) in STEPS {
        let (model, cases) = step_cases(formula, low, high);
        models.push((name.to_owned(), model, cases));
    }
    models.extend(example_cases());
    models.extend(mesh_cases());
    let mut wrong = 0;
    let all = models.into_iter().flat_map(|(model, text, cases)| {
        cases.into_iter().map(move |(name, all, kind, region, holds)| (format!("{model}: {name}"), text.clone(), all, kind, region, holds))
    });
    // Only those whose name has the word that is given, if one is.
    let word = std::env::args().nth(1).unwrap_or_default();
    for (name, text, everywhere, kind, region, holds) in all.filter(|case| case.0.contains(&word)) {
        let claim = Claim { name: name.clone(), kind, region };
        let begun = Instant::now();
        let checked = match engine.check_claims(text, Vec::new(), vec![claim], everywhere) {
            Ok(checked) => checked,
            Err(e) => panic!("{name}: {e}"),
        };
        let time = begun.elapsed();
        for one in checked {
            let is_right = match one.answer {
                ClaimAnswer::Kept => holds,
                ClaimAnswer::Broken { .. } => !holds,
                ClaimAnswer::Open { .. } => HARD.iter().any(|hard| name.ends_with(hard)),
            };
            wrong += i32::from(!is_right);
            println!("{} {name}: {:?}, {} pieces, {time:.1?}", if is_right { "ok   " } else { "WRONG" }, one.answer, one.pieces);
        }
    }
    std::process::exit(i32::from(wrong > 0));
}
