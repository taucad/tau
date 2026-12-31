//! How parts move on each other: hinges, slides, balls, motors, gears, loops, screws and clips (M1 to M13).

use std::error::Error;

use rev_zero_core::world::{Drive, Hold, World};

use crate::run::{Example, Outcome, Report, Run, Vector, length, less};

pub const EXAMPLES: &[Example] = &[
    Example { id: "M1", folder: "drawer-box", entry: "drawer-box.usda", fails: None, measure: stops },
    Example { id: "M2", folder: "ball-head", entry: "ball-head.usda", fails: None, measure: leans },
    Example { id: "M3", folder: "soft-lid", entry: "soft-lid.usda", fails: None, measure: closes },
    Example { id: "M4", folder: "cup-lift", entry: "cup-lift.usda", fails: None, measure: lifts },
    Example { id: "M5", folder: "gearbox", entry: "gearbox.usda", fails: None, measure: gears },
    Example { id: "M6", folder: "scissor-lift", entry: "scissor-lift.usda", fails: None, measure: rises },
    Example { id: "M7", folder: "screw-jack", entry: "screw-jack.usda", fails: None, measure: screws },
    Example { id: "M8", folder: "breakaway-clip", entry: "breakaway-clip.usda", fails: None, measure: lets_go },
    Example { id: "M9", folder: "joystick", entry: "joystick.usda", fails: None, measure: steers },
    Example { id: "M10", folder: "turntables", entry: "turntables.usda", fails: None, measure: runs_up },
    Example { id: "M11", folder: "joint-row", entry: "joint-row.usda", fails: None, measure: hang_in_a_row },
    Example { id: "M12", folder: "closed-loops", entry: "closed-loops.usda", fails: None, measure: go_round },
    Example { id: "M13", folder: "hand-crank-lamp", entry: "hand-crank-lamp.usda", fails: None, measure: lights_a_lamp },
];

const UP: Vector = [0.0, 0.0, 1.0];

fn gravity(world: &World) -> f64 {
    length(world.gravity)
}

fn joint_named<'a>(world: &'a World, name: &str) -> Result<&'a rev_zero_core::world::Joint, String> {
    let found = world.joints.iter().find(|joint| joint.name.ends_with(&format!("/{name}")));
    found.ok_or_else(|| format!("there is no joint {name}"))
}

fn drive(world: &World, name: &str) -> Result<Drive, String> {
    joint_named(world, name)?.drive.ok_or_else(|| format!("{name} has no drive"))
}

/// A lid and a drawer are pushed as far as they go, both ways. The limits are what the box is drawn for.
fn stops(example: &Example, report: &mut Report) -> Outcome {
    let mut run = example.run()?;
    run.moves(&["Lid", "Drawer"], &[], report)?;
    for (lid, drawer, angle, way) in [(-0.15, -3.0, -105.0, -0.075), (0.05, 3.0, 0.0, 0.0)] {
        run.pull("Lift_lid", lid)?;
        run.pull("Pull_drawer", drawer)?;
        run.go(3.0)?;
        report.near("angle of the lid, degrees", run.joint("Opening")?, angle, 1.0);
        report.near("way of the drawer, mm", run.joint("Drawer_slide")? * 1e3, way * 1e3, 0.2);
    }
    // Past upright, it stays open by itself.
    run.pull("Lift_lid", -0.15)?;
    run.go(2.0)?;
    run.pull("Lift_lid", 0.0)?;
    run.go(2.0)?;
    report.near("angle of the lid when let go, degrees", run.joint("Opening")?, -105.0, 1.0);
    // It comes as far as it goes, and no pull is enough for more.
    run.pull("Pull_drawer", 0.0)?;
    run.tug("Drawer", [0.0, -100.0, 0.0], 5.0, report)?;
    report.near("way of the drawer in a hand, mm", run.joint("Drawer_slide")? * 1e3, -75.0, 0.2);
    Ok(())
}

/// The stem has a radius of 5 mm, and meets a rim of 12 mm that is 9 mm above the ball's centre.
fn leans(example: &Example, report: &mut Report) -> Outcome {
    let reach = 12_f64.hypot(9.0);
    let most = ((5.0 / reach).acos() - (9_f64 / 12.0).atan()).to_degrees();
    for (toward, side) in [("the front", [0.0, -1.0]), ("the right", [1.0, 0.0]), ("a corner", [-0.6, 0.8])] {
        // Gravity that leans pushes it to that side.
        let mut run = example.run_with(&[], |world| {
            let g = gravity(world);
            world.gravity = [0.5 * g * side[0], 0.5 * g * side[1], -0.75_f64.sqrt() * g];
        })?;
        let head = run.body("Head")?;
        let mut furthest: f64 = 0.0;
        run.each(3.0, |run| {
            furthest = furthest.max(run.lean(head, UP));
            false
        })?;
        report.near(&format!("lean toward {toward}, degrees"), furthest, most, 1.0);
    }
    Ok(())
}

/// A lid that a damper slows has no speed to speak of, so the damper takes all of its weight but what dry friction holds.
/// The time to close is the sum of damping / (torque of the weight - friction) over the angle.
fn closes(example: &Example, report: &mut Report) -> Outcome {
    let mut run = example.run()?;
    let lid = run.body("Lid")?;
    let hinge = joint_named(&run.world, "Lid_hinge")?.clone();
    let damping = drive(&run.world, "Lid_hinge")?.damping;
    let arm = less(run.at(lid), hinge.at);
    let radius = arm[1].hypot(arm[2]);
    let weight = run.mass(lid) * gravity(&run.world) * radius;
    // How steep the way from the hinge to the centre of mass is, now and when the lid is closed.
    let (start, open) = (arm[2].atan2(-arm[1]), -hinge.position);
    const PARTS: u32 = 10_000;
    let step = open / f64::from(PARTS);
    let time: f64 =
        (0..PARTS).map(|i| step * damping / (weight * (start - (f64::from(i) + 0.5) * step).cos() - hinge.friction)).sum();
    let closed = run.each(4.0 * time, |run| run.joint("Lid_hinge").is_ok_and(|angle| angle > -0.5))?;
    report.within("time to close, s", if closed { run.time() } else { f64::NAN }, time, 0.1);

    let holds = (hinge.friction / weight).acos().to_degrees() - (start - open).to_degrees();
    for (angle, stays) in [(holds + 2.0, true), (holds - 2.0, false)] {
        let mut run = example.run_with(&[("Lid_hinge.position", -angle)], |_| {})?;
        run.go(5.0)?;
        let gone = run.joint("Lid_hinge")? + angle;
        report.holds(&format!("let go at {angle:.1} degrees, it {}: went {gone:.2}", if stays { "stays" } else { "falls" }), (gone < 0.5) == stays);
    }
    Ok(())
}

/// At rest, a motor carries every weight beyond it times how far out it is.
fn lifts(example: &Example, report: &mut Report) -> Outcome {
    let mut run = example.run()?;
    let shoulder = joint_named(&run.world, "Shoulder")?.clone();
    let motor = drive(&run.world, "Shoulder")?;
    let cup = run.body("Cup")?;
    let start = run.at(cup);
    run.go(10.0)?;
    let torque = motor.stiffness * (motor.target - run.joint("Shoulder")?.to_radians());
    let mut expected = 0.0;
    for name in ["Arm", "Hand", "Finger", "Other_finger", "Cup"] {
        let body = run.body(name)?;
        expected -= run.mass(body) * gravity(&run.world) * (run.at(body)[0] - shoulder.at[0]);
    }
    report.within("torque at the shoulder, N m", torque, expected, 0.05);
    let raised = (run.at(cup)[2] - start[2]) * 1e3;
    // The arm is 160 mm long and goes from 20 degrees below level to 25 above it.
    report.near("the cup went up by, mm", raised, 160.0 * (20_f64.to_radians().sin() + 25_f64.to_radians().sin()), 5.0);
    report.near("lean of the cup, degrees", run.lean(cup, UP), 0.0, 2.0);
    Ok(())
}

/// 14 teeth turn 28, the other way.
fn gears(example: &Example, report: &mut Report) -> Outcome {
    // The housing is an exact model, whose kernel is not here. It only holds the wheels, so a plate does as well.
    let plate = |files: &mut std::collections::BTreeMap<String, Vec<u8>>| {
        files.insert("housing.scad".to_owned(), b"translate([-60, -35, 0]) cube([120, 70, 5]);".to_vec());
        if let Some(text) = files.get_mut("gearbox.usda") {
            let changed = String::from_utf8_lossy(text).replace("@./housing.ts@", "@./housing.scad@");
            *text = changed.into_bytes();
        }
    };
    let mut run = example.run_of(plate, &[], |_| {})?;
    let still = run.world.clone();
    run.pull("Turn_crank", 2e-5)?;
    run.each(10.0, |run| run.joint("Crank").is_ok_and(|angle| angle > 350.0))?;
    let (crank, output) = (run.joint("Crank")?, run.joint("Output")?);
    report.near("the small wheel turned, degrees", crank, 350.0, 5.0);
    report.within("turns of the big wheel for one of the small", output / crank, -14.0 / 28.0, 0.01);

    // How hard the big wheel is held when neither wins.
    let hand = 0.05;
    let (mut low, mut high) = (0.0, 0.2);
    for _ in 0..12 {
        let load = (low + high) / 2.0;
        let mut run = Run::of(still.clone())?;
        run.pull("Turn_crank", hand)?;
        run.pull("Load", load)?;
        run.go(0.02)?;
        if run.joint("Crank")? > 0.0 { low = load } else { high = load }
    }
    report.within("torque of the big wheel for one of the small", (low + high) / 2.0 / hand, 28.0 / 14.0, 0.05);
    Ok(())
}

/// Virtual work: what the cable gives over a short way is what the weights gain in height. With a flat arm of length L at
/// an angle, the rollers are L cos away and each storey is L sin high.
fn rises(example: &Example, report: &mut Report) -> Outcome {
    for angle in [15.0, 25.0, 40.0] {
        let mut run = example.run_with(&[("Raise.position", angle)], |_| {})?;
        let g = gravity(&run.world);
        let of = |name: &str| run.body(name).map(|body| run.mass(body) * g);
        // Weights by how many storeys each is up.
        let storeys = (of("Lower")? + of("Lower_cross")?) / 2.0 + (of("Upper")? + of("Upper_cross")?) * 1.5
            + (of("Platform")? + of("Weight")?) * 2.0;
        let expected = storeys / f64::to_radians(angle).tan();
        // A hand that pulls until the lift stands where it should.
        let (platform, mut pull, mut before) = (run.body("Platform")?, expected / 2.0, angle);
        run.each(8.0, |run| {
            let now = run.joint("Raise").unwrap_or(f64::NAN);
            let speed = (now - before) / run.world.step;
            before = now;
            pull += 60.0 * (angle - now) * run.world.step;
            run.pull("Winch", (pull + 40.0 * (angle - now) - 5.0 * speed).clamp(0.0, 400.0)).is_err()
        })?;
        // Its pin is 16 mm above the ground when the lift is flat.
        let pin = run.point(platform, run.world.bodies[platform].place.at)[2] - 0.016;
        report.near(&format!("height at {angle} degrees, mm"), pin * 1e3, 360.0 * f64::to_radians(angle).sin(), 1.0);
        report.near("lean of the platform, degrees", run.lean(platform, UP), 0.0, 0.5);
        report.within("force of the cable, N", run.tendon("Cable")?.1, expected, 0.05);
    }
    Ok(())
}

/// One turn is one step of the thread, 4 mm, whatever the load.
fn screws(example: &Example, report: &mut Report) -> Outcome {
    let mut run = example.run()?;
    let thread = joint_named(&run.world, "Turn")?.friction;
    let load = run.body("Load")?;
    let weight = (run.mass(load) + run.mass(run.body("Screw")?)) * gravity(&run.world);
    // Let go, it stays: friction holds more than the load's torque.
    run.go(1.0)?;
    report.near("way down when let go, mm", run.joint("Lift")? * 1e3, 0.0, 0.05);
    let start = (run.joint("Turn")?, run.at(load)[2]);
    let needed = weight * 0.004 / std::f64::consts::TAU + thread;
    let (mut least, mut most) = (0.0, 2.0 * needed);
    for _ in 0..10 {
        let torque = (least + most) / 2.0;
        let mut run = Run::of(run.world.clone())?;
        run.pull("Handle", torque)?;
        run.go(0.5)?;
        if run.joint("Turn")? > 1.0 { most = torque } else { least = torque }
    }
    report.within("torque to raise it, N m", (least + most) / 2.0, needed, 0.05);
    run.pull("Handle", needed * 1.05)?;
    run.each(20.0, |run| run.joint("Turn").is_ok_and(|angle| angle > 3.0 * 360.0))?;
    let turns = (run.joint("Turn")? - start.0) / 360.0;
    report.near("turns of the nut", turns, 3.0, 0.05);
    report.within("lift for each turn, mm", (run.at(load)[2] - start.1) * 1e3 / turns, 4.0, 0.01);
    Ok(())
}

/// The cord pulls harder and harder. With the weight of the keys, that is what the clip feels.
fn lets_go(example: &Example, report: &mut Report) -> Outcome {
    let mut run = example.run()?;
    let keys = run.body("Keys")?;
    let holds = |run: &Run| run.tie("Clip").ok().flatten().is_some();
    let weight = run.mass(keys) * gravity(&run.world);
    let start = run.at(keys);
    run.go(1.0)?;
    report.within("force in the clip with only the keys, N", run.tie("Clip")?.map_or(f64::NAN, |strain| strain.force), weight, 0.05);
    let mut pull = 0.0;
    run.each(40.0, |run| {
        pull += 1.0 * run.world.step;
        let _ = run.pull("Pull", pull);
        !holds(run)
    })?;
    report.within("force when it lets go, N", pull + weight, 25.0, 0.05);
    run.pull("Pull", 0.0)?;
    run.go(1.0)?;
    report.holds("the keys fell", start[2] - run.at(keys)[2] > 0.02);
    Ok(())
}

/// A stick on one joint with six ways: two of them are free up to 25 degrees, each with its spring, and four are held.
fn steers(example: &Example, report: &mut Report) -> Outcome {
    // Pushed sideways by its own weight, as if the desk stood on its side. The spring bears the torque of that, which is less the
    // further it leans.
    let push = 9.81;
    let mut run = example.run_with(&[], |world| world.gravity = [push, 0.0, 0.0])?;
    let stiffness = drive(&run.world, "Lean.rotY")?.stiffness;
    let pivot = joint_named(&run.world, "Lean.rotY")?.at;
    let stick = run.body("Stick")?;
    let torque = run.mass(stick) * push * (run.at(stick)[2] - pivot[2]);
    let expected = (0..50).fold(0.0_f64, |lean, _| torque * lean.cos() / stiffness);
    run.go(3.0)?;
    report.within("lean under its own weight, degrees", run.lean(stick, UP), expected.to_degrees(), 0.02);
    // As hard as it takes to get to the ends.
    let most = 25_f64.to_radians();
    let corner = (most.cos() * most.cos()).acos().to_degrees();
    for (name, toward, lean) in [("the side", [1.0, 0.0], 25.0), ("the front", [0.0, -1.0], 25.0), ("a corner", [1.0, -1.0], corner)] {
        let mut run = example.run_with(&[], |world| world.gravity = [100.0 * toward[0], 100.0 * toward[1], 0.0])?;
        run.go(2.0)?;
        report.near(&format!("lean toward {name}, degrees"), run.lean(stick, UP), lean, 1.0);
        report.near(&format!("way of its ball toward {name}, mm"), length(less(run.point(stick, pivot), pivot)) * 1e3, 0.0, 0.1);
    }
    Ok(())
}

/// A motor that is only told a speed falls behind by its friction over its damping. One with a spring stops where that pushes
/// as hard as the motor, give or take what friction holds.
fn runs_up(example: &Example, report: &mut Report) -> Outcome {
    let mut run = example.run()?;
    let (free, sprung) = (drive(&run.world, "Free_spin")?, drive(&run.world, "Sprung_spin")?);
    let friction = joint_named(&run.world, "Free_spin")?.friction;
    run.go(3.0)?;
    report.within("speed of the first, rad/s", run.turning(run.body("Free")?), free.speed - friction / free.damping, 0.02);
    let rest = sprung.damping * sprung.speed / sprung.stiffness;
    report.near("angle of the second, degrees", run.joint("Sprung_spin")?, rest.to_degrees(), (friction / sprung.stiffness).to_degrees() + 0.1);
    report.near("speed of the second, rad/s", run.turning(run.body("Sprung")?), 0.0, 0.01);
    Ok(())
}

/// A generator with a lamp. Turned by a hand it is a rate that is resisted, and fed with volts the same numbers make it a motor.
fn lights_a_lamp(example: &Example, report: &mut Report) -> Outcome {
    // Volts for a radian a second, newton metres for an ampere, and ohms.
    let (gives, ohms) = (0.5, 10.0);
    let (study, outcome) = example.study("once-a-second")?;
    let volts = study.held.first().and_then(|held| held.amount.first()).copied().ok_or("the study feeds nothing")?;
    let watts = outcome.findings.iter().find(|finding| finding.name == "loss").ok_or("the study says nothing of heat")?.value;
    let turns = |run: &mut Run, start: f64| -> Result<f64, Box<dyn Error>> {
        run.go(start)?;
        let from = run.joint("Generator")?;
        run.go(2.0)?;
        Ok((run.joint("Generator")? - from).to_radians() / 2.0)
    };
    let mut run = example.run()?;
    report.within("what is felt, N m s for a radian", drive(&run.world, "Generator")?.damping, gives * gives / ohms, 1e-4);
    // As hard as it holds back when it is turned once in a second.
    let hard = gives * volts / ohms;
    run.pull("Turn_the_wheel", hard)?;
    let speed = turns(&mut run, 1.0)?;
    report.within("speed at which a hand turns it, rad/s", speed, volts / gives, 0.02);
    report.within("what the hand puts in and what the lamp of the study makes, W", hard * speed, watts, 0.02);
    let mut fed = example.run_with(&[], |world| {
        if let Some(drive) = world.joints.iter_mut().find_map(|joint| joint.drive.as_mut()) {
            drive.speed = 1.0 / gives;
        }
    })?;
    let speed = turns(&mut fed, 1.0)?;
    report.within("speed when it is fed with 1 V, rad/s", speed, 1.0 / gives, 0.02);
    Ok(())
}

/// Down is suddenly slantwise, to the front and to the right. What hangs swings to twice the angle that it would rest at.
fn hang_in_a_row(example: &Example, report: &mut Report) -> Outcome {
    let (right, front) = (0.2_f64, 0.3_f64);
    let mut run = example.run_with(&[], |world| {
        let g = gravity(world);
        world.gravity = [right * g, -front * g, -g];
    })?;
    let names = ["Turns", "Slides", "Meets", "Holds"];
    let mut bodies = [0; 4];
    for (body, name) in bodies.iter_mut().zip(names) {
        *body = run.body(name)?;
    }
    // The bar itself is not in the line of its joint: how far it leans, and how far its top goes.
    let tops = bodies.map(|body| run.world.bodies[body].place.at);
    let (mut lean, mut way) = ([0.0_f64; 4], [0.0_f64; 4]);
    run.each(1.0, |run| {
        for (i, body) in bodies.into_iter().enumerate() {
            lean[i] = lean[i].max(run.lean(body, UP));
            way[i] = way[i].max(length(less(run.point(body, tops[i]), tops[i])) * 1e3);
        }
        false
    })?;
    report.within("Turns, furthest lean, degrees", lean[0], 2.0 * front.atan().to_degrees(), 0.03);
    report.within("Slides, way, mm", way[1], 18.0, 0.03);
    report.within("Meets, furthest lean, degrees", lean[2], 2.0 * right.hypot(front).atan().to_degrees(), 0.03);
    for (what, found, band) in [
        ("Turns, way of its top, mm", way[0], 0.1),
        ("Slides, furthest lean, degrees", lean[1], 0.1),
        ("Meets, way of its top, mm", way[2], 0.1),
        ("Holds, furthest lean, degrees", lean[3], 0.1),
        ("Holds, way of its top, mm", way[3], 0.1),
    ] {
        report.near(what, found, 0.0, band);
    }
    Ok(())
}

/// Two loops go round and stay closed. The third is a triangle of bars and does not move.
fn go_round(example: &Example, report: &mut Report) -> Outcome {
    for (name, pull, torque) in [("Point", "Turn_point", 0.02), ("Pin", "Turn_pin", 0.02), ("Welded", "Turn_welded", 1.0)] {
        let mut run = example.run()?;
        let (coupler, rocker) = (run.body(&format!("{name}_coupler"))?, run.body(&format!("{name}_rocker"))?);
        let tie = run.world.ties.iter().find(|tie| tie.name.ends_with(&format!("{name}_C"))).ok_or("nothing closes the loop")?;
        let (Hold::Meet { at, .. } | Hold::Hinge { at, .. } | Hold::Weld { at, .. }) = tie.hold else { return Err("it is no such tie".into()) };
        run.pull(pull, torque)?;
        let (crank, mut gap) = (format!("{name}_A"), 0.0_f64);
        let (mut most, mut swing) = (0.0_f64, [f64::INFINITY, f64::NEG_INFINITY]);
        run.each(6.0, |run| {
            gap = gap.max(length(less(run.point(coupler, at), run.point(rocker, at))) * 1e3);
            most = most.max(run.joint(&crank).map_or(0.0, f64::abs));
            let angle = run.joint(&format!("{name}_D")).unwrap_or(f64::NAN);
            swing = [swing[0].min(angle), swing[1].max(angle)];
            most > 720.0
        })?;
        report.near(&format!("{name}, gap where the loop closes, mm"), gap, 0.0, 0.1);
        if name == "Welded" {
            report.near("Welded, way of the crank, degrees", most, 0.0, 0.1);
            continue;
        }
        report.holds(&format!("{name}, the crank goes round twice"), most > 720.0);
        // The rocker turns back where crank and coupler are in one line: 60 + 20 and 60 - 20 mm from the crank's pin.
        let corner = |far: f64| ((40.0_f64.powi(2) + 60.0_f64.powi(2) - far * far) / (2.0 * 40.0 * 60.0)).acos().to_degrees();
        report.near(&format!("{name}, swing of the rocker, degrees"), swing[1] - swing[0], corner(80.0) - corner(40.0), 0.5);
    }
    Ok(())
}
