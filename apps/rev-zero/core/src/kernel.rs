//! The contract every modelling kernel meets, and the only thing the engine knows about one.
//!
//! A kernel *plans*: it runs the model's program and answers with placed parts, each with a
//! [`Recipe`] for its shape. No geometry is made yet. The engine looks every recipe's
//! [`ShapeKey`] up and builds only the shapes it does not have. That keeps reuse, storage,
//! ordering and memory in one place, whatever language the model is written in.
//!
//! Plans compose. One plan may hold recipes from several kernels, which is how an assembly
//! mixes them. Every kernel answers in millimetres with Z up.

use std::collections::HashMap;
use std::fmt;
use std::hash::Hasher;
use std::sync::Arc;
use std::sync::atomic::AtomicU32;
use std::time::{Duration, Instant};

use manifold_rust::cancel::CancelToken;
use openrscad_geom::Mesh;
use sha2::{Digest, Sha256};

use crate::bulk::Bulk;
use crate::claims::exactly::{self, Skin};
use crate::claims::{CheckedClaim, Claim, ClaimAnswer, Slider};
use crate::engine::{EngineError, ExportFormat, Finish, GivenMass, Handle, Picture};
use crate::contact::Looked;
use crate::inspect::{Depth, MAXIMUM_TRIANGLES, Measured};
use crate::materials::MadeOf;
use crate::posing::Linkage;
use crate::protocol::PartWay;
use crate::matrix::Matrix;
use crate::mesh::{CREASE_COSINE, PartMesh};
use crate::parts::DisplayMode;
use crate::reads::{Files, Planner, Recorder};
use crate::second::SecondOpinion;
use crate::source::{Parameter, ParameterOverride};
use crate::values::{ModelFacts, RuleNow};
use crate::warehouse::datasheet::Used;

/// Names one shape for good: the same on every launch and every device.
///
/// It covers the kernel, its version and everything that decides the geometry. It leaves out
/// where the part sits and its colour, so moving or repeating a part never builds it again.
#[derive(Clone, Copy, PartialEq, Eq, Hash, PartialOrd, Ord)]
pub struct ShapeKey(pub [u8; 16]);

impl ShapeKey {
    /// The key a host uses for one mesh of the shape while the app runs.
    pub fn mesh_key(self, region: usize) -> u64 {
        let [a, b, c, d, e, f, g, h, ..] = self.0;
        let first = u64::from_le_bytes([a, b, c, d, e, f, g, h]);
        first.wrapping_add((region as u64).wrapping_mul(0x9E37_79B9_7F4A_7C15))
    }
}

impl fmt::Debug for ShapeKey {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        self.0.iter().try_for_each(|byte| write!(f, "{byte:02x}"))
    }
}

/// Builds a [`ShapeKey`]. It is a `Hasher` so a kernel can feed it with `#[derive(Hash)]` types,
/// but the answer is [`KeyHasher::key`]: a 64-bit `finish` is too short to name a shape for good.
pub(crate) struct KeyHasher(Sha256);

impl KeyHasher {
    pub fn new(kernel: Identity) -> Self {
        let mut hasher = Self(Sha256::new());
        for text in [kernel.id, kernel.version, BUILD] {
            hasher.write_usize(text.len());
            hasher.write(text.as_bytes());
        }
        hasher
    }

    pub fn key(self) -> ShapeKey {
        let digest: [u8; 32] = self.0.finalize().into();
        ShapeKey(std::array::from_fn(|i| digest[i]))
    }
}

impl Hasher for KeyHasher {
    fn write(&mut self, bytes: &[u8]) {
        self.0.update(bytes);
    }

    // Integers are written in one byte order and one width, so every device agrees.
    fn write_u16(&mut self, i: u16) {
        self.write(&i.to_le_bytes());
    }
    fn write_u32(&mut self, i: u32) {
        self.write(&i.to_le_bytes());
    }
    fn write_u64(&mut self, i: u64) {
        self.write(&i.to_le_bytes());
    }
    fn write_usize(&mut self, i: usize) {
        self.write_u64(i as u64);
    }
    fn write_isize(&mut self, i: isize) {
        self.write_u64(i as u64);
    }

    fn finish(&self) -> u64 {
        let digest: [u8; 32] = self.0.clone().finalize().into();
        let [a, b, c, d, e, f, g, h, ..] = digest;
        u64::from_le_bytes([a, b, c, d, e, f, g, h])
    }
}

/// Changes with the core's own code and with any dependency of it, so geometry kept from an older
/// app is never mistaken for what this one would build. Nobody has to remember to raise it.
pub(crate) const BUILD: &str = env!("REV_ZERO_BUILD");

#[derive(Clone, Copy, Debug)]
pub(crate) struct Identity {
    pub id: &'static str,
    /// Anything that changes geometry and is not a dependency of the core.
    pub version: &'static str,
}

/// How often a kernel was begun again because a call in it did not end. The shapes in the plans from before are of no more use.
pub(crate) static LEFT: AtomicU32 = AtomicU32::new(0);

/// Says that nobody wants the answer any more. A kernel looks between steps and returns
/// [`EngineError::Cancelled`].
#[derive(Clone, Debug, Default)]
pub(crate) struct Stop {
    token: CancelToken,
    until: Option<Instant>,
}

impl Stop {
    pub fn now(&self) {
        self.token.cancel();
    }

    /// For a kernel whose booleans can stop part-way.
    pub fn token(&self) -> CancelToken {
        self.token.clone()
    }

    /// The same, and nobody wants the answer after this long either.
    pub fn within(&self, time: Duration) -> Self {
        Self { token: self.token.clone(), until: Instant::now().checked_add(time) }
    }

    pub fn check(&self) -> Result<(), EngineError> {
        if self.token.is_cancelled() || self.until.is_some_and(|until| Instant::now() >= until) { Err(EngineError::Cancelled) } else { Ok(()) }
    }
}

/// A model: the file it starts in, what it may read, and the values set by hand.
pub(crate) struct Input<'a> {
    pub path: &'a str,
    /// Writes down what is read, which decides when the plan can be used again. Read files
    /// through this and nothing else.
    pub files: &'a Recorder,
    pub overrides: &'a [ParameterOverride],
    /// Plans other files, so a model can be made of models.
    pub planner: &'a Planner,
}

impl Input<'_> {
    /// The text of the file the model starts in.
    pub fn text(&self) -> Result<String, EngineError> {
        let missing = || EngineError::Geometry { reason: format!("There is no file “{}”", self.path) };
        let bytes = self.files.read(self.path).ok_or_else(missing)?;
        std::str::from_utf8(&bytes)
            .map(str::to_owned)
            .map_err(|_| EngineError::Geometry { reason: format!("“{}” is not text", self.path) })
    }
}

pub(crate) trait Kernel: Send + Sync {
    fn identity(&self) -> Identity;

    /// The file endings it reads, without the dot.
    fn extensions(&self) -> &'static [&'static str];

    /// The values a person or an assembly may set, in order. Must not run the program.
    fn parameters(&self, text: &str) -> Vec<Parameter>;

    /// What a person can change in the model. For most languages, the values its text declares.
    fn controls(&self, input: &Input<'_>) -> Result<Vec<Parameter>, EngineError> {
        Ok(self.parameters(&input.text()?))
    }

    /// What the text says of itself besides its values, for those in force. Must not run the program.
    fn facts(&self, _input: &Input<'_>) -> Result<ModelFacts, EngineError> {
        Ok(ModelFacts::default())
    }

    /// The rules in the text, for the values in force and before anything is built. One that goes by what the finished model
    /// measures is not among them.
    fn rules(&self, input: &Input<'_>) -> Result<Vec<RuleNow>, EngineError> {
        Ok(self.facts(input)?.rules)
    }

    /// Run the program and say what the model is made of. Must stop by itself: a generated
    /// program can loop forever.
    fn plan(&self, input: &Input<'_>, stop: &Stop) -> Result<Plan, EngineError>;

    /// The whole model as one file, fused into one body.
    fn export(&self, input: &Input<'_>, format: ExportFormat, stop: &Stop) -> Result<Vec<u8>, EngineError>;

    /// The model as [`Kernel::export`] would write it, with the parts it came from.
    fn measure(&self, input: &Input<'_>, depth: Depth<'_>, stop: &Stop) -> Result<Measured, EngineError>;

    /// Runs the text at `input.path` as a question about the model at `about`, and gives what it answers, a line for each
    /// thing. No shape comes of it, and nothing is kept.
    fn ask(&self, _input: &Input<'_>, _about: &str, _stop: &Stop) -> Result<Vec<String>, EngineError> {
        Err(EngineError::Geometry { reason: "A model in this language cannot be asked. Ask about one of its parts".to_owned() })
    }

    /// Hands over the triangles of the exact shape, each with how far that shape is from it, finer each time until `look` has seen
    /// enough. Answers why nothing is known when there is no such shape or no such number.
    ///
    /// Every kernel says it itself: one that passes models on to others would else answer for them that there is none.
    fn exact(&self, input: &Input<'_>, look: &mut dyn FnMut(&Skin) -> bool, stop: &Stop) -> Result<ExactShape, EngineError>;

    /// Prove or refuse claims about the model. One that is a formula is checked for every position of `sliders`, looking at no
    /// more than `most` pieces of space for each claim.
    fn check(
        &self,
        input: &Input<'_>,
        claims: &[Claim],
        sliders: &[Slider],
        _most: usize,
        stop: &Stop,
    ) -> Result<Vec<CheckedClaim>, EngineError> {
        // A model that is triangles is checked as it stands.
        let measured = self.measure(input, Depth::Claims, stop)?;
        let numbers = numbers_of(claims, input, &self.controls(input)?);
        let number = |text: &str| numbers.get(text).copied().flatten();
        let mut checked = crate::claims::check_solid(&measured, claims, number, stop);
        if sliders.is_empty() && exactly::is_wanted(&checked) {
            // Its parts are joined once more, which takes minutes for the largest.
            let is_small = measured.claimed.as_ref().is_some_and(|whole| whole.mesh.tris.len() <= MAXIMUM_TRIANGLES / 2);
            let seen = if is_small { self.exact(input, &mut |skin| exactly::look(&mut checked, skin, number, stop), stop) } else { Ok(ExactShape::Unknown("it has too much detail")) };
            match seen {
                Ok(ExactShape::None) => {}
                Ok(ExactShape::Seen) => exactly::unknown(&mut checked, "its triangles are too coarse to tell"),
                Ok(ExactShape::Unknown(reason)) => exactly::unknown(&mut checked, reason),
                Err(_) => exactly::unknown(&mut checked, "it could not be looked at"),
            }
        }
        // One position was looked at. A fault in it is a fault, but it says nothing good about the others.
        for one in checked.iter_mut().filter(|one| !sliders.is_empty() && one.answer == ClaimAnswer::Kept) {
            let reason = "It holds as the sliders stand, and the other positions cannot be looked at in a model of this kind";
            one.answer = ClaimAnswer::Open { reason: reason.to_owned() };
        }
        Ok(checked)
    }

    /// The volumes of the parts, by this kernel and by another one that builds the same model.
    fn second_opinion(&self, _input: &Input<'_>, _stop: &Stop) -> Result<SecondOpinion, EngineError> {
        Err(EngineError::Geometry { reason: "Only a model of exact shapes in one script can be built by a second kernel".to_owned() })
    }

    /// For each claim a name for all that [`Kernel::check`] would read of the model for it.
    fn name_claims(&self, input: &Input<'_>, claims: &[Claim], sliders: &[Slider], stop: &Stop) -> Result<Vec<ShapeKey>, EngineError> {
        let measured = self.measure(input, Depth::Claims, stop)?;
        let numbers = numbers_of(claims, input, &self.controls(input)?);
        let names = crate::claims::name_solid(&measured, claims, |text| numbers.get(text).copied().flatten(), stop);
        // Asked for every position, the same finding is another answer.
        Ok(names.into_iter().map(|name| crate::claims::named(&(name, sliders.is_empty()))).collect())
    }

    // What a kernel keeps between builds to speed up the next one is its own affair, within
    // the budget it is given.
    fn trim(&self, bytes: usize);
    fn clear(&self);
}

/// What the numbers in some claims come to, by how they are written.
fn numbers_of(claims: &[Claim], input: &Input<'_>, controls: &[Parameter]) -> HashMap<String, Option<f64>> {
    let texts: Vec<String> = claims.iter().flat_map(|claim| claim.region.numbers()).collect();
    let numbers = crate::field::numbers(input, controls, &texts);
    texts.into_iter().zip(numbers).collect()
}

/// What came of looking at the exact shape of a model.
pub(crate) enum ExactShape {
    /// The model has no other shape than its triangles.
    None,
    Seen,
    Unknown(&'static str),
}

/// What a model is made of, before any geometry.
#[derive(Default)]
pub(crate) struct Plan {
    pub parts: Vec<Part>,
    /// What the model calls its only part, which has no name because there is no other to tell it from.
    pub title: String,
    /// Where the file puts its own root. The parts and handles have it in them.
    pub root: Option<Matrix>,
    pub handles: Vec<Handle>,
    /// What the joints do with any other values. `None` where no hand can work one.
    pub linkage: Option<Arc<Linkage>>,
    pub pictures: Vec<Picture>,
    pub warnings: Vec<String>,
    /// Parts that could not be planned and are missing from the model.
    pub errors: Vec<String>,
    /// Parts whose own file came out empty with a warning, each with the first of them. Nothing else of the plan knows of them.
    pub hollow: Vec<String>,
    pub echoes: Vec<String>,
    /// Every use of a part from the warehouse, also of those that are not built (D731). `used_at` finds the one of a part.
    pub used: Vec<Arc<Used>>,
    /// Its circuits, each as a text: a board as Circuit JSON, and what an assembly wires together as USD (`electronics/open.rs`).
    pub circuits: Vec<String>,
}

/// One placed part. A kernel keeps the place out of the recipe wherever it can: all copies of a shape then have one key, and
/// its triangles are made once.
#[derive(Clone)]
pub(crate) struct Part {
    /// Where it is in an assembly, such as `/HeatExchanger/Core`.
    pub name: Option<Arc<str>>,
    /// What its own file calls it, where an assembly takes all of that file as one part.
    pub within: Option<Arc<str>>,
    pub recipe: Arc<dyn Recipe>,
    pub transform: Matrix,
    pub color: Option<[f32; 4]>,
    pub finish: Finish,
    pub mode: DisplayMode,
    /// `None` when nobody said.
    pub made_of: Option<MadeOf>,
    /// How the model says it is made. `None` when it does not.
    pub made: Option<PartWay>,
    /// The mass that the file gives for it, alone or with others.
    pub given: Option<GivenMass>,
    /// Byte range, in the entry file, of the outermost statement that made the part.
    pub span: Option<(u32, u32)>,
}

/// A shape that can be built, and named without building it.
pub(crate) trait Recipe: Send + Sync {
    fn key(&self) -> ShapeKey;
    fn build(&self, stop: &Stop) -> Result<Shape, EngineError>;

    /// The two sides of the sheet it is cut from and how thick that is, in mm, before the part is placed. `None` when it
    /// is no sheet metal or cannot be laid flat. Takes a run of the model the first time. Where a part has several
    /// recipes, only the first knows.
    fn sheet(&self, _stop: &Stop) -> Result<Option<[f64; 3]>, EngineError> {
        Ok(None)
    }

    /// The shape for a check, when the triangles of [`Recipe::build`] are not what it is measured by.
    fn looked(&self) -> Option<Arc<dyn Looked>> {
        None
    }
}

#[derive(Default)]
pub struct Shape {
    /// One for each colour. Most shapes have exactly one.
    pub regions: Vec<Region>,
    pub warnings: Vec<String>,
    /// Steps that failed and were replaced by something simpler. The shape is wrong somewhere.
    pub errors: Vec<String>,
}

/// The answer of a kernel that has only triangles to whoever asks for a STEP file.
pub(crate) fn no_exact_surfaces() -> EngineError {
    EngineError::Geometry { reason: "Only a model made of exact shapes can be shared as STEP".to_owned() }
}

/// The same for whoever asks for the flat pattern of sheet metal.
pub(crate) fn no_flat_pattern() -> EngineError {
    EngineError::Geometry { reason: "Only a single model of sheet metal has a flat pattern".to_owned() }
}

pub struct Region {
    pub mesh: PartMesh,
    pub color: Option<[f32; 4]>,
    pub mode: DisplayMode,
    /// The corners of the region's box.
    pub corners: Vec<[f64; 3]>,
    /// What the parts list knows it by.
    pub(crate) bulk: Option<Bulk>,
}

/// The eight corners of a box.
pub(crate) fn corners(lo: [f64; 3], hi: [f64; 3]) -> Vec<[f64; 3]> {
    (0..8).map(|i| std::array::from_fn(|axis| if i >> axis & 1 == 0 { lo[axis] } else { hi[axis] })).collect()
}

impl Region {
    /// `None` when there is nothing in the mesh.
    pub fn new(mesh: &Mesh, color: Option<[f32; 4]>, mode: DisplayMode) -> Option<Self> {
        Self::creased(mesh, color, mode, CREASE_COSINE)
    }

    /// With another angle than the usual between faces that shade as one.
    pub fn creased(mesh: &Mesh, color: Option<[f32; 4]>, mode: DisplayMode, crease_cosine: f64) -> Option<Self> {
        let (lo, hi) = mesh.bbox()?;
        Some(Self { mesh: PartMesh::new(mesh, crease_cosine), color, mode, corners: corners(lo, hi), bulk: Bulk::of(mesh) })
    }
}
