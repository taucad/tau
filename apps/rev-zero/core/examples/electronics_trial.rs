//! What moves in a trial because a program says so: the worked example, a servo with a pointer on a Pico, let go as the app does
//! it. Each case is the example's file with some of its words changed, and a slider that a person moves.
//!
//! `cargo run --release --features physics --example electronics_trial` first finds how small the solver's step has to be for
//! the servo's stiff drive, and then tries: a pointer sent to 180 degrees, each of the three wires out, a program that lets its
//! value jump, the same with a supply of the servo's own, and a port that gives 4.4 V. The bands follow from the numbers of the
//! files, by the formula that is written beside each, and not from what comes out. It fails when a case is outside its band, or
//! when a line differs from `electronics_trial.txt`; `-- --write` writes that anew.

use std::error::Error;
use std::fmt::Write as _;
use std::fs;
use std::path::Path;
use std::process::ExitCode;

use rev_zero_core::{Engine, ProjectFile, TrialRun, TrialServo, TrialThing};

type Done<T> = Result<T, Box<dyn Error>>;
type Changes<'a> = &'a [(&'a str, &'a str)];

const KEPT: &str = "examples/electronics_trial.txt";
const PROJECT: &str = "../content/examples/servo-on-a-pico";
const LIBRARY: &str = "../content/electronics";
const ENTRY: &str = "servo-on-a-pico.usda";
/// The trial begins with the pointer sent to nought.
const FROM_NOUGHT: [(&str, &str); 2] = [("tau:elec:value:angle = 90", "tau:elec:value:angle = 0"), ("tau:elec:value:pulse = 0.00145", "tau:elec:value:pulse = 0.0005")];
/// The program's value jumps, so that the servo is what limits the pointer.
const FAST: (&str, &str) = ("double perSecond = 240", "double perSecond = 100000");
/// What a wire's end at the servo sits in. Without it that wire is out.
const ORANGE: (&str, &str) = ("rel tau:elec:pin:seat = </Bench/Servo/Pins/SIG>", "");
const RED: (&str, &str) = ("rel tau:elec:pin:seat = </Bench/Servo/Pins/VCC>", "");
const BROWN: (&str, &str) = ("rel tau:elec:pin:seat = </Bench/Servo/Pins/GND>", "");
/// A port that gives the least that one may.
const WEAK: (&str, &str) = ("xformOp:translate = (13.97, 2.67, 13.49)", "xformOp:translate = (13.97, 2.67, 13.49)\n        double tau:elec:source:voltage = 4.4");
/// 5 V of the servo's own, whose ground is that of the Pico.
const OWN: [(&str, &str); 2] = [
    ("rel tau:elec:pin:seat = </Bench/Board/Pins/j1>", "rel tau:elec:pin:seat = </Bench/Own/Pins/P>"),
    (
        "    def Xform \"Servo\" (",
        r#"    def Xform "Own" (
        prepend apiSchemas = ["TauElecPartAPI", "TauElecSourceAPI"]
        customData = {
            dictionary tau = {
                string source = "An example"
            }
        }
    )
    {
        uniform token tau:elec:part:kind = "source"
        rel tau:elec:source:plus = </Bench/Own/Pins/P>
        rel tau:elec:source:minus = </Bench/Own/Pins/N>
        double tau:elec:source:voltage = 5
        double tau:elec:source:current:max = 3
        double tau:elec:source:resistance = 0.01

        def Scope "Pins"
        {
            def Xform "P" (
                prepend apiSchemas = ["TauElecPinAPI"]
            )
            {
                uniform token tau:elec:pin:role = "power_out"
            }

            def Xform "N" (
                prepend apiSchemas = ["TauElecPinAPI"]
            )
            {
                uniform token tau:elec:pin:role = "ground"
                rel tau:elec:pin:seat = </Bench/Board/Pins/g3>
            }
        }
    }

    def Xform "Servo" ("#,
    ),
];

fn files(changes: Changes) -> Done<Vec<ProjectFile>> {
    let mut files = Vec::new();
    for (folder, before) in [(PROJECT, ""), (LIBRARY, "electronics/")] {
        for entry in fs::read_dir(Path::new(folder))? {
            let entry = entry?;
            if entry.file_type()?.is_file() {
                files.push(ProjectFile { path: format!("{before}{}", entry.file_name().to_string_lossy()), bytes: Some(fs::read(entry.path())?) });
            }
        }
    }
    let own = files.iter_mut().find(|file| file.path == ENTRY).ok_or("the example is not there")?;
    let mut text = String::from_utf8(own.bytes.take().unwrap_or_default())?;
    for (from, to) in changes {
        if text.matches(from).count() != 1 {
            return Err(format!("the example should have “{from}” once").into());
        }
        text = text.replace(from, to);
    }
    own.bytes = Some(text.into_bytes());
    Ok(files)
}

/// A trial of the example, and where its pointer stands.
struct Tried {
    trial: TrialRun,
    pointer: usize,
    says: Option<String>,
    turned: f64,
    /// The most that it has turned at the end of a frame.
    farthest: f64,
}

impl Tried {
    fn new(changes: Changes) -> Done<Self> {
        let files = files(changes)?;
        let source = files.iter().find(|file| file.path == ENTRY).and_then(|file| file.bytes.clone()).unwrap_or_default();
        let engine = Engine::new(1 << 28, None);
        engine.set_entry(ENTRY.to_owned());
        engine.set_files(files.clone());
        let build = engine.build(String::from_utf8(source)?, Vec::new(), Vec::new())?;
        let pointer = build.instances.iter().position(|one| one.name.as_deref().is_some_and(|name| name.contains("Pointer")));
        let pointer = pointer.ok_or_else(|| format!("no pointer among {:?}", build.instances.iter().map(|one| one.name.clone()).collect::<Vec<_>>()))?;
        let thing = TrialThing { item: "1".into(), name: "It".into(), model: ENTRY.into(), values: Vec::new(), place: None };
        let trial = TrialRun::new(files, vec![thing], build.instances)?;
        Ok(Self { trial, pointer, says: None, turned: 0.0, farthest: 0.0 })
    }

    /// Goes on for so many frames, and gives the degrees that the pointer has turned since the start.
    fn go(&mut self, frames: u32) -> Done<f64> {
        for _ in 0..frames {
            let moment = self.trial.next()?;
            let at = |place: usize| -> Done<f64> { Ok(f64::from(f32::from_le_bytes(moment.places[self.pointer * 64 + place * 4..][..4].try_into()?))) };
            // It never goes half way round in a frame, so the nearest of its turns is the one.
            let now = at(1)?.atan2(at(0)?).to_degrees();
            self.turned += (now - self.turned + 180.0).rem_euclid(360.0) - 180.0;
            self.farthest = self.farthest.max(self.turned);
            self.says = moment.says;
        }
        Ok(self.turned)
    }

    fn servo(&self) -> Done<TrialServo> {
        self.trial.servos().pop().ok_or_else(|| "no servo".into())
    }
}

fn with<'a>(sets: &[&[(&'a str, &'a str)]]) -> Vec<(&'a str, &'a str)> {
    sets.concat()
}

/// The trial with its program's value sent from nought to this, 0.2 s after the start and just before the program's next tick.
fn sent(changes: Changes, to: f64) -> Done<Tried> {
    let mut tried = Tried::new(&with(&[&FROM_NOUGHT, changes]))?;
    tried.go(13)?;
    tried.trial.slide("angle", to);
    Ok(tried)
}

/// How small the solver's step has to be. The horn weighs a gram, and its drive has its whole torque at two degrees.
fn steps(out: &mut String) -> Done<()> {
    const TIMES: [u32; 5] = [3, 6, 12, 24, 48];
    writeln!(out, "The solver's step. The pointer is sent from 0 to 120 degrees at once. Degrees after so many frames of 1/60 s:")?;
    writeln!(out, "  {:>8}{}  farthest", "step, us", TIMES.map(|frames| format!("{frames:>9}")).concat())?;
    let mut finest = None;
    for step in ["0.00001", "0.00005", "0.0001", "0.00025", "0.0005", "0.001", "0.002"] {
        let stated = format!("float physics:gravityMagnitude = 9810\n    double mjc:option:timestep = {step}");
        let mut tried = sent(&[FAST, ("float physics:gravityMagnitude = 9810", &stated)], 120.0)?;
        let mut before = 0;
        let mut at = [0.0; TIMES.len()];
        for (at, frames) in at.iter_mut().zip(TIMES) {
            *at = tried.go(frames - before)?;
            before = frames;
        }
        let finest = finest.get_or_insert(at);
        let apart = at.iter().zip(finest).map(|(at, best)| (at - *best).abs()).fold(0.0, f64::max);
        let said = if step == "0.0005" { ", which a trial has unless its file states one" } else { "" };
        writeln!(out, "  {:>8.0}{} {:>9.2}  {apart:.2} from the first at most{said}", step.parse::<f64>()? * 1e6, at.map(|at| format!("{at:>9.2}")).concat(), tried.farthest)?;
    }
    Ok(())
}

/// Degrees a second at which a servo's line has used up what its supply carries, by the numbers of `sg90.usda`, `usb-host.usda`,
/// `pico-wh.usda` and `jumper.usda`: 600 degrees a second with nothing in the way, 0.01 A at rest and 0.65 A at a standstill, and
/// 4.8 V at least. The port gives its volts less what 0.35 A of the Pico take behind 0.25 ohms, and the servo has two jumpers more.
fn speed(port: f64) -> f64 {
    let jumper = 1.724e-8 * 0.2 / 2.05e-7;
    let amperes = (port - 0.35 * 0.25 - 4.8) / (0.25 + 2.0 * jumper);
    600.0 * ((amperes - 0.01) / (0.65 - 0.01)).clamp(0.0, 1.0)
}

fn cases(out: &mut String) -> Done<()> {
    let mut wrong = 0;
    let mut says = |out: &mut String, name: &str, at: f64, band: [f64; 2], tried: &Tried, has: Option<&str>| -> Done<()> {
        let servo = tried.servo()?;
        let is_said = has.map_or(tried.says.is_none(), |has| tried.says.as_ref().is_some_and(|says| says.contains(has)));
        let is_good = band[0] <= at && at <= band[1] && is_said && servo.most <= servo.stall;
        wrong += usize::from(!is_good);
        writeln!(out, "  {} {name}: {at:.1} degrees, has to be {:.1} to {:.1}. At most {:.4} of {} N m.", if is_good { "ok" } else { "WRONG" }, band[0], band[1], servo.most, servo.stall)?;
        writeln!(out, "     {}", tried.says.as_deref().unwrap_or("Nothing is said."))?;
        Ok(())
    };
    let near = |at: f64| [at - 5.0, at + 5.0];

    writeln!(out, "The example. Its slider goes from 0 to 180 at 0.2 s, and its program there at 240 degrees a second. At 1.5 s:")?;
    let mut tried = sent(&[], 180.0)?;
    let at = tried.go(77)?;
    says(out, "as it is", at, [175.0, 181.0], &tried, Some("The supply held Servo back"))?;
    for (name, wire, has) in [
        ("the orange wire out", ORANGE, "No program drives what is joined to Servo orange"),
        ("the red wire out", RED, "Nothing feeds Servo red"),
        ("the brown wire out", BROWN, "Nothing joins Servo brown"),
        ("the port at 4.4 V", WEAK, "The supply held it back: it gets 4.31 V"),
    ] {
        let mut tried = sent(&[wire], 180.0)?;
        let at = tried.go(77)?;
        says(out, name, at, [-0.05, 0.05], &tried, Some(has))?;
    }

    writeln!(out, "The same with a program that lets its value jump. 0.2 s after that:")?;
    let mut tried = sent(&[FAST], 180.0)?;
    let at = tried.go(12)?;
    says(out, "as it is", at, near(0.2 * speed(5.0)), &tried, Some("The supply held Servo back"))?;
    let is_there = at >= 175.0;
    writeln!(out, "  {} it is not at 175 degrees yet, so a study that asks for that fails", if is_there { "WRONG" } else { "ok" })?;
    let mut tried = sent(&with(&[&[FAST], &OWN]), 180.0)?;
    let at = tried.go(12)?;
    says(out, "with a supply of its own", at, near(0.2 * 600.0), &tried, None)?;
    if wrong > 0 || is_there {
        return Err(format!("{} cases are outside what they have to be", wrong + usize::from(is_there)).into());
    }
    Ok(())
}

fn run() -> Done<()> {
    let mut out = String::from("What moves in a trial because a program says so\n");
    let done = steps(&mut out).and_then(|()| cases(&mut out));
    print!("{out}");
    done?;
    if std::env::args().any(|word| word == "--write") {
        fs::write(KEPT, out)?;
    } else if fs::read_to_string(KEPT)? != out {
        return Err(format!("this is not what {KEPT} keeps").into());
    }
    Ok(())
}

fn main() -> ExitCode {
    match run() {
        Ok(()) => ExitCode::SUCCESS,
        Err(error) => {
            eprintln!("{error}");
            ExitCode::FAILURE
        }
    }
}
