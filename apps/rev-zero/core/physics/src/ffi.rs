//! The C interface of `cpp/solver.h`, made safe. This is the only unsafe code of the crate.

use std::ffi::{CStr, CString, c_char};
use std::ptr::NonNull;

use crate::check::check;
use crate::rules::{Event, Hold, claim, good, holds};
use crate::{Account, Course, Frame, Grip, Hand, Health, Mjcf, Place, Refusal, Soft, State, Strain, Tendon};

#[repr(C)]
struct RawSolver {
    _private: [u8; 0],
}

#[repr(C)]
struct RawFile {
    name: *const c_char,
    bytes: *const u8,
    length: usize,
}

#[repr(C)]
struct RawHand {
    body: i32,
    soft: i32,
    point: i32,
    at: [f64; 3],
    to: [f64; 3],
    stiffness: f64,
    most: f64,
}

#[repr(C)]
#[derive(Clone, Copy)]
struct RawSizes {
    bodies: i32,
    softs: i32,
    points: i32,
    pulls: i32,
    ties: i32,
    tendons: i32,
    state: i32,
    timestep: f64,
    exact: bool,
}

#[repr(C)]
#[derive(Clone, Copy, Debug, Default, PartialEq)]
pub(crate) struct RawStrain {
    at: [f64; 3],
    force: [f64; 3],
    torque: [f64; 3],
}

#[repr(C)]
struct RawHealth {
    kind: i32,
    body: i32,
    time: f64,
}

unsafe extern "C" {
    fn solver_said() -> *const c_char;
    fn solver_new(text: *const c_char, length: usize, files: *const RawFile, count: usize) -> *mut RawSolver;
    fn solver_free(solver: *mut RawSolver);
    fn solver_sizes(solver: *const RawSolver) -> RawSizes;
    fn solver_name(solver: *const RawSolver, kind: i32, index: i32) -> *const c_char;
    fn solver_soft(solver: *const RawSolver, soft: i32, first: *mut i32, count: *mut i32);
    fn solver_step(solver: *mut RawSolver, steps: i32, hand: *const RawHand, led: *const i32, count: i32, places: *const Place) -> RawHealth;
    fn solver_can_lead(solver: *const RawSolver, body: i32) -> bool;
    fn solver_open_account(solver: *mut RawSolver) -> bool;
    fn solver_account(solver: *const RawSolver, to: *mut Account) -> bool;
    fn solver_time(solver: *const RawSolver) -> f64;
    fn solver_pull(solver: *mut RawSolver, pull: i32, amount: f64);
    fn solver_fall(solver: *mut RawSolver, gravity: *const f64);
    fn solver_held(solver: *const RawSolver, constraint: i32) -> bool;
    fn solver_hold(solver: *mut RawSolver, constraint: i32, held: bool);
    fn solver_frame(
        solver: *const RawSolver,
        time: *mut f64,
        still: *mut f64,
        places: *mut Place,
        points: *mut [f64; 3],
        pulls: *mut f64,
        ties: *mut RawStrain,
        tendons: *mut Tendon,
        hand: *mut f64,
    );
    fn solver_path(solver: *const RawSolver) -> i32;
    fn solver_paths(solver: *const RawSolver, points: *mut [f64; 3]);
    fn solver_save(solver: *const RawSolver, state: *mut f64);
    fn solver_restore(solver: *mut RawSolver, state: *const f64) -> bool;
}

// `solver_frame` writes seven numbers a body.
const _: () = assert!(size_of::<Place>() == 56);

/// The longest stretch one call works out.
const LONGEST: f64 = 10.0;

/// A world that moves. It belongs to one thread at a time, and never to the main one.
pub struct Simulation {
    raw: NonNull<RawSolver>,
    sizes: RawSizes,
    bodies: Vec<String>,
    softs: Vec<Soft>,
    pulls: Vec<String>,
    /// The constraints of each tie.
    ties: Vec<Vec<usize>>,
    /// The tie of each constraint, and whether the constraint still holds.
    owners: Vec<Option<usize>>,
    held: Vec<bool>,
    /// Whether what the solver has can be shown.
    is_good: bool,
    tendons: Vec<String>,
    hand: Option<Hand>,
    /// The bodies that go their own way, and where that is.
    led: Vec<(i32, Course)>,
    /// Time asked for that did not fill a step yet.
    owed: f64,
}

// SAFETY: MuJoCo keeps all of a run in its model and its data, and the jump target of a mistake is a thread's own.
unsafe impl Send for Simulation {}

impl Drop for Simulation {
    fn drop(&mut self) {
        // SAFETY: made by `solver_new`, and freed once.
        unsafe { solver_free(self.raw.as_ptr()) }
    }
}

impl Simulation {
    pub fn new(world: &Mjcf) -> Result<Self, Refusal> {
        check(world)?;
        let unreadable = |_| Refusal("It has a name that cannot be read".to_owned());
        let text = CString::new(world.text.as_str()).map_err(unreadable)?;
        let names = world.files.iter().map(|(name, _)| CString::new(name.as_str())).collect::<Result<Vec<_>, _>>().map_err(unreadable)?;
        let files: Vec<RawFile> = names
            .iter()
            .zip(&world.files)
            .map(|(name, (_, bytes))| RawFile { name: name.as_ptr(), bytes: bytes.as_ptr(), length: bytes.len() })
            .collect();
        // SAFETY: every pointer outlives the call, which copies what it keeps.
        let raw = unsafe { solver_new(text.as_ptr(), world.text.len(), files.as_ptr(), files.len()) };
        let Some(raw) = NonNull::new(raw) else { return Err(Refusal(said())) };
        // SAFETY: `raw` is the solver just made.
        let sizes = unsafe { solver_sizes(raw.as_ptr()) };
        let names = |kind: i32, count: i32| -> Vec<String> {
            // SAFETY: the index is below the count the solver gave for its kind. The name is copied at once.
            (0..count).map(|index| unsafe { read(solver_name(raw.as_ptr(), kind, index)) }).collect()
        };
        let softs = names(1, sizes.softs)
            .into_iter()
            .zip(0..)
            .map(|(name, index)| {
                let (mut first, mut count) = (0, 0);
                // SAFETY: as above, and both answers go to values of ours.
                unsafe { solver_soft(raw.as_ptr(), index, &mut first, &mut count) };
                Soft { name, points: first as usize..(first + count) as usize }
            })
            .collect();
        let (bodies, pulls) = (names(0, sizes.bodies), names(2, sizes.pulls));
        let tendons = names(4, sizes.tendons);
        let constraints = sizes.ties as usize;
        let ties = if world.ties.is_empty() { (0..constraints).map(|one| vec![one]).collect() } else { world.ties.clone() };
        // SAFETY: the index is below the number of constraints the solver gave.
        let held = (0..sizes.ties).map(|one| unsafe { solver_held(raw.as_ptr(), one) }).collect();
        let owners = vec![None; constraints];
        let mut made = Self { raw, sizes, bodies, softs, pulls, ties, owners, held, is_good: true, tendons, hand: None, led: Vec::new(), owed: 0.0 };
        if !(1e-5..=0.1).contains(&sizes.timestep) {
            return Err(Refusal("Its steps are too short or too long".to_owned()));
        }
        for (tie, one) in made.ties.iter().enumerate().flat_map(|(tie, all)| all.iter().map(move |one| (tie, *one))) {
            claim(&mut made.owners, one, tie).ok_or_else(|| Refusal("Two ties hold with the same thing, or with nothing".to_owned()))?;
        }
        Ok(made)
    }

    /// Their names in order, empty where one has none. The first is the ground.
    pub fn bodies(&self) -> &[String] {
        &self.bodies
    }

    pub fn softs(&self) -> &[Soft] {
        &self.softs
    }

    pub fn pulls(&self) -> &[String] {
        &self.pulls
    }

    /// How many ties there are.
    pub fn ties(&self) -> usize {
        self.ties.len()
    }

    pub fn tendons(&self) -> &[String] {
        &self.tendons
    }

    /// From now on a body goes this way, whatever pushes on it. It has to be one that nothing holds and that is far heavier
    /// than all else: what it is pushed by within a step would move it.
    pub fn lead(&mut self, body: usize, course: Course) -> Result<(), Refusal> {
        let index = body as i32;
        // SAFETY: the solver looks whether it has such a body.
        if body >= self.bodies.len() || !unsafe { solver_can_lead(self.raw.as_ptr(), index) } {
            return Err(Refusal("Something that is to go its own way is held".to_owned()));
        }
        self.led.retain(|(other, _)| *other != index);
        self.led.push((index, course));
        Ok(())
    }

    /// Keeps an account of what comes in and what is lost from now on. Without it nobody pays for one.
    pub fn open_account(&mut self) {
        // SAFETY: the solver is ours alone. Where there is no memory for it, there is no account.
        let _ = unsafe { solver_open_account(self.raw.as_ptr()) };
    }

    /// The account as it is now, if one is kept.
    pub fn account(&self) -> Option<Account> {
        let mut account = Account::default();
        // SAFETY: it fills one account, and changes nothing of the solver.
        unsafe { solver_account(self.raw.as_ptr(), &raw mut account) }.then_some(account)
    }

    /// Goes on by this much time, in steps of the world's own. What does not fill a step is kept for the next call.
    /// One call works out ten seconds at most.
    pub fn step(&mut self, seconds: f64) -> Health {
        let seconds = if seconds.is_finite() { seconds.clamp(0.0, LONGEST) } else { 0.0 };
        self.owed += seconds;
        // A hair more, so that a hundred steps of 0.01 are a second.
        let steps = (self.owed / self.sizes.timestep + 1e-6).floor().max(0.0);
        self.owed = (self.owed - steps * self.sizes.timestep).max(0.0);
        let hand = self.hand.map(|hand| {
            let (body, soft, point, at) = match hand.grip {
                Grip::Body { body, at } => (body as i32, -1, 0, at),
                Grip::Soft { soft, point } => (0, soft as i32, point as i32, [0.0; 3]),
            };
            RawHand { body, soft, point, at, to: hand.to, stiffness: hand.stiffness, most: hand.most }
        });
        let led: Vec<i32> = self.led.iter().map(|(body, _)| *body).collect();
        // SAFETY: a number, read from the solver.
        let start = unsafe { solver_time(self.raw.as_ptr()) };
        let moments = if led.is_empty() { 0 } else { steps as usize + 2 };
        let time = |moment: usize| start + (moment as f64 - 1.0) * self.sizes.timestep;
        let places: Vec<Place> = (0..moments).flat_map(|moment| self.led.iter().map(move |(_, course)| course(time(moment)))).collect();
        // SAFETY: the solver is ours alone, `hand` outlives the call, and there is a place for each body that is led a step
        // ago, now and after each step.
        let health = unsafe {
            let hand = hand.as_ref().map_or(std::ptr::null(), std::ptr::from_ref);
            solver_step(self.raw.as_ptr(), steps as i32, hand, led.as_ptr(), led.len() as i32, places.as_ptr())
        };
        self.is_good = good(self.is_good, Event::Stepped { well: health.kind == 0 });
        let what = match health.kind {
            0 => return Health::Fine,
            1 => match self.bodies.get(health.body as usize).filter(|name| !name.is_empty() && health.body > 0) {
                Some(name) => format!("“{name}” moved too fast to be worked out"),
                None => "Something moved too fast to be worked out".to_owned(),
            },
            2 => "Too many things touch at once".to_owned(),
            _ => said(),
        };
        Health::Diverged { what, when: health.time }
    }

    /// Sets how hard a pull pulls. It stays within the range the world gives it.
    pub fn pull(&mut self, pull: usize, amount: f64) {
        if pull < self.pulls.len() && amount.is_finite() {
            // SAFETY: the index is in range.
            unsafe { solver_pull(self.raw.as_ptr(), pull as i32, amount) }
        }
    }

    /// Lets things fall this way from now on, in m/s². It is how the ground leans: the world stays as it is, and down is
    /// somewhere else.
    pub fn fall(&mut self, gravity: [f64; 3]) {
        if gravity.iter().all(|part| part.is_finite()) {
            // SAFETY: the solver is ours alone, and it reads three numbers.
            unsafe { solver_fall(self.raw.as_ptr(), gravity.as_ptr()) }
        }
    }

    /// Takes hold of something, moves the finger, or lets go.
    pub fn hold(&mut self, hand: Option<Hand>) {
        self.hand = hand.filter(|hand| {
            let known = match hand.grip {
                Grip::Body { body, at } => (1..self.bodies.len()).contains(&body) && at.iter().all(|value| value.is_finite()),
                Grip::Soft { soft, point } => self.softs.get(soft).is_some_and(|soft| point < soft.points.len()),
            };
            known && hand.to.iter().all(|value| value.is_finite()) && [hand.stiffness, hand.most].iter().all(|value| value.is_finite() && *value >= 0.0)
        });
    }

    /// Undoes a tie, as when it breaks.
    pub fn release(&mut self, tie: usize) {
        self.hold_on(|_| Hold::Release { tie });
        self.is_good = good(self.is_good, Event::Touched);
    }

    /// Fills in this moment, and says whether it did. After the run diverged it does not: `into` then still has the
    /// last good moment it was given.
    pub fn frame(&self, into: &mut Frame) -> bool {
        if !self.is_good {
            return false;
        }
        into.bodies.resize(self.bodies.len(), Place::default());
        into.points.resize(self.sizes.points as usize, [0.0; 3]);
        into.pulls.resize(self.pulls.len(), 0.0);
        into.strains.resize(self.sizes.ties as usize, RawStrain::default());
        into.tendons.resize(self.tendons.len(), Tendon::default());
        // SAFETY: a count, read from the solver.
        into.paths.resize(unsafe { solver_path(self.raw.as_ptr()) } as usize, [0.0; 3]);
        // SAFETY: each list has just been given the length the solver writes.
        unsafe {
            solver_paths(self.raw.as_ptr(), into.paths.as_mut_ptr());
            solver_frame(
                self.raw.as_ptr(),
                &mut into.time,
                &mut into.still,
                into.bodies.as_mut_ptr(),
                into.points.as_mut_ptr(),
                into.pulls.as_mut_ptr(),
                into.strains.as_mut_ptr(),
                into.tendons.as_mut_ptr(),
                &mut into.hand,
            );
        }
        into.ties.clear();
        into.ties.extend(self.ties.iter().map(|tie| together(&into.strains, tie)));
        true
    }

    pub fn save(&self) -> State {
        let mut values = vec![0.0; self.sizes.state as usize];
        // SAFETY: the solver writes as many numbers as it said a state has.
        unsafe { solver_save(self.raw.as_ptr(), values.as_mut_ptr()) };
        State { values, held: self.held.clone(), owed: self.owed, exact: self.sizes.exact }
    }

    /// Lets the rule decide about every constraint, and tells the solver.
    fn hold_on(&mut self, event: impl Fn(usize) -> Hold) {
        for (one, (owner, held)) in self.owners.iter().zip(&mut self.held).enumerate() {
            *held = holds(*owner, *held, event(one));
            // SAFETY: there is one owner for each constraint of the solver.
            unsafe { solver_hold(self.raw.as_ptr(), one as i32, *held) }
        }
    }

    /// Goes back to a state, also after the run diverged. One of another world changes nothing.
    pub fn restore(&mut self, state: &State) {
        if state.values.len() == self.sizes.state as usize {
            self.owed = state.owed;
            self.hand = None;
            // SAFETY: the length is the one the solver reads. A failure is told by the next step.
            let there = unsafe { solver_restore(self.raw.as_ptr(), state.values.as_ptr()) };
            self.is_good = good(self.is_good, Event::Restored { there });
            self.hold_on(|one| Hold::Restore { held: state.held.get(one).is_some_and(|held| *held) });
        }
    }
}

/// What several constraints pull with as one: their forces added up, and what those turn about the middle.
fn together(strains: &[RawStrain], tie: &[usize]) -> Strain {
    let held = || tie.iter().filter_map(|one| strains.get(*one));
    let middle: [f64; 3] = std::array::from_fn(|i| held().map(|one| one.at[i]).sum::<f64>() / tie.len().max(1) as f64);
    let (mut force, mut torque) = ([0.0; 3], [0.0; 3]);
    for one in held() {
        for i in 0..3 {
            let (j, k) = ((i + 1) % 3, (i + 2) % 3);
            force[i] += one.force[i];
            torque[i] += one.torque[i] + (one.at[j] - middle[j]) * one.force[k] - (one.at[k] - middle[k]) * one.force[j];
        }
    }
    let size = |way: [f64; 3]| way.iter().map(|value| value * value).sum::<f64>().sqrt();
    Strain { force: size(force), torque: size(torque) }
}

/// The reason of this thread's last failure, on one line.
fn said() -> String {
    // SAFETY: the text belongs to the thread and always ends with a zero.
    let text = unsafe { read(solver_said()) };
    let text = text.split_whitespace().collect::<Vec<_>>().join(" ");
    if text.is_empty() { "The world could not be run".to_owned() } else { text }
}

/// # Safety
/// `text` is null or ends with a zero.
unsafe fn read(text: *const c_char) -> String {
    if text.is_null() { String::new() } else { unsafe { CStr::from_ptr(text) }.to_string_lossy().into_owned() }
}
