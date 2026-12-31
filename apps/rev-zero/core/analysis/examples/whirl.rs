//! Oil that whirls in a closed box of 100 mm: where its energy goes, and how fast the last of it dies. Fails when a number is
//! outside of its band.
//!
//! `cargo run --release -p rev-zero-analysis --example whirl`

use std::f64::consts::PI;
use std::process::ExitCode;

use rev_zero_analysis::flow::{Fluid, Whirl};
use rev_zero_analysis::{Mesh, Refusal, Stop};

/// In a box with sides of 1, a whirl round one axis that is as slow as it can be across the other two has a rate of 5.3036 π²
/// there, the number at which a clamped square plate buckles (Timoshenko and Gere, Theory of Elastic Stability), and π² along
/// its axis. It is no solution all by itself, so the last of a whirl dies at most this fast, and next to it.
const SLOWEST: f64 = 6.3036 * PI * PI;

fn main() -> Result<ExitCode, Refusal> {
    let side = 0.1;
    let points = (0..8).map(|i| [0, 1, 2].map(|a| side * f64::from(i >> a & 1))).collect();
    let triangles = vec![[0, 2, 1], [1, 2, 3], [4, 5, 6], [5, 7, 6], [0, 1, 4], [1, 5, 4], [2, 6, 3], [3, 6, 7], [0, 4, 2], [2, 4, 6], [1, 3, 5], [3, 7, 5]];
    let part = Mesh { points, triangles };
    let fluid = Fluid { density: 876.0, viscosity: 0.0403 / 876.0, sound: 1400.0 };
    let whirled = Whirl { part: &part, fluid, turns: [0.0, 0.0, 2.0], seconds: 20.0, across: 40, moments: 4 }.run(&Stop::default())?;
    let [first, .., before, last] = &whirled.moments[..] else { return Err(Refusal::Empty) };
    println!("  after        is left   lost to its thickness   taken up by what it carries");
    for now in &whirled.moments {
        let share = |energy: f64| 100.0 * energy / first.energy;
        println!("  {:>4.1} s    {:>7.4}%   {:>7.3}%                {:>7.3}%", now.seconds, share(now.energy), share(now.lost), share(now.passed));
    }
    let rate = (before.energy / last.energy).ln() / (last.seconds - before.seconds) / (2.0 * fluid.viscosity) * side * side;
    let rows = [
        ("not accounted for, as a share", whirled.unpaid().unwrap_or(f64::NAN), 0.0, 0.02),
        ("taken up by what it carries, as a share", last.passed / first.energy, 0.0, 0.005),
        ("how fast the last of it dies", rate, SLOWEST, 0.02 * SLOWEST),
    ];
    let mut is_fine = true;
    for (what, found, known, band) in rows {
        let is_in = (found - known).abs() <= band;
        is_fine &= is_in;
        println!("{} {what}: {found:.4}, known {known:.4} ± {band:.4}", if is_in { ' ' } else { '!' });
    }
    Ok(if is_fine { ExitCode::SUCCESS } else { ExitCode::FAILURE })
}
