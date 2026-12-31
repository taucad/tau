//! Whole studies of shaking, knocks and falls, as the assistant writes them, against answers that are known from formulas.
//! Fails when one leaves its band.
//!
//! `cargo run --release --example shake_studies`

use std::f64::consts::{PI, TAU};
use std::process::ExitCode;
use std::time::Instant;

use rev_zero_core::*;

type Error = Box<dyn std::error::Error>;

/// A block of so many millimetres, from the origin.
fn block(material: &str, size: [f64; 3]) -> Vec<StudyPlacedPart> {
    vec![placed("Part", material, [0.0; 3], size)]
}

/// The same with its lowest corner elsewhere, in the shape itself and not by moving the part.
fn placed(name: &str, material: &str, low: [f64; 3], size: [f64; 3]) -> StudyPlacedPart {
    let corner = |i: usize| -> [f64; 3] { std::array::from_fn(|x| if i >> x & 1 == 1 { low[x] + size[x] } else { low[x] }) };
    let (mut vertices, mut indices, mut count) = (vec![], vec![], 0u32);
    for x in 0..3 {
        let (u, v) = (1 << ((x + 1) % 3), 1 << ((x + 2) % 3));
        for (first, turned, out) in [(0, true, -1.0), (1 << x, false, 1.0)] {
            let four = [first, first + u, first + u + v, first + v].map(corner);
            for [a, b, c] in [[0, 1, 2], [0, 2, 3]] {
                for at in if turned { [a, c, b] } else { [a, b, c] } {
                    let facing: [f64; 3] = std::array::from_fn(|i| if i == x { out } else { 0.0 });
                    vertices.extend(four[at].iter().chain(&facing).flat_map(|v| (*v as f32).to_le_bytes()));
                    indices.extend(count.to_le_bytes());
                    count += 1;
                }
            }
        }
    }
    let mesh = PartMesh { vertices, indices, edges: vec![], triangle_count: count / 3 };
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
        println!("{} {what:<60} {got:>11.4} {known:>11.4} {unit:<4} {:>+6.2}% of {:.0}%", if is_fine { ' ' } else { '!' }, 100.0 * off, 100.0 * band);
    }

    fn must(&mut self, what: &str, holds: bool) {
        self.failed |= !holds;
        println!("{} {what}", if holds { ' ' } else { '!' });
    }

    fn ask(&mut self, desk: &StudyDesk, study: &str, parts: &[StudyPlacedPart]) -> Result<StudyOutcome, Error> {
        let start = Instant::now();
        let outcome = desk.answer(study_from_json(study.into())?, parts.to_vec())?;
        println!("  {} steps, {:.1} s", outcome.check.steps, start.elapsed().as_secs_f64());
        for f in &outcome.findings {
            let off = f.off.whole().map_or("unknown".into(), |off| format!("{:.1}%", 100.0 * off));
            println!("      {}{} {:.4} {}, off by {off}", f.mix.as_ref().map_or(String::new(), |mix| format!("{mix}: ")), f.name, f.value, study_unit_sign(f.unit));
        }
        outcome.assumed.iter().chain(&outcome.found).for_each(|sentence| println!("      {sentence}"));
        self.must("    every point of the drawing has a value", !outcome.fields.is_empty() && outcome.fields.iter().all(|field| field.parts.first().is_some_and(|part| !part.on_surface.is_empty() && part.moves.is_some())));
        Ok(outcome)
    }

    fn refuses(&mut self, desk: &StudyDesk, what: &str, study: &str, parts: &[StudyPlacedPart], word: &str) {
        let said = study_from_json(study.into()).and_then(|study| desk.answer(study, parts.to_vec())).err().map(|fault| fault.to_string());
        println!("      {}", said.as_deref().unwrap_or("nothing"));
        self.must(&format!("{what} is refused"), said.is_some_and(|said| said.contains(word)));
    }
}

fn value(outcome: &StudyOutcome, name: &str, mix: Option<&str>) -> f64 {
    outcome.findings.iter().find(|f| f.name == name && f.mix.as_deref() == mix).map_or(f64::NAN, |f| f.value)
}

fn main() -> Result<ExitCode, Error> {
    let mut table = Table::default();
    let desk = StudyDesk::new(600_000_000);
    let id = "aluminium-6061-t6";
    let metal = materials::material(id).ok_or("a material")?;
    let (stiff, dense) = (metal.young.ok_or("stiffness")?, metal.density);

    // A camera of 300 g on a post of 80 x 8 x 8 mm: one mass on one spring, with 33/140 of the post's own.
    let (long, thick, camera) = (0.08f64, 0.008f64, 0.3);
    let post = block(id, [8.0, 8.0, 80.0]);
    let mass = dense * long * thick * thick;
    let spring = 3.0 * stiff * thick.powi(4) / 12.0 / long.powi(3);
    let own = (spring / (camera + 33.0 / 140.0 * mass)).sqrt();
    let fades = 0.02;
    let study = format!(
        r#"{{ "name": "Camera", "kind": "shaking",
            "held": [{{ "how": "fixed", "on": {{ "side": "bottom" }} }}, {{ "how": "weighs", "on": {{ "side": "top" }}, "amount": 300 }}, {{ "how": "fades", "amount": {fades} }}],
            "loads": {{ "still": {{ "what": "shake", "amount": [10, 0, 0, 0.5] }}, "half": {{ "what": "shake", "amount": [10, 0, 0, {half}] }}, "at": {{ "what": "shake", "amount": [10, 0, 0, {at}] }}, "over": {{ "what": "shake", "amount": [10, 0, 0, {over}] }}, "any": {{ "what": "sweep", "amount": [10, 0, 0] }} }},
            "mixes": {{ "still": {{ "still": 1 }}, "half": {{ "half": 1 }}, "at": {{ "at": 1 }}, "over": {{ "over": 1 }}, "any": {{ "any": 1 }} }} }}"#,
        half = 0.5 * own / TAU,
        at = own / TAU,
        over = 1.5 * own / TAU,
    );
    let shaken = table.ask(&desk, &study, &post)?;
    table.row("a camera on a post rings at", value(&shaken, "lowest_tone", None), own / TAU, "Hz", 0.02);
    for (mix, times) in [("half", 0.5), ("over", 1.5)] {
        let slow: f64 = 2.0 * fades * times;
        let swings = 1.0 / ((1.0 - times * times).powi(2) + slow * slow).sqrt();
        table.row(&format!("    shaken at {times} times that, it bends"), value(&shaken, "bend", Some(mix)), 1e4 / (own * own) * swings, "mm", 0.05);
        if times < 1.0 {
            table.row("    and the camera feels", value(&shaken, "feels", Some(mix)), 10.0 / 9.81 * swings * (1.0 + slow * slow).sqrt(), "g", 0.05);
        }
    }
    let most = (1.0 + 4.0 * fades * fades).sqrt() / (2.0 * fades);
    table.row("    at whichever speed is worst, it feels", value(&shaken, "feels", Some("any")), 10.0 / 9.81 * most, "g", 0.05);

    // Shaken slowly it only leans, as if it were pulled to the side.
    let pulled = format!(
        r#"{{ "name": "Pulled", "kind": "strength", "held": [{{ "how": "fixed", "on": {{ "side": "bottom" }} }}],
            "loads": {{ "camera": {{ "what": "push", "on": {{ "side": "top" }}, "amount": [{}, 0, 0] }}, "post": {{ "what": "gravity", "amount": [10, 0, 0] }} }} }}"#,
        camera * 10.0
    );
    let pulled = table.ask(&desk, &pulled, &post)?;
    for (name, unit) in [("bend", "mm"), ("stress", "MPa")] {
        table.row(&format!("    shaken very slowly, {name} is as when it is pulled"), value(&shaken, name, Some("still")), value(&pulled, name, None), unit, 0.02);
    }

    // A tongue of 40 x 5 x 1 mm in a case that falls 1 m and stops within 1, 3 or 10 ms.
    let (long, thick) = (0.04f64, 0.001f64);
    let tongue = block(id, [40.0, 5.0, 1.0]);
    let own = 1.8751f64.powi(2) / (long * long) * (stiff * thick * thick / 12.0 / dense).sqrt();
    let falls: Vec<String> = [1, 3, 10].iter().map(|ms| format!(r#""{ms} ms": {{ "what": "fall", "amount": [0, 0, -1000, {ms}] }}"#)).collect();
    let mixes: Vec<String> = [1, 3, 10].iter().map(|ms| format!(r#""{ms} ms": {{ "{ms} ms": 1 }}"#)).collect();
    let study = format!(
        r#"{{ "name": "Dropped", "kind": "knock", "held": [{{ "how": "fixed", "on": {{ "side": "left" }} }}, {{ "how": "fades", "amount": 0.001 }}], "loads": {{ {} }}, "mixes": {{ {} }} }}"#,
        falls.join(", "),
        mixes.join(", ")
    );
    let fell = table.ask(&desk, &study, &tongue)?;
    for ms in [1, 3, 10] {
        let time = f64::from(ms) / 1e3;
        let most = (2.0 * 9.81f64).sqrt() * PI / (2.0 * time);
        // One mass under half a wave: while it lasts, and what it swings on with. A tongue's tip goes 1.566 times as far.
        let wave = PI / time;
        let turns = |t: f64| ((wave * t).sin() - wave / own * (own * t).sin()) / (own * own - wave * wave);
        let during = (0..=2000).map(|i| turns(time * f64::from(i) / 2000.0).abs()).fold(0.0, f64::max);
        let after = (2.0 * wave / own * (own * time / 2.0).cos() / (own * own - wave * wave)).abs();
        table.row(&format!("a fall that ends within {ms} ms bends a tongue"), value(&fell, "bend", Some(&format!("{ms} ms"))), 1566.0 * most * during.max(after), "mm", 0.15);
    }

    // A thin board on two ledges, with a battery on it. How high it was drawn changes nothing, though the cubes lie another
    // way in it then. The ledges cut its edges into small pieces, and its underside must stay where it is all the same.
    let dropped = r#"{ "name": "Board", "of": "Board", "kind": "knock",
        "held": [{ "how": "fixed", "on": "Left" }, { "how": "fixed", "on": "Right" }, { "how": "weighs", "on": "Battery", "amount": 25 }],
        "loads": { "wood": { "what": "fall", "amount": [0, 0, -750, 3] } } }"#;
    let drawn_at = |z: f64| {
        vec![
            placed("Board", "fr4", [0.0, 0.0, z], [80.0, 20.0, 1.6]),
            placed("Left", "abs", [0.0, 0.0, z - 5.0], [3.0, 20.0, 5.0]),
            placed("Right", "abs", [77.0, 0.0, z - 5.0], [3.0, 20.0, 5.0]),
            placed("Battery", "steel-s235", [25.0, 2.0, z + 1.6], [30.0, 16.0, 5.0]),
        ]
    };
    let at_nought = table.ask(&desk, dropped, &drawn_at(0.0))?;
    let higher = table.ask(&desk, dropped, &drawn_at(9.0))?;
    for (name, unit) in [("bend", "mm"), ("stress", "MPa"), ("feels", "g")] {
        table.row(&format!("a board that was drawn 9 mm higher, {name}"), value(&higher, name, None), value(&at_nought, name, None), unit, 0.02);
    }

    let study = |held: &str, loads: &str, kind: &str| format!(r#"{{ "name": "Wrong", "kind": "{kind}", "held": [{held}], "loads": {{ {loads} }} }}"#);
    let (fixed, shake) = (r#"{ "how": "fixed", "on": { "side": "left" } }"#, r#""motor": { "what": "shake", "amount": [1, 0, 0, 50] }"#);
    table.refuses(&desk, "a part that nothing holds", &study("", shake, "shaking"), &tongue, "Nothing holds");
    table.refuses(&desk, "two that shake at once", &study(fixed, &format!(r#"{shake}, "other": {{ "what": "shake", "amount": [0, 1, 0, 60] }}"#), "shaking"), &tongue, "mixes");
    table.refuses(&desk, "a knock of no time", &study(fixed, r#""it": { "what": "knock", "amount": [1, 0, 0, 0] }"#, "knock"), &tongue, "0 ms");
    table.refuses(&desk, "a shaking without a direction", &study(fixed, r#""it": { "what": "shake", "amount": [0, 0, 0, 50] }"#, "shaking"), &tongue, "direction");
    table.refuses(&desk, "a shaking that never comes round", &study(fixed, r#""it": { "what": "shake", "amount": [1, 0, 0, 0] }"#, "shaking"), &tongue, "sweep");
    table.refuses(&desk, "a damping in a study of tones", &study(&format!(r#"{fixed}, {{ "how": "fades", "amount": 0.01 }}"#), "", "tones"), &tongue, "fades");
    table.refuses(&desk, "a knock in a study of shaking", &study(fixed, r#""it": { "what": "knock", "amount": [1, 0, 0, 5] }"#, "shaking"), &tongue, "has no “knock”");

    println!("{}", if table.failed { "Something left its band." } else { "All of it is as it should be." });
    Ok(if table.failed { ExitCode::FAILURE } else { ExitCode::SUCCESS })
}
