//! What each item of a scene shows, worked out again only where something it rests on has changed.
//!
//! Work on an item comes in two parts. A *look* runs what has to run of the item's model and names the shape of each part
//! of it, without geometry. A *build* makes the shapes of that look that nobody has. What each came to is kept as a fact,
//! in memory and on disk, and a fact is used whenever all that it was told is still so.
//!
//! What runs and what goes is decided by [`crate::protocol::scene::look`], [`shape_of`] and the `evict` functions. This
//! file runs the kernels for them and moves bytes. It does one look or build at a time; [`SceneEngine::check`] may be
//! asked meanwhile. What a look or a build made is in the store once its owner says so, with [`SceneEngine::keep_look`]
//! and [`SceneEngine::keep_build`], so nothing appears there in the middle of one.

use std::collections::{HashMap, HashSet};
use std::hash::{Hash as _, Hasher as _};
use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Arc, Mutex, MutexGuard, PoisonError};
use std::time::{Duration, UNIX_EPOCH};

use sha2::{Digest as _, Sha256};

use crate::claims::{self, CheckedClaim, Claim};
use crate::codec::{Reader, Writer};
use crate::engine::{
    EngineError, ExportFormat, Finish as PartFinish, GivenMass, Handle, MAXIMUM_PARTS, Picture as PartPicture, kept_in, on_deep_stack,
    planner,
};
use crate::inspect::{self, Depth, Expectation, Inspection};
use crate::kernel::{Identity, Input, KeyHasher, Plan, Shape as BuiltShape, ShapeKey, Stop};
use crate::matrix::Matrix;
use crate::parts::DisplayMode;
use crate::protocol::scene::*;
use crate::protocol::{Design, PartValue, PartWay, storage_budget};
use crate::ways::Ways;
use crate::reads::{Digest, Files, Planner, Recorder, surface};
use crate::scene_draw::picture_path;
use crate::saved::{
    color_in, finish_in, finish_out, given_in, given_out, handle_in, handle_out, made_in, made_out, mode_in, mode_out, picture_in, picture_out,
};
use crate::posing::Linkage;
use crate::source::{Parameter, ParameterOverride};
use crate::values::ModelFacts;
use crate::store::{Kind, Store};
use crate::second::SecondOpinion;
use crate::warehouse::datasheet::{Card, Fault, Held, Supply, Trouble as OfPart, Used};
use crate::weigh::{self, Weighing};
use crate::bom;
use crate::listing::LOCK;
use crate::scene_draw;
use crate::usd::{Exported, ItemPrims, Material, Pictured, live, package_scene, prims};

/// Facts that are kept about one key. Undo of a change to a file that many read finds the older one.
/// How long an answer about a model may take. Whoever asked was told by then that it is late.
const PATIENCE: Duration = Duration::from_secs(600);
const FACTS_FOR_A_KEY: usize = 8;

/// What a surface reads: the registers of one version, with what is under the person's hand over them. It stays as it is
/// for as long as a look or a build holds it.
pub trait Reading: Send + Sync {
    fn value(&self, register: &Register) -> Option<Value>;
    fn content(&self, address: Address) -> Option<Arc<[u8]>>;
}

/// The files of a version, for a kernel.
struct VersionFiles {
    reading: Arc<dyn Reading>,
    /// Whether the version names a content that could not be read. That says something about the disk, not the scene.
    lost: AtomicBool,
}

impl VersionFiles {
    fn address(&self, path: &str) -> Option<Address> {
        match self.reading.value(&Register::File(path.to_owned())) {
            Some(Value::Content(address)) => Some(address),
            _ => None,
        }
    }
}

impl Files for VersionFiles {
    fn read(&self, path: &str) -> Option<Arc<[u8]>> {
        let Some(address) = self.address(path) else { return surface(path).map(Arc::from) };
        let bytes = self.reading.content(address);
        if bytes.is_none() {
            self.lost.store(true, Ordering::Relaxed);
        }
        bytes
    }

    fn digest(&self, path: &str) -> Option<Digest> {
        let Some(Address(front, back)) = self.address(path) else {
            return surface(path).map(|bytes| Sha256::digest(bytes).into());
        };
        let mut digest = [0; 32];
        digest[..16].copy_from_slice(&front.to_be_bytes());
        digest[16..].copy_from_slice(&back.to_be_bytes());
        Some(digest)
    }

    fn is_whole(&self) -> bool {
        !self.lost.load(Ordering::Relaxed)
    }
}

/// A part of what an item shows, where the item stands at the origin.
#[derive(Clone, Debug, PartialEq)]
pub struct ModelPart {
    pub shape: ShapeKey,
    pub place: Matrix,
    pub color: Option<[f32; 4]>,
    pub finish: PartFinish,
    pub mode: DisplayMode,
    /// What it is made of, as an id of the materials table.
    pub material: Option<&'static str>,
    /// How the model says it is made.
    pub made: Option<PartWay>,
    /// The mass that the file gives for it, alone or with others.
    pub given: Option<GivenMass>,
    /// Where it is in an assembly.
    pub name: Option<Arc<str>>,
    /// What its own file calls it, where the assembly takes all of that file as one part.
    pub within: Option<Arc<str>>,
    /// The bytes of the statement that made it, in the model's own file.
    pub span: Option<(u32, u32)>,
}

/// What came of running a model.
#[derive(Clone, Debug, Default, PartialEq)]
pub struct Model {
    pub parts: Vec<ModelPart>,
    /// Where the item stands while nobody has placed it.
    pub root: Option<Matrix>,
    pub handles: Vec<Handle>,
    /// What the joints do with any other values. `None` where no hand can work one.
    pub(crate) linkage: Option<Arc<Linkage>>,
    pub pictures: Vec<PartPicture>,
    pub warnings: Vec<String>,
    /// The parts that could not be worked out and are missing.
    pub errors: Vec<String>,
    pub echoes: Vec<String>,
    /// Every use of a part from the warehouse, as in the plan.
    pub used: Vec<Arc<Used>>,
    /// Its circuits, each as a text: a board as Circuit JSON, and what an assembly wires together as USD (`electronics/open.rs`).
    pub circuits: Vec<String>,
}

impl Model {
    /// Whether two show the same: the same parts, each in the same place and with the same looks, and the same circuits. The statements that
    /// made them, and all that stands beside the list, may differ.
    pub fn same_shape(&self, other: &Model) -> bool {
        let bare = |part: &ModelPart| ModelPart { span: None, ..part.clone() };
        self.circuits == other.circuits
            && self.parts.len() == other.parts.len()
            && self.parts.iter().zip(&other.parts).all(|(ours, theirs)| bare(ours) == bare(theirs))
    }

    /// The shapes that it names, each once.
    pub fn shapes(&self) -> Vec<ShapeKey> {
        let mut seen = HashSet::new();
        self.parts.iter().map(|part| part.shape).filter(|shape| seen.insert(*shape)).collect()
    }

    fn of(plan: &Plan) -> Result<Model, String> {
        if plan.parts.len() > MAXIMUM_PARTS {
            return Err(format!("The model has {} separate parts; the limit is {MAXIMUM_PARTS}", plan.parts.len()));
        }
        // A root that flattens space has no way back. Then the parts keep it in them.
        let placed = plan.root.and_then(|root| Some((root, root.inverse()?)));
        let back = placed.map_or(Matrix::IDENTITY, |(_, back)| back);
        let listed = plan.parts.iter().map(|part| ModelPart {
            shape: part.recipe.key(),
            place: if placed.is_some() { back.then_inside(&part.transform) } else { part.transform },
            color: part.color,
            finish: part.finish,
            mode: part.mode,
            material: part.made_of.as_ref().and_then(|made_of| made_of.id),
            made: part.made,
            given: part.given.clone(),
            name: part.name.clone(),
            within: part.within.clone(),
            span: part.span,
        });
        Ok(Model {
            parts: listed.collect(),
            root: placed.map(|(root, _)| root),
            handles: plan.handles.iter().map(|handle| moved(handle, &back)).collect(),
            linkage: plan.linkage.as_ref().map(|linkage| Arc::new(linkage.moved(&back))),
            pictures: plan.pictures.clone(),
            warnings: plan.warnings.clone(),
            errors: plan.errors.clone(),
            echoes: plan.echoes.clone(),
            used: plan.used.clone(),
            circuits: plan.circuits.clone(),
        })
    }

    fn encode(&self, w: &mut Writer) {
        w.list(&self.parts, |w, part| {
            w.0.extend_from_slice(&part.shape.0);
            matrix_out(w, &part.place);
            w.option(&part.color, |w, color| color.iter().for_each(|value| w.f32(*value)));
            finish_out(w, &part.finish);
            mode_out(w, part.mode);
            w.option(&part.material, |w, id| w.bytes(id.as_bytes()));
            made_out(w, part.made);
            given_out(w, part.given.as_ref());
            w.option(&part.name, |w, name| w.bytes(name.as_bytes()));
            w.option(&part.within, |w, name| w.bytes(name.as_bytes()));
            w.option(&part.span, |w, (start, end)| {
                w.u32(*start);
                w.u32(*end);
            });
        });
        w.option(&self.root, matrix_out);
        w.list(&self.handles, handle_out);
        w.option(&self.linkage, |w, linkage| linkage.encode(w));
        w.list(&self.pictures, picture_out);
        w.texts(&self.warnings);
        w.texts(&self.errors);
        w.texts(&self.echoes);
        w.list(&self.used, |w, used| used_out(w, used));
        w.texts(&self.circuits);
    }

    fn decode(r: &mut Reader<'_>) -> Option<Model> {
        Some(Model {
            parts: r.list(128, |r| {
                Some(ModelPart {
                    shape: ShapeKey(r.array()?),
                    place: matrix_in(r)?,
                    color: r.option(color_in)?,
                    finish: finish_in(r)?,
                    mode: mode_in(r)?,
                    material: r.option(Reader::text)?.and_then(|id| crate::materials::known_id(&id)),
                    made: made_in(r)?,
                    given: given_in(r)?,
                    name: r.option(Reader::text)?.map(Arc::from),
                    within: r.option(Reader::text)?.map(Arc::from),
                    span: r.option(|r| Some((r.u32()?, r.u32()?)))?,
                })
            })?,
            root: r.option(matrix_in)?,
            handles: r.list(80, handle_in)?,
            linkage: r.option(Linkage::decode)?.map(Arc::new),
            pictures: r.list(9, picture_in)?,
            warnings: r.texts()?,
            errors: r.texts()?,
            echoes: r.texts()?,
            used: r.list(119, |r| used_in(r).map(Arc::new))?,
            circuits: r.texts()?,
        })
    }
}

fn value_out(w: &mut Writer, value: &PartValue<String>) {
    match value {
        PartValue::Nothing => w.u8(0),
        PartValue::Number(ticks) => {
            w.u8(1);
            w.u64(ticks.cast_unsigned());
        }
        PartValue::Flag(flag) => w.u8(2 + u8::from(*flag)),
        PartValue::Text(text) => {
            w.u8(4);
            w.bytes(text.as_bytes());
        }
    }
}

fn value_in(r: &mut Reader<'_>) -> Option<PartValue<String>> {
    Some(match r.u8()? {
        0 => PartValue::Nothing,
        1 => PartValue::Number(r.u64()?.cast_signed()),
        flag @ (2 | 3) => PartValue::Flag(flag == 3),
        4 => PartValue::Text(r.text()?),
        _ => return None,
    })
}

fn values_out(w: &mut Writer, values: &[(String, PartValue<String>)]) {
    w.list(values, |w, (name, value)| {
        w.bytes(name.as_bytes());
        value_out(w, value);
    });
}

fn values_in(r: &mut Reader<'_>) -> Option<Vec<(String, PartValue<String>)>> {
    r.list(9, |r| Some((r.text()?, value_in(r)?)))
}

fn word_out(w: &mut Writer, word: &Option<String>) {
    w.option(word, |w, word| w.bytes(word.as_bytes()));
}

fn used_out(w: &mut Writer, used: &Used) {
    let Used { name, part, supply, chosen, resolved, faults, mass, made, card } = used;
    [name, part, made].into_iter().for_each(|text| w.bytes(text.as_bytes()));
    values_out(w, &supply.picks);
    values_out(w, &supply.values);
    pairs_out(w, &supply.follows);
    word_out(w, &supply.made);
    pairs_out(w, &supply.lines);
    values_out(w, chosen);
    w.list(resolved, |w, held| {
        w.bytes(held.name.as_bytes());
        value_out(w, &held.value);
        word_out(w, &held.unit);
    });
    w.list(faults, |w, fault| [fault.kind.word(), &fault.about, &fault.told, &fault.said].into_iter().for_each(|text| w.bytes(text.as_bytes())));
    w.option(mass, |w, mass| w.f64(*mass));
    [&card.name, &card.category].into_iter().for_each(|text| w.bytes(text.as_bytes()));
    w.texts(&card.standard);
    [&card.designation, &card.maker, &card.mpn, &card.licence, &card.author].into_iter().for_each(|word| word_out(w, word));
    pairs_out(w, &card.lines);
}

fn used_in(r: &mut Reader<'_>) -> Option<Used> {
    let (name, part, made) = (r.text()?, r.text()?, r.text()?);
    let supply = Supply { picks: values_in(r)?, values: values_in(r)?, follows: pairs_in(r)?, made: r.option(Reader::text)?, lines: pairs_in(r)? };
    let chosen = values_in(r)?;
    let resolved = r.list(10, |r| Some(Held { name: r.text()?, value: value_in(r)?, unit: r.option(Reader::text)? }))?;
    let faults = r.list(32, |r| Some(Fault { kind: OfPart::named(&r.text()?)?, about: r.text()?, told: r.text()?, said: r.text()? }))?;
    let mass = r.option(Reader::f64)?;
    let card = Card {
        name: r.text()?,
        category: r.text()?,
        standard: r.texts()?,
        designation: r.option(Reader::text)?,
        maker: r.option(Reader::text)?,
        mpn: r.option(Reader::text)?,
        licence: r.option(Reader::text)?,
        author: r.option(Reader::text)?,
        lines: pairs_in(r)?,
    };
    Some(Used { name, part, supply, chosen, resolved, faults, mass, made, card })
}

pub(crate) fn matrix_out(w: &mut Writer, matrix: &Matrix) {
    matrix.0[..3].iter().flatten().for_each(|value| w.f64(*value));
}

pub(crate) fn matrix_in(r: &mut Reader<'_>) -> Option<Matrix> {
    let mut matrix = Matrix::IDENTITY;
    for value in matrix.0[..3].iter_mut().flatten() {
        *value = r.f64()?;
    }
    Some(matrix)
}

/// A handle in another space.
pub(crate) fn moved(handle: &Handle, into: &Matrix) -> Handle {
    let point = |values: &[f64]| into.apply(std::array::from_fn(|i| values.get(i).copied().unwrap_or(0.0)));
    let (origin, pivot, tip) = (point(&[]), point(&handle.pivot), point(&handle.axis));
    let axis: [f64; 3] = std::array::from_fn(|i| tip[i] - origin[i]);
    let length = axis.iter().map(|value| value * value).sum::<f64>().sqrt();
    if length == 0.0 {
        return Handle { pivot: pivot.to_vec(), ..handle.clone() };
    }
    Handle {
        pivot: pivot.to_vec(),
        axis: axis.iter().map(|value| value / length).collect(),
        ratio: if handle.turns { handle.ratio } else { handle.ratio * length },
        ..handle.clone()
    }
}

/// What one look at an item answered.
#[derive(Clone, Debug, PartialEq)]
pub struct ItemLook {
    /// The model file that the item shows.
    pub file: String,
    /// The values that were set for it, in the order of its controls.
    pub values: Vec<ParameterOverride>,
    /// Or why it has no shape.
    pub model: Result<Arc<Model>, String>,
}

impl ItemLook {
    /// The shapes that it names, each once.
    pub fn shapes(&self) -> Vec<ShapeKey> {
        self.model.as_ref().map(|model| model.shapes()).unwrap_or_default()
    }
}

#[derive(Clone, Debug, PartialEq, Eq)]
enum Key {
    Register(Register),
    /// Which controls a file offers. Their ends and choices are read when somebody asks for them.
    Offer(String, Vec<(String, String)>),
    /// What a model comes to with these values.
    Run(String, Vec<(String, String)>),
    Item(Item),
}

#[derive(Debug)]
enum Body {
    Register(Option<Value>),
    Offer(Result<Vec<(String, bool)>, String>),
    Run(Result<Arc<Model>, String>),
    Item(ItemLook),
}

/// The answer to a key. Two are the same when their names are.
#[derive(Clone, Debug)]
struct Told {
    name: Digest,
    /// `None` in what a fact was told, which is only compared.
    body: Option<Arc<Body>>,
}

impl PartialEq for Told {
    fn eq(&self, other: &Self) -> bool {
        self.name == other.name
    }
}

type KeptFact = Fact<Key, Told>;

fn written(w: &mut Writer, thing: &impl Bytes) {
    thing.write(&mut |byte| w.u8(byte));
}

/// A thing of the scene, which reads one byte after the other.
fn thing<T: Bytes>(r: &mut Reader<'_>) -> Option<T> {
    let mut rest = r.0.iter().copied();
    let thing = T::read(&mut rest)?;
    r.0 = &r.0[r.0.len() - rest.len()..];
    Some(thing)
}

fn result_out<T>(w: &mut Writer, result: &Result<T, String>, each: impl FnOnce(&mut Writer, &T)) {
    match result {
        Ok(value) => {
            w.u8(1);
            each(w, value);
        }
        Err(reason) => {
            w.u8(0);
            w.bytes(reason.as_bytes());
        }
    }
}

fn result_in<T>(r: &mut Reader<'_>, each: impl FnOnce(&mut Reader<'_>) -> Option<T>) -> Option<Result<T, String>> {
    match r.u8()? {
        1 => each(r).map(Ok),
        0 => r.text().map(Err),
        _ => None,
    }
}

fn pairs_out(w: &mut Writer, pairs: &[(String, String)]) {
    w.list(pairs, |w, (one, other)| {
        w.bytes(one.as_bytes());
        w.bytes(other.as_bytes());
    });
}

fn pairs_in(r: &mut Reader<'_>) -> Option<Vec<(String, String)>> {
    r.list(16, |r| Some((r.text()?, r.text()?)))
}

impl Key {
    fn encode(&self, w: &mut Writer) {
        match self {
            Key::Register(register) => {
                w.u8(0);
                written(w, register);
            }
            Key::Offer(file, chosen) => {
                w.u8(1);
                w.bytes(file.as_bytes());
                pairs_out(w, chosen);
            }
            Key::Run(file, values) => {
                w.u8(2);
                w.bytes(file.as_bytes());
                pairs_out(w, values);
            }
            Key::Item(item) => {
                w.u8(3);
                written(w, item);
            }
        }
    }

    fn decode(r: &mut Reader<'_>) -> Option<Key> {
        match r.u8()? {
            0 => thing(r).map(Key::Register),
            1 => Some(Key::Offer(r.text()?, pairs_in(r)?)),
            2 => Some(Key::Run(r.text()?, pairs_in(r)?)),
            3 => thing(r).map(Key::Item),
            _ => None,
        }
    }
}

impl Body {
    fn encode(&self, w: &mut Writer) {
        match self {
            Body::Register(value) => {
                w.u8(0);
                written(w, value);
            }
            Body::Offer(names) => {
                w.u8(1);
                result_out(w, names, |w, names| {
                    w.list(names, |w, (name, decides)| {
                        w.bytes(name.as_bytes());
                        w.u8(u8::from(*decides));
                    });
                });
            }
            Body::Run(model) => {
                w.u8(2);
                result_out(w, model, |w, model| model.encode(w));
            }
            Body::Item(look) => {
                w.u8(3);
                w.bytes(look.file.as_bytes());
                w.list(&look.values, |w, value| {
                    w.bytes(value.name.as_bytes());
                    w.bytes(value.literal.as_bytes());
                });
                result_out(w, &look.model, |w, model| model.encode(w));
            }
        }
    }

    fn decode(r: &mut Reader<'_>) -> Option<Body> {
        let model = |r: &mut Reader<'_>| result_in(r, |r| Model::decode(r).map(Arc::new));
        match r.u8()? {
            0 => thing(r).map(Body::Register),
            1 => result_in(r, |r| r.list(9, |r| Some((r.text()?, r.u8()? != 0)))).map(Body::Offer),
            2 => model(r).map(Body::Run),
            3 => Some(Body::Item(ItemLook {
                file: r.text()?,
                values: r.list(16, |r| Some(ParameterOverride { name: r.text()?, literal: r.text()? }))?,
                model: model(r)?,
            })),
            _ => None,
        }
    }

    fn told(self) -> Told {
        let mut w = Writer::default();
        self.encode(&mut w);
        Told { name: Sha256::digest(&w.0).into(), body: Some(Arc::new(self)) }
    }
}

fn fact_out(w: &mut Writer, fact: &KeptFact) {
    w.list(&fact.reads, |w, (key, told)| {
        key.encode(w);
        w.0.extend_from_slice(&told.name);
    });
    if let Some(body) = &fact.answer.body {
        body.encode(w);
    }
}

fn fact_in(r: &mut Reader<'_>, key: &Key) -> Option<KeptFact> {
    let reads = r.list(33, |r| Some((Key::decode(r)?, Told { name: r.array()?, body: None })))?;
    Some(Fact { key: key.clone(), reads, answer: Body::decode(r)?.told() })
}

/// Names a fact that a look rests on.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
pub struct FactName(ShapeKey, Digest);

fn fact_name(key: ShapeKey, fact: &KeptFact) -> FactName {
    let mut hasher = Sha256::new();
    for (read, told) in &fact.reads {
        let mut w = Writer::default();
        read.encode(&mut w);
        hasher.update(&w.0);
        hasher.update(told.name);
    }
    FactName(key, hasher.finalize().into())
}

struct StoredFact {
    name: FactName,
    fact: KeptFact,
    bytes: u64,
    used: u64,
}

impl StoredFact {
    fn new(key: ShapeKey, fact: KeptFact, used: u64) -> StoredFact {
        let mut w = Writer::default();
        fact_out(&mut w, &fact);
        StoredFact { name: fact_name(key, &fact), fact, bytes: w.0.len() as u64, used }
    }
}

/// The facts about one key, the newest in front.
#[derive(Default)]
struct Entry {
    facts: Vec<StoredFact>,
    used: u64,
    on_disk: bool,
}

/// What came of making one shape.
#[derive(Clone)]
pub enum Mended {
    Shape(Arc<BuiltShape>),
    /// The kernel's own answer: it cannot be made.
    Failure(Arc<str>),
}

struct Made {
    of: Mended,
    bytes: u64,
    used: u64,
    on_disk: bool,
}

#[derive(Default)]
struct Memory {
    facts: HashMap<ShapeKey, Entry>,
    meshes: HashMap<ShapeKey, Made>,
    clock: u64,
}

/// What the items on all surfaces rest on, which goes last when there is no room.
#[derive(Default)]
pub struct InUse {
    pub facts: HashSet<FactName>,
    pub shapes: HashSet<ShapeKey>,
}

/// A look, with all that it rests on.
#[derive(Clone)]
pub struct LookedAt {
    pub look: ItemLook,
    /// The registers that it read, with what they were. The item needs another look when one of them reads otherwise.
    pub under: Vec<(Register, Option<Value>)>,
    pub facts: Vec<FactName>,
    /// Something went wrong that says nothing about the scene, so the answer is not kept.
    pub passing: bool,
    /// What it worked out, for the store.
    made: Vec<(ShapeKey, KeptFact)>,
}

/// What came of a build.
#[derive(Clone, Default)]
pub struct Built {
    /// Every shape that it made, also when it could not make all of them.
    pub made: Vec<(ShapeKey, Arc<BuiltShape>)>,
    pub failed: Vec<NotMade>,
}

/// A shape that could not be made.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct NotMade {
    pub shape: ShapeKey,
    pub reason: Arc<str>,
    /// Something went wrong that says nothing about the shape, so the next build may do better.
    pub passing: bool,
}

/// Why a kernel did not answer.
enum Trouble {
    /// The model is wrong. It is as wrong the next time.
    Answer(String),
    /// It was stopped, it panicked, or memory ran short.
    Passing(String),
}

impl From<EngineError> for Trouble {
    fn from(error: EngineError) -> Self {
        match error {
            EngineError::Cancelled | EngineError::Unfinished { .. } | EngineError::Internal { .. } => Trouble::Passing(error.to_string()),
            _ => Trouble::Answer(error.to_string()),
        }
    }
}

/// The engine of one project's scene.
pub struct SceneEngine {
    planner: Planner,
    stop: Stop,
    store: Option<Store>,
    /// Which project this is. Its facts are its own, and shapes belong to all.
    project: String,
    memory: Mutex<Memory>,
    cache_bytes: u64,
    /// Kernel runs of all looks and builds.
    runs: AtomicU64,
}

impl SceneEngine {
    /// `folder` is where finished geometry is kept on disk, for every project together.
    pub fn new(cache_bytes: u64, folder: Option<PathBuf>, project: String) -> SceneEngine {
        SceneEngine {
            planner: planner(),
            stop: Stop::default(),
            store: folder.and_then(kept_in),
            project,
            memory: Mutex::default(),
            cache_bytes,
            runs: AtomicU64::new(0),
        }
    }

    fn memory(&self) -> MutexGuard<'_, Memory> {
        // Nothing in there runs a kernel, and each change to it is one insertion or one removal.
        self.memory.lock().unwrap_or_else(PoisonError::into_inner)
    }

    /// The look at an item, when the store has all of it. Runs nothing.
    pub fn check(&self, reading: &Arc<dyn Reading>, item: Item) -> Option<LookedAt> {
        let looked = check(self, &Version { engine: self, reading }, &Key::Item(item))?;
        Some(self.looked_at(looked))
    }

    /// Looks at an item, running what has to run.
    pub fn look(&self, reading: &Arc<dyn Reading>, item: Item) -> LookedAt {
        let looked = look(self, &Version { engine: self, reading }, &Key::Item(item));
        self.planner.end_build();
        let Some(looked) = looked else { unreachable!("a look that may run tasks always answers") };
        self.looked_at(looked)
    }

    fn looked_at(&self, looked: Looked<Key, Told>) -> LookedAt {
        let mut kept = HashMap::new();
        let mut made = Vec::with_capacity(looked.made.len());
        for fact in looked.made {
            let key = self.key_of(&fact.key);
            let reads = fact.reads.into_iter().map(|(key, told)| (key, Told { body: None, ..told })).collect();
            let fact = Fact { reads, ..fact };
            kept.insert(key, fact_name(key, &fact));
            made.push((key, fact));
        }
        let mut under = Vec::new();
        let mut passing = false;
        let told: Vec<(Key, Told)> =
            looked.settled.iter().map(|settled| (settled.key.clone(), settled.value.clone())).collect();
        for settled in looked.settled {
            if let (Key::Register(register), Some(Body::Register(value))) =
                (&settled.key, settled.value.body.as_deref())
            {
                under.push((register.clone(), value.clone()));
                continue;
            }
            let key = self.key_of(&settled.key);
            if settled.how == How::Ran {
                passing |= !kept.contains_key(&key);
            } else if let Some(name) = self.fact_that_holds(key, &told) {
                kept.insert(key, name);
            }
        }
        let look = match looked.value.body.as_deref() {
            Some(Body::Item(look)) => look.clone(),
            _ => ItemLook { file: String::new(), values: Vec::new(), model: Err(TOO_DEEP.to_owned()) },
        };
        LookedAt { look, under, facts: kept.into_values().collect(), passing, made }
    }

    /// Adds what a look worked out to the store.
    pub fn keep_look(&self, looked: &LookedAt) {
        for (key, fact) in &looked.made {
            self.keep_fact(*key, fact.clone());
        }
    }

    /// Adds what a build made to the store, and which shapes cannot be made.
    pub fn keep_build(&self, built: &Built) {
        for (key, made) in &built.made {
            self.keep_shape(*key, Mended::Shape(Arc::clone(made)));
        }
        for not_made in built.failed.iter().filter(|not_made| !not_made.passing) {
            self.keep_shape(not_made.shape, Mended::Failure(Arc::clone(&not_made.reason)));
        }
    }

    /// Makes the shapes of a look that are neither in the store nor `held` by the surface that asks. `reading` is what the
    /// look read. A shape that cannot be made stops none of the others.
    pub fn build(&self, reading: &Arc<dyn Reading>, look: &ItemLook, held: &dyn Fn(ShapeKey) -> bool) -> Built {
        let mut built = Built::default();
        let state = |shape: &ShapeKey| {
            if held(*shape) {
                return Mesh::Here;
            }
            match self.shape(*shape) {
                Some(Mended::Shape(_)) => Mesh::Here,
                Some(Mended::Failure(_)) => Mesh::Failed,
                None => Mesh::Missing,
            }
        };
        let Shape::Lacks(lacks) = shape_of(&look.shapes(), state) else { return built };
        let files: Arc<dyn Files> =
            Arc::new(VersionFiles { reading: Arc::clone(reading), lost: AtomicBool::new(false) });
        // The look's own run, most often still at hand.
        let plan = on_deep_stack(|| self.planner.plan(&look.file, &look.values, &files, &self.stop));
        for shape in lacks {
            let recipe = match &plan {
                Ok(planned) => planned.plan.parts.iter().map(|part| &part.recipe).find(|recipe| recipe.key() == shape),
                Err(error) => {
                    built.failed.push(passing(shape, &error.to_string()));
                    continue;
                }
            };
            let Some(recipe) = recipe else {
                built.failed.push(passing(shape, "The model came out otherwise than before"));
                continue;
            };
            match on_deep_stack(|| self.stop.check().and_then(|()| recipe.build(&self.stop))).map_err(Trouble::from) {
                Ok(made) => built.made.push((shape, Arc::new(made))),
                Err(Trouble::Answer(reason)) => {
                    built.failed.push(NotMade { passing: false, ..passing(shape, &reason) });
                }
                Err(Trouble::Passing(reason)) => built.failed.push(passing(shape, &reason)),
            }
        }
        self.planner.end_build();
        built
    }

    /// Items of a version as one file. It runs what has to run and adds no fact.
    pub fn export(
        &self,
        reading: &Arc<dyn Reading>,
        items: &[Item],
        format: ExportFormat,
        title: &str,
    ) -> Result<Vec<u8>, EngineError> {
        let done = on_deep_stack(|| {
            let mut exported = Vec::with_capacity(items.len());
            for item in items {
                exported.push(self.exported(reading, *item, title)?);
            }
            let version = Arc::new(VersionFiles { reading: Arc::clone(reading), lost: AtomicBool::new(false) });
            let files = Arc::clone(&version) as Arc<dyn Files>;
            let packed = package_scene(&self.planner, &files, &exported, format, &self.stop);
            if version.lost.load(Ordering::Relaxed) { Err(unreadable()) } else { packed }
        });
        self.planner.end_build();
        done
    }

    /// Where the parts of each item are in the live layer, or in the item's own file when there is no such layer.
    pub(crate) fn prims(&self, reading: &Arc<dyn Reading>, items: &[Item], is_alone: bool) -> HashMap<Item, ItemPrims> {
        on_deep_stack(|| {
            let files = items.iter().filter_map(|item| {
                let file = match *item {
                    Item::FIRST => Register::Start,
                    item => Register::Property { item, property: Property::Model },
                };
                let Some(Value::Text(file)) = reading.value(&file) else { return None };
                Some((*item, file))
            });
            let version = VersionFiles { reading: Arc::clone(reading), lost: AtomicBool::new(false) };
            let source = Arc::new(version) as Arc<dyn Files>;
            let prims_of = |(index, (item, file)): (usize, (Item, String))| {
                (item, prims(&self.planner, &source, index, &file, is_alone))
            };
            Ok(files.enumerate().map(prims_of).collect())
        })
        // It only names what is drawn already, so without it the parts have no such name.
        .unwrap_or_default()
    }

    /// The files of the live layer, by their paths in the project. It runs no model, only reads what the scene says.
    pub fn live(
        &self,
        reading: &Arc<dyn Reading>,
        items: Vec<(Item, Vec<ParameterOverride>)>,
        title: &str,
    ) -> Result<std::collections::BTreeMap<String, Arc<[u8]>>, EngineError> {
        on_deep_stack(|| {
            let said = items.into_iter().filter_map(|(item, values)| {
                let file = match item {
                    Item::FIRST => Register::Start,
                    item => Register::Property { item, property: Property::Model },
                };
                let Some(Value::Text(file)) = reading.value(&file) else { return None };
                Some(self.said_of(reading, item, title, file, values))
            });
            let said = said.collect::<Result<Vec<Exported>, EngineError>>()?;
            let version = Arc::new(VersionFiles { reading: Arc::clone(reading), lost: AtomicBool::new(false) });
            let files = Arc::clone(&version) as Arc<dyn Files>;
            let layer = live(&self.planner, &files, &said);
            if version.lost.load(Ordering::Relaxed) { Err(unreadable()) } else { layer }
        })
    }

    fn exported(&self, reading: &Arc<dyn Reading>, item: Item, title: &str) -> Result<Exported, EngineError> {
        let looked = look(self, &Version { engine: self, reading }, &Key::Item(item));
        let Some(Body::Item(look)) = looked.as_ref().and_then(|looked| looked.value.body.as_deref()) else {
            return Err(EngineError::Internal { reason: TOO_DEEP.to_owned() });
        };
        let said = self.said_of(reading, item, title, look.file.clone(), look.values.clone())?;
        if let Err(reason) = &look.model {
            return Err(EngineError::Geometry { reason: format!("“{}”: {reason}", said.name) });
        }
        Ok(said)
    }

    /// What the scene says of an item that shows `file`.
    fn said_of(
        &self,
        reading: &Arc<dyn Reading>,
        item: Item,
        title: &str,
        file: String,
        values: Vec<ParameterOverride>,
    ) -> Result<Exported, EngineError> {
        let property = |property| reading.value(&Register::Property { item, property });
        let name = match property(Property::Name) {
            Some(Value::Text(name)) => name,
            _ if item == Item::FIRST && !title.is_empty() => title.to_owned(),
            _ => file.rsplit('/').next().unwrap_or_default().to_owned(),
        };
        let place = match property(Property::Place) {
            Some(Value::Place(rows)) => {
                let mut matrix = Matrix::IDENTITY;
                matrix.0[..3].iter_mut().flatten().zip(rows).for_each(|(cell, value)| *cell = value.get());
                Some(matrix)
            }
            _ => None,
        };
        let material = match property(Property::Material) {
            Some(Value::Finish(finish)) => Some(Material {
                color: finish.colour.map(Number::get),
                metalness: finish.metalness.get(),
                roughness: finish.roughness.get(),
                picture: match finish.picture {
                    Some(picture) => Some(Pictured {
                        bytes: reading.content(picture.content).ok_or_else(unreadable)?,
                        scale: picture.scale.get(),
                        turn: picture.turn.get(),
                    }),
                    None => None,
                },
            }),
            _ => None,
        };
        Ok(Exported { name, file, values, place, material })
    }

    /// What a person can change in a model file, with the ends and choices of each. Of `values` only those count that
    /// choose a variant.
    pub fn controls(
        &self,
        reading: &Arc<dyn Reading>,
        file: &str,
        values: &[ParameterOverride],
    ) -> Result<Vec<Parameter>, EngineError> {
        let mut controls = self.reads_files(reading, |files, _| {
            let input = Input { path: file, files, overrides: values, planner: &self.planner };
            self.planner.kernel(file)?.controls(&input)
        })?;
        // A kernel of one text does not know what file that is.
        for control in controls.iter_mut().filter(|control| control.read_from.is_empty()) {
            control.read_from.push(file.to_owned());
        }
        Ok(controls)
    }

    /// What a model file says of itself for `values`: amounts it works out, rules, and how far these let each value go.
    pub fn facts(&self, reading: &Arc<dyn Reading>, file: &str, values: &[ParameterOverride]) -> Result<ModelFacts, EngineError> {
        self.reads_files(reading, |files, _| {
            let input = Input { path: file, files, overrides: values, planner: &self.planner };
            self.planner.kernel(file)?.facts(&input)
        })
    }

    /// Measures an item's model as it would be exported, and says what looks wrong with it. `joined` as in
    /// [`crate::Engine::inspect`].
    pub fn inspect(
        &self,
        reading: &Arc<dyn Reading>,
        item: Item,
        expected: Option<&Expectation>,
        ways: Option<&Ways>,
        joined: bool,
    ) -> Result<Inspection, EngineError> {
        let depth = if joined { Depth::Full(ways) } else { Depth::Quick };
        let looked = look(self, &Version { engine: self, reading }, &Key::Item(item));
        let Some(Body::Item(look)) = looked.as_ref().and_then(|looked| looked.value.body.as_deref()) else {
            return Err(EngineError::Internal { reason: TOO_DEEP.to_owned() });
        };
        if let Err(reason) = &look.model {
            return Err(EngineError::Geometry { reason: reason.clone() });
        }
        let measured = self.reads_files(reading, |files, stop| {
            let input = Input { path: &look.file, files, overrides: &look.values, planner: &self.planner };
            self.planner.kernel(&look.file)?.measure(&input, depth, stop)
        });
        self.planner.end_build();
        self.planner.trim(usize::try_from(self.cache_bytes.saturating_sub(self.in_memory())).unwrap_or(usize::MAX));
        Ok(inspect::inspect(measured?, expected))
    }

    /// Runs a question about a model of a version ([`crate::kernel::Kernel::ask`]).
    pub fn ask(&self, reading: &Arc<dyn Reading>, question: &str, about: &str, values: &[ParameterOverride]) -> Result<Vec<String>, EngineError> {
        let answer = self.reads_files(reading, |files, stop| {
            let input = Input { path: question, files, overrides: values, planner: &self.planner };
            self.planner.kernel(about)?.ask(&input, about, stop)
        });
        self.planner.end_build();
        answer
    }

    /// Proves or refuses claims about an item's model ([`crate::Engine::check_claims`]).
    pub fn check_claims(&self, reading: &Arc<dyn Reading>, item: Item, claims: &[Claim], everywhere: bool) -> Result<Vec<CheckedClaim>, EngineError> {
        let looked = look(self, &Version { engine: self, reading }, &Key::Item(item));
        let Some(Body::Item(look)) = looked.as_ref().and_then(|looked| looked.value.body.as_deref()) else {
            return Err(EngineError::Internal { reason: TOO_DEEP.to_owned() });
        };
        if let Err(reason) = &look.model {
            return Err(EngineError::Geometry { reason: reason.clone() });
        }
        let checked = self.reads_files(reading, |files, stop| {
            claims::of_model(&Input { path: &look.file, files, overrides: &look.values, planner: &self.planner }, claims, everywhere, stop)
        });
        self.planner.end_build();
        checked
    }

    /// What each part of an item's model weighs, and all of them ([`crate::Engine::weigh`]).
    pub fn weigh(&self, reading: &Arc<dyn Reading>, item: Item, ways: &Ways) -> Result<Weighing, EngineError> {
        let looked = look(self, &Version { engine: self, reading }, &Key::Item(item));
        let Some(Body::Item(look)) = looked.as_ref().and_then(|looked| looked.value.body.as_deref()) else {
            return Err(EngineError::Internal { reason: TOO_DEEP.to_owned() });
        };
        if let Err(reason) = &look.model {
            return Err(EngineError::Geometry { reason: reason.clone() });
        }
        let weighed = self.reads_files(reading, |files, stop| {
            let plan = self.planner.plan_within(&look.file, &look.values, files, stop)?;
            weigh::weigh(&plan, self.store.as_ref(), ways, stop)
        });
        self.planner.end_build();
        weighed
    }

    /// The models of these items with the files of a version, for the list of what to buy and make. `called` says what people call
    /// one.
    pub(crate) fn bom<T: Send>(
        &self,
        reading: &Arc<dyn Reading>,
        items: &[Item],
        called: &(dyn Fn(Item) -> String + Sync),
        design: Design,
        work: impl FnOnce(&bom::Project, Option<&Store>, &Stop) -> Result<T, EngineError> + Send,
    ) -> Result<T, EngineError> {
        let mut looks = Vec::with_capacity(items.len());
        for item in items {
            let looked = look(self, &Version { engine: self, reading }, &Key::Item(*item));
            let Some(Body::Item(look)) = looked.as_ref().and_then(|looked| looked.value.body.as_deref()) else {
                return Err(EngineError::Internal { reason: TOO_DEEP.to_owned() });
            };
            looks.push((*item, look.clone()));
        }
        let done = self.reads_files(reading, |files, stop| {
            let mut project = bom::Project { models: Vec::new(), gaps: Vec::new(), file: None, lock: None, design };
            for (item, look) in &looks {
                let title = called(*item);
                if let Err(why) = &look.model {
                    project.gaps.push(bom::BomGap { title, why: why.clone() });
                    continue;
                }
                let plan = self.planner.plan_within(&look.file, &look.values, files, stop)?;
                let cover = scene_draw::cover(&reading.value(&Register::Property { item: *item, property: Property::Material }));
                project.models.push(bom::Model { item: *item, title, plan, cover });
            }
            (project.file, project.lock) = (files.read(bom::file::FILE).map(|bytes| bytes.to_vec()), files.read(LOCK).map(|bytes| bytes.to_vec()));
            work(&project, self.store.as_ref(), stop)
        });
        self.planner.end_build();
        done
    }

    /// The volumes of an item's parts by two kernels ([`SecondOpinion`]).
    pub fn second_opinion(&self, reading: &Arc<dyn Reading>, item: Item) -> Result<SecondOpinion, EngineError> {
        let looked = look(self, &Version { engine: self, reading }, &Key::Item(item));
        let Some(Body::Item(look)) = looked.as_ref().and_then(|looked| looked.value.body.as_deref()) else {
            return Err(EngineError::Internal { reason: TOO_DEEP.to_owned() });
        };
        if let Err(reason) = &look.model {
            return Err(EngineError::Geometry { reason: reason.clone() });
        }
        let made = self.reads_files(reading, |files, stop| {
            let input = Input { path: &look.file, files, overrides: &look.values, planner: &self.planner };
            self.planner.kernel(&look.file)?.second_opinion(&input, stop)
        });
        self.planner.end_build();
        made
    }

    /// Runs a kernel over the files of a version for an answer that is not kept.
    fn reads_files<T: Send>(
        &self,
        reading: &Arc<dyn Reading>,
        work: impl FnOnce(&Recorder, &Stop) -> Result<T, EngineError> + Send,
    ) -> Result<T, EngineError> {
        let stop = self.stop.within(PATIENCE);
        let version = Arc::new(VersionFiles { reading: Arc::clone(reading), lost: AtomicBool::new(false) });
        let files = Arc::clone(&version) as Arc<dyn Files>;
        let done = on_deep_stack(|| work(&Recorder::new(&files), &stop));
        if matches!(done, Err(EngineError::Cancelled)) && self.stop.check().is_ok() {
            let reason = format!("This took longer than {} minutes, so it was stopped. Ask about less at once", PATIENCE.as_secs() / 60);
            return Err(EngineError::Unfinished { reason });
        }
        if version.lost.load(Ordering::Relaxed) { Err(unreadable()) } else { done }
    }

    /// A shape of the store, or why it cannot be made. `None` when it has to be built.
    pub fn shape(&self, key: ShapeKey) -> Option<Mended> {
        let mut memory = self.memory();
        memory.clock += 1;
        let used = memory.clock;
        if let Some(made) = memory.meshes.get_mut(&key) {
            made.used = used;
            return Some(made.of.clone());
        }
        let store = self.store.as_ref()?;
        let shape = store
            .read(Kind::Shape, key, |bytes| Some((Mended::Shape(Arc::new(BuiltShape::decode(bytes)?)), bytes.len())));
        let (of, bytes) = shape.or_else(|| {
            store.read(Kind::Failure, key, |bytes| {
                Some((Mended::Failure(std::str::from_utf8(bytes).ok()?.into()), bytes.len()))
            })
        })?;
        memory.meshes.insert(key, Made { of: of.clone(), bytes: bytes as u64, used, on_disk: true });
        Some(of)
    }

    fn keep_shape(&self, key: ShapeKey, of: Mended) {
        let bytes = match &of {
            Mended::Shape(shape) => shape.regions.iter().map(|region| region.mesh.byte_count() + 512).sum(),
            Mended::Failure(reason) => reason.len(),
        };
        let mut memory = self.memory();
        memory.clock += 1;
        let used = memory.clock;
        memory.meshes.insert(key, Made { of, bytes: bytes as u64, used, on_disk: false });
    }

    /// Names the facts about a key: one project's, made by this build of the app.
    fn key_of(&self, key: &Key) -> ShapeKey {
        let mut hasher = KeyHasher::new(Identity { id: "scene fact", version: "5" });
        for kernel in self.planner.kernels.iter() {
            let identity = kernel.identity();
            (identity.id, identity.version).hash(&mut hasher);
        }
        self.project.hash(&mut hasher);
        let mut w = Writer::default();
        key.encode(&mut w);
        hasher.write(&w.0);
        hasher.key()
    }

    /// The facts about a key, brought in from the disk when they are not in memory.
    fn entry<'a>(&self, memory: &'a mut Memory, name: ShapeKey, key: &Key) -> Option<&'a mut Entry> {
        if !memory.facts.contains_key(&name) {
            let decode = |bytes: &[u8]| {
                let mut r = Reader(bytes);
                let facts = r.list(41, |r| fact_in(r, key))?;
                r.0.is_empty().then_some(facts)
            };
            let facts = self.store.as_ref()?.read(Kind::Facts, name, decode)?;
            // The newest stands first, and stays the longest.
            memory.clock += facts.len() as u64;
            let used = memory.clock;
            let times = (0..=used).rev();
            let facts = facts.into_iter().zip(times).map(|(fact, used)| StoredFact::new(name, fact, used)).collect();
            memory.facts.insert(name, Entry { facts, used, on_disk: true });
        }
        memory.facts.get_mut(&name)
    }

    fn keep_fact(&self, name: ShapeKey, fact: KeptFact) {
        let mut memory = self.memory();
        // Those that are there already come in first, so that none is written over.
        let _ = self.entry(&mut memory, name, &fact.key);
        memory.clock += 1;
        let used = memory.clock;
        let new = StoredFact::new(name, fact, used);
        let entry = memory.facts.entry(name).or_default();
        entry.facts.retain(|other| other.name != new.name);
        entry.facts.insert(0, new);
        entry.used = used;
        entry.on_disk = false;
    }

    /// The fact that answers a key where all these are so, marked as used.
    fn fact_that_holds(&self, name: ShapeKey, told: &[(Key, Told)]) -> Option<FactName> {
        let told: HashMap<Digest, &Told> = told.iter().map(|(key, told)| (key_digest(key), told)).collect();
        let mut memory = self.memory();
        memory.clock += 1;
        let clock = memory.clock;
        let entry = memory.facts.get_mut(&name)?;
        entry.used = clock;
        let holds = |fact: &KeptFact| {
            fact.reads.iter().all(|(key, before)| told.get(&key_digest(key)).is_some_and(|now| *now == before))
        };
        let fact = entry.facts.iter_mut().find(|stored| holds(&stored.fact))?;
        fact.used = clock;
        Some(fact.name)
    }

    /// Makes room for what comes, between two looks or builds. Call it after each.
    ///
    /// `worked` says that kernels ran since the last call. Only then do the steps that they keep grow older.
    pub fn make_room(&self, in_use: &InUse, worked: bool) {
        let mut writable = self.store.is_some();
        self.thin_out(in_use);
        loop {
            let (names, kept) = self.kept(in_use);
            let room = evict_memory(&kept, self.cache_bytes / 4, writable);
            let mut wrote = false;
            for one in room {
                match one {
                    Room::Leave(place) | Room::Drop(place) => self.forget(names[place]),
                    Room::Write(place) if writable => {
                        writable = self.write(names[place]);
                        wrote = true;
                    }
                    Room::Write(_) => {}
                }
            }
            // What was written can leave now. When it could not be, something has to go without.
            if !wrote {
                break;
            }
        }
        if worked {
            self.planner.trim(usize::try_from(self.cache_bytes.saturating_sub(self.in_memory())).unwrap_or(usize::MAX));
        }
    }

    /// Keeps the number of facts about one key within bounds.
    fn thin_out(&self, in_use: &InUse) {
        for entry in self.memory().facts.values_mut().filter(|entry| entry.facts.len() > FACTS_FOR_A_KEY) {
            let kept = entry.facts.iter().map(|fact| Kept {
                bytes: fact.bytes,
                used: fact.used,
                shown: in_use.facts.contains(&fact.name),
                in_memory: true,
                on_disk: false,
            });
            let gone: HashSet<usize> = evict_crowd(&kept.collect(), FACTS_FOR_A_KEY).iter().map(place_of).collect();
            let mut place = 0;
            entry.facts.retain(|_| {
                place += 1;
                !gone.contains(&(place - 1))
            });
        }
    }

    /// Everything in memory, with what is known of it.
    fn kept(&self, in_use: &InUse) -> (Vec<(Holds, ShapeKey)>, Vec<Kept>) {
        let memory = self.memory();
        let facts = memory.facts.iter().map(|(key, entry)| {
            let shown = entry.facts.iter().any(|fact| in_use.facts.contains(&fact.name));
            let kept = Kept {
                bytes: entry.facts.iter().map(|fact| fact.bytes).sum(),
                used: entry.used,
                shown,
                in_memory: true,
                on_disk: entry.on_disk,
            };
            ((Holds::Facts, *key), kept)
        });
        let meshes = memory.meshes.iter().map(|(key, made)| {
            let shown = in_use.shapes.contains(key);
            (
                (Holds::Shape, *key),
                Kept { bytes: made.bytes, used: made.used, shown, in_memory: true, on_disk: made.on_disk },
            )
        });
        facts.chain(meshes).unzip()
    }

    fn forget(&self, (what, key): (Holds, ShapeKey)) {
        let mut memory = self.memory();
        match what {
            Holds::Facts => drop(memory.facts.remove(&key)),
            Holds::Shape => drop(memory.meshes.remove(&key)),
        }
    }

    /// Writes one that waits. `false` when the disk does not take it.
    fn write(&self, (what, key): (Holds, ShapeKey)) -> bool {
        let Some(store) = &self.store else { return false };
        let (kind, bytes) = {
            let memory = self.memory();
            match what {
                Holds::Facts => {
                    let Some(entry) = memory.facts.get(&key) else { return true };
                    let mut w = Writer::default();
                    w.list(&entry.facts, |w, stored| fact_out(w, &stored.fact));
                    (Kind::Facts, w.0)
                }
                Holds::Shape => match memory.meshes.get(&key).map(|made| &made.of) {
                    Some(Mended::Shape(shape)) => (Kind::Shape, shape.encode()),
                    Some(Mended::Failure(reason)) => (Kind::Failure, reason.as_bytes().to_vec()),
                    None => return true,
                },
            }
        };
        if store.write(kind, key, &bytes).is_err() {
            return false;
        }
        let mut memory = self.memory();
        match what {
            Holds::Facts => {
                if let Some(entry) = memory.facts.get_mut(&key) {
                    entry.on_disk = true;
                }
            }
            Holds::Shape => {
                if let Some(made) = memory.meshes.get_mut(&key) {
                    made.on_disk = true;
                }
            }
        }
        true
    }

    /// Writes the one that has waited longest. Call it in a quiet moment, between two looks or builds, until it returns
    /// `false`.
    pub fn write_next(&self) -> bool {
        let next = {
            let memory = self.memory();
            let facts = memory.facts.iter().filter(|(_, entry)| !entry.on_disk);
            let meshes = memory.meshes.iter().filter(|(_, made)| !made.on_disk);
            let facts = facts.map(|(key, entry)| (entry.used, Holds::Facts, *key));
            facts.chain(meshes.map(|(key, made)| (made.used, Holds::Shape, *key))).min_by_key(|(used, ..)| *used)
        };
        next.is_some_and(|(_, what, key)| self.write((what, key)))
    }

    /// Brings the store on disk back within its share. `free` is the space the system says is available.
    pub fn tidy(&self, free: u64, in_use: &InUse) {
        let Some(store) = &self.store else { return };
        let stored = store.list();
        let facts: HashSet<ShapeKey> = in_use.facts.iter().map(|FactName(key, _)| *key).collect();
        let kept: Vec<Kept> = stored
            .iter()
            .map(|one| Kept {
                bytes: one.bytes,
                used: one.used.duration_since(UNIX_EPOCH).map_or(0, |since| since.as_millis() as u64),
                shown: if one.kind == Kind::Facts { &facts } else { &in_use.shapes }.contains(&one.key),
                in_memory: false,
                on_disk: true,
            })
            .collect();
        let budget = storage_budget(free, kept.iter().map(|one| one.bytes).sum());
        for one in evict_disk(&kept, budget) {
            let Some(gone) = stored.get(place_of(&one)) else { continue };
            store.remove(gone.kind, gone.key);
            match gone.kind {
                Kind::Facts => self.forget((Holds::Facts, gone.key)),
                Kind::Shape | Kind::Failure => self.forget((Holds::Shape, gone.key)),
                // Results of tests have a folder of their own.
                Kind::Build | Kind::Tested => {}
            }
        }
    }

    /// Forgets what is on disk already. Called when the system reports that memory runs short, between two looks or builds.
    pub fn save_memory(&self) {
        while self.write_next() {}
        let mut memory = self.memory();
        memory.facts.retain(|_, entry| !entry.on_disk);
        memory.meshes.retain(|_, made| !made.on_disk);
        drop(memory);
        self.planner.clear();
    }

    /// Ends the look or build that is running at its next step, and refuses later ones.
    pub fn stop(&self) {
        self.stop.now();
    }

    /// The bytes of what is held in memory.
    pub fn in_memory(&self) -> u64 {
        self.kept(&InUse::default()).1.iter().map(|one| one.bytes).sum()
    }

    /// How often a kernel has run a model, for the measurements.
    pub fn runs(&self) -> u64 {
        self.runs.load(Ordering::Relaxed)
    }
}

fn passing(shape: ShapeKey, reason: &str) -> NotMade {
    NotMade { shape, reason: reason.into(), passing: true }
}

fn unreadable() -> EngineError {
    EngineError::Internal { reason: "a file of the project could not be read".to_owned() }
}

const TOO_DEEP: &str = "The scene is nested too deep";

#[derive(Clone, Copy)]
enum Holds {
    Facts,
    Shape,
}

fn place_of(room: &Room) -> usize {
    match room {
        Room::Leave(place) | Room::Write(place) | Room::Drop(place) => *place,
    }
}

fn key_digest(key: &Key) -> Digest {
    let mut w = Writer::default();
    key.encode(&mut w);
    Sha256::digest(&w.0).into()
}

impl Facts<Key, Told> for SceneEngine {
    fn about(&self, key: &Key, place: usize) -> Option<KeptFact> {
        let mut memory = self.memory();
        let entry = self.entry(&mut memory, self.key_of(key), key)?;
        entry.facts.get(place).map(|stored| stored.fact.clone())
    }
}

/// The tasks of one version.
struct Version<'a> {
    engine: &'a SceneEngine,
    reading: &'a Arc<dyn Reading>,
}

fn text(told: &Told) -> Option<String> {
    match told.body.as_deref() {
        Some(Body::Register(Some(Value::Text(text)))) => Some(text.clone()),
        _ => None,
    }
}

impl Version<'_> {
    /// Runs a kernel over the files of the version, behind a guard, and asks for what it read, however it ended.
    fn guarded<T: Send>(
        &self,
        ask: &mut dyn FnMut(&Key) -> Told,
        work: impl FnOnce(&Recorder, &Arc<dyn Files>) -> Result<T, EngineError> + Send,
    ) -> Result<T, Trouble> {
        let version = Arc::new(VersionFiles { reading: Arc::clone(self.reading), lost: AtomicBool::new(false) });
        let files: Arc<dyn Files> = Arc::clone(&version) as Arc<dyn Files>;
        let book = Recorder::new(&files);
        self.engine.runs.fetch_add(1, Ordering::Relaxed);
        let done = on_deep_stack(|| work(&book, &files));
        for path in book.reads().paths() {
            ask(&Key::Register(Register::File(path.to_owned())));
        }
        if version.lost.load(Ordering::Relaxed) {
            return Err(Trouble::Passing("A file of the project could not be read".to_owned()));
        }
        done.map_err(Trouble::from)
    }

    fn offer(&self, file: &str, chosen: &[(String, String)], ask: &mut dyn FnMut(&Key) -> Told) -> Ran<Body> {
        let planner = &self.engine.planner;
        let chosen = overrides(chosen);
        let offered = self.guarded(ask, |book, _| {
            planner.kernel(file)?.controls(&Input { path: file, files: book, overrides: &chosen, planner })
        });
        match offered {
            Ok(controls) => {
                let mut seen = HashSet::new();
                let names = controls.into_iter().map(|control| (control.name, control.is_variant));
                let names = names.filter(|(name, _)| seen.insert(name.clone()));
                Ran::Answer(Body::Offer(Ok(names.collect())))
            }
            // The run of the same file says what is wrong with it.
            Err(Trouble::Answer(_)) => Ran::Answer(Body::Offer(Ok(Vec::new()))),
            Err(Trouble::Passing(reason)) => Ran::Passing(Body::Offer(Err(reason))),
        }
    }

    fn run_model(&self, file: &str, values: &[(String, String)], ask: &mut dyn FnMut(&Key) -> Told) -> Ran<Body> {
        let values = overrides(values);
        let planner = &self.engine.planner;
        let ran = self.guarded(ask, |book, files| {
            // The planner writes in a book of its own, because it may ask about files that this run never reads.
            let (plan, reads) = planner.plan_or_fail(file, &values, files, &self.engine.stop);
            for path in reads.paths() {
                book.digest(path);
            }
            plan
        });
        let model = ran.map(|plan| {
            let mut model = Model::of(&plan)?;
            for picture in &mut model.pictures {
                // Whoever fetches it later looks at another version. A picture of the app's own keeps its path.
                if let Some(Value::Content(content)) = self.reading.value(&Register::File(picture.path.clone())) {
                    picture.path = picture_path(content);
                }
            }
            Ok(model)
        });
        match model {
            Ok(model) => Ran::Answer(Body::Run(model.map(Arc::new))),
            Err(Trouble::Answer(reason)) => Ran::Answer(Body::Run(Err(reason))),
            Err(Trouble::Passing(reason)) => Ran::Passing(Body::Run(Err(reason))),
        }
    }

    fn item(&self, item: Item, ask: &mut dyn FnMut(&Key) -> Told) -> Body {
        let shows =
            if item == Item::FIRST { Register::Start } else { Register::Property { item, property: Property::Model } };
        let Some(file) = text(&ask(&Key::Register(shows))) else {
            let reason = "It shows no model".to_owned();
            return Body::Item(ItemLook { file: String::new(), values: Vec::new(), model: Err(reason) });
        };
        let mut chosen: Vec<(String, String)> = Vec::new();
        let values = loop {
            let offer = ask(&Key::Offer(file.clone(), chosen.clone()));
            let names = match offer.body.as_deref() {
                Some(Body::Offer(Ok(names))) => names.as_slice(),
                // Without its controls nobody knows which values it is to have, and a model without them is another model.
                Some(Body::Offer(Err(reason))) => {
                    return Body::Item(ItemLook { file, values: Vec::new(), model: Err(reason.clone()) });
                }
                _ => return Body::Item(ItemLook { file, values: Vec::new(), model: Err(TOO_DEEP.to_owned()) }),
            };
            let before = chosen.len();
            let mut values = Vec::new();
            for (name, decides) in names {
                // Every control is read, set or not, so the first move of a slider is a change like any other.
                if let Some(literal) = text(&ask(&Key::Register(Register::Parameter { item, name: name.clone() }))) {
                    if *decides && !chosen.iter().any(|(there, _)| there == name) {
                        chosen.push((name.clone(), literal.clone()));
                    }
                    values.push((name.clone(), literal));
                }
            }
            // A variant can bring controls of its own, so the file is asked again with what was chosen. A choice is only
            // ever added, and the file has so many, so this ends.
            if chosen.len() == before {
                // A file that answers nothing with its choices made is run with them, and the run says what is wrong.
                break if names.is_empty() { chosen } else { values };
            }
        };
        let run = ask(&Key::Run(file.clone(), values.clone()));
        let model = match run.body.as_deref() {
            Some(Body::Run(model)) => model.clone(),
            _ => Err(TOO_DEEP.to_owned()),
        };
        Body::Item(ItemLook { file, values: overrides(&values), model })
    }
}

fn overrides(values: &[(String, String)]) -> Vec<ParameterOverride> {
    values.iter().map(|(name, literal)| ParameterOverride { name: name.clone(), literal: literal.clone() }).collect()
}

impl Tasks<Key, Told> for Version<'_> {
    fn input(&self, key: &Key) -> Option<Told> {
        match key {
            Key::Register(register) => Some(Body::Register(self.reading.value(register)).told()),
            _ => None,
        }
    }

    fn run(&self, key: &Key, ask: &mut dyn FnMut(&Key) -> Told) -> Ran<Told> {
        let ran = match key {
            Key::Register(register) => Ran::Answer(Body::Register(self.reading.value(register))),
            Key::Offer(file, chosen) => self.offer(file, chosen, ask),
            Key::Run(file, values) => self.run_model(file, values, ask),
            Key::Item(item) => Ran::Answer(self.item(*item, ask)),
        };
        match ran {
            Ran::Answer(body) => Ran::Answer(body.told()),
            Ran::Passing(body) => Ran::Passing(body.told()),
        }
    }

    /// The kinds lie in layers, and no task asks for one of its own kind.
    fn depth(&self, key: &Key) -> u32 {
        match key {
            Key::Register(_) => 0,
            Key::Offer(..) | Key::Run(..) => 1,
            Key::Item(_) => 2,
        }
    }

    fn too_deep(&self) -> Told {
        Body::Run(Err(TOO_DEEP.to_owned())).told()
    }
}
