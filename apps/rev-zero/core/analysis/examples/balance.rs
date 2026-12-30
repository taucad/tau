//! Falling over, floating and fitting, against formulas. Fails when an answer leaves its band.
//!
//! `cargo run --release -p rev-zero-analysis --example balance`

use std::f64::consts::PI;

use rev_zero_analysis::{
    Mesh, Refusal,
    balance::{Water, Weight, stands, together, weight},
    fits::{Size, above, fits},
};

struct Table {
    failed: bool,
}

impl Table {
    fn row(&mut self, what: &str, got: f64, known: f64, unit: &str, band: f64) {
        let off = got / known - 1.0;
        let fine = off.abs() <= band;
        self.failed |= !fine;
        println!("{} {what:<62} {got:>11.5} {known:>11.5} {unit:<5} {:>+7.3}% of {:.1}%", if fine { ' ' } else { '!' }, 100.0 * off, 100.0 * band);
    }

    fn must(&mut self, what: &str, holds: bool) {
        self.failed |= !holds;
        println!("{} {what}", if holds { ' ' } else { '!' });
    }
}

/// A box from one corner to the other, turned inside out for a hollow.
fn block(low: [f64; 3], high: [f64; 3], hollow: bool) -> Mesh {
    let points = (0..8).map(|c| std::array::from_fn(|x| if c >> x & 1 == 1 { high[x] } else { low[x] })).collect();
    let mut triangles = vec![];
    for x in 0..3 {
        let (u, v) = (1 << ((x + 1) % 3), 1 << ((x + 2) % 3));
        let far = 1 << x;
        triangles.extend([[0, v, u], [u, v, u + v], [far, far + u, far + v], [far + u, far + u + v, far + v]]);
    }
    if hollow {
        triangles.iter_mut().for_each(|t: &mut [u32; 3]| t.swap(1, 2));
    }
    Mesh { points, triangles }
}

fn add(mut one: Mesh, other: Mesh) -> Mesh {
    let first = one.points.len() as u32;
    one.points.extend(other.points);
    one.triangles.extend(other.triangles.iter().map(|t| t.map(|c| c + first)));
    one
}

/// Round about z, from a radius at the foot to one at the head.
fn cone(foot: f64, head: f64, height: f64) -> Mesh {
    let many = 720u32;
    let ring = |r: f64, z: f64| (0..many).map(move |i| 2.0 * PI * f64::from(i) / f64::from(many)).map(move |a| [r * a.cos(), r * a.sin(), z]);
    let points = ring(foot, 0.0).chain(ring(head, height)).chain([[0.0, 0.0, 0.0], [0.0, 0.0, height]]).collect();
    let triangles = (0..many)
        .flat_map(|i| {
            let j = (i + 1) % many;
            [[i, j, j + many], [i, j + many, i + many], [2 * many, j, i], [2 * many + 1, i + many, j + many]]
        })
        .collect();
    Mesh { points, triangles }
}

fn falling(table: &mut Table) -> Result<(), Refusal> {
    // A cone has its weight a quarter of the way up.
    let mesh = cone(0.03, 1e-9, 0.1);
    let all = weight(&mesh, 7850.0)?;
    table.row("a steel cone weighs", all.kilograms, 7850.0 * PI * 0.03 * 0.03 * 0.1 / 3.0, "kg", 0.001);
    table.row("    its weight is as high as", all.middle[2] * 1e3, 25.0, "mm", 0.001);
    table.row("    it falls over at", stands(&mesh, all.middle, 1e-5)?.tips_at, (0.03f64 / 0.025).atan().to_degrees(), "deg", 0.001);
    // A lamp: a heavy foot and an arm that reaches out.
    let foot = block([-0.05, -0.05, 0.0], [0.05, 0.05, 0.02], false);
    let shade = block([0.1, -0.02, 0.3], [0.14, 0.02, 0.34], false);
    let both = together(&[weight(&foot, 7850.0)?, weight(&shade, 2700.0)?]).ok_or(Refusal::Empty)?;
    let (a, b): (f64, f64) = (7850.0 * 2e-4, 2700.0 * 6.4e-5);
    let (out, up) = (0.12 * b / (a + b), (0.01 * a + 0.32 * b) / (a + b));
    let lamp = stands(&add(foot, shade), both.middle, 1e-5)?;
    table.row("a lamp falls over at", lamp.tips_at, ((0.05 - out) / up).atan().to_degrees(), "deg", 0.001);
    table.must("    and towards its shade", lamp.towards[0] > 0.999);
    let far = stands(&block([-0.05, -0.05, 0.0], [0.05, 0.05, 0.02], false), [0.06, 0.0, 0.1], 1e-5)?;
    table.must("what has its weight beside its foot falls on a level floor", far.tips_at == 0.0);
    Ok(())
}

const WATER: f64 = 1000.0;

fn floating(table: &mut Table) -> Result<(), Refusal> {
    // A plank of 200 x 100 x 40 mm, 0.6 times as heavy as water.
    let plank = block([-0.1, -0.05, 0.0], [0.1, 0.05, 0.04], false);
    let own = weight(&plank, 600.0)?;
    let sea = Water::new(&plank, own, WATER, 0.004)?;
    let flat = sea.heeled(0, 0.0).ok_or(Refusal::Empty)?;
    table.row("a plank lies deep", flat.draught * 1e3, 24.0, "mm", 0.001);
    // The metacentre: how wide it is counts with the third power.
    let steady = |wide: f64, deep: f64, up: f64| wide * wide / (12.0 * deep) + deep / 2.0 - up;
    for (axis, wide) in [(0, 0.1), (1, 0.2)] {
        let little = sea.heeled(axis, 1.0).ok_or(Refusal::Empty)?;
        table.row(&format!("    turned 1 degree about {}, it is turned back by", ["x", "y"][axis]), little.arm * 1e3, steady(wide, 0.024, 0.02) * 1f64.to_radians().sin() * 1e3, "mm", 0.01);
    }
    // As long as its corners stay where they are, the exact arm of a box is known for any angle.
    let turned = 15f64.to_radians();
    let t = turned.tan();
    let known = turned.sin() * (0.01 / (12.0 * 0.024) * (1.0 + t * t / 2.0) + 0.012 - 0.02);
    table.row("    turned 15 degrees, by", sea.heeled(0, 15.0).ok_or(Refusal::Empty)?.arm * 1e3, known * 1e3, "mm", 0.01);
    // On its narrow side it does not stay.
    let upright = block([-0.1, -0.02, 0.0], [0.1, 0.02, 0.1], false);
    let sea = Water::new(&upright, weight(&upright, 600.0)?, WATER, 0.004)?;
    table.must("a plank on its narrow side turns over", sea.heeled(0, 1.0).is_some_and(|h| h.arm < 0.0));

    // A cone, point down, half as heavy as water.
    let mut cup = cone(1e-9, 0.05, 0.1);
    let sea = Water::new(&cup, weight(&cup, 500.0)?, WATER, 0.004)?;
    table.row("a cone, point down, lies deep", sea.heeled(0, 0.0).ok_or(Refusal::Empty)?.draught * 1e3, 100.0 * 0.5f64.cbrt(), "mm", 0.01);
    cup.points.iter_mut().for_each(|p| p[2] = -p[2]);

    // A steel boat: a box of 200 x 100 x 50 mm with walls of 1 mm, open above. Its steel is eight times as heavy as water.
    let boat = add(block([-0.1, -0.05, 0.0], [0.1, 0.05, 0.05], false), block([-0.099, -0.049, 0.001], [0.099, 0.049, 0.05], true));
    let steel = weight(&boat, 7850.0)?;
    let volume = 0.2 * 0.1 * 0.05 - 0.198 * 0.098 * 0.049;
    table.row("a steel boat weighs", steel.kilograms, 7850.0 * volume, "kg", 1e-6);
    let sea = Water::new(&boat, steel, WATER, 0.001)?;
    let flat = sea.heeled(0, 0.0).ok_or(Refusal::Empty)?;
    let deep = 7.85 * volume / 0.02;
    table.row("    it lies deep", flat.draught * 1e3, deep * 1e3, "mm", 0.01);
    table.row("    turned 1 degree, it is turned back by", sea.heeled(0, 1.0).ok_or(Refusal::Empty)?.arm * 1e3, steady(0.1, deep, steel.middle[2]) * 1f64.to_radians().sin() * 1e3, "mm", 0.01);
    // Its floor is partly out of the water by then: what is under it is a triangle, as high as the side.
    let floods = (1..90).find(|d| sea.heeled(0, f64::from(*d)).is_none()).unwrap_or(90);
    let side = (0.05 * 0.05 / (2.0 * 0.1 * deep)).atan().to_degrees();
    table.row("    water runs in when it is turned by", f64::from(floods), side, "deg", 0.07);
    let loaded = together(&[steel, Weight { kilograms: 0.7, middle: [0.0, 0.0, 0.01] }]).ok_or(Refusal::Empty)?;
    table.must("    with 0.7 kg in it, it sinks", Water::new(&boat, loaded, WATER, 0.002)?.heeled(0, 0.0).is_none());
    table.must("a steel block sinks", Water::new(&plank, weight(&plank, 7850.0)?, WATER, 0.004)?.heeled(0, 0.0).is_none());
    Ok(())
}

fn fitting(table: &mut Table) -> Result<(), Refusal> {
    // From tables of the normal distribution.
    for (z, known) in [(1.0, 0.158_655_253_931), (2.0, 0.022_750_131_948), (3.0, 0.001_349_898_032), (6.0, 9.865_876_45e-10)] {
        table.row(&format!("a normal distribution beyond {z} deviations"), above(z) * 1e6, known * 1e6, "ppm", 1e-8);
    }
    // A pin of 8 -0.05/+0.05 in a hole of 8.1 -0.05/+0.05, both within three deviations.
    let one = |is, times| Size { is, under: 0.05, over: 0.05, times };
    let pin = fits(&[one(8.1, 1.0), one(8.0, -1.0)], 0.0, 0.18, 3.0)?;
    table.row("a pin in a hole, its gap", pin.gap, 0.1, "mm", 1e-9);
    table.row("    at its worst", pin.worst[1], 0.2, "mm", 1e-9);
    table.must("    at its worst it still goes in, just", pin.worst[0].abs() < 1e-12);
    let z = 0.08 / (0.05 * 2f64.sqrt() / 3.0);
    table.row("    too loose, in a million", pin.loose * 1e6, above(z) * 1e6, "", 1e-6);

    // The same by trying: a million pins and holes made by chance.
    let tight = fits(&[one(8.03, 1.0), one(8.0, -1.0)], 0.0, f64::INFINITY, 3.0)?;
    let mut state = 0x9e37_79b9_7f4a_7c15u64;
    let mut chance = || {
        state ^= state << 13;
        state ^= state >> 7;
        state ^= state << 17;
        (state >> 11) as f64 / (1u64 << 53) as f64
    };
    let mut normal = || (-2.0 * (1.0 - chance()).ln()).sqrt() * (2.0 * PI * chance()).cos();
    let tries = 1_000_000;
    let bad = (0..tries).filter(|_| 8.03 + normal() * 0.05 / 3.0 < 8.0 + normal() * 0.05 / 3.0).count();
    table.row("pins that do not go in, of a hundred", 100.0 * tight.tight, 100.0 * bad as f64 / f64::from(tries), "", 0.02);

    // Four plates in a frame. The thickest tolerance decides.
    let plate = Size { is: 3.0, under: 0.1, over: 0.1, times: -4.0 };
    let frame = Size { is: 12.5, under: 0.0, over: 0.2, times: 1.0 };
    let stack = fits(&[frame, plate], 0.0, f64::INFINITY, 3.0)?;
    table.must("    a stack names what spreads it most", stack.from[1] > 0.9 && (stack.from.iter().sum::<f64>() - 1.0).abs() < 1e-12);
    table.must("sizes that are no numbers are refused", fits(&[one(f64::NAN, 1.0)], 0.0, 1.0, 3.0).is_err());
    Ok(())
}

fn main() -> Result<(), Refusal> {
    let mut table = Table { failed: false };
    println!("  {:<62} {:>11} {:>11}", "what", "measured", "known");
    falling(&mut table)?;
    floating(&mut table)?;
    fitting(&mut table)?;
    if table.failed {
        eprintln!("An answer left its band (marked with !).");
        std::process::exit(1);
    }
    Ok(())
}
