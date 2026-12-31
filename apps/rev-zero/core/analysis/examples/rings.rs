//! Tones, buckling, shaking and knocks that are known from formulas, worked out from surfaces of triangles. Fails when
//! one leaves its band.
//!
//! `cargo run --release -p rev-zero-analysis --example rings`

use std::{
    f64::consts::{PI, TAU},
    time::Instant,
};

mod parts;
use parts::{Table, bar, blank, block, circle, clamp, grid, leaning, on, turned};
use rev_zero_analysis::{Cpu, Fill, Grid, Held, Load, Mass, Mesh, Modes, Physics, Problem, Refusal, Stop, Values, buckles, fill, rings, solve, spread, hollows as find_hollows};

/// Young's modulus, Poisson's ratio, kg/m³.
const STEEL: (f64, f64, f64) = (210e9, 0.3, 7850.0);
/// The speed of sound in air at 20 °C, in m/s.
const SOUND: f64 = 343.2;

fn steel(mesh: &Mesh, side: f64) -> Result<Problem, Refusal> {
    let grid = grid(mesh, side)?;
    Ok(blank(grid, fill(mesh, &grid)?, Physics::Solid, Values::stiff(STEEL.0, STEEL.1)))
}

fn tones(p: &Problem, extra: &[Mass], many: usize, good: f64) -> Result<Modes, Refusal> {
    rings(p, &[STEEL.2], extra, many, good, &Cpu, &Stop::default())
}

/// A bar's tone. `count` is the root of the beam's equation, `thick` is how thick it is the way it swings.
fn beam(count: f64, thick: f64, long: f64) -> f64 {
    count * count / TAU * (STEEL.0 / (12.0 * STEEL.2)).sqrt() * thick / (long * long)
}

/// The wall bracket of the charter's trial: 60 x 40 x 60 mm of aluminium with a rib, held at four screws. There, four
/// tones took 764 steps.
fn bracket(table: &mut Table) -> Result<(), Refusal> {
    let is_in = |[x, y, z]: [f64; 3]| {
        let (plate, shelf, rib) = (x < 5.0, z > 55.0, (y - 20.0).abs() < 2.5 && 60.0 - x >= (55.0 - z) * 1.09);
        let screw = |a: f64, b: f64| (y - a).hypot(z - b) < 2.75;
        let screws = screw(8.0, 12.0) || screw(32.0, 12.0) || screw(8.0, 44.0) || screw(32.0, 44.0);
        (plate || shelf || rib) && !(plate && screws) && !(shelf && (x - 45.0).hypot(y - 20.0) < 6.0)
    };
    let grid = Grid { cells: [60, 40, 60], side: 1e-3, origin: [0.0; 3] };
    let mut fill = Fill::default();
    for cube in 0..60 * 40 * 60 {
        let at = grid.cube_place(cube).map(f64::from);
        let inside = |s: &usize| is_in([at[0] + (s % 4) as f64 / 4.0 + 0.125, at[1] + (s / 4 % 4) as f64 / 4.0 + 0.125, at[2] + (s / 16) as f64 / 4.0 + 0.125]);
        let full = (0..64).filter(inside).count();
        if full > 0 {
            fill.cubes.push(cube);
            fill.full.push(full as f32 / 64.0);
        }
    }
    let mut p = blank(grid, fill, Physics::Solid, Values::stiff(68.9e9, 0.33));
    let screws = [(8.0, 12.0), (32.0, 12.0), (8.0, 44.0), (32.0, 44.0)];
    p.held = clamp(&p, |at| at[0] == 0.0 && screws.iter().any(|(a, b)| (at[1] * 1e3 - a).hypot(at[2] * 1e3 - b) < 5.5));
    let ask = |good: f64| {
        let start = Instant::now();
        let modes = rings(&p, &[2700.0], &[], 4, good, &Cpu, &Stop::default())?;
        let hertz: Vec<_> = modes.found.iter().map(|m| m.hertz().round()).collect();
        println!("  a bracket rings at {hertz:?} Hz: {} steps, {:.1} on coarser grids, {:.2} s", modes.steps, modes.rough, start.elapsed().as_secs_f64());
        Ok::<_, Refusal>(modes)
    };
    let (rough, fine) = (ask(1e-3)?, ask(1e-6)?);
    table.must("its four tones take a tenth of the trial's 764 steps", f64::from(rough.steps) + rough.rough <= 76.4);
    let pairs = || rough.found.iter().zip(&fine.found);
    table.must("none is lower than on the way to a finer answer", pairs().all(|(r, f)| r.size >= f.size * (1.0 - 1e-6)));
    table.must("each is as near as it says, or twice that", pairs().all(|(r, f)| r.size / f.size - 1.0 <= 2.0 * r.off));
    let stop = Stop::default();
    stop.now();
    table.must("a search that is told to stop gives nothing", rings(&p, &[2700.0], &[], 4, 1e-3, &Cpu, &stop) == Err(Refusal::Stopped));
    Ok(())
}

/// A steel strip of 100 x 10 x 5 mm, held at one end, and one of 200 mm that nothing holds.
fn strips(table: &mut Table) -> Result<(), Refusal> {
    let mut p = steel(&bar(0.1, 0.01, 0.005), 0.00125)?;
    p.held = clamp(&p, |at| at[0] < 1e-9);
    let modes = tones(&p, &[], 3, 1e-4)?;
    for (mode, (count, thick, what)) in modes.found.iter().zip([(1.8751, 0.005, "a strip held at one end"), (1.8751, 0.01, "    sideways"), (4.6941, 0.005, "    its second tone")]) {
        table.row(&format!("{what}, {} steps", modes.steps), mode.hertz(), beam(count, thick, 0.1), "Hz", 0.02);
    }
    let modes = tones(&steel(&bar(0.2, 0.01, 0.005), 0.00125)?, &[], 2, 1e-4)?;
    for (mode, (count, thick, what)) in modes.found.iter().zip([(4.7300, 0.005, "a strip that nothing holds"), (4.7300, 0.01, "    sideways")]) {
        table.row(&format!("{what}, {} steps", modes.steps), mode.hertz(), beam(count, thick, 0.2), "Hz", 0.02);
    }
    // Askew to the grid, every cube on its surface is cut.
    let (sin, cos) = 0.35f64.sin_cos();
    let mut mesh = bar(0.1, 0.01, 0.005);
    mesh.points.iter_mut().for_each(|p| *p = [cos * p[0] - sin * p[2], p[1], sin * p[0] + cos * p[2]]);
    let modes = tones(&steel(&mesh, 0.00125)?, &[], 1, 1e-4)?;
    table.row(&format!("a strip askew, {} steps", modes.steps), modes.found[0].hertz(), beam(4.7300, 0.005, 0.1), "Hz", 0.05);
    Ok(())
}

/// A tuning fork that nobody holds: two prongs of 4 x 6 mm on a yoke, and a stem.
fn fork(long: f64) -> Mesh {
    let outline = [
        [0.013, 0.0], [0.013, -0.03], [0.019, -0.03], [0.019, 0.0], [0.032, 0.0], [0.032, 0.012 + long], [0.028, 0.012 + long], [0.028, 0.012],
        [0.004, 0.012], [0.004, 0.012 + long], [0.0, 0.012 + long], [0.0, 0.0],
    ];
    let caps = [[0, 1, 2], [0, 2, 3], [11, 0, 8], [0, 3, 8], [3, 7, 8], [3, 4, 7], [4, 5, 6], [4, 6, 7], [11, 8, 9], [11, 9, 10]];
    block(&[outline.to_vec()], &caps, 0.006)
}

fn tuning(table: &mut Table) -> Result<(), Refusal> {
    let tone = |long: f64| -> Result<f64, Refusal> {
        let modes = tones(&steel(&fork(long), 0.001)?, &[], 2, 1e-3)?;
        println!("  a tuning fork with prongs of {:.1} mm: {:.1} Hz, {} steps", long * 1e3, modes.found[0].hertz(), modes.steps);
        Ok(modes.found[0].hertz())
    };
    // The yoke gives a little, so a prong swings as if it were longer by the same amount, however long it is. One fork
    // tells how much, and the formula then has to know the other two.
    let more = 0.15 * ((beam(1.8751, 0.004, 0.15) / tone(0.15)?).sqrt() - 1.0);
    let (short, middle) = (tone(0.06)?, tone(0.0846)?);
    table.row("    the yoke adds to each prong", more * 1e3, 2.5, "mm", 0.2);
    table.row("    a prong of 60 mm by the formula", short, beam(1.8751, 0.004, 0.06 + more), "Hz", 0.02);
    table.row("    one of 84.6 mm gives the A of an orchestra", middle, 440.0, "Hz", 0.02);
    Ok(())
}

/// A camera of 300 g on a steel post of 80 x 8 x 8 mm that a motor shakes.
fn mount(table: &mut Table) -> Result<(), Refusal> {
    let (long, thick, camera) = (0.08, 0.008, 0.3);
    let mesh = bar(long, thick, thick);
    let mut p = steel(&mesh, 0.001)?;
    p.held = clamp(&p, |at| at[0] < 1e-9);
    let end = spread(&mesh, &on(&mesh, |p| p[0] > long - 1e-6), &p.grid, &p.fill)?;
    let area = thick * thick;
    let extra: Vec<_> = end.iter().map(|s| Mass { node: s.node, amount: camera * s.area / area }).collect();
    let modes = tones(&p, &extra, 6, 1e-4)?;
    // One mass on one spring: the camera with 33/140 of the post, on a post that bends.
    let post = STEEL.2 * long * area;
    let own = (3.0 * STEEL.0 * thick.powi(4) / 12.0 / long.powi(3) / (camera + 33.0 / 140.0 * post)).sqrt();
    table.row(&format!("a camera on a post, {} steps", modes.steps), modes.found[0].hertz(), own / TAU, "Hz", 0.02);
    let (pushed, share) = modes.carried([0.0, 0.0, 1.0])?;
    println!("  its six tones carry {:.1}% of the mass", 100.0 * share);
    let damping = 0.02;
    for times in [0.5, 1.0, 1.5] {
        let hertz = times * own / TAU;
        // The ground goes up and down by 1 mm.
        let ground = 1e-3 * (TAU * hertz).powi(2);
        // Seen from outside: what it moves itself, and the ground with it.
        let swings = modes.shaken(&pushed.iter().map(|p| -p * ground).collect::<Vec<_>>(), hertz, damping)?;
        let at_end = |part: usize| {
            let field = modes.added(&swings.iter().map(|s| s[part]).collect::<Vec<_>>());
            end.iter().map(|s| field[3 * modes.nodes.binary_search(&s.node).unwrap_or(0) + 2] * s.area / area).sum::<f64>()
        };
        let moves = (1e-3 + at_end(0)).hypot(at_end(1));
        let slow = 2.0 * damping * times;
        let known = 1e-3 * ((1.0 + slow * slow) / ((1.0 - times * times).powi(2) + slow * slow)).sqrt();
        table.row(&format!("    shaken at {times} times its tone, it moves"), moves * 1e3, known * 1e3, "mm", 0.05);
    }
    Ok(())
}

/// A case with a steel tongue of 40 x 5 x 1 mm inside falls 1 m flat on the floor, and stops within 1, 3 or 10 ms.
fn drop(table: &mut Table) -> Result<(), Refusal> {
    let (long, thick) = (0.04, 0.001);
    let mut p = steel(&bar(long, 0.005, thick), 0.0005)?;
    p.held = clamp(&p, |at| at[0] < 1e-9);
    let modes = tones(&p, &[], 4, 1e-4)?;
    let own = TAU * beam(1.8751, thick, long);
    let (pushed, _) = modes.carried([0.0, 0.0, 1.0])?;
    let speed = (2.0 * 9.81f64).sqrt();
    let tip = p.grid.node([p.grid.cells[0], p.grid.cells[1] / 2, 0]);
    let tip = 3 * modes.nodes.binary_search(&tip).unwrap_or(0) + 2;
    for time in [0.001, 0.003, 0.01] {
        // Half a wave, under which its speed goes to nothing.
        let most = speed * PI / (2.0 * time);
        let step = time / 200.0;
        let knock: Vec<f64> = (0..1200).map(|i| f64::from(i) * step).map(|t| if t < time { most * (PI * t / time).sin() } else { 0.0 }).collect();
        let swings = modes.knocked(&pushed, &knock, step, 0.0)?;
        let bends = (0..knock.len()).map(|i| swings.iter().zip(&modes.found).map(|(s, m)| s[i] * m.shape[tip]).sum::<f64>().abs()).fold(0.0, f64::max);
        // One mass under half a wave: while it lasts, and what it swings on with. A tongue's tip goes 1.566 times as far.
        let wave = PI / time;
        let turns = |t: f64| ((wave * t).sin() - wave / own * (own * t).sin()) / (own * own - wave * wave);
        let during = (0..=2000).map(|i| turns(time * f64::from(i) / 2000.0).abs()).fold(0.0, f64::max);
        let after = (2.0 * wave / own * (own * time / 2.0).cos() / (own * own - wave * wave)).abs();
        table.row(&format!("a drop that ends within {} ms bends a tongue", time * 1e3), bends * 1e3, 1.566 * most * during.max(after) * 1e3, "mm", 0.15);
    }
    Ok(())
}

/// Air in a closed box, in one that is open at one side, and in a round pipe.
fn hollows(table: &mut Table) -> Result<(), Refusal> {
    let air = |mesh: &Mesh, side: f64, open: bool| -> Result<(Problem, Modes), Refusal> {
        let grid = grid(mesh, side)?;
        let mut p = blank(grid, fill(mesh, &grid)?, Physics::Flux, Values::conducting(1.0));
        if open {
            p.held = p.nodes().into_iter().filter(|n| grid.at(*n)[2] < 1e-9).map(|node| Held { node, axis: 0, value: 0.0 }).collect();
        }
        let modes = rings(&p, &[SOUND.powi(-2)], &[], 4, 1e-4, &Cpu, &Stop::default())?;
        Ok((p, modes))
    };
    let (_, modes) = air(&bar(0.5, 0.4, 0.3), 0.02, false)?;
    let tone = |a: f64, b: f64, c: f64| SOUND / 2.0 * ((a / 0.5).powi(2) + (b / 0.4).powi(2) + (c / 0.3).powi(2)).sqrt();
    for (mode, (known, what)) in modes.found.iter().zip([(tone(1.0, 0.0, 0.0), "the air in a closed box"), (tone(0.0, 1.0, 0.0), "    across"), (tone(1.0, 1.0, 0.0), "    both ways")]) {
        table.row(&format!("{what}, {} steps", modes.steps), mode.hertz(), known, "Hz", 0.02);
    }
    let round = circle([0.0; 2], 0.02, 64);
    let caps: Vec<_> = (1..63).map(|i| [0, i, i + 1]).collect();
    let pipe = |long: f64| block(std::slice::from_ref(&round), &caps, long);
    let (_, modes) = air(&pipe(0.2), 0.004, true)?;
    table.row(&format!("a pipe with one end open, {} steps", modes.steps), modes.found[0].hertz(), SOUND / 0.8, "Hz", 0.02);
    table.row("    its next tone", modes.found[1].hertz(), 3.0 * SOUND / 0.8, "Hz", 0.02);
    let (_, modes) = air(&pipe(0.02), 0.002, false)?;
    table.row(&format!("the air in a tin, from side to side, {} steps", modes.steps), modes.found[0].hertz(), 1.8412 * SOUND / (TAU * 0.02), "Hz", 0.02);
    Ok(())
}

/// The same from the walls alone: where the hollows are, and how the air outside swings along.
fn walls(table: &mut Table) -> Result<(), Refusal> {
    let mut look = |what: &str, parts: &[Mesh], side: f64, known: f64, lasts: Option<f64>, band: f64| -> Result<(), Refusal> {
        let start = Instant::now();
        let (found, _) = find_hollows(parts, &[], side)?;
        let Some(hollow) = found.first() else {
            table.must(&format!("{what}: no hollow"), false);
            return Ok(());
        };
        let (tones, modes) = hollow.tones(SOUND, 3, 1e-3, &Cpu, &Stop::default())?;
        table.row(&format!("{what}, {} mouths, {} steps, {:.1} s", hollow.mouths.len(), modes.steps, start.elapsed().as_secs_f64()), tones[0].hertz, known, "Hz", band);
        match (tones[0].lasts, lasts) {
            (Some(got), Some(known)) => table.row("    how long it rings", got, known, "", 0.5),
            (got, known) => table.must(&format!("    rings for {got:?}"), got.is_none() == known.is_none()),
        }
        Ok(())
    };
    // An open end acts 0.6133 radii longer (Levine and Schwinger, 1948).
    let end = |radius: f64| 0.6133 * radius;
    let pipe = |inner: f64, outer: f64, long: f64| turned(&[[inner, 0.0], [outer, 0.0], [outer, long], [inner, long]], 96);
    let cup = |inner: f64, outer: f64, long: f64, floor: f64| turned(&[[0.0, 0.0], [outer, 0.0], [outer, long], [inner, long], [inner, floor], [0.0, floor]], 96);
    let long = 0.2 + 2.0 * end(0.01);
    // Each end sends out its own sound, so half as long as a pipe with one end closed that is half as long.
    let lasts = |long: f64, radius: f64| 4.0 * long * long / (PI * radius * radius);
    for side in [2e-3, 1e-3] {
        look(&format!("a pipe with walls of 0.6 mm, cubes of {} mm", side * 1e3), &[pipe(0.01, 0.0106, 0.2)], side, SOUND / (2.0 * long), Some(lasts(long / 2.0, 0.01)), 0.04)?;
        look("    leaning by 30 degrees", &[leaning(&pipe(0.01, 0.0106, 0.2), PI / 6.0)], side, SOUND / (2.0 * long), Some(lasts(long / 2.0, 0.01)), 0.04)?;
    }
    let long = 0.09 + end(0.04);
    for side in [4e-3, 2e-3] {
        look("a mug", &[cup(0.04, 0.0412, 0.093, 0.003)], side, SOUND / (4.0 * long), Some(lasts(long, 0.04)), 0.05)?;
    }
    let bottle = [[0.0, 0.0], [0.032, 0.0], [0.032, 0.084], [0.01, 0.084], [0.01, 0.112], [0.008, 0.112], [0.008, 0.082], [0.03, 0.082], [0.03, 0.002], [0.0, 0.002]];
    let (neck, room) = (PI * 0.008_f64.powi(2), PI * 0.03_f64.powi(2) * 0.08);
    let known = SOUND / TAU * (neck / (room * (0.03 + end(0.008) + 0.85 * 0.008 * (1.0 - 1.25 * 0.008 / 0.03)))).sqrt();
    // As a small source in the open.
    let bottled = 4.0 * PI / ((TAU * known / SOUND).powi(3) * room);
    for side in [2e-3, 1e-3] {
        look("a bottle", &[turned(&bottle, 96)], side, known, Some(bottled), 0.05)?;
    }
    let shut = |x: f64, y: f64, z: f64, thick: f64| {
        let (outer, mut inner) = (bar(x + 2.0 * thick, y + 2.0 * thick, z + 2.0 * thick), bar(x, y, z));
        inner.points.iter_mut().for_each(|p| p.iter_mut().for_each(|v| *v += thick));
        let many = outer.points.len() as u32;
        let triangles = outer.triangles.iter().copied().chain(inner.triangles.iter().map(|[a, b, c]| [a + many, c + many, b + many])).collect();
        Mesh { points: [outer.points, inner.points].concat(), triangles }
    };
    look("a shut case with walls of 1.2 mm", &[shut(0.12, 0.08, 0.03, 1.2e-3)], 2e-3, SOUND / 0.24, None, 0.02)?;
    look("    leaning by 20 degrees", &[leaning(&shut(0.12, 0.08, 0.03, 1.2e-3), PI / 9.0)], 2e-3, SOUND / 0.24, None, 0.02)?;
    let case = shut(0.12, 0.08, 0.03, 1.2e-3);
    let wall = on(&case, |[x, ..]| (x - 1.2e-3).abs() < 1e-9);
    let open = Mesh { points: case.points.clone(), triangles: wall.iter().map(|i| case.triangles[*i as usize]).collect() };
    let (found, _) = find_hollows(&[case], &[open], 2e-3)?;
    let (tones, _) = found[0].tones(SOUND, 1, 1e-3, &Cpu, &Stop::default())?;
    table.row("    with one wall taken for a mouth", tones[0].hertz, SOUND / 0.48, "Hz", 0.03);
    let (found, _) = find_hollows(&[bar(0.1, 0.05, 0.02)], &[], 2e-3)?;
    table.must("a block has no hollow", found.is_empty());
    let corner = block(&[vec![[0.0, 0.0], [0.06, 0.0], [0.06, 0.005], [0.005, 0.005], [0.005, 0.06], [0.0, 0.06]]], &[[0, 1, 2], [0, 2, 3], [0, 3, 4], [0, 4, 5]], 0.04);
    let (found, _) = find_hollows(&[corner], &[], 1e-3)?;
    table.must("neither has a bracket", found.is_empty());
    Ok(())
}

/// A steel leg that carries 1 N on its top.
fn leg(mesh: &Mesh, side: f64, long: f64, top_held: bool, push: f64) -> Result<(Problem, Modes), Refusal> {
    let mut p = steel(mesh, side)?;
    p.held = clamp(&p, |at| at[2] < 1e-9);
    let top = spread(mesh, &on(mesh, |p| p[2] > long - 1e-6), &p.grid, &p.fill)?;
    let area: f64 = top.iter().map(|s| s.area).sum();
    p.loads = top.iter().map(|s| Load { node: s.node, axis: 2, amount: -push * s.area / area }).collect();
    if top_held {
        p.held.extend(clamp(&p, |at| at[2] > long - 1e-6).into_iter().filter(|h| h.axis < 2));
    }
    let answer = solve(&p, None, 1e-5, &Cpu, &Stop::default())?;
    let modes = buckles(&p, &answer, None, 2, 1e-3, &Cpu, &Stop::default())?;
    Ok((p, modes))
}

fn legs(table: &mut Table) -> Result<(), Refusal> {
    let euler = |inertia: f64, free: f64| PI * PI * STEEL.0 * inertia / (free * free);
    let start = Instant::now();
    let (_, modes) = leg(&bar(0.004, 0.002, 0.1), 0.0005, 0.1, false, 1.0)?;
    table.row(&format!("a thin leg gives way, {} steps, {:.1} s", modes.steps, start.elapsed().as_secs_f64()), modes.found[0].size, euler(0.004 * 0.002f64.powi(3) / 12.0, 0.2), "N", 0.03);
    table.row("    the other way", modes.found[1].size, euler(0.002 * 0.004f64.powi(3) / 12.0, 0.2), "N", 0.03);
    let (_, modes) = leg(&bar(0.004, 0.002, 0.1), 0.0005, 0.1, true, 1.0)?;
    table.row(&format!("    its top cannot go sideways, {} steps", modes.steps), modes.found[0].size, euler(0.004 * 0.002f64.powi(3) / 12.0, 0.1 * 0.699_16), "N", 0.03);
    let caps: Vec<_> = (1..47).map(|i| [0, i, i + 1]).collect();
    let (_, modes) = leg(&block(&[circle([0.0; 2], 0.004, 48)], &caps, 0.15), 0.0008, 0.15, false, 1.0)?;
    table.row(&format!("a round leg, 10 cubes across, {} steps", modes.steps), modes.found[0].size, euler(PI * 0.004f64.powi(4) / 4.0, 0.3), "N", 0.03);
    let (_, modes) = leg(&bar(0.004, 0.002, 0.05), 0.0005, 0.05, false, -1.0)?;
    table.must("a leg that is pulled does not give way", modes.found.is_empty());
    Ok(())
}

/// What cannot be answered is refused, and the smallest part there is rings.
fn refused(table: &mut Table) -> Result<(), Refusal> {
    let mut p = steel(&bar(0.001, 0.001, 0.001), 0.001)?;
    let ask = |p: &Problem, density: f64, many: usize| rings(p, &[density], &[], many, 1e-3, &Cpu, &Stop::default());
    table.must("a single cube has 18 tones besides moving as a whole", ask(&p, 1.0, 18)?.found.len() == 18);
    table.must("and no more", ask(&p, 1.0, 19) == Err(Refusal::Unusable("the number of modes")));
    table.must("a part that weighs nothing is refused", ask(&p, 0.0, 1) == Err(Refusal::Unusable("a density")));
    p.held = clamp(&p, |at| at[0] < 1e-9 && at[1] < 1e-9);
    table.must("one on a hinge keeps 17 of 18, and its swing on the hinge is no tone", ask(&p, 1.0, 17)?.found.len() == 17 && ask(&p, 1.0, 18).is_err());
    p.held = clamp(&p, |_| true);
    table.must("one that is held everywhere has none", ask(&p, 1.0, 1).is_err());
    Ok(())
}

fn main() -> Result<(), Refusal> {
    let mut table = Table::default();
    println!("  {:<62} {:>11} {:>11}", "what", "measured", "known");
    type Row = fn(&mut Table) -> Result<(), Refusal>;
    let rows: [(&str, Row); 9] =
        [("bracket", bracket), ("strips", strips), ("fork", tuning), ("mount", mount), ("drop", drop), ("hollows", hollows), ("walls", walls), ("legs", legs), ("refused", refused)];
    let only = std::env::args().nth(1);
    for (_, row) in rows.iter().filter(|(name, _)| only.as_ref().is_none_or(|o| o == name)) {
        row(&mut table)?;
    }
    if table.failed {
        eprintln!("An answer left its band (marked with !).");
        std::process::exit(1);
    }
    Ok(())
}
