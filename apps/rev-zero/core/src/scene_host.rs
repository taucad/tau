//! One project's scene for the app: its history, its engine and what is on the screen, behind one object.
//!
//! The app has one owner of it, an actor with a thread of its own. After every call it asks for the work that began
//! ([`SceneHost::next_job`]), runs that on another thread and hands it back ([`SceneHost::finish`]). So a change is never
//! kept waiting by a build. No call belongs on the main thread, because recording a change waits for the disk.
//!
//! Nothing is decided here. [`SceneLog`] answers every ask and [`SceneView`] says what is drawn; this file puts the
//! app's words for things into theirs.

mod camera;

pub use camera::{SceneBox, SceneLandmark, SceneSide, SceneSpot};

use std::collections::{BTreeSet, HashMap};
use std::path::PathBuf;
use std::sync::{Arc, Mutex, MutexGuard, PoisonError};

use crate::engine::{Build, EngineError, ExportFormat, ProjectFile};
use crate::inspect::{Expectation, Inspection};
use crate::kernel::{Shape as BuiltShape, ShapeKey};
use crate::mesh::PartMesh;
use crate::protocol::scene::*;
use crate::scene_build::{Mended, Model, Reading, SceneEngine};
use crate::scene_draw::{CardShape, compose, picture_content};
use crate::scene_log::{Contents, SceneError, SceneLog, address_of};
use crate::scene_view::{Done, Export, OnCard, SceneView, SurfaceName, Trouble, Work};
use crate::source::{Parameter, ParameterOverride};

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
    Value { value: SceneValue },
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
    Done,
    /// Granted, and everything was so already.
    Unchanged,
    /// These read otherwise than when the author looked.
    OutOfDate {
        things: Vec<SceneThing>,
    },
    /// The person's hand is on these. Ask again when it lifts.
    Held {
        things: Vec<SceneThing>,
    },
    /// It could not be right, or whoever asked may not do it.
    Refused,
}

/// A file as it is now. Two with one `content` have the same bytes.
#[derive(uniffi::Record, Clone, Debug, PartialEq, Eq, Hash)]
pub struct SceneFile {
    pub path: String,
    pub content: String,
}

/// The project as it is on the screen, with what is under the person's hand.
#[derive(uniffi::Record, Clone, Debug, PartialEq)]
pub struct ScenePage {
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
            let done = work.run(&self.engine);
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

/// The shapes that one drawing had, by item.
type Drew = Vec<(Item, Arc<Model>)>;

struct Owner {
    log: SceneLog,
    view: SceneView,
    /// Every name in the log is made of this and a count. It is drawn at random for each opening.
    seed: [u8; 32],
    names: u64,
    page: Arc<Page>,
    page_version: Version,
    surfaces: Vec<SurfaceName>,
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
    exported: HashMap<u64, Result<Vec<u8>, EngineError>>,
    exports: u64,
    /// Shapes that were made since the last drawing.
    made: u32,
}

/// The scene of one open project.
#[derive(uniffi::Object)]
pub struct SceneHost {
    engine: Arc<SceneEngine>,
    owner: Mutex<Owner>,
}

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

fn item_text(item: Item) -> String {
    format!("{:032x}", item.0)
}

fn item_of(text: &str) -> Option<Item> {
    u128::from_str_radix(text, 16).ok().filter(|_| text.len() == 32).map(Item)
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

fn answer(answer: Answer<Register>) -> SceneAnswer {
    let things = |registers: Vec<Register>| registers.iter().map(thing_of).collect();
    match answer {
        Answer::Unchanged { .. } => SceneAnswer::Unchanged,
        Answer::Refused(Refusal::OutOfDate(registers) | Refusal::Conflict(registers)) => {
            SceneAnswer::OutOfDate { things: things(registers) }
        }
        Answer::Refused(Refusal::Held { registers, .. }) => SceneAnswer::Held { things: things(registers) },
        Answer::Refused(Refusal::Malformed | Refusal::NotAllowed | Refusal::Closed) => SceneAnswer::Refused,
        Answer::Landed { .. } | Answer::Started { .. } | Answer::Ended { .. } | Answer::Done => SceneAnswer::Done,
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
            SceneTrait::Value { value } => {
                write(Register::Parameter { item, name: value.name }, value.literal.map(Value::Text));
            }
        }
    }
    Some((writes, contents))
}

/// What the plain files hold of a scene: the files, the starting file and the first item's values.
fn is_plain(register: &Register) -> bool {
    matches!(register, Register::File(_) | Register::Start | Register::Parameter { item: Item::FIRST, .. })
}

fn plain(entries: impl Iterator<Item = (Register, Value)>) -> Vec<(Register, Value)> {
    let mut plain: Vec<_> = entries.filter(|(register, _)| is_plain(register)).collect();
    plain.sort_by(|(one, _), (other, _)| one.cmp(other));
    plain
}

impl Owner {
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

    fn newest(&self, view: View) -> Version {
        find_view(&self.log.state().views, view).and_then(|shown| shown.newest)
    }

    fn ask(&mut self, who: Who, ask: Ask<Register, Value>, contents: Vec<Vec<u8>>) -> Result<SceneAnswer, SceneFault> {
        let fresh = self.fresh();
        let reply = self.log.ask(who, ask, contents, fresh);
        // Also after an error: the page is then the one that was there.
        self.turn_page();
        Ok(answer(reply?.answer))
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

    fn propose(&mut self, who: Who, view: View, change: SceneChange) -> Result<SceneAnswer, SceneFault> {
        let Some((mut writes, contents)) = writes(change) else { return Ok(SceneAnswer::Refused) };
        let base = self.newest(view);
        // A value that is there already is no change, and a press of Undo must never seem to do nothing.
        writes.retain(|(register, value)| self.log.read_at(base, register) != *value);
        if writes.is_empty() {
            return Ok(SceneAnswer::Unchanged);
        }
        let reads = self.seen(base, writes.iter().map(|(register, _)| register.clone()));
        self.ask(who, Ask::Propose { view, base, reads, listed: None, writes }, contents)
    }

    fn recorded(&self, view: View) -> HashMap<Register, Value> {
        let Some(shown) = find_view(&self.log.state().views, view) else { return HashMap::new() };
        let registers = shown.winners.iter().map(|(register, _)| register);
        registers.filter_map(|register| Some((register.clone(), self.log.read(view, register)?))).collect()
    }

    fn read_page(&self) -> Page {
        let state = self.log.state();
        let recorded = if self.newest(state.front) == self.page_version {
            Arc::clone(&self.page.recorded)
        } else {
            Arc::new(self.recorded(state.front))
        };
        let draft = state.draft.as_ref().filter(|draft| draft.view == state.front);
        let hand = draft.map(|draft| draft.now.to_vec()).unwrap_or_default();
        Page { recorded, hand, contents: self.log.contents() }
    }

    fn is_taken(&self, name: SurfaceName) -> bool {
        self.surfaces.contains(&name) || self.cameras.contains_key(&name)
    }

    /// Every surface shows the scene as it is now.
    fn turn_page(&mut self) {
        let page = self.read_page();
        let front = self.newest(self.log.state().front);
        if front == self.page_version && page.hand == self.page.hand {
            return;
        }
        self.page_version = front;
        self.page = Arc::new(page);
        let items = items(&self.page.registers());
        let reading = |page: &Arc<Page>| Arc::clone(page) as Arc<dyn Reading>;
        let changed = self.surfaces.iter().map(|name| (*name, reading(&self.page), items.clone())).collect();
        let work = self.view.read(changed);
        self.went_on(work);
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

    fn page_of(&self, view: View, page: &Page) -> ScenePage {
        let text = |register: &Register| match page.value(register) {
            Some(Value::Text(text)) => Some(text),
            _ => None,
        };
        let values = page.registers().into_iter().filter_map(|register| {
            let literal = text(&register)?;
            match register {
                Register::Parameter { item: Item::FIRST, name } => Some(ParameterOverride { name, literal }),
                _ => None,
            }
        });
        let items = items(&page.registers()).into_iter().map(|item| {
            let property = |property| text(&Register::Property { item, property });
            let model = if item == Item::FIRST { text(&Register::Start) } else { property(Property::Model) };
            SceneItem { item: item_text(item), name: property(Property::Name), model: model.unwrap_or_default() }
        });
        ScenePage {
            items: items.collect(),
            version: version_text(self.newest(view)),
            files: self.files(page),
            start: text(&Register::Start).unwrap_or_default(),
            values: values.collect(),
            can_undo: self.log.can_undo(view),
            can_redo: self.log.can_redo(view),
        }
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
    let other = found.iter().filter(|(register, value)| find(copied, register).as_ref() != Some(value));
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
        let log = SceneLog::open(PathBuf::from(folder), left)?;
        let engine = Arc::new(SceneEngine::new(cache_bytes, geometry.map(PathBuf::from), project));
        let contents = log.contents();
        let mut owner = Owner {
            log,
            view: SceneView::new(Arc::clone(&engine)),
            seed: names,
            names: 0,
            page: Arc::new(Page { recorded: Arc::default(), hand: Vec::new(), contents }),
            page_version: None,
            surfaces: Vec::new(),
            cameras: HashMap::new(),
            next: None,
            card: HashMap::new(),
            coming: HashMap::new(),
            gone: Vec::new(),
            turn: 0,
            drew: HashMap::new(),
            exported: HashMap::new(),
            exports: 0,
            made: 0,
        };
        owner.take_in(plain_files)?;
        owner.turn_page();
        Ok(Self { engine, owner: Mutex::new(owner) })
    }

    /// The project as it is on the screen.
    pub fn page(&self) -> ScenePage {
        let owner = self.owner();
        owner.page_of(owner.log.state().front, &owner.page)
    }

    /// The bytes of a [`SceneFile`].
    pub fn content(&self, content: String) -> Option<Vec<u8>> {
        let address = unhex(&content)?;
        self.owner().log.content(address)
    }

    /// The picture behind a path in [`Build::pictures`].
    pub fn picture(&self, path: String) -> Option<Vec<u8>> {
        let page = Arc::clone(&self.owner().page);
        let address = match picture_content(&path) {
            Some(address) => address,
            None => match page.value(&Register::File(path)) {
                Some(Value::Content(address)) => address,
                _ => return None,
            },
        };
        page.contents.read(address)
    }

    // The person's hand

    /// A change that the person made, as one step of Undo. It takes the place of what was there, whatever that was.
    pub fn change(&self, change: SceneChange) -> Result<SceneAnswer, SceneFault> {
        let mut owner = self.owner();
        let (who, front) = (owner.person(), owner.log.state().front);
        // What the hand is on is recorded first, and what is there after that is what this change replaces.
        owner.ask(who, Ask::Lift, Vec::new())?;
        owner.propose(who, front, change)
    }

    /// The person's finger comes down on these.
    pub fn hold(&self, things: Vec<SceneThing>) -> Result<SceneAnswer, SceneFault> {
        let mut owner = self.owner();
        let who = owner.person();
        owner.ask(who, Ask::Hold { registers: things.iter().filter_map(register).collect() }, Vec::new())
    }

    /// The finger gives what it is on other values. Nothing is recorded until it lifts.
    pub fn drag(&self, change: SceneChange) -> Result<SceneAnswer, SceneFault> {
        let mut owner = self.owner();
        let Some((writes, contents)) = writes(change) else { return Ok(SceneAnswer::Refused) };
        let mut came = SceneAnswer::Unchanged;
        for (register, value) in writes {
            let who = owner.person();
            came = owner.ask(who, Ask::Move { register, value }, contents.clone())?;
            if came == SceneAnswer::Refused {
                break;
            }
        }
        Ok(came)
    }

    /// The finger lifts, and what it did is one step of Undo.
    pub fn lift(&self) -> Result<SceneAnswer, SceneFault> {
        let mut owner = self.owner();
        let who = owner.person();
        owner.ask(who, Ask::Lift, Vec::new())
    }

    pub fn undo(&self) -> Result<SceneAnswer, SceneFault> {
        let mut owner = self.owner();
        let (who, view) = (owner.person(), owner.log.state().front);
        owner.ask(who, Ask::Undo { view, at: None }, Vec::new())
    }

    pub fn redo(&self) -> Result<SceneAnswer, SceneFault> {
        let mut owner = self.owner();
        let (who, view) = (owner.person(), owner.log.state().front);
        owner.ask(who, Ask::Redo { view, at: None }, Vec::new())
    }

    // Agents

    /// An agent begins to work on the main view. The app keeps the name it gets, which no later agent has.
    pub fn admit(&self) -> Result<String, SceneFault> {
        let mut owner = self.owner();
        let (who, actor) = (owner.person(), Actor(owner.name()));
        let row = Row { actor, right: Right::Write, view: Some(View::MAIN), gives: true };
        owner.ask(who, Ask::Allow(row), Vec::new())?;
        Ok(format!("{:032x}", actor.0))
    }

    /// An agent stops. Nothing it asks from now on is granted.
    pub fn dismiss(&self, agent: String) -> Result<SceneAnswer, SceneFault> {
        let Ok(actor) = u128::from_str_radix(&agent, 16) else { return Ok(SceneAnswer::Refused) };
        let mut owner = self.owner();
        let who = owner.person();
        owner.ask(who, Ask::End(Actor(actor)), Vec::new())
    }

    /// The name of a message of the person. All that agents do for one message is one step of Undo, as long as the
    /// person does nothing in between.
    pub fn new_request(&self) -> String {
        format!("{:032x}", self.owner().name())
    }

    /// A name for an item that is to be added.
    pub fn new_item(&self) -> String {
        item_text(Item(self.owner().name()))
    }

    /// A change by an agent, which looked at `version` and worked this out from `read` and from what it writes. It is
    /// refused when any of that reads otherwise now.
    pub fn propose(
        &self,
        agent: String,
        request: String,
        version: String,
        read: Vec<SceneThing>,
        change: SceneChange,
    ) -> Result<SceneAnswer, SceneFault> {
        let number = |text: &str| u128::from_str_radix(text, 16).ok();
        let mut owner = self.owner();
        let (Some(actor), Some(request), Some(base)) = (number(&agent), number(&request), unhex(&version)) else {
            return Ok(SceneAnswer::Refused);
        };
        if Actor(actor) == Actor::PERSON || owner.log.event(base).is_none() {
            return Ok(SceneAnswer::Refused);
        }
        let Some((writes, contents)) = writes(change) else { return Ok(SceneAnswer::Refused) };
        let Some(read) = read.iter().map(register).collect::<Option<Vec<Register>>>() else {
            return Ok(SceneAnswer::Refused);
        };
        let listed = read.contains(&Register::Items).then(|| owner.listed(Some(base)));
        let written = writes.iter().map(|(register, _)| register.clone());
        let read = read.into_iter().filter(|register| *register != Register::Items);
        // What it says about an item it says of one that is there.
        let of = writes.iter().filter_map(|(register, _)| shown_by(register));
        let reads = owner.seen(Some(base), written.chain(of).chain(read));
        let newest = owner.newest(View::MAIN);
        let same_items = listed.as_ref().is_none_or(|listed| *listed == owner.listed(newest));
        let is_current = same_items && reads.iter().all(|(register, value)| owner.log.read_at(newest, register) == *value);
        if is_current && writes.iter().all(|write| reads.contains(write)) {
            // What it wants is there already, and a press of Undo must never seem to do nothing.
            return Ok(SceneAnswer::Unchanged);
        }
        let who = Who { actor: Actor(actor), request: Request(request), task: None };
        owner.ask(who, Ask::Propose { view: View::MAIN, base: Some(base), reads, listed, writes }, contents)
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

    pub fn close_surface(&self, name: u32) {
        let mut owner = self.owner();
        if owner.surfaces.contains(&name) {
            owner.surfaces.retain(|there| *there != name);
            owner.drew.remove(&name);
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
            Done::Build(built) => owner.made += built.made.len() as u32,
            Done::Look { .. } => {}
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
        for drawing in &drawings {
            if let Some(trouble) = drawing.trouble {
                troubles.push(self.trouble(&owner.page, drawing.item, trouble));
            }
        }
        let drew: Drew = drawings
            .iter()
            .filter_map(|drawing| {
                let model = drawing.draws.as_ref()?.look.model.as_ref().ok()?;
                Some((drawing.item, Arc::clone(model)))
            })
            .collect();
        let made = std::mem::take(&mut owner.made);
        let build = (!drew.is_empty()).then(|| {
            let build = compose(&drawings, &owner.card);
            let shapes: BTreeSet<ShapeKey> = drew.iter().flat_map(|(_, model)| model.shapes()).collect();
            let reused_parts = (shapes.len() as u32).saturating_sub(made);
            Build { rebuilt_parts: made, reused_parts, ..build }
        });
        owner.turn += 1;
        let turn = owner.turn;
        owner.drew.entry(name).or_default().push((turn, drew));
        SceneDrawing { turn, build, troubles, settled: owner.view.is_settled(name) }
    }

    /// The surface's picture shows this drawing, and no older one can be seen in it any more.
    pub fn shows(&self, name: u32, turn: u64) {
        let mut owner = self.owner();
        let Some(drew) = owner.drew.get_mut(&name) else { return };
        let older: Vec<(u64, Drew)> = drew.extract_if(.., |(there, _)| *there < turn).collect();
        for (item, model) in older.into_iter().flat_map(|(_, drew)| drew) {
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
        let page = Arc::clone(&self.owner().page);
        let Some(Value::Text(start)) = page.value(&Register::Start) else { return None };
        self.engine.controls(&(page as Arc<dyn Reading>), &start).ok()
    }

    /// Measures the first item as it would be exported. It takes as long as a build, and belongs where the jobs run.
    pub fn inspect(&self, expected: Option<Expectation>) -> Result<Inspection, EngineError> {
        let page = Arc::clone(&self.owner().page);
        self.engine.inspect(&(page as Arc<dyn Reading>), Item::FIRST, expected.as_ref())
    }

    /// Asks for all items as one file. It is a job like the others; [`SceneHost::take_export`] has the file after it.
    pub fn export(&self, format: ExportFormat) -> u64 {
        let mut owner = self.owner();
        owner.exports += 1;
        let (name, reading) = (owner.exports, Arc::clone(&owner.page));
        let items = items(&reading.registers());
        let work = owner.view.export(Export { name, reading, items, format });
        owner.went_on(work);
        name
    }

    /// The file of an export, once, or `None` while it is not done.
    pub fn take_export(&self, name: u64) -> Result<Option<Vec<u8>>, EngineError> {
        self.owner().exported.remove(&name).transpose()
    }

    // Saving

    /// The recorded project, to write into its plain files. Until [`SceneHost::copied`] is called with its version, the
    /// next opening takes no notice of what they hold.
    pub fn copy(&self) -> Result<ScenePage, SceneFault> {
        let owner = self.owner();
        owner.log.set_copied(None)?;
        let page = owner.recorded_page();
        Ok(owner.page_of(View::MAIN, &page))
    }

    /// The plain files hold this version now.
    pub fn copied(&self, version: String) -> Result<(), SceneFault> {
        let owner = self.owner();
        let Some(version) = unhex(&version).filter(|version| owner.log.event(*version).is_some()) else {
            return Ok(());
        };
        let set = owner.log.set_in(Some(version)).into_iter();
        let held: Vec<_> = set
            .filter_map(|register| owner.log.read_at(Some(version), &register).map(|value| (register, value)))
            .collect();
        Ok(owner.log.set_copied(Some(&plain(held.into_iter())))?)
    }

    /// Puts one piece of finished geometry on disk. Call it in quiet moments until it answers false.
    pub fn save_next(&self) -> bool {
        self.engine.write_next()
    }

    /// Deletes the stored geometry used longest ago, down to a share of the disk. `free` is what the system says is free.
    pub fn tidy(&self, free: u64) {
        let in_use = self.owner().view.in_use();
        self.engine.tidy(free, &in_use);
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
    fn owner(&self) -> MutexGuard<'_, Owner> {
        lock(&self.owner)
    }

    fn trouble(&self, page: &Arc<Page>, item: Item, trouble: Trouble) -> String {
        let reading = Arc::clone(page) as Arc<dyn Reading>;
        let looked = || self.engine.check(&reading, item);
        let told = match trouble {
            Trouble::Mistake => looked().and_then(|looked| looked.look.model.err()),
            Trouble::CannotBeMade => looked().and_then(|looked| {
                looked.look.shapes().into_iter().find_map(|shape| match self.engine.shape(shape) {
                    Some(Mended::Failure(reason)) => Some(reason.to_string()),
                    _ => None,
                })
            }),
            Trouble::NoRoom => Some("This model needs more memory than the app may use".to_owned()),
            Trouble::CutShort => None,
        };
        told.unwrap_or_else(|| "The model could not be finished. Change something to try again.".to_owned())
    }
}

impl Owner {
    /// The main view as it is recorded, without the hand.
    fn recorded_page(&self) -> Page {
        let recorded = Arc::new(self.recorded(View::MAIN));
        Page { recorded, hand: Vec::new(), contents: self.log.contents() }
    }

    /// Takes in the plain files as they are found when the project is opened.
    fn take_in(&mut self, found: SceneChange) -> Result<(), SceneFault> {
        let who = self.person();
        if self.newest(View::MAIN).is_none() {
            self.propose(who, View::MAIN, found)?;
            let held = plain(self.recorded(View::MAIN).into_iter());
            return Ok(self.log.set_copied(Some(&held))?);
        }
        // The scene is right about everything that the app did itself.
        let Some(copied) = self.log.copied() else { return Ok(()) };
        let Some((found, contents)) = writes(found) else { return Ok(()) };
        let found = plain(found.into_iter().filter_map(|(register, value)| Some((register, value?))));
        let base = self.newest(View::MAIN);
        let mut writes = outside(&copied, &found);
        writes.retain(|(register, value)| self.log.read_at(base, register) != *value);
        if !writes.is_empty() {
            let reads = self.seen(base, writes.iter().map(|(register, _)| register.clone()));
            self.ask(who, Ask::Propose { view: View::MAIN, base, reads, listed: None, writes }, contents)?;
        }
        Ok(())
    }
}
