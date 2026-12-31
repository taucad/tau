//! Whole studies of heat, as the assistant writes them, on parts as the app draws them, against answers that are known
//! from formulas. Fails when one leaves its band, or when a change costs more solves than it should.
//!
//! `cargo run --release --example heat_studies`

use std::f64::consts::PI;
use std::process::ExitCode;
use std::time::Instant;

use rev_zero_core::*;

type Error = Box<dyn std::error::Error>;

/// An outline that runs with the solid on its left, and the triangles that fill it, pulled up from `low` to `high`.
fn pulled(outline: &[[f64; 2]], caps: &[[usize; 3]], low: f64, high: f64) -> PartMesh {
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
    for (i, p) in outline.iter().enumerate() {
        let q = outline[(i + 1) % outline.len()];
        add([up(*p, low), up(q, low), up(q, high)]);
        add([up(*p, low), up(q, high), up(*p, high)]);
    }
    for cap in caps {
        let [a, b, c] = cap.map(|i| outline[i]);
        add([up(a, low), up(c, low), up(b, low)]);
        add([up(a, high), up(b, high), up(c, high)]);
    }
    PartMesh { vertices, indices, edges: vec![], triangle_count: count / 3 }
}

fn block(x: [f64; 2], y: [f64; 2], z: [f64; 2]) -> PartMesh {
    pulled(&[[x[0], y[0]], [x[1], y[0]], [x[1], y[1]], [x[0], y[1]]], &[[0, 1, 2], [0, 2, 3]], z[0], z[1])
}

/// Ten fins of 2 mm on a base of 4 mm, all 50 mm long, lying on its side: the base is at the left.
fn heat_sink() -> PartMesh {
    let (mut outline, mut caps) = (vec![[0.0, 58.0], [0.0, 0.0]], vec![]);
    for i in 0..10 {
        let y = f64::from(i) * 6.0;
        outline.extend([[4.0, y], [29.0, y], [29.0, y + 2.0], [4.0, y + 2.0]]);
    }
    for i in 0..10 {
        let at = 2 + 4 * i;
        caps.extend([[at, at + 1, at + 2], [at, at + 2, at + 3]]);
        caps.push([1, at, at + 3]);
        if i > 0 {
            caps.push([1, at - 1, at]);
        }
    }
    caps.push([1, 41, 0]);
    // The first and the last fin end on the corners of the base.
    outline[0] = [0.0, 56.0];
    pulled(&outline, &caps, 0.0, 50.0)
}

fn placed(name: &str, material: &str, mesh: PartMesh) -> StudyPlacedPart {
    let transform = (0..16).map(|i| if i % 5 == 0 { 1.0 } else { 0.0 }).collect();
    StudyPlacedPart { mesh, transform, name: Some(format!("/Model/{name}")), material: Some(material.into()), circuits: vec![] }
}

#[derive(Default)]
struct Table {
    failed: bool,
}

impl Table {
    fn row(&mut self, what: &str, got: f64, known: f64, unit: &str, band: f64) {
        let off = got / known - 1.0;
        let is_fine = off.abs() <= band;
        self.failed |= !is_fine;
        println!("{} {what:<70} {got:>11.4} {known:>11.4} {unit:<4} {:>+6.2}% of {:.0}%", if is_fine { ' ' } else { '!' }, 100.0 * off, 100.0 * band);
    }

    fn must(&mut self, what: &str, holds: bool) {
        self.failed |= !holds;
        println!("{} {what}", if holds { ' ' } else { '!' });
    }

    /// What every answer has to keep to, and a line on how good it says it is.
    fn sound(&mut self, desk: &StudyDesk, outcome: &StudyOutcome, parts: usize, is_proved: bool, began: Instant) {
        let check = outcome.check;
        self.must("    what goes in comes out", check.imbalance < 1e-4);
        self.must("    a bound is given exactly when one is proved", check.off.is_some() == is_proved);
        let is_drawn = |field: &StudyField| {
            field.parts.len() == parts && field.parts.iter().all(|part| part.on_surface.len() % (4 * field.frames as usize) == 0) && {
                let values = field.parts.iter().flat_map(|part| part.on_surface.chunks_exact(4)).map(|v| f32::from_le_bytes([v[0], v[1], v[2], v[3]]));
                let (mut lost, mut all) = (0, 0);
                values.for_each(|v| {
                    lost += usize::from(v.is_nan());
                    all += 1;
                });
                all > 0 && lost == 0
            }
        };
        self.must("    every point of the drawing has a value", outcome.fields.iter().all(is_drawn));
        let hottest = outcome.findings.first().map(|f| f.off);
        let percent = |v: Option<f64>| v.map_or("unknown".into(), |v| format!("{:.3}%", 100.0 * v));
        println!(
            "      off by {} from the sums and about {} from the grid; {} steps, {} solves so far, {:.2} s",
            percent(hottest.and_then(|off| off.solver)),
            percent(hottest.and_then(|off| off.grid)),
            check.steps,
            desk.heat_counts().0,
            began.elapsed().as_secs_f64()
        );
        outcome.assumed.iter().for_each(|sentence| println!("      {sentence}"));
    }
}

fn value(outcome: &StudyOutcome, name: &str) -> f64 {
    outcome.findings.iter().find(|finding| finding.name == name).map_or(f64::NAN, |finding| finding.value)
}

fn conducts(id: &str) -> Result<f64, Error> {
    Ok(materials::material(id).and_then(|m| m.heat.conductivity).ok_or("a material")?)
}

fn main() -> Result<ExitCode, Error> {
    let mut table = Table::default();
    let bytes = 600_000_000;

    // H1. A chip of 20 W behind all of the base of a heat sink, in air that a fan moves.
    let desk = StudyDesk::new(bytes);
    let parts = vec![placed("Sink", "aluminium-6061-t6", heat_sink())];
    let ask = |watts: f64, takes: f64| {
        study_from_json(format!(
            r#"{{ "name": "Chip at work", "kind": "heat",
            "held": [{{ "how": "film", "amount": [25, {takes}] }}],
            "loads": {{ "chip": {{ "what": "warmth", "on": {{ "side": "left" }}, "amount": {watts} }} }},
            "expect": {{ "hottest": {{ "below": 60 }} }} }}"#
        ))
    };
    let known = |watts: f64, takes: f64| -> Result<f64, Error> {
        let through = conducts("aluminium-6061-t6")?;
        // Fins that also cool at their ends, as if they were half their thickness longer (Incropera, 3.6).
        let m = (2.0 * takes * (0.05 + 0.002) / (through * 0.05 * 0.002)).sqrt();
        let long = 0.025 + 0.002 * 0.05 / (2.0 * (0.05 + 0.002));
        let fins = 10.0 * (2.0 * takes * (0.05 + 0.002) * through * 0.05 * 0.002).sqrt() * (m * long).tanh();
        let between = takes * (9.0 * 0.004 * 0.05 + 2.0 * 0.004 * 0.05 + 2.0 * 0.004 * 0.056);
        // The base conducts as a plate does.
        Ok(25.0 + watts / (fins + between) + watts * 0.004 / (through * 0.05 * 0.056))
    };
    let began = Instant::now();
    let outcome = desk.answer(ask(20.0, 50.0)?, parts.clone())?;
    table.row("H1 a heat sink, 20 W", value(&outcome, "hottest") - 25.0, known(20.0, 50.0)? - 25.0, "K", 0.03);
    table.row("    what it gives off", value(&outcome, "gives_off"), 20.0, "W", 0.001);
    table.must("    60 °C is kept", outcome.findings[0].limit.is_some_and(|limit| limit.met == StudyMet::Yes));
    table.sound(&desk, &outcome, 1, true, began);
    // The same drawn as a base and fins that go right through it, as people draw. What lies inside another piece is no
    // surface, and where a fin ends flush with the base that place counts once.
    let whole = value(&outcome, "hottest") - 25.0;
    let mut pieces = vec![placed("Sink", "aluminium-6061-t6", block([0.0, 4.0], [0.0, 56.0], [0.0, 50.0]))];
    pieces.extend((0..10).map(|i| f64::from(i) * 6.0).map(|y| placed("Sink", "aluminium-6061-t6", block([0.0, 29.0], [y, y + 2.0], [0.0, 50.0]))));
    let outcome = StudyDesk::new(bytes).answer(ask(20.0, 50.0)?, pieces)?;
    table.row("    the same drawn as fins that go through a base", value(&outcome, "hottest") - 25.0, whole, "K", 0.01);
    table.row("    what it gives off", value(&outcome, "gives_off"), 20.0, "W", 0.001);
    let solves = desk.heat_counts().0;
    let began = Instant::now();
    let outcome = desk.answer(ask(60.0, 50.0)?, parts.clone())?;
    table.row("    with 60 W", value(&outcome, "hottest") - 25.0, known(60.0, 50.0)? - 25.0, "K", 0.03);
    table.must("    more heat costs no solve", desk.heat_counts().0 == solves);
    table.must("    60 °C is not kept", outcome.findings[0].limit.is_some_and(|limit| limit.met == StudyMet::No));
    println!("      {:.2} s", began.elapsed().as_secs_f64());

    // Two blocks that touch, between a hot and a cold plate: as resistances in a row.
    let desk = StudyDesk::new(bytes);
    let parts = vec![
        placed("Foot", "steel-s235", block([0.0, 40.0], [0.0, 40.0], [0.0, 10.0])),
        placed("Pad", "pla", block([5.0, 35.0], [0.0, 40.0], [10.0, 12.0])),
        placed("Head", "copper-c110", block([5.0, 35.0], [0.0, 40.0], [12.0, 30.0])),
    ];
    let text = r#"{ "name": "Plates", "kind": "heat",
        "held": [{ "how": "temperature", "on": { "side": "bottom" }, "amount": 20 }, { "how": "temperature", "on": { "side": "top" }, "amount": 80 }] }"#;
    let began = Instant::now();
    let outcome = desk.answer(study_from_json(text.into())?, parts.clone())?;
    let row = [("steel-s235", 0.010, 0.0016), ("pla", 0.002, 0.0012), ("copper-c110", 0.018, 0.0012)];
    let against: f64 = row.iter().map(|(id, long, area)| Ok(long / (conducts(id)? * area))).sum::<Result<f64, Error>>()?;
    // In the wide foot the heat first has to spread, which the row leaves out.
    table.row("three parts that touch, 60 K from end to end", value(&outcome, "gives_off"), 60.0 / against, "W", 0.03);
    table.sound(&desk, &outcome, 3, true, began);
    let began = Instant::now();
    let alone = r#"{ "name": "Foot", "of": "Foot", "kind": "heat", "held": [{ "how": "temperature", "on": { "side": "bottom" }, "amount": 20 }],
        "loads": { "pad": { "what": "warmth", "on": "Pad", "amount": 10 } } }"#;
    let outcome = desk.answer(study_from_json(alone.into())?, parts.clone())?;
    table.row("    the foot alone, 10 W where the pad touches it", value(&outcome, "gives_off"), 10.0, "W", 0.001);
    let warmer = value(&outcome, "hottest") - 20.0;
    let least = 10.0 * 0.010 / (conducts("steel-s235")? * 0.0016);
    table.must("    warmer than if it came in everywhere, and less than if it did not spread", warmer > least && warmer < least * 4.0 / 3.0);
    println!("      {warmer:.3} K, from {least:.3}; {:.2} s", began.elapsed().as_secs_f64());

    // A part is often drawn as several pieces with one name. All of them touch the foot.
    let pieces = vec![parts[0].clone(), placed("Pad", "pla", block([5.0, 20.0], [0.0, 40.0], [10.0, 12.0])), placed("Pad", "pla", block([20.0, 35.0], [0.0, 40.0], [10.0, 12.0]))];
    let whole = value(&outcome, "hottest");
    let outcome = StudyDesk::new(bytes).answer(study_from_json(alone.into())?, pieces)?;
    table.row("    the same with the pad drawn in two pieces", value(&outcome, "hottest") - 20.0, whole - 20.0, "K", 0.001);

    // Only one of the pieces: the kept answer no longer holds.
    let half = desk.answer(study_from_json(alone.into())?, vec![parts[0].clone(), placed("Pad", "pla", block([5.0, 20.0], [0.0, 40.0], [10.0, 12.0]))])?;
    table.must("    half of the pad makes the foot warmer at once", value(&half, "hottest") - 20.0 > 1.3 * (whole - 20.0));

    let colder = desk.answer(study_from_json(alone.replace("\"amount\": 20", "\"amount\": 5"))?, parts.clone())?;
    table.row("    the same on a plate of 5 °C in place of 20 °C", value(&colder, "hottest") - 5.0, whole - 20.0, "K", 0.001);

    // H2. A block of steel out of the oven, in air.
    let desk = StudyDesk::new(bytes);
    let parts = vec![placed("Block", "steel-s235", block([0.0, 20.0], [0.0, 20.0], [0.0, 20.0]))];
    let text = r#"{ "name": "Out of the oven", "kind": "heat", "seconds": 600,
        "held": [{ "how": "film", "amount": [20, 30] }, { "how": "starts", "amount": 200 }] }"#;
    let began = Instant::now();
    let outcome = desk.answer(study_from_json(text.into())?, parts.clone())?;
    let steel = materials::material("steel-s235").ok_or("steel")?;
    let holds = steel.density * steel.heat.specific_heat.ok_or("steel")? * 0.02_f64.powi(3);
    let known = 180.0 * (-600.0 * 30.0 * 6.0 * 0.02 * 0.02 / holds).exp();
    table.row("H2 a block of steel ten minutes out of the oven", value(&outcome, "hottest") - 20.0, known, "K", 0.03);
    table.must("    a picture for each of 13 moments", outcome.fields[0].frames == 13);
    table.sound(&desk, &outcome, 1, true, began);

    // H6. Water that freezes from one side: how far the ice has come, by Stefan's formula.
    let desk = StudyDesk::new(bytes);
    let water = vec![placed("Water", "water-20", block([0.0, 24.0], [0.0, 6.0], [0.0, 6.0]))];
    let text = r#"{ "name": "Freezing", "kind": "heat", "seconds": 600,
        "held": [{ "how": "temperature", "on": { "side": "left" }, "amount": -20 }, { "how": "starts", "amount": 0.05 }] }"#;
    let began = Instant::now();
    let outcome = desk.answer(study_from_json(text.into())?, water)?;
    let (stores, takes) = (2050.0, 334e3);
    let l = {
        // l exp(l²) erf(l), with the first terms of the series, is what cooling takes compared with freezing.
        let of = |l: f64| l * (l * l).exp() * 2.0 / PI.sqrt() * (l - l.powi(3) / 3.0 + l.powi(5) / 10.0 - l.powi(7) / 42.0);
        (0..60).fold((0.0, 1.0), |(a, b), _| if of((a + b) / 2.0) < 20.0 * stores / takes / PI.sqrt() { ((a + b) / 2.0, b) } else { (a, (a + b) / 2.0) }).0
    };
    let known = 2.0 * l * (2.22 / (stores * 998.2) * 600.0_f64).sqrt() * 1e3;
    table.row("H6 water frozen from one side for ten minutes", value(&outcome, "frozen") * 24.0, known, "mm of ice", 0.05);
    table.sound(&desk, &outcome, 1, false, began);

    // H1. A pipe with a thick wall, hot inside: on coarse cubes a curved wall can look settled when it is not.
    let desk = StudyDesk::new(bytes);
    let (inner, outer, long, sides) = (6.0_f64, 15.0_f64, 40.0, 96);
    let ring = |r: f64, i: usize| { let a = 2.0 * PI * i as f64 / sides as f64; [r * a.cos(), r * a.sin()] };
    let outline: Vec<[f64; 2]> = (0..=sides).map(|i| ring(outer, i % sides)).chain((0..=sides).rev().map(|i| ring(inner, i % sides))).collect();
    let caps: Vec<[usize; 3]> = (0..sides).flat_map(|i| { let (a, b) = (2 * sides + 1 - i, 2 * sides - i); [[i, i + 1, b], [i, b, a]] }).collect();
    let pipe = vec![placed("Pipe", "steel-s235", pulled(&outline, &caps, 0.0, long))];
    let hottest = |accuracy: f64| -> Result<(f64, f64), Error> {
        let text = format!(r#"{{ "name": "Pipe", "kind": "heat", "accuracy": {accuracy}, "held": [{{ "how": "film", "amount": [20, 20000] }}],
            "loads": {{ "own": {{ "what": "warmth", "on": "Pipe", "amount": 1000 }} }} }}"#);
        let outcome = desk.answer(study_from_json(text)?, pipe.clone())?;
        let found = outcome.findings.iter().find(|finding| finding.name == "hottest").ok_or("hottest")?;
        Ok((found.value, found.off.grid.ok_or("no word on the grid")? * found.value))
    };
    let ((rough, off), (fine, _)) = (hottest(0.2)?, hottest(0.002)?);
    table.row("H1 a pipe on coarse cubes, against much finer ones", rough - 20.0, fine - 20.0, "K", 0.03);
    table.must("    what it says of the grid covers that", off >= (rough - fine).abs());

    // A quarter of a pipe, warm inside and cold outside. Straight in from its wall leads out of the part beside the cut.
    let quarter = 24;
    let outline: Vec<[f64; 2]> = (0..=quarter).map(|i| ring(outer, i)).chain((0..=quarter).rev().map(|i| ring(inner, i))).collect();
    let last = 2 * quarter + 1;
    let caps: Vec<[usize; 3]> = (0..quarter).flat_map(|i| [[i, i + 1, last - 1 - i], [i, last - 1 - i, last - i]]).collect();
    let round = |name: &str, from: f64, to: f64| placed(name, "steel-s235", pulled(
        &(0..=quarter).map(|i| ring(to, i)).chain((0..=quarter).rev().map(|i| ring(from, i))).collect::<Vec<_>>(), &caps, 0.0, long));
    let parts = vec![placed("Quarter", "steel-s235", pulled(&outline, &caps, 0.0, long)), round("Inside", inner - 3.0, inner), round("Outside", outer, outer + 3.0)];
    let text = r#"{ "name": "Quarter", "of": "Quarter", "kind": "heat", "held": [
        { "how": "temperature", "on": "Inside", "amount": 80 }, { "how": "temperature", "on": "Outside", "amount": 20 }] }"#;
    let outcome = StudyDesk::new(bytes).answer(study_from_json(text.into())?, parts)?;
    let known = 60.0 * PI / 2.0 * long * 1e-3 * conducts("steel-s235")? / (outer / inner).ln();
    table.row("H1 heat through a quarter of a pipe", value(&outcome, "gives_off"), known, "W", 0.03);

    // Q6. Water that seeps down through a column of sand, after Darcy.
    let desk = StudyDesk::new(bytes);
    let sand = vec![placed("Sand", "water-20", block([0.0, 20.0], [0.0, 20.0], [0.0, 50.0]))];
    let text = r#"{ "name": "Seeping", "kind": "seepage", "law": [1.6e-7, 0, 0, 0, 1.6e-7, 0, 0, 0, 1.6e-7],
        "held": [{ "how": "open", "on": { "side": "bottom" } }],
        "loads": { "rain": { "what": "stream", "on": { "side": "top" }, "amount": [0, 0, -0.0003] } } }"#;
    let began = Instant::now();
    let outcome = desk.answer(study_from_json(text.into())?, sand)?;
    table.row("Q6 water through a column of sand", value(&outcome, "pressure_loss"), 0.0003 * 0.05 / 1.6e-7, "Pa", 0.03);
    table.sound(&desk, &outcome, 1, true, began);

    // An equation of one's own, here with a law that is ten times as strong along z. A source on the middle of a bar that is
    // kept at -1 and 2 at its ends: straight lines from each end to the source, whose slopes differ by what comes in.
    let desk = StudyDesk::new(bytes);
    let bar = vec![placed("Bar", "steel-s235", block([0.0, 10.0], [0.0, 10.0], [0.0, 40.0])), placed("Other half", "pla", block([0.0, 10.0], [0.0, 10.0], [40.0, 80.0]))];
    let own = |loads: &str| format!(r#"{{ "name": "Own", "kind": "equation", "law": [[2e-4, 0, 0], [0, 2e-4, 0], [0, 0, 2e-3]],
        "held": [{{ "how": "value", "on": {{ "side": "bottom" }}, "amount": -1 }}, {{ "how": "value", "on": {{ "side": "top" }}, "amount": 2 }}],
        "loads": {{{loads}}}, "expect": {{ "highest": {{ "below": 3 }} }} }}"#);
    let began = Instant::now();
    let outcome = desk.answer(study_from_json(own(""))?, bar.clone())?;
    table.row("an equation of one's own, its highest number", value(&outcome, "highest"), 2.0, "×", 0.01);
    table.row("    its lowest", value(&outcome, "lowest"), -1.0, "×", 0.01);
    table.must("    only its own words come back", outcome.findings.len() == 2 && outcome.findings.iter().all(|finding| finding.unit == StudyUnit::Times));
    // Spread evenly over the upper half (z from l to 2l, q for each m³): with s = q l² / k, the slope at the foot is
    // (3 + s/2) / 2l, and the most is where the slope has come to 0.
    let (amount, long, law) = (-1e-4, 0.04, 2e-3);
    let s = amount / (0.01 * 0.01 * long) * long * long / law;
    let slope = (3.0 + s / 2.0) / 2.0;
    let at = |x: f64| -1.0 + slope * x - if x > 1.0 { s * (x - 1.0).powi(2) / 2.0 } else { 0.0 };
    let known = (0..=2000).map(|i| at(f64::from(i) / 1000.0)).fold(f64::INFINITY, f64::min);
    let outcome = desk.answer(study_from_json(own(&format!(r#""in": {{ "what": "source", "on": "Other half", "amount": {amount} }}"#)))?, bar.clone())?;
    table.row("    its lowest when something is taken out of one half", value(&outcome, "lowest"), known, "×", 0.03);
    table.sound(&desk, &outcome, 2, true, began);

    // H5. A thin plate that only radiates.
    let desk = StudyDesk::new(bytes);
    let parts = vec![placed("Plate", "aluminium-6061-t6", block([0.0, 100.0], [0.0, 100.0], [0.0, 5.0]))];
    let text = r#"{ "name": "Shield", "kind": "heat", "held": [{ "how": "radiates", "amount": [20, 0.8] }],
        "loads": { "stove": { "what": "warmth", "on": { "side": "bottom" }, "amount": 60 } } }"#;
    let began = Instant::now();
    let outcome = desk.answer(study_from_json(text.into())?, parts.clone())?;
    // Not from the side that takes in the heat.
    let known = (60.0 / (0.8 * 5.670_374_419e-8 * (0.01 + 4.0 * 0.0005)) + 293.15_f64.powi(4)).powf(0.25) - 273.15;
    table.row("H5 a plate that radiates 60 W, its coldest place", value(&outcome, "coldest"), known, "°C", 0.05);
    table.row("    what it gives off", value(&outcome, "gives_off"), 60.0, "W", 0.01);
    table.sound(&desk, &outcome, 1, false, began);

    // A round spot in the middle of a face that is drawn with two triangles.
    let shape = StudyShape::new(&parts[0].mesh, &parts[0].transform);
    let near = StudyPlace::Near { x: 50.0, y: 50.0, z: 5.0, within: 12.0 };
    let found = study_places(&shape, &[&near, &StudyPlace::All], &|_| None, &|_| String::new(), 0.5e-3)?;
    let area = |mesh: &analysis::Mesh| -> f64 {
        let cross = |t: &[u32; 3]| {
            let [a, b, c] = t.map(|c| mesh.points[c as usize]);
            let (u, v): ([f64; 3], [f64; 3]) = (std::array::from_fn(|x| b[x] - a[x]), std::array::from_fn(|x| c[x] - a[x]));
            (0..3).map(|x| (u[(x + 1) % 3] * v[(x + 2) % 3] - u[(x + 2) % 3] * v[(x + 1) % 3]).powi(2)).sum::<f64>().sqrt() / 2.0
        };
        mesh.triangles.iter().map(cross).sum()
    };
    // The ball also takes a little of the bottom, 5 mm below.
    let round = PI * (0.012_f64.powi(2) + 0.012_f64.powi(2) - 0.005_f64.powi(2));
    table.row("a round spot on two large triangles", 1e6 * area(&found[0]), 1e6 * round, "mm²", 0.01);
    table.row("    and the rest", 1e6 * area(&found[1]), 1e6 * (0.022 - round), "mm²", 0.01);

    // Whatever changes from one question to the next, a desk that has kept answers says the same as a new one.
    let desk = StudyDesk::new(bytes);
    let foot = placed("Foot", "steel-s235", block([0.0, 40.0], [0.0, 40.0], [0.0, 10.0]));
    let pad = |id: &str, to: f64| placed("Pad", id, block([5.0, to], [0.0, 40.0], [10.0, 14.0]));
    let study = |of: &str, more: &str, held: &str, loads: &str| format!(r#"{{ "name": "a", "kind": "heat", "grid": 2, {of} {more} "held": [{held}], "loads": {{{loads}}} }}"#);
    let air = |degrees: f64, takes: f64| format!(r#"{{ "how": "film", "amount": [{degrees}, {takes}] }}"#);
    let warm = |on: &str, watts: f64| format!(r#""w": {{ "what": "warmth", "on": {on}, "amount": {watts} }}"#);
    let plate = |side: &str, degrees: f64| format!(r#"{{ "how": "temperature", "on": {{ "side": "{side}" }}, "amount": {degrees} }}"#);
    let rays = |degrees: f64| format!(r#"{{ "how": "radiates", "amount": [{degrees}, 0.9] }}"#);
    let starts = |degrees: f64| format!(r#"{{ "how": "starts", "amount": {degrees} }}, {}"#, air(20.0, 30.0));
    let (top, bottom, only) = (r#"{ "side": "top" }"#, r#"{ "side": "bottom" }"#, r#""of": "Foot","#);
    let questions = [
        (study("", "", &air(20.0, 30.0), &warm(top, 10.0)), "pla", 35.0),
        (study("", "", &air(5.0, 30.0), &warm(top, 10.0)), "pla", 35.0),
        (study("", "", &air(5.0, 60.0), &warm(top, 10.0)), "pla", 35.0),
        (study("", "", &air(5.0, 60.0), &warm(bottom, 10.0)), "pla", 35.0),
        (study("", "", &air(5.0, 60.0), &warm(r#""Pad""#, 10.0)), "pla", 35.0),
        (study("", "", &air(5.0, 60.0), &warm(r#""Pad""#, 10.0)), "copper-c110", 35.0),
        (study("", "", &air(5.0, 60.0), &warm(r#""Pad""#, 10.0)), "copper-c110", 25.0),
        (study("", "", &plate("bottom", 20.0), &warm(top, 10.0)), "copper-c110", 25.0),
        (study("", "", &plate("bottom", 60.0), &warm(top, 10.0)), "copper-c110", 25.0),
        (study("", "", &plate("top", 60.0), &warm(bottom, 10.0)), "copper-c110", 25.0),
        (study(only, "", &plate("bottom", 60.0), &warm(r#""Pad""#, 10.0)), "copper-c110", 25.0),
        (study(only, "", &plate("bottom", 60.0), &warm(r#""Pad""#, 10.0)), "copper-c110", 35.0),
        (study("", "", &rays(20.0), &warm(top, 10.0)), "copper-c110", 35.0),
        (study("", "", &rays(50.0), &warm(top, 10.0)), "copper-c110", 35.0),
        (study("", "", &rays(50.0), &warm(bottom, 10.0)), "copper-c110", 35.0),
        (study("", r#""seconds": 600,"#, &starts(200.0), ""), "copper-c110", 35.0),
        (study("", r#""seconds": 600,"#, &starts(90.0), ""), "copper-c110", 35.0),
        (study("", r#""seconds": 60,"#, &starts(90.0), ""), "copper-c110", 35.0),
        (study("", r#""seconds": 60,"#, &starts(90.0), ""), "water-20", 35.0),
        (study("", r#""seconds": 60,"#, &starts(90.0).replace("[20,", "[-20,"), ""), "water-20", 35.0),
        (study("", r#""seconds": 60,"#, &starts(90.0).replace("[20,", "[-40,"), ""), "water-20", 35.0),
        (study("", "", &air(20.0, 30.0), &warm(top, 10.0)), "pla", 35.0),
    ];
    let mut before = f64::NAN;
    let mut agree = true;
    for (i, (text, id, to)) in questions.iter().enumerate() {
        let parts = vec![foot.clone(), pad(id, *to)];
        let ask = |desk: &StudyDesk| -> Result<[f64; 3], Error> {
            let outcome = desk.answer(study_from_json(text.clone())?, parts.clone())?;
            Ok(["hottest", "coldest", "gives_off"].map(|name| value(&outcome, name)))
        };
        let (kept, new) = (ask(&desk)?, ask(&StudyDesk::new(bytes))?);
        let is_same = kept.iter().zip(&new).all(|(kept, new)| (kept - new).abs() <= 0.01 * new.abs().max(1.0));
        if !is_same || kept[0] == before {
            println!("      question {}: {kept:?}, and a new desk says {new:?}", i + 1);
            agree = false;
        }
        before = kept[0];
    }
    table.must("  22 questions one after another, each as a new desk answers it", agree);

    // What a study reads has a name, and only what it reads.
    let desk = StudyDesk::new(bytes);
    let asked = study_from_json(study(only, "", &plate("bottom", 60.0), &warm(r#""Pad""#, 10.0)))?;
    let around = r#"{ "near": [20, 20, 10], "within": 8 }"#;
    let spot = |at: [f64; 3]| study_from_json(study(only, "", &plate("bottom", 60.0), &warm(&around.replace("20, 20, 10", &format!("{}, {}, {}", at[0], at[1], at[2])), 10.0)));
    let moved = |part: &StudyPlacedPart, by: [f32; 3]| {
        let mut part = part.clone();
        part.transform[12..15].iter_mut().zip(by).for_each(|(at, by)| *at += by);
        part
    };
    let far = [812.3, -77.7, 1250.1_f32];
    let lid = placed("Lid", "abs", block([90.0, 95.0], [0.0, 5.0], [0.0, 5.0]));
    let here = vec![foot.clone(), pad("copper-c110", 25.0)];
    let there: Vec<_> = here.iter().map(|part| moved(part, far)).collect();
    let first = desk.answer(asked.clone(), here.clone())?;
    let solves = desk.heat_counts().0;
    let second = desk.answer(asked.clone(), there.clone())?;
    table.must("moved as a whole: no solve", desk.heat_counts().0 == solves && second.study == first.study);
    let at = |outcome: &StudyOutcome| outcome.findings.iter().find(|finding| finding.name == "hottest").and_then(|finding| finding.at);
    let shift = at(&first).zip(at(&second)).map(|(a, b)| [b.x - a.x, b.y - a.y, b.z - a.z]);
    table.must("    and its hottest place moved with it", shift.is_some_and(|shift| shift.iter().zip(far).all(|(got, by)| (got - f64::from(by)).abs() < 1e-3)));
    table.must("    and so did a spot that was named by where it is", {
        let own = desk.reads(spot([20.0, 20.0, 10.0])?, here.clone());
        let other = desk.reads(spot([832.3, -57.7, 1260.1])?, there.clone());
        own == other && own != desk.reads(spot([20.0, 21.0, 10.0])?, here.clone())
    });
    let name = |study: &Study, parts: &[StudyPlacedPart]| desk.reads(study.clone(), parts.to_vec());
    let own = name(&asked, &here);
    let with = |change: &dyn Fn(&mut Study)| { let mut other = asked.clone(); change(&mut other); other };
    let limit = StudyLimit { what: "hottest".into(), bound: StudyBound::Below, value: 70.0, on: None };
    let same = [
        name(&asked, &there),
        name(&asked, &[here[0].clone(), here[1].clone(), lid.clone()]),
        name(&with(&|study| study.expect.push(limit.clone())), &here),
        name(&with(&|study| study.name = "b".into()), &here),
        name(&with(&|study| study.pictures.push("warmth".into())), &here),
    ];
    table.must("    a part that it does not look at, a limit, a title and a picture change nothing", same.iter().all(|name| *name == own));
    let others = [
        name(&asked, &[moved(&here[0], [0.0, 0.0, 0.01]), here[1].clone()]),
        name(&asked, &[here[0].clone(), pad("copper-c110", 25.5)]),
        name(&asked, &[placed("Foot", "abs", foot.mesh.clone()), here[1].clone()]),
        name(&with(&|study| study.loads[0].amount[0] = 11.0), &here),
        name(&with(&|study| study.accuracy = 0.04), &here),
    ];
    table.must("    and everything else does", others.iter().enumerate().all(|(i, name)| *name != own && !others[..i].contains(name)));
    // A part in the way that the study does not declare: no solver may get it, so the answer is the same to the last digit.
    let shut = placed("Lid", "abs", foot.mesh.clone());
    let alone = StudyDesk::new(bytes).answer(asked.clone(), here.clone())?;
    let beside = StudyDesk::new(bytes).answer(asked.clone(), vec![shut.clone(), here[0].clone(), here[1].clone()])?;
    let is_named = |outcome: &StudyOutcome| outcome.fields.iter().map(|field| field.parts.len()).collect::<Vec<_>>();
    table.must("    what it does not declare changes no number", alone.findings == beside.findings && is_named(&alone) != is_named(&beside));
    let read = own.clone().ok_or("the study has no name")?;
    table.must("    an answer is given for its own name only", desk.answer_of(asked.clone(), here.clone(), read.clone()).is_ok()
        && desk.answer_of(asked.clone(), there.clone(), read.clone()).is_ok()
        && desk.answer_of(asked.clone(), vec![here[0].clone(), pad("copper-c110", 25.5)], read.clone()).is_err()
        && desk.answer_of(with(&|study| study.loads[0].amount[0] = 11.0), here.clone(), read).is_err());

    // Where a thin peg stands on a plate, a little above it, as drawings often have it.
    let post = StudyShape::new(&block([48.5, 51.5], [48.5, 51.5], [5.1, 20.0]), &parts[0].transform);
    let peg = StudyPlace::Named { name: "Peg".into() };
    let found = study_places(&shape, &[&peg], &|_| Some(StudyNamed::Part(&post)), &|_| String::new(), 0.1e-3)?;
    table.row("where a peg of 3 by 3 mm stands on a plate", 1e6 * area(&found[0]), 9.0, "mm²", 0.05);

    // A pin in a hole, each drawn with a number of flat faces of its own.
    let tube = |inner: f64, outer: f64, sides: usize| {
        let ring = |r: f64, i: usize| { let a = 2.0 * PI * i as f64 / sides as f64; [r * a.cos(), r * a.sin()] };
        let outline: Vec<[f64; 2]> = (0..=sides).map(|i| ring(outer, i % sides)).chain((0..=sides).rev().map(|i| ring(inner, i % sides))).collect();
        let caps: Vec<[usize; 3]> = (0..sides).flat_map(|i| { let (a, b) = (2 * sides + 1 - i, 2 * sides - i); [[i, i + 1, b], [i, b, a]] }).collect();
        StudyShape::new(&pulled(&outline, &caps, 0.0, 10.0), &parts[0].transform)
    };
    let (pin, hole) = (tube(1.0, 6.0, 100), tube(6.0, 12.0, 37));
    let named = StudyPlace::Named { name: "Hole".into() };
    let found = study_places(&pin, &[&named], &|_| Some(StudyNamed::Part(&hole)), &|_| String::new(), 0.3e-3)?;
    table.row("where a round pin touches its hole", 1e6 * area(&found[0]), 2.0 * PI * 6.0 * 10.0, "mm²", 0.02);

    // Questions that have no answer.
    let desk = StudyDesk::new(bytes);
    for (text, says) in [
        (r#"{ "name": "a", "kind": "heat", "loads": { "b": { "what": "warmth", "amount": 1 } } }"#, "for ever"),
        (r#"{ "name": "a", "kind": "heat", "seconds": 5, "held": [{ "how": "radiates", "amount": [20, 0.9] }] }"#, "only without"),
        (r#"{ "name": "a", "of": "Lid", "kind": "heat", "held": [{ "how": "film", "amount": [20, 5] }] }"#, "no part called “Lid”"),
        (r#"{ "name": "a", "kind": "heat", "held": [{ "how": "film", "on": "Lid", "amount": [20, 5] }] }"#, "no part or face called “Lid”"),
        (r#"{ "name": "a", "kind": "lightest" }"#, "Nothing holds"),
    ] {
        let said = match study_from_json(text.into()).and_then(|study| desk.answer(study, parts.clone())) {
            Ok(_) => "an answer".into(),
            Err(fault) => fault.to_string(),
        };
        table.must(&format!("“{said}”"), said.contains(says));
    }
    Ok(if table.failed { ExitCode::FAILURE } else { ExitCode::SUCCESS })
}
