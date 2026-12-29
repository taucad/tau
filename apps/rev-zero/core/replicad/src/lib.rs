//! Runs Replicad models written in TypeScript over native OpenCascade.
//!
//! Scripts run in JavaScriptCore, through its public C interface, and never see a file, a clock or
//! the network. Every OpenCascade object is named by the call that made it and by the names of what
//! went in, so a call that was made before gives its earlier answer (`cpp/bind.hpp`).

mod ffi;
mod prepare;

use std::collections::{BTreeMap, BTreeSet};

pub use ffi::{Mesh, Shape};
use prepare::Script;
pub use prepare::{Fault, Value, defaults};

/// Replicad itself and the script side of this crate.
const LIBRARY: &str = include_str!("../native/replicad.js");
const FONT: &str = include_str!("../native/font.txt");
const ENDINGS: [&str; 2] = ["ts", "js"];

/// Why a model gave nothing.
#[derive(Debug)]
pub enum Error {
    Script { path: String, fault: Fault },
    Failed(String),
    Stopped,
    /// Says nothing about the model. The next run may do better.
    OutOfMemory,
}

/// Asked between steps, from any thread. `true` ends the work.
pub type Asked<'a> = &'a (dyn Fn() -> bool + Sync);

pub struct Part {
    pub shape: Shape,
    /// The same on every launch for the same steps.
    pub name: [u8; 16],
    /// Red, green, blue and opacity as the screen shows them, from 0 to 1.
    pub color: Option<[f64; 4]>,
    /// How metallic and how rough it is, from 0 to 1.
    pub finish: Option<[f64; 2]>,
    /// What the model calls it. Empty when it does not.
    pub title: String,
    /// The shape it is a copy of.
    pub whole: Piece,
    /// If it is a compound, each shape that the script put into it. Otherwise empty.
    pub pieces: Vec<Piece>,
}

/// A shape where it was made, and where a part has it. Copies share the shape and its name, however they were moved,
/// turned and mirrored.
pub struct Piece {
    pub shape: Shape,
    /// The same on every launch for the same steps.
    pub name: [u8; 16],
    /// Three rows of a matrix. The fourth is 0, 0, 0, 1.
    pub placed: [[f64; 4]; 3],
}

pub struct Model {
    pub parts: Vec<Part>,
    pub echoes: Vec<String>,
    flat: String,
}

/// A model's modules, ready to run.
#[derive(Debug)]
pub struct Program {
    entry: String,
    modules: BTreeMap<String, Script>,
}

impl Program {
    /// Reads the module at `entry` and everything it imports. `read` is the only way to a file.
    pub fn load(entry: &str, read: &dyn Fn(&str) -> Option<String>) -> Result<Self, Error> {
        let mut modules = BTreeMap::new();
        let mut waiting = BTreeSet::from([entry.to_owned()]);
        while let Some(path) = waiting.pop_first() {
            let fail = |fault| Error::Script { path: path.clone(), fault };
            let source = read(&path)
                .ok_or_else(|| fail(Fault { offset: None, reason: "The file is missing".to_owned() }))?;
            let mut wanted = Vec::new();
            let mut find = |name: &str| {
                if !name.starts_with('.') {
                    return if name == "replicad" { Ok(name.to_owned()) } else { Err(format!("“{name}” is not available")) };
                }
                let found = locate(&path, name, read).ok_or_else(|| format!("There is no file for “{name}”"))?;
                wanted.push(found.clone());
                Ok(found)
            };
            let script = prepare::prepare(&source, &path, &mut find).map_err(fail)?;
            modules.insert(path, script);
            waiting.extend(wanted.into_iter().filter(|path| !modules.contains_key(path)));
        }
        Ok(Self { entry: entry.to_owned(), modules })
    }

    /// Says where in the model a failure happened: the innermost call that is the model's own.
    fn place(&self, error: Error, trace: &str) -> Error {
        let Error::Failed(reason) = error else { return error };
        let found = trace.lines().find_map(|call| {
            let (name, at) = call.split_once("module:")?;
            let mut numbers = at.split(':').map(str::parse::<usize>);
            let (module, line) = (numbers.next()?.ok()?, numbers.next()?.ok()?);
            let (path, script) = self.modules.iter().nth(module)?;
            (name.is_empty() || name.ends_with('@')).then_some(())?;
            Some((path.clone(), *script.lines.get(line.checked_sub(1)?)?))
        });
        match found {
            Some((path, offset)) => Error::Script { path, fault: Fault { offset: Some(offset), reason } },
            None => Error::Failed(reason),
        }
    }
}

/// The file `name` means in the module at `from`: as written, with an ending, or as a folder.
fn locate(from: &str, name: &str, read: &dyn Fn(&str) -> Option<String>) -> Option<String> {
    let mut names: Vec<&str> = from.split('/').collect();
    names.pop();
    for step in name.split('/') {
        match step {
            "" | "." => {}
            ".." => {
                names.pop()?;
            }
            step => names.push(step),
        }
    }
    let path = names.join("/");
    let bare = path.strip_suffix(".js").unwrap_or(&path);
    let written = ENDINGS.iter().any(|ending| path.ends_with(&format!(".{ending}"))).then(|| path.clone());
    let with = |middle: &'static str| ENDINGS.iter().map(move |ending| format!("{bare}{middle}.{ending}"));
    written.into_iter().chain(with("")).chain(with("/index")).find(|path| read(path).is_some())
}

/// One project's scripts and what they left behind.
pub struct Engine(ffi::Engine);

impl Default for Engine {
    fn default() -> Self {
        Self(ffi::Engine::new(LIBRARY))
    }
}

impl Engine {
    /// `values` is a JSON object that replaces the model's own default values.
    pub fn run(&self, program: &Program, values: &str, stop: Asked<'_>) -> Result<Model, Error> {
        self.start(program, values, false, stop)
    }

    /// The flat patterns of the model's sheet metal as a DXF file, in millimetres: what is cut, and each bend on a layer
    /// of its own.
    pub fn flat(&self, program: &Program, values: &str, stop: Asked<'_>) -> Result<String, Error> {
        self.start(program, values, true, stop).map(|model| model.flat)
    }

    fn start(&self, program: &Program, values: &str, flat: bool, stop: Asked<'_>) -> Result<Model, Error> {
        // Every function of Replicad that writes text has the word in its name.
        let writes = program.modules.values().any(|it| it.code.contains("text") || it.code.contains("Text"));
        self.0.run(program, values, if writes { FONT } else { "" }, flat, stop)
    }

    /// The diagonal of the box around all the shapes, in mm.
    pub fn size(&self, shapes: &[&Shape]) -> Result<f64, Error> {
        self.0.size(shapes)
    }

    /// The outer surface of some shapes, fused when there are several. No triangle strays from the
    /// true surface by more than `tolerance` mm, or turns by more than `angle` radians.
    pub fn mesh(&self, shapes: &[&Shape], tolerance: f64, angle: f64, stop: Asked<'_>) -> Result<Mesh, Error> {
        self.0.mesh(shapes, tolerance, angle, stop)
    }

    /// The parts as a STEP file: exact surfaces, in millimetres, each under its title.
    pub fn step(&self, parts: &[Part], stop: Asked<'_>) -> Result<String, Error> {
        self.0.step(parts, stop)
    }

    /// Lets go of the oldest work until about `bytes` are left. Returns what is.
    pub fn trim(&self, bytes: usize) -> usize {
        self.0.trim(bytes)
    }
}
