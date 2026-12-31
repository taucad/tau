//! Whole studies of flow, as the assistant writes them, on parts as the app draws them, against answers that are known from
//! formulas and measurements. Fails when one leaves its band, or when a change costs a flow that it should not.
//!
//! `cargo run --release --example flow_studies`

use std::f64::consts::PI;
use std::process::ExitCode;
use std::time::Instant;

use rev_zero_core::*;

type Error = Box<dyn std::error::Error>;

const ROUND: usize = 96;

/// Turns an outline about the x axis. It runs so that the solid is on its left, seen with x to the right and away from the
/// axis up. Millimetres.
fn turned(outline: &[[f64; 2]]) -> PartMesh {
    let (mut vertices, mut indices, mut count) = (vec![], vec![], 0u32);
    let at = |[x, r]: [f64; 2], step: usize| {
        let angle = 2.0 * PI * (step % ROUND) as f64 / ROUND as f64;
        [x, r * angle.cos(), r * angle.sin()]
    };
    let mut add = |corners: [[f64; 3]; 3]| {
        let along = |a: [f64; 3], b: [f64; 3]| -> [f64; 3] { std::array::from_fn(|x| b[x] - a[x]) };
        let (u, v) = (along(corners[0], corners[1]), along(corners[0], corners[2]));
        let across: [f64; 3] = std::array::from_fn(|x| u[(x + 1) % 3] * v[(x + 2) % 3] - u[(x + 2) % 3] * v[(x + 1) % 3]);
        let long = across.iter().map(|v| v * v).sum::<f64>().sqrt();
        if long < 1e-9 {
            return;
        }
        for corner in corners {
            vertices.extend(corner.iter().chain(&across.map(|v| v / long)).flat_map(|v| (*v as f32).to_le_bytes()));
            indices.extend(count.to_le_bytes());
            count += 1;
        }
    };
    for (i, p) in outline.iter().enumerate() {
        let q = outline[(i + 1) % outline.len()];
        for step in 0..ROUND {
            let (a, b, c, d) = (at(*p, step), at(q, step), at(q, step + 1), at(*p, step + 1));
            add([a, b, c]);
            add([a, c, d]);
        }
    }
    PartMesh { vertices, indices, edges: vec![], triangle_count: count / 3 }
}

fn ball(radius: f64) -> PartMesh {
    let outline: Vec<[f64; 2]> = (0..=48).map(|i| PI * f64::from(i) / 48.0).map(|angle| [radius * angle.cos(), (radius * angle.sin()).max(0.0)]).collect();
    turned(&outline)
}

/// A box with its corners at the outline's. Six faces of two triangles.
fn block(low: [f64; 3], high: [f64; 3]) -> PartMesh {
    let (mut vertices, mut indices, mut count) = (vec![], vec![], 0u32);
    for face in 0..6 {
        let (a, far) = (face / 2, face % 2 == 1);
        let (b, c) = ((a + 1) % 3, (a + 2) % 3);
        let corner = |u: bool, v: bool| {
            let mut p = [0.0; 3];
            (p[a], p[b], p[c]) = (if far { high[a] } else { low[a] }, if u { high[b] } else { low[b] }, if v { high[c] } else { low[c] });
            p
        };
        let mut facing = [0.0; 3];
        facing[a] = if far { 1.0 } else { -1.0 };
        let (p, q, r, s) = (corner(false, false), corner(true, false), corner(true, true), corner(false, true));
        let corners = if far { [p, q, r, p, r, s] } else { [p, r, q, p, s, r] };
        for corner in corners {
            vertices.extend(corner.iter().chain(&facing).flat_map(|v| (*v as f32).to_le_bytes()));
            indices.extend(count.to_le_bytes());
            count += 1;
        }
    }
    PartMesh { vertices, indices, edges: vec![], triangle_count: count / 3 }
}

fn placed(name: &str, mesh: PartMesh) -> Vec<StudyPlacedPart> {
    let transform = (0..16).map(|i| if i % 5 == 0 { 1.0 } else { 0.0 }).collect();
    vec![StudyPlacedPart { mesh, transform, name: Some(format!("/Model/{name}")), material: Some("pla".into()), circuits: vec![] }]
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
        println!("{} {what:<60} {got:>12.5} {known:>12.5} {unit:<4} {:>+6.2}% of {:.0}%", if is_fine { ' ' } else { '!' }, 100.0 * off, 100.0 * band);
    }

    fn must(&mut self, what: &str, holds: bool) {
        self.failed |= !holds;
        println!("{} {what}", if holds { ' ' } else { '!' });
    }

    /// What every answer has to keep to.
    fn sound(&mut self, outcome: &StudyOutcome, first: &str, known: f64, began: Instant) {
        let range = outcome.findings.iter().find(|finding| finding.name == first).and_then(|finding| finding.range);
        self.must("    the known answer is in the range", range.is_some_and(|range| range.lowest <= known && known <= range.highest));
        self.must("    what goes in comes out", outcome.check.imbalance < 0.01);
        let numbers = |bytes: &[u8]| bytes.chunks_exact(4).map(|v| f32::from_le_bytes([v[0], v[1], v[2], v[3]])).collect::<Vec<_>>();
        let is_drawn = |field: &StudyField| {
            let inside = field.inside.as_ref().map(|inside| (numbers(&inside.values), (inside.across * inside.deep * inside.high) as usize));
            field.parts.iter().all(|part| !part.on_surface.is_empty() && numbers(&part.on_surface).iter().all(|v| v.is_finite()))
                && inside.is_some_and(|(values, many)| values.len() == many && values.iter().any(|v| v.is_finite()) && many <= 1_000_000)
        };
        self.must("    every point and the space round it have a value", outcome.fields.len() == 2 && outcome.fields.iter().all(is_drawn));
        for finding in &outcome.findings {
            let range = finding.range.map_or("nobody knows how far off".into(), |range| format!("{:.4} to {:.4}", range.lowest, range.highest));
            println!("      {:<14} {:>9.4} {:<4} {range}", finding.name, finding.value, study_unit_sign(finding.unit));
        }
        outcome.assumed.iter().for_each(|sentence| println!("      {sentence}"));
        println!("      {} steps, {:.1} s", outcome.check.steps, began.elapsed().as_secs_f64());
    }
}

/// The middle of what is solid in the picture of a flow, in millimetres of the model.
fn hidden(inside: &StudyInside) -> [f64; 3] {
    let StudyInside { across, deep, side, origin, turn, values, .. } = inside;
    let (mut sum, mut count) = ([0.0; 3], 0.0);
    for (i, _) in values.chunks_exact(4).enumerate().filter(|(_, v)| f32::from_le_bytes([v[0], v[1], v[2], v[3]]).is_nan()) {
        let at = [i as u32 % across, i as u32 / across % deep, i as u32 / across / deep].map(|n| (f64::from(n) + 0.5) * side);
        sum = std::array::from_fn(|a| sum[a] + at[a]);
        count += 1.0;
    }
    let v = sum.map(|v| v / count);
    let turned = turn.map_or(v, |StudyTurn { x, y, z, w }| {
        let cross = |a: [f64; 3], b: [f64; 3]| -> [f64; 3] { std::array::from_fn(|x| a[(x + 1) % 3] * b[(x + 2) % 3] - a[(x + 2) % 3] * b[(x + 1) % 3]) };
        let once = cross([x, y, z], v);
        let twice = cross([x, y, z], once);
        std::array::from_fn(|a| v[a] + 2.0 * (w * once[a] + twice[a]))
    });
    [turned[0] + origin.x, turned[1] + origin.y, turned[2] + origin.z]
}

fn value(outcome: &StudyOutcome, name: &str) -> f64 {
    outcome.findings.iter().find(|finding| finding.name == name).map_or(f64::NAN, |finding| finding.value)
}

fn main() -> Result<ExitCode, Error> {
    let mut table = Table::default();
    let bytes = 800_000_000;

    // A ball of 20 mm that sinks through oil, askew to the drawing. Clift, Grace and Weber's curve for its drag.
    let desk = StudyDesk::new(bytes);
    let parts = placed("Ball", ball(10.0));
    let ask = |below: f64| {
        study_from_json(format!(
            r#"{{ "name": "Ball in oil", "kind": "flow", "material": "oil-vg46-40",
            "loads": {{ "oil": {{ "what": "stream", "amount": [0.03, 0.05, 0.07] }} }},
            "expect": {{ "drag": {{ "below": {below} }} }} }}"#
        ))
    };
    let oil = materials::fluid("oil-vg46-40").ok_or("no oil")?;
    let speed = (0.03f64.powi(2) + 0.05f64.powi(2) + 0.07f64.powi(2)).sqrt();
    let reynolds = oil.density * speed * 0.02 / oil.viscosity;
    let known = 24.0 / reynolds * (1.0 + 0.1935 * reynolds.powf(0.6305)) * 0.5 * oil.density * speed * speed * PI * 1e-4;
    let began = Instant::now();
    let outcome = desk.answer(ask(1.0)?, parts.clone())?;
    table.row(&format!("A ball in oil, drag, Reynolds {reynolds:.0}"), value(&outcome, "drag"), known, "N", 0.05);
    table.sound(&outcome, "drag", known, began);
    let middle = outcome.fields[0].inside.as_ref().map_or([f64::NAN; 3], hidden);
    table.must("    the picture has the ball where the model has it", middle.iter().all(|v| v.abs() < 0.2));
    let met = |outcome: &StudyOutcome| outcome.findings[0].limit.map(|limit| limit.met);
    table.must("    a limit far above it is kept", met(&outcome) == Some(StudyMet::Yes));
    let near = desk.answer(ask(1.02 * value(&outcome, "drag"))?, parts.clone())?;
    table.must("    one within the range is too close to say", met(&near) == Some(StudyMet::TooClose));
    table.must("    another limit takes no new flow", desk.flow_count() == 1);
    // The checklist compares limits with what it kept.
    let kept = study_result(&near, 1, 1).numbers.remove(0);
    table.must("    the checklist has the same range", near.findings[0].range.is_some_and(|range| kept.least == Some(range.lowest) && kept.most == Some(range.highest)));

    // Wind of 10 m/s on a sign post's box, face on: 1.05 on the area (Hoerner).
    let began = Instant::now();
    let parts = placed("Box", block([0.0; 3], [100.0; 3]));
    let text = r#"{ "name": "Box in the wind", "kind": "flow", "loads": { "wind": { "what": "stream", "amount": [10, 0, 0] } } }"#;
    // With little memory it takes the coarsest grid, which costs least.
    let outcome = StudyDesk::new(80_000_000).answer(study_from_json(text.into())?, parts)?;
    let known = 1.05 * 0.5 * 1.204 * 100.0 * 0.01;
    table.row("A box in the wind, drag", value(&outcome, "drag"), known, "N", 0.2);
    table.sound(&outcome, "drag", known, began);

    // Oil through a tube of 10 mm, 30 mm long, that comes in evenly: Hagen and Poiseuille's loss, and what it costs to get
    // the oil into its shape (Shah and London, the pressure of a flow that is still forming).
    let began = Instant::now();
    let parts = placed("Tube", turned(&[[0.0, 5.0], [30.0, 5.0], [30.0, 8.0], [0.0, 8.0]]));
    let text = r#"{ "name": "Oil through a tube", "kind": "flow", "material": "oil-vg46-40",
        "held": [{ "how": "open", "on": { "side": "right" } }],
        "loads": { "oil": { "what": "stream", "on": { "side": "left" }, "amount": [0.02, 0, 0] } } }"#;
    let outcome = desk.answer(study_from_json(text.into())?, parts.clone())?;
    let known = 32.0 * oil.viscosity * 0.03 * 0.02 / 1e-4;
    table.row("Oil through a tube, pressure loss", value(&outcome, "pressure_loss"), known, "Pa", 0.05);
    table.row("    fastest, in the middle", value(&outcome, "fastest"), 0.04, "m/s", 0.05);
    table.sound(&outcome, "pressure_loss", known, began);

    // The square one that the app times in Settings.
    let began = Instant::now();
    let StudyBench { study, parts: square, known } = study_bench()?;
    let outcome = desk.answer(study, square)?;
    table.row("Oil through a square tube, pressure loss", value(&outcome, "pressure_loss"), known, "Pa", 0.05);
    table.sound(&outcome, "pressure_loss", known, began);

    // What it says no to, in words that help.
    for (what, text, words) in [
        ("a stream that comes in at the wall", r#"{ "name": "No", "kind": "flow", "loads": { "a": { "what": "stream", "on": { "side": "left" }, "amount": [1, 0, 0] } } }"#, "far away"),
        ("a part's material for what flows", r#"{ "name": "No", "kind": "flow", "material": "pla", "loads": { "a": { "what": "stream", "amount": [1, 0, 0] } } }"#, "water-20"),
        ("nearly as fast as sound", r#"{ "name": "No", "kind": "flow", "loads": { "a": { "what": "stream", "amount": [200, 0, 0] } } }"#, "speed of sound"),
        ("water that whirls in a tube", r#"{ "name": "No", "kind": "flow", "material": "water-20", "held": [{ "how": "open", "on": { "side": "right" } }], "loads": { "a": { "what": "stream", "on": { "side": "left" }, "amount": [2, 0, 0] } } }"#, "too fast"),
        ("a stream out of the way in", r#"{ "name": "No", "kind": "flow", "held": [{ "how": "open", "on": { "side": "right" } }], "loads": { "a": { "what": "stream", "on": { "side": "left" }, "amount": [-0.1, 0, 0] } } }"#, "does not go into"),
        ("the drag of a tube's inside", r#"{ "name": "No", "kind": "flow", "held": [{ "how": "open", "on": { "side": "right" } }], "loads": { "a": { "what": "stream", "on": { "side": "left" }, "amount": [0.1, 0, 0] } }, "expect": { "drag": { "below": 1 } } }"#, "pressure_loss"),
    ] {
        let said = desk.answer(study_from_json(text.into())?, parts.clone()).err().map_or(String::new(), |fault| fault.to_string());
        table.must(&format!("Says no to {what}: {said}"), said.contains(words));
    }
    Ok(if table.failed { ExitCode::FAILURE } else { ExitCode::SUCCESS })
}
