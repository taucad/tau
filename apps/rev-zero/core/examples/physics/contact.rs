//! How things rest, slide, roll, bounce and stick (C1 to C11).

use std::f64::consts::PI;

use rev_zero_core::materials::material;
use rev_zero_core::world::{Pose, World};

use crate::run::{Example, Outcome, Report, Run, Vector, length, less};

pub const EXAMPLES: &[Example] = &[
    Example { id: "C1", folder: "roly-poly", entry: "roly-poly.usda", fails: None, measure: stands_up },
    Example { id: "C2", folder: "phone-stand", entry: "phone-stand.usda", fails: None, measure: tips },
    Example { id: "C3", folder: "stone-arch", entry: "stone-arch.usda", fails: None, measure: stacks },
    Example { id: "C4", folder: "ramp", entry: "ramp.usda", fails: None, measure: slides },
    Example { id: "C5", folder: "ball-run", entry: "ball-run.usda", fails: None, measure: rolls },
    Example { id: "C6", folder: "bouncing-balls", entry: "bouncing-balls.usda", fails: None, measure: bounces },
    Example { id: "C7", folder: "ball-and-glass", entry: "ball-and-glass.usda", fails: None, measure: stops_what_is_fast },
    Example { id: "C8", folder: "note-magnet", entry: "note-magnet.usda", fails: None, measure: sticks },
    Example { id: "C9", folder: "shaker", entry: "shaker.usda", fails: None, measure: shakes },
    Example { id: "C10", folder: "puck-table", entry: "puck-table.usda", fails: None, measure: glides },
    Example { id: "C11", folder: "six-forms", entry: "six-forms.usda", fails: None, measure: lie },
];

/// What pulls everything down, in metres a second squared.
const GRAVITY: f64 = 9.81;
const UP: Vector = [0.0, 0.0, 1.0];

fn density(id: &str) -> Result<f64, String> {
    material(id).map(|row| row.density).ok_or_else(|| format!("there is no {id}"))
}

/// A gravity that leans by so many degrees towards y, as if the ground were tilted.
fn leaning(degrees: f64) -> Vector {
    let (sin, cos) = degrees.to_radians().sin_cos();
    [0.0, GRAVITY * sin, -GRAVITY * cos]
}

/// Its weight is that of its balls and of the slice of brass. Pushed over by 60 degrees, it stands up again.
fn stands_up(example: &Example, report: &mut Report) -> Outcome {
    // In metres: the round body, the slice at its bottom, and the head with what the body takes out of it.
    let (body, slice, head, apart) = (0.040, 0.014, 0.024, 0.055_f64);
    let ball = |r: f64| 4.0 / 3.0 * PI * r.powi(3);
    let brass = PI * slice * slice * (3.0 * body - slice) / 3.0;
    let lens = PI * (body + head - apart).powi(2) * (apart * apart + 2.0 * apart * (body + head) - 3.0 * (body - head).powi(2))
        / (12.0 * apart);
    let expected = brass * density("brass-c360")? + (ball(body) - brass) * density("beech")? + (ball(head) - lens) * density("oak")?;
    let lies_over = |degrees: f64| {
        move |world: &mut World| {
            let toy = &mut world.bodies[0];
            let (sin, cos) = (degrees.to_radians() / 2.0).sin_cos();
            // About the middle of the round body, so that it still touches the ground.
            let middle = [0.0, 0.0, body];
            let turn = Pose { at: middle, turn: [cos, sin, 0.0, 0.0] };
            toy.place = turn.after(&Pose { at: [0.0, 0.0, -body], ..Pose::HERE }).after(&toy.place);
        }
    };
    let mut run = example.run_with(&[], lies_over(60.0))?;
    let toy = run.body("Toy")?;
    report.within("weight, g", run.mass(toy) * 1e3, expected * 1e3, 0.01);
    // It was already leaning when the run began, so its lean is measured from there.
    let upright = turned_back(60.0);
    let mut most = f64::INFINITY;
    run.each(20.0, |run| {
        if run.time() > 19.0 {
            most = most.min(-angle(run.moved(toy).turned(upright), UP));
        }
        false
    })?;
    report.near("lean at the end, degrees", -most, 0.0, 2.0);
    Ok(())
}

/// Which way was up on a thing that leans by so many degrees about x.
fn turned_back(degrees: f64) -> Vector {
    let (sin, cos) = degrees.to_radians().sin_cos();
    [0.0, -sin, cos]
}

/// Between two directions, in degrees.
fn angle(a: Vector, b: Vector) -> f64 {
    let along: f64 = a.iter().zip(b).map(|(a, b)| a * b).sum();
    (along / (length(a) * length(b))).clamp(-1.0, 1.0).acos().to_degrees()
}

/// The phone stays on its stand. On a table that leans back, both tip over together once their centre of mass is behind the
/// edge they stand on.
fn tips(example: &Example, report: &mut Report) -> Outcome {
    let mut run = example.run()?;
    let (stand, phone) = (run.body("Stand")?, run.body("Phone")?);
    run.go(1.0)?;
    let before = [run.at(stand), run.at(phone)];
    run.go(10.0)?;
    let moved = length(less(run.at(phone), before[1])).max(length(less(run.at(stand), before[0])));
    report.near("way of phone and stand in 10 s, mm", moved * 1e3, 0.0, 0.5);

    let (one, other) = (run.mass(stand), run.mass(phone));
    let middle: Vector = std::array::from_fn(|i| (run.at(stand)[i] * one + run.at(phone)[i] * other) / (one + other));
    // A thing that is dropped onto a slope tips over sooner than one that has come to rest on it.
    let settled = run.world_now();
    // The back edge of the foot, in metres.
    let edge = 0.012;
    let expected = ((edge - middle[1]) / middle[2]).atan().to_degrees();
    // Between a slope where it stays and one where it falls.
    let (mut stays, mut falls) = (expected - 4.0, expected + 4.0);
    while falls - stays > 0.2 {
        let slope = (stays + falls) / 2.0;
        let mut run = Run::of(World { gravity: leaning(slope), ..settled.clone() })?;
        let has_fallen = run.each(4.0, |run| run.lean(stand, UP) > 10.0)?;
        if has_fallen { falls = slope } else { stays = slope }
    }
    report.near("slope at which it tips over, degrees", (stays + falls) / 2.0, expected, 1.0);
    Ok(())
}

/// Lets a body fall through all others, as if it were not there.
fn leave_out(world: &mut World, name: &str) {
    let Some(gone) = world.bodies.iter().position(|body| body.name.ends_with(name)) else { return };
    world.apart.extend((0..world.bodies.len()).filter(|body| *body != gone).map(|body| [body.min(gone), body.max(gone)]));
}

/// The arch stands without mortar. Without its keystone, the two halves fall against each other.
fn stacks(example: &Example, report: &mut Report) -> Outcome {
    let mut run = example.run()?;
    run.go(1.0)?;
    let stones: Vec<usize> = (0..run.world.bodies.len()).collect();
    let before: Vec<_> = stones.iter().map(|stone| run.at(*stone)).collect();
    run.go(10.0)?;
    let furthest = stones.iter().map(|stone| length(less(run.at(*stone), before[*stone]))).fold(0.0, f64::max);
    report.near("furthest that a stone went in 10 s, mm", furthest * 1e3, 0.0, 2.0);

    let mut run = example.run_with(&[], |world| {
        leave_out(world, "Keystone");
    })?;
    let neighbour = run.body("Stone5")?;
    let height = run.at(neighbour)[2];
    run.go(2.0)?;
    report.holds("comes down without its keystone", run.at(neighbour)[2] < height - 0.015);
    Ok(())
}

/// What goes faster than this over what it lies on slides, in metres a second.
const SLIDES: f64 = 0.005;

/// Each block starts to slide where the slope is atan of the friction between it and the board. That is the geometric mean
/// of the two materials' own.
fn slides(example: &Example, report: &mut Report) -> Outcome {
    slide(example.run()?, "", report)?;
    // A model says the same whichever of its parts comes first, and whichever way the frame lies that it is in.
    let changed = |change: fn(&str) -> String| {
        move |files: &mut std::collections::BTreeMap<String, Vec<u8>>| {
            if let Some(file) = files.get_mut("ramp.usda") {
                *file = change(&String::from_utf8_lossy(file)).into_bytes();
            }
        }
    };
    slide(example.run_of(changed(backwards), &[], |_| {})?, ", its parts in the other order", report)?;
    let lies = |world: &mut World| {
        let half = 15_f64.to_radians();
        let about = |axis: usize| {
            let mut turn = [half.cos(), 0.0, 0.0, 0.0];
            turn[axis + 1] = half.sin();
            Pose { at: [0.0; 3], turn }
        };
        // About X, then Y, then Z.
        world.gravity = about(2).after(&about(1)).after(&about(0)).turned([0.0, 0.0, -GRAVITY]);
        world.floor = None;
    };
    slide(example.run_of(changed(turned), &[], lies)?, ", all of it turned by 30 degrees about each axis", report)
}

/// The file with the things in its outermost one in the other order. Each begins with a line that is indented once.
fn backwards(file: &str) -> String {
    let Some((head, inside)) = file.split_once("\n{\n") else { return file.to_owned() };
    let inside = inside.trim_end().trim_end_matches('}');
    let mut things: Vec<String> = Vec::new();
    for line in inside.lines() {
        if line.starts_with("    def ") || things.is_empty() {
            things.push(String::new());
        }
        if let Some(thing) = things.last_mut() {
            thing.push_str(line);
            thing.push('\n');
        }
    }
    things.reverse();
    format!("{head}\n{{\n{}}}\n", things.concat())
}

/// The file with its outermost thing turned.
fn turned(file: &str) -> String {
    let turn = "    double3 xformOp:rotateXYZ = (30, 30, 30)\n    uniform token[] xformOpOrder = [\"xformOp:rotateXYZ\"]\n";
    file.replacen("\n{\n", &format!("\n{{\n{turn}\n"), 1)
}

fn slide(mut run: Run, how: &str, report: &mut Report) -> Outcome {
    let board = run.body("Board")?;
    let friction = |body: usize| run.world.bodies[body].shapes[0].material.friction;
    let blocks = ["Nylon", "Oak", "Rubber"];
    let mut left = Vec::new();
    for name in blocks {
        let body = run.body(name)?;
        let slope = (friction(board) * friction(body)).sqrt().atan().to_degrees();
        left.push((name, body, slope, None));
    }
    run.go(0.5)?;
    // Where a block is on the board. One that holds on creeps a little, so what counts is how fast it goes.
    let on_board = |run: &Run, body: usize| run.moved(board).inverse().apply(run.at(body));
    let mut before: Vec<_> = left.iter().map(|(_, body, ..)| on_board(&run, *body)).collect();
    while run.time() < 16.0 && left.iter().any(|(.., slid)| slid.is_none()) {
        run.go(0.02)?;
        for ((_, body, _, slid), before) in left.iter_mut().zip(&mut before) {
            let now = on_board(&run, *body);
            if slid.is_none() && length(less(now, *before)) > 0.02 * SLIDES {
                *slid = Some(run.joint("Tilt")?);
            }
            *before = now;
        }
    }
    for (name, _, slope, slid) in left {
        report.near(&format!("slope at which {name} slides{how}, degrees"), slid.unwrap_or(f64::NAN), slope, 1.0);
    }
    Ok(())
}

/// On felt a ball loses 5/7 of `b g / r` of its speed each second, where `b` is how far in front of its middle the ground
/// pushes. On the spot, a ball is taken along by a torque of its weight times the friction of spinning.
fn rolls(example: &Example, report: &mut Report) -> Outcome {
    let mut run = example.run()?;
    let (ball, spinner) = (run.body("Ball")?, run.body("Spinner")?);
    let shape = |run: &Run, body: usize| run.world.bodies[body].shapes[0].material.clone();
    let (resists, radius) = (shape(&run, ball).roll.ok_or("nothing says how the ball rolls")?, 0.008);
    let (spins, across) = (shape(&run, spinner).spin.ok_or("nothing says how the ball spins")?, 0.014);

    // While it still slips on the table that turns beneath it.
    run.go(0.02)?;
    let first = run.turning(spinner);
    run.go(0.2)?;
    let gain = (run.turning(spinner) - first) / 0.2;
    report.within("gain in spin, radians/s²", gain, spins * GRAVITY / (0.4 * across * across), 0.1);
    run.go(2.0)?;
    report.within("spin in the end, turns/s", run.turning(spinner) / (2.0 * PI), 2.0, 0.02);

    let mut run = example.run()?;
    if !run.each(5.0, |run| run.at(ball)[0] > 0.02)? {
        return Err("the ball does not reach the flat".into());
    }
    let (start, speed) = (run.at(ball)[0], run.speed(ball)[0]);
    run.go(8.0)?;
    let expected = 0.7 * speed * speed * radius / (resists * GRAVITY);
    report.within("way on the flat, mm", (run.at(ball)[0] - start) * 1e3, expected * 1e3, 0.1);
    report.near("speed in the end, mm/s", length(run.speed(ball)) * 1e3, 0.0, 1.0);
    Ok(())
}

/// A bounce is as high as the square of the share of the speed that is kept. One bounce depends on where in a step of the
/// solver the ball lands, so each value is the mean over drops from slightly different heights.
fn bounces(example: &Example, report: &mut Report) -> Outcome {
    const DROPS: u32 = 16;
    let first = example.run()?;
    for name in ["RubberBall", "OakBall", "SteelBall"] {
        let ball = first.body(name)?;
        let radius = 0.016;
        let keeps = first.world.bodies[ball].shapes[0].material.bounce;
        let mut shares = [0.0; 2];
        for drop in 0..DROPS {
            let mut world = first.world.clone();
            world.bodies[ball].place.at[2] += 0.01 * f64::from(drop) / f64::from(DROPS);
            let mut run = Run::of(world)?;
            let mut before = run.at(ball)[2] - radius;
            for share in &mut shares {
                run.each(1.0, |run| run.speed(ball)[2] > 0.05)?;
                let mut top = 0.0;
                run.each(1.0, |run| {
                    top = f64::max(top, run.at(ball)[2] - radius);
                    run.speed(ball)[2] < -0.05
                })?;
                *share += top / before / f64::from(DROPS);
                before = top;
            }
        }
        report.within(&format!("{name}, height of the first bounce over that of the drop"), shares[0], keeps * keeps, 0.1);
        report.within(&format!("{name}, second bounce over the first"), shares[1], keeps * keeps, 0.1);
    }
    Ok(())
}

/// The spring gives the ball more than 10 m/s, and the glass still stops it.
fn stops_what_is_fast(example: &Example, report: &mut Report) -> Outcome {
    let mut run = example.run()?;
    let ball = run.body("Ball")?;
    // The middle of the glass, and what of it stands free, in metres.
    let (middle, side, top) = (0.1215, 0.045, 0.090);
    let (mut fastest, mut furthest, mut goes_through) = (0.0, f64::NEG_INFINITY, false);
    let mut before = run.at(ball)[0];
    run.each(2.0, |run| {
        let [x, y, z] = run.at(ball);
        fastest = f64::max(fastest, run.speed(ball)[0]);
        if run.time() < 0.03 {
            furthest = f64::max(furthest, x);
        }
        // Later it may well fly over the glass or roll past it.
        goes_through |= (before < middle) != (x < middle) && y.abs() < side && z < top;
        before = x;
        false
    })?;
    report.holds(&format!("faster than 10 m/s ({fastest:.2})"), fastest > 10.0);
    // The front of the glass, less the radius of the ball.
    report.near("furthest place of its middle, mm", furthest * 1e3, 110.0, 3.0);
    report.holds("does not go through the glass", !goes_through);
    Ok(())
}

/// The magnet holds the note, and comes off at the two forces of its data sheet: straight off, and along the steel.
fn sticks(example: &Example, report: &mut Report) -> Outcome {
    let mut run = example.run()?;
    let (magnet, note) = (run.body("Magnet")?, run.body("Note")?);
    run.go(2.0)?;
    let before = [run.at(magnet), run.at(note)];
    run.go(10.0)?;
    let moved = length(less(run.at(magnet), before[0])).max(length(less(run.at(note), before[1])));
    report.near("way of magnet and note in 10 s, mm", moved * 1e3, 0.0, 0.5);

    // As the maker measures it: under a sheet of steel, straight down, and on top of one, along it. The hand pulls where the
    // magnet touches the steel, harder and harder, until the magnet is a millimetre away.
    let grip = [0.0, 0.0, 0.090];
    let along = [1.0, 0.0, 0.0];
    let away = [0.0, -1.0, 0.0];
    for (what, down, way, expected) in
        [("force to pull it off, N", away, away, 58.8), ("force to push it along, N", [0.0, 1.0, 0.0], along, 11.8)]
    {
        let mut run = example.run_with(&[], |world| {
            world.gravity = down.map(|part| part * GRAVITY);
            // Without the note.
            leave_out(world, "Note");
        })?;
        run.go(0.2)?;
        let start = run.at(magnet);
        let mut most = 0.0;
        let comes_off = run.each(4.0, |run| {
            let far = 0.01 * (run.time() - 0.2);
            run.hold(magnet, grip, std::array::from_fn(|i| grip[i] + far * way[i]), 2_000.0);
            most = f64::max(most, run.frame.hand);
            let gone = less(run.at(magnet), start);
            gone.iter().zip(way).map(|(gone, way)| gone * way).sum::<f64>() > 1e-3
        })?;
        if !comes_off {
            return Err(format!("it still holds at {most:.1} N").into());
        }
        report.within(what, most, expected, 0.1);
    }
    Ok(())
}

/// How far a thing slides to and fro on a tray that goes `size` metres to each side, `hertz` times a second, between two
/// ends of its way: worked out with friction that holds up to its most, and at its most where it slides.
fn left_behind(size: f64, hertz: f64, friction: f64) -> f64 {
    let turn = 2.0 * PI * hertz;
    let (step, most) = (1e-5, friction * GRAVITY);
    let (mut way, mut speed, mut time) = (0.0_f64, 0.0_f64, 0.0_f64);
    let mut ends = [f64::INFINITY, f64::NEG_INFINITY];
    while time < 6.0 / hertz {
        // The tray's acceleration, which a thing at rest on it has to be given.
        let asked = -size * turn * turn * (turn * time).cos();
        let next = if speed == 0.0 {
            if asked.abs() <= most { 0.0 } else { (asked.signum() * most - asked) * step }
        } else {
            speed + (-speed.signum() * most - asked) * step
        };
        // It stops where its speed would turn round.
        speed = if speed * next < 0.0 { 0.0 } else { next };
        way += speed * step;
        time += step;
        if time > 4.0 / hertz {
            ends = [ends[0].min(way), ends[1].max(way)];
        }
    }
    ends[1] - ends[0]
}

/// The block on the slow tray rides along, and the one on the fast tray is left behind. Friction gives both 0.3 g at most.
fn shakes(example: &Example, report: &mut Report) -> Outcome {
    let mut run = example.run()?;
    let pairs = [("SlowTray", "SlowBlock"), ("FastTray", "FastBlock")];
    let bodies = pairs.map(|(tray, block)| Ok::<_, Box<dyn std::error::Error>>([run.body(tray)?, run.body(block)?]));
    let [Ok(slow), Ok(fast)] = bodies else { return Err("a tray or a block is not there".into()) };
    let way = |run: &Run, [tray, block]: [usize; 2]| run.moved(block).at[0] - run.moved(tray).at[0];
    let mut ends = [[f64::INFINITY, f64::NEG_INFINITY]; 2];
    let mut tray = [f64::INFINITY, f64::NEG_INFINITY];
    run.each(4.0, |run| {
        if run.time() > 2.0 {
            for (ends, pair) in ends.iter_mut().zip([slow, fast]) {
                *ends = [ends[0].min(way(run, pair)), ends[1].max(way(run, pair))];
            }
            tray = [tray[0].min(run.moved(fast[0]).at[0]), tray[1].max(run.moved(fast[0]).at[0])];
        }
        false
    })?;
    let [slow, fast] = ends.map(|[least, most]| (most - least) * 1e3);
    report.within("way of the tray, mm", (tray[1] - tray[0]) * 1e3, 40.0, 0.01);
    report.near("the slow tray leaves its block behind by, mm", slow, left_behind(0.02, 1.5, 0.3) * 1e3, 1.0);
    report.within("the fast tray leaves its block behind by, mm", fast, left_behind(0.02, 3.0, 0.3) * 1e3, 0.05);
    Ok(())
}

/// Pushed slantwise and let go, a puck goes on straight and stops after v² / (2 µ g).
fn glides(example: &Example, report: &mut Report) -> Outcome {
    let mut run = example.run()?;
    let puck = run.body("Puck")?;
    let friction = run.world.bodies[puck].shapes[0].material.friction;
    report.within("weight, g", run.mass(puck) * 1e3, 100.0, 0.01);
    run.go(0.2)?;
    let slant = std::f64::consts::FRAC_1_SQRT_2;
    // Low, so that it does not tip.
    let grip = run.at(puck);
    let force = 3.0;
    run.each(1.0, |run| {
        let at = run.at(puck);
        let to = [at[0] + force * slant, at[1] + force * slant, at[2]];
        run.hold(puck, grip, to, 1.0);
        length(run.speed(puck)) >= 1.0
    })?;
    run.let_go();
    run.go(0.005)?;
    let (start, speed) = (run.at(puck), run.speed(puck));
    let fast = length(speed);
    run.go(1.5)?;
    let gone = less(run.at(puck), start);
    report.within("way until it stops, mm", length(gone) * 1e3, fast * fast / (2.0 * friction * GRAVITY) * 1e3, 0.05);
    report.near("angle between its way and the push, degrees", angle(gone, speed), 0.0, 1.0);
    Ok(())
}

/// Each weighs its volume times the density of oak, and lies still on the floor.
fn lie(example: &Example, report: &mut Report) -> Outcome {
    let mut run = example.run()?;
    let oak = density("oak")?;
    let ball = |x: f64, y: f64, z: f64| 4.0 / 3.0 * PI * x * y * z;
    let forms = [
        ("Block", 0.05 * 0.04 * 0.03),
        ("Egg", ball(0.026, 0.018, 0.014)),
        ("Bar", PI * 0.014 * 0.014 * 0.05),
        ("Pill", PI * 0.013 * 0.013 * 0.03 + ball(0.013, 0.013, 0.013)),
        ("Wedge", 0.05 * 0.04 * 0.03 / 2.0),
    ];
    let bodies = forms.map(|(name, volume)| (name, volume, run.body(name)));
    let before: Vec<Vector> = (0..run.world.bodies.len()).map(|body| run.at(body)).collect();
    run.go(5.0)?;
    for (name, volume, body) in bodies {
        let body = body?;
        report.within(&format!("{name}, weight, g"), run.mass(body) * 1e3, volume * oak * 1e3, 0.01);
        report.near(&format!("{name}, way in 5 s, mm"), length(less(run.at(body), before[body])) * 1e3, 0.0, 0.5);
    }
    Ok(())
}
