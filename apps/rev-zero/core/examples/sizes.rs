//! What a size of a Replicad model does to how far the part gives way: how fast the surface moves is read from the
//! model, and the answer is held against two solves of the model built at two other sizes. Fails when one leaves its band.
//!
//! `cargo run --release --features replicad --example sizes`

use std::time::Instant;

use rev_zero_core::analysis::{Body, Cpu, Grid, Mesh, Part, Solved, Speeds, Stop, Touch, Values, work_rate};
use rev_zero_core::surface_moves;
use rev_zero_replicad::{Engine, Program, Slider};

type Error = Box<dyn std::error::Error>;

const MODEL: &str = include_str!("size-models/ribbed.ts");
/// What the kernel said.
fn said(error: rev_zero_replicad::Error) -> Error {
    format!("{error:?}").into()
}

/// The longest edge of a cube, in metres. A round needs about eight along its radius: at three, one of 1.5 mm was 16% off.
const SIDE: f64 = 0.0005;
/// How far to each side the model is built for the two solves, in mm.
const STEP: f64 = 0.2;

/// Held at one end of z, and pushed down along y with 100 N on the plate's upper face, which no size changes. In metres.
fn solved(mesh: &rev_zero_replicad::Mesh) -> Result<(Solved, f64), Error> {
    // The kernel's own places, to the nanometre, so that the ends are flat.
    let points: Vec<[f64; 3]> = mesh.points.iter().map(|p| p.map(|v| (v * 1e6).round() / 1e9)).collect();
    let bound = |pick: fn(f64, f64) -> f64, from: f64| points.iter().fold([from; 3], |b, p| std::array::from_fn(|x| pick(b[x], p[x])));
    let (low, high) = (bound(f64::min, f64::INFINITY), bound(f64::max, f64::NEG_INFINITY));
    let is_loaded = |t: &[[f64; 3]; 3]| t.iter().all(|p| p[1] == high[1]);
    let corners = |t: &[u32; 3]| t.map(|c| points[c as usize]);
    let area: f64 = mesh.triangles.iter().map(corners).filter(is_loaded).map(|[a, b, c]| 0.5 * ((b[0] - a[0]) * (c[2] - a[2]) - (b[2] - a[2]) * (c[0] - a[0])).abs()).sum();
    let touch = mesh.triangles.iter().map(corners).map(|t| {
        if t.iter().all(|p| p[2] == low[2]) {
            Touch::FIXED
        } else if is_loaded(&t) {
            Touch { pull: [0.0, -100.0 / area, 0.0], ..Touch::default() }
        } else {
            Touch::default()
        }
    });
    let touch = touch.collect();
    let part = Part { mesh: Mesh { points, triangles: mesh.triangles.clone() }, touch, body: Body::default(), material: Values::stiff(210e9, 0.3), swing: None, warm: None };
    let solved = Solved::new(part, &Grid::round(low, high, SIDE)?, 1e-4, &Cpu, &Stop::default())?;
    let work = solved.problem.loads.iter().map(|l| l.amount * solved.answer.at(l.node).map_or(0.0, |v| v[usize::from(l.axis)])).sum();
    Ok((solved, work))
}

fn main() -> Result<(), Error> {
    let engine = Engine::default();
    let program = Program::load("main.ts", &|name| (name == "main.ts").then(|| MODEL.to_owned())).map_err(said)?;
    let model = engine.run(&program, "{}", &|| false).map_err(said)?;
    let mesh = |model: &rev_zero_replicad::Model| engine.mesh(&[&model.parts[0].shape], 0.005, 0.1, &|| false).map_err(said);
    let drawn = mesh(&model)?;
    let surface = engine.surface(&model.parts[0], &drawn, &|| false).map_err(said)?;
    let (one, _) = solved(&drawn)?;
    let mut failed = false;
    println!("  {:<10} {:>10} {:>10}   in mJ for each mm", "size", "its rate", "two solves");
    for (name, value) in [("rib", 4.4), ("round", 4.0)] {
        let since = Instant::now();
        let values = |to: f64| format!("{{\"{name}\":{to:?}}}");
        let slider = Slider { value, ends: (0.0, 2.0 * value), values: &values };
        let moves = engine.moves(&program, &model, std::slice::from_ref(&surface), &slider, &|| false).map_err(said)?;
        let moves = surface_moves(moves.into_iter().next().ok_or("no part")?);
        let rate = |side: Result<Speeds, String>| -> Result<f64, Error> { Ok(work_rate(&one, &side?)?) };
        let (below, above) = (rate(moves.below)?, rate(moves.above)?);
        let at = |to: f64| -> Result<f64, Error> { Ok(solved(&mesh(&engine.run(&program, &values(to), &|| false).map_err(said)?)?)?.1) };
        let two = (at(value + STEP)? - at(value - STEP)?) / (2.0 * STEP);
        for (side, got) in [("below", below), ("above", above)] {
            let off = got / two - 1.0;
            let fine = off.abs() <= 0.05;
            failed |= !fine;
            println!("{} {name} {side:<6} {:>10.4} {:>10.4} {:>+6.1}% of 5% {:>6.1} s", if fine { ' ' } else { '!' }, got * 1e3, two * 1e3, 100.0 * off, since.elapsed().as_secs_f64());
        }
    }
    if failed {
        return Err("A rate left its band (marked with !).".into());
    }
    Ok(())
}
