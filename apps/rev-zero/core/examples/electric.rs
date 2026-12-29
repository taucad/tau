//! Charge, current, magnets and circuits against answers that are known from formulas, worked out from surfaces of
//! triangles as a real part's are. Fails when one leaves its band.
//!
//! `cargo run --release --example electric`

use std::{f64::consts::PI, time::Instant};

use rev_zero_core::{
    analysis::{Cpu, Held, Load, Mesh, Physics, Problem, Refusal, Stop, Values, solve},
    electric::{Board, Carrying, Charged, Circuit, Coil, Contact, EPSILON, Element, Given, Is, Kind, MU, Magnets, Part, Space, Wave},
};

const GOOD: f64 = 1e-5;

/// A flat outline pulled up along z, with a hole that has as many points.
fn block(outer: &[[f64; 2]], hole: Option<&[[f64; 2]]>, low: f64, high: f64) -> Mesh {
    let n = outer.len();
    let mut flat = outer.to_vec();
    flat.extend(hole.unwrap_or_default());
    let all = flat.len();
    let points = [low, high].iter().flat_map(|z| flat.iter().map(move |p| [p[0], p[1], *z])).collect();
    let mut triangles = vec![];
    let mut face = |a: usize, b: usize, c: usize| triangles.push([a as u32, b as u32, c as u32]);
    for i in 0..n {
        let j = (i + 1) % n;
        face(i, j, j + all);
        face(i, j + all, i + all);
        if hole.is_some() {
            let (a, b) = (i + n, j + n);
            face(b, a, a + all);
            face(b, a + all, b + all);
            for (up, [p, q, r]) in [(true, [i, j, b]), (true, [i, b, a]), (false, [j, i, b]), (false, [b, i, a])] {
                let lift = if up { all } else { 0 };
                face(p + lift, q + lift, r + lift);
            }
        } else if i > 0 && j > 0 {
            face(all, i + all, j + all);
            face(0, j, i);
        }
    }
    Mesh { points, triangles }
}

fn circle(radius: f64) -> Vec<[f64; 2]> {
    (0..128).map(|i| 2.0 * PI * f64::from(i) / 128.0).map(|a| [radius * a.cos(), radius * a.sin()]).collect()
}

/// A box between two corners.
fn slab(low: [f64; 3], high: [f64; 3]) -> Mesh {
    block(&[[low[0], low[1]], [high[0], low[1]], [high[0], high[1]], [low[0], high[1]]], None, low[2], high[2])
}

fn ball(radius: f64) -> Mesh {
    let (rings, around) = (48u32, 96u32);
    let mut points = vec![[0.0, 0.0, -radius]];
    for i in 1..rings {
        let (sin, cos) = (PI * f64::from(i) / f64::from(rings)).sin_cos();
        points.extend((0..around).map(|j| 2.0 * PI * f64::from(j) / f64::from(around)).map(|a| [radius * sin * a.cos(), radius * sin * a.sin(), -radius * cos]));
    }
    points.push([0.0, 0.0, radius]);
    let last = points.len() as u32 - 1;
    let at = |i: u32, j: u32| 1 + (i - 1) * around + j % around;
    let mut triangles = vec![];
    for j in 0..around {
        triangles.extend([[0, at(1, j + 1), at(1, j)], [last, at(rings - 1, j), at(rings - 1, j + 1)]]);
        for i in 1..rings - 1 {
            triangles.extend([[at(i, j), at(i, j + 1), at(i + 1, j + 1)], [at(i, j), at(i + 1, j + 1), at(i + 1, j)]]);
        }
    }
    Mesh { points, triangles }
}

/// Triangles whose every corner is on some face.
fn on(mesh: &Mesh, face: impl Fn([f64; 3]) -> bool) -> Vec<u32> {
    let all = |t: &[u32; 3]| t.iter().all(|c| face(mesh.points[*c as usize]));
    mesh.triangles.iter().enumerate().filter(|(_, t)| all(t)).map(|(i, _)| i as u32).collect()
}

struct Table {
    failed: bool,
    since: Instant,
}

impl Table {
    fn row(&mut self, what: &str, got: f64, known: f64, unit: &str, band: f64) {
        let off = got / known - 1.0;
        let fine = off.abs() <= band;
        self.failed |= !fine;
        let time = self.since.elapsed().as_secs_f64();
        println!("{} {what:<58} {got:>11.5} {known:>11.5} {unit:<5} {:>+7.2}% of {:>4.1}% {time:>6.1} s", if fine { ' ' } else { '!' }, 100.0 * off, 100.0 * band);
        self.since = Instant::now();
    }

    fn must(&mut self, what: &str, holds: bool) {
        self.failed |= !holds;
        println!("{} {what}", if holds { ' ' } else { '!' });
    }
}

/// E1. A wire of 4 mm in a shell of 12 mm, with polyethylene between them, at 1000 V. Two cubes of its length.
fn cable(table: &mut Table, side: f64) -> Result<(), Refusal> {
    let long = 2.0 * side;
    let (wire, shell) = (block(&circle(0.002), None, 0.0, long), block(&circle(0.007), Some(&circle(0.006)), 0.0, long));
    let between = block(&circle(0.0065), None, 0.0, long);
    let space = Space::new(&[&wire, &shell, &between], side, [0.0; 3])?;
    let parts = [Part::Conductor, Part::Conductor, Part::Insulator { permittivity: 2.3, breakdown: Some(20e6) }];
    let cable = Charged::new(space, &parts, GOOD, &Cpu, &Stop::default())?;
    let name = format!("cubes of {} mm, {} steps", side * 1e3, cable.terminals.steps);
    let known = 2.0 * PI * 2.3 * EPSILON / 3f64.ln();
    table.row(&format!("a cable's capacity, {name}"), cable.terminals.between[0][0] / long * 1e12, known * 1e12, "pF/m", 0.03);
    let answer = cable.terminals.mix(&[1000.0, 0.0]);
    let strong = cable.strongest(&cable.field(&answer)?);
    let highest = 1000.0 / (0.002 * 3f64.ln());
    table.row("    the field at its wire", strong.field / 1e3, highest / 1e3, "V/mm", 0.05);
    let spark = cable.spark(&answer)?.ok_or(Refusal::Empty)?;
    table.row("    it breaks through at", spark.times, 20e6 / highest, "kV", 0.05);
    table.must("    in the polyethylene", spark.part == Some(2));
    table.must("    what the wire does to the shell, the shell does to the wire", cable.terminals.askew() < 1e-3);
    Ok(())
}

/// E1. A ball alone in the world: its capacity depends on where the box ends, unless the end is right.
fn alone(table: &mut Table, room: f64) -> Result<(), Refusal> {
    let ball = ball(0.005);
    let space = Space::new(&[&ball], 0.0005, [room; 3])?;
    let one = Charged::new(space, &[Part::Conductor], GOOD, &Cpu, &Stop::default())?;
    table.row(&format!("a ball alone, {} mm of room", room * 1e3), one.terminals.between[0][0] * 1e12, 4.0 * PI * EPSILON * 0.005 * 1e12, "pF", 0.03);
    let strong = one.strongest(&one.field(&one.terminals.mix(&[1000.0]))?);
    table.row("    the field at its surface", strong.field / 1e3, 1000.0 / 0.005 / 1e3, "V/mm", 0.08);
    Ok(())
}

/// E1. Two plates 3 mm apart with 1.25 mm of glass on the lower one: its face lies in the middle of a cube. They go on for
/// ever to the sides.
fn plates(table: &mut Table) -> Result<(), Refusal> {
    let wide = 0.01;
    let at = |low: f64, high: f64| slab([0.0, 0.0, low], [wide, wide, high]);
    let (upper, lower, glass) = (at(0.003, 0.004), at(-0.001, 0.0), at(0.0, 0.00125));
    let space = Space::new(&[&upper, &lower, &glass], 0.0005, [0.0; 3])?;
    let parts = [Part::Conductor, Part::Conductor, Part::Insulator { permittivity: 7.0, breakdown: None }];
    let two = Charged::new(space, &parts, 1e-6, &Cpu, &Stop::default())?;
    let gap = 0.00175 + 0.00125 / 7.0;
    table.row("two plates with glass, half a cube off the grid", -two.terminals.between[0][1] * 1e12, EPSILON * wide * wide / gap * 1e12, "pF", 0.01);
    let answer = two.terminals.mix(&[1000.0, 0.0]);
    let pull = two.pull(0, &answer)?.ok_or(Refusal::Empty)?;
    table.row("    how hard they pull", -pull[2] * 1e3, 0.5 * EPSILON * (1000.0 / gap).powi(2) * wide * wide * 1e3, "mN", 0.01);
    Ok(())
}

/// E2. A copper bar of 5 mm that goes from 40 to 20 mm wide. What the step costs is known from a map of the plane
/// (`scripts/electric_known.py` works it out in a second way).
fn step(table: &mut Table, side: f64) -> Result<(), Refusal> {
    let copper = 1.71e-8;
    let (wide, narrow, long, thick) = (0.04, 0.02, 0.06, 0.005);
    let outline = [[0.0, 0.0], [long, 0.0], [2.0 * long, 0.0], [2.0 * long, narrow], [long, narrow], [long, wide], [0.0, wide]];
    let bar = polygon(&outline, &[[0, 1, 4], [0, 4, 6], [4, 5, 6], [1, 2, 3], [1, 3, 4]], thick);
    let space = Space::new(&[&bar], side, [0.0; 3])?;
    let ends = [on(&bar, |p| p[0] < 1e-9), on(&bar, |p| p[0] > 2.0 * long - 1e-9)];
    let contacts = ends.each_ref().map(|e| Contact { mesh: &bar, on: e });
    let carrying = Carrying::new(&space, &[copper], &contacts, GOOD, &Cpu, &Stop::default())?;
    let a: f64 = narrow / wide;
    let squares = ((a * a + 1.0) / a * ((1.0 + a) / (1.0 - a)).ln() - 2.0 * (4.0 * a / (1.0 - a * a)).ln()) / PI;
    let known = copper / thick * (long / wide + long / narrow + squares);
    let ohms = carrying.resistance(0, 1)?;
    table.row(&format!("a bar with a step, cubes of {} mm, {} steps", side * 1e3, carrying.terminals.steps), ohms * 1e6, known * 1e6, "uOhm", 0.01);
    table.row("    what the step alone costs", ohms * 1e6 - copper / thick * (long / wide + long / narrow) * 1e6, copper / thick * squares * 1e6, "uOhm", 0.10);
    let volts = carrying.terminals.volts(&[Given::Into(500.0), Given::Volts(0.0)])?;
    let lost = carrying.lost(&carrying.terminals.mix(&volts))?;
    table.row("    lost at 500 A", lost.watts, 500.0 * 500.0 * known, "W", 0.01);
    let cubes: f64 = lost.heat.iter().zip(&carrying.solid.full).map(|(h, f)| h * f64::from(*f) * side.powi(3)).sum();
    table.row("    the same, cube by cube", cubes, volts[0] * 500.0, "W", 1e-3);
    Ok(())
}

fn polygon(outline: &[[f64; 2]], caps: &[[u32; 3]], height: f64) -> Mesh {
    let n = outline.len() as u32;
    let points = [0.0, height].iter().flat_map(|z| outline.iter().map(move |p| [p[0], p[1], *z])).collect();
    let sides = (0..n).flat_map(|i| [[i, (i + 1) % n, (i + 1) % n + n], [i, (i + 1) % n + n, i + n]]);
    let caps = caps.iter().flat_map(|[a, b, c]| [[*a, *c, *b], [a + n, b + n, c + n]]);
    Mesh { points, triangles: sides.chain(caps).collect() }
}

/// E2 into H1. A wire held at both ends at one temperature is warmest in its middle, by its volts squared over eight times
/// its resistivity and what it conducts (Kohlrausch).
fn warm(table: &mut Table) -> Result<(), Refusal> {
    let (rho, conducts) = (1.71e-8, 391.0);
    let bar = slab([0.0; 3], [0.1, 0.004, 0.004]);
    let space = Space::new(&[&bar], 0.001, [0.0; 3])?;
    let ends = [on(&bar, |p| p[0] < 1e-9), on(&bar, |p| p[0] > 0.1 - 1e-9)];
    let contacts = ends.each_ref().map(|e| Contact { mesh: &bar, on: e });
    let carrying = Carrying::new(&space, &[rho], &contacts, GOOD, &Cpu, &Stop::default())?;
    let volts = 0.02;
    let lost = carrying.lost(&carrying.terminals.mix(&[volts, 0.0]))?;
    let grid = space.grid;
    let mut heat = Problem {
        grid,
        fill: carrying.solid.clone(),
        region: vec![],
        physics: Physics::Flux,
        material: vec![Values::conducting(conducts)],
        held: vec![],
        loads: vec![],
        film: vec![],
    };
    for (i, cube) in heat.fill.cubes.iter().enumerate() {
        let watts = lost.heat[i] * f64::from(heat.fill.full[i]) * grid.side.powi(3);
        heat.loads.extend(grid.corners(*cube).map(|node| Load { node, axis: 0, amount: watts / 8.0 }));
    }
    let end = |n: &u32| grid.node_place(*n)[0] == 0 || grid.node_place(*n)[0] == grid.cells[0];
    heat.held = heat.nodes().into_iter().filter(end).map(|node| Held { node, axis: 0, value: 0.0 }).collect();
    let answer = solve(&heat, None, GOOD, &Cpu, &Stop::default())?;
    let hottest = answer.field.iter().copied().fold(0.0, f64::max);
    table.row("    how warm the current makes a bar", hottest, volts * volts / (8.0 * rho * conducts), "K", 0.01);
    Ok(())
}

/// E2. A bar of 60 x 8 x 8 mm that lies askew to the grid, so that every cube on its surface is cut.
fn askew(table: &mut Table, side: f64) -> Result<(), Refusal> {
    let copper = 1.71e-8;
    let mut bar = slab([0.0; 3], [0.06, 0.008, 0.008]);
    let ends = [on(&bar, |p| p[0] < 1e-9), on(&bar, |p| p[0] > 0.06 - 1e-9)];
    tilt(&mut bar);
    let contacts = ends.each_ref().map(|e| Contact { mesh: &bar, on: e });
    let carrying = Carrying::new(&Space::new(&[&bar], side, [0.0; 3])?, &[copper], &contacts, GOOD, &Cpu, &Stop::default())?;
    table.row(&format!("a bar askew to the grid, cubes of {} mm", side * 1e3), carrying.resistance(0, 1)? * 1e6, copper * 0.06 / 0.008f64.powi(2) * 1e6, "uOhm", 0.05);
    Ok(())
}

/// Turns a part about y by 0.35.
fn tilt(mesh: &mut Mesh) {
    let (sin, cos) = 0.35f64.sin_cos();
    mesh.points.iter_mut().for_each(|p| *p = [cos * p[0] + sin * p[2], p[1], cos * p[2] - sin * p[0]]);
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
    PI * radius * radius * remanence * remanence / MU * (of(gap) - 2.0 * of(gap + long) + of(gap + 2.0 * long))
}

fn magnet(at: f64, long: f64) -> Mesh {
    block(&circle(0.005), None, at, at + long)
}

/// E3. A disc magnet of 10 x 5 mm.
fn disc(table: &mut Table, side: f64) -> Result<(), Refusal> {
    let (br, r, long) = (1.3, 0.005, 0.005);
    let one = magnet(0.0, long);
    let space = Space::new(&[&one], side, [0.0075; 3])?;
    let field = Magnets::new(space, &[Kind::Magnet { remanence: [0.0, 0.0, br], permeability: 1.0 }], &[], [0.0; 3], GOOD, &Cpu, &Stop::default())?;
    for up in [0.002, 0.005] {
        let known = br / 2.0 * ((up + long) / (up + long).hypot(r) - up / up.hypot(r));
        let got = field.at([0.0, 0.0, long + up]).ok_or(Refusal::Outside)?[2];
        table.row(&format!("a magnet's field {} mm above it, cubes of {} mm", up * 1e3, side * 1e3), got * 1e3, known * 1e3, "mT", 0.05);
    }
    Ok(())
}

/// E3. The same one askew to the grid.
fn askew_disc(table: &mut Table) -> Result<(), Refusal> {
    let (br, r, long) = (1.3, 0.005, 0.005);
    let mut one = magnet(0.0, long);
    tilt(&mut one);
    let (sin, cos) = 0.35f64.sin_cos();
    let own = Kind::Magnet { remanence: [br * sin, 0.0, br * cos], permeability: 1.0 };
    let field = Magnets::new(Space::new(&[&one], 0.0005, [0.0075; 3])?, &[own], &[], [0.0; 3], GOOD, &Cpu, &Stop::default())?;
    let up: f64 = 0.003;
    let got = field.at([sin * (long + up), 0.0, cos * (long + up)]).ok_or(Refusal::Outside)?;
    let known = br / 2.0 * ((up + long) / (up + long).hypot(r) - up / up.hypot(r));
    table.row("the same askew to the grid, 3 mm above it", (got[0] * sin + got[2] * cos) * 1e3, known * 1e3, "mT", 0.05);
    table.row("    what it does not add across its axis", 1.0 + (got[0] * cos - got[2] * sin).abs() / known, 1.0, "", 0.02);
    Ok(())
}

/// E3. Two of them 3 mm apart, and one 2 mm from a wide iron plate, which acts as a mirror.
fn pulls(table: &mut Table, side: f64) -> Result<(), Refusal> {
    let (br, long) = (1.3, 0.005);
    let own = Kind::Magnet { remanence: [0.0, 0.0, br], permeability: 1.0 };
    let (lower, upper) = (magnet(0.0, long), magnet(long + 0.003, long));
    let two = Magnets::new(Space::new(&[&lower, &upper], side, [0.0075; 3])?, &[own, own], &[], [0.0; 3], GOOD, &Cpu, &Stop::default())?;
    let known = between_magnets(br, 0.005, long, 0.003);
    let [a, b] = [0, 1].map(|p| two.pull(p).map_or(f64::NAN, |f| f[2]));
    table.row(&format!("two magnets 3 mm apart, cubes of {} mm", side * 1e3), a, known, "N", 0.05);
    table.row("    the other way round", -b, a, "N", 0.02);
    let plate = slab([-0.02, -0.02, long + 0.002], [0.02, 0.02, long + 0.007]);
    let iron = Kind::Iron { permeability: 5000.0, saturation: None };
    let space = Space::new(&[&lower, &plate], side, [0.006; 3])?;
    let catch = Magnets::new(space, &[own, iron], &[], [0.0; 3], GOOD, &Cpu, &Stop::default())?;
    let known = between_magnets(br, 0.005, long, 0.004);
    let [a, b] = [0, 1].map(|p| catch.pull(p).map_or(f64::NAN, |f| f[2]));
    table.row(&format!("a magnet 2 mm from iron, {} steps", catch.steps), a, known, "N", 0.05);
    table.row("    how hard the iron is pulled", -b, a, "N", 0.02);
    Ok(())
}

/// E3. A steel ball in an even field of 1 T, which it follows until it is full. The field inside a ball is even, however it
/// answers, so one sum with one unknown says what it is.
fn full_iron(table: &mut Table) -> Result<(), Refusal> {
    let (more, most) = (1999.0, 1.8);
    let ball = ball(0.005);
    let kind = Kind::Iron { permeability: more + 1.0, saturation: Some(most) };
    let field = Magnets::new(Space::new(&[&ball], 0.0005, [0.005; 3])?, &[kind], &[], [0.0, 0.0, 1.0], GOOD, &Cpu, &Stop::default())?;
    let adds = |h: f64| more * h * most / (most + more * h);
    let (mut low, mut high) = (0.0, 1.0);
    for _ in 0..200 {
        let h = 0.5 * (low + high);
        if h + adds(h) / 3.0 < 1.0 { low = h } else { high = h }
    }
    let got = field.at([0.0; 3]).ok_or(Refusal::Outside)?[2];
    table.row(&format!("a steel ball in 1 T, {} rounds, {} steps", field.rounds, field.steps), got, low + adds(low), "T", 0.02);
    Ok(())
}

/// E3. A coil of 100 turns, 20 mm wide and 10 mm high with 4 mm of wire, and 1 A in it.
fn coil(table: &mut Table) -> Result<(), Refusal> {
    let of = Coil { middle: [0.0; 3], axis: [0.0, 0.0, 2.0], inner: 0.006, outer: 0.010, height: 0.010, ampere_turns: 100.0 };
    // Something has to say how large the world is.
    let speck = slab([-0.01, -0.01, -0.005], [0.01, 0.01, 0.005]);
    let space = Space::new(&[&speck], 0.0005, [0.01; 3])?;
    let field = Magnets::new(space, &[Kind::Iron { permeability: 1.0, saturation: None }], &[of], [0.0; 3], GOOD, &Cpu, &Stop::default())?;
    // On the axis, layer by layer of the wire.
    let on_axis = |z: f64| {
        let layer = |r: f64| (z + 0.005) / (z + 0.005).hypot(r) - (z - 0.005) / (z - 0.005).hypot(r);
        (0..1000).map(|i| layer(0.006 + 0.004 * (f64::from(i) + 0.5) / 1000.0)).sum::<f64>() / 1000.0 * MU * 100.0 / 0.01 / 2.0
    };
    for z in [0.0, 0.010] {
        let got = field.at([0.0, 0.0, z]).ok_or(Refusal::Outside)?[2];
        table.row(&format!("a coil's field {} mm from its middle", z * 1e3), got * 1e3, on_axis(z) * 1e3, "mT", 0.02);
    }
    table.row("    what it stores", field.inductance(100.0) * 1e4 * 1e6, INDUCTANCE * 1e6, "uH", 0.02);
    Ok(())
}

/// Of the coil above, in henries, by an integral over Bessel functions (`scripts/electric_known.py`).
const INDUCTANCE: f64 = 113.65e-6;

fn at(trace: &rev_zero_core::electric::Trace, t: f64, point: usize) -> f64 {
    let i = trace.seconds.partition_point(|s| *s < t).clamp(1, trace.seconds.len() - 1);
    let (a, b) = (trace.seconds[i - 1], trace.seconds[i]);
    let share = if b > a { (t - a) / (b - a) } else { 1.0 };
    trace.volts[i - 1][point] * (1.0 - share) + trace.volts[i][point] * share
}

/// E4.
fn circuits(table: &mut Table) -> Result<(), Refusal> {
    let e = |is: Is, a: usize, b: usize| Element { is, ends: [a, b] };
    let (r, c) = (1000.0, 1e-6);
    let fills = Circuit { points: 3, elements: vec![e(Is::Volts(Wave::Steady(5.0)), 1, 0), e(Is::Resistor(r), 1, 2), e(Is::Capacitor(c, 0.0), 2, 0)] };
    let trace = fills.run(5e-3, 1e-4)?;
    for t in [1e-3, 3e-3] {
        table.row(&format!("a capacitor after {} ms, {} moments", t * 1e3, trace.seconds.len()), at(&trace, t, 2), 5.0 * (1.0 - (-t / (r * c)).exp()), "V", 0.001);
    }
    table.must(&format!("    nobody is left to pay for {:.1e} of the energy", trace.unpaid), trace.unpaid < 1e-3);

    // 1 mH and 1 uF with 2 ohms ring at 5 kHz and die away.
    let (l, r) = (1e-3, 2.0);
    let rings = Circuit { points: 3, elements: vec![e(Is::Capacitor(c, 10.0), 1, 0), e(Is::Coil(l, 0.0), 1, 2), e(Is::Resistor(r), 2, 0)] };
    let trace = rings.run(2e-3, 1e-5)?;
    let (damp, turn) = (r / (2.0 * l), (1.0 / (l * c) - (r / (2.0 * l)).powi(2)).sqrt());
    let known = |t: f64| 10.0 * (-damp * t).exp() * ((turn * t).cos() + damp / turn * (turn * t).sin());
    let t = 8.0 * 2.0 * PI / turn;
    table.row(&format!("the eighth swing of a coil and a capacitor, {} moments", trace.seconds.len()), at(&trace, t, 1), known(t), "V", 0.01);
    table.must(&format!("    nobody is left to pay for {:.1e} of the energy", trace.unpaid), trace.unpaid < 1e-3);

    // A lamp: the current through it and its resistor has one value, by Lambert's function, here by halving.
    let (leak, softness) = (1e-18, 1.9);
    let lamp = Circuit { points: 3, elements: vec![e(Is::Volts(Wave::Steady(5.0)), 1, 0), e(Is::Resistor(1000.0), 1, 2), e(Is::Diode { leak, softness }, 2, 0)] };
    let trace = lamp.run(1e-3, 1e-4)?;
    let (mut low, mut high) = (0.0, 5.0f64);
    for _ in 0..200 {
        let v = 0.5 * (low + high);
        if leak * ((v / (softness * 0.025_865)).exp() - 1.0) < (5.0 - v) / 1000.0 { low = v } else { high = v }
    }
    table.row("a lamp's current", trace.amps.last().map_or(0.0, |a| a[2]) * 1e3, 5.0 - low, "mA", 0.001);

    // A square wave through a coil and a diode that lets the current go round: what a motor's switch sees.
    let square = Wave::Pulse { low: 0.0, high: 12.0, after: 0.0, on: 25e-6, edge: 1e-7, every: 50e-6 };
    let motor = Circuit {
        points: 4,
        elements: vec![
            e(Is::Volts(square), 1, 0),
            e(Is::Resistor(0.1), 1, 2),
            e(Is::Diode { leak: 1e-12, softness: 1.0 }, 0, 2),
            e(Is::Coil(1e-3, 0.0), 2, 3),
            e(Is::Resistor(6.0), 3, 0),
        ],
    };
    let trace = motor.run(2e-3, 1e-4)?;
    let late: Vec<_> = (0..trace.seconds.len() - 1).filter(|i| trace.seconds[*i] >= 1.5e-3).collect();
    let mean = late.iter().map(|i| 0.5 * (trace.amps[*i][3] + trace.amps[*i + 1][3]) * (trace.seconds[*i + 1] - trace.seconds[*i])).sum::<f64>() / 0.5e-3;
    // On average a coil has no volts over it.
    table.row(&format!("a motor on half its time, {} moments, {} redone", trace.seconds.len(), trace.redone), mean, 6.0 / 6.1, "A", 0.03);
    table.must(&format!("    nobody is left to pay for {:.1e} of the energy", trace.unpaid), trace.unpaid < 1e-3);
    Ok(())
}

/// Real things, for which nobody has a formula. What must hold for any of them is held to; the rest is for a person to read.
fn things(table: &mut Table) -> Result<(), Refusal> {
    // A touch pad: copper of 12 mm under 2 mm of plastic, with a grounded plate 1.6 mm of board below it, and a finger.
    let pad = block(&circle(0.006), None, 0.0, 0.0005);
    let (ground, board) = (slab([-0.012, -0.012, -0.0025], [0.012, 0.012, -0.0015]), slab([-0.012, -0.012, -0.0015], [0.012, 0.012, 0.0]));
    let cover = slab([-0.012, -0.012, 0.0005], [0.012, 0.012, 0.0025]);
    let mut finger = ball(0.007);
    finger.points.iter_mut().for_each(|p| p[2] += 0.0095);
    let holds = |touched: bool| -> Result<f64, Refusal> {
        let mut parts = vec![&pad, &ground, &board, &cover];
        let mut kinds = vec![
            Part::Conductor,
            Part::Conductor,
            Part::Insulator { permittivity: 4.4, breakdown: None },
            Part::Insulator { permittivity: 2.9, breakdown: Some(8.8e6) },
        ];
        if touched {
            parts.push(&finger);
            kinds.push(Part::Conductor);
        }
        let pad = Charged::new(Space::new(&parts, 0.0005, [0.006, 0.006, 0.004])?, &kinds, 1e-4, &Cpu, &Stop::default())?;
        Ok(pad.terminals.between[0][0] * 1e12)
    };
    let (free, touched) = (holds(false)?, holds(true)?);
    println!("  a touch pad holds {free:.3} pF, and {touched:.3} pF with a finger on it: {:+.1}%", 100.0 * (touched / free - 1.0));
    table.must("    a finger makes it hold more", touched > free * 1.01);

    // A steel sheet of 1 mm and one of 4 mm behind the same magnet. How well steel passes a weak field on differs from one
    // batch to the next.
    let own = magnet(0.0, 0.003);
    let steel = |thick: f64, gap: f64, permeability: f64| -> Result<f64, Refusal> {
        let sheet = slab([-0.012, -0.012, 0.003 + gap], [0.012, 0.012, 0.003 + gap + thick]);
        let kinds = [Kind::Magnet { remanence: [0.0, 0.0, 1.3], permeability: 1.05 }, Kind::Iron { permeability, saturation: Some(2.05) }];
        let catch = Magnets::new(Space::new(&[&own, &sheet], 0.0005, [0.004; 3])?, &kinds, &[], [0.0; 3], 1e-4, &Cpu, &Stop::default())?;
        Ok(catch.pull(0).ok_or(Refusal::Outside)?[2])
    };
    let pull = |thick: f64, gap: f64| steel(thick, gap, 1700.0);
    let (thin, thick, far) = (pull(0.001, 0.001)?, pull(0.004, 0.001)?, pull(0.004, 0.003)?);
    println!("  a magnetic catch pulls with {thick:.2} N at 1 mm and {far:.2} N at 3 mm; with a sheet of 1 mm, {thin:.2} N at 1 mm");
    table.must("    a thin sheet is full and pulls less, and so does a wide gap", thin < thick && far < thick);
    let (poor, good) = (steel(0.004, 0.001, 500.0)?, steel(0.004, 0.001, 2000.0)?);
    println!("  with steel that passes a weak field on 500 or 2000 times as well as air: {poor:.2} N and {good:.2} N");
    table.must("    which steel it is hardly matters at that gap", (poor / good - 1.0).abs() < 0.03);

    // The lamp on the board of the examples, fed with 5 V while its chip pulls it down.
    let mut board = Board::read(include_str!("../../content/examples/led-board/main.circuit.json")).ok_or(Refusal::Empty)?;
    board.feed("R1.1", Wave::Steady(5.0)).ok_or(Refusal::Outside)?;
    board.feed("U1.1", Wave::Steady(0.0)).ok_or(Refusal::Outside)?;
    let board = board.without_loose();
    let trace = board.circuit.run(1e-3, 1e-4)?;
    let lamp = board.names.iter().position(|n| n == "LED1").ok_or(Refusal::Empty)?;
    let amps = trace.amps.last().map_or(0.0, |a| a[lamp]);
    println!("  the lamp on the LED board gets {:.2} mA. {}", amps * 1e3, board.assumed.join(" "));
    table.must("    between what 1.5 V and 2.2 V over the lamp leave for 1000 ohms", (0.0028..0.0035).contains(&amps));
    Ok(())
}

fn refused(table: &mut Table) -> Result<(), Refusal> {
    let ask = |gap: f64| {
        let (one, other) = (slab([0.0; 3], [0.01, 0.01, 0.0023]), slab([0.0, 0.0, 0.0023 + gap], [0.01, 0.01, 0.004]));
        let near = Space::new(&[&one, &other], 0.001, [0.0; 3])?;
        Charged::new(near, &[Part::Conductor; 2], 1e-6, &Cpu, &Stop::default())
    };
    let near = ask(0.0002)?;
    table.row("a gap a fifth of a cube wide", -near.terminals.between[0][1] * 1e12, EPSILON * 1e-4 / 0.0002 * 1e12, "pF", 0.01);
    table.must("two conductors that touch are refused", ask(0.0).is_err());
    let alone = Circuit { points: 3, elements: vec![Element { is: Is::Amps(Wave::Steady(1.0)), ends: [1, 2] }, Element { is: Is::Resistor(1.0), ends: [1, 2] }] };
    table.must("a circuit that floats is refused", alone.run(1.0, 1e-4).is_err());
    Ok(())
}

fn main() -> Result<(), Refusal> {
    let mut table = Table { failed: false, since: Instant::now() };
    println!("  {:<58} {:>11} {:>11}", "what", "measured", "known");
    let only = std::env::args().nth(1).unwrap_or_default();
    let is = |name: &str| only.is_empty() || only == name;
    if is("charge") {
        cable(&mut table, 0.0005)?;
        cable(&mut table, 0.00025)?;
        alone(&mut table, 0.005)?;
        alone(&mut table, 0.010)?;
        plates(&mut table)?;
    }
    if is("current") {
        step(&mut table, 0.001)?;
        askew(&mut table, 0.001)?;
        askew(&mut table, 0.0005)?;
        warm(&mut table)?;
    }
    if is("magnet") {
        disc(&mut table, 0.0005)?;
        askew_disc(&mut table)?;
        pulls(&mut table, 0.0005)?;
        full_iron(&mut table)?;
        coil(&mut table)?;
    }
    if is("circuit") {
        circuits(&mut table)?;
    }
    if is("things") {
        things(&mut table)?;
    }
    if is("refused") {
        refused(&mut table)?;
    }
    if table.failed {
        eprintln!("An answer left its band (marked with !).");
        std::process::exit(1);
    }
    Ok(())
}
