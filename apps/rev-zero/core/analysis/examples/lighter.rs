//! The least material that still carries a load, against published answers and against every shape there is. Fails when
//! one leaves its band.
//!
//! `cargo run --release -p rev-zero-analysis --example lighter`

use std::time::Instant;

use rev_zero_analysis::{Cpu, Fill, Grid, Held, Light, Lighter, Load, Physics, Problem, Refusal, Stop, Values, lighter, solve};

/// Half of a beam on two supports, pushed down in its middle, with half of its material: the example of Andreassen and
/// others, "Efficient topology optimization in MATLAB using 88 lines of code", 2011. The numbers are what their program
/// gives (`top88(60,20,0.5,3,2.4,1)` and so on), run in a translation to Python on 2026-12-29.
const PUBLISHED: [([u32; 2], f64, f64); 2] = [([60, 20], 2.4, 216.814), ([150, 50], 6.0, 219.520)];
/// The same without a charge for shares in between: `top88(60,20,0.5,1,1,1)`.
const UNCHARGED: f64 = 164.415;

struct Table {
    failed: bool,
}

impl Table {
    fn row(&mut self, what: &str, got: f64, known: f64, unit: &str, band: f64) {
        let off = got / known - 1.0;
        let fine = off.abs() <= band;
        self.failed |= !fine;
        println!("{} {what:<62} {got:>11.5} {known:>11.5} {unit:<5} {:>+6.2}% of {:.1}%", if fine { ' ' } else { '!' }, 100.0 * off, 100.0 * band);
    }

    fn must(&mut self, what: &str, holds: bool) {
        self.failed |= !holds;
        println!("{} {what}", if holds { ' ' } else { '!' });
    }
}

fn block(cells: [u32; 3], side: f64, material: Values) -> Problem {
    let cubes: Vec<u32> = (0..cells.iter().product()).collect();
    let fill = Fill { full: vec![1.0; cubes.len()], cubes };
    let grid = Grid { cells, side, origin: [0.0; 3] };
    Problem { grid, fill, region: vec![], physics: Physics::Solid, material: vec![material], held: vec![], loads: vec![], film: vec![] }
}

fn hold(problem: &mut Problem, axis: u8, on: impl Fn([u32; 3]) -> bool) {
    let nodes = problem.nodes().into_iter().filter(|n| on(problem.grid.node_place(*n)));
    let held: Vec<_> = nodes.map(|node| Held { node, axis, value: 0.0 }).collect();
    problem.held.extend(held);
}

/// The published beam, one cube thick, with stiffness 1 and force 1.
fn beam([x, y]: [u32; 2]) -> (Problem, Vec<Load>) {
    let mut p = block([x, y, 1], 1.0, Values::stiff(1.0, 0.3));
    hold(&mut p, 0, |at| at[0] == 0);
    hold(&mut p, 1, |at| at[0] == x && at[1] == 0);
    // Only on one side, so that it may get thinner and thicker as a plate does.
    hold(&mut p, 2, |at| at[2] == 0);
    let load = (0..2).map(|z| Load { node: p.grid.node([0, y, z]), axis: 1, amount: -0.5 }).collect();
    (p, load)
}

fn show(light: &Light, start: Instant) {
    println!("    {} rounds, {} steps, {:.1} s", light.rounds, light.steps, start.elapsed().as_secs_f64());
}

fn published(table: &mut Table) -> Result<(), Refusal> {
    for (cells, radius, known) in PUBLISHED {
        let (p, load) = beam(cells);
        // Charged in full from the start, as theirs is.
        let ask = Lighter { dear: vec![3.0], settled: 0.01, rounds: 150, ..Lighter::to(0.5, radius) };
        let start = Instant::now();
        let light = lighter(&p, &[load], &ask, &Cpu, &Stop::default())?;
        table.row(&format!("a beam with half its material, {} x {} cubes", cells[0], cells[1]), light.work, known, "J", 0.02);
        show(&light, start);
    }
    let (p, load) = beam([60, 20]);
    let ask = Lighter { dear: vec![1.0], settled: 0.01, rounds: 150, ..Lighter::to(0.5, 1.0) };
    let light = lighter(&p, std::slice::from_ref(&load), &ask, &Cpu, &Stop::default())?;
    table.row("the same, shares in between allowed", light.work, UNCHARGED, "J", 0.02);
    table.row("    what no shape can beat is as good as reached", light.least, light.work, "J", 0.01);
    let half = Problem { fill: Fill { full: vec![0.5; p.fill.cubes.len()], ..p.fill.clone() }, loads: load, ..p.clone() };
    let evenly = work(&half)?;
    table.must(&format!("half as thick everywhere gives way {:.2} times as far", evenly / light.work), evenly > light.work);
    Ok(())
}

fn work(p: &Problem) -> Result<f64, Refusal> {
    let answer = solve(p, None, 1e-9, &Cpu, &Stop::default())?;
    Ok(p.loads.iter().map(|l| l.amount * answer.at(l.node).map_or(0.0, |v| v[usize::from(l.axis)])).sum())
}

/// Every single way to leave out half the cubes of a tiny part, tried one after the other.
fn every_shape(table: &mut Table) -> Result<(), Refusal> {
    let mut p = block([4, 3, 1], 1.0, Values::stiff(1.0, 0.3));
    for axis in 0..3 {
        hold(&mut p, axis, |at| at[0] == 0);
    }
    p.loads = (0..2).map(|z| Load { node: p.grid.node([4, 1, z]), axis: 1, amount: -0.5 }).collect();
    let ask = Lighter { dear: vec![1.0], settled: 1e-3, rounds: 200, ..Lighter::to(0.5, 0.0) };
    let light = lighter(&p, &[p.loads.clone()], &ask, &Cpu, &Stop::default())?;
    let (mut best, mut tried) = (f64::INFINITY, 0);
    for shape in (0u32..1 << 12).filter(|s| s.count_ones() == 6) {
        let cubes: Vec<u32> = (0..12).filter(|c| shape >> c & 1 == 1).collect();
        let one = Problem { fill: Fill { full: vec![1.0; 6], cubes }, ..p.clone() };
        let nodes = one.nodes();
        let there = |n: &u32| nodes.binary_search(n).is_ok();
        let one = Problem { held: one.held.iter().filter(|h| there(&h.node)).copied().collect(), ..one };
        if !one.loads.iter().all(|l| there(&l.node)) {
            continue;
        }
        match work(&one) {
            Ok(work) => {
                best = best.min(work);
                tried += 1;
            }
            // It does not hang together, or only by an edge, on which it swings.
            Err(Refusal::Loose(_) | Refusal::NotSettled(_)) => {}
            Err(other) => return Err(other),
        }
    }
    table.must(&format!("none of {tried} shapes of 6 cubes, best {best:.3}, beats {:.3}", light.least), tried > 50 && best >= light.least);
    Ok(())
}

/// A steel arm of 48 x 24 x 16 mm on a wall, pushed at its end down and then sideways, with a quarter of its material.
fn arm(table: &mut Table) -> Result<(), Refusal> {
    let mut p = block([48, 24, 16], 1e-3, Values::stiff(210e9, 0.3));
    for axis in 0..3 {
        hold(&mut p, axis, |at| at[0] == 0);
    }
    // The two layers of cubes at its end stay, for something to be screwed to.
    let keep: Vec<bool> = p.fill.cubes.iter().map(|c| p.grid.cube_place(*c)[0] >= 46).collect();
    let end: Vec<u32> = p.nodes().into_iter().filter(|n| p.grid.node_place(*n)[0] == 48).collect();
    let push = |axis: u8, all: f64| end.iter().map(|node| Load { node: *node, axis, amount: all / end.len() as f64 }).collect::<Vec<_>>();
    let cases = [push(1, -100.0), push(2, 50.0)];
    let ask = Lighter { keep: keep.clone(), ..Lighter::to(0.25, 1.5e-3) };
    let start = Instant::now();
    let light = lighter(&p, &cases, &ask, &Cpu, &Stop::default())?;
    let stays: f64 = light.stays.iter().sum::<f64>() / light.stays.len() as f64;
    let between = light.stays.iter().filter(|s| (0.1..0.9).contains(*s)).count() as f64 / light.stays.len() as f64;
    table.row("an arm with two loads keeps a quarter", stays, 0.25, "", 1e-3);
    show(&light, start);
    table.must("    what has to stay stays", light.stays.iter().zip(&keep).all(|(s, k)| !k || *s == 1.0));
    println!("    {:.0}% of its cubes are neither full nor empty", 100.0 * between);
    println!("    it gives way {:.2} times as far as the whole block; any shape must at least {:.2} times", light.work / light.before, light.least / light.before);
    // A plain bar half as high and half as wide weighs the same.
    let mut bar = block([48, 12, 8], 1e-3, Values::stiff(210e9, 0.3));
    for axis in 0..3 {
        hold(&mut bar, axis, |at| at[0] == 0);
    }
    let end: Vec<u32> = bar.nodes().into_iter().filter(|n| bar.grid.node_place(*n)[0] == 48).collect();
    let mut plain = 0.0;
    for (axis, all) in [(1, -100.0), (2, 50.0)] {
        bar.loads = end.iter().map(|node| Load { node: *node, axis, amount: all / end.len() as f64 }).collect();
        plain += work(&bar)?;
    }
    table.must(&format!("    a plain bar of the same weight gives way {:.2} times as far as it", plain / light.work), plain > 3.0 * light.work);
    table.must("    and no less than any shape must", light.work >= light.least);
    Ok(())
}

fn refused(table: &mut Table) {
    let (p, load) = beam([6, 2]);
    let ask = |p: &Problem, cases: &[Vec<Load>], ask: &Lighter| lighter(p, cases, ask, &Cpu, &Stop::default()).err();
    let usual = Lighter::to(0.5, 1.0);
    table.must("a part without a load is refused", matches!(ask(&p, &[], &usual), Some(Refusal::Unusable(_))));
    let all = Lighter { keep: vec![true; 12], ..usual.clone() };
    table.must("so is one that has to keep more than it may", matches!(ask(&p, std::slice::from_ref(&load), &all), Some(Refusal::Unusable(_))));
    let stop = Stop::default();
    stop.now();
    table.must("a search that is told to stop gives nothing", lighter(&p, &[load], &usual, &Cpu, &stop).err() == Some(Refusal::Stopped));
}

fn main() -> Result<(), Refusal> {
    let mut table = Table { failed: false };
    println!("  {:<62} {:>11} {:>11}", "what", "measured", "known");
    published(&mut table)?;
    every_shape(&mut table)?;
    arm(&mut table)?;
    refused(&mut table);
    if table.failed {
        eprintln!("An answer left its band (marked with !).");
        std::process::exit(1);
    }
    Ok(())
}
