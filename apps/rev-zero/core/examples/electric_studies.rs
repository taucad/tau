//! Whole studies of charge, of current and of magnets, as the assistant writes them, on parts as the app draws them, against answers
//! that are known from formulas. Fails when one leaves its band, or when a change costs a solve that it should not.
//!
//! `cargo run --release --example electric_studies`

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

/// A ball, or the hollow in one when it is turned inside out.
fn ball(radius: f64, is_hollow: bool) -> PartMesh {
    let (rings, around) = (48u32, 96u32);
    let (mut vertices, mut indices) = (vec![], vec![]);
    for j in 0..=rings {
        for i in 0..around {
            let (up, round) = (PI * f64::from(j) / f64::from(rings), 2.0 * PI * f64::from(i) / f64::from(around));
            let out = [up.sin() * round.cos(), up.sin() * round.sin(), up.cos()];
            let facing = if is_hollow { out.map(|v| -v) } else { out };
            vertices.extend(out.map(|v| v * radius).iter().chain(&facing).flat_map(|v| (*v as f32).to_le_bytes()));
        }
    }
    for j in 0..rings {
        for i in 0..around {
            let at = |j: u32, i: u32| j * around + i % around;
            for [a, b, c] in [[at(j, i), at(j + 1, i), at(j + 1, i + 1)], [at(j, i), at(j + 1, i + 1), at(j, i + 1)]] {
                let turned = if is_hollow { [a, c, b] } else { [a, b, c] };
                turned.iter().for_each(|corner| indices.extend(corner.to_le_bytes()));
            }
        }
    }
    PartMesh { vertices, indices, edges: vec![], triangle_count: 2 * rings * around }
}

/// A shell between two balls.
fn shell(inner: f64, outer: f64) -> PartMesh {
    let (mut all, hollow) = (ball(outer, false), ball(inner, true));
    let first = (all.vertices.len() / 24) as u32;
    all.vertices.extend(hollow.vertices);
    all.indices.extend(hollow.indices.chunks_exact(4).flat_map(|i| (u32::from_le_bytes([i[0], i[1], i[2], i[3]]) + first).to_le_bytes()));
    all.triangle_count += hollow.triangle_count;
    all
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

    /// What every answer has to keep to, and what it takes for granted.
    fn sound(&mut self, outcome: &StudyOutcome, parts: usize, main: &str, began: Instant) {
        self.must("    how far off the sums can be is proved", outcome.check.off.is_some_and(|off| off < 0.01));
        self.must("    what goes in comes out", outcome.check.imbalance < 1e-4);
        self.drawn(outcome, parts, main, began);
    }

    fn drawn(&mut self, outcome: &StudyOutcome, parts: usize, main: &str, began: Instant) {
        let is_drawn = |field: &StudyField| {
            field.parts.len() == parts
                && field.parts.iter().all(|part| part.on_surface.chunks_exact(4).all(|v| f32::from_le_bytes([v[0], v[1], v[2], v[3]]).is_finite()))
                && field.parts.iter().any(|part| !part.on_surface.is_empty())
        };
        self.must("    every point of the drawing has a value", outcome.fields.iter().all(is_drawn));
        let off = outcome.findings.iter().find(|finding| finding.name == main).map(|finding| finding.off);
        let percent = |v: Option<f64>| v.map_or("unknown".into(), |v| format!("{:.4}%", 100.0 * v));
        println!(
            "      {main} is off by {} from the sums and about {} from the grid; {} steps, {:.2} s",
            percent(off.and_then(|off| off.solver)),
            percent(off.and_then(|off| off.grid)),
            outcome.check.steps,
            began.elapsed().as_secs_f64()
        );
        outcome.assumed.iter().for_each(|sentence| println!("      {sentence}"));
    }
}

fn value(outcome: &StudyOutcome, name: &str) -> f64 {
    outcome.findings.iter().find(|finding| finding.name == name).map_or(f64::NAN, |finding| finding.value)
}

fn electric(id: &str) -> Result<materials::Electric, Error> {
    Ok(materials::material(id).ok_or("a material")?.electric)
}

/// How strongly two even discs of one radius pull at each other, as a share of what they do when they touch, twice.
fn discs(apart: f64) -> f64 {
    let many = 20_000;
    let at = |i: u32| {
        let angle = PI * (f64::from(i) + 0.5) / f64::from(many);
        -angle.cos() * (apart + (apart * apart + 4.0 * (angle / 2.0).sin().powi(2)).sqrt()).ln()
    };
    (0..many).map(at).sum::<f64>() / f64::from(many)
}

/// Two magnets that face each other, both magnetised along their common axis, in newtons.
fn between_magnets(remanence: f64, radius: f64, long: f64, gap: f64) -> f64 {
    let of = |z: f64| discs(z / radius);
    PI * radius * radius * remanence * remanence / electric::MU * (of(gap) - 2.0 * of(gap + long) + of(gap + 2.0 * long))
}

/// A disc of 10 x 5 mm that stands at a height.
fn disc(low: f64) -> PartMesh {
    let outline: Vec<[f64; 2]> = (0..64).map(|i| 2.0 * PI * f64::from(i) / 64.0).map(|a| [5.0 * a.cos(), 5.0 * a.sin()]).collect();
    let caps: Vec<[usize; 3]> = (1..63).map(|i| [0, i, i + 1]).collect();
    pulled(&outline, &caps, low, low + 5.0)
}

fn main() -> Result<ExitCode, Error> {
    let mut table = Table::default();
    let epsilon = electric::EPSILON;
    let desk = StudyDesk::new(600_000_000);

    // E2. A bus bar of 5 mm that goes from 40 to 20 mm wide, 60 mm each. The corner costs 0.24983 squares (scripts/electric_known.py).
    let resists = electric("copper-c110")?.resistivity.ok_or("copper")?;
    let outline = [[0.0, 0.0], [60.0, 0.0], [120.0, 0.0], [120.0, 20.0], [60.0, 20.0], [60.0, 40.0], [0.0, 40.0]];
    let caps = [[0, 1, 4], [0, 4, 5], [0, 5, 6], [1, 2, 3], [1, 3, 4]];
    let bar = vec![placed("Bar", "copper-c110", pulled(&outline, &caps, 0.0, 5.0))];
    let known = resists / 0.005 * (60.0 / 40.0 + 60.0 / 20.0 + 0.249_83);
    let ask = |amperes: f64, limit: &str| {
        study_from_json(format!(
            r#"{{ "name": "Full load", "kind": "current",
            "held": [{{ "how": "voltage", "on": {{ "side": "right" }}, "amount": 0 }}],
            "loads": {{ "feed": {{ "what": "current", "on": {{ "side": "left" }}, "amount": {amperes} }} }},
            "expect": {{ "loss": {{ {limit} }} }}, "accuracy": 0.02 }}"#
        ))
    };
    let began = Instant::now();
    let outcome = desk.answer(ask(500.0, r#""below": 6"#)?, bar.clone())?;
    table.row("a bus bar with a step: resistance", value(&outcome, "resistance") * 1e6, known * 1e6, "uOhm", 0.01);
    table.row("    lost at 500 A", value(&outcome, "loss"), known * 250_000.0, "W", 0.01);
    table.row("    volts that it costs", value(&outcome, "drop") * 1e3, known * 500_000.0, "mV", 0.01);
    table.must("    its loss keeps below 6 W", outcome.findings.iter().any(|f| f.name == "loss" && f.limit.is_some_and(|limit| limit.met == StudyMet::Yes)));
    table.sound(&outcome, 1, "resistance", began);
    let before = desk.electric_count();
    let more = desk.answer(ask(1000.0, r#""below": 6"#)?, bar.clone())?;
    table.row("    lost at 1000 A", value(&more, "loss"), known * 1e6, "W", 0.01);
    table.must("    which costs no solve", desk.electric_count() == before && more.check.steps == 0);
    table.must("    and is too much", more.findings.iter().any(|f| f.name == "loss" && f.limit.is_some_and(|limit| limit.met == StudyMet::No)));

    // Two parts end to end, with a joint in the middle of a cube, and a plastic foot that carries nothing.
    let joined = vec![
        placed("Copper", "copper-c110", block([0.0, 30.3], [0.0, 10.0], [0.0, 10.0])),
        placed("Brass", "brass-c360", block([30.3, 50.0], [0.0, 10.0], [0.0, 10.0])),
        placed("Foot", "abs", block([0.0, 50.0], [0.0, 10.0], [-5.0, 0.0])),
    ];
    let study = study_from_json(
        r#"{ "name": "Joint", "kind": "current", "held": [
            { "how": "voltage", "on": { "side": "left" }, "amount": 0.001 },
            { "how": "voltage", "on": { "side": "right" }, "amount": 0 }], "accuracy": 0.02 }"#.into(),
    )?;
    let known = resists * 0.0303 / 1e-4 + electric("brass-c360")?.resistivity.ok_or("brass")? * 0.0197 / 1e-4;
    let began = Instant::now();
    let outcome = desk.answer(study, joined)?;
    table.row("copper and brass end to end: resistance", value(&outcome, "resistance") * 1e6, known * 1e6, "uOhm", 0.01);
    table.row("    lost at 1 mV", value(&outcome, "loss") * 1e3, 1e-3 / known, "mW", 0.01);
    table.sound(&outcome, 3, "resistance", began);

    // E1. A ball in a hollow ball, with nylon between. Both formulas are exact.
    let nylon = electric("nylon-12")?;
    let (holds, breaks) = (nylon.permittivity.ok_or("nylon")?, nylon.breakdown.ok_or("nylon")?);
    let (inner, outer) = (0.005, 0.010);
    let balls = vec![
        placed("Core", "brass-c360", ball(5.0, false)),
        placed("Nylon", "nylon-12", shell(5.0, 10.0)),
        placed("Shell", "brass-c360", shell(10.0, 12.0)),
    ];
    let ask = |volts: f64| {
        study_from_json(format!(
            r#"{{ "name": "Ball in a ball", "kind": "charge", "held": [
            {{ "how": "voltage", "on": "Core", "amount": {volts} }},
            {{ "how": "voltage", "on": "Shell", "amount": 0 }}],
            "expect": {{ "capacity": {{ "above": 2, "below": 4 }} }}, "accuracy": 0.04 }}"#
        ))
    };
    let known = 4.0 * PI * epsilon * holds * inner * outer / (outer - inner);
    let field = 1000.0 * outer / (inner * (outer - inner));
    let began = Instant::now();
    let outcome = desk.answer(ask(1000.0)?, balls.clone())?;
    table.row("a ball in a ball, nylon between: capacity", value(&outcome, "capacity"), known * 1e12, "pF", 0.03);
    // Too strong at a round surface: a known limit (docs/decisions/electricity.md).
    table.row("    the strongest field at 1000 V", value(&outcome, "field"), field / 1e3, "V/mm", 0.10);
    table.row("    a spark at so many times that", value(&outcome, "sparks_at"), breaks / field, "x", 0.10);
    table.sound(&outcome, 3, "capacity", began);
    let before = desk.electric_count();
    let more = desk.answer(ask(5000.0)?, balls)?;
    table.row("    the same at 5000 V", value(&more, "sparks_at"), breaks / field / 5.0, "x", 0.10);
    table.must("    which costs no solve", desk.electric_count() == before);
    let alone = study_from_json(r#"{ "name": "Alone", "kind": "charge", "held": [{ "how": "voltage", "amount": 9 }], "accuracy": 0.04 }"#.into())?;
    let began = Instant::now();
    let outcome = desk.answer(alone, vec![placed("Ball", "brass-c360", ball(5.0, false))])?;
    table.row("a ball alone in the world: capacity", value(&outcome, "capacity"), 4.0 * PI * epsilon * 0.005 * 1e12, "pF", 0.03);
    table.sound(&outcome, 1, "capacity", began);

    // E3. Two magnets, and a magnet by a steel plate. The formulas are for a magnet that passes other fields on just like air
    // and a plate without end; this one does so 5% better, which takes up to about 5% off the pull.
    let strong = "magnet-n42";
    let remanence = electric(strong)?.remanence.ok_or("a magnet")?;
    let point = |name: &str, on: &str, up: f64| format!(r#""{name}": {{ "what": "magnet", "on": "{on}", "amount": [0, 0, {up}] }}"#);
    let magnets = |more: &str, loads: &str| study_from_json(format!(r#"{{ "name": "Catch", "kind": "magnetism", {more} "loads": {{{loads}}}, "accuracy": 0.04 }}"#));
    let pair = || vec![placed("Lower", strong, disc(0.0)), placed("Upper", strong, disc(8.0)), placed("Lid", "aluminium-6061-t6", block([-20.0, 20.0], [-20.0, 20.0], [13.0, 14.0]))];
    let began = Instant::now();
    let both = [point("a", "Lower", 1.0), point("b", "Upper", 1.0)].join(",");
    let outcome = desk.answer(magnets("", &both)?, pair())?;
    table.row("two magnets 3 mm apart: pull", value(&outcome, "pull"), between_magnets(remanence, 0.005, 0.005, 0.003), "N", 0.08);
    table.drawn(&outcome, 3, "pull", began);
    let turned = desk.answer(magnets(r#""mixes": { "turned": { "a": 1, "b": -1 }, "one": { "a": 1 } },"#, &both)?, pair())?;
    table.row("    one turned over pushes as hard", value(&turned, "pull"), value(&outcome, "pull"), "N", 0.06);
    let catch = |made_of: &str| vec![placed("Magnet", strong, disc(0.0)), placed("Plate", made_of, block([-20.0, 20.0], [-20.0, 20.0], [7.0, 12.0]))];
    let began = Instant::now();
    let outcome = desk.answer(magnets("", &point("a", "Magnet", 1.0))?, catch("steel-s235"))?;
    table.row("a magnet 2 mm from a steel plate: pull", value(&outcome, "pull"), between_magnets(remanence, 0.005, 0.005, 0.004), "N", 0.08);
    table.drawn(&outcome, 2, "pull", began);

    // Whatever changes from one question to the next, a desk that has kept answers says the same as a new one.
    let desk = StudyDesk::new(100_000_000);
    let volts = |side: &str, volts: f64| format!(r#"{{ "how": "voltage", "on": {{ "side": "{side}" }}, "amount": {volts} }}"#);
    let feed = |name: &str, on: &str, amperes: f64| format!(r#""{name}": {{ "what": "current", "on": {on}, "amount": {amperes} }}"#);
    let current = |more: &str, held: &[String], loads: &str| format!(r#"{{ "name": "a", "kind": "current", "grid": 2, {more} "held": [{}], "loads": {{{loads}}} }}"#, held.join(","));
    let on = |name: &str, volts: f64| format!(r#"{{ "how": "voltage", "on": "{name}", "amount": {volts} }}"#);
    let charge = |more: &str, held: &[String]| format!(r#"{{ "name": "a", "kind": "charge", "grid": 2, {more} "held": [{}] }}"#, held.join(","));
    let (left, top, near) = (r#"{ "side": "left" }"#, r#"{ "side": "top" }"#, r#"{ "near": [0, 5, 5], "within": 4 }"#);
    let feeds = [feed("in", left, 10.0), feed("more", top, 5.0)].join(",");
    let mix = |times: f64| format!(r#""mixes": {{ "both": {{ "in": 1, "more": {times} }} }},"#);
    let (a, b) = ("copper-c110", "brass-c360");
    let magnet = |more: &str, way: &str| format!(r#"{{ "name": "a", "kind": "magnetism", "grid": 2, {more} "loads": {{ "m": {{ "what": "magnet", "on": "A", "amount": {way} }} }} }}"#);
    let questions = [
        (current("", &[volts("left", 1.0), volts("right", 0.0)], ""), a, b, 20.0),
        (current("", &[volts("left", 2.0), volts("right", 0.0)], ""), a, b, 20.0),
        (current("", &[volts("left", 2.0), volts("right", 0.0)], ""), a, a, 20.0),
        (current("", &[volts("left", 2.0), volts("right", 0.0)], ""), a, a, 30.0),
        (current("", &[volts("left", 2.0), volts("top", 0.0)], ""), a, a, 30.0),
        (current("", &[volts("right", 0.0)], &feed("in", left, 10.0)), a, a, 30.0),
        (current("", &[volts("right", 0.0)], &feed("in", left, 20.0)), a, a, 30.0),
        (current("", &[volts("right", 0.0)], &feed("in", near, 20.0)), a, a, 30.0),
        (current("", &[volts("right", 0.0)], &feeds), a, a, 30.0),
        (current(&mix(3.0), &[volts("right", 0.0)], &feeds), a, a, 30.0),
        (current(&mix(-1.0), &[volts("right", 0.0)], &feeds), a, a, 30.0),
        (current(r#""of": "A","#, &[volts("left", 1.0), on("B", 0.0)], ""), a, a, 30.0),
        (current(r#""of": "A", "material": "steel-s235","#, &[volts("left", 1.0), on("B", 0.0)], ""), a, a, 30.0),
        (current(r#""of": "A", "accuracy": 0.01,"#, &[volts("left", 2.0), on("B", 0.0)], ""), a, a, 30.0),
        (charge("", &[on("A", 5.0)]), a, "abs", 20.0),
        (charge("", &[on("A", 7.0)]), a, "abs", 20.0),
        (charge("", &[on("A", 7.0)]), a, "nylon-6", 20.0),
        (charge("", &[on("A", 7.0)]), a, "nylon-6", 30.0),
        (charge(r#""of": "A","#, &[on("A", 7.0)]), a, "nylon-6", 30.0),
        (charge("", &[on("B", 7.0)]), "abs", a, 30.0),
        (charge("", &[on("B", -9.0)]), "abs", a, 30.0),
        (magnet("", "[0, 0, 1]"), strong, "steel-s235", 30.0),
        (magnet("", "[0, 1, 1]"), strong, "steel-s235", 30.0),
        (magnet(r#""mixes": { "weak": { "m": 0.5 } },"#, "[0, 1, 1]"), strong, "steel-s235", 30.0),
        (magnet("", "[0, 1, 1]"), "magnet-ferrite-y30", "steel-s235", 30.0),
        (magnet("", "[0, 1, 1]"), "magnet-ferrite-y30", "steel-s235", 20.0),
    ];
    let (mut agree, mut before) = (true, vec![]);
    for (i, (text, one, other, high)) in questions.iter().enumerate() {
        let parts = || vec![placed("A", one, block([0.0, 30.0], [0.0, 10.0], [0.0, 10.0])), placed("B", other, block([30.0, 50.0], [0.0, 10.0], [0.0, *high]))];
        let ask = |desk: &StudyDesk| -> Result<Vec<f64>, Error> {
            Ok(desk.answer(study_from_json(text.clone())?, parts())?.findings.iter().map(|finding| finding.value).collect())
        };
        let (kept, new) = (ask(&desk)?, ask(&StudyDesk::new(100_000_000))?);
        let is_same = kept.len() == new.len() && kept.iter().zip(&new).all(|(kept, new)| (kept - new).abs() <= 1e-9 * new.abs());
        // Each question differs from the one before, or this would show nothing.
        if !is_same || kept == before {
            println!("      question {}: {kept:?}, and a new desk says {new:?}", i + 1);
            agree = false;
        }
        before = kept;
    }
    table.must(&format!("  {} questions one after another, each as a new desk answers it", questions.len()), agree);

    // What cannot be answered says why.
    println!("refused:");
    let refused = |table: &mut Table, json: &str, parts: Vec<StudyPlacedPart>, says: &str| {
        let answer = study_from_json(json.into()).and_then(|study| desk.answer(study, parts));
        let said = answer.err().map(|fault| fault.to_string()).unwrap_or_default();
        table.must(&format!("    {said}"), said.contains(says));
    };
    let block = |name: &str, made_of: &str, x: f64| placed(name, made_of, block([x, x + 10.0], [0.0, 10.0], [0.0, 10.0]));
    let current = r#"{ "name": "No way out", "kind": "current", "loads": { "in": { "what": "current", "on": { "side": "left" }, "amount": 1 } } }"#;
    refused(&mut table, current, vec![block("A", "copper-c110", 0.0)], "0 V");
    let both = r#"{ "name": "Through", "kind": "current", "held": [{ "how": "voltage", "on": { "side": "left" }, "amount": 1 }, { "how": "voltage", "on": { "side": "right" }, "amount": 0 }] }"#;
    refused(&mut table, both, vec![block("A", "abs", 0.0)], "conducts");
    refused(&mut table, both, vec![block("A", "copper-c110", 0.0), block("B", "copper-c110", 20.0), block("C", "copper-c110", 40.0)], "connects");
    let charge = r#"{ "name": "Short", "kind": "charge", "held": [{ "how": "voltage", "on": "A", "amount": 5 }, { "how": "voltage", "on": "B", "amount": 0 }] }"#;
    refused(&mut table, charge, vec![block("A", "copper-c110", 0.0), block("B", "copper-c110", 10.0)], "touch");
    let magnet = r#"{ "name": "Catch", "kind": "magnetism", "loads": { "a": { "what": "magnet", "on": "A", "amount": [0, 0, 1] } }, "expect": { "pull": { "above": 1 } } }"#;
    refused(&mut table, magnet, vec![block("A", "copper-c110", 0.0)], "no magnet");
    refused(&mut table, magnet, vec![block("A", strong, 0.0), block("B", "steel-s235", 10.0)], "gap");
    refused(&mut table, magnet, vec![block("A", strong, 0.0), block("B", strong, 20.0)], "north");
    let place = r#"{ "name": "A spot", "kind": "charge", "held": [{ "how": "voltage", "on": { "side": "top" }, "amount": 5 }] }"#;
    refused(&mut table, place, vec![block("A", "copper-c110", 0.0)], "whole part");

    if table.failed {
        println!("A row marked with ! is outside its band.");
        return Ok(ExitCode::FAILURE);
    }
    println!("All inside their bands.");
    Ok(ExitCode::SUCCESS)
}
