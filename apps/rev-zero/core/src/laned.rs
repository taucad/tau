//! Runs what [`crate::protocol::lane`] decides: one call at a time is inside OpenCascade, each on a thread of its own, and
//! nobody waits for one that does not end.
//!
//! Nothing here decides. Whoever asks waits on its own thread and moves the lane's clock while it does, so the lane needs
//! no thread to watch it. Work that nobody waits for is told to stop, and if it does not, the next that asks leaves it behind.

use std::any::Any;
use std::cell::Cell;
use std::collections::HashMap;
use std::collections::hash_map::Entry;
use std::fs;
use std::hash::Hasher as _;
use std::panic::{AssertUnwindSafe, catch_unwind};
use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, AtomicU32, Ordering};
use std::sync::{Arc, Condvar, LazyLock, Mutex, MutexGuard, OnceLock, PoisonError};
use std::time::{Duration, Instant};

use rev_zero_replicad::{self as replicad, Asked, Error, Mesh, Model, Part, Program, Shape};

use crate::engine::{STACK_BYTES, is_for_person};
use crate::kernel::{BUILD, Identity, KeyHasher, LEFT, Stop};
use crate::kernel_news;
use crate::protocol::lane::{self, HOLDERS, Lane, LaneEvent, PERSON, Told, Unfinished};

/// How long one call may take. The dearest that a real model was seen to make took 46 seconds.
static ALLOWED: AtomicU32 = AtomicU32::new(180_000);
/// How long somebody waits for an answer, its turn included.
const WITHIN: u32 = 600_000;
/// How often whoever waits looks whether it still wants the answer.
const LOOK: Duration = Duration::from_millis(100);
/// The app can be put to sleep between two looks, and nothing ran meanwhile.
const TICK_MOST: u32 = 2_000;
/// The file of what took too long, beside the finished shapes.
const SPENT: &str = "took-too-long";

type Answer = Arc<dyn Any + Send + Sync>;

/// What there is to do for one key. It can begin more than once.
#[derive(Clone)]
struct Work {
    engine: Arc<replicad::Engine>,
    run: Arc<dyn Fn(&replicad::Engine, Asked<'_>) -> Answer + Send + Sync>,
    /// When it was asked for.
    since: Instant,
}

struct State {
    lane: Lane,
    works: HashMap<u64, Work>,
    taken: [bool; HOLDERS],
    told: [Option<(Told, Option<Answer>)>; HOLDERS],
    /// How long each key ran without an end.
    spent: HashMap<u64, u32>,
    file: Option<PathBuf>,
    looked: Instant,
    running: Option<Running>,
}

/// The call in the lane.
struct Running {
    /// What it asks while it works.
    stop: Arc<AtomicBool>,
    /// When it was told to stop.
    told: Arc<OnceLock<Instant>>,
    engine: Arc<replicad::Engine>,
}

struct Desk {
    state: Mutex<State>,
    news: Condvar,
}

static DESK: LazyLock<Desk> = LazyLock::new(|| Desk {
    state: Mutex::new(State {
        lane: lane::lane_initial(),
        works: HashMap::new(),
        taken: [false; HOLDERS],
        told: [const { None }; HOLDERS],
        spent: HashMap::new(),
        file: None,
        looked: Instant::now(),
        running: None,
    }),
    news: Condvar::new(),
});

/// Keeps what took too long in this folder, so that the next launch does not begin it again.
pub(crate) fn remember_in(folder: &std::path::Path) {
    let mut state = lock();
    if state.file.is_some() {
        return;
    }
    let file = folder.join(SPENT);
    // Another version of the app can do better, so what an older one wrote says nothing.
    let said = fs::read_to_string(&file).unwrap_or_default();
    let mut lines = said.lines();
    if lines.next() == Some(BUILD) {
        let read = |line: &str| {
            let (key, ran) = line.split_once(' ')?;
            Some((u64::from_str_radix(key, 16).ok()?, ran.parse().ok()?))
        };
        state.spent.extend(lines.filter_map(read));
    }
    state.file = Some(file);
}

fn lock() -> MutexGuard<'static, State> {
    // Each change of it is whole before the next can fail.
    DESK.state.lock().unwrap_or_else(PoisonError::into_inner)
}

impl State {
    fn step(&mut self, event: LaneEvent, answer: Option<Answer>) {
        let mut next = Some((event, answer));
        while let Some((event, answer)) = next.take() {
            let did = lane::lane_step(&mut self.lane, event);
            if let Some((key, ran)) = did.remember {
                self.remember(key, ran);
            }
            for (told, said) in self.told.iter_mut().zip(did.told) {
                if let Some(said) = said {
                    *told = Some((said, answer.clone()));
                }
            }
            if did.stop.is_some() {
                if let Some(Running { stop, told, .. }) = &self.running {
                    told.get_or_init(Instant::now);
                    stop.store(true, Ordering::Release);
                }
            }
            if did.leave {
                if let Some(Running { engine, .. }) = self.running.take() {
                    engine.leave();
                    LEFT.fetch_add(1, Ordering::AcqRel);
                }
            }
            if let Some((run, key)) = did.start {
                next = self.start(run, key).err().map(|answer| (LaneEvent::Ended { run }, Some(answer)));
            }
        }
        let lane = &self.lane;
        let waits = |key: u64| lane.waits.iter().flatten().any(|wait| wait.key == key);
        let queued = |key: u64| lane.queue.iter().flatten().any(|job| job.key == key);
        self.works.retain(|key, _| waits(*key) || queued(*key));
        DESK.news.notify_all();
    }

    fn start(&mut self, run: u32, key: u64) -> Result<(), Answer> {
        let Some(Work { engine, run: work, since }) = self.works.get(&key).cloned() else {
            return Err(Arc::new(()));
        };
        let stop = Arc::new(AtomicBool::new(false));
        let told = Arc::new(OnceLock::<Instant>::new());
        self.running = Some(Running { stop: Arc::clone(&stop), told: Arc::clone(&told), engine: Arc::clone(&engine) });
        kernel_news::took("OpenCascade, waiting for its turn", since.elapsed());
        let job = move || {
            let began = Instant::now();
            let answer = catch_unwind(AssertUnwindSafe(|| work(&engine, &|| stop.load(Ordering::Acquire))));
            // Its answers are of no use, and so is what it can say of itself, once it was told to stop.
            let answer = answer.unwrap_or_else(|_| Arc::new(()));
            kernel_news::took("OpenCascade, one call", began.elapsed());
            if let Some(told) = told.get() {
                kernel_news::took("OpenCascade, from being told to stop until it did", told.elapsed());
            }
            let mut state = lock();
            let event = if stop.load(Ordering::Acquire) { LaneEvent::Heeded { run } } else { LaneEvent::Ended { run } };
            state.step(event, Some(answer));
        };
        let begun = std::thread::Builder::new().name("rev-zero-kernel".to_owned()).stack_size(STACK_BYTES).spawn(job);
        begun.map(|_| ()).map_err(|_| Arc::new(()) as Answer)
    }

    /// Moves the clock to now.
    fn tick(&mut self) {
        let passed = u32::try_from(self.looked.elapsed().as_millis()).unwrap_or(u32::MAX);
        if passed > 0 {
            self.looked = Instant::now();
            self.step(LaneEvent::Tick { passed: passed.min(TICK_MOST) }, None);
        }
    }

    fn remember(&mut self, key: u64, ran: u32) {
        let known = self.spent.entry(key).or_default();
        let allowed = ALLOWED.load(Ordering::Relaxed);
        let is_new = ran >= allowed && *known < allowed;
        *known = ran.max(*known);
        if let (true, Some(file)) = (is_new, &self.file) {
            let spent = self.spent.iter().filter(|(_, ran)| **ran >= allowed);
            let lines: String = spent.map(|(key, ran)| format!("{key:x} {ran}\n")).collect();
            // Without it the next launch tries once more, for as long as this one did.
            let _ = fs::write(file, format!("{BUILD}\n{lines}"));
        }
    }
}

/// For checks: how many milliseconds one call may take from now on.
pub fn allow_kernel_calls(milliseconds: u32) {
    ALLOWED.store(milliseconds, Ordering::Relaxed);
}

/// The answer to one question, when it is the lane's turn. Equal keys are one question.
fn asked<T: Send + Sync + 'static>(
    Laned { engine, own }: &Laned,
    key: u64,
    stop: &Stop,
    again: impl Fn(&T) -> Result<T, Error>,
    work: impl Fn(&replicad::Engine, Asked<'_>) -> Result<T, Error> + Send + Sync + 'static,
) -> Result<T, Error> {
    // Two engines never share an answer.
    let key = key ^ own;
    let began = Instant::now();
    let mut state = lock();
    let holder = loop {
        let free = |place: &usize| !state.taken[*place];
        let own = Some(PERSON).filter(|_| is_for_person()).filter(free);
        if let Some(place) = own.or_else(|| (PERSON + 1..HOLDERS).find(free)) {
            break place;
        }
        if stop.check().is_err() {
            return Err(Error::Stopped);
        }
        if began.elapsed() >= Duration::from_millis(u64::from(WITHIN)) {
            return Err(unfinished(Unfinished::Waiting, 0));
        }
        state = DESK.news.wait_timeout(state, LOOK).unwrap_or_else(PoisonError::into_inner).0;
        state.tick();
    };
    state.taken[holder] = true;
    state.told[holder] = None;
    // Each step forgets the work that nobody waits for, so this comes first.
    state.tick();
    if let Entry::Vacant(place) = state.works.entry(key) {
        place.insert(Work { engine: Arc::clone(engine), run: Arc::new(move |engine, asked| Arc::new(work(engine, asked)) as Answer), since: Instant::now() });
    }
    let remembered = state.spent.get(&key).copied().unwrap_or(0);
    state.step(LaneEvent::Ask { holder, key, allows: ALLOWED.load(Ordering::Relaxed), within: WITHIN, remembered }, None);
    let told = loop {
        if let Some(told) = state.told[holder].take() {
            break Some(told);
        }
        if stop.check().is_err() {
            state.step(LaneEvent::Dropped { holder }, None);
            break None;
        }
        state = DESK.news.wait_timeout(state, LOOK).unwrap_or_else(PoisonError::into_inner).0;
        state.tick();
    };
    state.taken[holder] = false;
    drop(state);
    DESK.news.notify_all();
    match told {
        None => Err(Error::Stopped),
        Some((Told::Unfinished { why, ran }, _)) => Err(unfinished(why, ran)),
        Some((Told::Done, answer)) => {
            let answer = answer.and_then(|answer| answer.downcast::<Result<T, Error>>().ok());
            let answer = answer.ok_or_else(|| Error::Unfinished("The kernel failed".to_owned()))?;
            // Most often nobody else asked.
            Arc::try_unwrap(answer).unwrap_or_else(|answer| answer.as_ref().as_ref().map_err(Clone::clone).and_then(again))
        }
    }
}

/// What the person and the assistant are told. The first three are about the model and stay true for as long as it is the same.
fn unfinished(why: Unfinished, ran: u32) -> Error {
    let ran = ran / 1_000;
    match why {
        Unfinished::TookTooLong | Unfinished::EngineLeft => Error::Failed(format!(
            "One step took longer than {ran} seconds and was stopped. Make this part simpler: fewer cuts in one step, fewer edges to round, or fewer faces"
        )),
        Unfinished::Remembered => Error::Failed(format!(
            "One step took longer than {ran} seconds before, so it was not tried again. Make this part simpler: fewer cuts in one step, fewer edges to round, or fewer faces"
        )),
        Unfinished::StillRunning => Error::Unfinished("The kernel still works on it. Ask again in a while".to_owned()),
        Unfinished::Waiting => Error::Unfinished("The kernel works on another model. Ask again in a while".to_owned()),
        Unfinished::Gone => Error::Unfinished("OpenCascade does not answer any more. Close Rev0 and open it again".to_owned()),
    }
}

/// OpenCascade as the rest of the core has it: each call takes its turn in the lane.
#[derive(Clone, Default)]
pub(crate) struct Laned {
    engine: Arc<replicad::Engine>,
    /// Tells its questions from those of the engine that the whole app has. 0 for that one.
    own: u64,
}

/// Names a call by all that it reads.
struct Question(KeyHasher);

impl Question {
    fn new(of: &'static str) -> Self {
        Self(KeyHasher::new(Identity { id: of, version: "1" }))
    }

    fn text(mut self, text: &str) -> Self {
        self.0.write_usize(text.len());
        self.0.write(text.as_bytes());
        self
    }

    fn shapes<'a>(mut self, shapes: impl Iterator<Item = &'a Shape>) -> Self {
        for shape in shapes {
            self.0.write(&shape.name());
        }
        self
    }

    fn number(mut self, number: f64) -> Self {
        self.0.write_u64(number.to_bits());
        self
    }

    fn key(self) -> u64 {
        self.0.key().mesh_key(0)
    }
}

fn shared(shapes: &[&Shape]) -> Result<Vec<Shape>, Error> {
    shapes.iter().map(|shape| shape.shared()).collect()
}

/// The parts of a model with their triangles, each corner found on the exact surface, for how they move with a slider.
pub(crate) struct Surfaces {
    program: Program,
    model: Model,
    surfaces: Vec<replicad::Surface>,
}

/// A slider, as [`replicad::Slider`] has it.
pub(crate) struct Slid {
    pub name: String,
    pub value: f64,
    pub ends: (f64, f64),
    pub values: Box<dyn Fn(f64) -> String + Send + Sync>,
}

/// What a slider does to each part, and how often the model was built to find out.
pub(crate) type Moved = (Vec<replicad::Moves>, u32);

impl Laned {
    /// An engine that knows nothing of what the app made before, and keeps nothing for it.
    pub fn alone() -> Self {
        Self { engine: Arc::default(), own: 0x5bd1_e995_9d1b_54a5 }
    }

    /// What the calls of scripts took since this was asked last.
    pub fn spent(&self) -> Result<Vec<replicad::Spent>, Error> {
        self.engine.spent()
    }

    /// `finer` gives how far a triangle may stray and turn, for the size of the model.
    pub fn surfaces(&self, program: &Program, values: &str, finer: fn(f64) -> (f64, f64), stop: &Stop) -> Result<Arc<Surfaces>, Error> {
        self.script("surfaces", program, values, stop, |known| Ok(Arc::clone(known)), move |engine, program, values, asked| {
            let model = engine.run(program, values, asked)?;
            let shapes: Vec<_> = model.parts.iter().map(|part| &part.shape).collect();
            let (stray, turn) = finer(engine.size(&shapes)?);
            let surface = |part: &Part| engine.surface(part, &engine.mesh(&[&part.shape], stray, turn, asked)?, asked);
            let surfaces = model.parts.iter().map(surface).collect::<Result<_, _>>()?;
            Ok(Arc::new(Surfaces { program: program.clone(), model, surfaces }))
        })
    }

    pub fn moves(&self, of: &Arc<Surfaces>, slid: Slid, stop: &Stop) -> Result<Moved, Error> {
        let question = of.program.texts().fold(Question::new("moves").text(&slid.name), Question::text);
        let (key, of) = (question.number(slid.value).key(), Arc::clone(of));
        asked(self, key, stop, |moved: &Moved| Ok(moved.clone()), move |engine, asked| {
            let builds = Cell::new(0);
            let values = |at: f64| {
                builds.set(builds.get() + 1);
                (slid.values)(at)
            };
            let slider = replicad::Slider { value: slid.value, ends: slid.ends, values: &values };
            Ok((engine.moves(&of.program, &of.model, &of.surfaces, &slider, asked)?, builds.get()))
        })
    }

    fn script<T: Send + Sync + 'static>(
        &self,
        of: &'static str,
        program: &Program,
        values: &str,
        stop: &Stop,
        again: impl Fn(&T) -> Result<T, Error>,
        work: impl Fn(&replicad::Engine, &Program, &str, Asked<'_>) -> Result<T, Error> + Send + Sync + 'static,
    ) -> Result<T, Error> {
        let key = program.texts().fold(Question::new(of).text(values), Question::text).key();
        let (program, values) = (program.clone(), values.to_owned());
        asked(self, key, stop, again, move |engine, asked| work(engine, &program, &values, asked))
    }

    pub fn run(&self, program: &Program, values: &str, stop: &Stop) -> Result<Model, Error> {
        self.script("run", program, values, stop, Model::shared, replicad::Engine::run)
    }

    pub fn flat(&self, program: &Program, values: &str, stop: &Stop) -> Result<String, Error> {
        self.script("flat", program, values, stop, |flat| Ok(flat.clone()), replicad::Engine::flat)
    }

    pub fn sides(&self, program: &Program, values: &str, stop: &Stop) -> Result<Vec<Option<[f64; 3]>>, Error> {
        self.script("sides", program, values, stop, |sides| Ok(sides.clone()), replicad::Engine::sides)
    }

    pub fn ask(&self, program: &Program, values: &str, stop: &Stop) -> Result<(String, Vec<String>), Error> {
        self.script("ask", program, values, stop, |answer| Ok(answer.clone()), replicad::Engine::ask)
    }

    pub fn size(&self, shapes: &[&Shape], stop: &Stop) -> Result<f64, Error> {
        let (key, shapes) = (Question::new("size").shapes(shapes.iter().copied()).key(), shared(shapes)?);
        asked(self, key, stop, |size| Ok(*size), move |engine, _| engine.size(&shapes.iter().collect::<Vec<_>>()))
    }

    pub fn mesh(&self, shapes: &[&Shape], stray: f64, turn: f64, with_edges: bool, stop: &Stop) -> Result<Mesh, Error> {
        let question = Question::new(if with_edges { "mesh and edges" } else { "mesh" });
        let key = question.shapes(shapes.iter().copied()).number(stray).number(turn).key();
        let shapes = shared(shapes)?;
        asked(self, key, stop, |mesh: &Mesh| Ok(mesh.clone()), move |engine, asked| {
            let shapes: Vec<_> = shapes.iter().collect();
            if with_edges { engine.mesh_with_edges(&shapes, stray, turn, asked) } else { engine.mesh(&shapes, stray, turn, asked) }
        })
    }

    pub fn volume(&self, shape: &Shape, accuracy: f64, stop: &Stop) -> Result<f64, Error> {
        let (key, shape) = (Question::new("volume").shapes([shape].into_iter()).number(accuracy).key(), shape.shared()?);
        asked(self, key, stop, |volume| Ok(*volume), move |engine, _| engine.volume(&shape, accuracy).map(|(volume, _)| volume))
    }

    pub fn step(&self, parts: &[Part], stop: &Stop) -> Result<String, Error> {
        let question = Question::new("step").shapes(parts.iter().map(|part| &part.shape));
        let key = parts.iter().fold(question, |question, part| question.text(&part.title)).key();
        let parts = parts.iter().map(Part::shared).collect::<Result<Vec<_>, _>>()?;
        asked(self, key, stop, |file: &String| Ok(file.clone()), move |engine, asked| engine.step(&parts, asked))
    }

    /// A call that never ends ([`replicad::Engine::stall`]).
    pub fn stall(&self, name: &str, stop: &Stop) -> Result<(), Error> {
        asked(self, Question::new("stall").text(name).key(), stop, |_| Ok(()), |engine, _| engine.stall())
    }

    pub fn trim(&self, bytes: usize) {
        self.engine.trim(bytes);
    }
}
