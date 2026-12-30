//! Takes a block, leaves only what carries the load, writes that as a model of bars, builds the model as the app does, and
//! asks the engine about the finished surface. Fails when a number leaves its band.
//!
//! `cargo run --release --example shaping [-- --write <folder>]`

use std::process::ExitCode;
use std::time::Instant;

use rev_zero_core::analysis::{Cpu, Fill, Grid, Held, Laid, Lighter, Load, Mesh, Physics, Problem, Stop, Values, bars, fill, lighter, solve};
use rev_zero_core::{Engine, ParameterOverride, shaping::bars_model};

type Error = Box<dyn std::error::Error>;

/// An arm of 48 x 24 x 16 mm on a wall at x = 0. A pad at its end is pushed.
const SIZE: [u32; 3] = [48, 24, 16];
const PAD: f64 = 0.046;
const PUSHES: [(u8, f64); 2] = [(1, -100.0), (2, 50.0)];
const SHARE: f64 = 0.15;

fn question(grid: Grid, filled: Fill) -> (Problem, Vec<Vec<Load>>) {
    let material = vec![Values::stiff(210e9, 0.3)];
    let mut p = Problem { grid, fill: filled, region: vec![], physics: Physics::Solid, material, held: vec![], loads: vec![], film: vec![] };
    let nodes = p.nodes();
    let at = |test: &dyn Fn([f64; 3]) -> bool| nodes.iter().copied().filter(|n| test(grid.at(*n))).collect::<Vec<u32>>();
    p.held = at(&|q| q[0] < 1e-9).into_iter().flat_map(|node| (0..3).map(move |axis| Held { node, axis, value: 0.0 })).collect();
    let end = at(&|q| q[0] > 0.048 - 1e-9 && is_pad(q[1]));
    let push = |(axis, all): (u8, f64)| end.iter().map(|node| Load { node: *node, axis, amount: all / end.len() as f64 }).collect();
    (p, PUSHES.map(push).to_vec())
}

fn is_pad(y: f64) -> bool {
    (y - 0.012).abs() < 0.003 + 1e-9
}

/// How far the loads sink times how large they are.
fn work(p: &Problem, cases: &[Vec<Load>]) -> Result<f64, Error> {
    let mut all = 0.0;
    for case in cases {
        let one = Problem { loads: case.clone(), ..p.clone() };
        let answer = solve(&one, None, 1e-6, &Cpu, &Stop::default())?;
        all += case.iter().map(|l| l.amount * answer.at(l.node).map_or(0.0, |v| v[usize::from(l.axis)])).sum::<f64>();
    }
    Ok(all)
}

/// The surface that the app would draw, in metres.
fn built(text: &str, set: &[(&str, &str)]) -> Result<Mesh, Error> {
    let engine = Engine::new(64 << 20, None);
    engine.set_entry("main.field".to_owned());
    let set = set.iter().map(|(name, literal)| ParameterOverride { name: (*name).to_owned(), literal: (*literal).to_owned() }).collect();
    let build = engine.build(text.to_owned(), set, vec![])?;
    let mut mesh = Mesh::default();
    for instance in &build.instances {
        let part = engine.take_mesh(instance.mesh_key).ok_or("a mesh is missing")?;
        let first = mesh.points.len() as u32;
        let number = |b: &[u8]| f64::from(f32::from_le_bytes([b[0], b[1], b[2], b[3]])) / 1e3;
        mesh.points.extend(part.vertices.chunks_exact(24).map(|v| [number(v), number(&v[4..]), number(&v[8..])]));
        let corners: Vec<u32> = part.indices.chunks_exact(4).map(|b| first + u32::from_le_bytes([b[0], b[1], b[2], b[3]])).collect();
        mesh.triangles.extend(corners.as_chunks::<3>().0);
    }
    Ok(mesh)
}

fn main() -> Result<ExitCode, Error> {
    let mut failed = false;
    let mut must = |what: String, holds: bool| {
        failed |= !holds;
        println!("{} {what}", if holds { ' ' } else { '!' });
    };
    let size = SIZE.map(|n| f64::from(n) * 1e-3);
    let whole = |side: f64| {
        let grid = Grid { cells: size.map(|s| (s / side).round() as u32), side, origin: [0.0; 3] };
        let cubes: Vec<u32> = (0..grid.cells.iter().product()).collect();
        (grid, Fill { full: vec![1.0; cubes.len()], cubes })
    };
    let (grid, all) = whole(1e-3);
    let (p, cases) = question(grid, all);
    let keep = p.fill.cubes.iter().map(|c| grid.cube_place(*c)).map(|c| f64::from(c[0]) * 1e-3 > PAD - 1e-9 && is_pad((f64::from(c[1]) + 0.5) * 1e-3)).collect();
    let ask = Lighter { keep, ..Lighter::to(SHARE, 1.5e-3) };
    let start = Instant::now();
    let light = lighter(&p, &cases, &ask, &Cpu, &Stop::default())?;
    println!("  where the material goes: {} rounds, {:.1} s", light.rounds, start.elapsed().as_secs_f64());
    let start = Instant::now();
    let how = Laid { apart: 8e-3, thinnest: 0.6e-3, blend: 0.4e-3, rounds: 40 };
    let laid = bars(&p, &cases, &ask, &light.stays, &how, &Cpu, &Stop::default())?;
    println!("  {} bars, {:.1} s", laid.bars.len(), start.elapsed().as_secs_f64());
    let text = bars_model("Arm", &laid, [0.0; 3], size);
    if let Some(folder) = std::env::args().skip_while(|a| a != "--write").nth(1) {
        let folder = std::path::Path::new(&folder);
        std::fs::write(folder.join("main.field"), &text)?;
    }

    let mesh = built(&text, &[])?;
    // But for the rims where a bar meets the pad, which are drawn between points of the grid.
    let mut off: Vec<f64> = mesh.points.iter().filter(|q| (0..3).all(|x| q[x] > 1e-6 && q[x] < size[x] - 1e-6)).map(|q| laid.far(*q).abs()).collect();
    off.sort_by(f64::total_cmp);
    let most = off[off.len() * 9 / 10];
    must(format!("nine tenths of the app's surface is the formula's, to {:.4} mm", most * 1e3), most < 0.02e-3);

    // The finished surface on a grid twice as fine.
    let (fine, full) = whole(0.5e-3);
    let (block, block_cases) = question(fine, full);
    let before = work(&block, &block_cases)?;
    let ask_of = |mesh: &Mesh| -> Result<(f64, f64), Error> {
        let filled = fill(mesh, &fine)?;
        let share = filled.volume(&fine) / size.iter().product::<f64>();
        let (part, cases) = question(fine, filled);
        Ok((share, work(&part, &cases)? / before))
    };
    let (share, gives) = ask_of(&mesh)?;
    must(format!("the model keeps {:.1}% of the block, and was asked for {:.1}%", 100.0 * share, 100.0 * SHARE), (share / SHARE - 1.0).abs() < 0.05);
    let least = light.least / light.before;
    // A plain bar of the same weight and proportions gives way as the square of its section.
    let plain = 1.0 / (share * share);
    must(format!("it gives way {gives:.2} times as far as the block; no shape can stay under {least:.2}, a plain bar takes {plain:.1}"), gives > least && gives < plain / 3.0);
    let thicker = ask_of(&built(&text, &[("thickness", "1.2")])?)?;
    must(format!("with the slider at 1.2 it keeps {:.1}% and gives way {:.2} times as far", 100.0 * thicker.0, thicker.1), thicker.0 > share && thicker.1 < gives);
    Ok(if failed { ExitCode::FAILURE } else { ExitCode::SUCCESS })
}
