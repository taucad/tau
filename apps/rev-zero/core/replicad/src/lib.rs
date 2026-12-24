//! Runs Replicad models written in TypeScript over native OpenCascade.
//!
//! Scripts run in JavaScriptCore, through its public C interface, and never see a file, a clock or
//! the network. Every OpenCascade object is named by the call that made it and by the names of what
//! went in, so a call that was made before gives its earlier answer (`cpp/bind.hpp`).

mod ffi;
mod prepare;

use std::collections::{BTreeMap, BTreeSet};

pub use ffi::{Mesh, Shape};
pub use prepare::{Fault, defaults};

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
}

/// Asked between steps, from any thread. `true` ends the work.
pub type Asked<'a> = &'a (dyn Fn() -> bool + Sync);

pub struct Part {
    pub shape: Shape,
    /// The same on every launch for the same steps.
    pub name: [u8; 16],
    /// Red, green, blue and opacity as the screen shows them, from 0 to 1.
    pub color: Option<[f64; 4]>,
    /// What the model calls it. Empty when it does not.
    pub title: String,
}

pub struct Model {
    pub parts: Vec<Part>,
    pub echoes: Vec<String>,
}

/// A model's modules, ready to run.
#[derive(Debug)]
pub struct Program {
    entry: String,
    modules: BTreeMap<String, String>,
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
            let code = prepare::prepare(&source, &path, &mut find).map_err(fail)?;
            modules.insert(path, code);
            waiting.extend(wanted.into_iter().filter(|path| !modules.contains_key(path)));
        }
        Ok(Self { entry: entry.to_owned(), modules })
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
        let modules: Vec<(&str, &str)> =
            program.modules.iter().map(|(path, code)| (path.as_str(), code.as_str())).collect();
        // Every function of Replicad that writes text has the word in its name.
        let writes = program.modules.values().any(|code| code.contains("text") || code.contains("Text"));
        self.0.run(&modules, &program.entry, values, if writes { FONT } else { "" }, stop)
    }

    /// The outer surface of some shapes, fused when there are several. No triangle strays from the
    /// true surface by more than `tolerance` mm, or turns by more than `angle` radians.
    pub fn mesh(&self, shapes: &[&Shape], tolerance: f64, angle: f64, stop: Asked<'_>) -> Result<Mesh, Error> {
        self.0.mesh(shapes, tolerance, angle, stop)
    }

    /// Lets go of the oldest work until about `bytes` are left. Returns what is.
    pub fn trim(&self, bytes: usize) -> usize {
        self.0.trim(bytes)
    }
}
