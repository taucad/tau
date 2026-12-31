//! Whole studies of tones, sound and buckling, as the assistant writes them, on parts as the app draws them, against
//! answers that are known from formulas. Fails when one leaves its band.
//!
//! `cargo run --release --example ring_studies`

use std::f64::consts::{PI, TAU};
use std::process::ExitCode;
use std::time::Instant;

use rev_zero_core::*;

type Error = Box<dyn std::error::Error>;

/// Millimetres.
type Corners = [[f64; 3]; 3];

fn mesh(triangles: &[Corners]) -> PartMesh {
    let (mut vertices, mut indices, mut count) = (vec![], vec![], 0u32);
    for corners in triangles {
        let along = |b: [f64; 3]| -> [f64; 3] { std::array::from_fn(|x| b[x] - corners[0][x]) };
        let (u, v) = (along(corners[1]), along(corners[2]));
        let across: [f64; 3] = std::array::from_fn(|x| u[(x + 1) % 3] * v[(x + 2) % 3] - u[(x + 2) % 3] * v[(x + 1) % 3]);
        let long = across.iter().map(|v| v * v).sum::<f64>().sqrt();
        for corner in corners {
            vertices.extend(corner.iter().chain(&across.map(|v| v / long)).flat_map(|v| (*v as f32).to_le_bytes()));
            indices.extend(count.to_le_bytes());
            count += 1;
        }
    }
    PartMesh { vertices, indices, edges: vec![], triangle_count: count / 3 }
}

fn block([x, y, z]: [f64; 3]) -> PartMesh {
    turned_square(&[[0.0, 0.0, 0.0], [x, 0.0, 0.0], [x, y, 0.0], [0.0, y, 0.0]], z)
}

fn turned_square(low: &[[f64; 3]; 4], high: f64) -> PartMesh {
    let up = |p: [f64; 3]| [p[0], p[1], p[2] + high];
    let mut all = vec![[low[0], low[2], low[1]], [low[0], low[3], low[2]], [up(low[0]), up(low[1]), up(low[2])], [up(low[0]), up(low[2]), up(low[3])]];
    for i in 0..4 {
        let (a, b) = (low[i], low[(i + 1) % 4]);
        all.extend([[a, b, up(b)], [a, up(b), up(a)]]);
    }
    mesh(&all)
}

/// An outline of radius and height, with the solid on its left, turned about z.
fn turned(outline: &[[f64; 2]]) -> PartMesh {
    let many = 72;
    let at = |k: usize, [r, z]: [f64; 2]| {
        let (sin, cos) = (TAU * (k % many) as f64 / many as f64).sin_cos();
        [r * cos, r * sin, z]
    };
    let mut all = vec![];
    for k in 0..many {
        for (i, from) in outline.iter().enumerate() {
            let to = outline[(i + 1) % outline.len()];
            if from[0] > 0.0 {
                all.push([at(k, *from), at(k + 1, *from), at(k + 1, to)]);
            }
            if to[0] > 0.0 {
                all.push([at(k, *from), at(k + 1, to), at(k, to)]);
            }
        }
    }
    mesh(&all)
}

fn placed(material: &str, mesh: PartMesh) -> Vec<StudyPlacedPart> {
    let transform = (0..16).map(|i| if i % 5 == 0 { 1.0 } else { 0.0 }).collect();
    vec![StudyPlacedPart { mesh, transform, name: Some("/Model/Part".into()), material: Some(material.into()), circuits: vec![] }]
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
        let offs: Vec<String> = outcome.findings.iter().map(|f| f.off.whole().map_or("unknown".into(), |off| format!("{:.1}%", 100.0 * off))).collect();
        println!("  {} steps, {:.1} s, off by {}", outcome.check.steps, start.elapsed().as_secs_f64(), offs.join(", "));
        outcome.assumed.iter().chain(&outcome.found).for_each(|sentence| println!("      {sentence}"));
        let numbers = |bytes: &[u8]| bytes.chunks_exact(4).map(|v| f32::from_le_bytes([v[0], v[1], v[2], v[3]])).collect::<Vec<_>>();
        let is_drawn = |field: &StudyField| {
            field.parts.iter().all(|part| {
                let values = numbers(&part.on_surface);
                let moves = part.moves.as_deref().map(numbers);
                !values.is_empty() && values.iter().all(|v| (-0.05..=1.05).contains(v)) && moves.is_none_or(|m| m.len() == 3 * values.len() && m.iter().all(|v| v.is_finite()))
            })
        };
        self.must("    every point of the drawing has a value", outcome.fields.iter().all(is_drawn));
        Ok(outcome)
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
    let beam = |count: f64, thick: f64, long: f64| count * count / TAU * (stiff / (12.0 * dense)).sqrt() * thick / (long * long);

    println!("A strip of aluminium, 100 x 12 x 4 mm, held at one end");
    let strip = placed(id, block([100.0, 12.0, 4.0]));
    let tones = |limit: f64| format!(r#"{{ "name": "Strip", "kind": "tones", "held": [{{ "how": "fixed", "on": {{ "side": "left" }} }}], "expect": {{ "lowest_tone": {{ "above": {limit} }} }} }}"#);
    let outcome = table.ask(&desk, &tones(200.0), &strip)?;
    table.row("its lowest tone", value(&outcome, "lowest_tone", None), beam(1.8751, 4e-3, 0.1), "Hz", 0.05);
    let met = |outcome: &StudyOutcome| outcome.findings[0].limit.map(|limit| limit.met);
    table.must("it is above 200 Hz", met(&outcome) == Some(StudyMet::Yes));
    let before = desk.ring_counts().0;
    let outcome = desk.answer(study_from_json(tones(500.0))?, strip.clone())?;
    table.must("and not above 500 Hz, which takes no other solve", met(&outcome) == Some(StudyMet::No) && desk.ring_counts().0 == before);

    println!("The same, held nowhere");
    let outcome = table.ask(&desk, r#"{ "name": "Strip", "kind": "tones" }"#, &strip)?;
    table.row("its lowest tone", value(&outcome, "lowest_tone", None), beam(4.7300, 4e-3, 0.1), "Hz", 0.05);

    println!("The same, drawn as two pieces that overlap");
    let half = |low: f64, high: f64| {
        let mut mesh = placed(id, block([high - low, 12.0, 4.0])).remove(0);
        mesh.transform[12] = low as f32;
        mesh
    };
    let outcome = table.ask(&desk, r#"{ "name": "Strip", "kind": "tones" }"#, &[half(0.0, 60.0), half(40.0, 100.0)])?;
    table.row("its lowest tone", value(&outcome, "lowest_tone", None), beam(4.7300, 4e-3, 0.1), "Hz", 0.05);

    println!("A mug, 80 mm wide and 90 mm deep inside");
    let mug = placed(id, turned(&[[0.0, 0.0], [43.0, 0.0], [43.0, 95.0], [40.0, 95.0], [40.0, 5.0], [0.0, 5.0]]));
    let sound = r#"{ "name": "Air", "kind": "sound" }"#;
    let outcome = table.ask(&desk, sound, &mug)?;
    table.row("the tone of its air", value(&outcome, "lowest_tone", None), 343.2 / (4.0 * (0.09 + 0.6133 * 0.04)), "Hz", 0.05);

    println!("A bottle, blown across its neck");
    let bottle = placed("pla", turned(&[[0.0, 0.0], [32.0, 0.0], [32.0, 84.0], [10.0, 84.0], [10.0, 112.0], [8.0, 112.0], [8.0, 82.0], [30.0, 82.0], [30.0, 2.0], [0.0, 2.0]]));
    let outcome = table.ask(&desk, sound, &bottle)?;
    let (neck, room) = (PI * 0.008_f64.powi(2), PI * 0.03_f64.powi(2) * 0.08);
    let long = 0.03 + 0.6133 * 0.008 + 0.85 * 0.008 * (1.0 - 1.25 * 8.0 / 30.0);
    table.row("its tone", value(&outcome, "lowest_tone", None), 343.2 / TAU * (neck / (room * long)).sqrt(), "Hz", 0.06);
    let none = desk.answer(study_from_json(sound.into())?, strip.clone());
    table.must("a strip has no air to ring", none.is_err());

    println!("A pipe of 200 mm in three parts, shut at both ends");
    let part = |name: &str, mesh: PartMesh| StudyPlacedPart { name: Some(format!("/Model/{name}")), ..placed("pla", mesh).remove(0) };
    let disc = |low: f64| turned(&[[0.0, low], [12.0, low], [12.0, low + 3.0], [0.0, low + 3.0]]);
    let pipe = vec![part("Pipe", turned(&[[10.0, 0.0], [12.0, 0.0], [12.0, 200.0], [10.0, 200.0]])), part("Floor", disc(-3.0)), part("Lid", disc(200.0))];
    let outcome = table.ask(&desk, sound, &pipe)?;
    table.row("its tone", value(&outcome, "lowest_tone", None), 343.2 / 0.4, "Hz", 0.05);
    let outcome = table.ask(&desk, r#"{ "name": "Air", "kind": "sound", "held": [{ "how": "open", "on": "Lid" }] }"#, &pipe)?;
    table.row("    with its lid taken for open", value(&outcome, "lowest_tone", None), 343.2 / 0.8, "Hz", 0.05);

    println!("A leg of 100 x 6 x 4 mm that stands on the floor");
    let leg = placed(id, block([6.0, 4.0, 100.0]));
    let study = r#"{ "name": "Leg", "kind": "buckling", "held": [{ "how": "fixed", "on": { "side": "bottom" } }],
        "loads": { "top": { "what": "push", "on": { "side": "top" }, "amount": [0, 0, -100] } },
        "mixes": { "once": { "top": 1 }, "twice": { "top": 2 }, "pulled": { "top": -1 } } }"#;
    let outcome = table.ask(&desk, study, &leg)?;
    let known = PI * PI * stiff * 6e-3 * 4e-3_f64.powi(3) / 12.0 / (4.0 * 0.01) / 100.0;
    table.row("it gives way at", value(&outcome, "buckles", Some("once")), known, "x", 0.05);
    table.row("    at half of that with twice the load", value(&outcome, "buckles", Some("twice")), known / 2.0, "x", 0.05);
    table.must("    never when it is pulled", value(&outcome, "buckles", Some("pulled")).is_nan());

    if table.failed {
        eprintln!("An answer left its band (marked with !).");
        return Ok(ExitCode::FAILURE);
    }
    Ok(ExitCode::SUCCESS)
}
