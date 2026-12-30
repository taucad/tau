//! Builds the steps of a model with SolidGrad.
//!
//! A script in `core/replicad` asks for one step at a time as JSON, and gets a name for the shape it made or a sentence that
//! says why there is none. A shape is named by its step and by the names of what went in, so a step that was made before
//! gives its earlier answer.

mod describe;
mod read;
mod steps;

use std::collections::HashMap;
use std::panic::{AssertUnwindSafe, catch_unwind};
use std::sync::{Arc, Mutex, MutexGuard, OnceLock, PoisonError};

use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use solidgrad_kernel::{Placement, Solid, Var};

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

    /// The outer surface where the shape was made, with this many straight pieces to a circle.
    pub fn mesh(&self, pieces: usize) -> Result<Mesh, String> {
        let mesh = quietly(|| self.base.mesh(pieces).map_err(|error| error.to_string()))?;
        Ok(Mesh { points: mesh.positions, triangles: mesh.triangles })
    }

    /// How many straight pieces a circle needs, so that none strays by more than `stray` mm or turns by more than `turn`
    /// radians.
    #[must_use]
    pub fn pieces(&self, stray: f64, turn: f64) -> usize {
        let largest = describe::largest_radius(&self.base);
        let share = (stray / largest.max(1e-9)).clamp(0.0, 1.0);
        let by_stray = std::f64::consts::PI / (1.0 - share).acos().max(1e-3);
        let by_turn = std::f64::consts::TAU / turn;
        by_stray.max(by_turn).ceil().clamp(12.0, 180.0) as usize
    }

    /// Whether its place turns it inside out.
    #[must_use]
    pub fn is_mirrored(&self) -> bool {
        placement(&self.placed).mirror
    }

    /// The corners of the box around it, where it is.
    pub fn bounds(&self) -> [[f64; 3]; 2] {
        let solid = self.solid();
        let tight = quietly(|| describe::bounds(&solid));
        tight.unwrap_or([solid.bounds.lo, solid.bounds.hi])
    }

    /// Volume in mm³.
    pub fn volume(&self) -> Result<f64, String> {
        quietly(|| self.base.measure().map(|it| it.volume.value).map_err(|error| error.to_string()))
    }

    /// The shape as a STEP file: exact surfaces, in millimetres.
    pub fn step(&self) -> Result<String, String> {
        quietly(|| self.solid().to_step().map_err(|error| error.to_string()))
    }
}

fn placement(placed: &Placed) -> Placement {
    let turn = placed.map(|[x, y, z, _]| [x, y, z].map(Var::from));
    let [a, b, c] = placed.map(|[x, y, z, _]| [x, y, z]);
    let volume = a[0] * (b[1] * c[2] - b[2] * c[1]) + a[1] * (b[2] * c[0] - b[0] * c[2]) + a[2] * (b[0] * c[1] - b[1] * c[0]);
    Placement { turn, mirror: volume < 0.0, scale: Var::from(1.0), shift: placed.map(|row| Var::from(row[3])) }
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

/// What the steps of earlier runs made.
#[derive(Default)]
pub struct Session(Mutex<Kept>);

impl Session {
    fn kept(&self) -> MutexGuard<'_, Kept> {
        self.0.lock().unwrap_or_else(PoisonError::into_inner)
    }

    /// A new run of a model begins. Lets go of what the last two did not use.
    pub fn begin(&self) {
        let mut kept = self.kept();
        kept.run += 1;
        let oldest = kept.run.saturating_sub(2);
        kept.shapes.retain(|_, (_, used)| *used >= oldest);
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
        let answer = quietly(|| {
            let step: Value = serde_json::from_str(asked).map_err(|error| error.to_string())?;
            match describe::answer(self, &step) {
                Some(answer) => answer,
                None => self.make(asked, &step).map(Value::String),
            }
        });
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

    fn make(&self, asked: &str, step: &Value) -> Made<String> {
        let title = hex(name(asked));
        {
            let mut kept = self.kept();
            let run = kept.run;
            if let Some((made, used)) = kept.shapes.get_mut(&title) {
                *used = run;
                return made.clone().map(|_| title);
            }
        }
        // The names of the shapes that go in are part of the step, so its name says all of them.
        let made = quietly(|| steps::make(self, step, name(asked))).map(Arc::new);
        let mut kept = self.kept();
        let run = kept.run;
        kept.shapes.insert(title.clone(), (made.clone(), run));
        made.map(|_| title)
    }
}
