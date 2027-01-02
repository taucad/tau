//! Builds the steps of a model with SolidGrad.
//!
//! A script in `core/replicad` asks for one step at a time as JSON, and gets a name for the shape it made or a sentence that
//! says why there is none. A shape is named by its step and by the names of what went in, so a step that was made before
//! gives its earlier answer.

mod describe;
mod read;
mod rules;
mod steps;

use std::collections::HashMap;
use std::panic::{AssertUnwindSafe, catch_unwind};
use std::sync::{Arc, Mutex, MutexGuard, OnceLock, PoisonError};
use std::time::{Duration, Instant};

use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use solidgrad_kernel::{Placement, Solid, Var};
pub use solidgrad_kernel::{Stopped, stopping};

/// Three rows of a matrix. The fourth is 0, 0, 0, 1.
pub type Placed = [[f64; 4]; 3];
pub(crate) type Made<T> = Result<T, String>;

const HERE: Placed = [[1.0, 0.0, 0.0, 0.0], [0.0, 1.0, 0.0, 0.0], [0.0, 0.0, 1.0, 0.0]];

/// A solid where it was made, and where it is. Copies share the first and its name.
pub struct Shape {
    pub(crate) base: Arc<Solid>,
    /// The same on every launch for the same steps.
    pub name: [u8; 16],
    pub placed: Placed,
    here: OnceLock<Arc<Solid>>,
}

/// Triangles that face outward.
#[derive(Default)]
pub struct Mesh {
    pub points: Vec<[f64; 3]>,
    pub triangles: Vec<[u32; 3]>,
}

impl Shape {
    fn new(base: Arc<Solid>, name: [u8; 16], placed: Placed) -> Self {
        Self { base, name, placed, here: OnceLock::new() }
    }

    /// The solid where it is.
    pub(crate) fn solid(&self) -> Arc<Solid> {
        if self.placed == HERE {
            return Arc::clone(&self.base);
        }
        let make = || {
            // Two copies in one solid need faces of different names.
            let place = name(&json!(self.placed).to_string());
            Arc::new(Solid::clone(&self.base).placed(&placement(&self.placed)).renamed(&format!("@{}", &hex(place)[..8])))
        };
        Arc::clone(self.here.get_or_init(make))
    }

    /// The outer surface where the shape was made. No triangle strays from it by more than `stray` mm, and neighbours turn
    /// by no more than `turn` radians. Each surface gets what its own size needs, so a small rounding on a large part does not
    /// get as many triangles as the part.
    pub fn mesh(&self, stray: f64, turn: f64) -> Result<Mesh, String> {
        let each: Vec<usize> = describe::radii(&self.base).into_iter().map(|radius| pieces(radius, stray, turn)).collect();
        let most = each.iter().copied().max().unwrap_or(pieces(0.0, stray, turn));
        let made = quietly(|| self.base.mesh_still(most, &each).map_err(|error| error.to_string()));
        // Where surfaces nearly touch, their triangles may only fit together if all are as fine.
        let mesh = made.or_else(|_| quietly(|| self.base.mesh_still(most, &[]).map_err(|error| error.to_string())))?;
        Ok(Mesh { points: mesh.positions, triangles: mesh.triangles })
    }

    /// Whether its place turns it inside out.
    #[must_use]
    pub fn is_mirrored(&self) -> bool {
        placement(&self.placed).mirror
    }

    /// The corners of a box that holds it where it is. It may be somewhat larger than it has to be: this is asked for every
    /// copy after every move of a slider, and the smallest box takes longer to find than most shapes take to make.
    #[must_use]
    pub fn around(&self) -> [[f64; 3]; 2] {
        let (low, high) = (self.base.bounds.lo, self.base.bounds.hi);
        let end = |row: &[f64; 4], pick: fn(f64, f64) -> f64| {
            (0..3).map(|axis| pick(row[axis] * low[axis], row[axis] * high[axis])).sum::<f64>() + row[3]
        };
        [self.placed.each_ref().map(|row| end(row, f64::min)), self.placed.each_ref().map(|row| end(row, f64::max))]
    }

    /// Volume in mm³.
    pub fn volume(&self) -> Result<f64, String> {
        quietly(|| self.base.measure().map(|it| it.volume.value).map_err(|error| error.to_string()))
    }

    /// Whether every rate of the volume is right, in a session that carries some: three times the volume. None when the kernel
    /// says that it does not know one.
    pub fn swells(&self) -> Result<Option<bool>, String> {
        let volume = quietly(|| self.base.measure().map(|it| it.volume).map_err(|error| error.to_string()))?;
        let rates: Option<Vec<f64>> = volume.gradient.iter().copied().collect();
        Ok(rates.filter(|rates| !rates.is_empty()).map(|rates| rules::swells(volume.value, &rates)))
    }

    /// The shape as a STEP file: exact surfaces, in millimetres.
    pub fn step(&self) -> Result<String, String> {
        quietly(|| self.solid().to_step().map_err(|error| error.to_string()))
    }
}

/// How many straight pieces a circle needs, so that none strays by more than `stray` mm or turns by more than `turn` radians.
fn pieces(radius: f64, stray: f64, turn: f64) -> usize {
    let share = (stray / radius.max(1e-9)).clamp(0.0, 1.0);
    let by_stray = std::f64::consts::PI / (1.0 - share).acos().max(1e-3);
    let by_turn = std::f64::consts::TAU / turn;
    by_stray.max(by_turn).ceil().clamp(12.0, 180.0) as usize
}

fn placement(placed: &Placed) -> Placement {
    let turn = placed.map(|[x, y, z, _]| [x, y, z].map(Var::from));
    let [a, b, c] = placed.map(|[x, y, z, _]| [x, y, z]);
    let volume = a[0] * (b[1] * c[2] - b[2] * c[1]) + a[1] * (b[2] * c[0] - b[0] * c[2]) + a[2] * (b[0] * c[1] - b[1] * c[0]);
    Placement { turn, mirror: volume < 0.0, scale: Var::from(1.0), shift: placed.map(|row| read::length(row[3])) }
}

/// `first`, and then `second`.
pub(crate) fn then(first: &Placed, second: &Placed) -> Placed {
    std::array::from_fn(|row| {
        std::array::from_fn(|column| {
            let turned: f64 = (0..3).map(|k| second[row][k] * first[k][column]).sum();
            turned + if column == 3 { second[row][3] } else { 0.0 }
        })
    })
}

fn name(step: &str) -> [u8; 16] {
    let digest: [u8; 32] = Sha256::digest(step.as_bytes()).into();
    std::array::from_fn(|at| digest[at])
}

pub(crate) fn hex(name: [u8; 16]) -> String {
    name.iter().map(|byte| format!("{byte:02x}")).collect()
}

/// A fault inside the kernel costs one step and not the app.
fn quietly<T>(make: impl FnOnce() -> Made<T>) -> Made<T> {
    catch_unwind(AssertUnwindSafe(make)).unwrap_or_else(|_| Err("SolidGrad failed inside this step".to_owned()))
}

#[derive(Default)]
struct Kept {
    /// By the name a script has for them. The number is the last run that used it.
    shapes: HashMap<String, (Made<Arc<Shape>>, u64)>,
    run: u64,
}

/// What one kind of step or question came to, in microseconds.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct Spent {
    pub asked: u64,
    /// How often its answer was not known from before.
    pub made: u64,
    pub took: u64,
    pub longest: u64,
}

/// What the steps of earlier runs made.
#[derive(Default)]
pub struct Session {
    kept: Mutex<Kept>,
    /// By the word that the script side has for them.
    spent: Mutex<HashMap<String, Spent>>,
    /// Says that nobody waits for this run any more.
    stopped: Mutex<Option<Stopped>>,
    /// How many rates each step works out beside its shape.
    rates: usize,
}

impl Session {
    /// One that carries this many rates through every step, as if each belonged to a slider. Every one of them makes the whole
    /// model larger, for then its volume has to grow by three times itself, whatever the model is ([`Shape::swells`]). It is
    /// for timing and for checks: the shapes are those of a session without any.
    #[must_use]
    pub fn carrying(rates: usize) -> Self {
        Self { rates, ..Self::default() }
    }

    /// What the steps and questions took since this was asked last.
    pub fn spent(&self) -> HashMap<String, Spent> {
        std::mem::take(&mut *self.spent.lock().unwrap_or_else(PoisonError::into_inner))
    }

    fn count(&self, kind: &str, is_made: bool, took: Duration) {
        let took = u64::try_from(took.as_micros()).unwrap_or(u64::MAX);
        let mut spent = self.spent.lock().unwrap_or_else(PoisonError::into_inner);
        let all = spent.entry(kind.to_owned()).or_default();
        all.asked += 1;
        all.made += u64::from(is_made);
        all.took += took;
        all.longest = all.longest.max(took);
    }

    fn stopped(&self) -> Stopped {
        let stopped = self.stopped.lock().unwrap_or_else(PoisonError::into_inner).clone();
        stopped.unwrap_or_else(|| Arc::new(|| false))
    }

    fn kept(&self) -> MutexGuard<'_, Kept> {
        self.kept.lock().unwrap_or_else(PoisonError::into_inner)
    }

    /// A new run of a model begins. Lets go of what the last two did not use. Once `stopped` says that nobody waits for it, a
    /// step gives up half way.
    pub fn begin(&self, stopped: Stopped) {
        *self.stopped.lock().unwrap_or_else(PoisonError::into_inner) = Some(stopped);
        let mut kept = self.kept();
        kept.run += 1;
        let run = kept.run;
        kept.shapes.retain(|_, (_, used)| rules::stays(*used, run));
    }

    pub fn clear(&self) {
        self.kept().shapes.clear();
    }

    /// The shape that a script has under this name.
    pub fn shape(&self, name: &str) -> Option<Arc<Shape>> {
        let mut kept = self.kept();
        let run = kept.run;
        let (made, used) = kept.shapes.get_mut(name)?;
        *used = run;
        made.clone().ok()
    }

    /// Does one step, or answers one question about a shape.
    pub fn answer(&self, asked: &str) -> String {
        let began = Instant::now();
        let (mut kind, mut is_made) = (String::new(), true);
        read::carry(self.rates);
        let answer = stopping(self.stopped(), || quietly(|| {
            let step: Value = serde_json::from_str(asked).map_err(|error| error.to_string())?;
            step["op"].as_str().unwrap_or_default().clone_into(&mut kind);
            match describe::answer(self, &step) {
                Some(answer) => answer,
                None => self.make(asked, &step, &mut is_made).map(Value::String),
            }
        }));
        self.count(&kind, is_made, began.elapsed());
        match answer {
            Ok(value) => json!({ "ok": value }),
            Err(reason) => json!({ "no": reason }),
        }
        .to_string()
    }

    /// Several shapes as one, or nothing if they cannot be joined.
    pub fn joined(&self, shapes: &[Arc<Shape>]) -> Option<Arc<Shape>> {
        let (first, rest) = shapes.split_first()?;
        rest.iter().try_fold(Arc::clone(first), |whole, next| {
            let joined = quietly(|| {
                solidgrad_kernel::boolean(&whole.solid(), &next.solid(), solidgrad_kernel::Op::Union)
                    .map_err(|error| error.to_string())
            });
            joined.ok().map(|solid| Arc::new(Shape::new(Arc::new(solid), whole.name, HERE)))
        })
    }

    fn make(&self, asked: &str, step: &Value, is_made: &mut bool) -> Made<String> {
        let title = hex(name(asked));
        {
            let mut kept = self.kept();
            let run = kept.run;
            if let Some((made, used)) = kept.shapes.get_mut(&title) {
                (*used, *is_made) = (run, false);
                return made.clone().map(|_| title);
            }
        }
        // The names of the shapes that go in are part of the step, so its name says all of them.
        let made = quietly(|| steps::make(self, step, name(asked))).map(Arc::new);
        // What a step came to that gave up says nothing about the next time it is asked for.
        if self.stopped()() {
            return made.and(Err("Nobody waits for this any more".to_owned()));
        }
        let mut kept = self.kept();
        let run = kept.run;
        kept.shapes.insert(title.clone(), (made.clone(), run));
        made.map(|_| title)
    }
}
