//! Whole studies of balance, floating and printing, as the assistant writes them, on parts as the app draws them, against
//! formulas. Fails when one leaves its band.
//!
//! `cargo run --release --example making_studies`

use std::process::ExitCode;
use std::time::Instant;

use rev_zero_core::*;

type Error = Box<dyn std::error::Error>;

/// A box in millimetres, and a hollow in it that is open above.
fn block(low: [f64; 3], high: [f64; 3], hollow: Option<([f64; 3], [f64; 3])>) -> PartMesh {
    let (mut vertices, mut indices, mut count) = (vec![], vec![], 0u32);
    let mut add = |corners: [[f64; 3]; 4], facing: [f64; 3]| {
        for corner in [0, 1, 2, 0, 2, 3].map(|i| corners[i]) {
            vertices.extend(corner.iter().chain(&facing).flat_map(|v| (*v as f32).to_le_bytes()));
            indices.extend(count.to_le_bytes());
            count += 1;
        }
    };
    let mut boxed = |low: [f64; 3], high: [f64; 3], inside: bool, open: bool| {
        for x in 0..3 {
            for far in [false, true] {
                if open && x == 2 && far {
                    continue;
                }
                let at = |u: bool, v: bool| {
                    let mut p = [0.0; 3];
                    p[x] = if far { high[x] } else { low[x] };
                    p[(x + 1) % 3] = if u { high[(x + 1) % 3] } else { low[(x + 1) % 3] };
                    p[(x + 2) % 3] = if v { high[(x + 2) % 3] } else { low[(x + 2) % 3] };
                    p
                };
                let mut corners = [at(false, false), at(true, false), at(true, true), at(false, true)];
                if far == inside {
                    corners.reverse();
                }
                let mut facing = [0.0; 3];
                facing[x] = if far == inside { -1.0 } else { 1.0 };
                add(corners, facing);
            }
        }
    };
    boxed(low, high, false, hollow.is_some());
    if let Some((from, to)) = hollow {
        boxed(from, to, true, true);
        // The rim.
        for (a, b) in [([low[0], low[1]], [high[0], from[1]]), ([low[0], to[1]], [high[0], high[1]]), ([low[0], from[1]], [from[0], to[1]]), ([to[0], from[1]], [high[0], to[1]])] {
            let z = high[2];
            add([[a[0], a[1], z], [b[0], a[1], z], [b[0], b[1], z], [a[0], b[1], z]], [0.0, 0.0, 1.0]);
        }
    }
    PartMesh { vertices, indices, edges: vec![], triangle_count: count / 3 }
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
        println!("{} {what:<70} {got:>11.4} {known:>11.4} {unit:<4} {:>+6.2}% of {:.1}%", if is_fine { ' ' } else { '!' }, 100.0 * off, 100.0 * band);
    }

    fn must(&mut self, what: &str, holds: bool) {
        self.failed |= !holds;
        println!("{} {what}", if holds { ' ' } else { '!' });
    }
}

fn find<'a>(outcome: &'a StudyOutcome, name: &str) -> Result<&'a StudyFinding, Error> {
    Ok(outcome.findings.iter().find(|finding| finding.name == name).ok_or(format!("nothing is said of {name}"))?)
}

fn met(outcome: &StudyOutcome, name: &str) -> Result<Option<StudyMet>, Error> {
    Ok(find(outcome, name)?.limit.map(|limit| limit.met))
}

fn density(id: &str) -> Result<f64, Error> {
    Ok(materials::material(id).ok_or("a material")?.density)
}

fn ask(text: &str, parts: &[StudyPlacedPart]) -> Result<StudyOutcome, Error> {
    let began = Instant::now();
    let outcome = StudyDesk::new(600_000_000).answer(study_from_json(text.into())?, parts.to_vec())?;
    println!("\n  {text}\n  {:.2} s, {} steps", began.elapsed().as_secs_f64(), outcome.check.steps);
    outcome.assumed.iter().for_each(|sentence| println!("      {sentence}"));
    Ok(outcome)
}

fn standing(table: &mut Table) -> Result<(), Error> {
    // A lamp: a heavy foot and an arm that reaches out.
    let foot = placed("Foot", "steel-s235", block([-50.0, -50.0, 0.0], [50.0, 50.0, 20.0], None));
    let shade = placed("Shade", "aluminium-6061-t6", block([100.0, -20.0, 300.0], [140.0, 20.0, 340.0], None));
    let (a, b) = (density("steel-s235")? * 2e-4, density("aluminium-6061-t6")? * 6.4e-5);
    let (out, up) = (120.0 * b / (a + b), (10.0 * a + 320.0 * b) / (a + b));
    let tips = ((50.0 - out) / up).atan().to_degrees();
    let outcome = ask(r#"{ "name": "Lamp", "kind": "balance", "expect": { "tips_at": { "above": 10 }, "mass": { "below": 1000 } } }"#, &[foot.clone(), shade.clone()])?;
    table.row("a lamp falls over at", find(&outcome, "tips_at")?.value, tips, "°", 1e-4);
    table.row("    and weighs", find(&outcome, "mass")?.value, (a + b) * 1e3, "g", 1e-4);
    table.must("    10° is kept, and 1 kg is not", met(&outcome, "tips_at")? == Some(StudyMet::Yes) && met(&outcome, "mass")? == Some(StudyMet::No));
    table.must("    it falls towards its shade", find(&outcome, "tips_at")?.at.is_some_and(|at| (at.x - 50.0).abs() < 1e-3 && at.y.abs() < 1e-3));
    // The same foot, drawn as two pieces that reach into each other.
    let pieces = [([-50.0, 20.0], "Left"), ([-20.0, 50.0], "Right")].map(|([from, to], name)| placed(name, "steel-s235", block([from, -50.0, 0.0], [to, 50.0, 20.0], None)));
    let outcome = ask(r#"{ "name": "Lamp", "kind": "balance" }"#, &[pieces.to_vec(), vec![shade]].concat())?;
    table.row("    its foot drawn as two pieces that overlap", find(&outcome, "tips_at")?.value, tips, "°", 0.01);
    Ok(())
}

fn floating(table: &mut Table) -> Result<(), Error> {
    let water = materials::fluid("water-20").ok_or("water")?.density;
    let floats = r#"{ "name": "Afloat", "kind": "balance", "held": [{ "how": "floats" }], "expect": { "carries": { "above": 1 }, "comes_back": { "above": 20 }, "draught": { "below": 45 } } }"#;
    let oak = density("oak")?;
    let outcome = ask(floats, &[placed("Plank", "oak", block([-100.0, -50.0, 0.0], [100.0, 50.0, 40.0], None))])?;
    table.row("a plank carries its own weight", find(&outcome, "carries")?.value, water / oak, "×", 0.001);
    table.row("    and lies deep", find(&outcome, "draught")?.value, 40.0 * oak / water, "mm", 0.001);
    table.row("    and comes back until it stands on its edge", find(&outcome, "comes_back")?.value, 90.0, "°", 0.01);
    table.must("    level", find(&outcome, "leans")?.value == 0.0);

    // A steel boat of 200 x 100 x 50 mm with walls of 1 mm, open above.
    let boat = |thick: f64| placed("Boat", "steel-s235", block([-100.0, -50.0, 0.0], [100.0, 50.0, 50.0], Some(([thick - 100.0, thick - 50.0, thick], [100.0 - thick, 50.0 - thick, 50.0]))));
    let steel = density("steel-s235")? * (0.2 * 0.1 * 0.05 - 0.198 * 0.098 * 0.049);
    let outcome = ask(floats, &[boat(1.0)])?;
    let deep = steel / water / 0.02 * 1e3;
    table.row("a steel boat lies deep", find(&outcome, "draught")?.value, deep, "mm", 0.01);
    table.row("    and carries its own weight", find(&outcome, "carries")?.value, 50.0 / deep, "×", 0.07);
    // Over its bow it fills sooner than over its side. Its floor is partly out of the water by then: what is under it is a
    // triangle, as high as the bow.
    let floods = (0.05 * 0.05 / (2.0 * steel / water / 0.1)).atan().to_degrees();
    table.row("    and comes back until water runs in", find(&outcome, "comes_back")?.value, floods, "°", 0.1);
    let outcome = ask(floats, &[boat(8.0)])?;
    table.must("one with walls of 8 mm sinks, and keeps no limit", find(&outcome, "carries")?.value < 1.0 && ["carries", "comes_back"].iter().all(|name| met(&outcome, name).ok().flatten() == Some(StudyMet::No)));
    // A block of wood with lead on one side of it.
    let parts = [placed("Float", "oak", block([-100.0, -50.0, 0.0], [100.0, 50.0, 40.0], None)), placed("Lead", "lead", block([-100.0, 50.0, 0.0], [100.0, 51.0, 40.0], None))];
    let outcome = ask(floats, &parts)?;
    table.must("a plank with lead on one side leans", find(&outcome, "leans")?.value > 5.0);
    Ok(())
}

fn printing(table: &mut Table) -> Result<(), Error> {
    let pla = materials::material("pla").ok_or("pla")?;
    let shrinks = pla.heat.expansion.ok_or("how it shrinks")? * (pla.heat.sets_at.ok_or("where it sets")? - 20.0);
    // Layers of 0.2 mm, each pulling at half the height of what is under it, from where it comes off to its top.
    let rise = |[long, wide, high]: [f64; 3], off: f64| {
        let layers = |high: f64| (high / 0.2).round() as u32;
        let bend: f64 = (layers(off)..layers(high)).map(f64::from).map(|n| 6.0 * shrinks * n / (0.2 * (n + 1.0).powi(3))).sum();
        bend * (long * long + wide * wide) / 8.0
    };
    for (size, material) in [([80.0, 20.0, 5.0], "pla"), ([60.0, 60.0, 8.0], "pla")] {
        let part = [placed("Plate", material, block([0.0; 3], size, None))];
        let outcome = ask(r#"{ "name": "Print", "kind": "printing", "expect": { "warp": { "below": 0.1 } } }"#, &part)?;
        let warp = find(&outcome, "warp")?;
        let range = warp.range.ok_or("one number, without when it comes off")?;
        println!("      {:.3} to {:.3} mm, {:.1}% from the grid", range.lowest, range.highest, 100.0 * warp.off.grid.unwrap_or(f64::NAN));
        table.row(&format!("a plate of {} x {} x {} mm, off the bed at 2 mm, warps", size[0], size[1], size[2]), range.highest, rise(size, 2.0), "mm", 0.2);
        table.must("    far less when it stays on the bed", range.lowest < 0.2 * range.highest);
        table.must("    0.1 mm is not promised", warp.limit.is_some_and(|limit| limit.met != StudyMet::Yes));
        let is_drawn = |field: &StudyField| field.parts.iter().all(|part| {
            let values = |bytes: &[u8]| bytes.chunks_exact(4).all(|v| f32::from_le_bytes([v[0], v[1], v[2], v[3]]).is_finite());
            values(&part.on_surface) && part.moves.as_ref().is_some_and(|moves| moves.len() == 3 * part.on_surface.len() && values(moves))
        });
        table.must("    both are drawn, and every point moves", outcome.fields.len() == 2 && outcome.fields.iter().all(is_drawn));
        let said = ask(r#"{ "name": "Print", "kind": "printing", "held": [{ "how": "sticks", "amount": 3 }] }"#, &part)?;
        let warp = find(&said, "warp")?;
        table.row("    off the bed at 3 mm", warp.value, rise(size, 3.0), "mm", 0.2);
        table.must("    one answer when somebody says when", warp.range.is_none() && said.fields.len() == 1);
    }
    let wood = StudyDesk::new(600_000_000).answer(study_from_json(r#"{ "name": "Print", "kind": "printing" }"#.into())?, vec![placed("Plate", "oak", block([0.0; 3], [40.0, 8.0, 4.0], None))]);
    table.must("oak is not printed", wood.is_err());
    Ok(())
}

fn main() -> Result<ExitCode, Error> {
    let mut table = Table::default();
    standing(&mut table)?;
    floating(&mut table)?;
    printing(&mut table)?;
    if table.failed {
        eprintln!("An answer left its band (marked with !).");
    }
    Ok(if table.failed { ExitCode::FAILURE } else { ExitCode::SUCCESS })
}
