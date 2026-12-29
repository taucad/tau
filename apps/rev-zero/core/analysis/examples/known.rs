//! Answers that are known from formulas, worked out from surfaces of triangles as a real part's are. Fails when one
//! leaves its band.
//!
//! `cargo run --release -p rev-zero-analysis --example known`

use std::{
    alloc::{GlobalAlloc, Layout, System},
    f64::consts::PI,
    sync::atomic::{AtomicUsize, Ordering},
    time::Instant,
};

use rev_zero_analysis::{Answer, Case, Cpu, Film, Fill, Grid, Held, Load, Mesh, Physics, Prepared, Problem, Refusal, Runner, Stop, Values, Warmth, fill, grows, inside, join, solve, spread, warmth, within};

/// Counts what is in use, and the most that ever was.
struct Counted;

static NOW: AtomicUsize = AtomicUsize::new(0);
static MOST: AtomicUsize = AtomicUsize::new(0);

// SAFETY: hands everything on to the system's own allocator, and only adds up the sizes.
#[allow(unsafe_code)]
unsafe impl GlobalAlloc for Counted {
    unsafe fn alloc(&self, layout: Layout) -> *mut u8 {
        MOST.fetch_max(NOW.fetch_add(layout.size(), Ordering::Relaxed) + layout.size(), Ordering::Relaxed);
        unsafe { System.alloc(layout) }
    }

    unsafe fn dealloc(&self, block: *mut u8, layout: Layout) {
        NOW.fetch_sub(layout.size(), Ordering::Relaxed);
        unsafe { System.dealloc(block, layout) }
    }
}

#[global_allocator]
static MEMORY: Counted = Counted;

const STEEL: (f64, f64) = (210e9, 0.3);
/// By how much a hole a fifth as wide as its plate raises the stress (Howland, 1930; lane N13 checks the source).
const HOLE: f64 = 157.0 / 50.0;

/// A flat outline pulled up along z, with holes: every ring runs with the solid on its left.
fn block(rings: &[Vec<[f64; 2]>], caps: &[[usize; 3]], height: f64) -> Mesh {
    let flat: Vec<[f64; 2]> = rings.concat();
    let n = flat.len() as u32;
    let points = [0.0, height].iter().flat_map(|z| flat.iter().map(move |p| [p[0], p[1], *z])).collect();
    let mut triangles = vec![];
    let mut first = 0;
    for ring in rings {
        let len = ring.len() as u32;
        for i in 0..len {
            let (a, b) = (first + i, first + (i + 1) % len);
            triangles.extend([[a, b, b + n], [a, b + n, a + n]]);
        }
        first += len;
    }
    for cap in caps {
        let [a, b, c] = cap.map(|i| i as u32);
        triangles.extend([[a, c, b], [a + n, b + n, c + n]]);
    }
    Mesh { points, triangles }
}

fn bar(x: f64, y: f64, z: f64) -> Mesh {
    block(&[vec![[0.0, 0.0], [x, 0.0], [x, y], [0.0, y]]], &[[0, 1, 2], [0, 2, 3]], z)
}

/// Between an outer ring and an inner one with as many points, which starts at the same angle.
fn ring(outer: Vec<[f64; 2]>, inner: Vec<[f64; 2]>, height: f64) -> Mesh {
    let n = outer.len();
    let caps: Vec<_> = (0..n).flat_map(|i| [[i, (i + 1) % n, 2 * n - 1 - (i + 1) % n], [i, 2 * n - 1 - (i + 1) % n, 2 * n - 1 - i]]).collect();
    block(&[outer, inner.into_iter().rev().collect()], &caps, height)
}

fn circle(middle: [f64; 2], radius: f64, many: usize) -> Vec<[f64; 2]> {
    (0..many).map(|i| 2.0 * PI * i as f64 / many as f64).map(|a| [middle[0] + radius * a.cos(), middle[1] + radius * a.sin()]).collect()
}

/// Triangles whose every corner is on some face.
fn on(mesh: &Mesh, face: impl Fn([f64; 3]) -> bool) -> Vec<u32> {
    let all = |t: &[u32; 3]| t.iter().all(|c| face(mesh.points[*c as usize]));
    mesh.triangles.iter().enumerate().filter(|(_, t)| all(t)).map(|(i, _)| i as u32).collect()
}

fn grid(mesh: &Mesh, side: f64) -> Result<Grid, Refusal> {
    let bound = |pick: fn(f64, f64) -> f64, from: f64| mesh.points.iter().fold([from; 3], |b, p| std::array::from_fn(|x| pick(b[x], p[x])));
    Grid::round(bound(f64::min, f64::INFINITY), bound(f64::max, f64::NEG_INFINITY), side)
}

fn blank(grid: Grid, fill: Fill, physics: Physics, material: Values) -> Problem {
    Problem { grid, fill, region: vec![], physics, material: vec![material], held: vec![], loads: vec![], film: vec![] }
}

/// Holds all three values of the nodes on a face.
fn clamp(problem: &Problem, face: impl Fn([f64; 3]) -> bool) -> Vec<Held> {
    let nodes = problem.nodes().into_iter().filter(|n| face(problem.grid.at(*n)));
    nodes.flat_map(|node| (0..3).map(move |axis| Held { node, axis, value: 0.0 })).collect()
}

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

/// A steel bar of 100 x 10 x 10 mm, held at one end, with 100 N down at the other.
fn bending(table: &mut Table, thick: u32) -> Result<(), Refusal> {
    let mesh = bar(0.1, 0.01, 0.01);
    let grid = grid(&mesh, 0.01 / f64::from(thick))?;
    let mut p = blank(grid, fill(&mesh, &grid)?, Physics::Solid, Values::stiff(STEEL.0, STEEL.1));
    p.held = clamp(&p, |at| at[0] < 1e-9);
    let end = spread(&mesh, &on(&mesh, |p| p[0] > 0.0999), &grid, &p.fill)?;
    p.loads = end.iter().map(|s| Load { node: s.node, axis: 2, amount: -100.0 * s.area / 1e-4 }).collect();
    let start = Instant::now();
    let answer = solve(&p, None, 1e-6, &Cpu, &Stop::default())?;
    let time = start.elapsed().as_secs_f64();
    let sinks = end.iter().map(|s| -answer.at(s.node).map_or(0.0, |v| v[2]) * s.area / 1e-4).sum::<f64>();
    let (inertia, shear) = (0.01f64.powi(4) / 12.0, STEEL.0 / 2.6);
    let known = 100.0 * 1e-3 / (3.0 * STEEL.0 * inertia) + 100.0 * 0.1 / (5.0 / 6.0 * shear * 1e-4);
    table.row(&format!("a bar bends, {thick} cubes thick, {} steps, {time:.2} s", answer.steps), sinks * 1e3, known * 1e3, "mm", 0.02);
    Ok(())
}

/// The same bar lying askew to the grid, so that every cube on its surface is cut.
fn askew(table: &mut Table, side: f64) -> Result<(), Refusal> {
    let (sin, cos) = 0.35f64.sin_cos();
    let turn = |p: [f64; 3]| [cos * p[0] - sin * p[2], p[1], sin * p[0] + cos * p[2]];
    let back = |p: [f64; 3]| [cos * p[0] + sin * p[2], p[1], -sin * p[0] + cos * p[2]];
    let mut mesh = bar(0.1, 0.01, 0.01);
    let ends = on(&mesh, |p| p[0] > 0.0999);
    mesh.points.iter_mut().for_each(|p| *p = turn(*p));
    let grid = grid(&mesh, side)?;
    let mut p = blank(grid, fill(&mesh, &grid)?, Physics::Solid, Values::stiff(STEEL.0, STEEL.1));
    table.row("    its volume", p.fill.volume(&grid) * 1e6, 10.0, "cm3", 0.005);
    p.held = clamp(&p, |at| back(at)[0] < side / 2.0);
    let end = spread(&mesh, &ends, &grid, &p.fill)?;
    table.row("    the area of its end", end.iter().map(|s| s.area).sum::<f64>() * 1e4, 1.0, "cm2", 1e-9);
    let down = turn([0.0, 0.0, -100.0]);
    p.loads = end.iter().flat_map(|s| (0..3).map(move |x| Load { node: s.node, axis: x as u8, amount: down[x] * s.area / 1e-4 })).collect();
    let answer = solve(&p, None, 1e-6, &Cpu, &Stop::default())?;
    let work: f64 = p.loads.iter().map(|l| l.amount * answer.at(l.node).map_or(0.0, |v| v[usize::from(l.axis)])).sum();
    table.row(&format!("the bar askew, cubes of {} mm, {} steps", side * 1e3, answer.steps), work / 100.0 * 1e3, 0.19202, "mm", 0.10);
    Ok(())
}

/// A steel plate of 120 x 60 x 3 mm with a hole of 12 mm, pulled with 100 MPa.
fn hole(table: &mut Table, side: f64, bands: [f64; 2]) -> Result<(), Refusal> {
    let around = 256;
    // The outer edge, with a point at the angle of each point of the hole.
    let outer = (0..around).map(|i| 2.0 * PI * i as f64 / around as f64).map(|a| {
        let (x, y) = (a.cos(), a.sin());
        let far = (0.06 / x.abs()).min(0.03 / y.abs());
        [0.06 + far * x, 0.03 + far * y]
    });
    let mut outer: Vec<_> = outer.collect();
    for corner in [[0.0, 0.0], [0.12, 0.0], [0.12, 0.06], [0.0, 0.06]] {
        let far = |p: &[f64; 2]| (p[0] - corner[0]).hypot(p[1] - corner[1]);
        if let Some(p) = outer.iter_mut().min_by(|a, b| far(a).total_cmp(&far(b))) {
            *p = corner;
        }
    }
    let mesh = ring(outer, circle([0.06, 0.03], 0.006, around), 0.003);
    let grid = grid(&mesh, side)?;
    let mut p = blank(grid, fill(&mesh, &grid)?, Physics::Solid, Values::stiff(STEEL.0, STEEL.1));
    let start = Instant::now();
    for (x, pull) in [(0.0, -1e8), (0.12, 1e8)] {
        let end = spread(&mesh, &on(&mesh, |p| (p[0] - x).abs() < 1e-9), &grid, &p.fill)?;
        p.loads.extend(end.iter().map(|s| Load { node: s.node, axis: 0, amount: pull * s.area }));
    }
    let last = grid.cells;
    let hold = |at: [u32; 3], axes: &[u8]| axes.iter().map(|axis| Held { node: grid.node(at), axis: *axis, value: 0.0 }).collect::<Vec<_>>();
    p.held = [hold([0; 3], &[0, 1, 2]), hold([last[0], 0, 0], &[1, 2]), hold([0, last[1], 0], &[2])].concat();
    let answer = solve(&p, None, 1e-6, &Cpu, &Stop::default())?;
    let time = start.elapsed().as_secs_f64();
    let stress = inside(&p, &answer, None)?;
    // Up to the edge of the hole, in the middle of the plate's length and thickness.
    let row: Vec<f64> = (0..last[1] / 2)
        .filter_map(|j| p.fill.cubes.binary_search(&grid.cube([last[0] / 2, j, last[2] / 2])).ok())
        .filter(|i| p.fill.full[*i] > 0.99)
        .map(|i| stress[i][0] / 1e8)
        .collect();
    let [.., c, b, a] = row[..] else { return Err(Refusal::Empty) };
    table.row(&format!("stress by a hole, cubes of {} mm, {} steps, {time:.2} s", side * 1e3, answer.steps), a, HOLE, "times", bands[0]);
    // The edge is where the cubes end, give or take half a one: a curve through three of them goes on to it.
    let first_cut = 0.024 / side - row.len() as f64;
    let t = first_cut + 0.5;
    let edge = a * (t + 1.0) * (t + 2.0) / 2.0 - b * t * (t + 2.0) + c * t * (t + 1.0) / 2.0;
    table.row("    carried on to its edge", edge, HOLE, "times", bands[1]);
    Ok(())
}

/// A pipe from 10 to 20 mm that conducts 1 W/(m K), with water at 100 K inside and air at 0 outside. Each takes or
/// gives 200 W/(m² K), so that the wall and the two films count alike.
fn pipe(table: &mut Table, side: f64) -> Result<(), Refusal> {
    let (around, long) = (256, 2.0 * side);
    let mesh = ring(circle([0.0; 2], 0.02, around), circle([0.0; 2], 0.01, around), long);
    let grid = grid(&mesh, side)?;
    let mut p = blank(grid, fill(&mesh, &grid)?, Physics::Flux, Values::conducting(1.0));
    for (radius, toward) in [(0.01, 100.0), (0.02, 0.0)] {
        // Not the two ends, whose triangles reach from one radius to the other.
        let wall = on(&mesh, |p| (p[0].hypot(p[1]) - radius).abs() < 1e-6);
        p.film.extend(spread(&mesh, &wall, &grid, &p.fill)?.iter().map(|s| Film { node: s.node, axis: 0, pull: 200.0 * s.area, toward }));
    }
    let answer = solve(&p, None, 1e-7, &Cpu, &Stop::default())?;
    let given = p.film.iter().filter(|f| f.toward > 0.0).map(|f| f.pull * (f.toward - answer.at(f.node).map_or(0.0, |v| v[0]))).sum::<f64>();
    let resists = 2f64.ln() / (2.0 * PI) + 1.0 / (200.0 * 2.0 * PI * 0.01) + 1.0 / (200.0 * 2.0 * PI * 0.02);
    table.row(&format!("heat through a pipe, cubes of {} mm, {} steps", side * 1e3, answer.steps), given / long, 100.0 / resists, "W/m", 0.01);
    Ok(())
}

/// An aluminium fin of 2 x 40 x 30 mm on a wall 1 K warmer than the air, which takes 50 W/(m² K).
fn fin(table: &mut Table) -> Result<(), Refusal> {
    let mesh = bar(0.04, 0.03, 0.002);
    let grid = grid(&mesh, 0.0005)?;
    let mut p = blank(grid, fill(&mesh, &grid)?, Physics::Flux, Values::conducting(167.0));
    p.held = p.nodes().into_iter().filter(|n| grid.at(*n)[0] < 1e-9).map(|node| Held { node, axis: 0, value: 1.0 }).collect();
    let sides = on(&mesh, |p| p[2] < 1e-9).into_iter().chain(on(&mesh, |p| p[2] > 0.0019)).collect::<Vec<_>>();
    p.film = spread(&mesh, &sides, &grid, &p.fill)?.iter().map(|s| Film { node: s.node, axis: 0, pull: 50.0 * s.area, toward: 0.0 }).collect();
    let answer = solve(&p, None, 1e-7, &Cpu, &Stop::default())?;
    let given = p.film.iter().map(|f| f.pull * answer.at(f.node).map_or(0.0, |v| v[0])).sum::<f64>();
    let m = (2.0 * 50.0 / (167.0 * 0.002f64)).sqrt();
    table.row(&format!("a cooling fin, {} steps", answer.steps), given, 167.0 * 0.03 * 0.002 * m * (m * 0.04).tanh(), "W/K", 0.01);
    // What the wall puts in is what the air takes out.
    let (prepared, _) = Prepared::new(&p)?;
    let acting = prepared.acting(&answer.field);
    let put_in: f64 = acting.iter().zip(prepared.held()).filter(|(_, h)| **h).map(|(a, _)| a).sum();
    table.row("    what the wall puts in", put_in, given, "W/K", 1e-5);
    Ok(())
}

/// Aluminium, warmed: held at both ends it cannot grow, and warmer on one side it bends.
fn warmed(table: &mut Table) -> Result<(), Refusal> {
    let (young, poisson, growth) = (68.9e9, 0.33, 23.6e-6);
    let mesh = bar(0.04, 0.008, 0.002);
    let grid = grid(&mesh, 0.002)?;
    let mut p = blank(grid, fill(&mesh, &grid)?, Physics::Solid, Values::stiff(young, poisson));
    let nodes = p.nodes();
    let slides = |axis: u8, on: fn([f64; 3]) -> bool| nodes.iter().filter(move |n| on(grid.at(**n))).map(move |n| Held { node: *n, axis, value: 0.0 });
    p.held = slides(0, |p| p[0] < 1e-9 || p[0] > 0.0399).chain(slides(1, |p| p[1] < 1e-9)).chain(slides(2, |p| p[2] < 1e-9)).collect();
    let even = Warmth::even(&p, 50.0, vec![grows(growth)]);
    p.loads = warmth(&p, &even)?;
    let answer = solve(&p, None, 1e-9, &Cpu, &Stop::default())?;
    let stress = inside(&p, &answer, Some(&even))?;
    let mean = -stress.iter().map(|s| s[0]).sum::<f64>() / stress.len() as f64;
    table.row("a held bar, 50 K warmer, is pressed", mean / 1e6, young * growth * 50.0 / 1e6, "MPa", 1e-5);

    // One cube thick, and held only as far as it takes to stay in place, so nothing presses on it: 50 K from its lower to its upper side.
    let mut across = even.clone();
    across.above.field = nodes.iter().map(|n| 50.0 * (grid.at(*n)[2] / 0.002 - 0.5)).collect();
    p.held = slides(0, |p| p[0] < 1e-9).chain(slides(1, |p| p[1] < 1e-9 && p[0] < 1e-9)).chain(slides(2, |p| p.iter().all(|v| *v < 1e-9))).collect();
    p.loads = warmth(&p, &across)?;
    let answer = solve(&p, None, 1e-9, &Cpu, &Stop::default())?;
    let tip = -answer.at(grid.node([20, 0, 0])).map_or(0.0, |v| v[2]);
    table.row("a strip one cube thick, 50 K from side to side, bends", tip * 1e3, growth * 50.0 / 0.002 * 0.04 * 0.04 / 2.0 * 1e3, "mm", 1e-5);
    Ok(())
}

/// Two walls against each other, the second a tenth as good at conducting. They meet inside a cube.
fn layers(table: &mut Table) -> Result<(), Refusal> {
    let (near, mut far) = (bar(0.0104, 0.004, 0.004), bar(0.0096, 0.004, 0.004));
    far.points.iter_mut().for_each(|p| p[0] += 0.0104);
    let grid = Grid::round([0.0; 3], [0.02, 0.004, 0.004], 0.001)?;
    let (both, region) = join(&[fill(&near, &grid)?, fill(&far, &grid)?])?;
    table.must("two parts side by side fill each cube once", both.full.iter().all(|f| (f - 1.0).abs() < 1e-6));
    let mut p = blank(grid, both, Physics::Flux, Values::conducting(10.0));
    (p.region, p.material) = (region, vec![Values::conducting(10.0), Values::conducting(1.0)]);
    let end = |n: &u32| (grid.at(*n)[0] / 0.02).round() * 100.0;
    p.held = p.nodes().iter().filter(|n| grid.at(**n)[0] < 1e-9 || grid.at(**n)[0] > 0.01999).map(|n| Held { node: *n, axis: 0, value: end(n) }).collect();
    let answer = solve(&p, None, 1e-9, &Cpu, &Stop::default())?;
    let flows = -inside(&p, &answer, None)?[0][0];
    table.row("heat through two walls that meet inside a cube", flows, 100.0 / (0.0104 / 10.0 + 0.0096 / 1.0), "W/m2", 0.05);

    // Each end held at 1 is a case of its own, and the two add up to any mix of temperatures.
    let (prepared, plan) = Prepared::new(&p)?;
    let mut runner = Cpu.ready(plan)?;
    let mut one = |far: bool| {
        let given = prepared.nodes().iter().map(|n| if (grid.at(*n)[0] > 0.01) == far { 1.0 } else { 0.0 }).collect::<Vec<_>>();
        prepared.begin_case(Case { acts: vec![0.0; given.len()], given }, None, 1e-9, &Stop::default())?.run(runner.as_mut())
    };
    let (near, far) = (one(false)?, one(true)?);
    let added = near.field.iter().zip(&far.field).map(|(n, f)| 0.0 * n + 100.0 * f);
    table.must("two cases add up to the answer for both", added.zip(&answer.field).all(|(a, b)| (a - b).abs() < 1e-6));
    table.must("both ends at 1 leave every place at 1", near.field.iter().zip(&far.field).all(|(n, f)| (n + f - 1.0).abs() < 1e-7));
    Ok(())
}

/// A wall bracket of aluminium, 60 x 40 x 60 mm and 6 mm thick, with 300 N on its shelf.
fn bracket(table: &mut Table) -> Result<(), Refusal> {
    let outline = |shelf: f64| vec![[0.0, 0.0], [0.06, 0.0], [0.06, shelf], [0.006, shelf], [0.006, 0.06], [0.0, 0.06]];
    let caps = [[0, 1, 2], [0, 2, 3], [0, 3, 4], [0, 4, 5]];
    let ask = |shelf: f64| -> Result<Problem, Refusal> {
        let mesh = block(&[outline(shelf)], &caps, 0.04);
        let grid = grid(&mesh, 0.001)?;
        let mut p = blank(grid, fill(&mesh, &grid)?, Physics::Solid, Values::stiff(68.9e9, 0.33));
        p.held = clamp(&p, |at| at[0] < 1e-9);
        let top = spread(&mesh, &on(&mesh, |p| (p[1] - shelf).abs() < 1e-9), &grid, &p.fill)?;
        let area: f64 = top.iter().map(|s| s.area).sum();
        p.loads = top.iter().map(|s| Load { node: s.node, axis: 1, amount: -300.0 * s.area / area }).collect();
        Ok(p)
    };
    let p = ask(0.006)?;
    let start = Instant::now();
    let (prepared, plan) = Prepared::new(&p)?;
    let mut runner = Cpu.ready(plan)?;
    let ready = start.elapsed().as_secs_f64();
    let load = p.loads_on(prepared.nodes())?;
    let mut run = |good: f64, from: Option<&Answer>| -> Result<Answer, Refusal> {
        let start = Instant::now();
        let answer = prepared.solve(load.clone(), from, good, runner.as_mut(), &Stop::default())?;
        println!("  the bracket, {} values, to {good:e}: {} steps, {:.2} s", answer.field.len(), answer.steps, start.elapsed().as_secs_f64());
        Ok(answer)
    };
    println!("  the bracket is ready in {ready:.2} s");
    let rough = run(1e-3, None)?;
    let fine = run(1e-6, None)?;
    let work = |a: &Answer| a.field.iter().zip(&load).map(|(u, f)| u * f).sum::<f64>();
    table.row("    a rough answer against a fine one", work(&rough), work(&fine), "J", 1e-3);
    let onward = run(1e-6, Some(&rough))?;
    table.must("going on from an answer takes fewer steps than starting afresh", onward.steps < fine.steps);

    let thicker = ask(0.0065)?;
    let again = solve(&thicker, Some(&fine), 1e-3, &Cpu, &Stop::default())?;
    println!("  a shelf 0.5 mm thicker, from the last answer, to 1e-3: {} steps", again.steps);

    let stop = Stop::default();
    stop.now();
    table.must("a solve that is told to stop gives no answer", prepared.solve(load, None, 1e-6, runner.as_mut(), &stop) == Err(Refusal::Stopped));
    Ok(())
}

/// Shapes of all kinds take no more memory than they said they would, and the finest grid for a budget keeps to it.
fn memory(table: &mut Table) -> Result<(), Refusal> {
    for (what, mesh, side) in [("a block", bar(0.04, 0.04, 0.04), 0.001), ("a sheet", bar(0.15, 0.15, 0.001), 0.001), ("a rod", bar(0.002, 0.002, 2.0), 0.001)] {
        for physics in [Physics::Solid, Physics::Flux] {
            let grid = grid(&mesh, side)?;
            let material = if physics == Physics::Solid { Values::stiff(STEEL.0, STEEL.1) } else { Values::conducting(1.0) };
            let mut p = blank(grid, fill(&mesh, &grid)?, physics, material);
            p.film = p.nodes().iter().flat_map(|n| (0..physics.values()).map(|a| Film { node: *n, axis: a as u8, pull: 1.0, toward: 1.0 })).collect();
            p.held = p.nodes().iter().filter(|n| grid.at(**n)[2] < 1e-9).flat_map(|n| (0..physics.values()).map(|a| Held { node: *n, axis: a as u8, value: 0.0 })).collect();
            let before = NOW.load(Ordering::Relaxed);
            MOST.store(before, Ordering::Relaxed);
            solve(&p, None, 1e-2, &Cpu, &Stop::default())?;
            let took = MOST.load(Ordering::Relaxed) - before;
            table.must(&format!("{what}, {physics:?}: {} bytes for each of {} nodes", took / p.nodes().len(), p.nodes().len()), took as u64 <= p.needs());
        }
        let budget = 20_000_000;
        let (grid, filled) = within(&mesh, Physics::Solid, budget, 0.0002)?;
        let p = blank(grid, filled, Physics::Solid, Values::stiff(STEEL.0, STEEL.1));
        table.must(&format!("    for {} MB, cubes of {:.2} mm take {:.1} MB", budget / 1_000_000, grid.side * 1e3, p.needs() as f64 / 1e6), p.needs() <= budget);
    }
    Ok(())
}

/// What cannot be answered is refused, and with the right reason.
fn refused(table: &mut Table) -> Result<(), Refusal> {
    let mesh = bar(0.01, 0.01, 0.01);
    let grid = grid(&mesh, 0.001)?;
    let mut open = mesh.clone();
    open.triangles.retain(|t| t.iter().any(|c| open.points[*c as usize][0] < 0.005));
    table.must("a surface with a hole is refused", fill(&open, &grid) == Err(Refusal::Open));
    let mut turned = mesh.clone();
    turned.triangles.iter_mut().for_each(|t| t.reverse());
    table.must("a surface that is inside out makes the same part", fill(&turned, &grid) == fill(&mesh, &grid));
    let mut twice = mesh.clone();
    twice.points.extend_from_slice(&mesh.points);
    twice.triangles.extend(mesh.triangles.iter().map(|t| t.map(|c| c + 8)));
    table.must("two parts in one place fill it once", fill(&twice, &grid) == fill(&mesh, &grid));

    let mut p = blank(grid, fill(&mesh, &grid)?, Physics::Solid, Values::stiff(STEEL.0, STEEL.1));
    let ask = |p: &Problem| solve(p, None, 1e-3, &Cpu, &Stop::default()).err();
    table.must("a part that nothing holds is refused", matches!(ask(&p), Some(Refusal::Loose(_))));
    p.held = clamp(&p, |at| at[0] < 1e-9 && at[1] < 1e-9);
    table.must("so is one on a hinge", matches!(ask(&p), Some(Refusal::Loose(_))));
    p.held = clamp(&p, |at| at[0] < 1e-9);
    table.must("one that is held and carries nothing stays as it is", solve(&p, None, 1e-3, &Cpu, &Stop::default())?.field.iter().all(|v| *v == 0.0));
    p.material = vec![Values::stiff(-1.0, 0.3)];
    table.must("a material that gives work for nothing is refused", ask(&p) == Some(Refusal::Unusable("a material")));
    Ok(())
}

fn main() -> Result<(), Refusal> {
    let mut table = Table { failed: false };
    println!("  {:<62} {:>11} {:>11}", "what", "measured", "known");
    for thick in [1, 2, 4, 8] {
        bending(&mut table, thick)?;
    }
    for side in [0.002, 0.001] {
        askew(&mut table, side)?;
    }
    hole(&mut table, 0.0015, [0.30, 0.13])?;
    hole(&mut table, 0.00075, [0.15, 0.05])?;
    pipe(&mut table, 0.001)?;
    pipe(&mut table, 0.0005)?;
    fin(&mut table)?;
    warmed(&mut table)?;
    layers(&mut table)?;
    bracket(&mut table)?;
    memory(&mut table)?;
    refused(&mut table)?;
    if table.failed {
        eprintln!("An answer left its band (marked with !).");
        std::process::exit(1);
    }
    Ok(())
}
