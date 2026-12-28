//! What is worked out again after a change, and what the engine keeps.
//!
//! A task works out one value and asks for others while it does, one at a time. What it asked and was told, with what it
//! answered, is a fact. A fact stays true for ever, so nothing is ever marked as out of date: a fact is used when all it
//! was told is still so. The registers of a version are the inputs, which nothing works out.
//!
//! `specs/scene-lean/SceneBuild.lean` proves of the same function that it answers what working everything out from nothing
//! would, and runs no task that it need not.

use super::list::List;

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Fact<K, V> {
    pub key: K,
    /// What the task asked for, in order, and what it was told.
    pub reads: List<(K, V)>,
    pub answer: V,
}

/// The facts the engine holds, in memory or on disk. A fact that cannot be read is not there.
pub trait Facts<K, V> {
    /// The facts about one key, by place, the newest in front. `None` past the last one.
    fn about(&self, key: &K, place: usize) -> Option<Fact<K, V>>;
}

/// What a task came to.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Ran<V> {
    Answer(V),
    /// It went wrong in a way that says nothing about its inputs: it was stopped, memory ran short, or the kernel panicked.
    /// The value stands for this look alone and is not kept.
    Passing(V),
}

pub trait Tasks<K, V> {
    /// The value of a register. `None` for what a task works out.
    fn input(&self, key: &K) -> Option<V>;
    /// Runs a task. It learns of other values only through `ask`, and answers the same whenever it is told the same.
    fn run(&self, key: &K, ask: &mut dyn FnMut(&K) -> V) -> Ran<V>;
    /// How deep the tasks below this one may still nest. It is part of the key, and a task gets values only from inputs and
    /// from tasks that may nest less deep, so every look ends.
    fn depth(&self, key: &K) -> u32;
    /// The error that a task is told in place of a value that lies too deep for it.
    fn too_deep(&self) -> V;
}

/// How a key was settled in one look.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum How {
    Input,
    Kept,
    Ran,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Settled<K, V> {
    pub key: K,
    pub value: V,
    pub how: How,
}

/// One look: the value of a key, and all that it rests on.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Looked<K, V> {
    pub value: V,
    /// Every key that was asked for, once. The inputs among them are the registers under the item.
    pub settled: List<Settled<K, V>>,
    /// For the store, when the job ends.
    pub made: List<Fact<K, V>>,
}

struct Look<'a, K, V, F, T> {
    facts: &'a F,
    tasks: &'a T,
    /// `false` for a look that only the store may answer.
    runs: bool,
    settled: List<Settled<K, V>>,
    made: List<Fact<K, V>>,
}

impl<K, V, F, T> Look<'_, K, V, F, T>
where
    K: Clone + PartialEq,
    V: Clone + PartialEq,
    F: Facts<K, V>,
    T: Tasks<K, V>,
{
    /// `None` when a task would have to run and none may.
    fn key(&mut self, key: &K) -> Option<V> {
        if let Some(settled) = self.settled.iter().find(|settled| settled.key == *key) {
            return Some(settled.value.clone());
        }
        let (value, how) = match self.tasks.input(key) {
            Some(value) => (value, How::Input),
            None => {
                let (facts, tasks, runs) = (self.facts, self.tasks, self.runs);
                let done = work_out(facts, tasks, key, runs, &mut |asked| self.told(key, asked))?;
                if let Some(fact) = done.made {
                    self.made.push(fact);
                }
                (done.value, done.how)
            }
        };
        self.settled.push(Settled { key: key.clone(), value: value.clone(), how });
        Some(value)
    }

    /// What the task `by` is told when it asks for `key`.
    fn told(&mut self, by: &K, key: &K) -> Option<V> {
        if self.tasks.input(key).is_some() || self.tasks.depth(key) < self.tasks.depth(by) {
            self.key(key)
        } else {
            Some(self.tasks.too_deep())
        }
    }
}

/// What one task came to.
pub struct Done<K, V> {
    pub value: V,
    pub how: How,
    pub made: Option<Fact<K, V>>,
}

/// Finds what a task answers, from a fact that holds or by running it. `told` gives the values of other keys. Where no
/// task may run it answers `None` for a key that would need one, and so does this.
pub fn work_out<K, V, F, T>(
    facts: &F,
    tasks: &T,
    key: &K,
    runs: bool,
    told: &mut dyn FnMut(&K) -> Option<V>,
) -> Option<Done<K, V>>
where
    K: Clone + PartialEq,
    V: Clone + PartialEq,
    F: Facts<K, V>,
    T: Tasks<K, V>,
{
    let mut place = 0;
    while let Some(fact) = facts.about(key, place) {
        let mut same = true;
        for (read, before) in fact.reads.iter() {
            // What comes after a read that differs was asked because of it, and may mean nothing now.
            if told(read)? != *before {
                same = false;
                break;
            }
        }
        if same {
            return Some(Done { value: fact.answer, how: How::Kept, made: None });
        }
        place += 1;
    }
    if !runs {
        return None;
    }
    let mut reads = List::new();
    let ran = tasks.run(key, &mut |asked| {
        // Where tasks may run, every key has a value.
        let value = told(asked).unwrap_or_else(|| tasks.too_deep());
        reads.push((asked.clone(), value.clone()));
        value
    });
    Some(match ran {
        Ran::Answer(value) => {
            let fact = Fact { key: key.clone(), reads, answer: value.clone() };
            Done { value, how: How::Ran, made: Some(fact) }
        }
        Ran::Passing(value) => Done { value, how: How::Ran, made: None },
    })
}

/// Settles a key, running what has to run.
///
/// It always answers: only [`check`] can come to `None`.
pub fn look<K, V>(facts: &impl Facts<K, V>, tasks: &impl Tasks<K, V>, key: &K) -> Option<Looked<K, V>>
where
    K: Clone + PartialEq,
    V: Clone + PartialEq,
{
    settle(facts, tasks, key, true)
}

/// What [`look`] would answer, when it would run no task for it. This takes no turn at the engine.
pub fn check<K, V>(facts: &impl Facts<K, V>, tasks: &impl Tasks<K, V>, key: &K) -> Option<Looked<K, V>>
where
    K: Clone + PartialEq,
    V: Clone + PartialEq,
{
    settle(facts, tasks, key, false)
}

fn settle<K, V>(facts: &impl Facts<K, V>, tasks: &impl Tasks<K, V>, key: &K, runs: bool) -> Option<Looked<K, V>>
where
    K: Clone + PartialEq,
    V: Clone + PartialEq,
{
    let mut look = Look { facts, tasks, runs, settled: List::new(), made: List::new() };
    let value = look.key(key)?;
    Some(Looked { value, settled: look.settled, made: look.made })
}

/// Where a mesh is for the surface that asks. What its graphics card has when a job begins stays there until the job ends.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
pub enum Mesh {
    /// In the store or on the surface's graphics card, with its box and what the kernel said.
    Here,
    Missing,
    /// The kernel could not make it.
    Failed,
}

/// What a surface can do with a shape, which is a list of meshes.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum Shape<M> {
    /// Every mesh is here. A shape with nothing in it is built.
    Built,
    /// A mesh of it cannot be made, so no build is begun for it.
    Lost,
    /// A build makes these, each once, and goes on past one that cannot be made.
    Lacks(List<M>),
}

pub fn shape_of<M: Clone + PartialEq>(meshes: &List<M>, mesh: impl Fn(&M) -> Mesh) -> Shape<M> {
    let mut lacks = List::new();
    for key in meshes.iter() {
        match mesh(key) {
            Mesh::Here => {}
            Mesh::Failed => return Shape::Lost,
            Mesh::Missing => super::history::include(&mut lacks, key.clone()),
        }
    }
    if lacks.is_empty() {
        Shape::Built
    } else {
        Shape::Lacks(lacks)
    }
}

/// What the engine knows of a fact or a mesh that it holds.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Kept {
    pub bytes: u64,
    /// A higher number was used later.
    pub used: u64,
    /// Whether an item on a surface rests on it.
    pub shown: bool,
    pub in_memory: bool,
    pub on_disk: bool,
}

/// What to do with one that the engine holds, by its place in the list.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Room {
    /// Out of memory. The disk has it.
    Leave(usize),
    /// To the disk. It can leave memory when it is there.
    Write(usize),
    /// Gone from memory and from the disk.
    Drop(usize),
}

/// Makes room in memory. What the disk has leaves first. Then what waits is written, the oldest first. Only when the
/// disk takes nothing are facts lost for it, and then first those that nothing on a surface rests on.
pub fn evict_memory(kept: &List<Kept>, budget: u64, writable: bool) -> List<Room> {
    let mut held = 0u64;
    kept.iter().filter(|one| one.in_memory).for_each(|one| held = held.saturating_add(one.bytes));
    let mut room = List::new();
    let over = held.saturating_sub(budget);
    let over = pick(
        kept,
        over,
        |one| (one.in_memory && one.on_disk).then_some((one.shown, one.used)),
        |place| {
            room.push(Room::Leave(place));
        },
    );
    let waits = |one: &Kept| one.in_memory && !one.on_disk;
    if writable {
        pick(kept, over, |one| waits(one).then_some((false, one.used)), |place| room.push(Room::Write(place)));
    } else {
        pick(kept, over, |one| waits(one).then_some((one.shown, one.used)), |place| room.push(Room::Drop(place)));
    }
    room
}

/// Makes room on the disk: first what nothing on a surface rests on, the least recently used first.
pub fn evict_disk(kept: &List<Kept>, budget: u64) -> List<Room> {
    let mut held = 0u64;
    kept.iter().filter(|one| one.on_disk).for_each(|one| held = held.saturating_add(one.bytes));
    let mut room = List::new();
    let over = held.saturating_sub(budget);
    pick(kept, over, |one| one.on_disk.then_some((one.shown, one.used)), |place| room.push(Room::Drop(place)));
    room
}

/// Takes the lowest in rank, one after the other, until their bytes make up for what is `over`. Those without a rank
/// stay. Returns what is still over.
fn pick(
    kept: &List<Kept>,
    mut over: u64,
    rank: impl Fn(&Kept) -> Option<(bool, u64)>,
    mut take: impl FnMut(usize),
) -> u64 {
    let mut left = List::new();
    kept.iter().for_each(|one| left.push(rank(one).map(|rank| (rank, one.bytes))));
    while over > 0 {
        let mut next: Option<(usize, (bool, u64), u64)> = None;
        for (place, one) in left.iter().enumerate() {
            let Some((rank, bytes)) = *one else { continue };
            if next.is_none_or(|(_, lowest, _)| rank < lowest) {
                next = Some((place, rank, bytes));
            }
        }
        let Some((place, _, bytes)) = next else { break };
        left.iter_mut().skip(place).take(1).for_each(|one| *one = None);
        take(place);
        over = over.saturating_sub(bytes);
    }
    over
}

/// Which facts about one key go when there are more than `most`: the ones used longest ago that nothing on a surface
/// rests on.
pub fn evict_crowd(about: &List<Kept>, most: usize) -> List<Room> {
    let mut room = List::new();
    let mut each = List::new();
    about.iter().for_each(|one| each.push(Kept { bytes: 1, ..*one }));
    let over = about.len().saturating_sub(most) as u64;
    pick(&each, over, |one| (!one.shown).then_some((false, one.used)), |place| room.push(Room::Drop(place)));
    room
}
