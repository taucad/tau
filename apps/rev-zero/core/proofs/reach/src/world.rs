//! The small scenes: what their surfaces read, what the store has, and everything that can happen.

use std::hash::{Hash, Hasher};

use crate::scene::*;

pub const MESHES: u8 = 3;
/// The mesh that cannot be made, in the scenes that have one.
const FAILS: u8 = 2;

pub struct Scene {
    pub name: &'static str,
    pub surfaces: &'static [Kind],
    pub items: u8,
    /// How many values the register of a surface takes.
    pub values: u8,
    pub fails: bool,
    /// Whether the graphics card can refuse a mesh.
    pub refuses: bool,
    pub exports: bool,
    /// Whether the last surface can go and be made again, as the camera of a picture is.
    pub goes: bool,
    /// Whether another project can put a mesh in the store at any time, or say that it cannot be made.
    pub arrives: bool,
}

/// One surface has every value and every mishap. Two have the meshes in common. A camera that measures has nothing on
/// the graphics card, and an export takes its turn among the lanes.
pub const SCENES: &[Scene] = &[
    Scene {
        name: "elsewhere",
        surfaces: &[Kind::Screen],
        items: 2,
        values: 3,
        fails: true,
        refuses: false,
        exports: false,
        goes: false,
        arrives: true,
    },
    Scene {
        name: "one",
        surfaces: &[Kind::Screen],
        items: 1,
        values: 5,
        fails: true,
        refuses: true,
        exports: true,
        goes: false,
        arrives: false,
    },
    Scene {
        name: "items",
        surfaces: &[Kind::Screen],
        items: 2,
        values: 3,
        fails: true,
        refuses: true,
        exports: false,
        goes: false,
        arrives: false,
    },
    Scene {
        name: "room",
        surfaces: &[Kind::Screen, Kind::Screen],
        items: 1,
        values: 3,
        fails: true,
        refuses: true,
        exports: false,
        goes: false,
        arrives: false,
    },
    Scene {
        name: "camera",
        surfaces: &[Kind::Screen, Kind::Camera],
        items: 1,
        values: 3,
        fails: true,
        refuses: true,
        exports: false,
        goes: true,
        arrives: false,
    },
    Scene {
        name: "measure",
        surfaces: &[Kind::Camera, Kind::Measure],
        items: 1,
        values: 3,
        fails: true,
        refuses: true,
        exports: true,
        goes: false,
        arrives: false,
    },
];

/// What a look at `item` says when its register reads `value`. Shapes are sets of meshes, one bit each. The first and the
/// fourth have one shape with something else beside it, and the last is an error.
pub fn says(value: u8, item: u8) -> Option<Named<u8, u8>> {
    let named = |shape, beside| Some(Named { shape, beside });
    match (value + item) % 5 {
        0 => named(0b001, 0),
        1 => named(0b011, 0),
        2 => named(0b110, 0),
        3 => named(0b001, 1),
        _ => None,
    }
}

pub fn meshes(shape: u8) -> Vec<u8> {
    (0..MESHES).filter(|mesh| shape >> mesh & 1 == 1).collect()
}

/// What the owner has, and what is really on the graphics card.
#[derive(Clone, Debug, PartialEq, Eq, Hash)]
pub struct World {
    pub items: Vec<Vec<u8>>,
    /// The one register of each surface.
    pub values: Vec<u8>,
    pub store: Vec<Mesh>,
    /// Whether the store answers a look at each value.
    pub answers: Vec<bool>,
    pub card: Vec<u8>,
    /// The meshes, one bit each, whose boxes a camera that draws nothing has. It is asked for no more than it draws.
    pub boxes: Vec<u8>,
    /// The value that the running look reads: the one from when it began.
    pub looks_at: u8,
    /// Whether meshes come from elsewhere.
    pub arrives: bool,
    /// The surfaces and items that wanted the shape of the running build when it began or since.
    pub asked: Vec<(u8, u8)>,
    /// What the store is when it was asked to make room, while no job runs.
    pub room: Option<(Vec<Mesh>, Vec<bool>)>,
}

impl Names for World {
    type Surface = u8;
    type Item = u8;
    type Register = u8;
    type Value = u8;
    type Shape = u8;
    type Mesh = u8;
    type Beside = u8;
    type Place = u8;
    type Export = u8;
}

impl Owner for World {
    fn items(&self, surface: &u8) -> Vec<u8> {
        self.items[usize::from(*surface)].clone()
    }

    fn place(&self, surface: &u8, _: &u8) -> u8 {
        self.values[usize::from(*surface)]
    }

    fn value(&self, surface: &u8, _: &u8) -> u8 {
        self.values[usize::from(*surface)]
    }

    fn check(&self, surface: &u8, item: &u8) -> Option<LookAnswer<World>> {
        let value = self.values[usize::from(*surface)];
        self.answers[usize::from(value)].then(|| answer(value, *item))
    }

    fn meshes(&self, shape: &u8) -> Vec<u8> {
        meshes(*shape)
    }

    fn mesh(&self, mesh: &u8) -> Mesh {
        self.store[usize::from(*mesh)]
    }

    fn hand_over(&mut self, mesh: &u8) {
        assert!(self.mesh(mesh) == Mesh::Here && !self.card.contains(mesh));
        self.card.push(*mesh);
    }

    fn measure(&mut self, surface: &u8, mesh: &u8) {
        let boxes = self.boxes[usize::from(*surface)];
        // Later is too late: the store may have thrown the mesh away.
        assert!(boxes >> mesh & 1 == 1 || self.card.contains(mesh) || self.mesh(mesh) == Mesh::Here);
        self.boxes[usize::from(*surface)] = boxes | 1 << mesh;
    }

    fn take_off(&mut self, mesh: &u8) {
        assert!(self.card.contains(mesh));
        self.card.retain(|other| other != mesh);
    }

    fn make_room(&mut self, _: &Vec<Surface<World>>) {
        (self.store, self.answers) = self.room.take().expect("a job runs, or room was made already");
    }
}

fn answer(value: u8, item: u8) -> LookAnswer<World> {
    LookAnswer { read: vec![(0, value)], named: says(value, item) }
}

#[derive(Clone)]
pub struct State {
    pub surfaces: Surfaces<World>,
    pub world: World,
}

impl Hash for State {
    fn hash<H: Hasher>(&self, hasher: &mut H) {
        // Every field is named, so a new one cannot be forgotten.
        let State { surfaces: Surfaces { surfaces, card, relied, job, went, exports, clock }, world } = self;
        (card, relied, went, exports, clock, world, surfaces.len()).hash(hasher);
        for Surface { name, kind, items } in surfaces {
            (name, kind, items.len()).hash(hasher);
            for Placed { watched, lane, place, served } in items {
                (watched, lane, place, served).hash(hasher);
            }
        }
        match job {
            None => 0.hash(hasher),
            Some(Job::Look { surface, item }) => (1, surface, item).hash(hasher),
            Some(Job::Build { shape }) => (2, shape).hash(hasher),
            Some(Job::Export(export)) => (3, export).hash(hasher),
        }
    }
}

/// What happened, for the story of a mistake.
pub fn tell(happened: &Happened<World>, world: &World) -> String {
    let what = match happened {
        Happened::Changed => "a change".to_owned(),
        Happened::Made(surface, _) => format!("surface {surface} is made"),
        Happened::Gone(surface) => format!("surface {surface} goes"),
        Happened::ExportAsked(_) => "an export is asked for".to_owned(),
        Happened::LookEnded(answer) => format!("a look ends with {:?}", answer.named),
        Happened::BuildEnded => "a build ends".to_owned(),
        Happened::ExportEnded => "an export ends".to_owned(),
        Happened::LeftPicture(surface, item, shape) => {
            format!("shape {shape:03b} leaves the picture of item {item} on surface {surface}")
        }
        Happened::DidNotFit(meshes) => format!("the graphics card refuses {meshes:?}"),
    };
    format!("{what}, with {world:?}")
}

impl Scene {
    pub fn start(&self) -> State {
        let count = self.surfaces.len();
        let mut world = World {
            items: vec![Vec::new(); count],
            values: vec![0; count],
            store: vec![Mesh::Missing; usize::from(MESHES)],
            answers: vec![false; usize::from(self.values)],
            card: Vec::new(),
            boxes: vec![0; count],
            looks_at: 0,
            arrives: self.arrives,
            asked: Vec::new(),
            room: None,
        };
        let mut surfaces = Surfaces::default();
        for (name, kind) in (0..).zip(self.surfaces) {
            world.room = Some((world.store.clone(), world.answers.clone()));
            surfaces.step(Happened::Made(name, *kind), &mut world);
        }
        world.room = None;
        State { surfaces, world }
    }

    /// Everything that can happen next, each with the world as it is then.
    pub fn what_can_happen(&self, state: &State) -> Vec<(Happened<World>, World)> {
        let State { surfaces, world } = state;
        let mut all = Vec::new();
        for surface in 0..self.surfaces.len() {
            for value in (0..self.values).filter(|value| *value != world.values[surface]) {
                let mut world = world.clone();
                world.values[surface] = value;
                all.push((Happened::Changed, world));
            }
            for item in 0..self.items {
                let mut world = world.clone();
                let items = &mut world.items[surface];
                match items.iter().position(|other| *other == item) {
                    Some(place) => drop(items.remove(place)),
                    None => items.push(item),
                }
                items.sort_unstable();
                all.push((Happened::Changed, world));
            }
        }
        for surface in &surfaces.surfaces {
            for placed in &surface.items {
                for seen in &placed.lane.seen {
                    let left = Happened::LeftPicture(surface.name, placed.watched.item, seen.named.shape);
                    all.push((left, world.clone()));
                }
            }
        }
        if self.refuses {
            for mesh in &world.card {
                let mut world = world.clone();
                world.card.retain(|other| other != mesh);
                all.push((Happened::DidNotFit(vec![*mesh]), world));
            }
        }
        if let (true, Some(kind)) = (self.goes, self.surfaces.last()) {
            let name = self.surfaces.len() as u8 - 1;
            let is_there = surfaces.surfaces.iter().any(|surface| surface.name == name);
            all.push((if is_there { Happened::Gone(name) } else { Happened::Made(name, *kind) }, world.clone()));
        }
        if self.exports && surfaces.exports.is_empty() {
            all.push((Happened::ExportAsked(0), world.clone()));
        }
        for mesh in (0..world.store.len()).filter(|mesh| self.arrives && world.store[*mesh] == Mesh::Missing) {
            let mut world = world.clone();
            world.store[mesh] = if self.fails && mesh == usize::from(FAILS) { Mesh::Failed } else { Mesh::Here };
            all.push((Happened::Changed, world));
        }
        let ended = match &surfaces.job {
            None => Vec::new(),
            Some(Job::Look { item, .. }) => {
                let mut world = world.clone();
                world.answers[usize::from(world.looks_at)] = true;
                vec![(Happened::LookEnded(answer(world.looks_at, *item)), world)]
            }
            Some(Job::Build { shape }) => self.builds(world, *shape),
            Some(Job::Export(_)) => vec![(Happened::ExportEnded, world.clone())],
        };
        // The store makes room only in a step after which no old job runs.
        let (busy, free) = if surfaces.job.is_some() { (all, ended) } else { (Vec::new(), all) };
        let mut every = busy;
        for (happened, world) in free {
            for room in rooms(&world) {
                every.push((happened.clone(), World { room: Some(room), ..world.clone() }));
            }
        }
        every
    }

    /// The ways a build can end: each mesh that nobody had is made or, when the build was stopped, is not.
    fn builds(&self, world: &World, shape: u8) -> Vec<(Happened<World>, World)> {
        let mut worlds = vec![world.clone()];
        for mesh in meshes(shape) {
            if world.card.contains(&mesh) || world.mesh(&mesh) != Mesh::Missing {
                continue;
            }
            for place in 0..worlds.len() {
                let mut made = worlds[place].clone();
                made.store[usize::from(mesh)] = if self.fails && mesh == FAILS { Mesh::Failed } else { Mesh::Here };
                worlds.push(made);
            }
        }
        worlds.into_iter().map(|world| (Happened::BuildEnded, world)).collect()
    }
}

/// What the store can be when it has made room: as it was, without one of its meshes, or empty.
fn rooms(world: &World) -> Vec<(Vec<Mesh>, Vec<bool>)> {
    let mut rooms = vec![(world.store.clone(), world.answers.clone())];
    for mesh in 0..world.store.len() {
        if world.store[mesh] != Mesh::Missing {
            let mut store = world.store.clone();
            store[mesh] = Mesh::Missing;
            rooms.push((store, world.answers.clone()));
        }
    }
    rooms.push((vec![Mesh::Missing; world.store.len()], vec![false; world.answers.len()]));
    rooms
}
