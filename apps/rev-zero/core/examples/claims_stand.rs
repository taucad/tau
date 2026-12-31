//! Counts the claims that have to be checked again after a change, and fails when one is that need not be, or when an answer
//! that was kept is not what a fresh check says.
//!
//! `cargo run --release --example claims_stand`

use std::collections::HashMap;
use std::time::Instant;

use rev_zero_core::{Claim, ClaimAnswer, ClaimKind, ClaimRegion, Engine};

fn words(text: &str) -> Vec<String> {
    text.split_whitespace().map(str::to_owned).collect()
}

fn claim(name: &str, kind: ClaimKind, region: ClaimRegion) -> Claim {
    Claim { name: name.to_owned(), kind, region }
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

/// A plate with a hole at either end, a pin in the left one, and whatever is added.
struct Plate {
    left: f64,
    right: f64,
    pin: f64,
    more: &'static str,
}

const PLATE: Plate = Plate { left: 8.0, right: 8.0, pin: 5.0, more: "" };

impl Plate {
    fn text(&self) -> String {
        let Self { left, right, pin, more } = self;
        format!(
            "left = {left}; right = {right}; pin = {pin};
$fn = 64;
module plate() {{ difference() {{
  translate([-50, -15, 0]) cube([100, 30, 10]);
  translate([-35, 0, -1]) cylinder(d = left, h = 12);
  translate([35, 0, -1]) cylinder(d = right, h = 12);
}} }}
module pin() {{ translate([-35, 0, -5]) cylinder(d = pin, h = 20); }}
plate();
pin();
{more}
"
        )
    }
}

/// Every claim is about the left end but the last four.
fn claims() -> Vec<Claim> {
    use ClaimKind::{Apart, Free, Solid, Weighs, Within};
    vec![
        claim("a wall round the hole", Solid, tube("-35 0 0", "-35 0 10", "16", "8")),
        claim("play round the pin", Free, tube("-35 0 0", "-35 0 10", "7.9", "5")),
        claim("the end is full", Solid, block("-50 -15 0", "-40 15 10")),
        claim("no room for a screw head", Free, rod("-35 10 5", "-35 10 20", "6")),
        claim("nothing on top", Free, block("-50 -15 16", "-20 15 40")),
        claim("not higher than it may be", Within, block("-60 -20 -5", "60 20 15")),
        claim("a wall round the other hole", Solid, tube("35 0 0", "35 0 10", "16", "8")),
        claim("a bolt through the other hole", Free, rod("35 0 -5", "35 0 15", "7.9")),
        claim("the pin is loose", Apart, ClaimRegion::Parts { one: "plate".to_owned(), other: "pin".to_owned(), gap: "1".to_owned() }),
        claim("not too much plastic", Weighs, ClaimRegion::Volume { least: "0".to_owned(), most: "40000".to_owned() }),
    ]
}

const FORMULA: &str = "
bore = 10; // [6:1:14]
bounds = [[-20, -20, -5], [20, 20, 5]];
function field(p) = max(norm([p.x, p.y]) - 18, bore / 2 - norm([p.x, p.y]), abs(p.z) - 4);
";

/// What was found, by the name of what it was found from.
#[derive(Default)]
struct Kept(HashMap<Vec<u8>, ClaimAnswer>);

/// A place is where the claim is false, and there may be many.
fn same(one: &ClaimAnswer, other: &ClaimAnswer) -> bool {
    std::mem::discriminant(one) == std::mem::discriminant(other)
}

impl Kept {
    /// Checks what has no answer yet, and then all of it afresh. Says which claims were checked, and counts wrong ones.
    fn look(&mut self, engine: &Engine, text: &str, claims: &[Claim], everywhere: bool, wrong: &mut usize) -> Vec<String> {
        // The model is made once before, so that the times are those of the claims.
        engine.name_claims(text.to_owned(), Vec::new(), claims.to_vec(), everywhere).expect("the claims can be named");
        let start = Instant::now();
        let names = engine.name_claims(text.to_owned(), Vec::new(), claims.to_vec(), everywhere).expect("the claims can be named");
        let naming = start.elapsed();
        let due: Vec<usize> = (0..claims.len()).filter(|at| !self.0.contains_key(&names[*at])).collect();
        let start = Instant::now();
        let fresh = engine.check_claims(text.to_owned(), Vec::new(), claims.to_vec(), everywhere).expect("the claims can be checked");
        println!("      {} due, naming {:.1} ms, checking all {:.1} ms", due.len(), naming.as_secs_f64() * 1e3, start.elapsed().as_secs_f64() * 1e3);
        for at in &due {
            self.0.insert(names[*at].clone(), fresh[*at].answer.clone());
        }
        for (name, fresh) in names.iter().zip(&fresh) {
            if !same(&self.0[name], &fresh.answer) {
                *wrong += 1;
                println!("WRONG {}: kept {:?}, and now {:?}", fresh.claim.name, self.0[name], fresh.answer);
            }
        }
        due.iter().map(|at| claims[*at].name.clone()).collect()
    }
}

fn main() {
    let engine = Engine::new(256 << 20, None);
    let mut wrong = 0;
    let expect = |what: &str, due: &[String], wanted: &[&str]| {
        let is_right = due == wanted;
        println!("{} {what}: checked {due:?}", if is_right { "ok   " } else { "WRONG" });
        if !is_right {
            println!("      wanted {wanted:?}");
        }
        usize::from(!is_right)
    };

    let all: Vec<Claim> = claims();
    let names: Vec<&str> = all.iter().map(|claim| claim.name.as_str()).collect();
    let [wall, play, full, head, top, high, other_wall, other_bolt, loose, plastic] = names[..] else { panic!("ten claims") };
    let mut kept = Kept::default();
    let steps: Vec<(&str, Plate, Vec<&str>)> = vec![
        ("the plate as it was made", PLATE, names.clone()),
        ("the same again", PLATE, vec![]),
        // No triangle reaches the wall or the bolt before or after, and both stay on the same side.
        ("the other hole is wider", Plate { right: 7.95, ..PLATE }, vec![loose, plastic]),
        ("the other hole is as wide as the wall", Plate { right: 15.0, ..PLATE }, vec![other_wall, loose, plastic]),
        ("a knob on the other end", Plate { more: "translate([20, 0, 9]) cylinder(d = 6, h = 5);", ..PLATE }, vec![loose, plastic]),
        ("a knob that is too high", Plate { more: "translate([20, 0, 9]) cylinder(d = 6, h = 9);", ..PLATE }, vec![high, loose, plastic]),
        ("back as it was", PLATE, vec![]),
        ("a thicker pin", Plate { pin: 6.0, ..PLATE }, vec![play, loose, plastic]),
        // The top is cut into other triangles, and one of those reaches where the screw head would be.
        ("a wider hole", Plate { left: 9.0, ..PLATE }, vec![wall, head, loose, plastic]),
        ("something on top of it", Plate { more: "translate([-45, -10, 9]) cube([4, 4, 10]);", ..PLATE }, vec![top, high, loose, plastic]),
        ("back once more", PLATE, vec![]),
    ];
    let _ = (full, other_bolt);
    let mut wrongs = 0;
    for (what, plate, wanted) in steps {
        let due = kept.look(&engine, &plate.text(), &all, false, &mut wrongs);
        wrong += expect(what, &due, &wanted);
    }
    // All are true of the plate as it was made, but one.
    let made = engine.check_claims(PLATE.text(), Vec::new(), all.clone(), false).expect("the claims can be checked");
    wrong += made.iter().filter(|one| if one.claim.name == head { !matches!(one.answer, ClaimAnswer::Broken { .. }) } else { one.answer != ClaimAnswer::Kept }).count();

    // A hole that grows by little steps, in the part and into the region: whatever has the same name has the same answer.
    let near: Vec<Claim> = all[..8].to_vec();
    let mut checked = 0;
    for step in 0..60 {
        let plate = Plate { left: 7.0 + f64::from(step) * 0.05, right: 7.0 + f64::from(step % 13) * 0.75, ..PLATE };
        checked += kept.look(&engine, &plate.text(), &near, false, &mut wrongs).len();
    }
    println!("60 plates with two holes that change: {checked} of {} claims were checked", 60 * near.len());

    // A formula is read whole, but not its names and its spaces.
    engine.set_entry("main.field".to_owned());
    let mut kept = Kept::default();
    let formula = [claim("a bolt", ClaimKind::Free, rod("0 0 -5", "0 0 5", "bore - 0.1")), claim("a wall", ClaimKind::Solid, tube("0 0 -3", "0 0 3", "34", "bore + 0.1"))];
    let both = ["a bolt", "a wall"];
    for (what, text, everywhere, wanted) in [
        ("a formula", FORMULA.to_owned(), true, &both[..]),
        ("with a word about it", format!("// A washer.\n{FORMULA}"), true, &[]),
        ("as the slider stands", FORMULA.to_owned(), false, &both),
        ("a wider slider", FORMULA.replace("6:1:14", "6:1:16"), true, &both),
        ("another formula", FORMULA.replace("- 18", "- 17.5"), true, &both),
    ] {
        let due = kept.look(&engine, &text, &formula, everywhere, &mut wrongs);
        wrong += expect(what, &due, wanted);
    }
    // What is about its triangles also goes by how fine they are, which the formula does not say.
    let mut meshed = Kept::default();
    let shape = [
        claim("a bolt", ClaimKind::Free, rod("0 0 -5", "0 0 5", "bore - 0.1")),
        claim("not too much plastic", ClaimKind::Weighs, ClaimRegion::Volume { least: "0".to_owned(), most: "7340".to_owned() }),
        claim("what is printed is the shape", ClaimKind::Follows, ClaimRegion::Surface { within: "0.3".to_owned(), from: words("14 -4 -2"), to: words("20 4 2") }),
    ];
    let all = ["a bolt", "not too much plastic", "what is printed is the shape"];
    // No step of the formula is 3 or 0.5: one that is would be found in another place, and all be named anew.
    for (what, step, wanted) in [("fine triangles", "0.5", &all[..]), ("the same triangles", "0.5", &[]), ("coarse triangles", "3", &all[1..])] {
        let due = meshed.look(&engine, &format!("step = {step};\n{FORMULA}"), &shape, false, &mut wrongs);
        wrong += expect(what, &due, wanted);
    }
    wrong += usize::from(kept.0.values().filter(|answer| **answer == ClaimAnswer::Kept).count() < 4);
    println!("{} wrong", wrong + wrongs);
    std::process::exit(i32::from(wrong + wrongs > 0));
}
