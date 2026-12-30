//! What printing does to a part, against the formula for strips of layers. Fails when an answer leaves its band.
//!
//! `cargo run --release -p rev-zero-analysis --example printed`

use std::time::Instant;

use rev_zero_analysis::{
    Cpu, Fill, Grid, Refusal, Stop, Values,
    printed::{Printed, Printing, printed},
};

/// PLA, about: 68e-6 for each kelvin, and 35 K from where it turns hard to a room.
const SHRINKS: f64 = 68e-6 * 35.0;
const YOUNG: f64 = 3.0e9;
const POISSON: f64 = 0.35;

fn block(cells: [u32; 3], side: f64) -> (Grid, Fill) {
    let many: u32 = cells.iter().product();
    (Grid { cells, side, origin: [0.0; 3] }, Fill { cubes: (0..many).collect(), full: vec![1.0; many as usize] })
}

fn print(part: &(Grid, Fill), at_once: u32, lets_go: u32) -> Result<Printed, Refusal> {
    let how = Printing { material: Values::stiff(YOUNG, POISSON), shrinks: [SHRINKS; 3], at_once, lets_go };
    printed(part.0, &part.1, &how, 1e-6, &Cpu, &Stop::default())
}

/// One layer after another shrinks on a strip that is free to bend: each pulls at half the height of what is under it.
fn bends(layer: f64, from: u32, to: u32) -> f64 {
    (from..to).map(|n| 6.0 * SHRINKS * f64::from(n) / (layer * f64::from(n + 1).powi(3))).sum()
}

fn main() -> Result<(), Refusal> {
    let mut failed = false;
    let mut row = |what: &str, got: f64, known: f64, unit: &str, band: f64, since: Instant| {
        let off = got / known - 1.0;
        let fine = off.abs() <= band;
        failed |= !fine;
        let mark = if fine { ' ' } else { '!' };
        println!("{mark} {what:<62} {got:>9.4} {known:>9.4} {unit:<4} {:>+6.1}% of {:.0}% {:>6.1} s", 100.0 * off, 100.0 * band, since.elapsed().as_secs_f64());
    };
    println!("  {:<62} {:>9} {:>9}", "what", "measured", "formula");
    // A plate that shrinks bends alike along both ways, so its corners rise by the square of half its diagonal.
    let rise = |cells: [u32; 3], side: f64, bend: f64| {
        bend * (f64::from(cells[0]).powi(2) + f64::from(cells[1]).powi(2)) * side * side / 8.0 * 1e3
    };
    for (cells, side, lets_go) in [([80, 16, 8], 0.5e-3, 1), ([80, 16, 8], 0.5e-3, 2), ([80, 16, 8], 0.5e-3, 4), ([64, 64, 6], 1e-3, 2)] {
        let since = Instant::now();
        let got = print(&block(cells, side), 1, lets_go)?;
        let size = cells.map(|n| f64::from(n) * side * 1e3);
        let what = format!("{} x {} x {} mm, off the bed at {} mm: warp", size[0], size[1], size[2], f64::from(lets_go) * side * 1e3);
        row(&what, got.warp * 1e3, rise(cells, side, bends(side, lets_go, cells[2])), "mm", 0.2, since);
    }
    let since = Instant::now();
    let part = block([80, 16, 8], 0.5e-3);
    let stays = print(&part, 1, 8)?;
    println!("  the same strip, on the bed to the end: warp {:.4} mm in {:.1} s", stays.warp * 1e3, since.elapsed().as_secs_f64());
    // Nothing holds it any more, so what is left inside pulls as hard as it pushes, across any cut.
    let cut: Vec<f64> = (0..8 * 16).map(|i| stays.stress[(i * 80 + 40) as usize][0]).collect();
    let most = cut.iter().fold(0.0f64, |m, s| m.max(s.abs()));
    let mean = cut.iter().sum::<f64>() / cut.len() as f64;
    let is_even = mean.abs() < 0.03 * most;
    println!("{} what pulls and pushes across its middle: up to {:.2} MPa, together {:.3} MPa", if is_even { ' ' } else { '!' }, most / 1e6, mean / 1e6);
    // A table, printed as it stands: most of its top starts in the air.
    let fits = |x: u32, y: u32, z: u32| z >= 4 || (x < 4 && y < 4);
    let cells = [16, 4, 6];
    let cubes: Vec<u32> = (0..16 * 4 * 6).filter(|c| fits(c % 16, c / 16 % 4, c / 64)).collect();
    let grid = Grid { cells, side: 1e-3, origin: [0.0; 3] };
    let table = print(&(grid, Fill { full: vec![1.0; cubes.len()], cubes }), 2, 6);
    let island = print(&(grid, Fill { cubes: vec![0, 16 * 4 * 6 - 1], full: vec![1.0; 2] }), 1, 1);
    let (is_table, is_refused) = (table.is_ok(), matches!(island, Err(Refusal::Loose(_))));
    println!("{} a table on one leg comes out whole", if is_table { ' ' } else { '!' });
    println!("{} a piece in the air that nothing reaches is refused", if is_refused { ' ' } else { '!' });
    if failed || !is_even || !is_table || !is_refused {
        eprintln!("An answer left its band (marked with !).");
        std::process::exit(1);
    }
    Ok(())
}
