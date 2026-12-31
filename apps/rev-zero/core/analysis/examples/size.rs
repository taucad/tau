//! What a size does to how far a part gives way, against the difference of two solves. Fails when a rate leaves its band.
//!
//! `cargo run --release -p rev-zero-analysis --example size`

#[allow(dead_code)]
#[path = "holds/shapes.rs"]
mod shapes;

use std::time::Instant;

use rev_zero_analysis::{Body, Cpu, Grid, Mesh, Part, Refusal, Solved, Speeds, Stop, Touch, Tried, Values, next_size, work_rate};
use shapes::{bar, plate, touch};

const YOUNG: f64 = 210e9;

/// Held at one end of z, and pushed down along y with 100 N at the other, on what lies above 0.
fn solved(mesh: Mesh, side: f64) -> Result<(Solved, f64), Refusal> {
    let bound = |pick: fn(f64, f64) -> f64, from: f64| mesh.points.iter().fold([from; 3], |b, p| std::array::from_fn(|x| pick(b[x], p[x])));
    let (low, high) = (bound(f64::min, f64::INFINITY), bound(f64::max, f64::NEG_INFINITY));
    let end = high[2];
    let area: f64 = mesh
        .triangles
        .iter()
        .map(|t| t.map(|c| mesh.points[c as usize]))
        .filter(|t| t.iter().all(|p| p[2] == end && p[1] >= 0.0))
        .map(|[a, b, c]| 0.5 * ((b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0])).abs())
        .sum();
    let mut touches = vec![];
    touch(&mesh, &mut touches, Touch::FIXED, |p| p[2] == 0.0);
    touch(&mesh, &mut touches, Touch { pull: [0.0, -100.0 / area, 0.0], ..Touch::default() }, |p| p[2] == end && p[1] >= 0.0);
    let part = Part { mesh, touch: touches, body: Body::default(), swing: None, material: Values::stiff(YOUNG, 0.3), warm: None };
    let solved = Solved::new(part, &Grid::round(low, high, side)?, 1e-4, &Cpu, &Stop::default())?;
    let work = solved.problem.loads.iter().map(|l| l.amount * solved.answer.at(l.node).map_or(0.0, |v| v[usize::from(l.axis)])).sum();
    Ok((solved, work))
}

/// The speed of each corner that lies on a face, for triangles on that face.
fn speeds(mesh: &Mesh, of: impl Fn([[f64; 3]; 3]) -> [f64; 3]) -> Speeds {
    let speed = mesh.triangles.iter().map(|t| of(t.map(|c| mesh.points[c as usize]))).collect();
    Speeds { speed, holds: (0.0, f64::INFINITY) }
}

/// A plate of 40 x 3 mm with a rib of 12 mm under its middle, 80 mm long.
fn ribbed(thick: f64) -> Mesh {
    let (w, t) = (0.02, thick / 2.0);
    // From a corner between rib and plate all of it can be seen.
    plate(vec![[t, 0.0], [w, 0.0], [w, 0.003], [-w, 0.003], [-w, 0.0], [-t, 0.0], [-t, -0.012], [t, -0.012]], 0.08)
}

/// Both sides of the rib go outwards by half of what it gets thicker.
fn thicker(mesh: &Mesh, thick: f64) -> Speeds {
    speeds(mesh, |t| if t.iter().all(|p| p[0].abs() == thick / 2.0 && p[0] == t[0][0] && p[1] <= 0.0) { [0.5; 3] } else { [0.0; 3] })
}

fn main() -> Result<(), Refusal> {
    let mut failed = false;
    let mut row = |what: &str, got: f64, known: f64, since: Instant| {
        let off = got / known - 1.0;
        let fine = off.abs() <= 0.05;
        failed |= !fine;
        println!("{} {what:<50} {:>10.4} {:>10.4} {:>+6.1}% of 5% {:>6.1} s", if fine { ' ' } else { '!' }, got * 1e3, known * 1e3, 100.0 * off, since.elapsed().as_secs_f64());
    };
    println!("  {:<50} {:>10} {:>10}   in mJ for each mm", "what", "its rate", "two solves");
    let since = Instant::now();
    // A bar gets thicker by the face above it.
    let mesh = |high: f64| bar(0.01, high, 0.06);
    let (high, step, side) = (0.0083, 0.0002, 0.00125);
    let (one, _) = solved(mesh(high), side)?;
    let up = speeds(&one.part.mesh, |t| if t.iter().all(|p| p[1] == high) { [1.0; 3] } else { [0.0; 3] });
    let two = (solved(mesh(high + step), side)?.1 - solved(mesh(high - step), side)?.1) / (2.0 * step * 1e3);
    row("a bar, how thick", work_rate(&one, &up)?, two, since);
    // A bar that gets thicker towards its foot only.
    let tapered = |more: f64| {
        let mut mesh = mesh(high);
        mesh.points.iter_mut().filter(|p| p[1] == high && p[2] == 0.0).for_each(|p| p[1] += more);
        mesh
    };
    let foot = speeds(&one.part.mesh, |t| if t.iter().all(|p| p[1] == high) { t.map(|p| if p[2] == 0.0 { 1.0 } else { 0.0 }) } else { [0.0; 3] });
    let two = (solved(tapered(step), side)?.1 - solved(tapered(-step), side)?.1) / (2.0 * step * 1e3);
    row("a bar, how thick at its foot", work_rate(&one, &foot)?, two, since);
    for (thick, side) in [(0.003, 0.00075), (0.0044, 0.00075)] {
        let since = Instant::now();
        let (one, _) = solved(ribbed(thick), side)?;
        let two = (solved(ribbed(thick + step), side)?.1 - solved(ribbed(thick - step), side)?.1) / (2.0 * step * 1e3);
        row(&format!("a rib of {} mm, how thick", thick * 1e3), work_rate(&one, &thicker(&one.part.mesh, thick))?, two, since);
    }
    // The thinnest rib that keeps the end from moving more than 0.05 mm.
    let since = Instant::now();
    let limit = 100.0 * 0.05e-3;
    let (mut tried, mut size) = (vec![], 0.002);
    let found = loop {
        let (one, work) = solved(ribbed(size), 0.00075)?;
        tried.push(Tried { size: size * 1e3, value: work, rate: work_rate(&one, &thicker(&one.part.mesh, size))? });
        println!("    a rib of {:.3} mm moves {:.4} mm", size * 1e3, work / 100.0 * 1e3);
        if (work / limit - 1.0).abs() < 0.01 || tried.len() == 6 {
            break work;
        }
        size = next_size(&tried, limit, [1.0, 10.0]).ok_or(Refusal::Empty)? * 1e-3;
    };
    let is_found = (found / limit - 1.0).abs() < 0.01 && tried.len() <= 4;
    println!("{} found the rib that moves 0.05 mm in {} solves, {:.1} s", if is_found { ' ' } else { '!' }, tried.len(), since.elapsed().as_secs_f64());
    let mesh = bar(0.01, 0.008, 0.06);
    let (one, _) = solved(mesh, 0.002)?;
    let is_refused = work_rate(&one, &speeds(&one.part.mesh, |_| [1.0; 3])).is_err();
    println!("{} a surface that moves where it is held is refused", if is_refused { ' ' } else { '!' });
    if failed || !is_found || !is_refused {
        eprintln!("A rate left its band (marked with !).");
        std::process::exit(1);
    }
    Ok(())
}
