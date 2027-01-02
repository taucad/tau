//! Runs Replicad models written in TypeScript over native OpenCascade, and circuits written in tscircuit's words. Circuits
//! need no OpenCascade: without the feature `occt` they are all that is here ([`Program::circuit`]).
//!
//! Scripts run in JavaScriptCore, through its public C interface, and never see a file, a clock or
//! the network. Every OpenCascade object is named by the call that made it and by the names of what
//! went in, so a call that was made before gives its earlier answer (`cpp/bind.hpp`).

mod circuit;
#[cfg(feature = "occt")]
mod engine;
#[cfg(feature = "occt")]
mod ffi;
#[cfg(feature = "occt")]
mod moves;
#[cfg(feature = "occt")]
mod moves_rules;
mod params;
mod prepare;
#[path = "../../src/terms.rs"]
pub mod terms;

use std::collections::{BTreeMap, BTreeSet};

pub use circuit::Recorded;
#[cfg(feature = "occt")]
pub use engine::{Engine, Model, Part, Piece, Scripts, Spent};
#[cfg(feature = "occt")]
pub use ffi::{ExactSurface, Mesh, Shape, Side, Solids};
#[cfg(feature = "occt")]
pub use moves::{Moves, Slider, Speeds, Surface, Why};
pub use params::{Read, facts};
use prepare::Script;
pub use prepare::{Fault, Value, defaults};

const ENDINGS: [&str; 2] = ["ts", "js"];
/// The same for a circuit, whose own files have JSX in them.
const CIRCUIT_ENDINGS: [&str; 3] = ["tsx", "ts", "js"];
/// What a circuit can import by a bare name. The first is where its JSX leads, and no script names it.
const CIRCUIT_MODULES: [&str; 2] = ["react/jsx-dev-runtime", "tscircuit"];
/// What a script can import by a bare name besides Replicad. The second is the app's side of a study.
const MODULES: [(&str, &str); 2] =
    [("rev0/study", include_str!("../js/study.ts")), ("rev0/ask", include_str!("../js/ask.ts"))];
/// The module that asks a study's file something. No file of a project has such a name.
const ASKS: &str = ":ask.ts";

/// Why a model gave nothing.
#[derive(Clone, Debug)]
pub enum Error {
    Script { path: String, fault: Fault },
    Failed(String),
    Stopped,
    /// Says nothing about the model. The next run may do better.
    OutOfMemory,
    /// Nor does this: it is not done, and why. The same can be asked again.
    Unfinished(String),
}

/// Asked between steps, from any thread. `true` ends the work.
pub type Asked<'a> = &'a (dyn Fn() -> bool + Sync);

/// A model's modules, ready to run.
#[derive(Clone, Debug)]
pub struct Program {
    entry: String,
    modules: BTreeMap<String, Script>,
}

impl Program {
    /// Reads the module at `entry` and everything it imports. `read` is the only way to a file.
    pub fn load(entry: &str, read: &dyn Fn(&str) -> Option<String>) -> Result<Self, Error> {
        let known = |name: &str| {
            let is_known = name == "replicad" || name == params::MODULE || MODULES.iter().any(|(known, _)| *known == name);
            if is_known { Ok(()) } else { Err(format!("“{name}” is not available")) }
        };
        let mut modules = Self::gathered(entry, read, &ENDINGS, &known)?;
        let is_study = modules.values().any(|script: &Script| script.code.contains("__import(\"rev0/"));
        for (name, source) in MODULES.into_iter().filter(|_| is_study) {
            let script = prepare::prepare(source, "study.ts", &mut |name| Ok(name.to_owned()));
            modules.insert(name.to_owned(), script.map_err(|fault| Error::Script { path: name.to_owned(), fault })?);
        }
        let has_units = modules.values().any(|script: &Script| script.code.contains(&format!("__import({:?}", params::MODULE)));
        if has_units {
            let script = prepare::prepare(&params::module(), "params.ts", &mut |name| Ok(name.to_owned()));
            let path = params::MODULE.to_owned();
            let script = script.map_err(|fault| Error::Script { path: path.clone(), fault })?;
            modules.insert(path, script);
        }
        Ok(Self { entry: entry.to_owned(), modules })
    }

    /// The circuit at `entry` and everything it imports, which is files of the project alone ([`Self::record`]).
    pub fn circuit(entry: &str, read: &dyn Fn(&str) -> Option<String>) -> Result<Self, Error> {
        let known = |name: &str| match name {
            _ if CIRCUIT_MODULES.contains(&name) => Ok(()),
            "react" => Err("A circuit has no “react”: it is written down once and keeps no state. Leave the import out".to_owned()),
            _ => Err(format!("“{name}” is a package, and a circuit can only import files of the project. Write the part as a <chip>")),
        };
        Ok(Self { entry: entry.to_owned(), modules: Self::gathered(entry, read, &CIRCUIT_ENDINGS, &known)? })
    }

    /// Runs a circuit ([`Self::circuit`]) and gives back what it says. It needs no OpenCascade.
    pub fn record(&self, stop: Asked<'_>) -> Result<Recorded, Error> {
        circuit::record(self, stop)
    }

    /// The file of the project that a word of [`Recorded::tree`] is in, from the place of its module.
    pub fn file_of(&self, module: usize) -> Option<&str> {
        self.modules.keys().nth(module).map(String::as_str).filter(|path| is_file(path))
    }

    /// The place in the project of a line that JavaScriptCore names: its file, and how far into it that line begins.
    fn place_of(&self, module: usize, line: usize) -> Option<(&str, usize)> {
        let (path, script) = self.modules.iter().nth(module).filter(|(path, _)| is_file(path))?;
        Some((path, *script.lines.get(line.checked_sub(1)?)?))
    }

    fn gathered(
        entry: &str,
        read: &dyn Fn(&str) -> Option<String>,
        endings: &[&str],
        known: &dyn Fn(&str) -> Result<(), String>,
    ) -> Result<BTreeMap<String, Script>, Error> {
        let mut modules = BTreeMap::new();
        let mut waiting = BTreeSet::from([entry.to_owned()]);
        while let Some(path) = waiting.pop_first() {
            let fail = |fault| Error::Script { path: path.clone(), fault };
            let source = read(&path)
                .ok_or_else(|| fail(Fault { offset: None, reason: "The file is missing".to_owned() }))?;
            let mut wanted = Vec::new();
            let mut find = |name: &str| {
                if !name.starts_with('.') {
                    return known(name).map(|()| name.to_owned());
                }
                let found = locate(&path, name, endings, read).ok_or_else(|| format!("There is no file for “{name}”"))?;
                wanted.push(found.clone());
                Ok(found)
            };
            let script = prepare::prepare(&source, &path, &mut find).map_err(fail)?;
            modules.insert(path, script);
            waiting.extend(wanted.into_iter().filter(|path| !modules.contains_key(path)));
        }
        Ok(modules)
    }

    /// The module at `entry` as a study. Its run gives text and no shapes ([`Engine::ask`]).
    pub fn study(entry: &str, read: &dyn Fn(&str) -> Option<String>) -> Result<Self, Error> {
        let ask = format!(
            "import {{ written, measured }} from 'rev0/ask';\nimport study from {:?};\n\
             export default ({{ asked }}) => (asked ? measured(asked) : written(study));\n",
            format!("./{entry}")
        );
        Self::load(ASKS, &|path| if path == ASKS { Some(ask.clone()) } else { read(path) })
    }

    /// Whether a part may have a flat pattern. A part that has one is given it by this name.
    pub fn may_be_flat(&self) -> bool {
        self.modules.values().any(|script| script.code.contains("flat"))
    }

    /// The module at `entry` as a question about the one at `about`. Its run gives text and no shapes ([`Engine::ask`]).
    pub fn question(entry: &str, about: &str, read: &dyn Fn(&str) -> Option<String>) -> Result<Self, Error> {
        let ask = format!(
            "import {{ answered }} from 'rev0/ask';\nimport * as question from {:?};\nimport * as model from {:?};\n\
             export default ({{ asked }}) => answered(question, model, asked);\n",
            format!("./{entry}"),
            format!("./{about}")
        );
        Self::load(ASKS, &|path| if path == ASKS { Some(ask.clone()) } else { read(path) })
    }

    /// All that a run reads besides the values: where it starts, and each module's name and script.
    pub fn texts(&self) -> impl Iterator<Item = &str> {
        std::iter::once(&*self.entry).chain(self.modules.iter().flat_map(|(path, script)| [path.as_str(), script.code.as_str()]))
    }

    /// The files it is made of, by path.
    pub fn files(&self) -> impl Iterator<Item = &str> {
        self.modules.keys().map(String::as_str).filter(|path| is_file(path))
    }

    /// Says where in the model a failure happened: the innermost call that is the model's own.
    fn place(&self, error: Error, trace: &str) -> Error {
        let Error::Failed(reason) = error else { return error };
        let found = trace.lines().find_map(|call| {
            let (name, at) = call.split_once("module:")?;
            let mut numbers = at.split(':').map(str::parse::<usize>);
            let (module, line) = (numbers.next()?.ok()?, numbers.next()?.ok()?);
            (name.is_empty() || name.ends_with('@')).then_some(())?;
            self.place_of(module, line).map(|(path, offset)| (path.to_owned(), offset))
        });
        match found {
            Some((path, offset)) => Error::Script { path, fault: Fault { offset: Some(offset), reason } },
            None => Error::Failed(reason),
        }
    }
}

/// Whether a module is a file of the project and not one of ours.
fn is_file(path: &str) -> bool {
    path != ASKS && path != params::MODULE && MODULES.iter().all(|(known, _)| *known != path)
}

/// The file `name` means in the module at `from`: as written, with an ending, or as a folder.
fn locate(from: &str, name: &str, endings: &[&str], read: &dyn Fn(&str) -> Option<String>) -> Option<String> {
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
    let written = endings.iter().any(|ending| path.ends_with(&format!(".{ending}"))).then(|| path.clone());
    let with = |middle: &'static str| endings.iter().map(move |ending| format!("{bare}{middle}.{ending}"));
    written.into_iter().chain(with("")).chain(with("/index")).find(|path| read(path).is_some())
}
