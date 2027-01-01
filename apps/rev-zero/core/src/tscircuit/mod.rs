//! Circuits written as scripts in tscircuit's words, `.tsx` (D970).
//!
//! `core/replicad` runs the script, which only writes down its words. [`words`] reads them, and [`write`] says the same as a layer
//! of USD. From there a script's circuit is a circuit like any other: one reader, one model, one set of rules. Its parts, pins and
//! nets are called as the script calls them, so a change in the script is a change of what it names and of nothing else.
//!
//! Nothing here decides: the rules of what a script becomes are in `protocol/circuit_script.rs`, and this asks the others in turn.

mod land;
mod said;
mod select;
mod table;
mod units;
mod words;
mod write;

use std::fmt::Write as _;
use std::sync::{Arc, Mutex, PoisonError};

use rev_zero_replicad::{Error, Fault, Program};

use crate::engine::EngineError;
use crate::kernel::Stop;
use crate::reads::{Files, ReadSet, Recorder, folder, resolve};
use crate::scripted::{failed, placed_in};

pub(crate) use words::{Bought, BoughtPin};

/// A script's circuit as a layer.
#[derive(Debug)]
pub(crate) struct Built {
    pub text: String,
    /// What a person should know of it, such as words that were read and do nothing here.
    pub told: Vec<String>,
    /// What the script itself printed.
    pub printed: Vec<String>,
}

pub(crate) type Came = Result<Arc<Built>, EngineError>;

/// The last circuits that were made, the newest last. One step of a person asks for the same layer many times: for the picture,
/// the rules, the bench. A script runs again only when a file that it read has changed.
static KEPT: Mutex<Vec<(String, ReadSet, Came)>> = Mutex::new(Vec::new());

const MOST_KEPT: usize = 16;

/// The layer for the script at `path`. What it reads is noted in `files`, also when it fails.
pub(crate) fn built(path: &str, files: &Recorder, stop: &Stop) -> Came {
    let lock = || KEPT.lock().unwrap_or_else(PoisonError::into_inner);
    let known = lock().iter().find(|(of, reads, _)| of == path && reads.is_current(files)).map(|(_, reads, came)| (reads.clone(), came.clone()));
    if let Some((reads, came)) = known {
        // Whoever asked has read these files too.
        reads.paths().for_each(|path| {
            files.digest(path);
        });
        return came;
    }
    let inner: Arc<dyn Files> = Arc::new(files.clone());
    let own = Recorder::new(&inner);
    let came = make(path, &own, stop).map(Arc::new);
    if !matches!(came, Err(EngineError::Cancelled | EngineError::Internal { .. })) && files.is_whole() {
        let mut kept = lock();
        kept.push((path.to_owned(), own.reads(), came.clone()));
        let over = kept.len().saturating_sub(MOST_KEPT);
        kept.drain(..over);
    }
    came
}

/// Runs the script and reads its words.
fn said(path: &str, read: &dyn Fn(&str) -> Option<String>, stop: &Stop) -> Result<(said::Circuit, Program, Vec<String>), EngineError> {
    let placed = |error| placed_in(error, path, read);
    let program = Program::circuit(path, read).map_err(placed)?;
    let asked = || stop.check().is_err();
    let recorded = program.record(&asked).map_err(placed)?;
    let tree = serde_json::from_str(&recorded.tree).map_err(|error| failed(Error::Failed(error.to_string())))?;
    let library = || crate::electronics::look_up::bought();
    let circuit = words::read(&tree, &library).map_err(|refusal| at_its_line(&refusal, &program, path, read))?;
    Ok((circuit, program, recorded.printed))
}

fn at_its_line(refusal: &words::Refusal, program: &Program, path: &str, read: &dyn Fn(&str) -> Option<String>) -> EngineError {
    let reason = refusal.why.to_string();
    match refusal.at.and_then(|(module, line)| Some((program.file_of(module)?, line))) {
        Some((of, line)) => placed_in(Error::Script { path: of.to_owned(), fault: Fault { offset: Some(begins(&read(of).unwrap_or_default(), line)), reason } }, path, read),
        None => EngineError::Source { line: 1, reason },
    }
}

/// How far into a text a line begins.
fn begins(text: &str, line: usize) -> usize {
    text.split_inclusive('\n').take(line.saturating_sub(1)).map(str::len).sum()
}

fn make(path: &str, files: &Recorder, stop: &Stop) -> Result<Built, EngineError> {
    let read = |path: &str| Some(std::str::from_utf8(&files.read(path)?).ok()?.to_owned());
    let (circuit, program, printed) = said(path, &read, stop)?;
    let given = write::Given {
        file: path,
        library: if circuit.parts.iter().any(|part| part.library.is_some()) { crate::electronics::look_up::bought() } else { &[] },
        resolve: &|file, at| {
            let of = at.and_then(|(module, _)| program.file_of(module)).unwrap_or(path);
            resolve(file, folder(of)).filter(|file| files.digest(file).is_some())
        },
    };
    let write::Layer { text, told } = write::layer(&circuit, &given).map_err(|refusal| at_its_line(&refusal, &program, path, &read))?;
    Ok(Built { text, told, printed })
}

/// What a script says, as lines that do not depend on its order: each part with its values and pins, and each net. For
/// `core/examples/tscircuit.rs`, which holds them against what tscircuit itself says.
pub fn plainly(path: &str, read: &dyn Fn(&str) -> Option<String>) -> Result<String, String> {
    let (circuit, ..) = said(path, read, &Stop::default()).map_err(|error| error.to_string())?;
    let within = |scope: usize, name: &str| circuit.within(scope).into_iter().chain([name]).collect::<Vec<_>>().join("/");
    let pin = |part: usize, pin: usize| {
        let of: &said::Part = &circuit.parts[part];
        let pin = &of.pins[pin];
        pin.number.map_or_else(|| pin.names.first().cloned().unwrap_or_default(), |number| number.to_string())
    };
    let mut lines = Vec::new();
    for (at, part) in circuit.parts.iter().enumerate() {
        let mut pins: Vec<String> = (0..part.pins.len()).map(|one| pin(at, one)).collect();
        pins.sort();
        let kind = if part.kind == said::Kind::Jumper { "chip" } else { part.kind.word() };
        let mut line = format!("part {} {kind}", within(part.scope, &part.name));
        for (name, value) in part.numbers.iter().filter(|(name, _)| TOLD.contains(name)) {
            // Writing to a string cannot fail.
            let _ = write!(line, " {name}={}", exponential(*value));
        }
        let _ = write!(line, " [{}]", pins.join(" "));
        lines.push(line);
    }
    for group in circuit.groups() {
        let mut pins: Vec<String> = group.pins.iter().map(|(part, one)| format!("{}.{}", within(circuit.parts[*part].scope, &circuit.parts[*part].name), pin(*part, *one))).collect();
        let mut words: Vec<String> = group.words.iter().map(|net| within(circuit.nets[*net].scope, &circuit.nets[*net].name)).collect();
        pins.sort();
        words.sort();
        lines.push(format!("net [{}] {}", pins.join(" "), words.join(" ")).trim_end().to_owned());
    }
    lines.sort();
    Ok(lines.join("\n"))
}

/// The numbers that tscircuit's own output has too.
const TOLD: [&str; 7] = ["resistance", "capacitance", "inductance", "maxResistance", "frequency", "voltage", "currentRating"];

/// As JavaScript writes a number with five digits behind the point: `4.70000e-6`, `1.00000e+4`.
fn exponential(value: f64) -> String {
    let text = format!("{value:.5e}");
    if text.contains("e-") { text } else { text.replace('e', "e+") }
}
