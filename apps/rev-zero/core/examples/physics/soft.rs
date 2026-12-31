//! How things bend, clip, squeeze, hang, dent, crumple and stay bent (D1 to D8).

use std::error::Error;
use std::f64::consts::PI;

use rev_zero_core::world::{Body, Drive, Held, Joint, Kind, Mass, MaterialValues, Motion, Pose, SoftForm, World};

use crate::run::{Example, Outcome, Report, Run, Vector, length, less};

pub const EXAMPLES: &[Example] = &[
    Example { id: "D1", folder: "sagging-shelf", entry: "sagging-shelf.usda", fails: None, measure: sags },
    Example { id: "D9", folder: "two-ways", entry: "two-ways.usda", fails: None, measure: agrees },
    Example { id: "D2", folder: "phone-case", entry: "phone-case.usda", fails: None, measure: clips },
    Example { id: "D3", folder: "pressed-sponge", entry: "pressed-sponge.usda", fails: None, measure: squeezes },
    Example { id: "D4", folder: "table-cloth", entry: "table-cloth.usda", fails: None, measure: drapes },
    Example { id: "D5", folder: "cable-clip", entry: "cable-clip.usda", fails: None, measure: hangs },
    Example { id: "D6", folder: "thumb-in-clay", entry: "thumb-in-clay.usda", fails: None, measure: keeps_a_dent },
    Example { id: "D7", folder: "crushed-can", entry: "crushed-can.usda", fails: None, measure: stays_crushed },
    Example { id: "D8", folder: "bent-metal", entry: "bent-metal.usda", fails: None, measure: springs_back },
];

const GRAVITY: f64 = 9.81;

fn young(material: &MaterialValues) -> Result<f64, String> {
    material.young.ok_or_else(|| "nobody said how stiff it is".to_owned())
}

/// The lowest and the highest of some numbers.
fn range(values: impl Iterator<Item = f64>) -> [f64; 2] {
    values.fold([f64::INFINITY, f64::NEG_INFINITY], |[low, high], value| [low.min(value), high.max(value)])
}

/// The mean over the points that are chosen.
fn mean(points: &[Vector], axis: usize, chosen: &[usize]) -> f64 {
    chosen.iter().map(|point| points[*point][axis]).sum::<f64>() / chosen.len() as f64
}

fn choose(points: &[Vector], is_wanted: impl Fn(&Vector) -> bool) -> Vec<usize> {
    (0..points.len()).filter(|point| is_wanted(&points[*point])).collect()
}

/// The formula is for a beam that is narrow and free to get wider where it is squeezed. This board is held at its whole width.
/// CalculiX gives this share of the formula's sag (`ccx-box.py` beside the charter).
const AS_WIDE_AS_IT_IS: f64 = 0.968;

/// A board that is held at one end, under a weight and its own.
fn sags(example: &Example, report: &mut Report) -> Outcome {
    let mut run = example.run()?;
    let (board, weight) = (run.soft("Board")?, run.body("Weight")?);
    let start = run.points(board).to_vec();
    let sides: [[f64; 2]; 3] = std::array::from_fn(|axis| range(start.iter().map(|point| point[axis])));
    // The wall ends at 0.
    let (long, wide, thick) = (sides[0][1], sides[1][1] - sides[1][0], sides[2][1] - sides[2][0]);
    let front = choose(&start, |point| point[0] > long - 1e-4);
    run.go(1.5)?;
    let sag = mean(&start, 2, &front) - mean(run.points(board), 2, &front);
    let bends = young(&run.world.softs[0].material)? * wide * thick.powi(3) / 12.0;
    let (load, at) = (run.mass(weight) * GRAVITY, run.at(weight)[0]);
    let own = run.world.softs[0].material.density * wide * thick * GRAVITY;
    let expected = load * at * at * (3.0 * long - at) / (6.0 * bends) + own * long.powi(4) / (8.0 * bends);
    report.within("sag of the front edge, mm", sag * 1e3, AS_WIDE_AS_IT_IS * expected * 1e3, 0.05);
    Ok(())
}

/// The same shelf by two solvers: MuJoCo bends it over time, and the study solves it at rest on a grid.
fn agrees(example: &Example, report: &mut Report) -> Outcome {
    sags(example, report)?;
    let mut run = example.run()?;
    let (board, weight) = (run.soft("Board")?, run.body("Weight")?);
    let (study, outcome) = example.study("at-rest")?;
    let load = study.loads.iter().find(|load| load.name == "weight").and_then(|load| load.amount.get(2)).ok_or("the study has no weight")?;
    report.within("weight in the study, N", -load, run.mass(weight) * GRAVITY, 0.02);
    let start = run.points(board).to_vec();
    run.go(1.5)?;
    // The study says how far the point goes that goes furthest.
    let far = |(point, before): (&Vector, &Vector)| (0..3).map(|axis| (point[axis] - before[axis]).powi(2)).sum::<f64>().sqrt();
    let furthest = run.points(board).iter().zip(&start).map(far).fold(0.0, f64::max);
    let bend = outcome.findings.iter().find(|finding| finding.name == "bend").ok_or("the study says nothing of bending")?;
    report.within("how far it bends in MuJoCo and in the study, mm", furthest * 1e3, bend.value, 0.05);
    Ok(())
}

/// The force that pushes one clip out of the way by its reach of 0.8 mm, by CalculiX with the same grid and the two ends of
/// the back held (`ccx-case.py` beside the charter).
const ONE_CLIP: f64 = 14.9;

/// Two fingers hold the case at both ends of its back.
fn held_by_its_ends(world: &mut World) {
    let case = &mut world.softs[0];
    let back = range(case.points.iter().map(|point| point[2]))[0];
    let end = range(case.points.iter().map(|point| point[1]))[1] - 0.0122;
    let points = choose(&case.points, |point| point[2] < back + 5e-5 && point[1].abs() > end);
    case.held.push(Held { body: world.bodies.len(), points: points.into_iter().map(|point| point as u32).collect() });
    world.bodies.push(Body {
        name: "/Fingers".to_owned(),
        parts: Vec::new(),
        place: Pose::HERE,
        mass: Mass { kilograms: 1.0, ..world.bodies[0].mass },
        kind: Kind::Fixed,
        shapes: Vec::new(),
    });
}

/// A phone goes into its case and comes out, and stays in when it is turned over and shaken.
fn clips(example: &Example, report: &mut Report) -> Outcome {
    // The phone starts 24 mm above its place.
    const ABOVE: f64 = 0.024;
    const SPEED: f64 = 0.07;
    const DAMPING: f64 = 1500.0;
    // A straight guide moves it at a steady speed, from this far above its place.
    let slide = |from: f64, speed: f64| -> Result<f64, Box<dyn Error>> {
        let mut run = example.run_with(&[], |world| {
            held_by_its_ends(world);
            world.bodies[0].place.at[2] -= ABOVE - from;
            let push = Drive { stiffness: 0.0, damping: DAMPING, target: 0.0, speed, most: None, yields: None };
            world.joints.push(Joint {
                name: "/Guide".to_owned(),
                carrier: None,
                body: 0,
                after: None,
                motion: Motion::Slide { limits: None },
                at: [0.0; 3],
                axis: [0.0, 0.0, 1.0],
                position: 0.0,
                drive: Some(push),
                friction: 0.0,
            });
        })?;
        let phone = run.body("Phone")?;
        // While the clips lean on its straight sides.
        let mut slides = Vec::new();
        run.each(0.012 / SPEED, |run| {
            let height = from + run.joint("Guide").unwrap_or(f64::NAN);
            if height > 0.003 && height < 0.006 {
                slides.push((run.time(), height));
            }
            false
        })?;
        let [(start, low), .., (end, high)] = slides[..] else { return Err("it does not slide".into()) };
        let motor = DAMPING * (speed - (high - low) / (end - start));
        Ok((motor - run.mass(phone) * GRAVITY).abs())
    };
    let run = example.run()?;
    let phone = run.body("Phone")?;
    let expected = 2.0 * ONE_CLIP * run.world.softs[0].material.friction;
    report.within("force that slides it on, N", slide(0.010, -SPEED)?, expected, 0.25);
    report.within("force that slides it off, N", slide(0.0, SPEED)?, expected, 0.25);
    let (start, weight) = (run.at(phone), run.mass(phone) * GRAVITY);

    // Turned over is the same as a pull upwards.
    let mut run = example.run_with(&[], |world| {
        held_by_its_ends(world);
        world.bodies[0].place.at[2] -= ABOVE;
        world.gravity = world.gravity.map(|pull| -pull);
    })?;
    let height = |run: &Run| run.at(phone)[2] - (start[2] - ABOVE);
    let is_out = |run: &Run| height(run) > 0.004;
    run.go(0.1)?;
    let begin = run.time();
    let shaken = run.each(0.25, |run| {
        let force = 5.0 * weight * (2.0 * PI * 8.0 * (run.time() - begin)).sin();
        run.push(phone, [0.0, 0.0, force]);
        is_out(run)
    })?;
    report.holds("stays on upside down and shaken at 5 g", !shaken);
    Ok(())
}

/// The formula is for a block that slides outwards freely on what presses it. This one sticks to the table and to the plate.
/// CalculiX gives this share of the formula's way (`ccx-box.py` beside the charter).
const ITS_FACES_STICK: f64 = 0.856;

/// A sponge under a plate.
fn squeezes(example: &Example, report: &mut Report) -> Outcome {
    let mut run = example.run()?;
    let (sponge, plate) = (run.soft("Sponge")?, run.body("Plate")?);
    let start = run.points(sponge).to_vec();
    let [wide, deep, high]: Vector = std::array::from_fn(|axis| {
        let [low, high] = range(start.iter().map(|point| point[axis]));
        high - low
    });
    let top = choose(&start, |point| point[2] > high - 1e-4);
    run.go(1.5)?;
    let squeezed = mean(&start, 2, &top) - mean(run.points(sponge), 2, &top);
    let force = run.mass(plate) * GRAVITY;
    let expected = force * high / (young(&run.world.softs[0].material)? * wide * deep);
    report.within("squeezed by the plate, mm", squeezed * 1e3, ITS_FACES_STICK * expected * 1e3, 0.05);
    Ok(())
}

/// How far the end of a strip or a cable hangs down that leaves its support level, and how sharply it bends there:
/// B θ'' = −w (L − s) cos θ, with θ the angle down, 0 at the start, and no bend at the end.
fn hanging(bends: f64, weight: f64, long: f64) -> (f64, f64) {
    const STEPS: usize = 20_000;
    let step = long / STEPS as f64;
    // Follows it from a bend at the start. Too little and it turns upwards again, too much and it curls up.
    let follow = |bend: f64| {
        let (mut angle, mut bend, mut drop) = (0.0_f64, bend, 0.0);
        for index in 0..STEPS {
            let rest = long - (index as f64 + 0.5) * step;
            let middle = angle + bend * step / 2.0;
            bend -= weight * rest * middle.cos() / bends * step;
            angle += bend * step;
            drop += middle.sin() * step;
            if angle > PI || angle < 0.0 {
                break;
            }
        }
        (drop, bend, angle)
    };
    let (mut low, mut high) = (0.0, weight * long * long / bends);
    for _ in 0..100 {
        let middle = (low + high) / 2.0;
        let (_, bend, angle) = follow(middle);
        if angle > PI || (angle >= 0.0 && bend > 0.0) { high = middle } else { low = middle }
    }
    (follow(low).0, low)
}

/// A cloth falls over a table.
fn drapes(example: &Example, report: &mut Report) -> Outcome {
    let mut run = example.run()?;
    let cloth = run.soft("Cloth")?;
    let start = run.points(cloth).to_vec();
    let half = range(start.iter().map(|point| point[0]))[1];
    // The table is 600 mm wide.
    let table = 0.300;
    run.go(2.0)?;
    let now = run.points(cloth);
    let middle = choose(&start, |point| length([point[0], point[1], 0.0]) < 0.1);
    let top = mean(now, 2, &middle);
    let ends = choose(&start, |point| {
        let (one, other) = (point[0].abs(), point[1].abs());
        one.max(other) > half - 1e-4 && one.min(other) < 0.015
    });
    let material = &run.world.softs[0].material;
    let SoftForm::Sheet { thickness, .. } = run.world.softs[0].form else { return Err("it is no sheet".into()) };
    let poisson = material.poisson.unwrap_or(0.0);
    let bends = young(material)? * thickness.powi(3) / (12.0 * (1.0 - poisson * poisson));
    let (expected, _) = hanging(bends, material.density * thickness * GRAVITY, half - table);
    report.within("overhang at the middle of a side, mm", (top - mean(now, 2, &ends)) * 1e3, expected * 1e3, 0.05);
    // The table top is 22 mm thick.
    let inside = choose(now, |point| {
        let (side, under) = (point[0].abs().max(point[1].abs()), top - point[2]);
        side < table - 0.001 && under > 0.002 && under < 0.021
    });
    report.near("points of the cloth that are in the table top", inside.len() as f64, 0.0, 0.0);
    run.moves(&[], &["Table"], report)?;
    run.tug("Cloth", [-1.0, -1.0, 0.0], 0.2, report)?;
    Ok(())
}

/// How a line of points bends: the angle of each piece, and the length that each bend is spread over.
fn bends(line: &[[f64; 2]]) -> (Vec<f64>, Vec<f64>) {
    let mut angles: Vec<f64> = Vec::new();
    let mut lengths = Vec::new();
    for pair in line.windows(2) {
        let (x, z) = (pair[1][0] - pair[0][0], pair[1][1] - pair[0][1]);
        let angle = z.atan2(x);
        let before = angles.last().copied().unwrap_or(0.0);
        angles.push(angle + ((before - angle) / (2.0 * PI)).round() * 2.0 * PI);
        lengths.push(x.hypot(z));
    }
    let spread = lengths.windows(2).map(|pair| (pair[0] + pair[1]) / 2.0).collect();
    (angles, spread)
}

/// A cable that a clip holds level hangs down.
fn hangs(example: &Example, report: &mut Report) -> Outcome {
    let mut run = example.run()?;
    let cable = run.soft("Cable")?;
    run.go(8.0)?;
    let soft = &run.world.softs[0];
    let SoftForm::Wire { radius } = soft.form else { return Err("it is no wire".into()) };
    let line: Vec<_> = run.points(cable).iter().map(|point| [point[0], point[2]]).collect();
    let (angles, spread) = bends(&line);
    let sharpest = angles.windows(2).zip(&spread).map(|(pair, long)| (pair[1] - pair[0]).abs() / long).fold(0.0, f64::max);
    let held = soft.held.first().map_or(0, |held| held.points.len());
    let free = soft.points.windows(2).skip(held.saturating_sub(1)).map(|pair| length(less(pair[1], pair[0]))).sum();
    let bends = young(&soft.material)? * PI * radius.powi(4) / 4.0;
    let (drop, bend) = hanging(bends, soft.material.density * PI * radius * radius * GRAVITY, free);
    report.within("smallest radius, mm", 1e3 / sharpest, 1e3 / bend, 0.10);
    let [low, high] = range(line.iter().map(|point| point[1]));
    report.within("how far its end hangs down, mm", (high - low) * 1e3, drop * 1e3, 0.05);
    Ok(())
}

/// A round tip is pressed into clay and lifted again.
fn keeps_a_dent(example: &Example, report: &mut Report) -> Outcome {
    let mut run = example.run()?;
    let (clay, tip) = (run.soft("Clay")?, run.body("Thumb")?);
    let start = run.points(clay).to_vec();
    let top = range(start.iter().map(|point| point[2]))[1];
    let under = choose(&start, |point| point[2] > top - 1e-4 && length([point[0], point[1], 0.0]) < 1e-3);
    if under.is_empty() {
        return Err("no point of the clay is under the tip".into());
    }
    let begin = run.time();
    run.each(1.0, |run| {
        let share = ((run.time() - begin) / 0.6).min(1.0);
        run.pull("Press", 40.0 * share).is_err()
    })?;
    run.pull("Press", 0.0)?;
    let raised = run.at(tip);
    run.hold(tip, run.world.bodies[tip].place.apply(run.world.bodies[tip].mass.center), [raised[0], raised[1], raised[2] + 0.02], 1e3);
    run.go(0.5)?;
    let dent = top - mean(run.points(clay), 2, &under);
    report.holds("a dent stays", dent > 0.001);
    // By CalculiX (`ccx-clay.py` beside the charter), with the 38 N that reach the clay.
    report.within("depth of the dent, mm", dent * 1e3, 3.3, 0.15);
    Ok(())
}

/// A press folds a can up and lifts again.
fn stays_crushed(example: &Example, report: &mut Report) -> Outcome {
    let mut run = example.run()?;
    let (can, plate) = (run.soft("Can")?, run.body("Plate")?);
    let start = run.points(can).to_vec();
    let high = |points: &[Vector]| {
        let [low, high] = range(points.iter().map(|point| point[2]));
        high - low
    };
    let SoftForm::Sheet { triangles, .. } = run.world.softs[0].form.clone() else { return Err("it is no sheet".into()) };
    let area = |points: &[Vector]| {
        let one = |[a, b, c]: [u32; 3]| {
            let (u, v) = (less(points[b as usize], points[a as usize]), less(points[c as usize], points[a as usize]));
            length([u[1] * v[2] - u[2] * v[1], u[2] * v[0] - u[0] * v[2], u[0] * v[1] - u[1] * v[0]]) / 2.0
        };
        triangles.iter().copied().map(one).sum::<f64>()
    };
    run.pull("Press", 5000.0)?;
    let is_down = run.each(0.4, |run| run.joint("Press_joint").is_ok_and(|way| way < -0.059))?;
    report.holds("the press goes down by 60 mm", is_down);
    let pressed = high(run.points(can));
    run.pull("Press", 0.0)?;
    let at = run.at(plate);
    let own = run.world.bodies[plate].place.apply(run.world.bodies[plate].mass.center);
    run.hold(plate, own, [at[0], at[1], at[2] + 0.1], 1e5);
    let is_clear = |run: &mut Run| {
        let top = range(run.points(can).iter().map(|point| point[2]))[1];
        let gone = run.at(plate)[2] - at[2];
        gone > 0.012 && gone > top - pressed + 0.004
    };
    report.holds("the press comes clear of it", run.each(0.1, is_clear)?);
    let (before, after) = (high(&start), high(run.points(can)));
    report.holds(&format!("stays crushed, at {:.0} of {:.0} mm", after * 1e3, before * 1e3), after < 0.65 * before);
    report.within("its metal, as an area in cm²", area(run.points(can)) * 1e4, area(&start) * 1e4, 0.015);
    Ok(())
}

/// How much of a bend springs back. `elastic` is the bend at which the outside starts to yield over the bend it was given.
fn springs(elastic: f64, is_round: bool) -> f64 {
    if elastic >= 1.0 {
        return 1.0;
    }
    if !is_round {
        return (1.5 - 0.5 * elastic * elastic) * elastic;
    }
    // The moment of a round section over the moment it would have if it did not yield.
    const SLICES: u32 = 2000;
    let (mut real, mut whole) = (0.0, 0.0);
    for slice in 0..SLICES {
        let at = (f64::from(slice) + 0.5) / f64::from(SLICES);
        let width = (1.0 - at * at).sqrt();
        real += at.min(elastic) * at * width;
        whole += at * at * width;
    }
    real / whole
}

/// A strip and a wire are folded, and let go.
fn springs_back(example: &Example, report: &mut Report) -> Outcome {
    let mut run = example.run()?;
    let leaf = run.body("Leaf")?;
    let edge = [0.044, 0.0, 0.025];
    let parts = [("Strip", false), ("Wire", true)];
    // Their middle lines, seen from the side.
    let line = |run: &Run, name: &str, start: &[Vector]| -> Result<Vec<[f64; 2]>, Box<dyn Error>> {
        let now = run.points(run.soft(name)?);
        let mut order: Vec<usize> = (0..start.len()).collect();
        order.sort_by(|a, b| start[*a][0].total_cmp(&start[*b][0]));
        let rows = order.chunk_by(|a, b| (start[*a][0] - start[*b][0]).abs() < 1e-5);
        Ok(rows.map(|row| [mean(now, 0, row), mean(now, 2, row)]).collect())
    };
    let starts = parts.map(|(name, _)| run.soft(name).map(|soft| run.points(soft).to_vec()).unwrap_or_default());
    run.pull("Fold", 6.0)?;
    run.go(1.8)?;
    let mut folded = Vec::new();
    for ((name, _), start) in parts.iter().zip(&starts) {
        folded.push(bends(&line(&run, name, start)?));
    }
    run.pull("Fold", 0.0)?;
    run.hold(leaf, edge, edge, 1e4);
    run.go(1.5)?;
    for (((name, is_round), start), (angles, spread)) in parts.iter().zip(&starts).zip(&folded) {
        let soft = run.world.softs.iter().find(|soft| soft.name.ends_with(name)).ok_or("it got lost")?;
        let half = match soft.form {
            SoftForm::Sheet { thickness, .. } => thickness / 2.0,
            SoftForm::Wire { radius } => radius,
            SoftForm::Solid { .. } => return Err("it is a solid".into()),
        };
        let strain = soft.material.yields.ok_or("it never yields")? / young(&soft.material)?;
        let back: f64 = angles
            .windows(2)
            .zip(spread)
            .map(|(pair, long)| (pair[1] - pair[0], long))
            .map(|(bend, long)| bend * springs(strain / half / (bend.abs() / long).max(1e-9), *is_round))
            .sum();
        let end = |angles: &[f64]| angles.last().copied().unwrap_or(0.0).to_degrees();
        let (now, _) = bends(&line(&run, name, start)?);
        report.within(&format!("{} stays bent by, degrees", name.to_lowercase()), end(&now), end(angles) - back.to_degrees(), 0.10);
    }
    Ok(())
}
