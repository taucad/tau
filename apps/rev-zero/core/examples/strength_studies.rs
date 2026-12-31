//! Whole studies of strength, as the assistant writes them, on parts as the app draws them, against answers that are known
//! from formulas. Fails when one leaves its band, or when a change costs more solves than it should.
//!
//! `cargo run --release --example strength_studies`

use std::f64::consts::PI;
use std::process::ExitCode;
use std::time::Instant;

use rev_zero_core::*;

type Error = Box<dyn std::error::Error>;

/// Rings that run with the solid on their left, and the triangles between them, pulled up from `low` to `high`.
fn pulled(rings: &[Vec<[f64; 2]>], caps: &[[[f64; 2]; 3]], low: f64, high: f64) -> PartMesh {
    let (mut vertices, mut indices, mut count) = (vec![], vec![], 0u32);
    let mut add = |corners: [[f64; 3]; 3]| {
        let along = |a: [f64; 3], b: [f64; 3]| -> [f64; 3] { std::array::from_fn(|x| b[x] - a[x]) };
        let (u, v) = (along(corners[0], corners[1]), along(corners[0], corners[2]));
        let across: [f64; 3] = std::array::from_fn(|x| u[(x + 1) % 3] * v[(x + 2) % 3] - u[(x + 2) % 3] * v[(x + 1) % 3]);
        let long = across.iter().map(|v| v * v).sum::<f64>().sqrt();
        for corner in corners {
            vertices.extend(corner.iter().chain(&across.map(|v| v / long)).flat_map(|v| (*v as f32).to_le_bytes()));
            indices.extend(count.to_le_bytes());
            count += 1;
        }
    };
    let up = |p: [f64; 2], z: f64| [p[0], p[1], z];
    for ring in rings {
        for (i, p) in ring.iter().enumerate() {
            let q = ring[(i + 1) % ring.len()];
            add([up(*p, low), up(q, low), up(q, high)]);
            add([up(*p, low), up(q, high), up(*p, high)]);
        }
    }
    for [a, b, c] in caps {
        add([up(*a, low), up(*c, low), up(*b, low)]);
        add([up(*a, high), up(*b, high), up(*c, high)]);
    }
    PartMesh { vertices, indices, edges: vec![], triangle_count: count / 3 }
}

fn block(x: [f64; 2], y: [f64; 2], z: [f64; 2]) -> PartMesh {
    let [a, b, c, d] = [[x[0], y[0]], [x[1], y[0]], [x[1], y[1]], [x[0], y[1]]];
    pulled(&[vec![a, b, c, d]], &[[a, b, c], [a, c, d]], z[0], z[1])
}

fn ring(radius: f64, many: usize) -> Vec<[f64; 2]> {
    (0..many).map(|i| 2.0 * PI * i as f64 / many as f64).map(|a| [radius * a.cos(), radius * a.sin()]).collect()
}

/// A pipe, or without a bore a rod.
fn pipe(inner: f64, outer: f64, low: f64, high: f64) -> PartMesh {
    let (out, within) = (ring(outer, 96), ring(inner, 96));
    let next = |i: usize| (i + 1) % 96;
    if inner == 0.0 {
        let caps: Vec<_> = (1..95).map(|i| [out[0], out[i], out[i + 1]]).collect();
        return pulled(&[out], &caps, low, high);
    }
    let caps: Vec<_> = (0..96).flat_map(|i| [[out[i], out[next(i)], within[next(i)]], [out[i], within[next(i)], within[i]]]).collect();
    pulled(&[out, within.into_iter().rev().collect()], &caps, low, high)
}

fn placed(name: &str, material: Option<&str>, mesh: PartMesh) -> StudyPlacedPart {
    let transform = (0..16).map(|i| if i % 5 == 0 { 1.0 } else { 0.0 }).collect();
    StudyPlacedPart { mesh, transform, name: Some(format!("/Model/{name}")), material: material.map(Into::into), circuits: vec![] }
}

struct Table {
    failed: bool,
    desk: StudyDesk,
}

impl Table {
    fn row(&mut self, what: &str, got: f64, known: f64, unit: &str, band: f64) {
        let off = got / known - 1.0;
        let is_fine = off.abs() <= band;
        self.failed |= !is_fine;
        println!("{} {what:<66} {got:>11.4} {known:>11.4} {unit:<4} {:>+6.2}% of {:.0}%", if is_fine { ' ' } else { '!' }, 100.0 * off, 100.0 * band);
    }

    fn must(&mut self, what: &str, holds: bool) {
        self.failed |= !holds;
        println!("{} {what}", if holds { ' ' } else { '!' });
    }

    /// A finding against a formula, which also has to lie within what the finding says it can be off.
    fn finding(&mut self, what: &str, outcome: &StudyOutcome, name: &str, known: f64, unit: &str, band: f64) -> Result<(), Error> {
        let found = outcome.findings.iter().find(|finding| finding.name == name).ok_or("nothing was found")?;
        self.row(what, found.value, known, unit, band);
        let off = found.off.grid.map(|grid| grid + found.off.solver.unwrap_or(0.0));
        self.must("    which is within what it says it can be off", off.is_none_or(|off| (known / found.value - 1.0).abs() <= off));
        Ok(())
    }

    fn ask(&mut self, what: &str, json: &str, parts: &[StudyPlacedPart]) -> Result<StudyOutcome, Error> {
        let study = study_from_json(json.into())?;
        let began = Instant::now();
        let before = self.desk.strength_counts().0;
        let outcome = self.desk.answer(study, parts.to_vec())?;
        let percent = |v: Option<f64>| v.map_or("unknown".into(), |v| format!("{:.2}%", 100.0 * v));
        println!("  {what}: {} solves, {:.1} s", self.desk.strength_counts().0 - before, began.elapsed().as_secs_f64());
        for finding in &outcome.findings {
            let met = finding.limit.map_or(String::new(), |limit| format!("{:?} against {}", limit.met, limit.value));
            let mix = finding.mix.as_deref().unwrap_or_default();
            println!("      {:<7} {mix:<10} {:>10.4} {:<4} off {} and {} {met}", finding.name, finding.value, study_unit_sign(finding.unit), percent(finding.off.solver), percent(finding.off.grid));
        }
        outcome.found.iter().chain(&outcome.assumed).for_each(|sentence| println!("      {sentence}"));
        self.must("    what goes in comes out", outcome.check.residual < 2e-3);
        let numbers = |bytes: &[u8]| -> Vec<f32> { bytes.chunks_exact(4).map(|v| f32::from_le_bytes([v[0], v[1], v[2], v[3]])).collect() };
        let is_whole = outcome.fields.iter().all(|field| {
            field.parts.len() == parts.len() && field.parts.iter().any(|part| {
                let (stress, moves) = (numbers(&part.on_surface), part.moves.as_deref().map(numbers).unwrap_or_default());
                !stress.is_empty() && moves.len() == 3 * stress.len() && stress.iter().chain(&moves).all(|v| v.is_finite())
            })
        });
        self.must("    every point of the drawing has a stress and a movement", is_whole);
        Ok(outcome)
    }
}

/// The stress at the point of the drawing that is nearest to a place.
fn drawn(outcome: &StudyOutcome, part: &StudyPlacedPart, at: [f64; 3]) -> f64 {
    let numbers = |bytes: &[u8]| -> Vec<f64> { bytes.chunks_exact(4).map(|v| f64::from(f32::from_le_bytes([v[0], v[1], v[2], v[3]]))).collect() };
    let points = numbers(&fine_mesh(&part.mesh, outcome.longest).vertices);
    let far = |p: &[f64]| (0..3).map(|x| (p[x] - at[x]).powi(2)).sum::<f64>();
    let values = numbers(&outcome.fields[0].parts[0].on_surface);
    let nearest = points.chunks_exact(6).zip(values).min_by(|a, b| far(a.0).total_cmp(&far(b.0)));
    nearest.map_or(f64::NAN, |(_, stress)| stress)
}

fn number(outcome: &StudyOutcome, name: &str, mix: Option<&str>) -> Result<StudyFinding, Error> {
    let found = outcome.findings.iter().find(|finding| finding.name == name && finding.mix.as_deref() == mix);
    found.cloned().ok_or_else(|| format!("no {name} for {mix:?}").into())
}

fn met(outcome: &StudyOutcome, name: &str) -> Result<Option<StudyMet>, Error> {
    Ok(number(outcome, name, None)?.limit.map(|limit| limit.met))
}

const ALUMINIUM: f64 = 68.9e3;
/// How much glass grows thinner when it is pulled.
const GLASS_THINS: f64 = 0.22;

/// F1: a strip of 40 x 3 mm that is bent round and held along one leg. It bends far, so its own forces are much larger than the load,
/// and rounding must not cost it the bound on its sums.
fn thin(table: &mut Table, stiff: f64) -> Result<(), Error> {
    let [a, b, c, d, e, f] = [[0.0, 0.0], [3.0, 0.0], [3.0, 77.0], [120.0, 77.0], [120.0, 80.0], [0.0, 80.0]];
    let strip = pulled(&[vec![a, b, c, d, e, f]], &[[a, b, c], [a, c, f], [c, d, e], [c, e, f]], 0.0, 40.0);
    let at = table.ask("A thin bracket", r#"{"study": 1, "name": "Far too thin", "of": "Strip", "kind": "strength", "held": [{"how": "fixed", "on": {"side": "left"}}],
        "loads": {"hand": {"what": "push", "on": {"near": [110, 80, 20], "within": 12}, "amount": [0, -300, 0]}}}"#, &[placed("Strip", Some("aluminium-6061-t6"), strip)])?;
    let (far, long) = (107.0, 117.0);
    table.row("F1 how far a thin bracket bends", number(&at, "bend", None)?.value, 300.0 * far * far * (3.0 * long - far) / (6.0 * stiff * 40.0 * 27.0 / 12.0), "mm", 0.05);
    table.must("    its sums have a bound", at.findings.iter().all(|finding| finding.off.solver.is_some()));
    table.must("    it is said to break or to stay bent", met(&at, "safety")? == Some(StudyMet::No) && at.found.iter().any(|sentence| sentence.contains("under this load")));
    Ok(())
}

/// F1 and F2: a bar of 60 x 8 x 8 mm on a wall. The numbers are those of the table's aluminium 6061.
fn hook(table: &mut Table) -> Result<(), Error> {
    let parts = [placed("Hook", Some("aluminium-6061-t6"), block([0.0, 60.0], [0.0, 8.0], [0.0, 8.0])), placed("Wall", None, block([-5.0, 0.0], [-20.0, 30.0], [-20.0, 30.0]))];
    let study = |newtons: f64| format!(
        r#"{{"study": 1, "name": "Holds a coat", "of": "Hook", "kind": "strength", "held": [{{"how": "fixed", "on": "Wall"}}],
        "loads": {{"coat": {{"what": "push", "on": {{"side": "right"}}, "amount": [0, 0, {newtons}]}}}}, "expect": {{"bend": {{"below": 1}}}}}}"#
    );
    let stress = |newtons: f64| newtons * 60.0 / (8.0f64.powi(3) / 6.0);
    let at = table.ask("A hook", &study(-100.0), &parts)?;
    let yields = materials::material("aluminium-6061-t6").and_then(|m| m.yield_strength).ok_or("no material")? / 1e6;
    let stiff = materials::material("aluminium-6061-t6").and_then(|m| m.young).map_or(ALUMINIUM, |young| young / 1e6);
    table.finding("F2 a hook takes its load so many times", &at, "safety", yields / stress(100.0), "×", 0.15)?;
    table.finding("F1 its stress at the wall", &at, "stress", stress(100.0), "MPa", 0.15)?;
    let bends = 100.0 * 60f64.powi(3) / (3.0 * stiff * 8f64.powi(4) / 12.0) + 1.2 * 100.0 * 60.0 / (stiff / 2.66 * 64.0);
    // The formula is that of a thin bar, and off by more than the answer.
    table.row("F1 how far it bends", number(&at, "bend", None)?.value, bends, "mm", 0.05);
    table.row("    its weight", number(&at, "mass", None)?.value, 60.0 * 64.0 * 2.7e-3, "g", 0.001);
    table.must("    it takes this, and bends less than asked", met(&at, "safety")? == Some(StudyMet::Yes) && met(&at, "bend")? == Some(StudyMet::Yes));
    thin(table, stiff)?;
    let before = table.desk.strength_counts().0;
    let over = table.ask("The same with five times the load", &study(-500.0), &parts)?;
    table.must("    it is marked as too much", met(&over, "safety")? == Some(StudyMet::No));
    table.must("    and no load was solved again", table.desk.strength_counts().0 == before);
    let near = table.ask("With nearly all that it takes", &study(-400.0), &parts)?;
    table.must("    nobody can tell", met(&near, "safety")? == Some(StudyMet::TooClose));
    Ok(())
}

/// F3: a shelf with three loads, mixed twice.
fn shelf(table: &mut Table) -> Result<(), Error> {
    let parts = [placed("Shelf", Some("aluminium-6061-t6"), block([0.0, 200.0], [0.0, 100.0], [0.0, 12.0]))];
    let study = |mixes: &str, aside: f64| format!(
        r#"{{"study": 1, "name": "Holds a full shelf", "kind": "strength", "held": [{{"how": "fixed", "on": {{"side": "left"}}}}],
        "loads": {{"weight": {{"what": "gravity", "amount": [0, 0, -9.81]}}, "books": {{"what": "push", "on": {{"side": "top"}}, "amount": [0, 0, -80]}},
        "hand": {{"what": "push", "on": {{"near": [190, 50, 12], "within": 15}}, "amount": [0, {aside}, -40]}}}}, "mixes": {{{mixes}}}}}"#
    );
    let two = r#""full": {"weight": 1, "books": 1}, "worst": {"weight": 1, "books": 1.35, "hand": 1}"#;
    let all = table.ask("A shelf", &study(two, 20.0), &parts)?;
    let safety = |mix| number(&all, "safety", Some(mix)).map(|f| f.value);
    table.must("    the second mix is the worse one", safety("worst")? < safety("full")?);
    // Both are spread evenly over it, so they pull as if in its middle.
    let density = materials::material("aluminium-6061-t6").map(|m| m.density).ok_or("no aluminium")?;
    let load = 80.0 + density * 9.81 * 0.2 * 0.1 * 0.012;
    table.row("F3 the stress at the wall under the books and its weight", number(&all, "stress", Some("full"))?.value, load * 100.0 / (100.0 * 144.0 / 6.0), "MPa", 0.15);
    let before = table.desk.strength_counts().0;
    let alone = table.ask("Only the worst mix", &study(r#""worst": {"weight": 1, "books": 1.35, "hand": 1}"#, 20.0), &parts)?;
    table.row("F3 a mix alone against the same mix among others", number(&alone, "stress", Some("worst"))?.value, number(&all, "stress", Some("worst"))?.value, "MPa", 0.001);
    table.must("    and no load was solved again", table.desk.strength_counts().0 == before);
    Ok(())
}

/// F6: a pipe with pressure inside, which another part fills. Lamé, for ends that are free.
fn pressed(table: &mut Table) -> Result<(), Error> {
    let parts = [placed("Pipe", Some("steel-s235"), pipe(10.0, 16.0, 0.0, 60.0)), placed("Water", None, pipe(0.0, 10.0, 0.0, 60.0))];
    let study = r#"{"study": 1, "name": "Keeps 100 bar", "of": "Pipe", "kind": "strength", "held": [{"how": "fixed", "on": {"side": "bottom"}}],
        "loads": {"water": {"what": "pressure", "on": "Water", "amount": 10}}}"#;
    let at = table.ask("A pipe with 100 bar", study, &parts)?;
    let round = 10.0 * (256.0 + 100.0) / (256.0 - 100.0);
    let known = ((round + 10.0f64).powi(2) + round * round + 100.0f64).sqrt() / 2f64.sqrt();
    table.finding("F6 its stress inside", &at, "stress", known, "MPa", 0.06)?;
    let spot = number(&at, "stress", None)?.at.ok_or("no place")?;
    table.must("    on the inner wall", (spot.x.hypot(spot.y) - 10.0).abs() < 0.2);
    Ok(())
}

/// F7: a bar that turns about the end that is held, and one that is twisted.
fn turned(table: &mut Table) -> Result<(), Error> {
    let parts = [placed("Bar", Some("steel-s235"), block([0.0, 100.0], [0.0, 10.0], [0.0, 10.0]))];
    let study = |load: &str| format!(r#"{{"study": 1, "name": "Turns", "kind": "strength", "held": [{{"how": "fixed", "on": {{"side": "left"}}}}], "loads": {{"it": {load}}}}}"#);
    let at = table.ask("A bar that turns 5,000 times a minute", &study(r#"{"what": "spin", "on": {"side": "left"}, "amount": [0, 0, 5000]}"#), &parts)?;
    let density = materials::material("steel-s235").map(|m| m.density).ok_or("no steel")?;
    let speed = 5000.0 * 2.0 * PI / 60.0;
    table.finding("F7 its stress where it is held", &at, "stress", density * speed * speed * 0.01 / 2.0 / 1e6, "MPa", 0.15)?;
    let at = table.ask("The same bar, twisted", &study(r#"{"what": "twist", "on": {"side": "right"}, "amount": [20000, 0, 0]}"#), &parts)?;
    // Both ends disturb it: one cannot bulge, and at the other the twist comes in. Von Mises counts sliding √3 times.
    let middle = drawn(&at, &parts[0], [50.0, 5.0, 10.0]);
    table.row("F1 the stress of a twisted square bar, in the middle of a side", middle, 3f64.sqrt() * 20000.0 / (0.208 * 1000.0), "MPa", 0.05);
    Ok(())
}

/// F8 and F5: the same hook, printed standing and lying.
fn printed(table: &mut Table) -> Result<(), Error> {
    let lying = [placed("Hook", Some("pla"), block([0.0, 60.0], [0.0, 8.0], [0.0, 8.0]))];
    let standing = [placed("Hook", Some("pla"), block([0.0, 8.0], [0.0, 8.0], [0.0, 60.0]))];
    let study = |held: &str, far: &str, push: &str| format!(
        r#"{{"study": 1, "name": "Holds a towel", "kind": "strength", "held": [{{"how": "fixed", "on": {{"side": "{held}"}}}}],
        "loads": {{"towel": {{"what": "push", "on": {{"side": "{far}"}}, "amount": {push}}}}}}}"#
    );
    let stress = 10.0 * 60.0 / (512.0 / 6.0);
    let one = table.ask("A hook printed lying", &study("left", "right", "[0, 0, -10]"), &lying)?;
    let other = table.ask("A hook printed standing", &study("bottom", "top", "[-10, 0, 0]"), &standing)?;
    let pla = materials::material("pla").ok_or("no PLA")?;
    let (yields, parts) = (pla.yield_strength.ok_or("no strength")? / 1e6, pla.across.tensile_strength.ok_or("no strength across")? / 1e6);
    table.finding("F8 lying it takes its load so many times", &one, "safety", yields / stress, "×", 0.15)?;
    table.finding("F8 standing it takes it so many times", &other, "safety", parts / stress, "×", 0.15)?;
    table.must("    F5 it says how often it can be loaded", one.found.iter().any(|sentence| sentence.contains("again and again")));
    Ok(())
}

/// Whatever changes from one question to the next, a desk that has kept answers says the same as a new one.
/// H3: what warmth does to a bar of 60 x 12 x 10 mm and to a pipe of glass with something hot in it.
fn warm(table: &mut Table) -> Result<(), Error> {
    let bar = [placed("Bar", Some("aluminium-6061-t6"), block([0.0, 60.0], [0.0, 12.0], [0.0, 10.0]))];
    let free = r#"{"how": "slides", "on": {"side": "left"}}, {"how": "slides", "on": {"side": "front"}}, {"how": "slides", "on": {"side": "bottom"}}"#;
    let ends = r#"{"how": "slides", "on": {"side": "left"}}, {"how": "slides", "on": {"side": "right"}}, {"how": "slides", "on": {"side": "front"}}, {"how": "slides", "on": {"side": "bottom"}}"#;
    let study = |held: &str, more: &str| format!(r#"{{"study": 1, "name": "Gets warm", "of": "Bar", "kind": "strength", "held": [{held}]{more}}}"#);
    let grown = 23.6e-6 * 50.0;

    let hot = r#"{"how": "temperature", "amount": [70]}"#;
    let shut = table.ask("A bar between two walls, 50 K warmer", &study(&format!("{ends}, {hot}"), ""), &bar)?;
    table.finding("H3 a bar that cannot grow longer is pressed", &shut, "stress", ALUMINIUM * grown, "MPa", 0.01)?;

    let load = r#", "loads": {"pull": {"what": "push", "on": {"side": "right"}, "amount": [2400, 0, 0]}}"#;
    let taut = table.ask("The same bar, free to grow, and pulled", &study(&format!("{free}, {hot}"), load), &bar)?;
    table.finding("H3 the warmth adds no stress to a pull", &taut, "stress", 20.0, "MPa", 0.05)?;
    let long: f64 = 60.0 * (20.0 / ALUMINIUM + grown);
    let aside = |wide: f64| wide * (grown - 0.33 * 20.0 / ALUMINIUM);
    table.finding("    but moves its end", &taut, "bend", long.hypot(aside(12.0)).hypot(aside(10.0)), "mm", 0.01)?;

    let slope = r#"{"how": "temperature", "on": {"side": "left"}, "amount": [20]}, {"how": "temperature", "on": {"side": "right"}, "amount": [120]}"#;
    let even = table.ask("The same bar, hot at one end", &study(&format!("{free}, {slope}"), ""), &bar)?;
    // Its slices all want to bulge, and only the wall keeps one of them flat.
    let at = number(&even, "stress", None)?.at.ok_or("no place")?;
    table.must("    is stressed only at the wall, which keeps that end flat", at.x < 5.0);
    let hottest = number(&even, "hottest", None)?.value;
    table.row("    and says how hot it gets", hottest, 120.0, "°C", 0.01);

    let mixes = r#", "loads": {"pull": {"what": "push", "on": {"side": "right"}, "amount": [2400, 0, 0]}, "coil": {"what": "warmth", "on": {"side": "right"}, "amount": [40]}},
        "mixes": {"cold": {"pull": 1}, "hot": {"coil": 1}, "both": {"pull": 1, "coil": 1}}"#;
    let cold = r#"{"how": "temperature", "on": {"side": "left"}, "amount": [20]}"#;
    let mixed = table.ask("Pulled, warmed, and both", &study(&format!("{free}, {cold}"), mixes), &bar)?;
    let bend = |mix: &str| number(&mixed, "bend", Some(mix)).map(|finding| finding.value);
    table.row("    pulled only", number(&mixed, "stress", Some("cold"))?.value, 20.0, "MPa", 0.05);
    // The corner that moves furthest moves nearly straight along the bar.
    table.row("    both move its end as far as one after the other", bend("both")?, bend("cold")? + bend("hot")?, "mm", 0.03);

    // A quarter of a pipe from 20 to 40 mm, 40 K warmer inside than outside.
    let quarter = |inner: f64, outer: f64, high: f64| {
        let arc = |r: f64| (0..=24).map(move |i| PI / 2.0 * f64::from(i) / 24.0).map(move |a| [r * a.cos(), r * a.sin()]).collect::<Vec<[f64; 2]>>();
        let (within, out) = (arc(inner), arc(outer));
        let caps: Vec<_> = (0..24).flat_map(|i| [[within[i], out[i], out[i + 1]], [within[i], out[i + 1], within[i + 1]]]).collect();
        pulled(&[out.iter().copied().chain(within.iter().rev().copied()).collect()], &caps, 0.0, high)
    };
    let parts = [placed("Pipe", Some("glass"), quarter(10.0, 20.0, 8.0)), placed("Tea", None, quarter(1.0, 10.0, 8.0)), placed("Bath", None, quarter(20.0, 30.0, 8.0))];
    let held: Vec<String> = ["left", "front", "bottom", "top"].iter().map(|side| format!(r#"{{"how": "slides", "on": {{"side": "{side}"}}}}"#)).collect();
    let text = format!(
        r#"{{"study": 1, "name": "Tea in cold water", "of": "Pipe", "kind": "strength", "held": [{},
        {{"how": "temperature", "on": "Tea", "amount": [60]}}, {{"how": "temperature", "on": "Bath", "amount": [20]}}]}}"#, held.join(", "));
    let glass = table.ask("A pipe of glass, hot inside", &text, &parts)?;
    let known = 72e3 * 8.3e-6 * 40.0 / (2.0 * (1.0 - GLASS_THINS) * 2f64.ln()) * (1.0 - 2.0 / 3.0 * 2f64.ln());
    table.finding("H3 its outside is pulled apart", &glass, "stress", known, "MPa", 0.06)?;

    let oven = table.ask("A bar in an oven", &study(&format!("{ends}, {}", hot.replace("70", "250")), ""), &bar)?;
    table.must("    where nobody knows what it still takes", number(&oven, "stress", None)?.off.grid.is_none());
    Ok(())
}

fn kept(table: &mut Table) -> Result<(), Error> {
    let bar = |id: &str, high: f64| placed("Bar", Some(id), block([0.0, 60.0], [0.0, 12.0], [0.0, high]));
    let pad = |from: f64| placed("Pad", None, block([from, 60.0], [0.0, 12.0], [-4.0, 0.0]));
    let study = |held: &str, loads: &str, more: &str| format!(r#"{{"study": 1, "name": "a", "of": "Bar", "kind": "strength", "grid": 2, "held": [{held}], "loads": {{{loads}}}{more}}}"#);
    let (left, right) = (r#"{"how": "fixed", "on": {"side": "left"}}"#, r#"{"how": "fixed", "on": {"side": "right"}}"#);
    let flat = r#"{"how": "slides", "on": {"side": "left"}}, {"how": "slides", "on": {"side": "front"}}, {"how": "slides", "on": {"side": "bottom"}}"#;
    let load = |name: &str, what: &str, on: &str, amount: &str| format!(r#""{name}": {{"what": "{what}", {on} "amount": {amount}}}"#);
    let (tip, top, on_pad) = (r#""on": {"side": "right"},"#, r#""on": {"side": "top"},"#, r#""on": "Pad","#);
    let push = |on: &str, amount: &str| load("a", "push", on, amount);
    let two = format!("{}, {}", push(tip, "[0, 0, -40]"), load("b", "push", top, "[0, 30, -90]"));
    let (steel, alu, pla) = ("steel-s235", "aluminium-6061-t6", "pla");
    // A bar that is held on its left, where it is this warm, and was as warm as `starts` when it had no stress.
    let hot = |wall: f64, starts: f64| format!(r#"{left}, {{"how": "temperature", "on": {{"side": "left"}}, "amount": [{wall}]}}, {{"how": "film", "amount": [20, 50]}}, {{"how": "starts", "amount": [{starts}]}}"#);
    let coil = |watts: &str| load("a", "warmth", on_pad, &format!("[{watts}]"));
    let questions = [
        (study(left, &push(tip, "[0, 0, -40]"), ""), steel, 10.0, 40.0),
        (study(left, &push(tip, "[0, 0, -80]"), ""), steel, 10.0, 40.0),
        (study(left, &push(tip, "[0, 0, 80]"), ""), steel, 10.0, 40.0),
        (study(left, &push(tip, "[0, -80, 0]"), ""), steel, 10.0, 40.0),
        (study(left, &push(tip, "[0, -80, 30]"), ""), steel, 10.0, 40.0),
        (study(left, &push(top, "[0, -80, 30]"), ""), steel, 10.0, 40.0),
        (study(left, &push(on_pad, "[0, -80, 30]"), ""), steel, 10.0, 40.0),
        (study(left, &push(on_pad, "[0, -80, 30]"), ""), steel, 10.0, 20.0),
        (study(left, &push(on_pad, "[0, -80, 30]"), ""), alu, 10.0, 20.0),
        (study(left, &push(on_pad, "[0, -80, 30]"), ""), pla, 10.0, 20.0),
        (study(left, &push(on_pad, "[0, -80, 30]"), ""), alu, 14.0, 20.0),
        (study(left, &load("a", "pressure", on_pad, "2"), ""), alu, 14.0, 20.0),
        (study(left, &load("a", "pressure", top, "2"), ""), alu, 14.0, 20.0),
        (study(right, &load("a", "pressure", top, "3"), ""), alu, 14.0, 20.0),
        (study(flat, &push(tip, "[900, 0, 0]"), ""), alu, 14.0, 20.0),
        (study(left, &push(tip, "[900, 0, 0]"), ""), alu, 14.0, 20.0),
        (study(left, &load("a", "twist", tip, "[9000, 0, 0]"), ""), alu, 14.0, 20.0),
        (study(left, &load("a", "gravity", "", "[0, 0, -9.81]"), ""), alu, 14.0, 20.0),
        (study(left, &load("a", "gravity", "", "[0, 0, -9.81]"), ""), steel, 14.0, 20.0),
        (study(left, &load("a", "spin", r#""on": {"side": "left"},"#, "[0, 0, 4000]"), ""), steel, 14.0, 20.0),
        (study(left, &load("a", "spin", r#""on": {"side": "left"},"#, "[0, 0, 6000]"), ""), steel, 14.0, 20.0),
        (study(left, &load("a", "spin", r#""on": {"side": "left"},"#, "[0, 6000, 0]"), ""), steel, 14.0, 20.0),
        (study(left, &two, ""), steel, 14.0, 20.0),
        (study(left, &two, r#", "mixes": {"m": {"a": 1.5, "b": -1}}"#), steel, 14.0, 20.0),
        (study(left, &push(tip, "[0, 0, -40]"), ""), steel, 10.0, 40.0),
        (study(&hot(100.0, 20.0), &push(tip, "[0, 0, -40]"), ""), steel, 10.0, 40.0),
        (study(&hot(60.0, 20.0), &push(tip, "[0, 0, -40]"), ""), steel, 10.0, 40.0),
        (study(&hot(60.0, 20.0), &push(tip, "[0, 0, -4000]"), ""), steel, 10.0, 40.0),
        (study(&hot(60.0, 20.0), "", ""), steel, 10.0, 40.0),
        (study(&hot(60.0, 20.0), "", ""), alu, 10.0, 40.0),
        (study(&hot(60.0, 40.0), "", ""), alu, 10.0, 40.0),
        (study(&hot(60.0, 40.0), &coil("200"), ""), alu, 10.0, 40.0),
        (study(&hot(60.0, 40.0), &coil("200"), r#", "seconds": 20"#), alu, 10.0, 40.0),
        (study(&hot(60.0, 40.0), &coil("200"), r#", "seconds": 5"#), alu, 10.0, 40.0),
        (study(&hot(60.0, 40.0), &coil("100"), r#", "seconds": 5"#), alu, 10.0, 20.0),
    ];
    let desk = StudyDesk::new(400 << 20);
    let (mut agree, mut before) = (true, f64::NAN);
    for (i, (text, id, high, from)) in questions.iter().enumerate() {
        let parts = vec![bar(id, *high), pad(*from)];
        let ask = |desk: &StudyDesk| -> Result<[f64; 5], Error> {
            let outcome = desk.answer(study_from_json(text.clone())?, parts.clone())?;
            let value = |name: &str| outcome.findings.iter().find(|finding| finding.name == name).map_or(f64::NAN, |finding| finding.value);
            // How far off the bend can be is compared too: it is from the coarser grid, whose answers are kept as well.
            let off = outcome.findings.iter().find(|finding| finding.name == "bend").and_then(|finding| finding.off.grid).unwrap_or(f64::NAN);
            Ok([value("safety"), value("stress"), value("bend"), value("mass"), 1.0 + off])
        };
        let (kept, new) = (ask(&desk)?, ask(&StudyDesk::new(400 << 20))?);
        let is_same = kept.iter().zip(&new).all(|(kept, new)| (kept / new - 1.0).abs() <= 0.01);
        // Two in a row that say the same show nothing. Down and up is the one pair that has to.
        if !is_same || (kept[1] == before && i != 2) {
            println!("      question {}: {kept:?}, and a new desk says {new:?}", i + 1);
            agree = false;
        }
        before = kept[1];
    }
    table.must(&format!("{} questions one after another, each as a new desk answers it", questions.len()), agree);
    Ok(())
}

fn refused(table: &mut Table) {
    let parts = [placed("Bar", None, block([0.0, 100.0], [0.0, 10.0], [0.0, 10.0]))];
    let mut must = |what: &str, held: &str, load: &str| {
        let study = format!(r#"{{"study": 1, "name": "Asks too much", "kind": "strength", "held": [{held}], "loads": {{"it": {load}}}}}"#);
        let said = study_from_json(study).and_then(|study| table.desk.answer(study, parts.to_vec())).map(|_| ()).map_err(|fault| fault.to_string());
        println!("  {what}: {}", said.as_ref().err().map_or("answered", String::as_str));
        table.must("    is refused", said.is_err());
    };
    let push = r#"{"what": "push", "on": {"side": "right"}, "amount": [0, 0, -10]}"#;
    must("A part that nothing holds", "", push);
    must("One that slides away", r#"{"how": "slides", "on": {"side": "bottom"}}"#, push);
    must("A load on nothing", r#"{"how": "fixed", "on": {"side": "left"}}"#, r#"{"what": "push", "on": "Lamp", "amount": [0, 0, -10]}"#);
}

/// A thin board on two ledges that is pressed in its middle. How high it was drawn changes nothing, though the cubes would lie
/// another way in it then: its underside must stay where it is, or the board gets thicker.
fn board(table: &mut Table) -> Result<(), Error> {
    let json = r#"{ "name": "Board", "of": "Board", "kind": "strength",
        "held": [{ "how": "fixed", "on": "Left" }, { "how": "fixed", "on": "Right" }],
        "loads": { "battery": { "what": "push", "on": "Battery", "amount": [0, 0, -20] } } }"#;
    let drawn_at = |z: f64| {
        let is = |name: &str, x: [f64; 2], y: [f64; 2], z: [f64; 2]| placed(name, Some("fr4"), block(x, y, z));
        vec![
            is("Board", [0.0, 80.0], [0.0, 20.0], [z, z + 1.6]),
            is("Left", [0.0, 3.0], [0.0, 20.0], [z - 5.0, z]),
            is("Right", [77.0, 80.0], [0.0, 20.0], [z - 5.0, z]),
            is("Battery", [25.0, 55.0], [2.0, 18.0], [z + 1.6, z + 6.6]),
        ]
    };
    let at_nought = table.ask("a thin board on two ledges", json, &drawn_at(0.0))?;
    // A beam that is built in at both ends, with the push spread over the 30 mm under the battery.
    let (span, thick, stiff) = (0.074f64, 0.0016f64, materials::material("fr4").and_then(|board| board.young).ok_or("stiffness")?);
    let under = |at: f64| at * at * (3.0 * span - 4.0 * at) / (48.0 * stiff * 0.02 * thick.powi(3) / 12.0);
    let sinks = (0..1000).map(|i| under(span / 2.0 - 0.015 * (f64::from(i) + 0.5) / 1000.0)).sum::<f64>() / 1000.0;
    table.row("    it bends as a beam that is built in", number(&at_nought, "bend", None)?.value, 20e3 * sinks, "mm", 0.15);
    for up in [0.45, 9.0] {
        let higher = table.ask(&format!("the same, drawn {up} mm higher"), json, &drawn_at(up))?;
        for (name, unit) in [("bend", "mm"), ("stress", "MPa")] {
            table.row(&format!("    {name} is the same"), number(&higher, name, None)?.value, number(&at_nought, name, None)?.value, unit, 0.02);
        }
    }
    Ok(())
}

/// A thin board that is held on both sides at its end, as in a slot. It has to be as thick as it is, whatever its thickness.
fn clamped(table: &mut Table) -> Result<(), Error> {
    let json = r#"{ "name": "Clamped", "of": "Board", "kind": "strength", "held": [{ "how": "fixed", "on": "Vice" }],
        "loads": { "weight": { "what": "push", "on": "Weight", "amount": [0, 0, -5] } } }"#;
    let stiff = materials::material("acrylic").and_then(|board| board.young).ok_or("stiffness")?;
    for thick in [3.0, 5.0, 8.0, 11.0] {
        let is = |name: &str, x: [f64; 2], y: [f64; 2], z: [f64; 2]| placed(name, Some("acrylic"), block(x, y, z));
        let parts = vec![
            is("Board", [-40.0, 250.0], [0.0, 50.0], [0.0, thick]),
            is("Vice", [-40.0, 0.0], [0.0, 50.0], [-10.0, 0.0]),
            is("Vice", [-40.0, 0.0], [0.0, 50.0], [thick, thick + 10.0]),
            is("Weight", [200.0, 250.0], [0.0, 50.0], [thick, thick + 20.0]),
        ];
        let answer = table.ask(&format!("a board of {thick} mm in a vice"), json, &parts)?;
        // It is a little stiffer than that, as the vice keeps it from growing narrower. The push is spread over the last 50 mm. From where it is to the end the board stays straight.
        let (long, inertia) = (0.25f64, 0.05 * (thick / 1e3f64).powi(3) / 12.0);
        let under = |at: f64| at * at * (3.0 * long - at) / (6.0 * stiff * inertia);
        let sinks = (0..1000).map(|i| under(0.2 + 0.05 * (f64::from(i) + 0.5) / 1000.0)).sum::<f64>() / 1000.0;
        table.row("    it bends as a beam that is built in at its end", number(&answer, "bend", None)?.value, 5e3 * sinks, "mm", 0.07);
    }
    Ok(())
}

fn run() -> Result<bool, Error> {
    let mut table = Table { failed: false, desk: StudyDesk::new(400 << 20) };
    println!("  {:<66} {:>11} {:>11}", "what", "worked out", "known");
    hook(&mut table)?;
    shelf(&mut table)?;
    pressed(&mut table)?;
    turned(&mut table)?;
    printed(&mut table)?;
    warm(&mut table)?;
    kept(&mut table)?;
    board(&mut table)?;
    clamped(&mut table)?;
    refused(&mut table);
    Ok(!table.failed)
}

fn main() -> ExitCode {
    match run() {
        Ok(true) => ExitCode::SUCCESS,
        Ok(false) => {
            eprintln!("A study left its band (marked with !).");
            ExitCode::FAILURE
        }
        Err(error) => {
            eprintln!("{error}");
            ExitCode::FAILURE
        }
    }
}
