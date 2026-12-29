//! What the check says about answers that are right, rough and wrong, and whether it counts as the proof does. Fails
//! when a bound is crossed, when it is too wide to be of use, or when a sum differs.
//!
//! `cargo run --release -p rev-zero-analysis --example checked -- ../specs/analysis/corpus`
//!
//! `--write` before the folder writes the problems of the corpus anew. Lean then writes what each must give:
//! `node tools/formal/src/cli.ts update apps/rev-zero` from the repository's root.

use std::{fs, path::Path, time::Instant};

use rev_zero_analysis::{Answer, Cpu, Fill, Film, Grid, Held, Load, Physics, Problem, Refusal, Stop, Values, check, reading, recount, solve};

/// A shape given by a formula, asked at 64 points of each cube.
fn part(cells: [u32; 3], side: f64, physics: Physics, material: Values, inside: impl Fn([f64; 3]) -> bool) -> Problem {
    let grid = Grid { cells, side, origin: [0.0; 3] };
    let mut fill = Fill::default();
    for cube in 0..cells.iter().product() {
        let at = grid.cube_place(cube).map(f64::from);
        let point = |n: u32| [n % 4, n / 4 % 4, n / 16].map(|v| (f64::from(v) + 0.5) / 4.0);
        let full = (0..64).filter(|n| inside(std::array::from_fn(|x| (at[x] + point(*n)[x]) * side))).count();
        if full > 0 {
            fill.cubes.push(cube);
            fill.full.push(full as f32 / 64.0);
        }
    }
    Problem { grid, fill, region: vec![], physics, material: vec![material], held: vec![], loads: vec![], film: vec![] }
}

/// Three stiffnesses and three shears (yz, zx, xy), with a little of each pull felt across.
fn wood(young: [f64; 3], shear: [f64; 3]) -> Values {
    let across = 0.25 * young[1].min(young[2]);
    Values::Solid(std::array::from_fn(|i| {
        std::array::from_fn(|j| match (i == j, i < 3 && j < 3) {
            (true, true) => young[i],
            (true, false) => shear[i - 3],
            (false, true) => across,
            (false, false) => 0.0,
        })
    }))
}

fn layers(along: f64, across: f64) -> Values {
    wood([along, along, across], [0.3 * across, 0.3 * across, 0.38 * along])
}

/// The same material turned about y.
fn turned(material: &Values, by: f64) -> Values {
    let Values::Solid(m) = material else { return *material };
    let (s, c) = by.sin_cos();
    // Strains in the material's own directions, from those along the grid.
    let r = [
        [c * c, 0.0, s * s, 0.0, -c * s, 0.0],
        [0.0, 1.0, 0.0, 0.0, 0.0, 0.0],
        [s * s, 0.0, c * c, 0.0, c * s, 0.0],
        [0.0, 0.0, 0.0, c, 0.0, s],
        [2.0 * c * s, 0.0, -2.0 * c * s, 0.0, c * c - s * s, 0.0],
        [0.0, 0.0, 0.0, -s, 0.0, c],
    ];
    Values::Solid(std::array::from_fn(|i| {
        std::array::from_fn(|j| {
            let part = |i: usize, j: usize| (0..6).flat_map(|a| (0..6).map(move |b| r[a][i] * m[a][b] * r[b][j])).sum::<f64>();
            0.5 * (part(i, j) + part(j, i))
        })
    }))
}

/// The nodes of a part whose place, counted in cubes, fits.
fn nodes(p: &Problem, fits: impl Fn([u32; 3]) -> bool) -> Vec<u32> {
    p.nodes().into_iter().filter(|n| fits(p.grid.node_place(*n))).collect()
}

fn hold(p: &mut Problem, at: &[u32], axes: &[u8], value: f64) {
    p.held.extend(at.iter().flat_map(|node| axes.iter().map(move |axis| Held { node: *node, axis: *axis, value })));
}

/// Shares a load out among nodes.
fn push(p: &mut Problem, at: &[u32], axis: u8, all: f64) {
    p.loads.extend(at.iter().map(|node| Load { node: *node, axis, amount: all / at.len() as f64 }));
}

struct Report {
    failed: bool,
}

impl Report {
    fn must(&mut self, what: &str, holds: bool) {
        if !holds {
            self.failed = true;
            println!("! {what}");
        }
    }

    /// Asks for a right and a rough answer and spoils the right one. The truth has to stay inside all bounds.
    fn part(&mut self, what: &str, p: &Problem, tight: f64) -> Result<(), Refusal> {
        let fine = solve(p, None, 1e-7, &Cpu, &Stop::default())?;
        let start = Instant::now();
        let best = check(p, &fine)?;
        let time = start.elapsed().as_secs_f64();
        let off = best.off().unwrap_or(f64::INFINITY);
        println!("  {what}: {} values, off by {:.4}% at most, checked in {time:.3} s", fine.field.len(), 100.0 * off);
        self.must("the bounds of a right answer are too wide", off <= tight);
        self.must("the whole numbers are too rough", best.rounded < 2e-6);

        let rough = solve(p, None, 1e-3, &Cpu, &Stop::default())?;
        let spoil = |by: &dyn Fn(usize, f64) -> f64| Answer { field: fine.field.iter().enumerate().map(|(i, v)| by(i, *v)).collect(), ..fine.clone() };
        let largest = fine.field.iter().fold(0.0, |m: f64, v| m.max(v.abs()));
        let answers = [
            ("rough", rough),
            ("a tenth too large", spoil(&|_, v| 1.1 * v)),
            ("wrong at one place", spoil(&|i, v| if i == fine.field.len() / 2 { v + 0.1 * largest } else { v })),
            ("nothing at all", spoil(&|_, _| 0.0)),
        ];
        // One reading: the value where the load is largest, or else in the middle.
        let axes = p.physics.values();
        let at = p.loads.iter().max_by(|a, b| a.amount.abs().total_cmp(&b.amount.abs())).map_or((fine.nodes[fine.nodes.len() / 2], 0), |l| (l.node, l.axis));
        let read = |a: &Answer| a.at(at.0).map_or(f64::NAN, |v| v[usize::from(at.1) % axes]);
        let mut probe = p.clone();
        probe.loads = vec![Load { node: at.0, axis: at.1, amount: 1.0 }];
        probe.held.iter_mut().for_each(|h| h.value = 0.0);
        probe.film.iter_mut().for_each(|f| f.toward = 0.0);
        let probed = check(&probe, &solve(&probe, None, 1e-7, &Cpu, &Stop::default())?)?;
        let sure = reading(&best, &probed).unwrap_or(f64::INFINITY);
        println!("      one reading: {:.6e}, off by {:.4}% at most", read(&fine), 100.0 * sure / read(&fine).abs());
        self.must("the bound of a reading is too wide", sure <= 20.0 * tight * read(&fine).abs());
        for (how, answer) in answers {
            let found = check(p, &answer)?;
            let most = found.most.unwrap_or(f64::INFINITY);
            // The right answer's own bounds are as good as the truth here.
            let inside = found.least <= best.most.unwrap_or(f64::INFINITY) && most >= best.least;
            self.must(&format!("{how}: the truth is outside the bounds"), inside);
            if let Some(by) = reading(&found, &probed) {
                self.must(&format!("{how}: the reading is further off than it can be"), (read(&answer) - read(&fine)).abs() <= by + sure);
            }
            let off = found.off().map_or("nobody knows how far".into(), |v| format!("{:.3}%", 100.0 * v));
            println!("      {how}: off by {off}");
            self.must(&format!("{how}: this passes for a right answer"), how == "rough" || found.off().is_none_or(|v| v > 0.02));
        }
        Ok(())
    }
}

fn parts(report: &mut Report) -> Result<(), Refusal> {
    let (steel, aluminium) = (Values::stiff(210e9, 0.3), Values::stiff(68.9e9, 0.33));
    let mut bar = part([40, 4, 4], 0.0025, Physics::Solid, steel, |_| true);
    let (wall, end) = (nodes(&bar, |at| at[0] == 0), nodes(&bar, |at| at[0] == 40));
    hold(&mut bar, &wall, &[0, 1, 2], 0.0);
    push(&mut bar, &end, 2, -100.0);
    report.part("a steel bar bends", &bar, 1e-3)?;

    // Every cube on its surface is cut, some to a crumb.
    let (sin, cos) = 0.35f64.sin_cos();
    let mut askew = part([54, 6, 26], 0.002, Physics::Solid, steel, |p| {
        let (along, up) = (cos * p[0] + sin * (p[2] - 0.004), -sin * p[0] + cos * (p[2] - 0.004));
        (0.0..0.1).contains(&along) && (0.0..0.01).contains(&up) && p[1] > 0.001 && p[1] < 0.011
    });
    let (wall, end) = (nodes(&askew, |at| at[0] <= 2), nodes(&askew, |at| at[0] >= 47));
    hold(&mut askew, &wall, &[0, 1, 2], 0.0);
    push(&mut askew, &end, 2, -100.0);
    report.part("the bar askew to the grid", &askew, 0.02)?;

    let mut bracket = part([60, 60, 40], 0.001, Physics::Solid, aluminium, |p| p[0] < 0.006 || p[1] < 0.006);
    let (wall, shelf) = (nodes(&bracket, |at| at[0] == 0), nodes(&bracket, |at| at[1] == 6 && at[0] > 6));
    hold(&mut bracket, &wall, &[0, 1, 2], 0.0);
    push(&mut bracket, &shelf, 1, -300.0);
    report.part("a wall bracket, 300 N", &bracket, 1e-3)?;

    let mut plate = part([80, 40, 2], 0.0015, Physics::Solid, steel, |p| (p[0] - 0.06).hypot(p[1] - 0.03) > 0.006);
    for (x, pull) in [(0, -1000.0), (80, 1000.0)] {
        let end = nodes(&plate, |at| at[0] == x);
        push(&mut plate, &end, 0, pull);
    }
    for (at, axes) in [([0, 0, 0], &[0, 1, 2][..]), ([80, 0, 0], &[1, 2]), ([0, 40, 0], &[2])] {
        let node = plate.grid.node(at);
        hold(&mut plate, &[node], axes, 0.0);
    }
    report.part("a plate with a hole, held at three corners", &plate, 1e-3)?;

    let ribs = |p: [f64; 3]| p[1] < 0.004 || (p[0] * 1000.0) as u32 % 5 == 2;
    let mut sink = part([20, 60, 20], 0.001, Physics::Flux, Values::conducting(167.0), ribs);
    let (chip, air) = (nodes(&sink, |at| at[1] == 0), nodes(&sink, |at| at[1] >= 4));
    push(&mut sink, &chip, 0, 15.0);
    sink.film = air.iter().map(|node| Film { node: *node, axis: 0, pull: 20e-6, toward: 25.0 }).collect();
    report.part("a heat sink in air of 25 degrees", &sink, 2e-3)?;

    let mut wall = part([20, 60, 20], 0.001, Physics::Flux, Values::conducting(167.0), ribs);
    for (y, value) in [(0, 100.0), (60, 20.0)] {
        let side = nodes(&wall, |at| at[1] == y);
        hold(&mut wall, &side, &[0], value);
    }
    report.part("heat between two temperatures", &wall, 2e-3)?;

    // Printed flat and stood up askew: a third less stiff across its layers, which lie along no face of a cube.
    let mut printed = bar;
    printed.material = vec![turned(&layers(3.5e9, 2.3e9), 0.4)];
    report.part("a printed bar with its layers askew", &printed, 1e-3)?;

    // Pine: along the grain it is twenty times as stiff as across.
    let mut pine = bracket;
    pine.material = vec![wood([10e9, 0.8e9, 0.5e9], [0.03e9, 0.6e9, 0.7e9])];
    report.part("the bracket in pine", &pine, 2e-2)?;

    // Carbon in a plate: heat runs along it, and hardly through it.
    let (c, s) = (0.5f64.cos(), 0.5f64.sin());
    let mut carbon = wall;
    carbon.material = vec![Values::Flux([[40.0 * c * c + s * s, 39.0 * c * s, 0.0], [39.0 * c * s, 40.0 * s * s + c * c, 0.0], [0.0, 0.0, 5.0]])];
    report.part("heat along the fibres of a plate", &carbon, 2e-2)?;

    // What gives energy from nothing has no bounds, and never gets as far as a check.
    let mut unsound = pine.clone();
    let Values::Solid(m) = &mut unsound.material[0] else { return Err(Refusal::Empty) };
    (m[0][1], m[1][0]) = (9e9, 9e9);
    let answer = Answer { nodes: unsound.nodes(), field: vec![0.0; unsound.nodes().len() * 3], steps: 0, residual: 1.0 };
    report.must("a material that gives energy from nothing is refused", check(&unsound, &answer).is_err());
    Ok(())
}

/// Small problems with answers and shares of every kind, right or not: what counts is that both count alike.
fn write(folder: &Path) -> Result<(), Box<dyn std::error::Error>> {
    let mut seed = 7u64;
    let mut dice = move || {
        seed = seed.wrapping_mul(6_364_136_223_846_793_005).wrapping_add(1_442_695_040_888_963_407);
        (seed >> 40) as f64 / f64::from(1u32 << 24) - 0.5
    };
    let mut any = |p: &Problem, size: f64| {
        let nodes = p.nodes();
        let field = (0..nodes.len() * p.physics.values()).map(|_| size * dice()).collect();
        Answer { nodes, field, steps: 0, residual: 1.0 }
    };
    let mut solid = part([3, 2, 1], 0.01, Physics::Solid, Values::stiff(210e9, 0.3), |p| p[0] < 0.01 || p[1] < 0.013);
    solid.material.push(Values::stiff(3e9, -0.2));
    solid.region = solid.fill.cubes.iter().map(|c| (c % 2) as u8).collect();
    let (wall, end) = (nodes(&solid, |at| at[0] == 0), nodes(&solid, |at| at[0] == 3));
    push(&mut solid, &end, 1, -30.0);
    let mut sprung = solid.clone();
    hold(&mut solid, &wall, &[0, 1, 2], 0.0);
    sprung.film = wall.iter().flat_map(|node| [0, 1, 2].map(|axis| Film { node: *node, axis, pull: 1e6 * f64::from(*node + 1), toward: 1e-5 })).collect();
    let mut warm = part([2, 2, 2], 0.01, Physics::Flux, Values::conducting(0.2), |p| p[0] + p[1] + p[2] < 0.045);
    let (cold, side) = (nodes(&warm, |at| at[0] == 0), nodes(&warm, |at| at[1] == 0));
    hold(&mut warm, &cold, &[0], 21.5);
    warm.film = side.iter().map(|node| Film { node: *node, axis: 0, pull: 1e-3 / f64::from(*node + 1), toward: 40.0 }).collect();

    let solids = [
        recount::write(&solid, &solve(&solid, None, 1e-6, &Cpu, &Stop::default())?)?,
        recount::write(&solid, &any(&solid, 1e-4))?,
        recount::write(&sprung, &any(&sprung, 1e-4))?,
    ];
    let warms = [recount::write(&warm, &solve(&warm, None, 1e-6, &Cpu, &Stop::default())?)?, recount::write(&warm, &any(&warm, 50.0))?];
    // One force more at a corner: that cube no longer balances. One less of the load: the shares no longer add up. A
    // flow into a film that is not there.
    let spoil = |text: &str, line: char, from_end: usize, by: i64| {
        let mut lines: Vec<String> = text.lines().map(String::from).collect();
        let at = lines.iter().rposition(|l| l.starts_with(line)).unwrap_or(0);
        let mut words: Vec<String> = lines[at].split(' ').map(String::from).collect();
        let word = words.len() - from_end;
        words[word] = (words[word].parse::<i64>().unwrap_or(0) + by).to_string();
        lines[at] = words.join(" ");
        lines.join("\n") + "\n"
    };
    let wrong = [spoil(&solids[1], 'C', 1, 2), spoil(&solids[1], 'S', 5, 1), spoil(&solids[1], 'S', 1, 1), spoil(&warms[1], 'C', 3, -1), spoil(&warms[1], 'S', 5, -1)];
    // Materials of every kind in whole numbers: alike in all directions, layered, askew, with nothing left at zero.
    let rounded = |v: &Values, by: f64| match v {
        Values::Solid(m) => Values::Solid(m.map(|row| row.map(|v| (v * by).round()))),
        Values::Flux(m) => Values::Flux(m.map(|row| row.map(|v| (v * by).round()))),
    };
    let mut every = [[0.0; 6]; 6];
    for i in 0..6 {
        for j in 0..=i {
            (every[i][j], every[j][i]) = (60.0 * dice(), 60.0 * dice());
            every[j][i] = every[i][j];
        }
        every[i][i] += 300.0;
    }
    let materials = [
        rounded(&Values::stiff(210.0, 0.3), 1.0),
        rounded(&layers(3500.0, 2300.0), 1.0),
        rounded(&turned(&layers(3500.0, 2300.0), 0.4), 1.0),
        rounded(&wood([10e3, 800.0, 500.0], [30.0, 600.0, 700.0]), 1.0),
        rounded(&Values::Solid(every), 1.0),
        Values::conducting(167.0),
        Values::Flux([[31.0, -11.0, 5.0], [-11.0, 12.0, 2.0], [5.0, 2.0, 7.0]]),
    ];
    let tables: Option<Vec<String>> = materials.iter().flat_map(|m| [recount::write_tables(m, 1.0), recount::write_tables(m, 1.0 - 1e-9)]).collect();
    fs::create_dir_all(folder)?;
    fs::write(folder.join("tables.trace"), tables.ok_or("a material has no tables")?.concat())?;
    fs::write(folder.join("solid.trace"), solids.concat())?;
    fs::write(folder.join("flux.trace"), warms.concat())?;
    fs::write(folder.join("wrong.trace"), wrong.concat())?;
    Ok(())
}

fn compare(report: &mut Report, folder: &Path) -> Result<(), Box<dyn std::error::Error>> {
    let mut many = 0;
    for name in ["solid", "flux", "wrong", "tables"] {
        let ours = recount::read(&fs::read_to_string(folder.join(name).with_extension("trace"))?).ok_or("a problem in the corpus cannot be read")?;
        let proved = fs::read_to_string(folder.join(name).with_extension("expected"))?;
        report.must(&format!("{name}: Lean counts something else"), ours == proved);
        let refused = ours.lines().filter(|l| *l == "none").count();
        report.must(&format!("{name}: refused {refused}"), refused == if name == "wrong" { 5 } else { 0 });
        if name == "tables" {
            let [enough, little] = ["P enough", "P too little"].map(|what| ours.lines().filter(|l| *l == what).count());
            println!("  the tables of {enough} materials are those that Lean finds, and what pays for them is enough");
            report.must("a price that is too low passes", enough == little && enough > 0);
        }
        many += ours.lines().filter(|l| l.starts_with('W')).count() + refused;
    }
    println!("  {many} problems counted as Lean counts them");
    Ok(())
}

fn main() -> Result<(), Box<dyn std::error::Error>> {
    let words: Vec<String> = std::env::args().skip(1).collect();
    let mut report = Report { failed: false };
    match &words[..] {
        [flag, folder] if flag == "--write" => return write(Path::new(folder)),
        [folder] => {
            compare(&mut report, Path::new(folder))?;
            parts(&mut report)?;
        }
        _ => return Err("name the folder of the corpus".into()),
    }
    if report.failed { Err("A check failed (marked with !).".into()) } else { Ok(()) }
}
