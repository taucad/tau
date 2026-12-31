//! Tendons that move a skeleton, and muscles (T6 and T7). What is expected is written here from the sources in
//! `scripts/limbs.py`, and not taken from the models it writes.

use std::error::Error;

use rev_zero_core::laws::Curve;
use rev_zero_core::world::{Drive, Motion, PullOn};

use crate::run::{Example, Outcome, Report, Run};

pub const EXAMPLES: &[Example] = &[
    Example { id: "T6", folder: "hand", entry: "hand.usda", fails: None, measure: hand },
    Example { id: "T7", folder: "elbow", entry: "elbow.usda", fails: None, measure: elbow },
];

/// How far a tendon may be from its lever arm times the angle, and a muscle from its force.
const BAND: f64 = 0.1;

/// Takes a joint to an angle and keeps it there.
const STIFF: Drive = Drive { stiffness: 1.0, damping: 0.02, target: 0.0, speed: 0.0, most: None, yields: None };

/// The fingers, and how thick their joints are beside those of the index finger: as the root of the length of the bone.
const FINGERS: [(&str, f64); 4] = [("Index", 39.78), ("Middle", 44.63), ("Ring", 41.37), ("Little", 32.74)];

/// Lever arms in mm at the knuckle, the middle joint, the last joint, and sideways at the knuckle, of the index finger.
/// Lee and others 2014, after An 1983.
const FINGER: [(&str, [f64; 4]); 6] = [
    ("deep_flexor", [11.6, 7.9, 4.1, 0.0]),
    ("surface_flexor", [12.3, 6.2, 0.0, 0.0]),
    ("extensor", [-6.7, -2.8, -2.1, 0.0]),
    ("lumbrical", [3.0, -1.9, -1.0, 5.7]),
    ("thumbward_interosseous", [5.9, 0.0, 0.0, 5.5]),
    ("littleward_interosseous", [3.6, 0.0, 0.0, -6.0]),
];

/// At the wrist, bending and tilting. Garland and others 2018.
const WRIST: [(&str, [f64; 2]); 6] = [
    ("Wrist_flexor_thumbward", [12.2, 10.2]),
    ("Wrist_flexor_littleward", [11.3, -11.7]),
    ("Wrist_extensor_long", [-6.6, 17.2]),
    ("Wrist_extensor_short", [-10.8, 10.0]),
    ("Wrist_extensor_littleward", [-4.0, -23.7]),
    ("Thumb_abductor_long", [6.8, 23.6]),
];

/// Tendons of the fingers where they pass the wrist, in the order of [`FINGERS`]. Holzbaur and others 2005.
const PASSING: [(&str, [f64; 4]); 3] = [
    ("deep_flexor", [13.0, 13.0, 13.0, 12.0]),
    ("surface_flexor", [15.0, 15.0, 15.0, 16.0]),
    ("extensor", [-16.0, -15.0, -14.0, -11.0]),
];

/// Smutz and others 1998.
const THUMB: [(&str, &str, f64, f64); 3] = [
    ("Thumb_flexor", "tip", 80.0, 9.0),
    ("Thumb_flexor", "knuckle", 60.0, 13.6),
    ("Thumb_extensor_long", "tip", 80.0, -5.2),
];

/// Which way a tendon that is pulled alone moves its joints: 1 bends them, or leads towards the thumb.
const FINGER_WAYS: [(&str, &[(&str, f64)]); 6] = [
    ("deep_flexor", &[("knuckle", 1.0), ("bend", 1.0), ("tip", 1.0)]),
    ("surface_flexor", &[("knuckle", 1.0), ("bend", 1.0)]),
    ("extensor", &[("knuckle", -1.0), ("bend", -1.0), ("tip", -1.0)]),
    ("lumbrical", &[("knuckle", 1.0), ("bend", -1.0), ("tip", -1.0), ("spread", 1.0)]),
    ("thumbward_interosseous", &[("knuckle", 1.0), ("spread", 1.0)]),
    ("littleward_interosseous", &[("knuckle", 1.0), ("spread", -1.0)]),
];
const THUMB_WAYS: [(&str, &[(&str, f64)]); 7] = [
    ("flexor", &[("base_bend", 1.0), ("knuckle", 1.0), ("tip", 1.0)]),
    ("extensor_long", &[("base_bend", -1.0), ("knuckle", -1.0), ("tip", -1.0)]),
    ("extensor_short", &[("base_bend", -1.0), ("knuckle", -1.0)]),
    ("abductor_long", &[("base_bend", -1.0), ("base_spread", 1.0)]),
    ("abductor_short", &[("base_spread", 1.0)]),
    ("opposer", &[("base_bend", 1.0), ("base_spread", 1.0)]),
    ("adductor", &[("base_bend", 1.0), ("base_spread", -1.0)]),
];
const WRIST_WAYS: [(&str, &[(&str, f64)]); 5] = [
    ("flexor_thumbward", &[("bend", 1.0), ("tilt", 1.0)]),
    ("flexor_littleward", &[("bend", 1.0), ("tilt", -1.0)]),
    ("extensor_long", &[("bend", -1.0), ("tilt", 1.0)]),
    ("extensor_short", &[("bend", -1.0), ("tilt", 1.0)]),
    ("extensor_littleward", &[("bend", -1.0), ("tilt", -1.0)]),
];

fn name(limb: &str, end: &str) -> String {
    format!("{limb}_{end}")
}

/// How far each tendon runs, one kind of joint at a time, and which joints it moves when it is pulled alone.
fn hand(example: &Example, report: &mut Report) -> Outcome {
    let rest = example.run()?;
    let joints: Vec<String> = rest.world.joints.iter().filter(|joint| joint.motion != Motion::Hold).map(|joint| joint.name.clone()).collect();
    let short = |path: &str| path.rsplit('/').next().unwrap_or_default().to_owned();
    // The hand with all its joints at 0, but for those named here. Without weight, so that nothing sags.
    let posed = |bent: &[(String, f64)]| -> Result<Run, Box<dyn Error>> {
        let mut world = rest.world.clone();
        world.gravity = [0.0; 3];
        world.bodies.iter_mut().for_each(|body| body.shapes.clear());
        for joint in &mut world.joints {
            let angle = bent.iter().find(|(name, _)| short(&joint.name) == *name).map_or(0.0, |(_, angle)| *angle);
            joint.drive = Some(Drive { target: angle.to_radians(), ..STIFF });
        }
        let mut run = Run::of(world)?;
        run.go(0.5)?;
        Ok(run)
    };
    let mut runs = Vec::new();
    // `joints` are those that turned, and the first letters of a tendon's name say which of them it passes.
    let mut between = |what: &str, joints: &[(String, f64)], from: &Run, to: &Run, tendons: Vec<(String, f64)>| -> Outcome {
        for (tendon, arm) in tendons {
            let limb = tendon.split('_').next().unwrap_or_default();
            let (joint, _) = joints.iter().find(|(joint, _)| joints.len() == 1 || joint.starts_with(limb)).ok_or("no joint turned")?;
            let turn = to.joint(joint)? - from.joint(joint)?;
            let ran = (from.tendon(&tendon)?.0 - to.tendon(&tendon)?.0) * 1e3;
            runs.push((format!("{tendon} over {what}"), ran, arm * turn.to_radians()));
        }
        Ok(())
    };
    let every = |joint: &str, angle: f64| FINGERS.map(|(finger, _)| (name(finger, joint), angle));
    let straight = posed(&[])?;
    let of_fingers = |joint: usize| -> Vec<(String, f64)> {
        let all = FINGERS.iter().flat_map(|(finger, bone)| {
            let size = (bone / FINGERS[0].1).sqrt();
            FINGER.iter().map(move |(tendon, arms)| (name(finger, tendon), arms[joint] * size))
        });
        all.filter(|(_, arm)| *arm != 0.0).collect()
    };
    for (index, (joint, turn)) in [("knuckle", 90.0), ("bend", 90.0), ("tip", 50.0)].into_iter().enumerate() {
        let bent = every(joint, turn);
        between(joint, &bent, &straight, &posed(&bent)?, of_fingers(index))?;
    }
    let (apart, together) = (every("spread", -15.0), every("spread", 15.0));
    between("spread", &together, &posed(&apart)?, &posed(&together)?, of_fingers(3))?;
    let mut wrist = [Vec::new(), Vec::new()];
    for (tendon, arms) in WRIST {
        for (list, arm) in wrist.iter_mut().zip(arms) {
            list.push((tendon.to_owned(), arm));
        }
    }
    for (tendon, arms) in PASSING {
        wrist[0].extend(FINGERS.iter().zip(arms).map(|((finger, _), arm)| (name(finger, tendon), arm)));
    }
    let [bending, tilting] = wrist;
    for (joint, from, to, tendons) in [("Wrist_bend", -65.0, 75.0, bending), ("Wrist_tilt", -35.0, 20.0, tilting)] {
        let (from, to) = ([(joint.to_owned(), from)], [(joint.to_owned(), to)]);
        between(joint, &to, &posed(&from)?, &posed(&to)?, tendons)?;
    }
    for (tendon, joint, turn, arm) in THUMB {
        let bent = [(name("Thumb", joint), turn)];
        between(joint, &bent, &straight, &posed(&bent)?, vec![(tendon.to_owned(), arm)])?;
    }
    let off = |(_, ran, expected): &(String, f64, f64)| (ran / expected - 1.0).abs();
    let (inside, count) = (runs.iter().filter(|run| off(run) <= BAND).count(), runs.len());
    for run in runs.iter().filter(|run| off(run) > BAND) {
        report.within(&format!("{}, mm", run.0), run.1, run.2, BAND);
    }
    if let Some(worst) = runs.iter().max_by(|a, b| off(a).total_cmp(&off(b))) {
        report.within(&format!("the furthest off, {}, mm", worst.0), worst.1, worst.2, BAND);
    }
    report.near("tendons that run by lever arm times angle", inside as f64, count as f64, 0.0);

    // A finger that is pulled aside takes its neighbour with it. What a tendon does by itself shows without that.
    let mut world = rest.world.clone();
    world.bodies.iter_mut().for_each(|body| body.shapes.clear());
    let settled = |pulled: Option<(&str, f64)>| -> Result<Vec<f64>, Box<dyn Error>> {
        let mut run = Run::of(world.clone())?;
        if let Some((name, force)) = pulled {
            run.pull(name, force)?;
        }
        run.go(0.6)?;
        joints.iter().map(|joint| run.joint(joint)).collect()
    };
    let still = settled(None)?;
    let fingers = FINGERS.iter().flat_map(|(finger, _)| FINGER_WAYS.iter().map(|(tendon, ways)| (*finger, *tendon, *ways)));
    let others = THUMB_WAYS.iter().map(|(tendon, ways)| ("Thumb", *tendon, *ways));
    let others = others.chain(WRIST_WAYS.iter().map(|(tendon, ways)| ("Wrist", *tendon, *ways)));
    let (mut right, mut known) = (0, 0);
    for (limb, tendon, ways) in fingers.chain(others) {
        known += 1;
        let tendon = name(limb, tendon);
        let most = world.pulls.iter().find(|pull| pull.name.ends_with(&tendon)).and_then(|pull| pull.range).map_or(0.0, |range| range[1]);
        let turned: Vec<f64> = settled(Some((&tendon, (0.3 * most).min(5.0))))?.iter().zip(&still).map(|(now, then)| now - then).collect();
        let mut wrong = Vec::new();
        for (joint, turn) in joints.iter().map(|joint| short(joint)).zip(turned) {
            match ways.iter().find(|(end, _)| joint == format!("{limb}_{end}")) {
                Some((_, way)) if turn * way < 1.0 => wrong.push(format!("{joint} turns by {turn:.1}°")),
                // The wrist gives way to every tendon that passes it.
                None if !joint.starts_with(limb) && !joint.starts_with("Wrist") && turn.abs() > 1.0 => {
                    wrong.push(format!("{joint} turns too, by {turn:.1}°"));
                }
                _ => {}
            }
        }
        if wrong.is_empty() { right += 1 } else { report.holds(&format!("{tendon} pulled alone: {}", wrong.join(", ")), false) }
    }
    report.near("tendons that move the joints anatomy says", f64::from(right), world.pulls.len() as f64, 0.0);
    report.near("tendons that were pulled", f64::from(known), world.pulls.len() as f64, 0.0);
    Ok(())
}

/// Greatest force in N, best length of the fibres in m, and mean lever arm in mm. Holzbaur and others 2005, table 1.
const MUSCLES: [(&str, f64, f64, f64); 7] = [
    ("Biceps_long", 624.3, 0.116, 36.0),
    ("Biceps_short", 435.6, 0.132, 36.0),
    ("Brachialis", 987.3, 0.086, 18.0),
    ("Brachioradialis", 261.3, 0.173, 57.0),
    ("Triceps_long", 798.5, 0.134, -21.0),
    ("Triceps_outer", 624.3, 0.114, -21.0),
    ("Triceps_inner", 624.3, 0.114, -21.0),
];
/// Degrees between two angles at which the arm is held.
const HELD: f64 = 10.0;

/// The arm is held at one angle after another, and every muscle pulls as hard as it can. What it pulls with when it is
/// told nothing, because it is stretched, does not count.
fn elbow(example: &Example, report: &mut Report) -> Outcome {
    let mut pulled = vec![Vec::new(); MUSCLES.len()];
    let mut cords = vec![0.0; MUSCLES.len()];
    let mut off = 0.0_f64;
    let still = example.run()?.world.clone();
    for step in 0..=14 {
        let mut world = still.clone();
        for joint in &mut world.joints {
            joint.drive = Some(Drive { target: (f64::from(step) * HELD).to_radians(), stiffness: 2e3, damping: 1e2, ..STIFF });
        }
        let mut run = Run::of(world)?;
        for (index, (muscle, ..)) in MUSCLES.iter().enumerate() {
            let pull = run.world.pulls.iter().find(|pull| pull.name.ends_with(muscle)).ok_or("a muscle is missing")?;
            let (Some(shape), PullOn::Tendon(_)) = (&pull.muscle, pull.on) else { return Err(format!("{muscle} is no muscle").into()) };
            // Its file has it no longer pull when it gets shorter by 1.5 of its best length a second.
            let (Curve::Pieces { knots: lengths, .. }, Curve::Pieces { knots: speeds, .. }) = (&shape.by_length, &shape.by_speed) else {
                return Err(format!("{muscle} has other curves").into());
            };
            cords[index] = lengths[2].at + speeds[0].at / 1.5;
        }
        run.go(1.0)?;
        let idle = MUSCLES.iter().map(|(muscle, ..)| run.tendon(muscle)).collect::<Result<Vec<_>, _>>()?;
        for (muscle, ..) in MUSCLES {
            run.pull(muscle, 1.0)?;
        }
        run.go(0.5)?;
        for (index, (muscle, ..)) in MUSCLES.iter().enumerate() {
            let (length, tension) = run.tendon(muscle)?;
            // At rest and all awake, it pulls with what its curves say.
            let pull = run.world.pulls.iter().find(|pull| pull.name.ends_with(muscle)).ok_or("a muscle is missing")?;
            let shape = pull.muscle.as_ref().ok_or("it is no muscle")?;
            let said = shape.by_length.at(length) * pull.gain.abs() + shape.rest.at(length);
            off = off.max((tension - said).abs() / pull.gain.abs());
            let angle = run.joint("Bend")?;
            pulled[index].push((angle, length, tension - idle[index].1));
        }
    }
    for (((muscle, force, fibre, arm), held), cord) in MUSCLES.into_iter().zip(&pulled).zip(cords) {
        let (Some(best), Some(first), Some(last)) = (held.iter().max_by(|a, b| a.2.total_cmp(&b.2)), held.first(), held.last()) else { continue };
        report.within(&format!("{muscle}, greatest force, N"), best.2, force, BAND);
        report.within(&format!("{muscle}, fibre where it has it, mm"), (best.1 - cord) * 1e3, fibre * 1e3, BAND);
        report.within(&format!("{muscle}, mean lever arm, mm"), (first.1 - last.1) * 1e3 / (last.0 - first.0).to_radians(), arm, BAND);
    }
    report.near("pull against the curves, most it is off, as a share of the greatest", off, 0.0, 0.001);
    // Let go of: the muscles that bend it raise the arm, and the triceps lowers it.
    let settled = |pulled: Option<&str>| -> Result<f64, Box<dyn Error>> {
        let mut run = Run::of(still.clone())?;
        if let Some(muscle) = pulled {
            run.pull(muscle, 0.05)?;
        }
        run.go(1.5)?;
        run.joint("Bend")
    };
    let loose = settled(None)?;
    let mut right = 0;
    for (muscle, _, _, arm) in MUSCLES {
        right += i32::from((settled(Some(muscle))? - loose) * arm.signum() > 1.0);
    }
    report.near("muscles that move the arm their way", f64::from(right), MUSCLES.len() as f64, 0.0);
    Ok(())
}
