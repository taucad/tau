//! Runs six worlds and says what it measures and how long a step takes. It fails when a value is outside its band.
//! With a number behind it, it also hands the solver that many broken worlds, and none may end the program.
//!
//! Given files, it runs each for 0.4 seconds, while its first pull grows to the number behind the name, and says how
//! long that took.
//!
//! Usage: cargo run --release -p rev-zero-physics --example worlds [broken worlds] [first seed] [world.xml:-0.0118 ...]

use std::process::ExitCode;
use std::time::Instant;

use rev_zero_physics::{Frame, Grip, Hand, Health, Mjcf, Refusal, Simulation};

const FINGER: &str = include_str!("../worlds/finger.xml");
const CLAY: &str = include_str!("../worlds/clay.xml");
const CUBE: &str = include_str!("../worlds/cube.xml");
const HOOK: &str = include_str!("../worlds/hook.xml");
const DIVIDED: &str = include_str!("../worlds/divided.xml");
const CASE: &str = include_str!("../worlds/case.xml");

type Outcome = Result<(), Box<dyn std::error::Error>>;

fn main() -> ExitCode {
    // As small as the threads an app gets from Apple.
    let work = std::thread::Builder::new().stack_size(512 << 10).spawn(|| -> Result<(), String> {
        let told = |outcome: Outcome| outcome.map_err(|error| error.to_string());
        told(finger())?;
        told(clay())?;
        told(cube())?;
        told(hook())?;
        told(divided())?;
        told(case())?;
        told(refused())?;
        let mut numbers = std::env::args().skip(1).filter_map(|word| word.parse::<u64>().ok());
        if let Some(count) = numbers.next() {
            broken(count, numbers.next().unwrap_or(1));
        }
        for file in std::env::args().skip(1).filter(|word| word.contains(".xml")) {
            told(timed(&file))?;
        }
        Ok(())
    });
    match work.map(std::thread::JoinHandle::join) {
        Ok(Ok(Ok(()))) => {
            println!("All inside their bands");
            ExitCode::SUCCESS
        }
        Ok(Ok(Err(why))) => {
            println!("WRONG: {why}");
            ExitCode::FAILURE
        }
        _ => ExitCode::FAILURE,
    }
}

fn world(text: &str) -> Result<Simulation, Refusal> {
    Simulation::new(&Mjcf { text: text.to_owned(), ..Mjcf::default() })
}

fn near(what: &str, value: f64, expected: f64, band: f64) -> Outcome {
    println!("  {what}: {value:.3}, expected {expected:.3} ± {band}");
    if (value - expected).abs() <= band { Ok(()) } else { Err(format!("{what} is {value}").into()) }
}

fn run(simulation: &mut Simulation, seconds: f64) -> Outcome {
    match simulation.step(seconds) {
        Health::Fine => Ok(()),
        Health::Diverged { what, when } => Err(format!("{what} after {when} s").into()),
    }
}

/// How far a body is turned about its y axis, in degrees.
fn turned(frame: &Frame, body: usize) -> f64 {
    let turn = frame.bodies[body].turn;
    (2.0 * turn[2].atan2(turn[0])).to_degrees()
}

fn finger() -> Outcome {
    println!("A finger and its tendon");
    let mut finger = world(FINGER)?;
    let mut frame = Frame::default();
    let start = finger.save();
    // What MuJoCo's own Python package gives for the same text.
    for (pull, expected) in [(3.0, [63.8, 75.6, 75.0]), (6.0, [72.0, 77.6, 76.3])] {
        finger.restore(&start);
        finger.pull(0, pull);
        let clock = Instant::now();
        run(&mut finger, 6.0)?;
        println!("  {:.1} µs a step", clock.elapsed().as_secs_f64() * 1e6 / 3000.0);
        finger.frame(&mut frame);
        near("tension of the tendon, N", frame.tendons[0].tension, pull, 0.001)?;
        let path = frame.branches(0).next().ok_or("the tendon has no path")?;
        let along: f64 = path.windows(2).map(|ends| (0..3).map(|i| (ends[1][i] - ends[0][i]).powi(2)).sum::<f64>().sqrt()).sum();
        near("length of the tendon, mm", along * 1000.0, frame.tendons[0].length * 1000.0, 0.001)?;
        let mut before = 0.0;
        for (bone, expected) in (1..).zip(expected) {
            let all = turned(&frame, bone);
            near(&format!("{pull} N, {}", finger.bodies()[bone]), (all - before).rem_euclid(360.0), expected, 0.3)?;
            before = all;
        }
    }
    let end = finger.save();
    let (mut first, mut second) = (Frame::default(), Frame::default());
    run(&mut finger, 0.5)?;
    finger.frame(&mut first);
    finger.restore(&end);
    run(&mut finger, 0.5)?;
    finger.frame(&mut second);
    if first != second {
        return Err("a run from the same state went another way".into());
    }
    // A finger of the person bends it too.
    finger.restore(&start);
    run(&mut finger, 1.0)?;
    finger.frame(&mut frame);
    let to = [0.03, 0.0, -0.06];
    finger.hold(Some(Hand { grip: Grip::Body { body: 3, at: [0.02, 0.0, 0.0] }, to, stiffness: 100.0, most: 5.0 }));
    run(&mut finger, 2.0)?;
    let before = turned(&frame, 3);
    finger.frame(&mut frame);
    println!("  a hand pulls the tip with {:.2} N, and it turns from {before:.0} to {:.0} degrees", frame.hand, turned(&frame, 3));
    if turned(&frame, 3).rem_euclid(360.0) < before + 20.0 { Err("the hand did not move the tip".into()) } else { Ok(()) }
}

fn clay() -> Outcome {
    println!("A dent that stays");
    let mut clay = world(CLAY)?;
    let mut frame = Frame::default();
    let tall = |clay: &Simulation, frame: &mut Frame| {
        clay.frame(frame);
        let ends = frame.points.iter().fold([f64::MAX, f64::MIN], |[low, high], point| [low.min(point[2]), high.max(point[2])]);
        (ends[1] - ends[0]) * 1000.0
    };
    near("height before, mm", tall(&clay, &mut frame), 40.0, 0.01)?;
    let clock = Instant::now();
    let steps = 1200;
    for step in 0..steps {
        let share = f64::from(step) / f64::from(steps);
        clay.pull(0, if share < 0.5 { -0.012 * (share / 0.45).min(1.0) } else { -0.012 + 0.032 * ((share - 0.5) / 0.2).min(1.0) });
        run(&mut clay, 0.001)?;
    }
    println!("  {:.0} µs a step", clock.elapsed().as_secs_f64() * 1e6 / f64::from(steps));
    near("height afterwards, mm", tall(&clay, &mut frame), 38.35, 0.05)
}

/// Between smooth plates every piece has the same stress, so the force is the yield stress times the cube's area, however flat
/// it is. As MuJoCo comes, it would be less than half of that at the end: `mujoco/yield.patch` changes this.
fn cube() -> Outcome {
    println!("A cube that keeps its strength while it is squeezed flat");
    let mut cube = world(CUBE)?;
    let mut frame = Frame::default();
    let (side, yields) = (0.03_f64, 50_000.0);
    let mut half = None;
    // It is measured on the way down: once the plate stops, it springs back by a little, and a little is all of the strain.
    for (from, to) in [(0.0, 0.006), (0.006, 0.012)] {
        let (steps, last) = (600, 100);
        let mut stress = 0.0;
        for step in 0..steps {
            cube.pull(0, -(from + (to - from) * f64::from(step) / f64::from(steps)));
            run(&mut cube, 0.001)?;
            if step >= steps - last {
                cube.frame(&mut frame);
                stress += -frame.pulls[0] * (side + frame.bodies[1].at[2] - 0.035) / side.powi(3) / f64::from(last);
            }
        }
        near(&format!("stress with {:.0}% of its height, kPa", 100.0 * (1.0 - to / side)), stress / 1000.0, yields / 1000.0, 2.5)?;
        half = half.or_else(|| Some(cube.save()));
    }
    // What has flowed is part of what is saved, so going back and on again gives the very same.
    let half = half.ok_or("nothing was saved")?;
    let mut ends = [(); 2].map(|()| Vec::new());
    for end in &mut ends {
        cube.restore(&half);
        run(&mut cube, 0.1)?;
        cube.frame(&mut frame);
        end.clone_from(&frame.points);
    }
    if ends[0] == ends[1] { Ok(()) } else { Err("going back and on again does not give the same shape".into()) }
}

fn divided() -> Outcome {
    println!("A cord that a pulley divides");
    let mut frame = Frame::default();
    world(DIVIDED)?.frame(&mut frame);
    let branches: Vec<_> = frame.branches(0).collect();
    let (top, fork, left, right) = ([0.0, 0.0, 1.0], [0.0, 0.0, 0.6], [-0.1, 0.0, 0.2], [0.1, 0.0, 0.2]);
    if branches != [[top, fork], [fork, left], [fork, right]] {
        return Err(format!("its branches are {branches:?}").into());
    }
    // Each branch behind the pulley counts for half.
    near("length of the cord, m", frame.tendons[0].length, 0.4 + 0.17_f64.sqrt(), 1e-9)
}

fn hook() -> Outcome {
    println!("A hook that lets go");
    // The arm hangs by a hinge made of two points, so it is one tie of two constraints.
    let mut hook = Simulation::new(&Mjcf { text: HOOK.to_owned(), ties: vec![vec![0], vec![1, 2]], ..Mjcf::default() })?;
    let mut frame = Frame::default();
    run(&mut hook, 2.0)?;
    hook.frame(&mut frame);
    near("force on the hook, N", frame.ties[0].force, 2.0 * 9.81, 0.05)?;
    near("force on the hinge, N", frame.ties[1].force, 9.81, 0.05)?;
    // The arm's weight hangs 0.1 m beside the middle of the hinge, along its pin.
    near("torque on the hinge, N m", frame.ties[1].torque, 0.981, 0.01)?;
    let hanging = hook.save();
    hook.release(0);
    run(&mut hook, 2.0)?;
    hook.frame(&mut frame);
    // It has lain there for about 1.5 of the 2 seconds.
    near("still for, s", frame.still, 1.5, 0.4)?;
    near("height after it let go, m", frame.bodies[1].at[2], 0.05, 0.002)?;
    near("force on the hinge, which holds on, N", frame.ties[1].force, 9.81, 0.05)?;
    hook.restore(&hanging);
    run(&mut hook, 2.0)?;
    hook.frame(&mut frame);
    near("force on the hook after going back, N", frame.ties[0].force, 2.0 * 9.81, 0.05)?;
    let shared = Mjcf { text: HOOK.to_owned(), ties: vec![vec![0, 1], vec![1, 2]], ..Mjcf::default() };
    if Simulation::new(&shared).is_ok() { Err("two ties shared a constraint".into()) } else { Ok(()) }
}

/// The force it takes to slide a phone into its case and out again.
fn case() -> Outcome {
    println!("A phone case that clips on and off");
    // The pull drives the phone's height with a spring of 200,000 N/m, and a step of 2 ms adds a part of its own.
    const STIFF: f64 = 200_000.0;
    const STEP: f64 = 0.002;
    const DEEP: f64 = 0.0118;
    let mut case = world(CASE)?;
    let mut frame = Frame::default();
    let phone = case.bodies().iter().position(|name| name == "phone").ok_or("there is no phone")?;
    case.frame(&mut frame);
    let (seat, mut before) = (frame.bodies[phone].at[2] - DEEP, frame.bodies[phone].at[2]);
    let (mut on, mut off) = (Vec::new(), Vec::new());
    let clock = Instant::now();
    for step in 1..=200 {
        let time = f64::from(step) * STEP;
        case.pull(0, if time < 0.2 { -DEEP * (time / 0.18).min(1.0) } else { -DEEP + (DEEP + 0.003) * ((time - 0.2) / 0.18).min(1.0) });
        run(&mut case, STEP)?;
        case.frame(&mut frame);
        let height = frame.bodies[phone].at[2];
        let force = frame.pulls[0] - STIFF * (height - before);
        before = height;
        if (0.003..0.006).contains(&(height - seat)) {
            if time < 0.2 { on.push(-force) } else { off.push(force) }
        }
    }
    println!("  {:.1} times as long as life", clock.elapsed().as_secs_f64() / 0.4);
    let mean = |forces: &[f64]| forces.iter().sum::<f64>() / forces.len() as f64;
    near("force to slide it on, N", mean(&on), 5.8, 0.6)?;
    near("force to slide it off, N", mean(&off), 5.8, 0.6)
}

fn timed(word: &str) -> Outcome {
    let (file, pull) = word.split_once(':').unwrap_or((word, "0"));
    let pull: f64 = pull.parse()?;
    let mut simulation = world(&std::fs::read_to_string(file)?)?;
    let clock = Instant::now();
    let mut worst = 0.0_f64;
    for part in 0..20 {
        let start = Instant::now();
        for step in 1..=20 {
            simulation.pull(0, pull * f64::from(part * 20 + step) / 400.0);
            run(&mut simulation, 0.001)?;
        }
        worst = worst.max(start.elapsed().as_secs_f64() / 0.02);
    }
    println!("{file}: {:.1} times as long as life, {worst:.1} at worst", clock.elapsed().as_secs_f64() / 0.4);
    Ok(())
}

/// What must come back as a sentence.
fn refused() -> Outcome {
    println!("What is refused");
    let body = |inside: &str| format!("<mujoco><worldbody><body>{inside}</body></worldbody></mujoco>");
    let cases = [
        String::new(),
        "not a world".to_owned(),
        "<mujoco><worldbody>".to_owned(),
        body("<geom size='-1'/>"),
        body("<freejoint/>"),
        body("<geom size='nan'/>"),
        "<mujoco><include file='/etc/passwd'/></mujoco>".to_owned(),
        "<mujoco><asset><mesh name='a' file='/etc/passwd'/></asset></mujoco>".to_owned(),
        "<mujoco><option timestep='1e-300'/><worldbody/></mujoco>".to_owned(),
        "<mujoco><worldbody><replicate count='1000000000'><geom size='1'/></replicate></worldbody></mujoco>".to_owned(),
        "<mujoco><worldbody><flexcomp name='a' type='grid' count='9999 9999 9999' spacing='1 1 1'/></worldbody></mujoco>".to_owned(),
        "<mujoco><size memory='900000G'/><worldbody/></mujoco>".to_owned(),
    ];
    for text in cases {
        match world(&text) {
            Ok(_) => return Err(format!("it took {text}").into()),
            Err(why) => println!("  {why}"),
        }
    }
    Ok(())
}

/// Worlds with something cut out, doubled or replaced by nonsense. What is taken has to run or say why not.
fn broken(count: u64, first: u64) {
    const NONSENSE: [&str; 14] =
        ["nan", "-1", "0", "1e308", "1e-308", "inf", "\"", "<", ">", "99999", "-0.0", "clay", "ground", "1 1 1 1 1 1 1"];
    let (mut taken, mut refused, mut diverged) = (0, 0, 0);
    for seed in first..first + count {
        let mut state = seed.wrapping_mul(0x9E37_79B9_7F4A_7C15) | 1;
        let mut next = |below: usize| {
            state ^= state << 13;
            state ^= state >> 7;
            state ^= state << 17;
            (state % below as u64) as usize
        };
        let mut text = [FINGER, CLAY, HOOK, CUBE][next(4)].to_owned();
        for _ in 0..=next(3) {
            // Between two marks, so that a whole value or a whole tag goes.
            let marks: Vec<usize> = text.char_indices().filter(|(_, c)| matches!(c, '"' | '<' | '>' | ' ')).map(|(at, _)| at).collect();
            let at = next(marks.len() - 1);
            let (from, to) = (marks[at] + 1, marks[at + 1]);
            match next(4) {
                0 => text.replace_range(from..to, ""),
                1 => text.insert_str(to, &text[from..to].to_owned()),
                _ => text.replace_range(from..to, NONSENSE[next(NONSENSE.len())]),
            }
        }
        // Read by whoever looks into a program that ended.
        let _ = std::fs::write(std::env::temp_dir().join(format!("broken-world-{first}.xml")), &text);
        match world(&text) {
            Err(_) => refused += 1,
            Ok(mut simulation) => {
                taken += 1;
                let start = simulation.save();
                let mut frame = Frame::default();
                simulation.pull(0, if seed % 2 == 0 { 1e6 } else { 1.0 });
                if seed % 3 == 0 { simulation.hold(Some(Hand { grip: Grip::Body { body: 1, at: [1e9, 0.0, 0.0] }, to: [-1e9; 3], stiffness: 1e12, most: 1e12 })) }
                let fine = simulation.step(0.02) == Health::Fine;
                diverged += u32::from(!fine);
                assert_eq!(simulation.frame(&mut frame), fine, "a run that went wrong is not shown");
                simulation.release(0);
                simulation.restore(&start);
                simulation.step(0.004);
            }
        }
    }
    println!("{count} broken worlds: {taken} ran, {diverged} of them diverged, {refused} were refused");
}
