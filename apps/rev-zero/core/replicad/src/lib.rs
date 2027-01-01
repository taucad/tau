//! Runs Replicad models written in TypeScript over native OpenCascade.
//!
//! Scripts run in JavaScriptCore, through its public C interface, and never see a file, a clock or
//! the network. Every OpenCascade object is named by the call that made it and by the names of what
//! went in, so a call that was made before gives its earlier answer (`cpp/bind.hpp`).

mod ffi;
mod moves;
mod moves_rules;
mod params;
mod prepare;
#[path = "../../src/terms.rs"]
pub mod terms;

use std::collections::{BTreeMap, BTreeSet};

pub use ffi::{ExactSurface, Mesh, Shape, Side, Solids};
pub use moves::{Moves, Slider, Speeds, Surface, Why};
pub use params::{Read, facts};
use prepare::Script;
pub use prepare::{Fault, Value, defaults};

/// Replicad itself and the script side of this crate.
const LIBRARY: &str = include_str!("../native/replicad.js");
/// The same words for scripts, built by another kernel through [`Solids`].
const OTHER: &str = include_str!("../native/solidgrad.js");
const FONT: &str = include_str!("../native/font.txt");
const ENDINGS: [&str; 2] = ["ts", "js"];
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
    /// What it is made of, as the model names it. Empty when it does not.
    pub material: String,
    /// How it is made, in a word. Empty when the model does not say.
    pub made: String,
    /// kg/m³, if the model gives one.
    pub density: Option<f64>,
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

impl Model {
    /// The same for somebody else, with the same shapes.
    pub fn shared(&self) -> Result<Self, Error> {
        let parts = self.parts.iter().map(Part::shared).collect::<Result<_, _>>()?;
        Ok(Self { parts, echoes: self.echoes.clone(), flat: self.flat.clone() })
    }
}

impl Part {
    pub fn shared(&self) -> Result<Self, Error> {
        Ok(Self {
            shape: self.shape.shared()?,
            title: self.title.clone(),
            material: self.material.clone(),
            made: self.made.clone(),
            whole: self.whole.shared()?,
            pieces: self.pieces.iter().map(Piece::shared).collect::<Result<_, _>>()?,
            ..*self
        })
    }
}

impl Piece {
    fn shared(&self) -> Result<Self, Error> {
        Ok(Self { shape: self.shape.shared()?, ..*self })
    }
}

/// A model's modules, ready to run.
#[derive(Clone, Debug)]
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
                    let is_known = name == "replicad" || name == params::MODULE || MODULES.iter().any(|(known, _)| *known == name);
                    return if is_known { Ok(name.to_owned()) } else { Err(format!("“{name}” is not available")) };
                }
                let found = locate(&path, name, read).ok_or_else(|| format!("There is no file for “{name}”"))?;
                wanted.push(found.clone());
                Ok(found)
            };
            let script = prepare::prepare(&source, &path, &mut find).map_err(fail)?;
            modules.insert(path, script);
            waiting.extend(wanted.into_iter().filter(|path| !modules.contains_key(path)));
        }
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
            let (path, script) = self.modules.iter().nth(module).filter(|(path, _)| is_file(path))?;
            (name.is_empty() || name.ends_with('@')).then_some(())?;
            Some((path.clone(), *script.lines.get(line.checked_sub(1)?)?))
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
        Self(ffi::Engine::new(LIBRARY, None))
    }
}

/// Runs the same scripts and makes no shapes itself.
pub struct Scripts(ffi::Engine);

impl Scripts {
    pub fn new(solids: Solids) -> Self {
        Self(ffi::Engine::new(OTHER, Some(solids)))
    }

    /// The parts of the model as JSON, with the names that the other kernel gave their shapes, and what the script printed.
    pub fn run(&self, program: &Program, values: &str, stop: Asked<'_>) -> Result<(String, Vec<String>), Error> {
        self.0.run(program, values, "", ffi::Want::Flat, stop).map(|model| (model.flat, model.echoes))
    }

    pub fn trim(&self, bytes: usize) {
        self.0.trim(bytes);
    }
}

impl Engine {
    /// `values` is a JSON object that replaces the model's own default values.
    pub fn run(&self, program: &Program, values: &str, stop: Asked<'_>) -> Result<Model, Error> {
        self.start(program, values, ffi::Want::Parts, stop)
    }

    /// The flat patterns of the model's sheet metal as a DXF file, in millimetres: what is cut, and each bend on a layer
    /// of its own.
    pub fn flat(&self, program: &Program, values: &str, stop: Asked<'_>) -> Result<String, Error> {
        self.start(program, values, ffi::Want::Flat, stop).map(|model| model.flat)
    }

    /// For each part of the model the two sides of the sheet it is cut from and how thick that is, in mm. `None` for a
    /// part that is no sheet metal, or that cannot be laid flat. The model runs again for it.
    pub fn sides(&self, program: &Program, values: &str, stop: Asked<'_>) -> Result<Vec<Option<[f64; 3]>>, Error> {
        let read = |line: &str| {
            let mut numbers = line.split(' ').map(|number| number.parse().ok().filter(|side: &f64| side.is_finite()));
            Some([numbers.next()??, numbers.next()??, numbers.next()??])
        };
        let model = self.start(program, values, ffi::Want::Sides, stop)?;
        Ok(model.flat.split('\n').map(read).collect())
    }

    fn start(&self, program: &Program, values: &str, want: ffi::Want, stop: Asked<'_>) -> Result<Model, Error> {
        // Every function of Replicad that writes text has the word in its name.
        let writes = program.modules.values().any(|it| it.code.contains("text") || it.code.contains("Text"));
        self.0.run(program, values, if writes { FONT } else { "" }, want, stop)
    }

    /// Runs a study ([`Program::study`]) or a question ([`Program::question`]). `asked` is JSON: what the study's measures
    /// should look at, or `null` for the study itself, and for a question the values set by hand. Gives the answer as JSON, and what the script printed.
    pub fn ask(&self, program: &Program, asked: &str, stop: Asked<'_>) -> Result<(String, Vec<String>), Error> {
        let model = self.run(program, &format!("{{\"asked\":{asked}}}"), stop)?;
        let (mut answer, mut printed) = (String::new(), Vec::new());
        for line in model.echoes {
            match line.split_at_checked(1) {
                Some(("=", piece)) => answer.push_str(piece),
                Some((_, line)) => printed.push(line.to_owned()),
                None => {}
            }
        }
        Ok((answer, printed))
    }

    /// The diagonal of the box around all the shapes, in mm.
    pub fn size(&self, shapes: &[&Shape]) -> Result<f64, Error> {
        self.0.size(shapes)
    }

    /// The outer surface of some shapes, fused when there are several. OpenCascade aims to keep
    /// triangles within `tolerance` mm of the true surface and to turn by no more than `angle` radians from one to the next. It
    /// does not always: some were four times as far off. `faces` in the core shows how far they are.
    pub fn mesh(&self, shapes: &[&Shape], tolerance: f64, angle: f64, stop: Asked<'_>) -> Result<Mesh, Error> {
        self.0.mesh(shapes, tolerance, angle, false, stop)
    }

    /// The same with the exact edges that the sides of the triangles follow.
    pub fn mesh_with_edges(&self, shapes: &[&Shape], tolerance: f64, angle: f64, stop: Asked<'_>) -> Result<Mesh, Error> {
        self.0.mesh(shapes, tolerance, angle, true, stop)
    }

    /// The volume of a shape in mm³ and its centre, from the exact surfaces, to a share of `accuracy`.
    pub fn volume(&self, shape: &Shape, accuracy: f64) -> Result<(f64, [f64; 3]), Error> {
        self.0.volume(shape, accuracy)
    }

    /// The parts as a STEP file: exact surfaces, in millimetres, each under its title.
    pub fn step(&self, parts: &[Part], stop: Asked<'_>) -> Result<String, Error> {
        self.0.step(parts, stop)
    }

    /// A call that never ends and never looks whether it is to stop, to check what the rest does then.
    pub fn stall(&self) -> Result<(), Error> {
        self.0.stall()
    }

    /// Goes on without the call that runs, which does not end. Shapes that were made before are of no more use.
    pub fn leave(&self) {
        self.0.leave();
    }

    /// Lets go of the work that is worth least until about `bytes` are left, at once or when the call that runs has ended.
    /// Returns what there is now.
    pub fn trim(&self, bytes: usize) -> usize {
        self.0.trim(bytes)
    }
}
