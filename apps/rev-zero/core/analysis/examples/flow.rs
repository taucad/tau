//! Flows whose answer is known, from formulas and published measurements. Fails when one leaves its band.
//!
//! `cargo run --release -p rev-zero-analysis --example flow`, with names after `--` for some of them.

use rev_zero_analysis::{
    Mesh, Refusal, Stop,
    flow::{Gives, Rising, STILL_AIR, AIR, Duct, Flow, Fluid, Opening, Setup, Side, Stream, Streamed, heat::{Heat, Warmth}},
};
use std::{f64::consts::PI, time::Instant};

const AROUND: [Side; 2] = [Side::Around; 2];
const WALLS: [Side; 2] = [Side::Wall; 2];

struct Table {
    missed: usize,
}

impl Table {
    fn row(&mut self, what: &str, got: f64, known: f64, band: f64) {
        let off = got / known - 1.0;
        let held = off.abs() <= band;
        self.missed += usize::from(!held);
        println!("{what:<58} {got:>9.4} {known:>9.4} {:>+7.2}%{}", 100.0 * off, if held { "" } else { "  outside its band" });
    }
}

/// How full each square is of what `inside` says, for a slice one cube deep.
fn slice(size: [usize; 3], inside: impl Fn(f64, f64) -> bool) -> Vec<f32> {
    let fine = 16;
    (0..size[0] * size[1] * size[2])
        .map(|c| {
            let (x, y) = ((c % size[0]) as f64, (c / size[0] % size[1]) as f64);
            let at = |i: usize| (i as f64 + 0.5) / fine as f64;
            let hits = (0..fine * fine).filter(|i| inside(x + at(i % fine), y + at(i / fine))).count();
            hits as f32 / (fine * fine) as f32
        })
        .collect()
}

/// Water pushed through a round pipe, 16 cubes across (Hagen and Poiseuille).
fn pipe(table: &mut Table) {
    let (radius, tau, fastest) = (8.0f64, 0.8f32, 0.04);
    let viscosity = (f64::from(tau) - 0.5) / 3.0;
    let push = 4.0 * viscosity * fastest / (radius * radius);
    let size = [20, 20, 1];
    let fill = slice(size, |x, y| (x - 10.0).hypot(y - 10.0) > radius);
    let mut flow = Flow::new(&Setup {
        size,
        sides: [AROUND; 3],
        fill: Some(&fill),
        part: None,
        wall: &|_, _, _| [0.0; 3],
        tau,
        push: [0.0, 0.0, push as f32],
        whirls: 0.0,
        start: &|_| [0.0; 3],
    });
    (0..1500).for_each(|_| flow.step());
    let through: f64 = (0..400)
        .map(|c| [c % 20, c / 20, 0])
        .filter(|p| flow.is_free(*p))
        .map(|p| f64::from(flow.moments(p).1[2]) * f64::from(1.0 - fill[flow.cell(p)]))
        .sum();
    table.row("a round pipe: how much goes through", through, PI * radius.powi(4) * push / 8.0 / viscosity, 0.03);
}

/// A post between walls (Schäfer and Turek, 1996, cases 2D-1 and 2D-2; the middle of the bounds they give).
fn post(table: &mut Table, reynolds: f64) {
    let across = 20.0f64;
    let size = [440, 82, 1];
    let mean = if reynolds > 50.0 { 0.04 } else { 0.0667 };
    let viscosity = mean * across / reynolds;
    let fill = slice(size, |x, y| (x - 40.0).hypot(y - 40.0) < 10.0);
    let wall = |axis: usize, far: bool, p: [usize; 3]| {
        let y = (p[1] as f64 + 0.5) / 82.0;
        [if axis == 0 && !far { (6.0 * mean * y * (1.0 - y)) as f32 } else { 0.0 }, 0.0, 0.0]
    };
    let mut flow = Flow::new(&Setup {
        size,
        sides: [[Side::Wall, Side::Out], WALLS, AROUND],
        fill: Some(&fill),
        part: None,
        wall: &wall,
        tau: (3.0 * viscosity + 0.5) as f32,
        push: [0.0; 3],
        whirls: 0.0,
        start: &|_| [mean as f32, 0.0, 0.0],
    });
    let share = 2.0 / (mean * mean * across);
    let times = if reynolds > 50.0 { 50.0 } else { 15.0 };
    let steps = (times * across / mean) as usize;
    let felt: Vec<[f64; 2]> = (0..steps)
        .map(|_| {
            flow.step();
            [flow.force[1][0] * share, flow.force[1][1] * share]
        })
        .collect();
    if reynolds < 50.0 {
        table.row("a post between walls, Reynolds number 20: drag", felt[steps - 1][0], 5.58, 0.05);
        let books = flow.balance();
        table.row("    drag, counted by what the water lost", 1.0 + books.momentum[0] * share / felt[steps - 1][0], 1.0, 0.001);
        return;
    }
    let late = &felt[steps * 7 / 10..];
    let middle = late.iter().map(|f| f[1]).sum::<f64>() / late.len() as f64;
    let ups: Vec<usize> = (1..late.len()).filter(|i| late[i - 1][1] < middle && late[*i][1] >= middle).collect();
    let often = (ups.len() - 1) as f64 / (ups[ups.len() - 1] - ups[0]) as f64;
    table.row("the same, Reynolds number 100: how often whirls leave", often * across / mean, 0.30, 0.05);
    table.row("    greatest drag", late.iter().map(|f| f[0]).fold(0.0, f64::max), 3.23, 0.05);
}

/// Air in a square room, warm on one side and cool on the other (de Vahl Davis, 1983).
fn room(table: &mut Table) {
    let (high, rayleigh, prandtl, speed) = (48usize, 1e5f64, 0.71f64, 0.1f64);
    let viscosity = speed * high as f64 * (prandtl / rayleigh).sqrt();
    let spread = viscosity / prandtl;
    let sides = [WALLS, WALLS, AROUND];
    let mut flow = Flow::new(&Setup {
        size: [high, high, 1],
        sides,
        fill: None,
        part: None,
        wall: &|_, _, _| [0.0; 3],
        tau: (3.0 * viscosity + 0.5) as f32,
        push: [0.0; 3],
        whirls: 0.0,
        start: &|_| [0.0; 3],
    });
    let warmth = |side| match side {
        0 => Warmth::Held(0.5),
        1 => Warmth::Held(-0.5),
        _ => Warmth::Shut,
    };
    let mut heat = Heat::new(&flow, sides, None, &warmth, spread as f32, [0.0, (speed * speed / high as f64) as f32, 0.0]);
    for _ in 0..24_000 {
        heat.step(&flow);
        flow.step_with(Some(&heat));
    }
    table.row("a room with a warm wall: heat that the air carries", heat.gave[0] / spread, 4.519, 0.05);
    table.row("    what the cool wall takes", -heat.gave[1] / heat.gave[0], 1.0, 0.002);
}

fn ball(width: f64) -> Mesh {
    let (rings, many) = (32u32, 64u32);
    let mut points = vec![[0.0, 0.0, -0.5 * width], [0.0, 0.0, 0.5 * width]];
    for i in 1..rings {
        let tilt = PI * f64::from(i) / f64::from(rings);
        for j in 0..many {
            let turn = 2.0 * PI * f64::from(j) / f64::from(many);
            points.push([tilt.sin() * turn.cos(), tilt.sin() * turn.sin(), -tilt.cos()].map(|x| 0.5 * width * x));
        }
    }
    let at = |i: u32, j: u32| 2 + (i - 1) * many + j % many;
    let mut triangles = vec![];
    for j in 0..many {
        triangles.push([0, at(1, j + 1), at(1, j)]);
        triangles.push([1, at(rings - 1, j), at(rings - 1, j + 1)]);
        for i in 1..rings - 1 {
            triangles.extend([[at(i, j), at(i, j + 1), at(i + 1, j + 1)], [at(i, j), at(i + 1, j + 1), at(i + 1, j)]]);
        }
    }
    Mesh { points, triangles }
}

fn cube(width: f64) -> Mesh {
    let points = (0..8).map(|c| [c & 1, c >> 1 & 1, c >> 2 & 1].map(|x| f64::from(x) * width)).collect();
    let triangles = vec![
        [0, 2, 3], [0, 3, 1], [4, 5, 7], [4, 7, 6], [0, 1, 5], [0, 5, 4],
        [2, 6, 7], [2, 7, 3], [0, 4, 6], [0, 6, 2], [1, 3, 7], [1, 7, 5],
    ];
    Mesh { points, triangles }
}

fn told(what: &str, s: &Streamed) {
    println!(
        "  {what}: {:?}, {} cubes across, {} steps, settled {}, {:.4}% of the drag and {:.4}% of the air unaccounted for",
        s.choice.kind, s.choice.across, s.steps, s.settled, 100.0 * s.unaccounted[0], 100.0 * s.unaccounted[1]
    );
}

/// A ball of 10 mm in oil, from triangles, in a stream across the axes of its drawing (the curve of Clift, Grace and Weber, 1978).
fn slow_ball(table: &mut Table) -> Result<(), Refusal> {
    let oil = Fluid { density: 900.0, viscosity: 2.5e-4, sound: 1450.0 };
    let part = ball(0.01);
    let s = Stream { part: &part, fluid: oil, speed: [0.0, 0.6, 0.8], sharp: false, cubes: 4_000_000 }.run(&Stop::default())?;
    told("the ball", &s);
    table.row("a ball, Reynolds number 40: drag", s.coefficient, 0.6 * (1.0 + 0.1935 * 40f64.powf(0.6305)), 0.05);
    table.row("    its force points along the stream", s.force[1] / s.force[2], 0.75, 0.02);
    Ok(())
}

/// A tube of triangles, 12 mm outside and 10 inside, along x.
fn tube(long: f64) -> Mesh {
    let many = 64u32;
    let mut points = vec![];
    for x in [0.0, long] {
        for radius in [0.006, 0.005] {
            for j in 0..many {
                let turn = 2.0 * PI * f64::from(j) / f64::from(many);
                points.push([x, radius * turn.cos(), radius * turn.sin()]);
            }
        }
    }
    let at = |ring: u32, j: u32| ring * many + j % many;
    let mut triangles = vec![];
    for j in 0..many {
        // Rings: 0 outside and 1 inside at the start, 2 and 3 at the end. The solid is between them.
        for [a, b] in [[0, 2], [3, 1], [1, 0], [2, 3]] {
            triangles.extend([[at(a, j), at(a, j + 1), at(b, j + 1)], [at(a, j), at(b, j + 1), at(b, j)]]);
        }
    }
    // Seen from outside every triangle has to run anticlockwise.
    let triangles = triangles.into_iter().map(|[a, b, c]| [a, c, b]).collect();
    Mesh { points, triangles }
}

/// Oil through a tube of 30 mm (Hagen and Poiseuille). The straight pieces before it let the flow take its shape.
fn duct(table: &mut Table) -> Result<(), Refusal> {
    let oil = Fluid { density: 900.0, viscosity: 1e-4, sound: 1450.0 };
    let part = tube(0.03);
    let pushed = 1e-5;
    let ends = [
        Opening { at: [0.0, 0.0, 0.0], pushed: Some(pushed) },
        Opening { at: [0.03, 0.0, 0.0], pushed: None },
    ];
    let d = Duct { part: &part, fluid: oil, openings: &ends, cubes: 1_000_000 }.run(&Stop::default())?;
    println!("  the tube: Reynolds number {:.1}, {} cubes across, {} steps, settled {}", d.reynolds, d.across, d.steps, d.settled);
    let known = 8.0 * 900.0 * 1e-4 * 0.03 * pushed / (PI * 0.005f64.powi(4));
    table.row("oil through a tube: pressure it costs, Pa", d.pressure[0], known, 0.05);
    table.row("    what comes out of what goes in", -d.through[1] / d.through[0], 1.0, 0.005);
    table.row("    what goes in, cubic cm a second", d.through[0] * 1e6, pushed * 1e6, 0.01);
    let shut = Duct { part: &part, fluid: oil, openings: &[ends[0], Opening { at: [0.015, 0.006, 0.0], pushed: None }], cubes: 1_000_000 };
    let refused = matches!(shut.run(&Stop::default()), Err(Refusal::Blocked | Refusal::Leaks(_)));
    table.missed += usize::from(!refused);
    println!("  an opening where there is none is {}", if refused { "refused" } else { "NOT REFUSED" });
    Ok(())
}

/// Does the steps outside of the stream, as a graphics processor does, and hands back only what the links felt.
fn led(stream: &Stream) -> Result<Streamed, Refusal> {
    let mut run = stream.begin()?;
    let mut elsewhere = run.flow().clone();
    while let Some(batch) = run.next() {
        let mut felt = vec![0.0f32; elsewhere.record().links.len()];
        for _ in 0..batch.steps {
            let r = elsewhere.record();
            for (felt, l) in felt.iter_mut().zip(r.links) {
                let [gone, second] = l.from.map(|place| r.now[place as usize]);
                *felt += gone + l.mix[0] * gone + l.mix[1] * second + l.add;
            }
            elsewhere.step();
        }
        run.take(batch.steps, &felt)?;
    }
    run.finish(elsewhere.record().now.to_vec())
}

/// A box of 0.1 m in a wind of 15 m/s, face on. Measured: 1.05 (Hoerner, 1951).
fn fast_cube(table: &mut Table) -> Result<(), Refusal> {
    let part = cube(0.1);
    let s = Stream { part: &part, fluid: AIR, speed: [15.0, 0.0, 0.0], sharp: true, cubes: 260_000 }.run(&Stop::default())?;
    told("the box", &s);
    table.row("a box in the wind, Reynolds number 100,000: drag", s.coefficient, 1.05, 0.20);
    let front = s.pressure_at(&[[0.0, 0.05, 0.05]])[0].map_or(0.0, f64::from);
    table.row("    pressure where the air comes to rest, of the wind's own", front / (0.5 * AIR.density * 225.0), 1.0, 0.10);
    // Led from outside, as a graphics processor would: the same steps, and so the same drag.
    let led = led(&Stream { part: &part, fluid: AIR, speed: [15.0, 0.0, 0.0], sharp: true, cubes: 260_000 })?;
    table.row("    the same, with the steps done elsewhere", led.coefficient, s.coefficient, 1e-5);
    let known = 1.05 * 0.5 * AIR.density * 225.0 * 0.01;
    println!("  it says {:.2} to {:.2} N; measured {known:.2} N", s.drag[0], s.drag[2]);
    table.missed += usize::from(!(s.drag[0]..=s.drag[2]).contains(&known));
    Ok(())
}

/// A ball of 20 mm, 10 K warmer than the air (Churchill's curve through what was measured).
fn warm_ball(table: &mut Table) -> Result<(), Refusal> {
    let (part, width, kelvins) = (ball(0.02), 0.02, 10.0);
    let r = Rising { parts: &[(&part, Gives::Warmer(kelvins))], air: STILL_AIR, up: [0.0, 0.0, 1.0], gap: None, cubes: 1 << 20 }
        .run(&Stop::default())?;
    println!("  the warm ball: Rayleigh number {:.0}, {} cubes across, {} steps, settled {}", r.rayleigh, r.across, r.steps, r.settled);
    let known = 2.0 + 0.589 * r.rayleigh.powf(0.25) / (1.0 + (0.469f64 / 0.7145).powf(9.0 / 16.0)).powf(4.0 / 9.0);
    let got = r.parts[0].watts / (PI * width * kelvins * STILL_AIR.conducts);
    table.row("a warm ball in still air: heat it gives off", got, known, 0.05);
    Ok(())
}

fn slab(low: [f64; 3], high: [f64; 3]) -> Mesh {
    let mut slab = cube(1.0);
    for p in &mut slab.points {
        *p = std::array::from_fn(|a| low[a] + p[a] * (high[a] - low[a]));
    }
    slab
}

/// A lamp of 0.3 W in a shade with a vent of 12 mm below and above. Nobody measured it; it only shows what comes out.
fn lamp(_: &mut Table) -> Result<(), Refusal> {
    let (bulb, [r, i, v, z]) = (ball(0.02), [0.019, 0.016, 0.006, 0.022]);
    let mut shade = vec![
        slab([-r, -r, -z], [-i, r, z]),
        slab([i, -r, -z], [r, r, z]),
        slab([-i, -r, -z], [i, -i, z]),
        slab([-i, i, -z], [i, r, z]),
    ];
    for [low, high] in [[-z, -z + 0.003], [z - 0.003, z]] {
        shade.extend([slab([-i, -i, low], [-v, i, high]), slab([v, -i, low], [i, i, high])]);
    }
    let mut parts = vec![(&bulb, Gives::Watts(0.3))];
    parts.extend(shade.iter().map(|w| (w, Gives::Nothing)));
    let r = Rising { parts: &parts, air: STILL_AIR, up: [0.0, 0.0, 1.0], gap: Some(0.012), cubes: 1 << 20 }.run(&Stop::default())?;
    println!(
        "  a lamp with vents: the bulb is {:.0} K warmer than the air, {:.0} K at its hottest; {} steps, settled {}",
        r.parts[0].mean, r.parts[0].hottest, r.steps, r.settled
    );
    Ok(())
}

/// What it must not answer.
fn refused(table: &mut Table) {
    let part = cube(0.1);
    let ask = |speed: f64, cubes: u64| {
        Stream { part: &part, fluid: AIR, speed: [speed, 0.0, 0.0], sharp: true, cubes }.run(&Stop::default()).err()
    };
    let warm = |cubes: u64| {
        Rising { parts: &[(&part, Gives::Warmer(10.0))], air: STILL_AIR, up: [0.0, 0.0, 1.0], gap: None, cubes }.run(&Stop::default()).err()
    };
    for (what, got, want) in [
        ("a wind of 200 m/s", ask(200.0, 1 << 22), Refusal::TooFast),
        ("a box of cubes that is too small", ask(15.0, 1000), Refusal::TooLarge),
        ("a warm part in too few cubes", warm(1000), Refusal::TooLarge),
        ("no wind", ask(0.0, 1 << 22), Refusal::Unusable("the speed")),
    ] {
        let held = got.as_ref() == Some(&want);
        table.missed += usize::from(!held);
        println!("{what:<58} {}", if held { "refused" } else { "NOT REFUSED" });
    }
}

fn main() -> Result<(), Refusal> {
    let names: Vec<String> = std::env::args().skip(1).collect();
    let wanted = |name: &str| names.is_empty() || names.iter().any(|n| n == name);
    let mut table = Table { missed: 0 };
    println!("{:<58} {:>9} {:>9} {:>8}", "", "got", "known", "off");
    type Case = fn(&mut Table) -> Result<(), Refusal>;
    let cases: [(&str, Case); 9] = [
        ("pipe", |t| {
            pipe(t);
            Ok(())
        }),
        ("post", |t| {
            post(t, 20.0);
            Ok(())
        }),
        ("whirls", |t| {
            post(t, 100.0);
            Ok(())
        }),
        ("room", |t| {
            room(t);
            Ok(())
        }),
        ("duct", duct),
        ("ball", slow_ball),
        ("warm", warm_ball),
        ("box", fast_cube),
        ("refused", |t| {
            refused(t);
            Ok(())
        }),
    ];
    for (name, case) in cases {
        if wanted(name) {
            let start = Instant::now();
            case(&mut table)?;
            println!("  {:.1} s", start.elapsed().as_secs_f64());
        }
    }
    // Half a minute, and nothing to compare it with, so only when asked for.
    if names.iter().any(|n| n == "lamp") {
        lamp(&mut table)?;
    }
    if table.missed > 0 {
        eprintln!("{} outside their band", table.missed);
        std::process::exit(1);
    }
    Ok(())
}
