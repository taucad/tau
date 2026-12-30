//! Heat against answers that are known from formulas, from surfaces of triangles as a real part's are. Fails when one
//! leaves its band.
//!
//! `cargo run --release --example heat`

use std::f64::consts::PI;

use rev_zero_core::{
    analysis::{Answer, Cpu, Fill, Grid, Held, Mesh, Physics, Problem, Refusal, Stop, Values, Warmth, fill, grows, inside, join, solve, spread, warmth},
    heat::{self, Melts, Radiating, Work},
};

type Rings = Vec<Vec<[f64; 2]>>;
type Done = Result<(), Refusal>;

/// Flat outlines pulled up along z. Every ring runs with the solid on its left, and `caps` are the triangles inside.
fn block(rings: &Rings, caps: &[[usize; 3]], height: f64) -> Mesh {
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
    block(&vec![vec![[0.0, 0.0], [x, 0.0], [x, y], [0.0, y]]], &[[0, 1, 2], [0, 2, 3]], z)
}

/// A pipe round z.
fn pipe(inner: f64, outer: f64, height: f64, n: usize) -> Mesh {
    let circle = |r: f64| (0..n).map(move |i| 2.0 * PI * i as f64 / n as f64).map(move |a| [r * a.cos(), r * a.sin()]).collect::<Vec<_>>();
    let caps: Vec<_> = (0..n).flat_map(|i| [[i, (i + 1) % n, 2 * n - 1 - (i + 1) % n], [i, 2 * n - 1 - (i + 1) % n, 2 * n - 1 - i]]).collect();
    block(&vec![circle(outer), circle(inner).into_iter().rev().collect()], &caps, height)
}

fn ball(radius: f64, n: u32) -> Mesh {
    let mut points = vec![];
    for j in 0..=n {
        for i in 0..2 * n {
            let (up, round) = (PI * f64::from(j) / f64::from(n), PI * f64::from(i) / f64::from(n));
            points.push([radius * up.sin() * round.cos(), radius * up.sin() * round.sin(), radius * up.cos()]);
        }
    }
    let at = |j: u32, i: u32| j * 2 * n + i % (2 * n);
    let triangles = (0..n).flat_map(|j| (0..2 * n).flat_map(move |i| [[at(j, i), at(j + 1, i), at(j + 1, i + 1)], [at(j, i), at(j + 1, i + 1), at(j, i + 1)]]));
    Mesh { points, triangles: triangles.collect() }
}

fn shifted(mut mesh: Mesh, by: [f64; 3]) -> Mesh {
    mesh.points.iter_mut().for_each(|p| (0..3).for_each(|x| p[x] += by[x]));
    mesh
}

fn turned(mut mesh: Mesh) -> Mesh {
    mesh.triangles.iter_mut().for_each(|t| t.reverse());
    mesh
}

fn both(one: &Mesh, other: &Mesh) -> Mesh {
    let n = one.points.len() as u32;
    Mesh {
        points: [&one.points[..], &other.points].concat(),
        triangles: one.triangles.iter().copied().chain(other.triangles.iter().map(|t| t.map(|c| c + n))).collect(),
    }
}

/// The triangles whose every corner is on some face, as a surface of their own.
fn on(mesh: &Mesh, face: impl Fn([f64; 3]) -> bool) -> Mesh {
    let all = |t: &&[u32; 3]| t.iter().all(|c| face(mesh.points[*c as usize]));
    Mesh { points: mesh.points.clone(), triangles: mesh.triangles.iter().filter(all).copied().collect() }
}

fn grid(mesh: &Mesh, side: f64) -> Result<Grid, Refusal> {
    let bound = |pick: fn(f64, f64) -> f64, from: f64| mesh.points.iter().fold([from; 3], |b, p| std::array::from_fn(|x| pick(b[x], p[x])));
    Grid::round(bound(f64::min, f64::INFINITY), bound(f64::max, f64::NEG_INFINITY), side)
}

fn blank(grid: Grid, fill: Fill, material: Values) -> Problem {
    let physics = if matches!(material, Values::Solid(_)) { Physics::Solid } else { Physics::Flux };
    Problem { grid, fill, region: vec![], physics, material: vec![material], held: vec![], loads: vec![], film: vec![] }
}

fn of(mesh: &Mesh, side: f64, conducts: f64) -> Result<Problem, Refusal> {
    let grid = grid(mesh, side)?;
    Ok(blank(grid, fill(mesh, &grid)?, Values::conducting(conducts)))
}

fn shares(p: &Problem, surface: &Mesh) -> Result<Vec<rev_zero_core::analysis::Share>, Refusal> {
    spread(surface, &(0..surface.triangles.len() as u32).collect::<Vec<_>>(), &p.grid, &p.fill)
}

fn even(p: &Problem, degrees: f64) -> Answer {
    let nodes = p.nodes();
    Answer { field: vec![degrees; nodes.len()], nodes, steps: 0, residual: 0.0 }
}

fn value(answer: &Answer, node: u32) -> f64 {
    answer.at(node).map_or(f64::NAN, |v| v[0])
}

struct Table {
    failed: bool,
    stop: Stop,
}

impl Table {
    fn work(&self, good: f64) -> Work<'_> {
        Work { runner: &Cpu, stop: &self.stop, good }
    }

    fn row(&mut self, what: &str, got: f64, known: f64, unit: &str, band: f64) {
        let off = got / known - 1.0;
        let fine = off.abs() <= band;
        self.failed |= !fine;
        println!("{} {what:<70} {got:>11.5} {known:>11.5} {unit:<5} {:>+6.2}% of {:.1}%", if fine { ' ' } else { '!' }, 100.0 * off, 100.0 * band);
    }

    fn must(&mut self, what: &str, holds: bool) {
        self.failed |= !holds;
        println!("{} {what}", if holds { ' ' } else { '!' });
    }
}

/// H1. A heat sink of aluminium with ten fins and a chip of 20 W under all of its base, in moving air.
fn heat_sink(table: &mut Table, side: f64, band: f64) -> Done {
    let (fins, thick, gap, tall, base, long) = (10, 0.002, 0.004, 0.025, 0.004, 0.05);
    let wide = f64::from(fins) * (thick + gap) - gap;
    let (mut outline, mut caps) = (vec![[0.0, 0.0], [wide, 0.0]], vec![]);
    for i in (0..fins).rev() {
        let x = f64::from(i) * (thick + gap);
        outline.extend([[x + thick, base], [x + thick, base + tall], [x, base + tall], [x, base]]);
    }
    let top = |i: usize| 2 + 4 * i;
    for i in 0..fins as usize {
        caps.extend([[top(i), top(i) + 1, top(i) + 2], [top(i), top(i) + 2, top(i) + 3]]);
        caps.push([0, top(i), top(i) + 3]);
        if i > 0 {
            caps.push([0, top(i) - 1, top(i)]);
        }
    }
    // The first fin ends over the corner, so the right side of the base goes with it.
    caps.push([0, 1, 2]);
    outline.dedup();
    let mesh = block(&vec![outline], &caps, long);
    let (conducts, air, watts) = (167.0, 50.0, 20.0);
    let mut p = of(&mesh, side, conducts)?;
    let volume = (wide * base + f64::from(fins) * thick * tall) * long;
    table.row("    its volume", p.fill.volume(&p.grid) * 1e6, volume * 1e6, "cm3", 1e-3);
    p.loads = heat::warmed(&shares(&p, &on(&mesh, |q| q[1] < 1e-9))?, watts);
    // The fins and what is between them. The rest is wrapped up, as the formula has it.
    let cooled = on(&mesh, |q| q[1] > base - 1e-9);
    let open = Mesh { triangles: cooled.triangles.iter().filter(|t| !t.iter().all(|c| cooled.points[*c as usize][2] < 1e-9) && !t.iter().all(|c| cooled.points[*c as usize][2] > long - 1e-9)).copied().collect(), ..cooled };
    p.film = heat::films(&shares(&p, &open)?, air, 25.0);
    let answer = heat::steady(&p, None, table.work(1e-7))?;
    let warm = p.loads.iter().map(|l| l.amount * value(&answer, l.node)).sum::<f64>() / watts - 25.0;
    let (m, l) = ((2.0 * air / (conducts * thick)).sqrt(), tall + thick / 2.0);
    let fin = (m * l).tanh() / (m * l) * 2.0 * l * long;
    let free = air * (f64::from(fins) * fin + f64::from(fins - 1) * gap * long);
    let known = watts / free + watts * base / (conducts * wide * long);
    table.row(&format!("H1 a heat sink under a chip, cubes of {} mm, {} steps", side * 1e3, answer.steps), warm, known, "K", band);
    table.must("    what goes in comes out", heat::imbalance(&p, &answer) < 1e-6);

    // The bound on every temperature holds against a much better answer, also for answers that are wrong on purpose.
    let mut limits = heat::bound(&p, table.work(1e-7))?.ok_or(Refusal::Empty)?;
    let acts: Vec<f64> = p.loads_on(&answer.nodes)?.iter().zip(p.films_on(&answer.nodes)?.1).map(|(l, f)| l + f).collect();
    let best = heat::steady(&p, None, table.work(1e-11))?;
    let truly = |a: &Answer| a.field.iter().zip(&best.field).map(|(a, b)| (a - b).abs()).collect::<Vec<_>>();
    let rough = heat::steady(&p, None, table.work(1e-2))?;
    let mut spoiled = best.clone();
    spoiled.field[1000] += 0.5;
    for (what, a) in [("a good answer", &answer), ("a rough one", &rough), ("a spoiled one", &spoiled)] {
        let (off, real) = (limits.off(&acts, a, table.work(1e-7))?, truly(a));
        let most = |v: &[f64]| v.iter().copied().fold(0.0, f64::max);
        table.must(&format!("    {what} is off by {:.1e} K, and by {:.1e} K at most", most(&real), most(&off)), off.iter().zip(&real).all(|(o, r)| r <= o));
    }
    Ok(())
}

/// Wood that is warmed at one end and cooled all round, with its grain at a slant to the grid: the bound for a material that
/// conducts better one way than another, against a much better answer.
fn slanted(table: &mut Table, times: f64) -> Done {
    let mesh = bar(0.03, 0.02, 0.01);
    let mut p = of(&mesh, 0.001, 1.0)?;
    // Across the grain 0.15 W/(m K), and `times` as much along it, which runs up from one corner to the other.
    let across = 0.15;
    let more = across * (times - 1.0) / 3.0;
    p.material = vec![Values::Flux(std::array::from_fn(|i| std::array::from_fn(|j| if i == j { across + more } else { more })))];
    p.loads = heat::warmed(&shares(&p, &on(&mesh, |q| q[0] < 1e-9))?, 0.2);
    p.film = heat::films(&shares(&p, &mesh)?, 10.0, 20.0);
    table.must("a material that conducts better along its grain has no bound over time", heat::bound(&p, table.work(1e-7))?.is_none());
    let mut limits = heat::bound_at_rest(&p, table.work(1e-7))?.ok_or(Refusal::Empty)?;
    let nodes = p.nodes();
    let acts: Vec<f64> = p.loads_on(&nodes)?.iter().zip(p.films_on(&nodes)?.1).map(|(l, f)| l + f).collect();
    let best = heat::steady(&p, None, table.work(1e-11))?;
    let mut spoiled = best.clone();
    spoiled.field[1000] += 0.5;
    for (what, a) in [("a good answer", heat::steady(&p, None, table.work(1e-7))?), ("a rough one", heat::steady(&p, None, table.work(1e-2))?), ("a spoiled one", spoiled)] {
        let off = limits.off(&acts, &a, table.work(1e-2))?;
        let real: Vec<f64> = a.field.iter().zip(&best.field).map(|(a, b)| (a - b).abs()).collect();
        let most = |v: &[f64]| v.iter().copied().fold(0.0, f64::max);
        let line = format!("    {times} times as well along the grain: {what} is off by {:.1e} K, and by {:.1e} K at most", most(&real), most(&off));
        table.must(&line, off.iter().zip(&real).all(|(o, r)| r <= o));
    }
    // A law that costs nothing one way has none.
    p.material = vec![Values::Flux([[1.0, 1.0, 0.0], [1.0, 1.0, 0.0], [0.0, 0.0, 1.0]])];
    table.must("    a law that costs nothing one way has no bound", !matches!(heat::bound_at_rest(&p, table.work(1e-7)), Ok(Some(_))));
    Ok(())
}

/// H1. The wall of a pipe with both of its round faces kept at a temperature. Q6 is the same sum: water that seeps out
/// of a well.
fn pipe_kept(table: &mut Table, side: f64, band: f64) -> Done {
    let long = 2.0 * side;
    let mesh = pipe(0.01, 0.02, long, 256);
    let mut p = of(&mesh, side, 1.0)?;
    let wall = |radius: f64| on(&mesh, move |q| (q[0].hypot(q[1]) - radius).abs() < 1e-6);
    p.film = [heat::kept(&wall(0.01), &p, 100.0)?, heat::kept(&wall(0.02), &p, 0.0)?].concat();
    let answer = heat::steady(&p, None, table.work(1e-7))?;
    let given: f64 = p.film.iter().filter(|f| f.toward > 0.0).map(|f| f.pull * (f.toward - value(&answer, f.node))).sum();
    table.row(&format!("H1 a pipe kept at two temperatures, cubes of {} mm", side * 1e3), given / long, 2.0 * PI * 100.0 / 2f64.ln(), "W/m", band);
    Ok(())
}

/// Two faces of a wall that is thinner than two cubes, each kept at a temperature.
fn thin(table: &mut Table, thick: f64) -> Done {
    let mesh = bar(0.02, 0.02, thick);
    let mut p = of(&mesh, 0.001, 10.0)?;
    p.film = [heat::kept(&on(&mesh, |q| q[2] < 1e-9), &p, 100.0)?, heat::kept(&on(&mesh, |q| q[2] > thick - 1e-9), &p, 0.0)?].concat();
    let answer = heat::steady(&p, None, table.work(1e-8))?;
    let given: f64 = p.film.iter().filter(|f| f.toward > 0.0).map(|f| f.pull * (f.toward - value(&answer, f.node))).sum();
    table.row(&format!("    a wall of {} mm in cubes of 1 mm", thick * 1e3), given, 100.0 * 10.0 * 4e-4 / thick, "W", 0.03);
    Ok(())
}

/// As good as the one in libm where it is used here (Abramowitz and Stegun, 7.1.26: off by 1.5e-7 at most).
fn erf(x: f64) -> f64 {
    let t = 1.0 / (1.0 + 0.327_591_1 * x);
    1.0 - t * (0.254_829_592 + t * (-0.284_496_736 + t * (1.421_413_741 + t * (-1.453_152_027 + t * 1.061_405_429)))) * (-x * x).exp()
}

/// H2. The wall of a mug, so thick that the other side does not feel it yet, when hot tea is poured in.
fn wall_warms(table: &mut Table) -> Done {
    let (deep, side) = (0.03, 0.0005);
    let mesh = bar(deep, 0.001, 0.001);
    // Stoneware, about.
    let (conducts, stores) = (1.5, 2000.0 * 840.0);
    let mut p = of(&mesh, side, conducts)?;
    p.film = heat::kept(&on(&mesh, |q| q[0] < 1e-9), &p, 90.0)?;
    let seconds = 60.0;
    let start = even(&p, 20.0);
    let end = heat::follow(&p, &[stores], start.clone(), &heat::step_sizes(seconds, 80), false, table.work(1e-7), &mut |_| {})?;
    let along = 2.0 * (conducts / stores * seconds).sqrt();
    for cubes in [6u32, 12, 24] {
        let x = f64::from(cubes) * side;
        let known = 90.0 - 70.0 * erf(x / along);
        table.row(&format!("H2 a wall after a minute, {} mm deep, {} steps in all", x * 1e3, end.warm.steps), value(&end.warm, p.grid.node([cubes, 0, 0])), known, "°C", 0.03);
    }
    let taken = heat::stored(&p, &[stores], &start, &end.warm)?;
    let known = 2.0 * 70.0 * (conducts * stores * seconds / PI).sqrt() * 1e-6;
    table.row("    the heat that went in", taken, known, "J", 0.03);

    // A block in air, so small that it is equally warm throughout.
    let mesh = bar(0.01, 0.01, 0.01);
    let mut p = of(&mesh, 0.002, 167.0)?;
    let stores = 2700.0 * 896.0;
    p.film = heat::films(&shares(&p, &mesh)?, 20.0, 20.0);
    let (mut most, mut before) = (f64::NEG_INFINITY, f64::INFINITY);
    let mut falls = true;
    let end = heat::follow(&p, &[stores], even(&p, 90.0), &heat::step_sizes(300.0, 60), true, table.work(1e-8), &mut |m| {
        let now = m.warm.field.iter().copied().fold(f64::NEG_INFINITY, f64::max);
        falls &= now <= before + 1e-6;
        most = most.max(now);
        before = now;
    })?;
    let known = 20.0 + 70.0 * (-20.0f64 * 6e-4 * 300.0 / (stores * 1e-6)).exp();
    table.row("H2 a small block after five minutes in air", value(&end.warm, 0), known, "°C", 0.03);
    table.must("    it was never warmer than at the start, and cooled all the time", falls && most <= 90.0 + 1e-6);
    Ok(())
}

/// H3. A bar of steel between two walls, warmed at one end and cooled at the other: heat first, then the stress of it.
fn stress(table: &mut Table) -> Done {
    let (young, growth) = (210e9, 12e-6);
    let mesh = bar(0.04, 0.008, 0.008);
    let mut p = of(&mesh, 0.002, 42.5)?;
    let ends = |x: f64| on(&mesh, move |q| (q[0] - x).abs() < 1e-9);
    p.film = [heat::kept(&ends(0.0), &p, 120.0)?, heat::kept(&ends(0.04), &p, 20.0)?].concat();
    let warm = heat::steady(&p, None, table.work(1e-9))?;
    let mut s = blank(p.grid, p.fill.clone(), Values::stiff(young, 0.3));
    let nodes = s.nodes();
    let hold = |axis: u8, on: fn([f64; 3]) -> bool| nodes.iter().filter(move |n| on(p.grid.at(**n))).map(move |n| Held { node: *n, axis, value: 0.0 });
    s.held = hold(0, |q| q[0] < 1e-9 || q[0] > 0.0399).chain(hold(1, |q| q[1] < 1e-9)).chain(hold(2, |q| q[2] < 1e-9)).collect();
    let above = Warmth { above: Answer { field: warm.field.iter().map(|t| t - 20.0).collect(), ..warm }, growth: vec![grows(growth)] };
    s.loads = warmth(&s, &above)?;
    let bent = solve(&s, None, 1e-8, &Cpu, &table.stop)?;
    let stress = inside(&s, &bent, Some(&above))?;
    // Across the middle, where the ends are far.
    let mid: Vec<f64> = s.fill.cubes.iter().zip(&stress).filter(|(c, _)| s.grid.cube_place(**c)[0] == 10).map(|(_, s)| -s[0]).collect();
    table.row("H3 a held bar, warm at one end, is pressed", mid.iter().sum::<f64>() / mid.len() as f64 / 1e6, young * growth * 50.0 / 1e6, "MPa", 0.03);
    Ok(())
}

/// H5. Two square plates across a gap, both black, in a cold room; and one ball inside another, both grey.
fn radiation(table: &mut Table) -> Done {
    let (wide, thick, gap, side) = (0.1, 0.004, 0.02, 0.002);
    let (low, high) = (bar(wide, wide, thick), shifted(bar(wide, wide, thick), [0.0, 0.0, thick + gap]));
    let mut p = of(&both(&low, &high), side, 400.0)?;
    let (hot, cold) = (on(&low, |q| q[2] < 1e-9), on(&high, |q| q[2] > 2.0 * thick + gap - 1e-9));
    let (faces, backs) = ([on(&low, |q| q[2] > thick - 1e-9), on(&high, |q| q[2] < thick + gap + 1e-9)], [(hot, 500.0), (cold, 20.0)]);
    for (back, degrees) in &backs {
        p.film.extend(heat::films(&shares(&p, back)?, 1e5, *degrees));
    }
    let black = faces.each_ref().map(|surface| Radiating { surface, emits: 1.0 });
    let out = heat::radiate(&p, &black, -273.0, None, table.work(1e-8))?;
    let x: f64 = wide / gap;
    let root = (1.0 + x * x).sqrt();
    let view = 2.0 / (PI * x * x) * (((1.0 + x * x).powi(2) / (1.0 + 2.0 * x * x)).sqrt().ln() + 2.0 * x * root * (x / root).atan() - 2.0 * x * x.atan());
    let fourth = |t: f64| 5.670_374e-8 * (t + 273.15f64).powi(4) * wide * wide;
    let warm = |p: &Problem, surface: &Mesh, a: &Answer| -> Result<f64, Refusal> {
        let s = shares(p, surface)?;
        Ok(s.iter().map(|s| s.area * value(a, s.node)).sum::<f64>() / s.iter().map(|s| s.area).sum::<f64>())
    };
    let (t1, t2) = (warm(&p, &faces[0], &out.warm)?, warm(&p, &faces[1], &out.warm)?);
    table.row("H5 what a plate gives off, some to another", out.gives[0], fourth(t1) - view * fourth(t2), "W", 0.05);
    table.row("    what the other one gives off, less what it gets", -out.gives[1], view * fourth(t1) - fourth(t2), "W", 0.05);

    let (inner, outer, side) = (0.01, 0.02, 0.001);
    let (core, hollow) = (ball(inner, 32), turned(ball(outer, 48)));
    let shell = both(&ball(outer + 0.004, 48), &hollow);
    let mut p = of(&both(&core, &shell), side, 50.0)?;
    let watts = 5.0;
    p.loads = heat::made(&p, &p.fill.cubes.iter().map(|c| if p.grid.at(p.grid.corners(*c)[0]).iter().map(|v| (v + side / 2.0).powi(2)).sum::<f64>().sqrt() < 0.015 { 1.0 } else { 0.0 }).collect::<Vec<_>>())?;
    let all: f64 = p.loads.iter().map(|l| l.amount).sum();
    p.loads.iter_mut().for_each(|l| l.amount *= watts / all);
    p.film = heat::films(&shares(&p, &ball(outer + 0.004, 48))?, 200.0, 20.0);
    let (e1, e2) = (0.8, 0.5);
    let out = heat::radiate(&p, &[Radiating { surface: &core, emits: e1 }, Radiating { surface: &hollow, emits: e2 }], 20.0, None, table.work(1e-8))?;
    let (t1, t2) = (warm(&p, &core, &out.warm)?, warm(&p, &hollow, &out.warm)?);
    let area = 4.0 * PI * inner * inner;
    let resists = (1.0 / e1 + (inner / outer).powi(2) * (1.0 / e2 - 1.0)) / (area * 5.670_374e-8);
    let known = (watts * resists + (t2 + 273.15f64).powi(4)).powf(0.25) - 273.15;
    table.row(&format!("H5 a ball of 5 W inside another, both grey, {} steps", out.warm.steps), t1, known, "°C", 0.05);
    println!("      the ball gives {} W, the other takes {} W", out.gives[0], -out.gives[1]);
    table.must("    all that the ball gives off arrives at the other", (out.gives[0] + out.gives[1]).abs() < 1e-6 * watts && (out.gives[0] / watts - 1.0).abs() < 1e-3);

    // A part and its room equally warm: nothing happens.
    p.loads.clear();
    let rest = heat::radiate(&p, &[Radiating { surface: &core, emits: e1 }, Radiating { surface: &hollow, emits: e2 }], 20.0, None, table.work(1e-8))?;
    table.must("    without heat nothing gets warmer than the room", rest.warm.field.iter().all(|t| (t - 20.0).abs() < 1e-6));
    Ok(())
}

/// H6. Water in an ice mould, just before it freezes, with one side at -20 °C.
fn ice(table: &mut Table) -> Done {
    let (deep, side) = (0.02, 0.0005);
    let mesh = bar(deep, 0.001, 0.001);
    let mut p = of(&mesh, side, 2.22)?;
    p.film = heat::kept(&on(&mesh, |q| q[0] < 1e-9), &p, -20.0)?;
    // Ice at 0 °C, with the density of water, because nothing moves here.
    let water = Melts { at: 0.0, takes: 333.6e3 * 1000.0, stores: [2050.0 * 1000.0, 4217.0 * 1000.0], liquid: 0.561 };
    let seconds = 600.0;
    let mut start = even(&p, 0.03);
    start.field.iter_mut().for_each(|t| *t = 0.02);
    let end = heat::melt(&p, &[heat::Keeps { stores: 0.0, melts: Some(water) }], &start, seconds / 60.0, 60, table.work(1e-7), &mut |_| {})?;
    let ice: f64 = end.warm.nodes.iter().zip(&end.liquid).map(|(n, l)| {
        let edges = if p.grid.node_place(*n)[0] == 0 || p.grid.node_place(*n)[0] == p.grid.cells[0] { 0.5 } else { 1.0 };
        edges * (1.0 - l)
    }).sum::<f64>() * side / 9.0;
    // Stefan's front: l exp(l^2) erf(l) is what cooling takes, compared with freezing.
    let share = 20.0 * water.stores[0] / water.takes / PI.sqrt();
    let l = (0..60).fold((0.0, 2.0), |(a, b): (f64, f64), _| {
        let m = (a + b) / 2.0;
        if m * (m * m).exp() * erf(m) < share { (m, b) } else { (a, m) }
    }).0;
    let known = 2.0 * l * (2.22 / water.stores[0] * seconds).sqrt();
    table.row(&format!("H6 ice after ten minutes, {} rounds", end.rounds), ice * 1e3, known * 1e3, "mm", 0.05);
    Ok(())
}

/// Q6. Water that seeps down through sand and then gravel in a pot, one after the other.
fn seepage(table: &mut Table) -> Done {
    let (sand, gravel) = (bar(0.02, 0.02, 0.03), shifted(bar(0.02, 0.02, 0.02), [0.0, 0.0, 0.03]));
    let whole = grid(&both(&sand, &gravel), 0.002)?;
    let (fill, region) = join(&[fill(&sand, &whole)?, fill(&gravel, &whole)?])?;
    let water = 1.0016e-3;
    let through = [(0.0004, 0.4), (0.003, 0.4)].map(|(grain, open)| heat::seeps(grain, open) / water);
    let mut p = blank(whole, fill, Values::conducting(through[0]));
    (p.region, p.material) = (region, through.map(Values::conducting).to_vec());
    // 5 cm of water stand on it, and its own weight pulls: 10 cm in all from the top to the open bottom.
    let head = 998.21 * 9.81 * 0.1;
    p.film = [heat::kept(&on(&gravel, |q| q[2] > 0.0499), &p, head)?, heat::kept(&on(&sand, |q| q[2] < 1e-9), &p, 0.0)?].concat();
    let answer = heat::steady(&p, None, table.work(1e-9))?;
    let flows: f64 = p.film.iter().filter(|f| f.toward > 0.0).map(|f| f.pull * (f.toward - value(&answer, f.node))).sum();
    let known = head * 4e-4 / (0.03 / through[0] + 0.02 / through[1]);
    table.row("Q6 water through sand and gravel", flows * 1e6, known * 1e6, "ml/s", 0.03);
    Ok(())
}

fn main() -> Done {
    let mut table = Table { failed: false, stop: Stop::default() };
    println!("  {:<70} {:>11} {:>11}", "what", "measured", "known");
    heat_sink(&mut table, 0.001, 0.03)?;
    heat_sink(&mut table, 0.0005, 0.03)?;
    // Five cubes for the wall are few.
    pipe_kept(&mut table, 0.002, 0.04)?;
    pipe_kept(&mut table, 0.001, 0.03)?;
    pipe_kept(&mut table, 0.0005, 0.01)?;
    slanted(&mut table, 3.0)?;
    slanted(&mut table, 20.0)?;
    for thick in [0.0008, 0.001, 0.0015, 0.002, 0.0025, 0.003, 0.0047] {
        thin(&mut table, thick)?;
    }
    wall_warms(&mut table)?;
    stress(&mut table)?;
    radiation(&mut table)?;
    ice(&mut table)?;
    seepage(&mut table)?;
    if table.failed {
        eprintln!("An answer left its band (marked with !).");
        std::process::exit(1);
    }
    Ok(())
}
