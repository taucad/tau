//! What a study asks of the worked example besides its limits at rest: how warm a part gets, what the port gives when it is plugged
//! in, how far the servo's volts sag, and which single faults break a limit.
//!
//! `cargo run --release --features physics --example electronics_faults` draws the example that comes with the app, with an
//! indicator lamp's resistor added that says how warm a watt makes it, and asks as the assistant does, in JSON. It fails when a
//! study does not come back as it was written, when a fault with a known answer is not found, when sharing what was solved changes
//! an answer, or when a line differs from `electronics_faults.txt`. `-- --write` writes that anew.

use std::cell::Cell;
use std::collections::HashMap;
use std::fmt::Write as _;
use std::fs;
use std::path::Path;
use std::process::ExitCode;

use rev_zero_core::electronics::faults::{Fault, Version, measure, versions};
use rev_zero_core::electronics::study::{Asked, Check};
use rev_zero_core::electronics::{Written, find, part_name, pin_name};
use rev_zero_core::{Build, Engine, PartMesh, ProjectFile, StudyDesk, StudyMet, StudyPlacedPart, study_from_json, study_from_usd, study_to_json, study_to_usd};

#[path = "electronics_library/read.rs"]
mod example;
use example::{Done, read};

const PROJECT: &str = "../content/examples/servo-on-a-pico";
const ENTRY: &str = "servo-on-a-pico.usda";
const LIBRARY: &str = "../content/electronics";
const KEPT: &str = "examples/electronics_faults.txt";

/// A resistor from the 5 V to the ground, in rows that the example leaves free. 25 V² over 100 ohms are a quarter of a watt.
const RESISTOR: &str = "    def Xform \"R1\" (
        prepend apiSchemas = [\"TauElecPartAPI\"]
    )
    {
        uniform token tau:elec:part:kind = \"resistor\"
        double tau:elec:part:resistance = 100
        double tau:elec:part:thermalResistance = 200
        double tau:elec:rating:temperature:max = 428.15

        def Scope \"Pins\"
        {
            def Xform \"A\" (
                prepend apiSchemas = [\"TauElecPinAPI\"]
            )
            {
                rel tau:elec:pin:seat = </Bench/Board/Pins/g1>
            }

            def Xform \"B\" (
                prepend apiSchemas = [\"TauElecPinAPI\"]
            )
            {
                rel tau:elec:pin:seat = </Bench/Board/Pins/g3>
            }
        }
    }

    # The three jumpers:";

/// Each question with whether its limits are kept.
const ASKS: [(&str, StudyMet); 6] = [
    (r#"{"name": "The resistor stays cool enough", "kind": "circuit", "states": "all", "expect": {"warmth": {"on": "R1", "below": 155}}}"#, StudyMet::Yes),
    (r#"{"name": "And below 70 degrees", "kind": "circuit", "states": "all", "expect": {"warmth": {"on": "R1", "below": 70}}}"#, StudyMet::No),
    (r#"{"name": "The port stands being plugged in", "kind": "circuit", "states": "all", "expect": {"inrush": {"on": "Host", "below": 30}}}"#, StudyMet::Yes),
    (r#"{"name": "The servo starts", "kind": "circuit", "states": "all", "seconds": 0.001, "expect": {"sags_to": [{"on": "Servo", "above": 4}, {"on": "Pico/Pins/VSYS", "above": 1.8}]}}"#, StudyMet::Yes),
    (r#"{"name": "The servo turns for long", "kind": "circuit", "states": "all", "expect": {"sags_to": {"on": "Servo", "above": 4.5}}}"#, StudyMet::No),
    (r#"{"name": "One thing wrong", "kind": "circuit", "states": "single-faults", "expect": {"voltage": [{"on": "Servo", "above": 4}, {"on": "Servo", "below": 6}, {"on": "Pico/Pins/GP15", "below": 3.8}], "current": {"on": "Host", "below": 1.2}}}"#, StudyMet::No),
];

struct Drawn {
    engine: Engine,
    meshes: HashMap<u64, PartMesh>,
    desk: StudyDesk,
}

impl Drawn {
    /// The parts of the model, and its circuits with the first of them.
    fn parts(&mut self, text: &str) -> Done<Vec<StudyPlacedPart>> {
        let Build { instances, mut circuits, .. } = self.engine.build(text.to_owned(), vec![], self.meshes.keys().copied().collect())?;
        for one in &instances {
            if let Some(mesh) = self.engine.take_mesh(one.mesh_key) {
                self.meshes.insert(one.mesh_key, mesh);
            }
        }
        let part = |one: rev_zero_core::Instance| -> Done<StudyPlacedPart> {
            let mesh = self.meshes.get(&one.mesh_key).ok_or("a mesh is missing")?.clone();
            Ok(StudyPlacedPart { mesh, transform: one.transform, name: one.name, material: one.material, circuits: std::mem::take(&mut circuits) })
        };
        instances.into_iter().filter(|one| one.beside.is_none()).map(part).collect()
    }
}

fn asked(out: &mut String) -> Done<()> {
    let mut files = Vec::new();
    for (folder, before) in [(PROJECT, ""), (LIBRARY, "electronics/")] {
        for file in fs::read_dir(folder)? {
            let path = file?.path();
            if path.is_file() {
                files.push(ProjectFile { path: format!("{before}{}", path.file_name().ok_or("no name")?.to_string_lossy()), bytes: Some(fs::read(&path)?) });
            }
        }
    }
    let engine = Engine::new(256 << 20, None);
    engine.set_entry(ENTRY.to_owned());
    engine.set_files(files);
    let mut drawn = Drawn { engine, meshes: HashMap::new(), desk: StudyDesk::new(64 << 20) };
    let text = fs::read_to_string(Path::new(PROJECT).join(ENTRY))?.replace("    # The three jumpers:", RESISTOR);
    let parts = drawn.parts(&text)?;
    // The orange wire one hole further in the same strip: nothing that touches is another, and every hole beside it is.
    let moved = drawn.parts(&text.replace("</Bench/Board/Pins/a20>", "</Bench/Board/Pins/b20>"))?;
    for (json, met) in ASKS {
        let study = study_from_json(json.to_owned())?;
        if study_from_usd(study_to_usd(study.clone())?)? != study || study_from_json(study_to_json(study.clone())?)? != study {
            return Err(format!("{} does not come back as it was written", study.name).into());
        }
        let outcome = drawn.desk.answer(study.clone(), parts.clone())?;
        writeln!(out, "\n{}", study.name)?;
        for text in outcome.found.iter().chain(&outcome.assumed) {
            writeln!(out, "  {text}")?;
        }
        let mut all = StudyMet::Yes;
        for finding in &outcome.findings {
            let limit = finding.limit.as_ref().ok_or("a finding without its limit")?;
            let sure = finding.sure.as_ref().map_or(String::new(), |sure| format!(", surely {:.3} to {:.3}", sure.lowest, sure.highest));
            writeln!(out, "  {} {}: {:.3} {}{sure}, against {}: {:?}", finding.name, finding.mix.as_deref().unwrap_or_default(), finding.value, format_args!("{:?}", finding.unit), limit.value, limit.met)?;
            all = match (all, limit.met) {
                (StudyMet::No, _) | (_, StudyMet::No) => StudyMet::No,
                (StudyMet::TooClose, _) | (_, StudyMet::TooClose) => StudyMet::TooClose,
                _ => StudyMet::Yes,
            };
        }
        if all != met || outcome.findings.len() != study.expect.len() {
            return Err(format!("{}: {all:?}, and it has to be {met:?}", study.name).into());
        }
        let name = |parts: &[StudyPlacedPart]| drawn.desk.reads(study.clone(), parts.to_vec()).ok_or("the study has no name");
        if name(&parts)? != name(&moved)? {
            return Err(format!("{}: another hole of the same strip asks it again", study.name).into());
        }
    }
    Ok(())
}

fn what(fault: Fault, written: &Written) -> String {
    let (model, root) = (&written.model, written.path.as_str());
    match fault {
        Fault::Wire(part) => format!("{} out", part_name(model, root, part)),
        Fault::Seat(pin) => format!("{} out of its hole", pin_name(model, root, pin)),
        Fault::Bridge(one, other) => format!("{} and {} joined", pin_name(model, root, one), pin_name(model, root, other)),
    }
}

/// Every version of the example by its fault, and the same answers with nothing shared.
fn faults(out: &mut String) -> Done<()> {
    let written = read(&[])?;
    let all = versions(&written);
    let count = |is_it: fn(&Fault) -> bool| all.iter().filter(|one| is_it(&one.fault)).count();
    let [wires, seats, bridges] = [count(|fault| matches!(fault, Fault::Wire(_))), count(|fault| matches!(fault, Fault::Seat(_))), count(|fault| matches!(fault, Fault::Bridge(..)))];
    writeln!(out, "\nThe example as it comes has {} single faults: {wires} wires, {seats} pins and {bridges} pairs of holes.", all.len())?;
    let part = |end: &str| (0..).zip(&written.model.part_paths).find(|(_, path)| path.ends_with(end)).map(|(at, _)| at).ok_or(format!("there is no {end}"));
    let pin = |end: &str| (0..).zip(&written.pin_paths).find(|(_, path)| path.ends_with(end)).map(|(at, _)| at).ok_or(format!("there is no {end}"));
    let checks = [Check::Rated(part("/Servo")?), Check::Gives(part("/Host")?), Check::Works(pin("/Pico/Pins/VSYS")?), Check::Works(pin("/Pico/Pins/GP15")?), Check::Sags(part("/Servo")?)];
    let found = find(&written.model.circuit).map_err(|circle| format!("{circle:?}"))?;
    let tried = measure(&written, &found, Asked::default(), &checks, None, &all);
    let [first, shared, alone] = tried.solves;
    writeln!(out, "Five questions took {first} solves of the circuit as it is, and {} more for all versions. Without what they share it is {}.", shared - first, alone - first)?;
    // Each version by itself, where there is nothing to share.
    let solves = Cell::new(0u64);
    let watch = |_: &rev_zero_core::electronics::study::Handed| solves.set(solves.get() + 1);
    let mut differ = Vec::new();
    for (at, one) in all.iter().enumerate() {
        let got = one.ask(Asked { watch: &watch, ..Asked::default() }, &checks, None);
        if got != tried.got[at + 1] {
            differ.push(what(one.fault, &written));
        }
    }
    if !differ.is_empty() {
        return Err(format!("solved by themselves these have other answers: {differ:?}").into());
    }
    writeln!(out, "Each version by itself has the same answers, in {} solves.", solves.get())?;
    // What is known beforehand: without the red wire the servo gets nothing, and neither does it with its supply on its return.
    let has = |is_it: &dyn Fn(&Version) -> bool| (1..).zip(&all).find(|(_, one)| is_it(one)).map(|(at, _)| at).ok_or("a known fault is not there");
    let red = has(&|one| what(one.fault, &written).starts_with("WirePower"))?;
    let servo = |at: usize| tried.got[at].as_ref().and_then(|all| all[0].judged.as_ref()).and_then(|one| one.got);
    if servo(red).is_some() || servo(0).is_none() {
        return Err("without the red wire nothing should hold the servo's supply".into());
    }
    // A capacitor does nothing at rest, whichever of its legs is out.
    for leg in ["C1 P ", "C1 N "] {
        if servo(has(&|one| what(one.fault, &written).starts_with(leg))?) != servo(0) {
            return Err(format!("without {leg}the servo should have at rest what it has with it").into());
        }
    }
    for (one, got) in all.iter().zip(&tried.got[1..]) {
        let volts = got.as_ref().map_or("a regulator feeds itself".to_owned(), |got| match (got[0].judged.as_ref().and_then(|one| one.got.filter(|_| one.sure.is_some())), got[0].most) {
            (Some([least, most]), _) => format!("the servo gets {least:.3} to {most:.3} V"),
            (None, Some(most)) => format!("the servo gets no more than {most:.3} V"),
            _ => "nothing says what the servo gets".to_owned(),
        });
        writeln!(out, "  {}: {volts}", what(one.fault, &written))?;
    }
    Ok(())
}

fn run() -> Done<()> {
    let mut out = String::from("What a study asks of a servo on a Pico\n");
    let done = asked(&mut out).and_then(|()| faults(&mut out));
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
