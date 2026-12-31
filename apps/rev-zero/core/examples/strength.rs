//! Whether parts hold, against formulas. Fails when an answer leaves its band.
//!
//! `cargo run --release --example strength`

use std::time::Instant;

use rev_zero_core::{
    StrengthState,
    analysis::{Body, Cpu, Grid, Mesh, Refusal, Stop, Touch},
    materials::material,
    strength::{Across, GivesWay, Hardest, Lasts, Loaded, Made, Pull, Strength, Stuff, Work},
};

const UP: [f64; 3] = [0.0, 0.0, 1.0];

struct Table {
    failed: bool,
}

impl Table {
    fn row(&mut self, what: &str, got: f64, known: f64, unit: &str, band: f64) {
        let off = got / known - 1.0;
        let fine = off.abs() <= band;
        self.failed |= !fine;
        let mark = if fine { ' ' } else { '!' };
        println!("{mark} {what:<62} {got:>10.4} {known:>10.4} {unit:<4} {:>+7.2}% of {}%", 100.0 * off, 100.0 * band);
    }

    fn must(&mut self, what: &str, holds: bool) {
        self.failed |= !holds;
        println!("{} {what}", if holds { ' ' } else { '!' });
    }
}

/// A block from 0 to its size, each face of so many squares.
fn block(size: [f64; 3], many: u32) -> Mesh {
    let mut mesh = Mesh::default();
    for face in 0..6 {
        let (axis, is_far) = (face / 2, face % 2 == 1);
        let first = mesh.points.len() as u32;
        for j in 0..=many {
            for i in 0..=many {
                let mut p = [0.0; 3];
                p[axis] = if is_far { size[axis] } else { 0.0 };
                p[(axis + 1) % 3] = size[(axis + 1) % 3] * f64::from(i) / f64::from(many);
                p[(axis + 2) % 3] = size[(axis + 2) % 3] * f64::from(j) / f64::from(many);
                mesh.points.push(p);
            }
        }
        for j in 0..many {
            for i in 0..many {
                let a = first + j * (many + 1) + i;
                let [b, c, d] = [a + 1, a + many + 2, a + many + 1];
                mesh.triangles.extend(if is_far { [[a, b, c], [a, c, d]] } else { [[a, c, b], [a, d, c]] });
            }
        }
    }
    mesh
}

/// The triangles whose corners are all on a face, and how large they are together.
fn on(mesh: &Mesh, face: impl Fn([f64; 3]) -> bool) -> (Vec<u32>, f64) {
    let is_on = |t: &&[u32; 3]| t.iter().all(|c| face(mesh.points[*c as usize]));
    let all: Vec<u32> = (0..mesh.triangles.len() as u32).filter(|t| is_on(&&mesh.triangles[*t as usize])).collect();
    let area = all.iter().map(|t| {
        let [a, b, c] = mesh.triangles[*t as usize].map(|c| mesh.points[c as usize]);
        let (u, v): ([f64; 3], [f64; 3]) = (std::array::from_fn(|x| b[x] - a[x]), std::array::from_fn(|x| c[x] - a[x]));
        (0..3).map(|x| (u[(x + 1) % 3] * v[(x + 2) % 3] - u[(x + 2) % 3] * v[(x + 1) % 3]).powi(2)).sum::<f64>().sqrt() / 2.0
    });
    (all.clone(), area.sum())
}

fn push(mesh: &Mesh, newtons: [f64; 3], face: impl Fn([f64; 3]) -> bool) -> Pull {
    let (triangles, area) = on(mesh, face);
    Pull { on: triangles.into_iter().map(|t| (t, Touch { pull: newtons.map(|n| n / area), ..Touch::default() })).collect(), body: Body::default() }
}

type Hold<'a> = ([bool; 3], &'a dyn Fn([f64; 3]) -> bool);

fn part(mesh: Mesh, stuff: Stuff, holds: &[Hold], loads: Vec<Pull>) -> Loaded {
    let mut held = vec![[false; 3]; mesh.triangles.len()];
    for (how, face) in holds {
        on(&mesh, face).0.into_iter().for_each(|t| held[t as usize] = *how);
    }
    Loaded { mesh, stuff, held, loads, heated: None, swing: None, riders: vec![] }
}

fn work(stop: &Stop, good: f64) -> Work<'_> {
    Work { runner: &Cpu, stop, good, settled: 0.03 }
}

fn grid(mesh: &Mesh, side: f64) -> Result<Grid, Refusal> {
    let bound = |pick: fn(f64, f64) -> f64, from: f64| mesh.points.iter().fold([from; 3], |b, p| std::array::from_fn(|x| pick(b[x], p[x])));
    Grid::round(bound(f64::min, f64::INFINITY), bound(f64::max, f64::NEG_INFINITY), side)
}

fn holds(part: Loaded, side: f64, times: &[f64]) -> Result<Strength, Refusal> {
    let stop = Stop::default();
    let on = grid(&part.mesh, side)?;
    part.ready(on, work(&stop, 1e-4))?.mix(times, work(&stop, 1e-4))
}

fn hardest(strength: &Strength) -> Result<&Hardest, Refusal> {
    strength.hardest.as_ref().ok_or(Refusal::Empty)
}

fn stuff(id: &str) -> Result<Stuff, Refusal> {
    material(id).and_then(|m| Stuff::new(m, UP, [1.0, 0.0, 0.0])).ok_or(Refusal::Unusable("a material"))
}

/// F2 and F1: a wall hook, taken as a bar of 60 x 8 x 8 mm held at the wall. It starts to stay bent when the stress at
/// the wall, force times length over the section, reaches the yield strength.
fn hook(table: &mut Table) -> Result<(), Refusal> {
    let size = [0.06, 0.008, 0.008];
    let mesh = block(size, 8);
    let stuff = stuff("aluminium-6061-t6")?;
    let yields = stuff.yields.ok_or(Refusal::Unusable("a material"))?;
    let load = push(&mesh, [0.0, 0.0, -100.0], |p| p[0] > size[0] - 1e-9);
    let section = size[1] * size[2].powi(2) / 6.0;
    let known = yields * section / size[0];
    let bends = 100.0 * size[0].powi(3) / (3.0 * stuff.young * size[1] * size[2].powi(3) / 12.0) + 1.2 * 100.0 * size[0] / (stuff.young / 2.66 * size[1] * size[2]);
    let hook = part(mesh, stuff, &[([true; 3], &|p| p[0] < 1e-9)], vec![load]);
    let start = Instant::now();
    let at = holds(hook.clone(), 0.001, &[1.0])?;
    println!("  the hook took {:.1} s", start.elapsed().as_secs_f64());
    let place = hardest(&at)?;
    let times = place.times.unwrap_or(0.0);
    table.row("F2 a hook on a wall starts to stay bent at", 100.0 * times, known, "N", 0.15);
    table.row("F1 how far it bends with 100 N", 1e3 * at.bend.0, 1e3 * bends, "mm", 0.05);
    table.must("    it bends rather than breaks, and is under that with 100 N", place.way == GivesWay::Bends && place.state == Some(StrengthState::Under));
    table.must("    the formula's load is within what the answer says it can be off", place.off.is_some_and(|off| (known / (100.0 * times) - 1.0).abs() <= off));
    let over = holds(hook.clone(), 0.001, &[1.5 * times])?;
    table.must("    past that it is marked", hardest(&over)?.state == Some(StrengthState::Over));
    let near = holds(hook, 0.001, &[times])?;
    table.must("    just there nobody can tell", hardest(&near)?.state == Some(StrengthState::TooClose));
    Ok(())
}

/// F2: a bar that breaks without bending first, on two rests 108 mm apart, pushed in the middle. A quarter of it is
/// worked out. The values are those of dark chocolate, which has no row in the table.
fn snaps(table: &mut Table) -> Result<(), Refusal> {
    let size = [0.054, 0.015, 0.008];
    let mesh = block(size, 27);
    let stuff = Stuff { young: 0.5e9, poisson: 0.35, density: 1300.0, grows: None, yields: None, breaks: Some(1.5e6), across: None, trials: vec![] };
    let load = push(&mesh, [0.0, 0.0, -1.0], |p| p[2] > size[2] - 1e-9 && p[0] < 0.004 + 1e-9);
    // Its end cannot move down but can turn, and the push is 4 mm wide to each side of the middle.
    let known = 1.5e6 * size[1] * size[2].powi(2) / 6.0 / (size[0] - 0.002);
    let rest: Hold = ([false, false, true], &|p| p[0] > size[0] - 1e-9);
    let bar = part(mesh, stuff, &[([true, false, false], &|p| p[0] < 1e-9), ([false, true, false], &|p| p[1] < 1e-9), rest], vec![load]);
    let at = holds(bar, 0.001, &[1.0])?;
    let place = hardest(&at)?;
    table.row("F2 a bar of chocolate snaps at, a quarter of it", place.times.unwrap_or(0.0), known, "N", 0.15);
    table.must("    it breaks, underneath in the middle", place.way == GivesWay::Breaks && place.spot.at[2] < 1e-3 && place.spot.at[0] < 0.006);
    Ok(())
}

/// F3: a shelf with books, a push from the side and its own weight. Each mix from kept answers against the same mix
/// solved from nothing.
fn shelf(table: &mut Table) -> Result<(), Refusal> {
    let size = [0.2, 0.1, 0.012];
    let mesh = block(size, 10);
    let stuff = stuff("aluminium-6061-t6")?;
    let weight = Pull { on: vec![], body: Body::weight(stuff.density, [0.0, 0.0, -9.81]) };
    let books = push(&mesh, [0.0, 0.0, -80.0], |p| p[2] > size[2] - 1e-9);
    let aside = push(&mesh, [0.0, 120.0, 0.0], |p| p[0] > size[0] - 1e-9);
    let shelf = part(mesh, stuff, &[([true; 3], &|p| p[0] < 1e-9)], vec![weight, books, aside]);
    let stop = Stop::default();
    let on = grid(&shelf.mesh, 0.003)?;
    let ready = shelf.clone().ready(on, work(&stop, 1e-5))?;
    let mut worst = (0.0, 0);
    let mixes = [[1.0, 1.0, 0.0], [1.0, 0.0, 1.0], [1.0, 1.35, -0.9]];
    for (i, times) in mixes.iter().enumerate() {
        let start = Instant::now();
        let kept = ready.mix(times, work(&stop, 1e-5))?;
        let took = start.elapsed().as_secs_f64();
        // One load that is all of them together.
        let mut whole = shelf.clone();
        let whole_part = whole.with(times);
        let on_all = whole_part.touch.iter().enumerate().map(|(t, touch)| (t as u32, Touch { held: [false; 3], ..*touch })).collect();
        whole.loads = vec![Pull { on: on_all, body: whole_part.body }];
        let afresh = whole.ready(on, work(&stop, 1e-6))?.mix(&[1.0], work(&stop, 1e-6))?;
        println!("  mix {} took {took:.1} s", i + 1);
        table.row(&format!("F3 mix {}: how far it bends, against solved afresh", i + 1), 1e3 * kept.bend.0, 1e3 * afresh.bend.0, "mm", 0.001);
        let (one, other) = (hardest(&kept)?.stress, hardest(&afresh)?.stress);
        table.row("    its hardest stress", one / 1e6, other / 1e6, "MPa", 0.001);
        if one > worst.0 {
            worst = (one, i);
        }
    }
    table.must("    the third mix is the worst", worst.1 == 2);
    Ok(())
}

/// F5: how often a load can be put on and taken off, for a print of PLA (Azadi and Dadashi, 2022) and by hand.
fn clip(table: &mut Table) -> Result<(), Refusal> {
    let stuff = stuff("pla")?;
    let [[hard, few], [mild, many]] = [stuff.trials[0], stuff.trials[1]];
    // 12 MPa swings by 6 round 6, which counts as 6 / (1 - 6 / strength).
    let swing = 6e6 / (1.0 - 6e6 / stuff.breaks.or(stuff.yields).ok_or(Refusal::Empty)?);
    let slope = (many / few).log10() / (hard / mild).log10();
    let known = few * (hard / swing).powf(slope);
    let Lasts::About(times) = stuff.lasts(12e6) else { return Err(Refusal::Empty) };
    table.row("F5 a clip that is bent to 12 MPa each time lasts", times / 1e3, known / 1e3, "10³", 0.001);
    table.must("    below the gentlest trial it lasts at least as long as that", stuff.lasts(4e6) == Lasts::AtLeast(many));
    table.must("    above the hardest it lasts less than that", stuff.lasts(30e6) == Lasts::Fewer(few));
    Ok(())
}

/// F8: the same bar, pulled along the layers of a print, across them and askew to them.
fn printed(table: &mut Table) -> Result<(), Refusal> {
    let size = [0.03, 0.01, 0.01];
    let (along, across, breaks, parts) = (3.0e9, 2.0e9, 50e6, 20e6);
    let bar = |made: Made, axis: [f64; 3]| {
        let mesh = block(size, 10);
        let load = push(&mesh, [100.0, 0.0, 0.0], |p| p[0] > size[0] - 1e-9);
        let across = Some(Across { made, axis, young: Some(across), breaks: Some(parts) });
        let stuff = Stuff { young: along, poisson: 0.35, density: 1240.0, grows: None, yields: None, breaks: Some(breaks), across, trials: vec![] };
        // It can grow thinner, so that nothing disturbs the pull.
        let held: [Hold; 3] = [([true, false, false], &|p| p[0] < 1e-9), ([false, true, false], &|p| p[1] < 1e-9), ([false, false, true], &|p| p[2] < 1e-9)];
        part(mesh, stuff, &held, vec![load])
    };
    let stress = 100.0 / (size[1] * size[2]);
    let mut stretched = |what: &str, made: Made, axis: [f64; 3], young: f64, takes: f64, way: GivesWay| -> Result<(), Refusal> {
        let at = holds(bar(made, axis), 0.00125, &[1.0])?;
        // The far end moves along x only on average, so its middle is compared through the whole length.
        let nodes = at.solved.answer.nodes.iter().zip(at.solved.answer.field.chunks_exact(3));
        let end: Vec<f64> = nodes.filter(|(n, _)| at.solved.problem.grid.at(**n)[0] > size[0] - 1e-9).map(|(_, v)| v[0]).collect();
        let longer = end.iter().sum::<f64>() / end.len() as f64;
        table.row(&format!("F8 pulled {what}: how stiff"), stress * size[0] / longer / 1e9, young / 1e9, "GPa", 0.05);
        let place = hardest(&at)?;
        table.row("    how many times the load it takes", place.times.unwrap_or(0.0), takes / stress, "", 0.05);
        table.must("    and what gives way", place.way == way);
        Ok(())
    };
    stretched("along its layers", Made::Piled, UP, along, breaks, GivesWay::Breaks)?;
    stretched("across its layers", Made::Piled, [1.0, 0.0, 0.0], across, parts, GivesWay::Parts)?;
    stretched("along the grain of wood", Made::Grown, [1.0, 0.0, 0.0], along, breaks, GivesWay::Breaks)?;
    stretched("across it", Made::Grown, UP, across, parts, GivesWay::Parts)?;
    // Halfway between the two: the stiffness from both and from how it shears, and half of the pull parts the layers
    // while the other half slides them.
    let half = 0.5f64.sqrt();
    let (v, w) = (0.35, 0.35 * (across / along).sqrt());
    let shear = (along * across).sqrt() / (2.0 * (1.0 + v));
    let slanted = 4.0 / (1.0 / along + 1.0 / across - 2.0 * w / across + 1.0 / shear);
    let askew = bar(Made::Piled, [half, 0.0, half]);
    let stuff = askew.stuff.clone();
    let at = holds(askew, 0.00125, &[1.0])?;
    // Such a bar also leans over when it is pulled, and its ends keep it from that. So only its middle is read.
    let middle = at.solved.bits.iter().zip(&at.solved.stress).filter(|(b, _)| (b.at[0] / size[0] - 0.5).abs() < 0.1);
    let hard: Vec<f64> = middle.filter_map(|(_, s)| Some(stuff.hard(s.as_ref()?).0)).collect();
    table.row("F8 halfway between its layers: how many times the load", hard.len() as f64 / hard.iter().sum::<f64>(), parts / stress, "", 0.05);
    let nodes = at.solved.answer.nodes.iter().zip(at.solved.answer.field.chunks_exact(3));
    let end: Vec<f64> = nodes.filter(|(n, _)| at.solved.problem.grid.at(**n)[0] > size[0] - 1e-9).map(|(_, v)| v[0]).collect();
    table.row("    how stiff", stress * size[0] * end.len() as f64 / end.iter().sum::<f64>() / 1e9, slanted / 1e9, "GPa", 0.05);
    Ok(())
}

fn main() -> Result<(), Refusal> {
    let mut table = Table { failed: false };
    println!("  {:<62} {:>10} {:>10}", "what", "worked out", "known");
    hook(&mut table)?;
    snaps(&mut table)?;
    shelf(&mut table)?;
    clip(&mut table)?;
    printed(&mut table)?;
    if table.failed {
        eprintln!("An answer left its band (marked with !).");
        std::process::exit(1);
    }
    Ok(())
}
