//! What the surfaces of one project's scene show, joined to the engine.
//!
//! [`Surfaces`] decides, and this file gives it the versions that the surfaces read and the store of [`SceneEngine`].
//! Each call answers the work that begins with it, if any. The owner runs that on a thread of its own and hands what came
//! of it to [`SceneView::done`]. No kernel runs in the calls themselves. They read files that the store has, so they do
//! not belong on the main thread.

use std::collections::HashMap;
use std::sync::Arc;

use crate::engine::{EngineError, ExportFormat};
use crate::kernel::{Shape as BuiltShape, ShapeKey};
use crate::protocol::scene::*;
use crate::scene_build::{Built, InUse, ItemLook, LookedAt, Mended, Model, Reading, SceneEngine};
use crate::scene_draw::CardShape;

/// A list of parts, told apart by what can be seen of it.
#[derive(Clone)]
pub struct Parts(pub Arc<Model>);

impl PartialEq for Parts {
    fn eq(&self, other: &Self) -> bool {
        Arc::ptr_eq(&self.0, &other.0) || self.0.same_shape(&other.0)
    }
}

/// What stands beside the list: the look that named it, and the version it was a look at.
#[derive(Clone)]
pub struct Named {
    pub looked: Arc<LookedAt>,
    reading: Arc<dyn Reading>,
}

/// Where an item stands and its material, as the version has them.
pub type Placing = (Option<Value>, Option<Value>);

pub type SurfaceName = u32;

/// An export that was asked for.
#[derive(Clone)]
pub struct Export {
    pub name: u64,
    pub reading: Arc<dyn Reading>,
    pub items: Vec<Item>,
    pub format: ExportFormat,
    /// What the project is called, and so its first item.
    pub title: String,
}

impl PartialEq for Export {
    fn eq(&self, other: &Self) -> bool {
        self.name == other.name
    }
}

/// What goes on the graphics card and what leaves it, in this order.
#[derive(Clone)]
pub enum OnCard {
    Put(ShapeKey, Arc<BuiltShape>, Arc<CardShape>),
    TakeOff(ShapeKey),
}

struct Shown {
    reading: Arc<dyn Reading>,
    items: Vec<Item>,
    /// What a camera that draws nothing has taken of the shapes.
    measured: HashMap<ShapeKey, Arc<CardShape>>,
}

struct Holder {
    engine: Arc<SceneEngine>,
    shown: HashMap<SurfaceName, Shown>,
    /// What is known of each shape on the graphics card.
    known: HashMap<ShapeKey, Arc<CardShape>>,
    card: Vec<OnCard>,
    /// Whether kernels ran since the store was brought within its budget.
    worked: bool,
    /// The free space of the disk, when somebody asked for the store to be tidied.
    tidies: Option<u64>,
}

impl Names for Holder {
    type Surface = SurfaceName;
    type Item = Item;
    type Register = Register;
    type Value = Option<Value>;
    type Shape = Parts;
    type Mesh = ShapeKey;
    type Beside = Named;
    type Place = Placing;
    type Export = Export;
}

fn answer(reading: &Arc<dyn Reading>, looked: LookedAt) -> LookAnswer<Holder> {
    let looked = Arc::new(looked);
    let named = looked.look.model.as_ref().ok().map(|model| crate::protocol::scene::Named {
        shape: Parts(Arc::clone(model)),
        beside: Named { looked: Arc::clone(&looked), reading: Arc::clone(reading) },
    });
    LookAnswer { read: looked.under.clone(), named }
}

impl Owner for Holder {
    fn items(&self, surface: &SurfaceName) -> Vec<Item> {
        self.shown.get(surface).map(|shown| shown.items.clone()).unwrap_or_default()
    }

    fn place(&self, surface: &SurfaceName, item: &Item) -> Placing {
        let read = |property| self.value(surface, &Register::Property { item: *item, property });
        (read(Property::Place), read(Property::Material))
    }

    fn value(&self, surface: &SurfaceName, register: &Register) -> Option<Value> {
        self.shown.get(surface)?.reading.value(register)
    }

    fn check(&self, surface: &SurfaceName, item: &Item) -> Option<LookAnswer<Self>> {
        let reading = &self.shown.get(surface)?.reading;
        Some(answer(reading, self.engine.check(reading, *item)?))
    }

    fn meshes(&self, shape: &Parts) -> Vec<ShapeKey> {
        shape.0.shapes()
    }

    fn mesh(&self, mesh: &ShapeKey) -> Mesh {
        match self.engine.shape(*mesh) {
            Some(Mended::Shape(_)) => Mesh::Here,
            Some(Mended::Failure(_)) => Mesh::Failed,
            None => Mesh::Missing,
        }
    }

    fn hand_over(&mut self, mesh: &ShapeKey) {
        if let Some(Mended::Shape(shape)) = self.engine.shape(*mesh) {
            let known = Arc::new(CardShape::of(&shape));
            self.known.insert(*mesh, Arc::clone(&known));
            self.card.push(OnCard::Put(*mesh, shape, known));
        }
    }

    fn measure(&mut self, surface: &SurfaceName, mesh: &ShapeKey) {
        let Some(shown) = self.shown.get_mut(surface) else { return };
        if shown.measured.contains_key(mesh) {
            return;
        }
        let known = self.known.get(mesh).cloned().or_else(|| match self.engine.shape(*mesh) {
            Some(Mended::Shape(shape)) => Some(Arc::new(CardShape::of(&shape))),
            _ => None,
        });
        if let Some(known) = known {
            shown.measured.insert(*mesh, known);
        }
    }

    fn take_off(&mut self, mesh: &ShapeKey) {
        self.known.remove(mesh);
        self.card.push(OnCard::TakeOff(*mesh));
    }

    fn make_room(&mut self, surfaces: &Vec<Surface<Self>>) {
        let in_use = self.in_use(surfaces);
        self.engine.make_room(&in_use, std::mem::take(&mut self.worked));
        if let Some(free) = self.tidies.take() {
            self.engine.tidy(free, &in_use);
        }
    }
}

impl Holder {
    /// What the lanes rest on: what the last look at each item came to, and what is drawn meanwhile.
    fn in_use(&self, surfaces: &[Surface<Holder>]) -> InUse {
        let mut in_use = InUse::default();
        for (surface, placed) in surfaces.iter().flat_map(|surface| surface.items.iter().map(move |item| (surface, item))) {
            let lane = &placed.lane;
            let named = match &lane.want {
                Want::Shape(named) | Want::Lost(named) | Want::GaveUp(named) | Want::Refused(named) => Some(named),
                Want::Unknown => None,
                Want::Nothing => {
                    // The store has the mistake, and says it for as long as it is there.
                    let shown = self.shown.get(&surface.name);
                    let looked = shown.and_then(|shown| self.engine.check(&shown.reading, placed.watched.item));
                    in_use.facts.extend(looked.into_iter().flat_map(|looked| looked.facts));
                    None
                }
            };
            for named in named.into_iter().chain(lane.draws.iter().chain(&lane.seen).map(|drawn| &drawn.named)) {
                in_use.facts.extend(&named.beside.looked.facts);
                in_use.shapes.extend(named.shape.0.shapes());
            }
        }
        in_use
    }
}

/// What the worker does next.
pub enum Work {
    Look { reading: Arc<dyn Reading>, item: Item },
    Build { reading: Arc<dyn Reading>, look: ItemLook, lacks: Vec<ShapeKey> },
    Export(Export),
}

/// What came of it.
pub enum Done {
    Look { reading: Arc<dyn Reading>, item: Item, looked: Box<LookedAt> },
    Build(Built),
    Export(u64, Result<Vec<u8>, EngineError>),
}

impl Work {
    /// Runs it. It changes nothing in the store.
    pub fn run(self, engine: &SceneEngine) -> Done {
        match self {
            Work::Look { reading, item } => {
                let looked = Box::new(engine.look(&reading, item));
                Done::Look { reading, item, looked }
            }
            Work::Build { reading, look, lacks } => {
                Done::Build(engine.build(&reading, &look, &|shape| !lacks.contains(&shape)))
            }
            Work::Export(export) => {
                Done::Export(export.name, engine.export(&export.reading, &export.items, export.format, &export.title))
            }
        }
    }
}

/// What a surface draws for an item.
#[derive(Clone)]
pub struct Drawing {
    pub item: Item,
    pub place: Placing,
    /// The shape it draws, with what stands beside it. `None` while there is none.
    pub draws: Option<Arc<LookedAt>>,
    /// Why the item has no shape of its own now, or `None` when it has or is getting one.
    pub trouble: Option<Trouble>,
}

/// Why an item is not drawn as it wants to be.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Trouble {
    /// Its model has a mistake.
    Mistake,
    /// A shape of it cannot be made.
    CannotBeMade,
    /// The work on it was cut short.
    CutShort,
    /// The graphics card has no room for it.
    NoRoom,
}

pub struct SceneView {
    state: Surfaces<Holder>,
    holder: Holder,
}

impl SceneView {
    pub fn new(engine: Arc<SceneEngine>) -> SceneView {
        let (shown, known) = (HashMap::new(), HashMap::new());
        let holder = Holder { engine, shown, known, card: Vec::new(), worked: false, tidies: None };
        SceneView { state: Surfaces::default(), holder }
    }

    fn step(&mut self, happened: Happened<Holder>) -> Option<Work> {
        let order = self.state.step(happened, &mut self.holder)?;
        Some(match order {
            Order::Look { surface, item } => {
                Work::Look { reading: Arc::clone(&self.holder.shown.get(&surface)?.reading), item }
            }
            Order::Build { surface, item, lacks, .. } => {
                let surface = self.state.surfaces.iter().find(|other| other.name == surface)?;
                let placed = surface.items.iter().find(|placed| placed.watched.item == item)?;
                let named = &placed.lane.wanted()?.beside;
                Work::Build { reading: Arc::clone(&named.reading), look: named.looked.look.clone(), lacks }
            }
            Order::Export(export) => Work::Export(export),
        })
    }

    /// A surface is made. It shows `items` of what `reading` reads.
    pub fn make(&mut self, name: SurfaceName, kind: Kind, reading: Arc<dyn Reading>, items: Vec<Item>) -> Option<Work> {
        self.holder.shown.insert(name, Shown { reading, items, measured: HashMap::new() });
        self.step(Happened::Made(name, kind))
    }

    pub fn close(&mut self, name: SurfaceName) -> Option<Work> {
        self.holder.shown.remove(&name);
        self.step(Happened::Gone(name))
    }

    /// Surfaces read something else now: another version, or another value under the hand.
    pub fn read(&mut self, changed: Vec<(SurfaceName, Arc<dyn Reading>, Vec<Item>)>) -> Option<Work> {
        for (name, reading, items) in changed {
            if let Some(shown) = self.holder.shown.get_mut(&name) {
                (shown.reading, shown.items) = (reading, items);
            }
        }
        self.step(Happened::Changed)
    }

    pub fn export(&mut self, export: Export) -> Option<Work> {
        self.step(Happened::ExportAsked(export))
    }

    /// The work that was given out last is done. An export is for the caller, who has the file already.
    pub fn done(&mut self, done: Done) -> Option<Work> {
        self.holder.worked = true;
        let happened = match done {
            Done::Look { reading, looked, .. } => {
                self.holder.engine.keep_look(&looked);
                Happened::LookEnded(answer(&reading, *looked))
            }
            Done::Build(built) => {
                self.holder.engine.keep_build(&built);
                Happened::BuildEnded
            }
            Done::Export(..) => Happened::ExportEnded,
        };
        self.step(happened)
    }

    /// An earlier shape of an item cannot be seen any more.
    pub fn left_picture(&mut self, surface: SurfaceName, item: Item, parts: Arc<Model>) -> Option<Work> {
        self.step(Happened::LeftPicture(surface, item, Parts(parts)))
    }

    /// The earlier shapes that the lanes of a surface take to be in its picture still.
    pub fn seen(&self, name: SurfaceName) -> Vec<(Item, Arc<Model>)> {
        let surface = self.state.surfaces.iter().find(|surface| surface.name == name);
        let items = surface.into_iter().flat_map(|surface| &surface.items);
        items
            .flat_map(|placed| placed.lane.seen.iter().map(|drawn| (placed.watched.item, Arc::clone(&drawn.named.shape.0))))
            .collect()
    }

    /// The graphics card had no room for these shapes.
    pub fn did_not_fit(&mut self, shapes: Vec<ShapeKey>) -> Option<Work> {
        shapes.iter().for_each(|shape| drop(self.holder.known.remove(shape)));
        self.step(Happened::DidNotFit(shapes))
    }

    /// What goes on the graphics card and what leaves it since this was asked last, in order.
    pub fn card_changes(&mut self) -> Vec<OnCard> {
        std::mem::take(&mut self.holder.card)
    }

    /// Deletes stored geometry that no surface rests on, as soon as no job runs: a build leaves out what the store had.
    pub fn tidy(&mut self, free: u64) -> Option<Work> {
        self.holder.tidies = Some(free);
        self.step(Happened::Changed)
    }

    /// The items of a surface that were not looked at as they are now, or do not draw what they want while that can be had.
    pub fn unsettled(&self, name: SurfaceName) -> Vec<Item> {
        let surface = self.state.surfaces.iter().find(|surface| surface.name == name);
        let is_stale = |placed: &Placed<Holder>| {
            placed.watched.is_stale(|register| self.holder.value(&name, register))
        };
        let items = surface.map(|surface| surface.items.as_slice()).unwrap_or_default().iter();
        items.filter(|placed| is_stale(placed) || placed.lane.needs_build()).map(|placed| placed.watched.item).collect()
    }

    /// Whether there are none.
    pub fn is_settled(&self, name: SurfaceName) -> bool {
        self.unsettled(name).is_empty()
    }

    /// What a camera that draws nothing knows of a shape that it has.
    pub fn measured(&self, name: SurfaceName, shape: ShapeKey) -> Option<Arc<CardShape>> {
        self.holder.shown.get(&name)?.measured.get(&shape).cloned()
    }

    /// What a surface draws now, item by item.
    pub fn drawings(&self, name: SurfaceName) -> Vec<Drawing> {
        let surface = self.state.surfaces.iter().find(|surface| surface.name == name);
        let items = surface.map(|surface| surface.items.as_slice()).unwrap_or_default();
        items
            .iter()
            .map(|placed| Drawing {
                item: placed.watched.item,
                place: placed.place.clone(),
                draws: placed.lane.draws.as_ref().map(|drawn| Arc::clone(&drawn.named.beside.looked)),
                trouble: match placed.lane.want {
                    Want::Unknown | Want::Shape(_) => None,
                    Want::Nothing => Some(Trouble::Mistake),
                    Want::Lost(_) => Some(Trouble::CannotBeMade),
                    Want::GaveUp(_) => Some(Trouble::CutShort),
                    Want::Refused(_) => Some(Trouble::NoRoom),
                },
            })
            .collect()
    }
}
