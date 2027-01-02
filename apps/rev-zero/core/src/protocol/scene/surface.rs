//! The owner's second step: everything that happens to what the surfaces show.
//!
//! [`Surfaces::step`] takes one thing that happened and calls the rules of `build`, `present` and `display` in one fixed
//! order. That order is a rule too, so it is a function with proofs of its own. `specs/scene/SceneJobs.tla` and
//! `SceneParts.tla` check the same order.
//!
//! Proved in `proofs/reach`: lists in lists are more than Kani gets through.
//!
//! One graphics card serves every surface, and one worker makes every look, build and export. What the store of facts
//! has leaves it only inside a step, and not while a job runs. A mesh can come at any time, because other projects write
//! into the same folder. It is noticed when a job would be begun for it.

use super::build::{shape_of, Mesh, Shape};
use super::display::{next_in_turn, Drawn, Kind, Lane, Named, Need, Standing};
use super::list::List;
use super::present::{turn, Watched};

/// The names of what a step speaks of.
pub trait Names {
    type Surface: Clone + PartialEq;
    type Item: Clone + PartialEq;
    type Register: Clone;
    type Value: Clone + PartialEq;
    /// A list of meshes, or what stands for one.
    type Shape: Clone + PartialEq;
    type Mesh: Clone + PartialEq;
    /// What stands beside a shape's list.
    type Beside: Clone;
    /// Where an item stands, and its material.
    type Place: Clone + PartialEq;
    type Export: Clone + PartialEq;
}

/// What a look came to.
#[derive(Clone)]
pub struct LookAnswer<N: Names + ?Sized> {
    /// Each register that it read, with the value from when it began.
    pub read: List<(N::Register, N::Value)>,
    /// `None` when it came to an error.
    pub named: Option<Named<N::Shape, N::Beside>>,
}

/// What the owner has: the versions that surfaces read, and the store of facts.
pub trait Owner: Names {
    /// The items that a surface reads now, each once.
    fn items(&self, surface: &Self::Surface) -> List<Self::Item>;
    fn place(&self, surface: &Self::Surface, item: &Self::Item) -> Self::Place;
    fn value(&self, surface: &Self::Surface, register: &Self::Register) -> Self::Value;
    /// A look at what the surface reads now, if the store answers all of it.
    fn check(&self, surface: &Self::Surface, item: &Self::Item) -> Option<LookAnswer<Self>>;
    fn meshes(&self, shape: &Self::Shape) -> List<Self::Mesh>;
    /// How the store has a mesh.
    fn mesh(&self, mesh: &Self::Mesh) -> Mesh;
    /// The mesh goes to the graphics card. The store has it at this moment, and may not after the step.
    fn hand_over(&mut self, mesh: &Self::Mesh);
    /// A camera that draws nothing takes the box of a mesh, and what the kernel said of it, and keeps them until it is gone.
    /// The mesh is in the store or on the graphics card at this moment, and may not be after the step. It is told again.
    fn measure(&mut self, surface: &Self::Surface, mesh: &Self::Mesh);
    /// The mesh leaves the graphics card. No surface shows it any more.
    fn take_off(&mut self, mesh: &Self::Mesh);
    /// Brings the store within its budget, if it is over it. No job runs.
    fn make_room(&mut self, surfaces: &List<Surface<Self>>);
}

/// An item on a surface.
#[derive(Clone)]
pub struct Placed<N: Names + ?Sized> {
    pub watched: Watched<N::Item, N::Register, N::Value>,
    pub lane: Lane<N::Shape, N::Beside>,
    pub place: N::Place,
    /// When a job was begun for it last, or when it was made.
    pub served: u64,
}

#[derive(Clone)]
pub struct Surface<N: Names + ?Sized> {
    pub name: N::Surface,
    pub kind: Kind,
    pub items: List<Placed<N>>,
}

/// The one thing that the worker does.
#[derive(Clone)]
pub enum Job<N: Names + ?Sized> {
    Look { surface: N::Surface, item: N::Item },
    Build { shape: N::Shape },
    Export(N::Export),
}

/// What to give the worker.
#[derive(Clone)]
pub enum Order<N: Names + ?Sized> {
    Look {
        surface: N::Surface,
        item: N::Item,
    },
    /// Makes the meshes of an item's shape that nobody has.
    Build {
        surface: N::Surface,
        item: N::Item,
        shape: N::Shape,
        lacks: List<N::Mesh>,
    },
    Export(N::Export),
}

/// What became of the choice of a job.
enum Begun<N: Names + ?Sized> {
    Nothing,
    Job(Order<N>),
    /// None was begun for the item of this shape, because nothing of it can be made any more.
    Stands(N::Shape),
}

/// One thing that happened. What a job made is in the store already.
#[derive(Clone)]
pub enum Happened<N: Names + ?Sized> {
    /// What the surfaces read may have changed, or the store has something to write or to throw away.
    Changed,
    Made(N::Surface, Kind),
    Gone(N::Surface),
    ExportAsked(N::Export),
    LookEnded(LookAnswer<N>),
    BuildEnded,
    ExportEnded,
    /// An earlier shape cannot be seen any more in the picture of an item.
    LeftPicture(N::Surface, N::Item, N::Shape),
    /// The graphics card had no room for these meshes, so it does not have them.
    DidNotFit(List<N::Mesh>),
}

#[derive(Clone)]
pub struct Surfaces<N: Names + ?Sized> {
    pub surfaces: List<Surface<N>>,
    /// The meshes on the graphics card.
    pub card: List<N::Mesh>,
    /// Those that were there when the running job began. It relies on them.
    pub relied: List<N::Mesh>,
    pub job: Option<Job<N>>,
    /// The items that went while a build ran that they had wanted. One that comes back before it ends is told as well.
    pub went: List<(N::Surface, N::Item, Drawn<N::Shape, N::Beside>)>,
    /// The exports that wait, with when each was asked for.
    pub exports: List<(N::Export, u64)>,
    pub clock: u64,
}

fn has<T: PartialEq>(list: &List<T>, one: &T) -> bool {
    list.iter().any(|other| other == one)
}

fn without<T: Clone + PartialEq>(list: &List<T>, gone: &List<T>) -> List<T> {
    let mut left = List::new();
    list.iter().filter(|one| !has(gone, one)).for_each(|one| left.push(one.clone()));
    left
}

/// How a shape stands: the graphics card has a mesh, or the store does.
fn stands<O: Owner + ?Sized>(card: &List<O::Mesh>, owner: &O, shape: &O::Shape) -> Shape<O::Mesh> {
    shape_of(&owner.meshes(shape), |mesh| if has(card, mesh) { Mesh::Here } else { owner.mesh(mesh) })
}

fn standing<O: Owner + ?Sized>(card: &List<O::Mesh>, owner: &O, shape: &O::Shape) -> Standing {
    match stands(card, owner, shape) {
        Shape::Built => Standing::Built,
        Shape::Lost => Standing::Lost,
        Shape::Lacks(_) => Standing::Missing,
    }
}

impl<O: Owner + ?Sized> Default for Surfaces<O> {
    fn default() -> Surfaces<O> {
        Surfaces {
            surfaces: List::new(),
            card: List::new(),
            relied: List::new(),
            job: None,
            went: List::new(),
            exports: List::new(),
            clock: 0,
        }
    }
}

impl<O: Owner + ?Sized> Surfaces<O> {
    pub fn step(&mut self, happened: Happened<O>, owner: &mut O) -> Option<Order<O>> {
        let mut follows = None;
        match happened {
            Happened::Changed => {}
            Happened::Made(name, kind) => self.surfaces.push(Surface { name, kind, items: List::new() }),
            Happened::Gone(name) => {
                let before = std::mem::replace(&mut self.surfaces, List::new());
                before.into_iter().filter(|surface| surface.name != name).for_each(|left| self.surfaces.push(left));
                let went = std::mem::replace(&mut self.went, List::new());
                went.into_iter().filter(|(surface, ..)| *surface != name).for_each(|left| self.went.push(left));
            }
            Happened::ExportAsked(export) => {
                self.clock += 1;
                self.exports.push((export, self.clock));
            }
            Happened::LookEnded(answer) => follows = self.look_ended(answer, owner),
            Happened::BuildEnded => self.build_ended(owner),
            Happened::ExportEnded => self.job = None,
            Happened::LeftPicture(surface, item, shape) => {
                if let Some(placed) = self.find(&surface, &item) {
                    placed.lane.gone(&shape);
                }
            }
            Happened::DidNotFit(meshes) => self.did_not_fit(&meshes, owner),
        }
        self.read(owner);
        // A shape that was taken goes to the graphics card before the store may throw it away.
        self.fill_card(owner);
        if self.job.is_none() {
            owner.make_room(&self.surfaces);
        }
        self.take_answers(owner);
        self.fill_card(owner);
        self.release(owner);
        while self.job.is_none() {
            match self.begin(follows.take(), owner) {
                // Somebody else made what this item lacks, or found that it cannot be made. Then the next one has its turn.
                Begun::Stands(shape) => {
                    self.tell(&shape, owner);
                    self.fill_card(owner);
                    self.release(owner);
                }
                Begun::Job(order) => return Some(order),
                Begun::Nothing => return None,
            }
        }
        None
    }

    fn find(&mut self, surface: &O::Surface, item: &O::Item) -> Option<&mut Placed<O>> {
        self.surfaces
            .iter_mut()
            .find(|other| other.name == *surface)
            .and_then(|surface| surface.items.iter_mut().find(|placed| placed.watched.item == *item))
    }

    /// The look that ran ended. Answers whose it was: the build of what the item wants follows it.
    fn look_ended(&mut self, answer: LookAnswer<O>, owner: &O) -> Option<(O::Surface, O::Item)> {
        let Some(Job::Look { surface, item }) = self.job.take() else { return None };
        let standing = answer.named.as_ref().map(|named| standing(&self.card, owner, &named.shape));
        let placed = self.find(&surface, &item)?;
        if placed.watched.look_ended(answer.read, |register| owner.value(&surface, register)) {
            placed.lane.looked(answer.named, standing.unwrap_or(Standing::Missing), None);
        }
        Some((surface, item))
    }

    /// The build that ran ended. Every lane is told, because shapes share meshes.
    fn build_ended(&mut self, owner: &O) {
        let Some(Job::Build { shape }) = self.job.take() else { return };
        self.went = List::new();
        self.tell(&shape, owner);
    }

    /// Every lane hears how `shape` stands now, and takes what its item wants if that is there.
    fn tell(&mut self, shape: &O::Shape, owner: &O) {
        let outcome = standing(&self.card, owner, shape);
        for surface in self.surfaces.iter_mut() {
            for placed in surface.items.iter_mut() {
                let about = placed.lane.waits_for().map(|shape| standing(&self.card, owner, shape));
                placed.lane.build_ended(shape, outcome, about.unwrap_or(Standing::Missing));
            }
        }
    }

    /// Every lane gives back each shape that it shows with a mesh that the graphics card refused. A running job may have
    /// been told that such a mesh is there: then its shape is still missing one when the job ends.
    fn did_not_fit(&mut self, refused: &List<O::Mesh>, owner: &O) {
        for surface in self.surfaces.iter_mut() {
            for placed in surface.items.iter_mut() {
                let mut shapes = List::new();
                for shape in placed.lane.on_card() {
                    if owner.meshes(shape).iter().any(|mesh| has(refused, mesh)) {
                        shapes.push(shape.clone());
                    }
                }
                shapes.iter().for_each(|shape| placed.lane.refused(shape));
            }
        }
        self.card = without(&self.card, refused);
        self.relied = without(&self.relied, refused);
    }

    /// Every surface has the items that it reads now, each where it stands.
    fn read(&mut self, owner: &O) {
        let went = std::mem::replace(&mut self.went, List::new());
        for surface in self.surfaces.iter_mut() {
            let mut watched = List::new();
            surface.items.iter().for_each(|placed| watched.push(placed.watched.clone()));
            let mut before = std::mem::replace(&mut surface.items, List::new());
            for watched in turn(&watched, &owner.items(&surface.name)).iter() {
                let place = owner.place(&surface.name, &watched.item);
                let old = before.iter_mut().find(|placed| placed.watched.item == watched.item);
                let (lane, served) = match old {
                    Some(old) => (old.lane.clone(), old.served),
                    None => {
                        self.clock += 1;
                        let back = went.iter().find(|(on, item, _)| *on == surface.name && *item == watched.item);
                        let asked = back.map(|(_, _, asked)| asked.clone());
                        (Lane { asked, ..Lane::new(surface.kind) }, self.clock)
                    }
                };
                surface.items.push(Placed { watched: watched.clone(), lane, place, served });
            }
            let is_here = |item: &O::Item| surface.items.iter().any(|placed| placed.watched.item == *item);
            for (on, item, asked) in went.iter().filter(|(on, item, _)| *on == surface.name && !is_here(item)) {
                self.went.push((on.clone(), item.clone(), asked.clone()));
            }
            for placed in before.iter().filter(|placed| !is_here(&placed.watched.item)) {
                if let Some(asked) = &placed.lane.asked {
                    // Whatever the item draws when it is back is newer.
                    let asked = Drawn { named: asked.named.clone(), turn: 0 };
                    self.went.push((surface.name.clone(), placed.watched.item.clone(), asked));
                }
            }
        }
    }

    /// The looks that need no worker, because the store answers them.
    fn take_answers(&mut self, owner: &O) {
        let building = if let Some(Job::Build { shape }) = &self.job { Some(shape) } else { None };
        for surface in self.surfaces.iter_mut() {
            for placed in surface.items.iter_mut() {
                let now = |register: &O::Register| owner.value(&surface.name, register);
                if !placed.watched.needs_look(now) {
                    continue;
                }
                if let Some(answer) = owner.check(&surface.name, &placed.watched.item) {
                    let standing = answer.named.as_ref().map(|named| standing(&self.card, owner, &named.shape));
                    if placed.watched.look_ended(answer.read, now) {
                        placed.lane.looked(answer.named, standing.unwrap_or(Standing::Missing), building);
                    }
                }
            }
        }
    }

    /// The meshes that the lanes of all surfaces need on the graphics card, each once. It is worked out once for a step and not
    /// for each mesh: a shape of a thousand parts would otherwise be listed again for every one of them.
    fn held(&self, owner: &O) -> List<O::Mesh> {
        let mut held = List::new();
        for surface in self.surfaces.iter() {
            for placed in surface.items.iter() {
                for shape in placed.lane.on_card() {
                    for mesh in owner.meshes(shape).iter() {
                        if !has(&held, mesh) {
                            held.push(mesh.clone());
                        }
                    }
                }
            }
        }
        held
    }

    fn fill_card(&mut self, owner: &mut O) {
        for surface in self.surfaces.iter() {
            for placed in surface.items.iter() {
                if let (Kind::Measure, Some(drawn)) = (placed.lane.kind, &placed.lane.draws) {
                    owner.meshes(&drawn.named.shape).iter().for_each(|mesh| owner.measure(&surface.name, mesh));
                }
                for shape in placed.lane.on_card() {
                    for mesh in owner.meshes(shape).iter() {
                        if !has(&self.card, mesh) {
                            owner.hand_over(mesh);
                            self.card.push(mesh.clone());
                        }
                    }
                }
            }
        }
    }

    /// Takes off the graphics card what no lane needs and no running job relies on.
    fn release(&mut self, owner: &mut O) {
        if self.job.is_none() {
            self.relied = List::new();
        }
        let mut card = List::new();
        let held = self.held(owner);
        for mesh in self.card.iter() {
            let stays = has(&self.relied, mesh) || has(&held, mesh);
            if stays {
                card.push(mesh.clone());
            } else {
                owner.take_off(mesh);
            }
        }
        self.card = card;
    }

    /// Gives the free worker its next job: the build that follows the look that just ended, or the job of what has waited
    /// longest.
    fn begin(&mut self, follows: Option<(O::Surface, O::Item)>, owner: &O) -> Begun<O> {
        if let Some((surface, item)) = follows {
            if self.find(&surface, &item).is_some_and(|placed| placed.lane.needs_build()) {
                return self.begin_build(surface, item, owner);
            }
        }
        let need = |surface: &Surface<O>, placed: &Placed<O>| {
            if placed.watched.needs_look(|register| owner.value(&surface.name, register)) {
                Need::Look
            } else if placed.lane.needs_build() {
                Need::Build
            } else {
                Need::Nothing
            }
        };
        let mut lanes = List::new();
        for surface in self.surfaces.iter() {
            for placed in surface.items.iter() {
                let name = (surface.name.clone(), placed.watched.item.clone());
                lanes.push((name, need(surface, placed), placed.served));
            }
        }
        let first = next_in_turn(lanes.iter().map(|(_, need, served)| (*need, *served)));
        let first = first.and_then(|place| lanes.get(place));
        // The exports are in the order in which they were asked for.
        let export =
            self.exports.get(0).filter(|(_, asked)| first.is_none_or(|(_, _, served)| asked < served)).cloned();
        self.clock += 1;
        if let Some((export, _)) = export {
            let mut left = List::new();
            self.exports.iter().skip(1).for_each(|waits| left.push(waits.clone()));
            self.exports = left;
            self.start(Job::Export(export.clone()));
            return Begun::Job(Order::Export(export));
        }
        let Some(((surface, item), need, _)) = first.cloned() else { return Begun::Nothing };
        let clock = self.clock;
        let Some(placed) = self.find(&surface, &item) else { return Begun::Nothing };
        placed.served = clock;
        if need == Need::Build {
            return self.begin_build(surface, item, owner);
        }
        placed.watched.looking = true;
        self.start(Job::Look { surface: surface.clone(), item: item.clone() });
        Begun::Job(Order::Look { surface, item })
    }

    fn begin_build(&mut self, surface: O::Surface, item: O::Item, owner: &O) -> Begun<O> {
        let wanted = self.find(&surface, &item).and_then(|placed| placed.lane.wanted());
        let Some(shape) = wanted.map(|named| named.shape.clone()) else { return Begun::Nothing };
        let Shape::Lacks(lacks) = stands(&self.card, owner, &shape) else { return Begun::Stands(shape) };
        for surface in self.surfaces.iter_mut() {
            surface.items.iter_mut().for_each(|placed| placed.lane.begins(&shape));
        }
        self.start(Job::Build { shape: shape.clone() });
        Begun::Job(Order::Build { surface, item, shape, lacks })
    }

    fn start(&mut self, job: Job<O>) {
        self.relied = self.card.clone();
        self.job = Some(job);
    }
}
