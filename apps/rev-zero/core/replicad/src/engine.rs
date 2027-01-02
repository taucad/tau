//! Runs the scripts of models: what came of one, and who made it.

use crate::ffi::{self, Mesh, Shape, Solids};
use crate::{Asked, Error, Program};

/// Replicad itself and the script side of this crate.
const LIBRARY: &str = include_str!("../native/replicad.js");
/// The same words for scripts, built by another kernel through [`Solids`].
const OTHER: &str = include_str!("../native/solidgrad.js");
const FONT: &str = include_str!("../native/font.txt");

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
    pub(crate) flat: String,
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

/// What one kind of call of a script came to, in microseconds.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Spent {
    /// What OpenCascade's own class or function is called.
    pub name: String,
    pub asked: u64,
    /// How often its answer was not known from before.
    pub made: u64,
    pub took: u64,
    pub longest: u64,
}

/// One project's scripts and what they left behind.
pub struct Engine(pub(crate) ffi::Engine);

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

    /// What the calls of scripts took since this was asked last.
    pub fn spent(&self) -> Result<Vec<Spent>, Error> {
        let read = |line: &str| {
            let (name, numbers) = line.split_once('\t')?;
            let mut numbers = numbers.split('\t').map(|number| number.parse().ok());
            Some(Spent { name: name.to_owned(), asked: numbers.next()??, made: numbers.next()??, took: numbers.next()??, longest: numbers.next()?? })
        };
        Ok(self.0.spent()?.lines().filter_map(read).collect())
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
