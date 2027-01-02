//! One project's scene for the app: its history, its engine and what is on the screen, behind one object.
//!
//! The app has one owner of it, an actor with a thread of its own. After every call it asks for the work that began
//! ([`SceneHost::next_job`]), runs that on another thread and hands it back ([`SceneHost::finish`]). So a change is never
//! kept waiting by a build. No call belongs on the main thread, because recording a change waits for the disk.
//!
//! Nothing is decided here. [`SceneLog`] answers every ask and [`SceneView`] says what is drawn; this file puts the
//! app's words for things into theirs.

mod camera;
mod parts;
mod parts_from;

pub use camera::{SceneBox, SceneLandmark, SceneSide, SceneSpot, TrialPart};
pub use parts::{PartsAnswer, PartsFound, PartsPlanned, PartsReady, PartsTold};

use std::collections::{BTreeSet, HashMap};
use std::path::PathBuf;
use std::sync::{Arc, Mutex, MutexGuard, PoisonError};

use crate::claims::{CheckedClaim, Claim};
use crate::engine::{Build, EngineError, ExportFormat, ProjectFile, for_person};
use crate::inspect::{Expectation, Inspection};
use crate::kernel::Stop;
use crate::protocol::Design;
use crate::store::Store;
use crate::kernel::{Shape as BuiltShape, ShapeKey};
use crate::bom::{self, BomEdit, BomList, BomSaid};
use crate::mesh::PartMesh;
use crate::ways::Ways;
use crate::protocol::scene::*;
use crate::reads::{folder, surface};
use crate::scene_build::{Mended, Model, Reading, SceneEngine};
use crate::posing::{ItemPoses, Poses};
use crate::scene_draw::{CardShape, compose, picture_content, stands};
use crate::scene_log::{Contents, Copied, Reply, SceneError, SceneLog, address_of};
use crate::scene_view::{Done, Export, OnCard, SceneView, SurfaceName, Trouble, Work};
use crate::source::{Parameter, ParameterOverride, is_same};
use crate::second::SecondOpinion;
use crate::values::ModelFacts;
use crate::weigh::Weighing;

#[derive(uniffi::Error, thiserror::Error, Clone, Debug, PartialEq, Eq)]
pub enum SceneFault {
    /// Nothing of the ask was kept.
    #[error("{reason}")]
    NotRecorded { reason: String },
    #[error("{reason}")]
    Unreadable { reason: String },
    /// Another version of the app made it. It is left as it is.
    #[error("The scene was made by another version of the app")]
    Unknown,
}

impl From<SceneError> for SceneFault {
    fn from(error: SceneError) -> Self {
        let reason = error.to_string();
        match error {
            SceneError::NotRecorded(_) => SceneFault::NotRecorded { reason },
            SceneError::Unreadable(_) => SceneFault::Unreadable { reason },
            SceneError::Unknown => SceneFault::Unknown,
        }
    }
}

/// A value of the first item to set, or to give back to the model with `None`.
#[derive(uniffi::Record, Clone, Debug, PartialEq, Eq)]
pub struct SceneValue {
    pub name: String,
    pub literal: Option<String>,
}

/// Something about an item to set, or to give back to its file with `None`.
#[derive(uniffi::Enum, Clone, Debug, PartialEq)]
pub enum SceneTrait {
    /// Whether it is in the scene. The first item is there while the project has a starting file.
    There { is: bool },
    /// The model file that it shows. The first item shows the starting file.
    Model { path: Option<String> },
    Name { name: Option<String> },
    /// Where it stands: the first three rows of a transform in millimetres, twelve numbers.
    Place { rows: Option<Vec<f64>> },
    /// What the whole item looks to be made of, in place of the finish of every part of it.
    Finish { finish: Option<SceneFinish> },
    Value { value: SceneValue },
}

/// A plain finish. Every number is between 0 and 1.
#[derive(uniffi::Record, Clone, Debug, PartialEq)]
pub struct SceneFinish {
    /// Red, green and blue as a screen has them, like [`crate::engine::Instance`]'s colour.
    pub colour: Vec<f64>,
    pub metalness: f64,
    pub roughness: f64,
}

impl From<Finish> for SceneFinish {
    fn from(finish: Finish) -> SceneFinish {
        SceneFinish {
            colour: finish.colour.map(Number::get).to_vec(),
            metalness: finish.metalness.get(),
            roughness: finish.roughness.get(),
        }
    }
}

#[derive(uniffi::Record, Clone, Debug, PartialEq)]
pub struct SceneItemChange {
    /// The item's name for the scene, from [`SceneHost::new_item`] or [`ScenePage::items`].
    pub item: String,
    pub change: SceneTrait,
}

/// A change of the project's files, of the first item's values and of any item. What it leaves out stays as it is.
#[derive(uniffi::Record, Clone, Debug, PartialEq)]
pub struct SceneChange {
    pub files: Vec<ProjectFile>,
    pub start: Option<String>,
    pub values: Vec<SceneValue>,
    pub items: Vec<SceneItemChange>,
}

/// Something that a change can touch, in the app's words.
#[derive(uniffi::Enum, Clone, Debug, PartialEq, Eq)]
pub enum SceneThing {
    File {
        path: String,
    },
    Start,
    Value {
        name: String,
    },
    /// Which items there are.
    Items,
    /// Something about an item other than a value of the first one.
    Item {
        item: String,
        part: ScenePart,
    },
}

#[derive(uniffi::Enum, Clone, Debug, PartialEq, Eq)]
pub enum ScenePart {
    There,
    Model,
    Name,
    Place,
    Material,
    Value { name: String },
}

/// What came of an ask.
#[derive(uniffi::Enum, Clone, Debug, PartialEq, Eq)]
pub enum SceneAnswer {
    /// It was recorded, and made this version of the view. `touched` is what others changed since the version that was
    /// asked at, so whoever was shown all of that one knows all of this one where it is empty.
    Landed {
        view: String,
        version: String,
        touched: Vec<SceneThing>,
    },
    /// Granted, and everything was so already.
    Unchanged {
        view: String,
        version: String,
    },
    /// This view was started.
    Started {
        view: String,
    },
    Done,
    /// The work in that view has ended, and nothing lands there any more.
    Closed,
    /// These read otherwise than when the author looked.
    OutOfDate {
        things: Vec<SceneThing>,
    },
    /// The view that would take these in has other values for them. The person can take them in all the same.
    Conflict {
        things: Vec<SceneThing>,
    },
    /// The person's hand is on these. Ask again when it lifts.
    Held {
        things: Vec<SceneThing>,
    },
    /// An agent's change was not tried on the newest version, so nobody knows whether the model still builds with it. Try it
    /// and ask again.
    Untested,
    /// An agent's change would have left this item without the shape that it has. `why` is what the kernel says, or what is
    /// wrong with its parts, or `None` when all of it is right and nothing solid would be left.
    Worse {
        item: String,
        why: Option<String>,
    },
    /// It could not be right, or whoever asked may not do it.
    Refused,
}

/// Most bytes of an answer. An agent reads all of it, and more than this is a list that should have been summed up.
const ANSWER: usize = 6_000;

fn capped(text: &str, most: usize) -> String {
    match text.len() <= most {
        true => text.to_owned(),
        false => format!("{}\n(The rest is left out. Ask for less.)", &text[..text.floor_char_boundary(most)]),
    }
}

/// The cameras that an agent's change was tried with: see [`SceneHost::propose`].
#[derive(uniffi::Record, Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct SceneTest {
    /// It read the newest version of the view with the change laid over it.
    pub after: Option<u32>,
    /// It read that version as it is. Needed only when something in the other has no shape.
    pub before: Option<u32>,
}

/// An agent that asks, and the message of the person that it works for.
#[derive(uniffi::Record, Clone, Debug, PartialEq, Eq)]
pub struct SceneAgent {
    /// From [`SceneHost::admit`].
    pub agent: String,
    /// From [`SceneHost::new_request`].
    pub request: String,
}

/// What an agent may be allowed to do in a view. Everyone may look.
#[derive(uniffi::Enum, Clone, Copy, Debug, PartialEq, Eq)]
pub enum SceneRight {
    /// Start an alternative there.
    Fork,
    Write,
    /// End the work there, or take it in elsewhere.
    Close,
}

/// How the work in a view ended.
#[derive(uniffi::Enum, Clone, Debug, PartialEq, Eq)]
pub enum SceneEnd {
    GivenUp,
    TakenInto { view: String },
}

/// The main scene, or an alternative to it.
#[derive(uniffi::Record, Clone, Debug, PartialEq, Eq)]
pub struct SceneViewed {
    pub view: String,
    /// What people know it by. The main one has no name.
    pub name: Option<String>,
    /// The view it was started in. The main one names itself.
    pub from: String,
    /// The name of the agent that started it. `None` for the person.
    pub agent: Option<String>,
    /// What it was started for.
    pub request: String,
    /// The version it started from.
    pub start: String,
    pub newest: String,
    pub end: Option<SceneEnd>,
}

/// One row of a view's history: what one press of Undo takes back, or how the project began.
#[derive(uniffi::Record, Clone, Debug, PartialEq, Eq)]
pub struct SceneStep {
    /// The version after its last change.
    pub version: String,
    /// The names of the agents that made it. Empty for the person.
    pub agents: Vec<String>,
    pub request: String,
    /// What it changed.
    pub things: Vec<SceneThing>,
    /// Whether it counts now. It does not after Undo, until Redo.
    pub counts: bool,
    /// The change that opened the project, which Undo does not reach.
    pub is_opening: bool,
    /// Whether the version that the person looks at is one of its changes. A picture can be of one in the middle of a step.
    pub is_shown: bool,
}

/// A file as it is now. Two with one `content` have the same bytes.
#[derive(uniffi::Record, Clone, Debug, PartialEq, Eq, Hash)]
pub struct SceneFile {
    pub path: String,
    pub content: String,
}

/// The project as it is on the screen, with what is under the person's hand, or as a view has it.
#[derive(uniffi::Record, Clone, Debug, PartialEq)]
pub struct ScenePage {
    pub view: String,
    /// Whether the person looks at another version than the view's newest. Nothing can be changed there.
    pub is_look: bool,
    /// The recorded version, for an agent to say later what it had seen. It leaves out the hand.
    pub version: String,
    pub files: Vec<SceneFile>,
    pub start: String,
    pub values: Vec<ParameterOverride>,
    pub items: Vec<SceneItem>,
    pub can_undo: bool,
    pub can_redo: bool,
}

/// One thing in the scene.
#[derive(uniffi::Record, Clone, Debug, PartialEq)]
pub struct SceneItem {
    pub item: String,
    /// The name it was given. Without one, the first goes by the project's name and every other by its file's.
    pub name: Option<String>,
    /// The model file that it shows.
    pub model: String,
    /// The finish that it was given.
    pub finish: Option<SceneFinish>,
    /// Where it was set down, as three rows of four numbers in millimetres.
    pub place: Option<Vec<f64>>,
    /// The values that were set for it. Those of the first are also in [`ScenePage::values`].
    pub values: Vec<ParameterOverride>,
}

/// What a surface draws.
#[derive(uniffi::Record, Clone, Debug, PartialEq)]
pub struct SceneDrawing {
    /// Goes up with each drawing. The app says when a picture shows it ([`SceneHost::shows`]).
    pub turn: u64,
    /// `None` while no item has a shape. An empty list of parts is a model that shows nothing.
    pub build: Option<Build>,
    /// Why items are not drawn as they are now, the first item in front. The last shape that could be made stays.
    pub troubles: Vec<String>,
    /// Those items.
    pub older: Vec<String>,
    /// What the items are called that are still being worked out.
    pub building: Vec<String>,
    /// Whether everything is as the scene says, or never will be, and nothing is being worked out.
    pub settled: bool,
}

/// Work that began, to run on a thread of its own.
#[derive(uniffi::Object)]
pub struct SceneJob {
    engine: Arc<SceneEngine>,
    work: Mutex<Option<Work>>,
    done: Mutex<Option<Done>>,
}

#[uniffi::export]
impl SceneJob {
    /// Runs it, once. It takes as long as a kernel takes.
    pub fn run(&self) {
        let work = lock(&self.work).take();
        if let Some(work) = work {
            let done = for_person(|| work.run(&self.engine));
            *lock(&self.done) = Some(done);
        }
    }
}

/// What a surface reads: a recorded version, and the hand over it.
struct Page {
    recorded: Arc<HashMap<Register, Value>>,
    hand: Vec<(Register, Option<Value>)>,
    contents: Contents,
}

impl Reading for Page {
    fn value(&self, register: &Register) -> Option<Value> {
        match self.hand.iter().find(|(under, _)| under == register) {
            Some((_, value)) => value.clone(),
            None => self.recorded.get(register).cloned(),
        }
    }

    fn content(&self, address: Address) -> Option<Arc<[u8]>> {
        self.contents.read(address).map(Arc::from)
    }
}

impl Page {
    fn registers(&self) -> Vec<Register> {
        let mut set: BTreeSet<&Register> = self.recorded.keys().collect();
        for (register, value) in &self.hand {
            if value.is_some() {
                set.insert(register)
            } else {
                set.remove(register)
            };
        }
        set.into_iter().cloned().collect()
    }
}

/// What a surface shows that stays with a view, whatever the person turns to.
struct Desk {
    view: View,
    version: Version,
    page: Arc<Page>,
}

/// The shapes that one drawing had, by item.
type Drew = Vec<(Item, Arc<Model>)>;

struct Owner {
    has_lost: bool,
    log: SceneLog,
    view: SceneView,
    /// Every name in the log is made of this and a count. It is drawn at random for each opening.
    seed: [u8; 32],
    names: u64,
    page: Arc<Page>,
    page_version: Version,
    /// The version that the person looks at, in place of the newest one of the view in front.
    look: Option<Address>,
    /// Those that show what the person has in front of them.
    surfaces: Vec<SurfaceName>,
    /// Those of agents, which stay with the view that their work is in.
    desks: HashMap<SurfaceName, Desk>,
    /// The cameras of agents, which read what they were made for.
    cameras: HashMap<SurfaceName, camera::Camera>,
    next: Option<Work>,
    card: HashMap<ShapeKey, Arc<CardShape>>,
    /// Meshes that the app has not fetched yet.
    coming: HashMap<u64, (Arc<BuiltShape>, usize)>,
    /// Meshes that the app can let go of.
    gone: Vec<u64>,
    turn: u64,
    /// What each surface's pictures may still show, the oldest in front.
    drew: HashMap<SurfaceName, Vec<(u64, Drew)>>,
    /// Why each thing without its shape is so, as it was said last. While the next look at it runs, the page says less.
    told: HashMap<(SurfaceName, Item), (Trouble, String)>,
    /// Why the last look at a thing failed in passing, with the registers that it read and what they were.
    stumbled: HashMap<Item, (Vec<(Register, Option<Value>)>, String)>,
    /// Why shapes were not finished that nothing is wrong with.
    cut_short: HashMap<ShapeKey, String>,
    /// What the project is called.
    title: String,
    exported: HashMap<u64, Result<Vec<u8>, EngineError>>,
    exports: u64,
    /// Shapes that were made since the last drawing.
    made: u32,
    /// The parts that the project can take, and the words of all that it can find.
    shelf: parts::Shelf,
}

/// The scene of one open project.
#[derive(uniffi::Object)]
pub struct SceneHost {
    engine: Arc<SceneEngine>,
    owner: Mutex<Owner>,
}

const UNSAID: &str = "The model could not be finished. Change something to try again.";

fn lock<T>(mutex: &Mutex<T>) -> MutexGuard<'_, T> {
    mutex.lock().unwrap_or_else(PoisonError::into_inner)
}

fn hex(address: Address) -> String {
    format!("{:032x}{:032x}", address.0, address.1)
}

fn unhex(text: &str) -> Option<Address> {
    let half = |text: Option<&str>| u128::from_str_radix(text?, 16).ok();
    (text.len() == 64).then_some(Address(half(text.get(..32))?, half(text.get(32..))?))
}

/// `None` for the empty scene, which no page ever shows once a project is open.
fn version_text(version: Version) -> String {
    version.map(hex).unwrap_or_default()
}

fn thing_of(register: &Register) -> SceneThing {
    match register {
        Register::File(path) => SceneThing::File { path: path.clone() },
        Register::Start => SceneThing::Start,
        Register::Parameter { item: Item::FIRST, name } => SceneThing::Value { name: name.clone() },
        Register::Parameter { item, name } => {
            SceneThing::Item { item: item_text(*item), part: ScenePart::Value { name: name.clone() } }
        }
        Register::Property { item, property } => {
            let part = match property {
                Property::Place => ScenePart::Place,
                Property::Model => ScenePart::Model,
                Property::Material => ScenePart::Material,
                Property::Name => ScenePart::Name,
                Property::There => ScenePart::There,
            };
            SceneThing::Item { item: item_text(*item), part }
        }
        Register::Items => SceneThing::Items,
    }
}

fn name_text(name: u128) -> String {
    format!("{name:032x}")
}

fn name_of(text: &str) -> Option<u128> {
    u128::from_str_radix(text, 16).ok().filter(|_| text.len() == 32)
}

pub(crate) fn item_text(item: Item) -> String {
    name_text(item.0)
}

fn item_of(text: &str) -> Option<Item> {
    name_of(text).map(Item)
}

fn view_text(view: View) -> String {
    name_text(view.0)
}

fn view_of(text: &str) -> Option<View> {
    name_of(text).map(View)
}

fn register(thing: &SceneThing) -> Option<Register> {
    match thing {
        SceneThing::File { path } => Some(Register::File(path.clone())),
        SceneThing::Start => Some(Register::Start),
        SceneThing::Value { name } => Some(value_register(name)),
        SceneThing::Items => Some(Register::Items),
        SceneThing::Item { item, part } => {
            let item = item_of(item)?;
            let property = match part {
                ScenePart::Place => Property::Place,
                ScenePart::Model => Property::Model,
                ScenePart::Material => Property::Material,
                ScenePart::Name => Property::Name,
                ScenePart::There => Property::There,
                ScenePart::Value { name } => return Some(Register::Parameter { item, name: name.clone() }),
            };
            Some(Register::Property { item, property })
        }
    }
}

/// The register that says whether the item is there that this one is about.
fn shown_by(register: &Register) -> Option<Register> {
    match register {
        Register::Parameter { item: Item::FIRST, .. } | Register::Property { item: Item::FIRST, .. } => Some(Register::Start),
        Register::Parameter { item, .. } | Register::Property { item, .. } => {
            Some(Register::Property { item: *item, property: Property::There })
        }
        Register::File(_) | Register::Start | Register::Items => None,
    }
}

fn value_register(name: &str) -> Register {
    Register::Parameter { item: Item::FIRST, name: name.to_owned() }
}

fn answer(reply: Reply) -> SceneAnswer {
    let things = |registers: Vec<Register>| registers.iter().map(thing_of).collect();
    match reply.answer {
        Answer::Landed { view, version, .. } => {
            SceneAnswer::Landed { view: view_text(view), version: version_text(version), touched: things(reply.touched) }
        }
        Answer::Unchanged { view, version } => {
            SceneAnswer::Unchanged { view: view_text(view), version: version_text(version) }
        }
        Answer::Started { view } => SceneAnswer::Started { view: view_text(view) },
        Answer::Ended { .. } | Answer::Done => SceneAnswer::Done,
        Answer::Refused(Refusal::Closed) => SceneAnswer::Closed,
        Answer::Refused(Refusal::OutOfDate(registers)) => SceneAnswer::OutOfDate { things: things(registers) },
        Answer::Refused(Refusal::Conflict(registers)) => SceneAnswer::Conflict { things: things(registers) },
        Answer::Refused(Refusal::Held { registers, .. }) => SceneAnswer::Held { things: things(registers) },
        Answer::Refused(Refusal::Malformed | Refusal::NotAllowed) => SceneAnswer::Refused,
    }
}

type Writes = (Vec<Entry<Register, Value>>, Vec<Vec<u8>>);

/// A change in the scene's own words, and the contents it names. The last word about a thing counts. `None` when it speaks
/// of an item or a place that cannot be.
fn writes(change: SceneChange) -> Option<Writes> {
    let mut writes: Vec<Entry<Register, Value>> = Vec::new();
    let mut contents = Vec::new();
    let mut write = |register: Register, value: Option<Value>| {
        writes.retain(|(written, _)| *written != register);
        writes.push((register, value));
    };
    for file in change.files {
        let content = file.bytes.map(|bytes| {
            let address = address_of(&bytes);
            contents.push(bytes);
            Value::Content(address)
        });
        write(Register::File(file.path), content);
    }
    if let Some(start) = change.start {
        write(Register::Start, Some(Value::Text(start)));
    }
    for value in change.values {
        write(value_register(&value.name), value.literal.map(Value::Text));
    }
    for SceneItemChange { item, change } in change.items {
        let item = item_of(&item)?;
        let property = |property| Register::Property { item, property };
        match change {
            SceneTrait::There { is } => write(property(Property::There), is.then_some(Value::There)),
            SceneTrait::Model { path } => write(property(Property::Model), path.map(Value::Text)),
            SceneTrait::Name { name } => write(property(Property::Name), name.map(Value::Text)),
            SceneTrait::Place { rows } => {
                let place = match rows {
                    None => None,
                    Some(rows) => {
                        let rows: Vec<Number> = rows.into_iter().map(Number::new).collect::<Option<_>>()?;
                        Some(Value::Place(rows.try_into().ok()?))
                    }
                };
                write(property(Property::Place), place);
            }
            SceneTrait::Finish { finish } => {
                let finish = match finish {
                    None => None,
                    Some(finish) => Some(Value::Finish(finish_of(finish)?)),
                };
                write(property(Property::Material), finish);
            }
            SceneTrait::Value { value } => {
                write(Register::Parameter { item, name: value.name }, value.literal.map(Value::Text));
            }
        }
    }
    Some((writes, contents))
}

/// `None` for what cannot be drawn.
fn finish_of(finish: SceneFinish) -> Option<Finish> {
    let share = |value: f64| Number::new(value).filter(|_| (0.0..=1.0).contains(&value));
    let colour: Vec<Number> = finish.colour.into_iter().map(share).collect::<Option<_>>()?;
    Some(Finish {
        colour: colour.try_into().ok()?,
        metalness: share(finish.metalness)?,
        roughness: share(finish.roughness)?,
        picture: None,
    })
}

/// What the plain files hold of a scene: the files, the starting file and the first item's values.
fn is_plain(register: &Register) -> bool {
    matches!(register, Register::File(_) | Register::Start | Register::Parameter { item: Item::FIRST, .. })
}

/// The values that are set for an item.
fn values_of(page: &Page, item: Item) -> Vec<ParameterOverride> {
    let of_item = |register| match (page.value(&register)?, register) {
        (Value::Text(literal), Register::Parameter { item: whose, name }) if whose == item => {
            Some(ParameterOverride { name, literal })
        }
        _ => None,
    };
    page.registers().into_iter().filter_map(of_item).collect()
}

/// What people call an item: its name, or else its file.
fn called(title: &str, page: &Page, item: Item) -> String {
    let text = |register| match page.value(&register) {
        Some(Value::Text(text)) => Some(text),
        _ => None,
    };
    let property = |property| text(Register::Property { item, property });
    let file = || {
        if item == Item::FIRST && !title.is_empty() {
            return Some(title.to_owned());
        }
        if item == Item::FIRST { text(Register::Start) } else { property(Property::Model) }
    };
    let file = || file().map(|file| file.rsplit('/').next().unwrap_or_default().to_owned());
    property(Property::Name).or_else(file).unwrap_or_default()
}

fn plain(entries: impl Iterator<Item = (Register, Value)>) -> Vec<(Register, Value)> {
    let mut plain: Vec<_> = entries.filter(|(register, _)| is_plain(register)).collect();
    plain.sort_by(|(one, _), (other, _)| one.cmp(other));
    plain
}

impl Owner {
    fn called(&self, page: &Page, item: Item) -> String {
        called(&self.title, page, item)
    }

    fn name(&mut self) -> u128 {
        self.names += 1;
        let mut bytes = self.seed.to_vec();
        bytes.extend_from_slice(&self.names.to_be_bytes());
        address_of(&bytes).0
    }

    fn fresh(&mut self) -> Fresh {
        Fresh { draft: Step(self.name()), step: Step(self.name()), view: View(self.name()) }
    }

    /// Something the person did by hand. Each is a request of its own.
    fn person(&mut self) -> Who {
        Who { actor: Actor::PERSON, request: Request(self.name()), task: None }
    }

    /// Whoever asks: an agent, or the person when none is named. `None` when nobody can be called that.
    fn who(&mut self, by: Option<SceneAgent>) -> Option<Who> {
        let Some(SceneAgent { agent, request }) = by else { return Some(self.person()) };
        let actor = Actor(name_of(&agent)?);
        let request = Request(name_of(&request)?);
        (actor != Actor::PERSON).then_some(Who { actor, request, task: None })
    }

    fn newest(&self, view: View) -> Version {
        find_view(&self.log.state().views, view).and_then(|shown| shown.newest)
    }

    fn ask(&mut self, who: Who, ask: Ask<Register, Value>) -> Result<SceneAnswer, SceneFault> {
        self.ask_with(who, ask, Vec::new(), None)
    }

    /// Asks with the contents that the ask names, and with a name for the view that it starts.
    fn ask_with(
        &mut self,
        who: Who,
        ask: Ask<Register, Value>,
        contents: Vec<Vec<u8>>,
        name: Option<String>,
    ) -> Result<SceneAnswer, SceneFault> {
        let (fresh, front) = (self.fresh(), self.log.state().front);
        let reply = self.log.ask(who, ask, contents, name, fresh);
        if self.log.state().front != front {
            // Whoever turned the screen to another view, the person goes on there.
            self.look = None;
        }
        // Also after an error: the page is then the one that was there.
        self.turn_page();
        Ok(answer(reply?))
    }

    /// Records what the person's hand did, in the view it is on.
    fn lift(&mut self) -> Result<(), SceneFault> {
        let Some(view) = self.log.state().draft.as_ref().map(|draft| draft.view) else { return Ok(()) };
        let who = self.person();
        self.ask(who, Ask::Lift { view }).map(|_| ())
    }

    /// The values that these registers have in a version, which is what an author who looked at it saw.
    fn seen(&self, base: Version, registers: impl Iterator<Item = Register>) -> Vec<Entry<Register, Value>> {
        let mut seen: Vec<Entry<Register, Value>> = Vec::new();
        for register in registers {
            if !seen.iter().any(|(there, _)| *there == register) {
                let value = self.log.read_at(base, &register);
                seen.push((register, value));
            }
        }
        seen
    }

    /// The registers that put an item in the scene, as a version has them.
    fn listed(&self, version: Version) -> Vec<Register> {
        self.log.set_in(version).into_iter().filter(Register::lists).collect()
    }

    fn propose(
        &mut self,
        who: Who,
        view: View,
        mut writes: Vec<Entry<Register, Value>>,
        mut contents: Vec<Vec<u8>>,
    ) -> Result<SceneAnswer, SceneFault> {
        self.add_own_lines(view, &mut writes, &mut contents);
        let base = self.newest(view);
        if writes.is_empty() {
            return Ok(SceneAnswer::Unchanged { view: view_text(view), version: version_text(base) });
        }
        let reads = self.seen(base, writes.iter().map(|(register, _)| register.clone()));
        self.ask_with(who, Ask::Propose { view, base, reads, listed: None, writes }, contents, None)
    }

    /// Everything that is set in a version.
    fn values_in(&self, version: Version) -> HashMap<Register, Value> {
        let set = self.log.set_in(version).into_iter();
        set.filter_map(|register| self.log.read_at(version, &register).map(|value| (register, value))).collect()
    }

    fn recorded(&self, view: View) -> HashMap<Register, Value> {
        let Some(shown) = find_view(&self.log.state().views, view) else { return HashMap::new() };
        let registers = shown.winners.iter().map(|(register, _)| register);
        registers.filter_map(|register| Some((register.clone(), self.log.read(view, register)?))).collect()
    }

    /// The version on the person's screen.
    fn on_screen(&self) -> Version {
        self.look.or_else(|| self.newest(self.log.state().front))
    }

    fn read_page(&self) -> Page {
        let state = self.log.state();
        let recorded = if self.on_screen() == self.page_version {
            Arc::clone(&self.page.recorded)
        } else {
            Arc::new(match self.look {
                Some(version) => self.values_in(Some(version)),
                None => self.recorded(state.front),
            })
        };
        let draft = state.draft.as_ref().filter(|draft| draft.view == state.front && self.look.is_none());
        let hand = draft.map(|draft| draft.now.to_vec()).unwrap_or_default();
        Page { recorded, hand, contents: self.log.contents() }
    }

    fn is_taken(&self, name: SurfaceName) -> bool {
        self.surfaces.contains(&name) || self.desks.contains_key(&name) || self.cameras.contains_key(&name)
    }

    /// What a surface reads. `None` when there is none of that name: it must not be taken for the person's.
    fn page_on(&self, name: SurfaceName) -> Option<&Arc<Page>> {
        let desk = self.desks.get(&name).map(|desk| &desk.page);
        let own = desk.or_else(|| self.cameras.get(&name).map(|camera| &camera.page));
        own.or_else(|| self.surfaces.contains(&name).then_some(&self.page))
    }

    /// Every surface shows the scene as it is now.
    fn turn_page(&mut self) {
        let reading = |page: &Arc<Page>| Arc::clone(page) as Arc<dyn Reading>;
        let mut changed = Vec::new();
        let (page, version) = (self.read_page(), self.on_screen());
        if version != self.page_version || page.hand != self.page.hand {
            self.page_version = version;
            self.page = Arc::new(page);
            let items = items(&self.page.registers());
            changed.extend(self.surfaces.iter().map(|name| (*name, reading(&self.page), items.clone())));
        }
        let turned = self.desks.iter().filter(|(_, desk)| self.newest(desk.view) != desk.version);
        let turned: Vec<(SurfaceName, View)> = turned.map(|(name, desk)| (*name, desk.view)).collect();
        for (name, view) in turned {
            let desk = self.desk(view);
            changed.push((name, reading(&desk.page), items(&desk.page.registers())));
            self.desks.insert(name, desk);
        }
        if !changed.is_empty() {
            let work = self.view.read(changed);
            self.went_on(work);
        }
    }

    fn desk(&self, view: View) -> Desk {
        Desk { view, version: self.newest(view), page: Arc::new(self.recorded_page(view)) }
    }

    /// Takes in what a call of the view came to.
    fn went_on(&mut self, work: Option<Work>) {
        // The view gives out one piece of work at a time, and the next only when that one is handed back.
        if work.is_some() {
            self.next = work;
        }
        for change in self.view.card_changes() {
            match change {
                OnCard::Put(key, shape, known) => {
                    for region in 0..known.regions() {
                        let mesh = key.mesh_key(region);
                        // The app lets go before it fetches, so one that comes back is fetched again.
                        self.coming.insert(mesh, (Arc::clone(&shape), region));
                    }
                    self.card.insert(key, known);
                }
                OnCard::TakeOff(key) => {
                    let regions = self.card.remove(&key).map_or(0, |known| known.regions());
                    for region in 0..regions {
                        let mesh = key.mesh_key(region);
                        self.coming.remove(&mesh);
                        self.gone.push(mesh);
                    }
                }
            }
        }
    }

    fn files(&self, page: &Page) -> Vec<SceneFile> {
        let files = page.registers().into_iter().filter_map(|register| match (page.value(&register), register) {
            (Some(Value::Content(address)), Register::File(path)) => Some(SceneFile { path, content: hex(address) }),
            _ => None,
        });
        files.collect()
    }

    /// A page as the app reads it: of a view as it is now, or of the version that the person looks at.
    fn page_of(&self, view: View, look: Option<Address>, page: &Page) -> ScenePage {
        let text = |register: &Register| match page.value(register) {
            Some(Value::Text(text)) => Some(text),
            _ => None,
        };
        let items = items(&page.registers()).into_iter().map(|item| {
            let property = |property| text(&Register::Property { item, property });
            let model = if item == Item::FIRST { text(&Register::Start) } else { property(Property::Model) };
            let finish = match page.value(&Register::Property { item, property: Property::Material }) {
                Some(Value::Finish(finish)) => Some(finish.into()),
                _ => None,
            };
            let (name, model) = (property(Property::Name), model.unwrap_or_default());
            let place = match page.value(&Register::Property { item, property: Property::Place }) {
                Some(Value::Place(rows)) => Some(rows.map(Number::get).to_vec()),
                _ => None,
            };
            SceneItem { item: item_text(item), name, model, finish, place, values: values_of(page, item) }
        });
        // Nothing is undone in a version that is looked at, nor where the work has ended.
        let goes_on = look.is_none() && find_view(&self.log.state().views, view).is_some_and(|shown| shown.end.is_none());
        ScenePage {
            view: view_text(view),
            is_look: look.is_some(),
            items: items.collect(),
            version: version_text(look.or_else(|| self.newest(view))),
            files: self.files(page),
            start: text(&Register::Start).unwrap_or_default(),
            values: values_of(page, Item::FIRST),
            can_undo: goes_on && self.log.can_undo(view),
            can_redo: goes_on && self.log.can_redo(view),
        }
    }
}

/// Whether the scene is one model that stands where its file puts it and looks as that says.
fn is_as_its_file(page: &Page, items: &[Item]) -> bool {
    let is_set = |property| page.value(&Register::Property { item: Item::FIRST, property }).is_some();
    items.len() < 2 && !is_set(Property::Place) && !is_set(Property::Material)
}

/// Whether a register has this value already. The plain files say `2.5` for `2.50`, which nobody has changed.
fn holds(register: &Register, held: Option<&Value>, value: &Value) -> bool {
    match (register, held, value) {
        (Register::Parameter { .. }, Some(Value::Text(held)), Value::Text(value)) => is_same(held, value),
        _ => held == Some(value),
    }
}

/// What changed in the plain files since the app wrote them. An older version of the app may have worked on them, or
/// another program.
fn outside(copied: &[(Register, Value)], found: &[(Register, Value)]) -> Vec<Entry<Register, Value>> {
    let find = |list: &[(Register, Value)], register: &Register| {
        list.iter().find(|(there, _)| there == register).map(|(_, value)| value.clone())
    };
    let gone =
        copied.iter().filter(|(register, _)| find(found, register).is_none()).map(|(gone, _)| (gone.clone(), None));
    let other = found.iter().filter(|(register, value)| !holds(register, find(copied, register).as_ref(), value));
    gone.chain(other.map(|(register, value)| (register.clone(), Some(value.clone())))).collect()
}

#[uniffi::export]
impl SceneHost {
    /// Opens the scene in `folder`, or starts one there from the project's plain files, as its first change.
    ///
    /// `seed` is at least sixteen random bytes that were never used before. `geometry` is where finished geometry is
    /// kept, for every project together, and `project` names this one there.
    #[uniffi::constructor]
    pub fn open(
        folder: String,
        geometry: Option<String>,
        cache_bytes: u64,
        project: String,
        seed: Vec<u8>,
        plain_files: SceneChange,
    ) -> Result<Self, SceneFault> {
        let Address(front, back) = address_of(&seed);
        let mut names = [0; 32];
        names[..16].copy_from_slice(&front.to_be_bytes());
        names[16..].copy_from_slice(&back.to_be_bytes());
        let left = Step(address_of(&[&names[..], b"left"].concat()).0);
        let log = SceneLog::open(PathBuf::from(folder))?;
        let engine = Arc::new(SceneEngine::new(cache_bytes, geometry.map(PathBuf::from), project));
        let contents = log.contents();
        let mut owner = Owner {
            has_lost: log.has_lost(),
            log,
            view: SceneView::new(Arc::clone(&engine)),
            seed: names,
            names: 0,
            page: Arc::new(Page { recorded: Arc::default(), hand: Vec::new(), contents }),
            page_version: None,
            look: None,
            surfaces: Vec::new(),
            desks: HashMap::new(),
            cameras: HashMap::new(),
            next: None,
            card: HashMap::new(),
            coming: HashMap::new(),
            gone: Vec::new(),
            turn: 0,
            drew: HashMap::new(),
            told: HashMap::new(),
            stumbled: HashMap::new(),
            cut_short: HashMap::new(),
            title: String::new(),
            exported: HashMap::new(),
            exports: 0,
            made: 0,
            shelf: parts::Shelf::default(),
        };
        // A person or another program may have changed the project's own parts, and their lines follow from their files.
        owner.take_in(parts::with_own_lines(plain_files), left)?;
        owner.turn_page();
        Ok(Self { engine, owner: Mutex::new(owner) })
    }

    /// Says what the project is called, and so its first thing.
    pub fn set_title(&self, title: String) {
        self.owner().title = title;
    }

    /// Whether some of the project's history could not be read. What its plain files had of it came in as one change.
    /// Ideas, and what stands beside the model, are not in them.
    pub fn has_lost(&self) -> bool {
        self.owner().has_lost
    }

    /// The project as it is on the screen.
    pub fn page(&self) -> ScenePage {
        let owner = self.owner();
        owner.page_of(owner.log.state().front, owner.look, &owner.page)
    }

    /// A view as it is recorded, whatever the person has in front of them. Agents read this one.
    pub fn page_in(&self, view: String) -> Option<ScenePage> {
        let owner = self.owner();
        let view = view_of(&view).filter(|view| find_view(&owner.log.state().views, *view).is_some())?;
        Some(owner.page_of(view, None, &owner.recorded_page(view)))
    }

    /// The bytes of a [`SceneFile`].
    pub fn content(&self, content: String) -> Option<Vec<u8>> {
        self.content_at(unhex(&content)?)
    }

    /// The picture behind a path in [`Build::pictures`].
    pub fn picture(&self, path: String) -> Option<Vec<u8>> {
        match picture_content(&path) {
            Some(address) => self.content_at(address),
            // The app has a few of its own.
            None => surface(&path).map(<[u8]>::to_vec),
        }
    }

    // The person's hand. Each ask names the view that the screen showed when they touched it. When the work there has
    // ended meanwhile the answer is "closed", and the page is the one of the view that they go on in.

    /// A change that the person made, as one step of Undo. It takes the place of what was there, whatever that was.
    pub fn change(&self, view: String, change: SceneChange) -> Result<SceneAnswer, SceneFault> {
        let mut owner = self.owner();
        let Some(view) = view_of(&view) else { return Ok(SceneAnswer::Refused) };
        if find_view(&owner.log.state().views, view).is_some_and(|shown| shown.end.is_some()) {
            return Ok(SceneAnswer::Closed);
        }
        // One that cannot be read is no reason to record anything.
        let Some((writes, contents)) = writes(change) else { return Ok(SceneAnswer::Refused) };
        // What the hand is on is recorded first, and what is there after that is what this change replaces.
        owner.lift()?;
        let who = owner.person();
        owner.propose(who, view, writes, contents)
    }

    /// The person's finger comes down on these.
    pub fn hold(&self, view: String, things: Vec<SceneThing>) -> Result<SceneAnswer, SceneFault> {
        let Some(view) = view_of(&view) else { return Ok(SceneAnswer::Refused) };
        let registers = things.iter().filter_map(register).collect();
        let mut owner = self.owner();
        let who = owner.person();
        owner.ask(who, Ask::Hold { view, registers })
    }

    /// The finger gives what it is on other values. Nothing is recorded until it lifts.
    pub fn drag(&self, view: String, change: SceneChange) -> Result<SceneAnswer, SceneFault> {
        let (Some(view), Some((writes, contents))) = (view_of(&view), writes(change)) else {
            return Ok(SceneAnswer::Refused);
        };
        let mut owner = self.owner();
        let mut came = SceneAnswer::Done;
        for (register, value) in writes {
            let who = owner.person();
            came = owner.ask_with(who, Ask::Move { view, register, value }, contents.clone(), None)?;
            if came != SceneAnswer::Done {
                break;
            }
        }
        Ok(came)
    }

    /// The finger lifts, and what it did is one step of Undo.
    pub fn lift(&self, view: String) -> Result<SceneAnswer, SceneFault> {
        let Some(view) = view_of(&view) else { return Ok(SceneAnswer::Refused) };
        let mut owner = self.owner();
        let who = owner.person();
        owner.ask(who, Ask::Lift { view })
    }

    /// The person's press. When the app presses for them, `at` is the version that it is for, and it does nothing at any
    /// other.
    pub fn undo(&self, view: String, at: Option<String>) -> Result<SceneAnswer, SceneFault> {
        self.press(&view, at, false)
    }

    pub fn redo(&self, view: String, at: Option<String>) -> Result<SceneAnswer, SceneFault> {
        self.press(&view, at, true)
    }

    // History and alternatives

    /// Every view of the scene, in the order they were started, the main one first.
    pub fn views(&self) -> Vec<SceneViewed> {
        let owner = self.owner();
        let views = owner.log.state().views.iter().map(|shown| SceneViewed {
            view: view_text(shown.name),
            name: owner.log.view_name(shown.name).map(str::to_owned),
            from: view_text(shown.from),
            agent: owner.log.actor_name(shown.by.actor).map(str::to_owned),
            request: name_text(shown.by.request.0),
            start: version_text(shown.start),
            newest: version_text(shown.newest),
            end: shown.end.map(|end| match end {
                End::GivenUp => SceneEnd::GivenUp,
                End::TakenInto(view) => SceneEnd::TakenInto { view: view_text(view) },
            }),
        });
        views.collect()
    }

    /// The view in which the work of this one goes on: itself while it is open, and otherwise the nearest that is.
    pub fn goes_on_in(&self, view: String) -> String {
        let owner = self.owner();
        view_text(view_of(&view).map_or(View::MAIN, |view| goes_on_in(&owner.log.state().views, view)))
    }

    /// The history of a view, the newest step first. How the project began is the last one.
    pub fn steps(&self, view: String) -> Vec<SceneStep> {
        let Some(view) = view_of(&view) else { return Vec::new() };
        let owner = self.owner();
        let rows = owner.log.rows(view).into_iter().filter_map(|(run, written)| {
            let version = *run.changes.first()?;
            let mut agents: Vec<String> = Vec::new();
            for event in run.changes.iter().rev().filter_map(|change| owner.log.event(*change)) {
                let name = owner.log.actor_name(event.origin.actor);
                if let Some(name) = name.filter(|name| !agents.iter().any(|there| there == name)) {
                    agents.push(name.to_owned());
                }
            }
            Some(SceneStep {
                version: version_text(Some(version)),
                agents,
                request: name_text(owner.log.event(version)?.origin.request.0),
                things: written.iter().map(thing_of).collect(),
                counts: run.counts,
                is_opening: run.before.is_none(),
                is_shown: owner.look.is_some_and(|look| run.changes.contains(&look)),
            })
        });
        rows.collect()
    }

    /// Whether the person looks at a version that the view in front has passed through, so that it can go back to it.
    pub fn can_go_back(&self) -> bool {
        let owner = self.owner();
        owner.look.is_some_and(|look| owner.log.has(owner.log.state().front, look))
    }

    /// Which of these versions the log does not have, so that nobody can look at them. A conversation can come without the
    /// history it was held over.
    pub fn missing(&self, versions: Vec<String>) -> Vec<String> {
        let owner = self.owner();
        let is_held = |version: &String| unhex(version).is_some_and(|version| owner.log.event(version).is_some());
        versions.into_iter().filter(|version| !is_held(version)).collect()
    }

    /// Turns the person's screen to a view, at its newest version.
    pub fn show(&self, view: String) -> Result<SceneAnswer, SceneFault> {
        let Some(view) = view_of(&view) else { return Ok(SceneAnswer::Refused) };
        let mut owner = self.owner();
        let who = owner.person();
        let came = owner.ask(who, Ask::Show { view })?;
        if came == SceneAnswer::Done {
            owner.look = None;
            owner.turn_page();
        }
        Ok(came)
    }

    /// Shows the person another version, or the newest one again with `None`. It changes nothing in the scene.
    pub fn look(&self, version: Option<String>) -> Result<SceneAnswer, SceneFault> {
        let mut owner = self.owner();
        let look = version.as_deref().and_then(unhex).filter(|version| owner.log.event(*version).is_some());
        if look.is_none() && version.is_some() {
            return Ok(SceneAnswer::Refused);
        }
        owner.lift()?;
        owner.look = look.filter(|_| look != owner.newest(owner.log.state().front));
        owner.turn_page();
        Ok(SceneAnswer::Done)
    }

    /// Goes back to an earlier version of a view, as one step of Undo. An agent names in `seen` the version of which it
    /// was shown everything. When it is `None` the person asks.
    pub fn restore(
        &self,
        by: Option<SceneAgent>,
        view: String,
        to: String,
        seen: Option<String>,
    ) -> Result<SceneAnswer, SceneFault> {
        let mut owner = self.owner();
        let (Some(who), Some(view), Some(to)) = (owner.who(by), view_of(&view), unhex(&to)) else {
            return Ok(SceneAnswer::Refused);
        };
        let base = match seen {
            Some(seen) => unhex(&seen),
            None if who.actor == Actor::PERSON => owner.newest(view),
            None => None,
        };
        let ask = Ask::Restore { view, to: Some(to), base };
        if base.is_none() || ![base, Some(to)].into_iter().flatten().all(|version| owner.log.event(version).is_some()) {
            return Ok(SceneAnswer::Refused);
        }
        owner.ask(who, ask)
    }

    /// Starts an alternative from a version of a view, or from its newest one. The screen stays where it is.
    pub fn fork(
        &self,
        by: Option<SceneAgent>,
        view: String,
        name: String,
        at: Option<String>,
    ) -> Result<SceneAnswer, SceneFault> {
        let mut owner = self.owner();
        let (Some(who), Some(view)) = (owner.who(by), view_of(&view)) else { return Ok(SceneAnswer::Refused) };
        let at = match at.map(|at| unhex(&at).filter(|at| owner.log.event(*at).is_some())) {
            None => None,
            Some(None) => return Ok(SceneAnswer::Refused),
            Some(known) => Some(known),
        };
        // What the person looks at can have landed in another view than the one in front.
        let landed = at.flatten().filter(|at| !owner.log.has(view, *at)).and_then(|at| owner.log.event(at));
        let view = landed.map_or(view, |event| event.view);
        owner.ask_with(who, Ask::Fork { view, at }, Vec::new(), Some(name))
    }

    /// Ends the work in an alternative. It can still be looked at, taken in, and used as the start of another.
    pub fn close(&self, by: Option<SceneAgent>, view: String) -> Result<SceneAnswer, SceneFault> {
        let mut owner = self.owner();
        let (Some(who), Some(view)) = (owner.who(by), view_of(&view)) else { return Ok(SceneAnswer::Refused) };
        owner.ask(who, Ask::Close { view })
    }

    /// Takes an alternative into the nearest view up its line whose work goes on, which the answer names. Only the person
    /// can do it regardless of a conflict.
    pub fn adopt(&self, by: Option<SceneAgent>, view: String, regardless: bool) -> Result<SceneAnswer, SceneFault> {
        let mut owner = self.owner();
        let (Some(who), Some(source)) = (owner.who(by), view_of(&view)) else { return Ok(SceneAnswer::Refused) };
        owner.take(who, source, regardless, &[])
    }

    // Agents

    /// An agent begins to work, under a name for people to read. The app keeps the one it gets, which no later agent has.
    /// It may do nothing but look until [`SceneHost::grant`] says so.
    pub fn admit(&self, name: String) -> Result<String, SceneFault> {
        let mut owner = self.owner();
        let actor = Actor(owner.name());
        owner.log.admit(actor, name)?;
        Ok(name_text(actor.0))
    }

    /// Lets an agent do something in one view, or with `None` in every view and those that are started later.
    pub fn grant(&self, agent: String, right: SceneRight, view: Option<String>) -> Result<SceneAnswer, SceneFault> {
        self.allow(&agent, right, view, true)
    }

    /// Takes a right back. For one view it leaves the agent the right on the others.
    pub fn revoke(&self, agent: String, right: SceneRight, view: Option<String>) -> Result<SceneAnswer, SceneFault> {
        self.allow(&agent, right, view, false)
    }

    /// An agent stops. Nothing it asks from now on is granted.
    pub fn dismiss(&self, agent: String) -> Result<SceneAnswer, SceneFault> {
        let Some(actor) = name_of(&agent) else { return Ok(SceneAnswer::Refused) };
        let mut owner = self.owner();
        let who = owner.person();
        owner.ask(who, Ask::End(Actor(actor)))
    }

    /// The name of a message of the person. All that agents do for one message is one step of Undo, as long as the
    /// person does nothing in between.
    pub fn new_request(&self) -> String {
        name_text(self.owner().name())
    }

    /// A name for an item that is to be added.
    pub fn new_item(&self) -> String {
        item_text(Item(self.owner().name()))
    }

    /// A change by an agent, or by the person when none is named, who looked at `version` and worked this out from `read`
    /// and from what it writes. It is refused when any of that reads otherwise now.
    ///
    /// An agent's change also has to be `tested`: cameras have built the newest version with it, where nobody sees that. So
    /// no agent can take away a shape that is there. Between this look at the cameras and the landing nothing can happen,
    /// because both have the same owner.
    pub fn propose(
        &self,
        by: Option<SceneAgent>,
        view: String,
        version: String,
        read: Vec<SceneThing>,
        change: SceneChange,
        tested: SceneTest,
    ) -> Result<SceneAnswer, SceneFault> {
        let mut owner = self.owner();
        let is_agents = by.is_some();
        let (Some(who), Some(view), Some(base)) = (owner.who(by), view_of(&view), unhex(&version)) else {
            return Ok(SceneAnswer::Refused);
        };
        if owner.log.event(base).is_none() {
            return Ok(SceneAnswer::Refused);
        }
        let Some((mut writes, mut contents)) = writes(change) else { return Ok(SceneAnswer::Refused) };
        let Some(read) = read.iter().map(register).collect::<Option<Vec<Register>>>() else {
            return Ok(SceneAnswer::Refused);
        };
        let listed = read.contains(&Register::Items).then(|| owner.listed(Some(base)));
        let written = writes.iter().map(|(register, _)| register.clone());
        let read = read.into_iter().filter(|register| *register != Register::Items);
        // What it says about an item it says of one that is there.
        let of = writes.iter().filter_map(|(register, _)| shown_by(register));
        let mut reads = owner.seen(Some(base), written.chain(of).chain(read));
        if is_agents && let Some(answer) = self.withheld(&owner, view, &writes, tested) {
            return Ok(answer);
        }
        if !owner.copies_land(is_agents, view, &writes, &contents) {
            return Ok(SceneAnswer::Refused);
        }
        owner.add_own_lines(view, &mut writes, &mut contents);
        for lock in owner.seen(Some(base), writes.iter().map(|(register, _)| register.clone())) {
            if !reads.contains(&lock) {
                reads.push(lock);
            }
        }
        owner.ask_with(who, Ask::Propose { view, base: Some(base), reads, listed, writes }, contents, None)
    }

    // What is drawn

    /// A screen or a room is there, and shows what the person has in front of them.
    pub fn open_surface(&self, name: u32) {
        let mut owner = self.owner();
        if owner.is_taken(name) {
            return;
        }
        owner.surfaces.push(name);
        let page = Arc::clone(&owner.page);
        let items = items(&page.registers());
        let work = owner.view.make(name, Kind::Screen, page, items);
        owner.went_on(work);
    }

    /// A surface for an agent, which shows `view` as it is recorded, whatever the person turns to and without what their
    /// hand is doing. `name` is no other surface's and no camera's. `false` when there is no such view. A view whose work
    /// has ended goes on being shown as it was then.
    pub fn open_surface_in(&self, name: u32, view: String) -> bool {
        let mut owner = self.owner();
        let there = view_of(&view).filter(|view| find_view(&owner.log.state().views, *view).is_some());
        let Some(view) = there.filter(|_| !owner.is_taken(name)) else { return false };
        let desk = owner.desk(view);
        let page = Arc::clone(&desk.page);
        owner.desks.insert(name, desk);
        let items = items(&page.registers());
        let work = owner.view.make(name, Kind::Screen, page, items);
        owner.went_on(work);
        true
    }

    pub fn close_surface(&self, name: u32) {
        let mut owner = self.owner();
        if owner.desks.remove(&name).is_some() || owner.surfaces.contains(&name) {
            owner.surfaces.retain(|there| *there != name);
            owner.drew.remove(&name);
            owner.told.retain(|(surface, _), _| *surface != name);
            let work = owner.view.close(name);
            owner.went_on(work);
        }
    }

    /// The work that began, if any. Run it and hand it to [`SceneHost::finish`]. There is one at a time.
    pub fn next_job(&self) -> Option<Arc<SceneJob>> {
        let work = self.owner().next.take()?;
        Some(Arc::new(SceneJob {
            engine: Arc::clone(&self.engine),
            work: Mutex::new(Some(work)),
            done: Mutex::default(),
        }))
    }

    /// A job was run.
    pub fn finish(&self, job: Arc<SceneJob>) {
        let Some(mut done) = lock(&job.done).take() else { return };
        let mut owner = self.owner();
        match &mut done {
            Done::Export(name, file) => {
                let file = std::mem::replace(file, Ok(Vec::new()));
                owner.exported.insert(*name, file);
            }
            Done::Build(built) => {
                owner.made += built.made.len() as u32;
                // Only the newest build says why a shape of it is not there.
                let passing = built.failed.iter().filter(|not_made| not_made.passing);
                owner.cut_short.extend(passing.map(|not_made| (not_made.shape, not_made.reason.to_string())));
                let made: Vec<ShapeKey> = built.made.iter().map(|(shape, _)| *shape).collect();
                owner.cut_short.retain(|shape, _| !made.contains(shape));
            }
            Done::Look { item, looked, .. } => {
                if let (true, Err(reason)) = (looked.passing, &looked.look.model) {
                    owner.stumbled.insert(*item, (looked.under.clone(), reason.clone()));
                } else {
                    owner.stumbled.remove(item);
                }
            }
        }
        let work = owner.view.done(done);
        owner.went_on(work);
    }

    /// Meshes that no surface shows any more. The app lets go of them before it fetches those of a new drawing.
    pub fn take_gone(&self) -> Vec<u64> {
        std::mem::take(&mut self.owner().gone)
    }

    /// Moves a mesh to the app, which keeps it until [`SceneHost::take_gone`] names it.
    pub fn take_mesh(&self, key: u64) -> Option<PartMesh> {
        let (shape, region) = self.owner().coming.remove(&key)?;
        shape.regions.get(region).map(|region| region.mesh.clone())
    }

    /// What a surface draws now.
    pub fn draw(&self, name: u32) -> SceneDrawing {
        let mut owner = self.owner();
        let drawings = owner.view.drawings(name);
        let mut troubles = Vec::new();
        let mut last: HashMap<Item, (Trouble, String)> = HashMap::new();
        for drawing in &drawings {
            if let (Some(trouble), Some(page)) = (drawing.trouble, owner.page_on(name)) {
                let known = owner.told.get(&(name, drawing.item)).filter(|(there, _)| *there == trouble);
                let told = self.trouble(&owner, page, drawing.item, trouble).or_else(|| known.map(|(_, told)| told.clone()));
                if let Some(told) = &told {
                    last.insert(drawing.item, (trouble, told.clone()));
                }
                let told = told.unwrap_or_else(|| UNSAID.to_owned());
                // One thing alone needs no name.
                troubles.push(if drawings.len() == 1 { told } else { format!("“{}”: {told}", owner.called(page, drawing.item)) });
            }
        }
        let drew: Drew = drawings
            .iter()
            .filter_map(|drawing| {
                let model = drawing.draws.as_ref()?.look.model.as_ref().ok()?;
                Some((drawing.item, Arc::clone(model)))
            })
            .collect();
        // What was made is counted once, for a screen.
        let made = if owner.cameras.contains_key(&name) { 0 } else { std::mem::take(&mut owner.made) };
        let build = (!drew.is_empty()).then(|| {
            let build = compose(&drawings, &owner.card, &|item| {
                owner.page_on(name).map(|page| owner.called(page, item)).unwrap_or_default()
            });
            let shapes: BTreeSet<ShapeKey> = drew.iter().flat_map(|(_, model)| model.shapes()).collect();
            let reused_parts = (shapes.len() as u32).saturating_sub(made);
            Build { rebuilt_parts: made, reused_parts, ..build }
        });
        owner.told.retain(|(surface, _), _| *surface != name);
        owner.told.extend(last.into_iter().map(|(item, told)| ((name, item), told)));
        owner.turn += 1;
        let turn = owner.turn;
        owner.drew.entry(name).or_default().push((turn, drew));
        let older = drawings.iter().filter(|drawing| drawing.trouble.is_some()).map(|drawing| item_text(drawing.item));
        let older = older.collect();
        let unsettled = owner.view.unsettled(name);
        let page = owner.page_on(name);
        let building = unsettled.iter().filter_map(|item| page.map(|page| owner.called(page, *item))).collect();
        SceneDrawing { turn, build, troubles, older, building, settled: unsettled.is_empty() }
    }

    /// What the joints do of each thing that a surface draws now. A thing is left out where no hand can work one.
    pub fn poses(&self, name: u32) -> Vec<ItemPoses> {
        let of = |drawing: &crate::scene_view::Drawing| {
            let model = drawing.draws.as_ref()?.look.model.as_ref().ok()?;
            let poses = Poses::new(Arc::clone(model.linkage.as_ref()?), drawing.item, &stands(drawing, model))?;
            Some(ItemPoses { item: (drawing.item != Item::FIRST).then(|| item_text(drawing.item)), poses: Arc::new(poses) })
        };
        self.owner().view.drawings(name).iter().filter_map(of).collect()
    }

    /// The surface's picture shows this drawing, and no older one can be seen in it any more.
    pub fn shows(&self, name: u32, turn: u64) {
        let mut owner = self.owner();
        let Some(drew) = owner.drew.get_mut(&name) else { return };
        drew.retain(|(there, _)| *there >= turn);
        // Also one that was taken and replaced between two drawings, so that none ever had it.
        for (item, model) in owner.view.seen(name) {
            let still = owner.drew.get(&name).into_iter().flatten().flat_map(|(_, drew)| drew);
            if !still.into_iter().any(|(there, shown)| *there == item && shown.same_shape(&model)) {
                let work = owner.view.left_picture(name, item, model);
                owner.went_on(work);
            }
        }
    }

    /// The graphics card had no room for these meshes. The surfaces go back to what they showed.
    pub fn did_not_fit(&self, meshes: Vec<u64>) {
        let mut owner = self.owner();
        let refused = owner
            .card
            .iter()
            .filter(|(key, known)| (0..known.regions()).any(|region| meshes.contains(&key.mesh_key(region))));
        let refused: Vec<ShapeKey> = refused.map(|(key, _)| *key).collect();
        for key in &refused {
            // The card never had them whole. The app drops what it has of them.
            let regions = owner.card.remove(key).map_or(0, |known| known.regions());
            for region in 0..regions {
                owner.coming.remove(&key.mesh_key(region));
                owner.gone.push(key.mesh_key(region));
            }
        }
        let work = owner.view.did_not_fit(refused);
        owner.went_on(work);
    }

    // What the model says

    /// What the person can change in the model. `None` when the text cannot be read.
    pub fn controls(&self) -> Option<Vec<Parameter>> {
        self.controls_of(Arc::clone(&self.owner().page), Item::FIRST)
    }

    /// What can be changed in one item of a version, or of what is on the screen. `None` when its text cannot be read, or
    /// it is not there.
    pub fn controls_of_item(&self, item: String, version: Option<String>) -> Option<Vec<Parameter>> {
        let nothing = SceneChange { files: Vec::new(), start: None, values: Vec::new(), items: Vec::new() };
        let page = match version {
            Some(version) => Arc::new(self.owner().laid_over(&version, nothing)?),
            None => Arc::clone(&self.owner().page),
        };
        self.controls_of(page, item_of(&item)?)
    }

    /// What takes the first item out of a version: `next` becomes the first, as it is and where it stands. `None`
    /// when that is not there, because a project always starts with something.
    pub fn without_first(&self, version: String, next: String) -> Option<SceneChange> {
        let mut change = SceneChange { files: Vec::new(), start: None, values: Vec::new(), items: Vec::new() };
        let owner = self.owner();
        let page = owner.laid_over(&version, change.clone())?;
        let registers = page.registers();
        let next = item_of(&next).filter(|item| *item != Item::FIRST && items(&registers).contains(item))?;
        let first = item_text(Item::FIRST);
        for property in [Property::Model, Property::Place, Property::Material, Property::Name] {
            let value = page.value(&Register::Property { item: next, property });
            if moves_up(property) == Register::Start {
                let Some(Value::Text(path)) = value else { return None };
                change.start = Some(path);
                continue;
            }
            let says = match (property, value) {
                (_, Some(Value::Place(rows))) => SceneTrait::Place { rows: Some(rows.map(Number::get).to_vec()) },
                (_, Some(Value::Finish(finish))) => SceneTrait::Finish { finish: Some(finish.into()) },
                (Property::Place, _) => SceneTrait::Place { rows: None },
                (Property::Material, _) => SceneTrait::Finish { finish: None },
                // Without a name it would go by the project's.
                _ => SceneTrait::Name { name: Some(owner.called(&page, next)) },
            };
            change.items.push(SceneItemChange { item: first.clone(), change: says });
        }
        let value_of = |item, name: &str| match page.value(&Register::Parameter { item, name: name.to_owned() }) {
            Some(Value::Text(literal)) => Some(literal),
            _ => None,
        };
        let names = registers.iter().filter_map(|register| match register {
            Register::Parameter { item, name } if *item == next || *item == Item::FIRST => Some(name.clone()),
            _ => None,
        });
        for name in names.collect::<BTreeSet<String>>() {
            let literal = value_of(next, &name);
            if literal != value_of(Item::FIRST, &name) {
                change.values.push(SceneValue { name, literal });
            }
        }
        change.items.push(SceneItemChange { item: item_text(next), change: SceneTrait::There { is: false } });
        Some(change)
    }

    /// The same for the model that a surface shows, which an agent may have to itself. `None` also without the surface.
    pub fn controls_on(&self, name: u32) -> Option<Vec<Parameter>> {
        let page = self.owner().page_on(name).cloned();
        self.controls_of(page?, Item::FIRST)
    }

    /// Measures the first item as it would be exported. It takes as long as a build, and belongs where the jobs run.
    pub fn inspect(&self, expected: Option<Expectation>) -> Result<Inspection, EngineError> {
        let page = Arc::clone(&self.owner().page);
        self.engine.inspect(&(page as Arc<dyn Reading>), Item::FIRST, expected.as_ref(), None, false)
    }

    /// The same for the model that a surface shows. `None` without the surface.
    pub fn inspect_on(&self, name: u32, expected: Option<Expectation>) -> Result<Option<Inspection>, EngineError> {
        let Some(page) = self.owner().page_on(name).cloned() else { return Ok(None) };
        self.engine.inspect(&(page as Arc<dyn Reading>), Item::FIRST, expected.as_ref(), None, false).map(Some)
    }

    /// The same for the first item of `version` with other values laid over it, which are recorded nowhere. What the person
    /// does meanwhile is not in it. `None` when there is no such version. [`crate::protocol::needs_joined_check`] says whether
    /// the parts are `joined`, which judging it for how it is made needs.
    pub fn inspect_at(
        &self,
        version: String,
        values: Vec<SceneValue>,
        expected: Option<Expectation>,
        ways: Option<Ways>,
        joined: bool,
    ) -> Result<Option<Inspection>, EngineError> {
        let laid = SceneChange { files: Vec::new(), start: None, values, items: Vec::new() };
        let Some(page) = self.owner().laid_over(&version, laid).map(Arc::new) else { return Ok(None) };
        self.engine.inspect(&(page as Arc<dyn Reading>), Item::FIRST, expected.as_ref(), ways.as_ref(), joined).map(Some)
    }

    /// Runs `text` as a question about the model in the file `about` of `version`, or about the first item when that is
    /// `None`, and gives what it answers in at most [`ANSWER`] bytes. It is a script in the language of that file and stands
    /// beside it, so it can use everything the file has. It is recorded nowhere, so whatever it says the model stays as it
    /// is. `None` when there is no such version.
    pub fn ask_at(&self, version: String, about: Option<String>, text: String) -> Result<Option<String>, EngineError> {
        let nothing = || SceneChange { files: Vec::new(), start: None, values: Vec::new(), items: Vec::new() };
        let Some(page) = self.owner().laid_over(&version, nothing()).map(Arc::new) else { return Ok(None) };
        let start = match page.value(&Register::Start) {
            Some(Value::Text(start)) => start,
            _ => return Ok(None),
        };
        let about = about.unwrap_or_else(|| start.clone());
        let values = if about == start { values_of(&page, Item::FIRST) } else { Vec::new() };
        let ending = about.rsplit_once('.').map_or("", |(_, ending)| ending);
        let is_free = |path: &String| page.value(&Register::File(path.clone())).is_none();
        let named = |number: u32| match folder(&about) {
            "" => format!("question{number}.{ending}"),
            folder => format!("{folder}/question{number}.{ending}"),
        };
        let Some(path) = (1..).map(named).find(is_free) else { return Ok(None) };
        let laid = SceneChange { files: vec![ProjectFile { path: path.clone(), bytes: Some(text.into_bytes()) }], ..nothing() };
        let Some(page) = self.owner().laid_over(&version, laid).map(Arc::new) else { return Ok(None) };
        let lines = self.engine.ask(&(page as Arc<dyn Reading>), &path, &about, &values)?;
        Ok(Some(capped(&lines.join("\n"), ANSWER)))
    }

    /// Proves or refuses claims about the first item of `version` ([`crate::Engine::check_claims`]). `None` when there is no such
    /// version.
    pub fn check_claims_at(&self, version: String, claims: Vec<Claim>, everywhere: bool) -> Result<Option<Vec<CheckedClaim>>, EngineError> {
        let nothing = SceneChange { files: Vec::new(), start: None, values: Vec::new(), items: Vec::new() };
        let Some(page) = self.owner().laid_over(&version, nothing).map(Arc::new) else { return Ok(None) };
        self.engine.check_claims(&(page as Arc<dyn Reading>), Item::FIRST, &claims, everywhere).map(Some)
    }

    /// What each part of the first item of `version` weighs. `None` when there is no such version.
    pub fn weigh_at(&self, version: String, ways: Ways) -> Result<Option<Weighing>, EngineError> {
        let nothing = SceneChange { files: Vec::new(), start: None, values: Vec::new(), items: Vec::new() };
        let Some(page) = self.owner().laid_over(&version, nothing).map(Arc::new) else { return Ok(None) };
        self.engine.weigh(&(page as Arc<dyn Reading>), Item::FIRST, &ways).map(Some)
    }

    /// What there is to buy and to make for all items of `version`, with what its `bom.json` says. `None` when there is no such
    /// version. It measures every piece.
    pub fn bom_at(&self, version: String, design: Design) -> Result<Option<BomList>, EngineError> {
        self.bom_of(&version, design, |project, store, stop| bom::list(project, store, stop))
    }

    /// What `bom.json` is to hold when this is said of `version` ([`BomSaid`]). Nothing is changed by it. `None` when there is no such
    /// version.
    pub fn bom_say(&self, version: String, design: Design, edits: Vec<BomEdit>) -> Result<Option<BomSaid>, EngineError> {
        self.bom_of(&version, design, |project, _, _| Ok(bom::say(project, &edits)))
    }

    /// What `bom.json` still says of pieces that `before` has and `after` has no more, such as `piece:/Lid (to “Shed saw”)`: they
    /// were taken away, or are called something else. `None` while some of `after` cannot be looked at, so that nobody can say.
    pub fn bom_lost(&self, before: String, after: String) -> Result<Option<Vec<String>>, EngineError> {
        // How parts are made says nothing about what they are called.
        let design = Design::Realistic;
        self.bom_of(&before, design, |before, _, _| Ok(before.clone())).and_then(|before| {
            let Some(before) = before else { return Ok(Some(Vec::new())) };
            Ok(self.bom_of(&after, design, |after, _, _| Ok(bom::lost(&before, after)))?.flatten())
        })
    }

    /// The first item of `version` as two kernels make it. `None` when there is no such version. It can take a minute.
    pub fn second_opinion_at(&self, version: String) -> Result<Option<SecondOpinion>, EngineError> {
        let nothing = SceneChange { files: Vec::new(), start: None, values: Vec::new(), items: Vec::new() };
        let Some(page) = self.owner().laid_over(&version, nothing).map(Arc::new) else { return Ok(None) };
        self.engine.second_opinion(&(page as Arc<dyn Reading>), Item::FIRST).map(Some)
    }

    /// What can be changed in the first item of `version`. `None` when its text cannot be read or there is no such version.
    pub fn controls_at(&self, version: String) -> Option<Vec<Parameter>> {
        let nothing = SceneChange { files: Vec::new(), start: None, values: Vec::new(), items: Vec::new() };
        let page = self.owner().laid_over(&version, nothing).map(Arc::new);
        self.controls_of(page?, Item::FIRST)
    }

    /// What the first item of `version` says of itself for its values. Nothing when its text cannot be read or there is no
    /// such version.
    pub fn facts_at(&self, version: String) -> ModelFacts {
        let nothing = SceneChange { files: Vec::new(), start: None, values: Vec::new(), items: Vec::new() };
        let page = self.owner().laid_over(&version, nothing).map(Arc::new);
        page.and_then(|page| {
            let Some(Value::Text(file)) = page.value(&Register::Start) else { return None };
            let values = values_of(&page, Item::FIRST);
            self.engine.facts(&(page as Arc<dyn Reading>), &file, &values).ok()
        })
        .unwrap_or_default()
    }

    /// Asks for all items as one file. It is a job like the others; [`SceneHost::take_export`] has the file after it.
    pub fn export(&self, format: ExportFormat) -> u64 {
        let mut owner = self.owner();
        owner.exports += 1;
        let (name, reading, title) = (owner.exports, Arc::clone(&owner.page), owner.title.clone());
        let items = items(&reading.registers());
        let work = owner.view.export(Export { name, reading, items, format, title });
        owner.went_on(work);
        name
    }

    /// The file of an export, once, or `None` while it is not done.
    pub fn take_export(&self, name: u64) -> Result<Option<Vec<u8>>, EngineError> {
        self.owner().exported.remove(&name).transpose()
    }

    // Saving

    /// The recorded project, to write into its plain files. Until [`SceneHost::copied`] is called with its version, the
    /// next opening takes a file for the app's own work when it is as this version has it or as it was before.
    pub fn copy(&self) -> Result<ScenePage, SceneFault> {
        let mut owner = self.owner();
        let version = owner.newest(View::MAIN);
        owner.log.begin_copy(version)?;
        let page = owner.recorded_page(View::MAIN);
        Ok(owner.page_of(View::MAIN, None, &page))
    }

    /// The scene as USD, in files that other programs and people can read. They name the project's own files, and nothing
    /// here reads them back. Empty for one model that is as its file says.
    pub fn live_layer(&self, version: String) -> Result<Vec<ProjectFile>, EngineError> {
        let nothing = SceneChange { files: Vec::new(), start: None, values: Vec::new(), items: Vec::new() };
        let (page, title) = {
            let owner = self.owner();
            let Some(page) = owner.laid_over(&version, nothing) else { return Ok(Vec::new()) };
            (Arc::new(page), owner.title.clone())
        };
        let items = items(&page.registers());
        if is_as_its_file(&page, &items) {
            return Ok(Vec::new());
        }
        let items = items.into_iter().map(|item| (item, values_of(&page, item))).collect();
        let files = self.engine.live(&(page as Arc<dyn Reading>), items, &title)?;
        Ok(files.into_iter().map(|(path, bytes)| ProjectFile { path, bytes: Some(bytes.to_vec()) }).collect())
    }

    /// The plain files hold this version now.
    pub fn copied(&self, version: String) -> Result<(), SceneFault> {
        let mut owner = self.owner();
        let Some(version) = unhex(&version).filter(|version| owner.log.event(*version).is_some()) else {
            return Ok(());
        };
        let held = owner.values_in(Some(version));
        Ok(owner.log.end_copy(Some(version), plain(held.into_iter()))?)
    }

    /// Puts one piece of finished geometry on disk. Call it in quiet moments until it answers false.
    pub fn save_next(&self) -> bool {
        self.engine.write_next()
    }

    /// Deletes the stored geometry used longest ago, down to a share of the disk. `free` is what the system says is free.
    pub fn tidy(&self, free: u64) {
        let mut owner = self.owner();
        let work = owner.view.tidy(free);
        owner.went_on(work);
    }

    /// Gives back what can be read from the disk again. Called when memory is short, or when nobody sees the project.
    pub fn save_memory(&self) {
        self.engine.save_memory();
    }

    /// Ends the running job at its next step, and refuses later ones.
    pub fn stop(&self) {
        self.engine.stop();
    }
}

impl SceneHost {
    /// Does something with the models, the facts and the pins of `version`.
    fn bom_of<T: Send>(
        &self,
        version: &str,
        design: Design,
        work: impl FnOnce(&bom::Project, Option<&Store>, &Stop) -> Result<T, EngineError> + Send,
    ) -> Result<Option<T>, EngineError> {
        let nothing = SceneChange { files: Vec::new(), start: None, values: Vec::new(), items: Vec::new() };
        let (page, title) = {
            let owner = self.owner();
            let Some(page) = owner.laid_over(version, nothing).map(Arc::new) else { return Ok(None) };
            (page, owner.title.clone())
        };
        let items = items(&page.registers());
        let called = |item| called(&title, &page, item);
        self.engine.bom(&(Arc::clone(&page) as Arc<dyn Reading>), &items, &called, design, work).map(Some)
    }

    fn owner(&self) -> MutexGuard<'_, Owner> {
        lock(&self.owner)
    }

    /// The file is read without the lock.
    fn content_at(&self, address: Address) -> Option<Vec<u8>> {
        let contents = self.owner().log.contents();
        contents.read(address)
    }

    fn controls_of(&self, page: Arc<Page>, item: Item) -> Option<Vec<Parameter>> {
        let file = if item == Item::FIRST { Register::Start } else { Register::Property { item, property: Property::Model } };
        let Some(Value::Text(file)) = page.value(&file) else { return None };
        let values = values_of(&page, item);
        self.engine.controls(&(page as Arc<dyn Reading>), &file, &values).ok()
    }

    fn press(&self, view: &str, at: Option<String>, redo: bool) -> Result<SceneAnswer, SceneFault> {
        let mut owner = self.owner();
        let (who, view) = (owner.person(), view_of(view));
        let at = at.map(|at| unhex(&at));
        let Some(view) = view.filter(|_| at != Some(None)) else { return Ok(SceneAnswer::Refused) };
        owner.ask(who, if redo { Ask::Redo { view, at } } else { Ask::Undo { view, at } })
    }

    fn allow(
        &self,
        agent: &str,
        right: SceneRight,
        view: Option<String>,
        gives: bool,
    ) -> Result<SceneAnswer, SceneFault> {
        let view = match view.map(|view| view_of(&view)) {
            None => None,
            Some(None) => return Ok(SceneAnswer::Refused),
            named => named.flatten(),
        };
        let Some(actor) = name_of(agent).map(Actor) else { return Ok(SceneAnswer::Refused) };
        let right = match right {
            SceneRight::Fork => Right::Fork,
            SceneRight::Write => Right::Write,
            SceneRight::Close => Right::Close,
        };
        let mut owner = self.owner();
        let who = owner.person();
        owner.ask(who, Ask::Allow(Row { actor, right, view, gives }))
    }

    /// Why a thing has no shape. `None` while nobody has looked at it as the page has it.
    fn trouble(&self, owner: &Owner, page: &Arc<Page>, item: Item, trouble: Trouble) -> Option<String> {
        let reading = Arc::clone(page) as Arc<dyn Reading>;
        let looked = || self.engine.check(&reading, item);
        match trouble {
            Trouble::Mistake => looked().and_then(|looked| looked.look.model.err()).or_else(|| {
                // A look that was cut short is not in the store. It counts as long as all that it read is as it was.
                let (under, reason) = owner.stumbled.get(&item)?;
                under.iter().all(|(register, value)| page.value(register) == *value).then(|| reason.clone())
            }),
            Trouble::CannotBeMade => looked().and_then(|looked| {
                looked.look.shapes().into_iter().find_map(|shape| match self.engine.shape(shape) {
                    Some(Mended::Failure(reason)) => Some(reason.to_string()),
                    _ => None,
                })
            }),
            Trouble::NoRoom => Some("This model needs more memory than the app may use".to_owned()),
            Trouble::CutShort => looked().and_then(|looked| {
                looked.look.shapes().into_iter().find_map(|shape| owner.cut_short.get(&shape).cloned())
            }),
        }
    }
}

impl Owner {
    /// A view as it is recorded, without the hand.
    fn recorded_page(&self, view: View) -> Page {
        let recorded = Arc::new(self.recorded(view));
        Page { recorded, hand: Vec::new(), contents: self.log.contents() }
    }

    /// Takes in the plain files as they are found when the project is opened, and what the person had under their hand when
    /// the app was stopped, as a step called `left`.
    ///
    /// What came from outside is worked out against the scene as it is recorded, before that drag is. The drag lands first,
    /// so the work from outside is on top of it and both are in the history. Only a scene with no event at all begins with
    /// the plain files, and the drag comes after them.
    fn take_in(&mut self, found: SceneChange, left: Step) -> Result<(), SceneFault> {
        let recorded = self.newest(View::MAIN);
        let copied = self.log.copied();
        let Some((found, contents)) = writes(found) else { return Ok(self.log.sit_down(left)?) };
        let mut writes = if recorded.is_none() {
            // The scene begins with them, unless there was one and all of it is gone.
            self.has_lost |= copied.is_some();
            let found = found.iter().filter_map(|(register, value)| Some((register.clone(), value.clone()?)));
            outside(&[], &plain(found))
        } else {
            for (address, bytes) in contents.iter().map(|bytes| (address_of(bytes), bytes)) {
                if found.iter().any(|(register, value)| {
                    *value == Some(Value::Content(address)) && self.log.read_at(recorded, register) == *value
                }) {
                    self.log.mend_content(bytes);
                }
            }
            let is_held = |version: &Version| version.is_none_or(|version| self.log.event(version).is_some());
            let usable = copied.clone().filter(|Copied { done, begun }| {
                done.iter().map(|(version, _)| version).chain(begun).all(is_held)
            });
            // A log that lost its end, to damage or to an older backup, knows less than the files that were written from it.
            self.has_lost |= copied.is_some() && usable.is_none();
            let listed = usable.unwrap_or_else(|| {
                // Nothing says where the files came from, so they count as written from the scene as it is recorded. That is
                // written down before the drag is, or a stop in between would make the drag look like work from outside.
                let held = plain(self.recorded(View::MAIN).into_iter());
                Copied { done: Some((recorded, held)), begun: Vec::new() }
            });
            if self.log.copied() != Some(listed.clone()) {
                let _ = self.log.set_copied(listed.clone());
            }
            let found = plain(found.iter().filter_map(|(register, value)| Some((register.clone(), value.clone()?))));
            let done = listed.done.map(|(_, held)| held).unwrap_or_default();
            let begun: Vec<_> =
                listed.begun.into_iter().map(|version| plain(self.values_in(version).into_iter())).collect();
            let mut writes = outside(&done, &found);
            // Where the app was stopped while it wrote them, some are as they were and some are written already.
            writes.retain(|(register, value)| {
                !begun.iter().any(|copy| {
                    let there = copy.iter().find(|(there, _)| there == register).map(|(_, there)| there);
                    value.as_ref().map_or(there.is_none(), |value| holds(register, there, value))
                })
            });
            writes
        };
        writes.retain(|(register, value)| {
            let held = self.log.read_at(recorded, register);
            value.as_ref().map_or(held.is_some(), |value| !holds(register, held.as_ref(), value))
        });
        if recorded.is_some() {
            self.log.sit_down(left)?;
        }
        let mut has_landed = true;
        if !writes.is_empty() {
            let base = self.newest(View::MAIN);
            let reads = self.seen(base, writes.iter().map(|(register, _)| register.clone()));
            let (who, fresh) = (self.person(), self.fresh());
            let came = self.log.take_in(
                who,
                Ask::Propose { view: View::MAIN, base, reads, listed: None, writes },
                contents,
                fresh,
            )?;
            has_landed = matches!(came.answer, Answer::Landed { .. } | Answer::Unchanged { .. });
        }
        if recorded.is_none() {
            self.log.sit_down(left)?;
        }
        // The list says what the files hold now, whatever it said before, so a later opening does not take the same in
        // again. Without room for it now it is written before the next record is.
        let found = plain(found.into_iter().filter_map(|(register, value)| Some((register, value?))));
        let version = self.newest(View::MAIN);
        if has_landed && version.is_some() && self.log.copied().is_none_or(|Copied { done, begun }| {
            !begun.is_empty() || done.is_none_or(|(_, held)| held != found)
        }) {
            self.log.owe_copied(Copied { done: Some((version, found)), begun: Vec::new() });
        }
        Ok(())
    }
}
