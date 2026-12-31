//! How hard a part is stressed at its worst place, against formulas. Fails when one leaves its band.
//!
//! `cargo run --release -p rev-zero-analysis --example holds`

mod shapes;

use std::{f64::consts::PI, sync::Arc, time::Instant};

use rev_zero_analysis::{Bit, Body, Cpu, Grid, Mesh, Part, Refusal, Solved, Spot, Stop, Touch, Values, Warm, grows, pulls, worst};
use shapes::{bar, hollow, plate, quarter, rectangle, touch};

type Face<'a> = &'a dyn Fn([f64; 3]) -> bool;

/// A share that a closer look may still change the number by.
const GOOD: f64 = 0.03;

fn slides(axis: usize) -> Touch {
    let mut held = [false; 3];
    held[axis] = true;
    Touch { held, ..Touch::default() }
}

fn pull(pull: [f64; 3]) -> Touch {
    Touch { pull, ..Touch::default() }
}

fn steel(mesh: Mesh, touches: &[(Touch, Face)]) -> Part {
    let mut all = vec![];
    for (with, face) in touches {
        touch(&mesh, &mut all, *with, face);
    }
    Part { mesh, touch: all, body: Body::default(), swing: None, material: Values::stiff(210e9, 0.3), warm: None }
}

fn solved(part: &Part, side: f64) -> Result<Solved, Refusal> {
    let bound = |pick: fn(f64, f64) -> f64, from: f64| part.mesh.points.iter().fold([from; 3], |b, p| std::array::from_fn(|x| pick(b[x], p[x])));
    let grid = Grid::round(bound(f64::min, f64::INFINITY), bound(f64::max, f64::NEG_INFINITY), side)?;
    Solved::new(part.clone(), &grid, if part.warm.is_some() { 1e-5 } else { 1e-3 }, &Cpu, &Stop::default())
}

fn hardest(solved: &Solved, measure: &(dyn Fn(&[f64; 6]) -> f64 + Sync)) -> Result<Spot, Refusal> {
    worst(solved, GOOD, measure, &Cpu, &Stop::default())?.ok_or(Refusal::Empty)
}

/// The stress along a direction.
fn along(way: [f64; 3]) -> impl Fn(&[f64; 6]) -> f64 {
    move |s| pulls(s, way).iter().zip(way).map(|(p, w)| p * w).sum()
}

/// The stress round the z axis at a bit of the surface.
fn round(bit: &Bit, stress: &[f64; 6]) -> f64 {
    let far = bit.at[0].hypot(bit.at[1]);
    along([-bit.at[1] / far, bit.at[0] / far, 0.0])(stress)
}

struct Table {
    failed: bool,
}

impl Table {
    fn row(&mut self, what: &str, got: f64, known: f64, band: f64) {
        let off = got / known - 1.0;
        let fine = off.abs() <= band;
        self.failed |= !fine;
        println!("{} {what:<66} {:>9.2} {:>9.2} MPa {:>+6.1}% of {:.0}%", if fine { ' ' } else { '!' }, got / 1e6, known / 1e6, 100.0 * off, 100.0 * band);
    }

    /// The bits that are furthest off to either side.
    fn all(&mut self, what: &str, solved: &Solved, of: impl Fn(&Bit) -> Option<f64>, read: impl Fn(&Bit, &[f64; 6]) -> f64, band: f64) {
        let pairs = solved.bits.iter().zip(&solved.stress).filter_map(|(b, s)| Some((read(b, s.as_ref()?), of(b)?)));
        let mut pairs: Vec<(f64, f64)> = pairs.collect();
        pairs.sort_by(|a, b| (a.0 / a.1).total_cmp(&(b.0 / b.1)));
        match (pairs.first(), pairs.last()) {
            (Some(low), Some(high)) => {
                self.row(&format!("{what}, lowest of {}", pairs.len()), low.0, low.1, band);
                self.row("    highest", high.0, high.1, band);
            }
            _ => self.must(what, false),
        }
    }

    fn must(&mut self, what: &str, holds: bool) {
        self.failed |= !holds;
        println!("{} {what}", if holds { ' ' } else { '!' });
    }
}

/// The two planes through the z axis that cut a quarter out of a part.
const HALVES: [(Touch, Face); 2] = [
    (Touch { held: [true, false, false], pull: [0.0; 3], press: 0.0 }, &|p| p[0] < 1e-9),
    (Touch { held: [false, true, false], pull: [0.0; 3], press: 0.0 }, &|p| p[1] < 1e-9),
];

/// F1: a hole a fifth as wide as its plate, which is pulled with 100 MPa and cannot grow thinner. The stress beside it is
/// 3.14 times as high (Howland, 1930; lane N13 checks the source). `across` is how many cubes lie across the hole.
fn hole(table: &mut Table, across: f64) -> Result<(), Refusal> {
    let side = 0.0015;
    let radius = side * across / 2.0;
    let part = quarter(radius, rectangle(15.0 * radius, 5.0 * radius, 64), 0.003, 64);
    let flat: [(Touch, Face); 2] = [(slides(2), &|p| p[2] < 1e-9), (slides(2), &|p| p[2] > 0.003 - 1e-9)];
    let end: (Touch, Face) = (pull([1e8, 0.0, 0.0]), &|p| p[0] > 15.0 * radius - 1e-9);
    let part = steel(part, &[&[end], &HALVES[..], &flat[..]].concat());
    let start = Instant::now();
    let solved = solved(&part, side)?;
    let spot = hardest(&solved, &along([1.0, 0.0, 0.0]))?;
    let time = start.elapsed().as_secs_f64();
    table.row(&format!("F1 beside a hole, {across:.1} cubes across it, {time:.1} s"), spot.hard, 3.14e8, 0.05);
    table.must("    it settled, and not at a sharp edge", spot.off.is_some_and(|o| o <= GOOD) && spot.edge.is_none());
    Ok(())
}

/// F1: a hollow ball inside a block that is pulled with 100 MPa (Goodier, 1933: 45/22 times for steel at its waist).
fn ball(table: &mut Table) -> Result<(), Refusal> {
    let middle = [0.0203, 0.0197, 0.0201];
    let part = hollow(0.04, middle, 0.004, 24);
    let part = steel(part, &[&[(pull([0.0, 0.0, 1e8]), &(|p: [f64; 3]| p[2] > 0.04 - 1e-9) as Face), (slides(2), &|p| p[2] < 1e-9)], &HALVES[..]].concat());
    let spot = hardest(&solved(&part, 0.001)?, &along([0.0, 0.0, 1.0]))?;
    table.row("F1 beside a hollow ball, 8 cubes across it", spot.hard, 1e8 * 45.0 / 22.0, 0.05);
    Ok(())
}

/// F1: a bar of 100 x 10 x 10 mm that lies askew to the grid, held at one end and bent by 100 N at the other.
fn askew(table: &mut Table) -> Result<(), Refusal> {
    let (sin, cos) = 0.35f64.sin_cos();
    let mut part = steel(bar(0.1, 0.01, 0.01), &[(Touch::FIXED, &|p| p[0] < 1e-9), (pull([sin * 1e6, 0.0, -cos * 1e6]), &|p| p[0] > 0.0999)]);
    for p in &mut part.mesh.points {
        *p = [cos * p[0] - sin * p[2], p[1], sin * p[0] + cos * p[2]];
    }
    let solved = solved(&part, 0.00125)?;
    let from = |at: [f64; 3]| cos * at[0] + sin * at[2];
    let bends = |far: f64| 100.0 * (0.1 - far) * 0.005 / (0.01f64.powi(4) / 12.0);
    let top = |b: &Bit| (b.facing[2] > 0.9 && (0.02..0.08).contains(&from(b.at))).then(|| bends(from(b.at)));
    let read = along([cos, 0.0, sin]);
    table.all("F1 the top of a bent bar askew to the grid", &solved, top, |_, s| read(s), 0.04);
    let spot = hardest(&solved, &read)?;
    table.row("    where it is held, carried on to the wall", spot.hard, bends(0.0), 0.05);
    Ok(())
}

/// F1: a strip that is a single cube thick.
fn strip(table: &mut Table) -> Result<(), Refusal> {
    let part = steel(bar(0.1, 0.02, 0.002), &[(Touch::FIXED, &|p| p[0] < 1e-9), (pull([0.0, 0.0, -1e5]), &|p| p[0] > 0.0999)]);
    let top = |b: &Bit| {
        let is_there = b.facing[2] > 0.9 && (0.02..0.08).contains(&b.at[0]) && (b.at[1] - 0.01).abs() < 0.005;
        is_there.then(|| 4.0 * (0.1 - b.at[0]) * 0.001 / (0.02 * 0.002f64.powi(3) / 12.0))
    };
    table.all("F1 a bent strip one cube thick", &solved(&part, 0.002)?, top, |_, s| along([1.0, 0.0, 0.0])(s), 0.02);
    Ok(())
}

/// F1: an angle of two arms, 6 mm thick, with a radius of 2 mm inside, against the formula for a bent curved bar
/// (Winkler). Without the radius there is no such number.
fn angle(table: &mut Table) -> Result<(), Refusal> {
    let (inner, thick, long, wide) = (0.002, 0.006, 0.06, 0.02);
    let make = |radius: f64| {
        let turn = |i: usize| PI * (1.5 - 0.5 * i as f64 / 24.0);
        let middle = thick + radius;
        let mut line = vec![[middle, thick]];
        line.extend((1..=24).filter(|_| radius > 0.0).map(|i| [middle + radius * turn(i).cos(), middle + radius * turn(i).sin()]));
        line.extend([[thick, long], [0.0, long], [0.0, 0.0], [long, 0.0], [long, thick]]);
        steel(plate(line, wide), &[(Touch::FIXED, &|p| p[1] > long - 1e-9), (pull([0.0, -1e6, 0.0]), &|p| p[0] > long - 1e-9)])
    };
    // In the middle of its width, where it is hardest, the angle cannot grow narrower, and the outside is a corner and
    // not round. So the formula is only near.
    let outer = inner + thick;
    let even = thick / (outer / inner).ln();
    let middle = inner + thick / 2.0;
    let turning = 1e6 * thick * (long - thick / 2.0);
    let known = turning * (even - inner) / (thick * (middle - even) * inner);
    let slant = along([0.5f64.sqrt(), -0.5f64.sqrt(), 0.0]);
    let spot = hardest(&solved(&make(inner), 0.001)?, &slant)?;
    table.row("F1 inside the radius of an angle, 2 cubes to the radius", spot.hard, known, 0.12);
    let spot = hardest(&solved(&make(0.0), 0.001)?, &along([1.0, 0.0, 0.0]))?;
    table.must("F1 the same angle without a radius is read beside its corner", spot.edge.is_some());
    Ok(())
}

/// F6: a pipe from 10 to 20 mm with 10 MPa inside (Lamé).
fn pipe(table: &mut Table) -> Result<(), Refusal> {
    let part = quarter(0.01, |a| [0.02 * a.cos(), 0.02 * a.sin()], 0.003, 64);
    let inside: (Touch, Face) = (Touch { press: 1e7, ..Touch::default() }, &|p| p[0].hypot(p[1]) < 0.0101);
    let flat: [(Touch, Face); 2] = [(slides(2), &|p| p[2] < 1e-9), (slides(2), &|p| p[2] > 0.003 - 1e-9)];
    let solved = solved(&steel(part, &[&[inside], &HALVES[..], &flat[..]].concat()), 0.00125)?;
    let is_free = |b: &Bit| b.pull.iter().all(Option::is_some);
    table.all("F6 round the inside of a pipe under pressure", &solved, |b| (is_free(b) && b.at[0].hypot(b.at[1]) < 0.0101).then_some(5e7 / 3.0), round, 0.05);
    table.all("F6 round its outside", &solved, |b| (is_free(b) && b.at[0].hypot(b.at[1]) > 0.0199).then_some(2e7 / 3.0), round, 0.05);
    Ok(())
}

/// F7: a disc of 100 mm with a bore of 20 mm that turns at 1000 rad/s.
fn disc(table: &mut Table) -> Result<(), Refusal> {
    let part = quarter(0.01, |a| [0.05 * a.cos(), 0.05 * a.sin()], 0.003, 64);
    let mut part = steel(part, &[&HALVES[..], &[(slides(2), &|p| p[2] < 1e-9)]].concat());
    part.body = Body::spin(7800.0, [0.0, 0.0, 1000.0], [0.0; 3]);
    let known = 7800.0 * 1e6 / 4.0 * (3.3 * 0.05f64.powi(2) + 0.7 * 0.01f64.powi(2));
    let is_bore = |b: &Bit| b.at[0].hypot(b.at[1]) < 0.0101 && b.pull.iter().all(Option::is_some) && b.facing[2].abs() < 0.1;
    table.all("F7 the bore of a disc that spins", &solved(&part, 0.002)?, |b| is_bore(b).then_some(known), round, 0.05);
    Ok(())
}

/// F7: a block of 100 mm that hangs from its top, by its own weight.
fn hangs(table: &mut Table) -> Result<(), Refusal> {
    let mut part = steel(bar(0.02, 0.02, 0.1), &[&[(slides(2), &(|p: [f64; 3]| p[2] > 0.0999) as Face)], &HALVES[..]].concat());
    part.body = Body::weight(7800.0, [0.0, 0.0, -9.81]);
    let side = |b: &Bit| (b.facing[0] > 0.9 && (0.02..0.09).contains(&b.at[2])).then(|| 7800.0 * 9.81 * b.at[2]);
    table.all("F7 a block that hangs by its top", &solved(&part, 0.0025)?, side, |_, s| s[2], 0.04);
    Ok(())
}

/// What steel pushes with for each kelvin that it cannot grow, in pascals.
const PUSH: f64 = 210e9 * 12e-6;

fn warm(above: impl Fn([f64; 3]) -> f64 + Send + Sync + 'static) -> Option<Warm> {
    Some(Warm { growth: grows(12e-6), above: Arc::new(above) })
}

/// H3: the pipe of F6, 100 K warmer inside than outside, that cannot grow longer.
fn hot_pipe(table: &mut Table) -> Result<(), Refusal> {
    let part = quarter(0.01, |a| [0.02 * a.cos(), 0.02 * a.sin()], 0.003, 64);
    let flat: [(Touch, Face); 2] = [(slides(2), &|p| p[2] < 1e-9), (slides(2), &|p| p[2] > 0.003 - 1e-9)];
    let mut part = steel(part, &[&HALVES[..], &flat[..]].concat());
    let far = |p: [f64; 3]| p[0].hypot(p[1]);
    part.warm = warm(move |p| 100.0 * (0.02 / far(p)).ln() / 2f64.ln());
    let round = |r: f64| PUSH * 100.0 / (2.0 * 0.7 * 2f64.ln()) * (1.0 - 2.0 * r * r / (4.0 - 1.0) * 2f64.ln());
    for side in [0.00125, 0.00065] {
        let solved = solved(&part, side)?;
        let pulled = hardest(&solved, &along([1.0, 0.0, 0.0]))?;
        table.row(&format!("H3 a pipe that is hot inside is pulled outside, cubes of {side}"), pulled.hard, round(1.0), 0.05);
        let pressed = hardest(&solved, &|s| -s[2])?;
        table.row("    and pressed along its length inside", pressed.hard, PUSH * 100.0 - 0.3 * round(2.0), 0.05);
    }
    Ok(())
}

/// H3: a plate of 10 mm that is 100 K warmer on both faces than in its middle, and free to grow.
fn hot_plate(table: &mut Table) -> Result<(), Refusal> {
    let bottom: (Touch, Face) = (slides(2), &|p| p[2] < 1e-9);
    let mut part = steel(bar(0.05, 0.05, 0.005), &[&[bottom], &HALVES[..]].concat());
    part.warm = warm(|p| 100.0 * (p[2] / 0.005).powi(2));
    let top = |b: &Bit| (b.facing[2] > 0.9 && b.at[0].max(b.at[1]) < 0.03).then_some(-PUSH * 100.0 / 0.7 * 2.0 / 3.0);
    table.all("H3 the faces of a plate that is cold inside", &solved(&part, 0.00125)?, top, |_, s| s[0], 0.03);
    Ok(())
}

/// H3: a bar askew to the grid that is free to grow. An even warmth, and one that rises evenly, take no stress.
fn grown(table: &mut Table) -> Result<(), Refusal> {
    let (sin, cos) = 0.35f64.sin_cos();
    let mut part = steel(bar(0.05, 0.01, 0.01), &[(Touch::FIXED, &|p| p[0] < 1e-9)]);
    for p in &mut part.mesh.points {
        *p = [cos * p[0] - sin * p[2], p[1], sin * p[0] + cos * p[2]];
    }
    for (what, above) in [("evenly", warm(|_| 100.0)), ("more towards one end", warm(|p| 2000.0 * p[0] + 1000.0 * p[1]))] {
        part.warm = above;
        let solved = solved(&part, 0.00125)?;
        let away = |b: &Bit| cos * b.at[0] + sin * b.at[2] > 0.025;
        let most = solved.bits.iter().zip(&solved.stress).filter(|(b, _)| away(b)).filter_map(|(_, s)| *s).flatten().fold(0.0, |m: f64, v| m.max(v.abs()));
        table.must(&format!("H3 a free bar that is warmed {what} is stressed by less than a hundredth of what a held one is"), most < 1e-2 * PUSH * 100.0);
    }
    Ok(())
}

fn main() -> Result<(), Refusal> {
    let mut table = Table { failed: false };
    println!("  {:<66} {:>9} {:>9}", "what", "measured", "known");
    for across in [8.0, 7.6, 8.8, 5.3] {
        hole(&mut table, across)?;
    }
    ball(&mut table)?;
    askew(&mut table)?;
    strip(&mut table)?;
    angle(&mut table)?;
    pipe(&mut table)?;
    disc(&mut table)?;
    hangs(&mut table)?;
    hot_pipe(&mut table)?;
    hot_plate(&mut table)?;
    grown(&mut table)?;
    if table.failed {
        eprintln!("A stress left its band (marked with !).");
        std::process::exit(1);
    }
    Ok(())
}
