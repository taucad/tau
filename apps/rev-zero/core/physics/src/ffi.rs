//! The C interface of `cpp/solver.h`, made safe. This is the only unsafe code of the crate.

use std::ffi::{CStr, CString, c_char};
use std::ptr::NonNull;

use crate::check::check;
use crate::{Frame, Grip, Hand, Health, Mjcf, Place, Refusal, Soft, State, Strain, Tendon};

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
    fn solver_step(solver: *mut RawSolver, steps: i32, hand: *const RawHand) -> RawHealth;
    fn solver_pull(solver: *mut RawSolver, pull: i32, amount: f64);
    fn solver_release(solver: *mut RawSolver, tie: i32);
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
    tendons: Vec<String>,
    hand: Option<Hand>,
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
        let made = Self { raw, sizes, bodies, softs, pulls, ties, tendons, hand: None, owed: 0.0 };
        if !(1e-5..=0.1).contains(&sizes.timestep) {
            return Err(Refusal("Its steps are too short or too long".to_owned()));
        }
        if made.ties.iter().flatten().any(|one| *one >= constraints) {
            return Err(Refusal("A tie holds with something that is not there".to_owned()));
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
        // SAFETY: the solver is ours alone, and `hand` outlives the call.
        let health = unsafe {
            solver_step(self.raw.as_ptr(), steps as i32, hand.as_ref().map_or(std::ptr::null(), std::ptr::from_ref))
        };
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
        for one in self.ties.get(tie).into_iter().flatten() {
            // SAFETY: every index was found to be in range when the world was made.
            unsafe { solver_release(self.raw.as_ptr(), *one as i32) }
        }
    }

    pub fn frame(&self, into: &mut Frame) {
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
    }

    pub fn save(&self) -> State {
        let mut values = vec![0.0; self.sizes.state as usize];
        // SAFETY: the solver writes as many numbers as it said a state has.
        unsafe { solver_save(self.raw.as_ptr(), values.as_mut_ptr()) };
        State { values, owed: self.owed, exact: self.sizes.exact }
    }

    /// Goes back to a state, also after the run diverged. One of another world changes nothing.
    pub fn restore(&mut self, state: &State) {
        if state.values.len() == self.sizes.state as usize {
            self.owed = state.owed;
            self.hand = None;
            // SAFETY: the length is the one the solver reads. A failure is told by the next step.
            unsafe { solver_restore(self.raw.as_ptr(), state.values.as_ptr()) };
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
