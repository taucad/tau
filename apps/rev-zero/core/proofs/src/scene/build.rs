use crate::protocol::scene::*;

const KEYS: usize = 4;
/// The first keys are registers. The others are tasks, each of which may nest one deeper than the one before it.
const REGISTERS: usize = 2;
const VALUES: usize = 3;
const TOO_DEEP: usize = 2;
const FACTS: usize = 2;

/// Any task that asks for up to two values: what it asks second depends on what it was told first, and what it answers on
/// both. It may ask for itself and for what lies deeper.
#[derive(Clone, Copy)]
struct Task {
    first: Option<usize>,
    second: [Option<usize>; VALUES],
    answer: [[usize; VALUES]; VALUES],
    /// Something goes wrong each time that it runs in this look.
    fails: bool,
}

fn any_key() -> Option<usize> {
    if kani::any() {
        Some(crate::any_below(KEYS))
    } else {
        None
    }
}

/// Asks for a key by its number written out, so the prover sees where each question leads and need not follow the others.
fn ask_for(key: usize, ask: &mut dyn FnMut(&usize) -> usize) -> usize {
    match key {
        0 => ask(&0),
        1 => ask(&1),
        2 => ask(&2),
        _ => ask(&3),
    }
}

impl Task {
    fn any() -> Task {
        let mut task = Task { first: any_key(), second: [None; VALUES], answer: [[0; VALUES]; VALUES], fails: false };
        for first in 0..VALUES {
            task.second[first] = any_key();
            for second in 0..VALUES {
                task.answer[first][second] = crate::any_below(VALUES);
            }
        }
        task
    }

    fn run(&self, ask: &mut dyn FnMut(&usize) -> usize) -> usize {
        let first = self.first.map_or(0, |key| ask_for(key, ask));
        let second = self.second[first].map_or(0, |key| ask_for(key, ask));
        self.answer[first][second]
    }
}

/// Registers, tasks, and any facts that are true: what a task asks and answers when it is told such values. What an
/// earlier version told it is unknown, so the values are arbitrary.
#[derive(Clone, Copy)]
struct World {
    registers: [usize; REGISTERS],
    tasks: [Task; KEYS - REGISTERS],
    told: [[Option<[usize; 2]>; FACTS]; KEYS - REGISTERS],
}

impl World {
    fn any() -> World {
        let mut world = World {
            registers: [crate::any_below(VALUES), crate::any_below(VALUES)],
            tasks: [Task::any(), Task::any()],
            told: [[None; FACTS]; KEYS - REGISTERS],
        };
        for task in 0..KEYS - REGISTERS {
            for fact in 0..FACTS {
                if kani::any() && (fact == 0 || world.told[task][fact - 1].is_some()) {
                    world.told[task][fact] = Some([crate::any_below(VALUES), crate::any_below(VALUES)]);
                }
            }
        }
        world
    }

    /// The definition: work out every key from the registers, with no facts, the ones that nest least first.
    fn values(&self) -> [usize; KEYS] {
        let mut values = [TOO_DEEP; KEYS];
        values[..REGISTERS].copy_from_slice(&self.registers);
        for (place, task) in self.tasks.iter().enumerate() {
            // What nests as deep as this task or deeper has no value yet, so it reads as too deep.
            values[REGISTERS + place] = task.run(&mut |asked| values[*asked]);
        }
        values
    }

    /// Whether a fact says what its task does when it is told that.
    fn is_true(&self, fact: &Fact<usize, usize>) -> bool {
        let mut place = 0;
        let mut same = true;
        let answer = self.tasks[fact.key - REGISTERS].run(&mut |asked| {
            let read = fact.reads.get(place).copied();
            place += 1;
            match read {
                Some((key, told)) if key == *asked => told,
                _ => {
                    same = false;
                    0
                }
            }
        });
        same && place == fact.reads.len() && answer == fact.answer
    }
}

impl Facts<usize, usize> for World {
    fn about(&self, key: &usize, place: usize) -> Option<Fact<usize, usize>> {
        if *key < REGISTERS || place >= FACTS {
            return None;
        }
        let told = self.told[*key - REGISTERS][place]?;
        let mut reads = List::new();
        let answer = self.tasks[*key - REGISTERS].run(&mut |asked| {
            let value = told[reads.len()];
            reads.push((*asked, value));
            value
        });
        Some(Fact { key: *key, reads, answer })
    }
}

impl Tasks<usize, usize> for World {
    fn input(&self, key: &usize) -> Option<usize> {
        if *key < REGISTERS {
            Some(self.registers[*key])
        } else {
            None
        }
    }

    fn run(&self, key: &usize, ask: &mut dyn FnMut(&usize) -> usize) -> Ran<usize> {
        let task = self.tasks[*key - REGISTERS];
        let answer = task.run(ask);
        if task.fails {
            Ran::Passing(answer)
        } else {
            Ran::Answer(answer)
        }
    }

    fn depth(&self, key: &usize) -> u32 {
        (*key - REGISTERS) as u32
    }

    fn too_deep(&self) -> usize {
        TOO_DEEP
    }
}

/// What a task is told, whatever that is. `None` for a key that would need a task to run where none may.
type Told = [Option<usize>; KEYS];

fn any_told(runs: bool) -> Told {
    let mut told = [None; KEYS];
    for key in 0..KEYS {
        if runs || kani::any() {
            told[key] = Some(crate::any_below(VALUES));
        }
    }
    told
}

fn holds(fact: &Fact<usize, usize>, told: &Told) -> bool {
    fact.reads.iter().all(|(key, before)| told[*key] == Some(*before))
}

/// One step of B1 to B5 and B7: a task comes to what running it would, whatever is stored. It runs exactly when no fact
/// about it holds. The fact that it makes is true, and it makes none when something went wrong that says nothing of what
/// it was told.
#[kani::proof]
#[kani::unwind(5)]
fn a_task_comes_to_what_running_it_would_and_runs_only_when_no_fact_holds() {
    let mut world = World::any();
    let key = REGISTERS;
    world.tasks[0].fails = kani::any();
    let told = any_told(true);
    let done = work_out(&world, &world, &key, true, &mut |asked| told[*asked]).unwrap();
    assert_eq!(done.value, world.tasks[0].run(&mut |asked| told[*asked].unwrap()));
    let mut kept = false;
    let mut place = 0;
    while let Some(fact) = world.about(&key, place) {
        kept |= holds(&fact, &told);
        place += 1;
    }
    assert_eq!(done.how, if kept { How::Kept } else { How::Ran });
    assert_eq!(done.made.is_some(), !kept && !world.tasks[0].fails);
    if let Some(fact) = done.made {
        assert!(fact.key == key && holds(&fact, &told) && world.is_true(&fact));
    }
}

/// One step of the store's answer: it is there exactly when a look would run neither this task nor one that it asks for.
#[kani::proof]
#[kani::unwind(5)]
fn the_store_answers_for_a_task_whenever_nothing_would_run() {
    let world = World::any();
    let key = REGISTERS;
    let told = any_told(false);
    let mut runs = false;
    let done = work_out(&world, &world, &key, true, &mut |asked| {
        runs |= told[*asked].is_none();
        Some(told[*asked].unwrap_or(0))
    })
    .unwrap();
    let kept = work_out(&world, &world, &key, false, &mut |asked| told[*asked]);
    match kept {
        Some(kept) => assert!(!runs && kept.how == How::Kept && done.how == How::Kept && kept.value == done.value),
        None => assert!(runs || done.how == How::Ran),
    }
}

/// Every task as the two proofs above leave it: what running it would come to. One that `fails` is one without a fact
/// that holds.
fn worked_out<K, V, F, T>(
    _: &F,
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
    let mut stops = false;
    let ran = tasks.run(key, &mut |asked| {
        if stops {
            return tasks.too_deep();
        }
        told(asked).unwrap_or_else(|| {
            stops = true;
            tasks.too_deep()
        })
    });
    match ran {
        _ if stops => None,
        Ran::Answer(value) => Some(Done { value, how: How::Kept, made: None }),
        Ran::Passing(value) => runs.then_some(Done { value, how: How::Ran, made: None }),
    }
}

/// B1, B2 and B6: a look ends, and answers what working everything out from the registers would, for the key and for every
/// key that was asked for. Each is listed once. The key here is the one that nests deepest, and what it may ask for is
/// every other.
#[kani::proof]
#[kani::unwind(5)]
#[kani::stub(crate::protocol::scene::work_out, worked_out)]
fn a_look_answers_what_working_it_out_anew_would() {
    let world = World::any();
    let key = KEYS - 1;
    let looked = look(&world, &world, &key).unwrap();
    assert_eq!(looked.value, world.values()[key]);
    for (place, settled) in looked.settled.iter().enumerate() {
        assert_eq!(settled.value, world.values()[settled.key]);
        assert_eq!(settled.how == How::Input, settled.key < REGISTERS);
        assert!(looked.settled.iter().skip(place + 1).all(|other| other.key != settled.key));
    }
}

/// B12: an item keeps its value while the registers under it keep theirs, whatever happens to every other register.
#[kani::proof]
#[kani::unwind(5)]
#[kani::stub(crate::protocol::scene::work_out, worked_out)]
fn a_value_rests_on_the_registers_that_its_look_lists_and_on_no_other() {
    let world = World::any();
    let key = KEYS - 1;
    let looked = look(&world, &world, &key).unwrap();
    let mut later = world;
    for register in 0..REGISTERS {
        if !looked.settled.iter().any(|settled| settled.key == register) {
            later.registers[register] = crate::any_below(VALUES);
        }
    }
    assert_eq!(later.values()[key], looked.value);
}

/// The store answers exactly when a look would run nothing, and then it answers the same, with the same registers under it.
#[kani::proof]
#[kani::unwind(5)]
#[kani::stub(crate::protocol::scene::work_out, worked_out)]
fn the_store_answers_whenever_a_look_would_run_nothing() {
    let mut world = World::any();
    world.tasks[0].fails = kani::any();
    world.tasks[1].fails = kani::any();
    let key = KEYS - 1;
    let looked = look(&world, &world, &key).unwrap();
    let checked = check(&world, &world, &key);
    if looked.settled.iter().any(|settled| settled.how == How::Ran) {
        assert!(checked.is_none());
    } else {
        assert!(checked == Some(looked));
    }
}

fn any_mesh() -> Mesh {
    match kani::any::<u8>() % 3 {
        0 => Mesh::Here,
        1 => Mesh::Missing,
        _ => Mesh::Failed,
    }
}

/// A shape is drawn when every mesh is here. A build makes each mesh that is missing, once, and never one that is here. None
/// is begun for a shape with a mesh that cannot be made.
#[kani::proof]
#[kani::unwind(6)]
fn a_build_makes_what_is_missing_and_nothing_else() {
    let meshes = [any_mesh(), any_mesh(), any_mesh()];
    let mut shape = List::new();
    for _ in 0..crate::any_below(4) {
        shape.push(crate::any_below(3));
    }
    let is = |state: Mesh| shape.iter().any(|mesh| meshes[*mesh] == state);
    match shape_of(&shape, |mesh| meshes[*mesh]) {
        Shape::Built => assert!(!is(Mesh::Missing) && !is(Mesh::Failed)),
        Shape::Lost => assert!(is(Mesh::Failed)),
        Shape::Lacks(lacks) => {
            assert!(!is(Mesh::Failed) && !lacks.is_empty());
            for mesh in 0..3 {
                let missing = meshes[mesh] == Mesh::Missing && shape.iter().any(|other| *other == mesh);
                assert_eq!(lacks.iter().filter(|lack| **lack == mesh).count(), usize::from(missing));
            }
        }
    }
}

const HELD: usize = 3;

fn any_kept() -> List<Kept> {
    let mut kept = List::new();
    for _ in 0..crate::any_below(HELD + 1) {
        let one = Kept {
            bytes: u64::from(kani::any::<u8>()),
            used: u64::from(kani::any::<u8>()),
            shown: kani::any(),
            in_memory: kani::any(),
            on_disk: kani::any(),
        };
        kani::assume(one.in_memory || one.on_disk);
        kept.push(one);
    }
    kept
}

fn place_of(room: &Room) -> usize {
    match room {
        Room::Leave(place) | Room::Write(place) | Room::Drop(place) => *place,
    }
}

fn once_each(room: &List<Room>) -> bool {
    room.iter().enumerate().all(|(at, one)| room.iter().skip(at + 1).all(|other| place_of(other) != place_of(one)))
}

fn bytes(kept: &List<Kept>, counts: impl Fn(usize, &Kept) -> bool) -> u64 {
    kept.iter().enumerate().filter(|(place, one)| counts(*place, one)).map(|(_, one)| one.bytes).sum()
}

/// Memory is back within its budget once this is done. Nothing is lost while the disk takes what waits, what leaves is on
/// the disk, and what waits is touched only when that was not enough.
#[kani::proof]
#[kani::unwind(6)]
fn memory_makes_room_and_loses_nothing_that_can_be_written() {
    let (kept, budget, writable) = (any_kept(), u64::from(kani::any::<u8>()), kani::any());
    let room = evict_memory(&kept, budget, writable);
    assert!(once_each(&room));
    let goes = |place: usize| room.iter().any(|one| place_of(one) == place);
    assert!(bytes(&kept, |place, one| one.in_memory && !goes(place)) <= budget);
    for one in room.iter() {
        let held = kept.get(place_of(one)).unwrap();
        assert!(held.in_memory);
        assert_eq!(matches!(one, Room::Leave(_)), held.on_disk);
        assert_eq!(matches!(one, Room::Write(_)), !held.on_disk && writable);
    }
    if room.iter().any(|one| !matches!(one, Room::Leave(_))) {
        assert!(bytes(&kept, |_, one| one.in_memory && !one.on_disk) > budget);
    }
}

/// What waits is written the oldest first. What is lost is first what no surface uses, and of that the oldest.
#[kani::proof]
#[kani::unwind(6)]
fn memory_gives_up_in_order() {
    let (kept, budget, writable) = (any_kept(), u64::from(kani::any::<u8>()), kani::any());
    let room = evict_memory(&kept, budget, writable);
    if room.is_empty() {
        return;
    }
    let one = room.get(crate::any_below(room.len())).unwrap();
    let place = crate::any_below(kept.len());
    let (gone, stays) = (kept.get(place_of(one)).unwrap(), kept.get(place).unwrap());
    if room.iter().any(|one| place_of(one) == place) || !stays.in_memory || stays.on_disk != gone.on_disk {
        return;
    }
    match one {
        Room::Write(_) => assert!(gone.used <= stays.used),
        _ => assert!((gone.shown, gone.used) <= (stays.shown, stays.used)),
    }
}

/// The disk is back within its budget, and the last one dropped for it was needed.
#[kani::proof]
#[kani::unwind(6)]
fn the_disk_makes_as_much_room_as_it_must() {
    let (kept, budget) = (any_kept(), u64::from(kani::any::<u8>()));
    let room = evict_disk(&kept, budget);
    assert!(once_each(&room));
    let goes = |place: usize| room.iter().any(|one| *one == Room::Drop(place));
    assert!(bytes(&kept, |place, one| one.on_disk && !goes(place)) <= budget);
    if let Some(last) = room.get(room.len().wrapping_sub(1)) {
        assert!(bytes(&kept, |place, one| one.on_disk && (!goes(place) || place == place_of(last))) > budget);
    }
}

/// Nothing that a surface uses is dropped from the disk while something that none uses stays, and of two alike the one
/// used longer ago goes first.
#[kani::proof]
#[kani::unwind(6)]
fn the_disk_keeps_what_is_shown_for_last() {
    let (kept, budget) = (any_kept(), u64::from(kani::any::<u8>()));
    kani::assume(!kept.is_empty());
    let room = evict_disk(&kept, budget);
    let (gone, stays) = (crate::any_below(kept.len()), crate::any_below(kept.len()));
    let goes = |place: usize| room.iter().any(|one| *one == Room::Drop(place));
    if goes(gone) {
        let (gone, other) = (kept.get(gone).unwrap(), kept.get(stays).unwrap());
        assert!(gone.on_disk);
        assert!(goes(stays) || !other.on_disk || (gone.shown, gone.used) <= (other.shown, other.used));
    }
}

/// A key keeps its newest facts, and every one that a surface rests on.
#[kani::proof]
#[kani::unwind(6)]
fn a_key_keeps_its_newest_facts() {
    let (kept, most) = (any_kept(), crate::any_below(HELD + 1));
    let room = evict_crowd(&kept, most);
    assert!(once_each(&room));
    let unshown = kept.iter().filter(|one| !one.shown).count();
    assert_eq!(room.len(), kept.len().saturating_sub(most).min(unshown));
    for one in room.iter() {
        let gone = kept.get(place_of(one)).unwrap();
        assert!(!gone.shown);
        for (place, stays) in kept.iter().enumerate() {
            assert!(stays.shown || room.iter().any(|one| place_of(one) == place) || gone.used <= stays.used);
        }
    }
}
