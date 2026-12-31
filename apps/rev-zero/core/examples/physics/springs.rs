//! Springs, a spring that stays bent, pulleys, friction round a bend and stretched cords (T1 to T5), and trials and studies that feed each other (T9 and T10).

use crate::run::{Example, Outcome, Report, Run, length};

pub const EXAMPLES: &[Example] = &[
    Example { id: "T1", folder: "kitchen-scale", entry: "kitchen-scale.usda", fails: None, measure: weighs },
    Example { id: "T1b", folder: "clothes-peg", entry: "clothes-peg.usda", fails: None, measure: opens },
    Example { id: "T2", folder: "overstretched-spring", entry: "overstretched-spring.usda", fails: None, measure: stays_long },
    Example { id: "T3", folder: "block-and-tackle", entry: "block-and-tackle.usda", fails: None, measure: lifts },
    Example { id: "T4", folder: "rope-on-a-bollard", entry: "rope-on-a-bollard.usda", fails: None, measure: holds_fast },
    Example { id: "T5", folder: "catapult", entry: "catapult.usda", fails: None, measure: throws },
    Example { id: "T5b", folder: "stiff-cable", entry: "stiff-cable.usda", fails: None, measure: rubs },
    Example { id: "T9", folder: "hanging-basket", entry: "hanging-basket.usda", fails: None, measure: jerks },
    Example { id: "T10", folder: "diving-board", entry: "diving-board.usda", fails: None, measure: swings },
];

const G: f64 = 9.81;

/// Pulls more and more, evenly from one amount to another, until `look` is satisfied. Gives the pull at that moment.
fn ramp(
    run: &mut Run,
    pull: &str,
    [from, to]: [f64; 2],
    seconds: f64,
    mut look: impl FnMut(&Run) -> bool,
) -> Result<Option<f64>, Box<dyn std::error::Error>> {
    let start = run.time();
    run.pull(pull, from)?;
    let (mut now, mut failed) = (from, None);
    let seen = run.each(seconds, |run| {
        now = from + (to - from) * ((run.time() - start) / seconds).min(1.0);
        failed = run.pull(pull, now).err();
        failed.is_some() || look(run)
    })?;
    match failed {
        Some(error) => Err(error),
        None => Ok(seen.then_some(now)),
    }
}

fn stiffness(run: &Run, tendon: &str) -> Result<f64, Box<dyn std::error::Error>> {
    let found = run.world.tendons.iter().find(|other| other.name.ends_with(tendon));
    Ok(found.ok_or_else(|| format!("there is no tendon {tendon}"))?.stiffness)
}

/// The pan goes down by the weight over the stiffness of the spring, and the needle says how much that is.
fn weighs(example: &Example, report: &mut Report) -> Outcome {
    let mut run = example.run()?;
    let kilograms = run.mass(run.body("Weight")?);
    report.within("the weight, kg", kilograms, 1.0, 0.005);
    run.go(2.0)?;
    let way = kilograms * G / stiffness(&run, "Spring")?;
    report.within("way of the pan, mm", -run.joint("Press")? * 1e3, way * 1e3, 0.02);
    // Three quarters of a turn for 2 kg.
    report.within("what the needle shows, kg", run.joint("Turn")? / 135.0, kilograms, 0.02);
    Ok(())
}

/// The jaw turns by the torque over the stiffness, less the 20 degrees by which the spring is wound up when it is shut.
fn opens(example: &Example, report: &mut Report) -> Outcome {
    let mut run = example.run()?;
    let drive = run.world.joints[0].drive.as_ref().ok_or("the peg has no spring")?;
    let (stiffness, wound) = (drive.stiffness.to_radians(), drive.target.to_degrees());
    for torque in [0.35, 0.45] {
        ramp(&mut run, "Squeeze", [0.0, torque], 0.3, |_| false)?;
        run.go(0.5)?;
        report.within(&format!("opened with {torque} N m, degrees"), run.joint("Open")?, torque / stiffness + wound, 0.02);
    }
    ramp(&mut run, "Squeeze", [0.45, 0.2], 0.3, |_| false)?;
    run.go(0.5)?;
    report.holds("shut again with 0.2 N m", run.joint("Open")? < 0.5);
    Ok(())
}

/// Pulled by less than it can take, the spring goes back. Pulled by more, it keeps what is beyond.
fn stays_long(example: &Example, report: &mut Report) -> Outcome {
    for (pulled, stays) in [(30.0, 0.0), (60.0, 20.0), (100.0, 60.0)] {
        let mut run = example.run()?;
        run.go(0.5)?;
        // The ring hangs on it too.
        let weight = run.joint("Stretch")?;
        ramp(&mut run, "Pull", [0.0, -15.0], 3.0, |run| run.joint("Stretch").is_ok_and(|at| at < -pulled / 1e3))?;
        run.pull("Pull", 0.0)?;
        run.go(1.0)?;
        let left = (weight - run.joint("Stretch")?) * 1e3;
        report.near(&format!("longer after {pulled} mm, mm"), left, stays, 0.05 * stays.max(10.0));
    }
    Ok(())
}

/// A trial feeds a study: the basket falls until its cord goes tight, and the greatest pull is the load of the hook's study.
fn jerks(example: &Example, report: &mut Report) -> Outcome {
    let mut run = example.run()?;
    let (basket, spring) = (run.body("Basket")?, stiffness(&run, "Cord")?);
    let rest = run.world.tendons[0].rest.ok_or("the cord has no length at rest")?[1];
    let (weight, falls) = (run.mass(basket) * G, rest - run.tendon("Cord")?.0);
    let mut most: f64 = 0.0;
    run.each(1.0, |run| {
        most = most.max(run.tendon("Cord").map_or(f64::NAN, |(_, pull)| pull.abs()));
        false
    })?;
    // What it loses on its way down is what the cord holds then.
    report.within("greatest pull of the cord, N", most, weight * (1.0 + (1.0 + 2.0 * spring * falls / weight).sqrt()), 0.1);
    let (study, outcome) = example.study("the-jerk")?;
    let load = study.loads.first().and_then(|load| load.amount.get(2)).ok_or("the study has no load")?;
    report.within("load of the study of the hook, N", -load, most, 0.05);
    let safety = outcome.findings.iter().find(|finding| finding.name == "safety").ok_or("the study says nothing of safety")?;
    // Where the round peg of 10 mm meets its plate, 45 mm from the cord. Its radius there is what this leaves out.
    let stress = most * 45.0 / (std::f64::consts::PI * 1000.0 / 32.0);
    report.within("times that the hook could take it", safety.value, 276.0 / stress, 0.15);
    Ok(())
}

/// A study feeds a trial: how far the board bends is how stiff the spring is on which it swings.
fn swings(example: &Example, report: &mut Report) -> Outcome {
    // From the stand to the middle of the block, and to the end of the board.
    const BLOCK: f64 = 0.250;
    const END: f64 = 0.275;
    let (study, outcome) = example.study("sag")?;
    let load = -study.loads.first().and_then(|load| load.amount.get(2)).ok_or("the study has no load")?;
    let bend = outcome.findings.iter().find(|finding| finding.name == "bend").ok_or("the study says nothing of bending")?;
    // Beyond the block the board is straight.
    let sag = bend.value / 1e3 * 2.0 * BLOCK / (3.0 * END - BLOCK);
    let beam = 3.0 * 68.9e9 * 0.05 * 0.003_f64.powi(3) / 12.0 / BLOCK.powi(3);
    report.within("how far the board bends under the block, mm", sag * 1e3, load / beam * 1e3, 0.05);
    let mut run = example.run()?;
    let spring = run.world.joints[0].drive.as_ref().ok_or("the board has no spring")?.stiffness;
    report.within("spring of the board, N m for a radian", spring, load / sag * BLOCK * BLOCK, 0.05);
    // From one time through its middle to the next one the same way.
    let middle = -(run.mass(run.body("Plank")?) * G * run.at(run.body("Plank")?)[1].abs() / spring).to_degrees().abs();
    let (mut last, mut times) = (f64::NAN, vec![]);
    run.each(1.5, |run| {
        let now = run.joint("Bend").map_or(f64::NAN, |at| at.abs() + middle);
        if last < 0.0 && now >= 0.0 {
            times.push(run.time());
        }
        last = now;
        false
    })?;
    let (Some(first), Some(end)) = (times.first(), times.last()) else { return Err("it does not swing".into()) };
    let hertz = (times.len() - 1) as f64 / (end - first);
    // A board that bends swings along with 33 parts in 140 of its weight.
    let board = 2.7e3 * 0.05 * 0.003 * BLOCK;
    let known = (load / sag / (load / G + board * 33.0 / 140.0)).sqrt() / std::f64::consts::TAU;
    report.within("swings in a second", hertz, known, 0.05);
    Ok(())
}

/// The load hangs on four strands of one rope.
fn lifts(example: &Example, report: &mut Report) -> Outcome {
    let mut run = example.run()?;
    let (load, handle) = (run.mass(run.body("Load")?) * G, run.mass(run.body("Handle")?) * G);
    report.within("the load, kg", load / G, 2.0, 0.005);
    run.go(0.2)?;
    let pull = ramp(&mut run, "Pull", [0.0, -10.0], 8.0, |run| run.joint("Lift").is_ok_and(|up| up > 1e-4))?;
    // The handle's own weight pulls too.
    report.within("pull that lifts it, N", handle - pull.unwrap_or(f64::NAN), load / 4.0, 0.05);
    let before = [run.joint("Draw")?, run.joint("Lift")?];
    run.each(2.0, |run| run.joint("Lift").is_ok_and(|up| up > 0.03))?;
    let ratio = (before[0] - run.joint("Draw")?) / (run.joint("Lift")? - before[1]);
    report.within("way of the hand for each of the load", ratio, 4.0, 0.05);
    run.pull("Pull", 0.0)?;
    run.moves(&["Load", "Handle"], &[], report)?;
    run.tug("Handle", [0.0, 0.0, -1.0], 10.0, report)?;
    Ok(())
}

/// Round a bend, a rope holds e^(µθ) times what it is held with. Here that is once round.
fn holds_fast(example: &Example, report: &mut Report) -> Outcome {
    const HOLD: f64 = 10.0;
    let mut run = example.run()?;
    ramp(&mut run, "Hold", [0.0, -HOLD], 0.3, |_| false)?;
    run.go(0.3)?;
    let at_rest = run.joint("Give")?;
    // Before that it creeps by less than a millimetre.
    let slips = ramp(&mut run, "Wind", [0.0, 100.0], 5.0, |run| run.joint("Give").is_ok_and(|at| at > at_rest + 2e-3))?;
    report.within("pull that it holds, over the hold", slips.unwrap_or(f64::NAN) / HOLD, (0.3 * std::f64::consts::TAU).exp(), 0.05);
    Ok(())
}

/// What the cord loses goes into the arm and the ball, less what it takes to lift them.
fn throws(example: &Example, report: &mut Report) -> Outcome {
    let mut run = example.run()?;
    let (arm, ball) = (run.body("Arm")?, run.body("Ball")?);
    let axle = run.world.joints[0].at;
    let spring = stiffness(&run, "Cord")?;
    let rest = run.world.tendons[0].rest.ok_or("the cord has no length at rest")?[1];
    let held = |run: &Run| Ok::<_, Box<dyn std::error::Error>>(spring * (run.tendon("Cord")?.0 - rest).max(0.0).powi(2) / 2.0);
    let lifted = |run: &Run| G * (run.mass(arm) * run.at(arm)[2] + run.mass(ball) * run.at(ball)[2]);
    let start = held(&run)? + lifted(&run);

    // The ball is let go when it is fastest. Later it falls, and is faster again.
    let (mut fastest, mut left) = (0.0, start);
    run.each(0.15, |run| {
        let speed = length(run.speed(ball));
        if speed > fastest {
            fastest = speed;
            left = held(run).unwrap_or(f64::NAN) + lifted(run);
        }
        false
    })?;

    // Turning about the axle, the arm counts as its inertia, and the ball as its mass at its distance.
    let body = &run.world.bodies[arm];
    let out = length(crate::run::less(body.place.apply(body.mass.center), axle));
    let about = body.mass.inertia[1] + body.mass.kilograms * out * out;
    let far = length(crate::run::less(run.world.bodies[ball].place.at, axle));
    let whole = about + run.mass(ball) * far * far;
    report.within("speed of the ball, m/s", fastest, far * (2.0 * (start - left) / whole).sqrt(), 0.1);
    run.each(2.0, |run| run.at(ball)[2] < 0.015)?;
    report.holds("it lands more than half a metre away", run.at(ball)[0] > 0.5);
    Ok(())
}

/// A cable that rubs all along its way takes that much more to pull, and holds that much when it is eased.
fn rubs(example: &Example, report: &mut Report) -> Outcome {
    let mut run = example.run()?;
    let load = run.mass(run.body("Load")?) * G;
    let friction = run.world.tendons.first().ok_or("there is no cable")?.friction;
    let up = ramp(&mut run, "Pull", [0.0, -16.0], 10.0, |run| run.joint("Lift").is_ok_and(|up| up > 1e-3))?;
    report.within("pull that raises it, N", -up.unwrap_or(f64::NAN), load + friction, 0.05);
    // Between the two it stays where it is.
    run.each(5.0, |run| run.joint("Lift").is_ok_and(|up| up > 0.03))?;
    run.pull("Pull", -load)?;
    run.go(0.5)?;
    let before = run.joint("Lift")?;
    run.go(5.0)?;
    report.near("way in 5 s under a pull of its weight, mm", (run.joint("Lift")? - before) * 1e3, 0.0, 0.5);
    let start = run.joint("Lift")?;
    let down = ramp(&mut run, "Pull", [-load, 0.0], 10.0, |run| run.joint("Lift").is_ok_and(|up| up < start - 1e-3))?;
    report.within("pull at which it comes down, N", -down.unwrap_or(f64::NAN), load - friction, 0.05);
    Ok(())
}
