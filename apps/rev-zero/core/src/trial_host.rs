//! A model with gravity on: joins what is drawn, what its files say of physics ([`crate::world`]) and the solver.
//!
//! What may happen when is decided by [`crate::protocol::trial`]. This does the work of one run and ends with it.

mod asked;
mod attempt;
mod bends;
mod boards;
mod halves;

use std::collections::HashMap;
use std::ops::Range;
use std::sync::{Arc, LazyLock, Mutex, MutexGuard, PoisonError};

use crate::engine::{EngineError, Handle, Instance, ProjectFile, on_deep_stack, planner};
use crate::kernel::{Input, Plan, Stop};
use crate::laws::hand::{at_end, can_move};
use crate::matrix::Matrix;
use crate::mesh::{CREASE_COSINE, PartMesh, Supple};
use crate::parts::DisplayMode;
use crate::physics::{Frame, Grip, Hand, Health, Simulation};
use crate::protocol::{TRIAL_FRAME, touch_at_most, touch_force, trial_joint_holds, trial_tendon_pull};
use crate::reads::{Files, Planner, ProjectFiles, Recorder};
use crate::scene_host::{SceneItemChange, SceneTrait, SceneValue};
use crate::solids::Solids;
use crate::source::{Parameter, ParameterControl, ParameterOverride};
use crate::usd;
use crate::world::{Breaks, Hold, Kind, MILLIMETRE, Motion, Pose, PullOn, Soft, World, join, mjcf, parts as parts_of};

pub use attempt::*;
use bends::Bend;
use boards::Boards;
pub use boards::TrialServo;

/// For so many seconds nothing may have gone anywhere before it counts as still. A thing on the point of falling over is
/// slow.
const STILL: f64 = 0.75;
/// How far it may have gone in that time: metres, and half an angle in radians. Things at rest creep a little in the
/// solver, by far less than anybody sees.
const CREEP: (f64, f64) = (2.5e-4, 1e-3);
/// Metres. What went further than this from its start will not come back.
const GONE: f64 = 1e3;
const SHOT: &str = "Something shot away, so the trial has ended. Parts that stand inside each other push each other out";
/// Newtons for each metre between the finger and what it holds. A few hundred grams hang a few millimetres below it.
const STIFFNESS: f64 = 800.0;
/// What a finger pulls with at most, in newtons, and how many times its weight for something heavy.
const STRENGTH: f64 = 20.0;
const LIFTS: f64 = 3.0;
/// The same for something soft, which is light and would be torn along by more.
const PINCH: f64 = 5.0;
/// How far a finger goes until it pulls a tendon with all that it can take, as a share of the tendon's length.
const REACH: f64 = 0.3;
/// How often in a frame the ties that can break are looked at. A blow is over in less than a frame.
const LOOKS: u32 = 8;
/// Into how many steps the range of a joint is cut to say whether it is at an end.
const RANGE: i64 = 1_000_000;
/// From where on people see that something has moved: metres, and half an angle in radians. Things settle by less.
const SEEN: (f64, f64) = (1e-3, 1e-2);
/// What still counts as the same place when a trial is kept: metres, and half an angle in radians.
const NEAR: (f64, f64) = (5e-4, 5e-3);

/// Bytes. What a model is cut into so that it can be hollow, for the next time.
const PIECES: usize = 32 << 20;

/// The pieces of what was tried, for all trials of the app.
static SOLIDS: LazyLock<Mutex<Arc<Solids>>> = LazyLock::new(|| Mutex::new(Arc::new(Solids::new(PIECES))));

/// Nobody waits any more for the trial that is being read. It goes on with what it has, and that is soon.
#[uniffi::export]
pub fn trial_given_up() {
    let mut solids = SOLIDS.lock().unwrap_or_else(PoisonError::into_inner);
    solids.stop();
    // One that was stopped makes nothing more.
    *solids = Arc::new(Solids::new(PIECES));
}

/// One thing in the scene and what it is made from.
#[derive(uniffi::Record, Clone, Debug, PartialEq)]
pub struct TrialThing {
    pub item: String,
    /// What people call it.
    pub name: String,
    /// The model file that it shows.
    pub model: String,
    pub values: Vec<ParameterOverride>,
    /// Where it was set down, as three rows of four numbers in millimetres.
    pub place: Option<Vec<f64>>,
}

/// A part of the drawing that a trial bends, cut into triangles small enough to follow. The vertices that the drawing has
/// come first, in their order.
#[derive(uniffi::Record, Clone, Debug, PartialEq)]
pub struct TrialSkin {
    /// Its place among the parts of the drawing.
    pub part: u32,
    pub mesh: PartMesh,
}

/// How a part of the drawing is bent. Its triangles join the same vertices as in its [`TrialSkin`], or as in the drawing when
/// it has none.
#[derive(uniffi::Record, Clone, Debug, PartialEq)]
pub struct TrialShape {
    /// Its place among the parts of the drawing.
    pub part: u32,
    /// Laid out as in `PartMesh`, in the part's own millimetres.
    pub vertices: Vec<u8>,
    pub edges: Vec<u8>,
}

/// Where everything is after a frame.
#[derive(uniffi::Record, Clone, Debug, PartialEq)]
pub struct TrialMoment {
    /// For each part of the drawing sixteen numbers of 32 bits, column after column: where it stands, in millimetres.
    pub places: Vec<u8>,
    /// The parts that are not only moved but bent.
    pub shapes: Vec<TrialShape>,
    /// How hard the finger pulls, in newtons. `None` while there is none.
    pub force: Option<f64>,
    /// The hardest that it can pull what it holds, in newtons.
    pub most: Option<f64>,
    /// What is held can go no further: its joint is at an end that it was not at when it was taken, or the finger pulls as
    /// hard as it can.
    pub is_at_end: bool,
    /// How far the part that is looked at can go, if it hangs on a joint.
    pub way: Option<TrialWay>,
    /// Nothing moves any more.
    pub is_still: bool,
    /// Something is, or was at some time, where it did not begin.
    pub has_moved: bool,
    /// Why a board's servo does not move, or that its supply held it back.
    pub says: Option<String>,
}

/// The joint that a part hangs on, with everything where it is now.
#[derive(uniffi::Record, Clone, Debug, PartialEq)]
pub struct TrialWay {
    /// Its place among the parts of the drawing.
    pub part: u32,
    pub handle: Handle,
}

/// What the scene has to be told so that it looks as the trial left it.
#[derive(uniffi::Record, Clone, Debug, PartialEq)]
pub struct TrialKept {
    pub changes: Vec<SceneItemChange>,
    /// Things inside which something came apart, by name. The scene has no place to write that down.
    pub broken: Vec<String>,
    /// The same for things that were bent.
    pub bent: Vec<String>,
}

/// One run of a trial.
#[derive(uniffi::Object)]
pub struct TrialRun {
    /// For each part of the drawing, whether a finger can move it.
    loose: Vec<bool>,
    skins: Mutex<Vec<TrialSkin>>,
    run: Mutex<Run>,
}

struct Run {
    simulation: Simulation,
    frame: Frame,
    parts: Vec<Drawn>,
    cords: Vec<Cord>,
    softs: Vec<Pliant>,
    /// The parts of the drawing that are tendons a finger can pull.
    leads: HashMap<usize, Lead>,
    breaks: Vec<Weak>,
    boards: Boards,
    things: Vec<Thing>,
    bodies: Vec<Moving>,
    /// The most that what is held can be pulled with, while something is.
    most: Option<f64>,
    /// What the finger has of something soft: the part, the point of it, and where that is in the solver.
    pinch: Option<(usize, [f64; 3], Grip)>,
    tug: Option<Tug>,
    /// The part whose way is wanted, because it is selected or a finger is on it.
    looked: Option<usize>,
    /// A pull that was asked for in words, while it lasts.
    asked: Option<asked::Asked>,
    /// When something last went anywhere, in the run's own time.
    moved: f64,
    /// Something has gone as far from its start as people see.
    has_moved: bool,
    ends: Ends,
}

/// A tie that can break.
struct Weak {
    tie: usize,
    bears: Breaks,
    holds: bool,
}

/// A part of the drawing.
struct Drawn {
    /// `None` for one that physics leaves alone.
    body: Option<usize>,
    /// Where it is on its body, or in the scene when it has none. In millimetres.
    place: Matrix,
}

/// A soft part of the world.
struct Pliant {
    skins: Vec<Skin>,
    /// Its points in the solver's list of all of them, and what it counts it as.
    points: Range<usize>,
    index: usize,
    /// Where they were at the start and when it last went anywhere.
    start: Vec<[f64; 3]>,
    rested: Vec<[f64; 3]>,
    most: f64,
}

impl Pliant {
    /// How far the point that went furthest is from its start, in metres.
    fn gone(&self, frame: &Frame) -> f64 {
        frame.points.get(self.points.clone()).map_or(0.0, |now| bends::furthest(now, self.start.iter().copied()))
    }
}

/// A part of the drawing that is the surface of something soft.
struct Skin {
    part: usize,
    supple: Supple,
    bend: Bend,
    /// From the world's millimetres to those of the part.
    back: Matrix,
}

/// A tendon of the drawing.
struct Cord {
    drawn: usd::DrawnTendon,
    /// Its regions, each with the part of the drawing that it is.
    skins: Vec<(usize, Supple)>,
    /// Which of the world's tendons it is.
    tendon: Option<usize>,
    /// From where its item's file has things to where they were when the trial began, in millimetres, and back.
    shift: Matrix,
    back: Matrix,
}

/// A tendon that a finger can pull.
#[derive(Clone, Copy)]
struct Lead {
    /// What the solver counts the tendon and its pull as.
    tendon: usize,
    pull: usize,
    /// What the pull is set to for all that the tendon can take.
    most: f64,
}

/// A finger that has hold of a tendon.
struct Tug {
    part: usize,
    lead: Lead,
    /// Where the finger was at first, in millimetres.
    from: [f64; 3],
}

/// A body of the world.
struct Moving {
    /// What the solver counts it as.
    index: usize,
    /// What people call it.
    name: String,
    start: Pose,
    /// Where it was when it last went anywhere.
    rested: Pose,
    /// The most a finger pulls it with.
    most: f64,
}

/// What an item is made of, for keeping where it went.
struct Thing {
    item: String,
    name: String,
    /// Where it stood.
    stands: Matrix,
    /// The body that says where it stands: the heaviest that no joint moves. `None` when it is fixed to the scene.
    base: Option<usize>,
    /// Bodies that should have gone where the base went.
    others: Vec<usize>,
    joints: Vec<Slider>,
    /// Which of the world's ties, bodies and soft parts are its own.
    ties: Range<usize>,
    bodies: Range<usize>,
    softs: Range<usize>,
}

/// At which ends the thing is that a finger holds.
#[derive(Default)]
struct Ends {
    /// The body that is held.
    body: Option<usize>,
    /// Its joint is at one.
    limit: bool,
    /// It was somewhere else since it was taken. A lid that is shut when a finger takes it does not knock.
    has_left: bool,
    /// The pull is as hard as it gets.
    most: bool,
}

/// A joint that has a value of its own in the scene.
struct Slider {
    control: String,
    value: f64,
    range: [f64; 2],
    /// Its value's units to a radian or a metre.
    scale: f64,
    carrier: Option<usize>,
    body: usize,
    turns: bool,
    at: [f64; 3],
    axis: [f64; 3],
}

fn wrong(reason: impl Into<String>) -> EngineError {
    EngineError::Geometry { reason: reason.into() }
}

/// A pose as a matrix in millimetres.
fn matrix(pose: &Pose) -> Matrix {
    let mut out = Matrix::IDENTITY;
    for (column, axis) in [[1.0, 0.0, 0.0], [0.0, 1.0, 0.0], [0.0, 0.0, 1.0]].into_iter().enumerate() {
        let way = pose.turned(axis);
        for row in 0..3 {
            out.0[row][column] = way[row];
        }
    }
    for row in 0..3 {
        out.0[row][3] = pose.at[row] / MILLIMETRE;
    }
    out
}

fn rows(place: Option<&Vec<f64>>) -> Option<Matrix> {
    let rows = place.filter(|rows| rows.len() == 12)?;
    let mut matrix = Matrix::IDENTITY;
    matrix.0[..3].iter_mut().flatten().zip(rows).for_each(|(cell, value)| *cell = *value);
    Some(matrix)
}

/// Whether two matrices put a part in the same place, as far as the numbers of a drawing can tell.
fn agrees(drawn: &[f32], made: Matrix) -> bool {
    let made = made.to_columns_f32();
    drawn.len() == made.len()
        && drawn.iter().zip(&made).all(|(a, b)| (a - b).abs() <= 1e-3 + 1e-5 * a.abs().max(b.abs()))
}

/// The joints of an item that have a slider, which is where a trial can write them down.
fn sliders(world: &World, controls: &[Parameter], values: &[ParameterOverride]) -> Vec<Slider> {
    let mut found = Vec::new();
    for (index, joint) in world.joints.iter().enumerate() {
        // One that follows another goes along by itself.
        if world.ties.iter().any(|tie| matches!(tie.hold, Hold::Follow { joint, .. } if joint == index)) {
            continue;
        }
        // Nor has a joint of several ways a slider.
        if joint.after.is_some() || world.joints.iter().any(|other| other.after == Some(index)) {
            continue;
        }
        let Some((_, inside)) = joint.name.trim_start_matches('/').split_once('/') else { continue };
        let control = usd::joint_control(inside);
        let Some(parameter) = controls.iter().find(|parameter| parameter.name == control) else { continue };
        let ParameterControl::Slider { min, max, .. } = parameter.control else { continue };
        let literal = values.iter().find(|value| value.name == control).map_or(&parameter.literal, |value| &value.literal);
        let Ok(value) = literal.trim().parse::<f64>() else { continue };
        let (turns, scale) = match joint.motion {
            Motion::Turn { .. } => (true, 1f64.to_degrees()),
            // The file has its own unit of length, and the ends of the slider are in both.
            Motion::Slide { limits: Some([least, most]) } if most > least => (false, (max - min) / (most - least)),
            _ => continue,
        };
        let (carrier, body, at, axis) = (joint.carrier, joint.body, joint.at, joint.axis);
        found.push(Slider { control, value, range: [min, max], scale, carrier, body, turns, at, axis });
    }
    found
}

impl Slider {
    /// Its value with both bodies where they are now. `gone` says how far a body went from its start.
    fn now(&self, gone: impl Fn(usize) -> Pose) -> f64 {
        let carrier = self.carrier.map_or(Pose::HERE, &gone);
        let moved = carrier.inverse().after(&gone(self.body));
        let along = |v: [f64; 3]| v.iter().zip(self.axis).map(|(a, b)| a * b).sum::<f64>();
        let way = if self.turns {
            let [w, x, y, z] = moved.turn;
            // Between half a turn back and half a turn on.
            let angle = 2.0 * along([x, y, z]).atan2(w);
            angle - std::f64::consts::TAU * (angle / std::f64::consts::TAU).round()
        } else {
            let to = moved.apply(self.at);
            along(std::array::from_fn(|i| to[i] - self.at[i]))
        };
        (self.value + way * self.scale).clamp(self.range[0], self.range[1])
    }
}

/// The tendons that can be pulled, each under the parts of the drawing that it is. One that only ties things together has
/// nothing to be pulled with.
fn leads(world: &World, cords: &[Cord], simulation: &Simulation) -> HashMap<usize, Lead> {
    let place = |names: &[String], name: &str| names.iter().position(|own| own == name);
    let lead = |cord: &Cord| {
        let tendon = cord.tendon?;
        let pull = world.pulls.iter().find(|pull| pull.on == PullOn::Tendon(tendon))?;
        let [least, most] = pull.range.unwrap_or([-STRENGTH, STRENGTH]);
        // A muscle works when it is told to. Anything else pulls the way that makes the tendon shorter.
        let most = if pull.muscle.is_some() || pull.gain < 0.0 { most.max(0.0) } else { least.min(0.0) };
        let tendon = place(simulation.tendons(), &world.tendons[tendon].name)?;
        (most != 0.0).then_some(Lead { tendon, pull: place(simulation.pulls(), &pull.name)?, most })
    };
    cords.iter().filter_map(|cord| Some((cord, lead(cord)?))).flat_map(|(cord, lead)| cord.skins.iter().map(move |(part, _)| (*part, lead))).collect()
}

/// What a finger may pull each body with: more for what hangs together with something heavy.
fn strengths(world: &World) -> Vec<f64> {
    let mut group: Vec<usize> = (0..world.bodies.len()).collect();
    let of_ties = world.ties.iter().filter_map(|tie| match tie.hold {
        Hold::Meet { bodies, .. } | Hold::Hinge { bodies, .. } | Hold::Weld { bodies, .. } | Hold::Reach { bodies, .. } => Some(bodies),
        Hold::Follow { .. } => None,
    });
    for pair in world.joints.iter().map(|joint| [joint.carrier, Some(joint.body)]).chain(of_ties) {
        if let [Some(a), Some(b)] = pair {
            let (from, to) = (group[a], group[b]);
            group.iter_mut().filter(|of| **of == from).for_each(|of| *of = to);
        }
    }
    let mut masses = vec![0.0; world.bodies.len()];
    for (body, of) in world.bodies.iter().zip(&group) {
        masses[*of] += body.mass.kilograms;
    }
    let pull = world.gravity.iter().map(|part| part * part).sum::<f64>().sqrt();
    group.iter().map(|of| STRENGTH.max(LIFTS * masses[*of] * pull)).collect()
}

/// Finds what is drawn in the files, and joins the worlds of all items.
struct Reader<'a> {
    planner: Planner,
    files: Arc<dyn Files>,
    instances: &'a [Instance],
    world: World,
    parts: Vec<Drawn>,
    cords: Vec<Cord>,
    skins: Vec<Vec<Skin>>,
    finer: Vec<TrialSkin>,
    things: Vec<Thing>,
    boards: Boards,
    needs_floor: bool,
    /// What is wrong with the physics in the files, in sentences.
    problems: Vec<String>,
}

/// An item as its files have it.
struct Read<'a> {
    thing: &'a TrialThing,
    plan: Arc<Plan>,
    /// Where it stands, and how that differs from where its own file puts it.
    stands: Matrix,
    shift: Matrix,
}

impl<'a> Read<'a> {
    fn of(thing: &'a TrialThing, planner: &Planner, recorder: &Recorder) -> Result<Self, EngineError> {
        let plan = planner.plan_within(&thing.model, &thing.values, recorder, &Stop::default())?;
        let stands = rows(thing.place.as_ref()).or(plan.root).unwrap_or(Matrix::IDENTITY);
        let back = plan.root.map_or(Some(Matrix::IDENTITY), |root| root.inverse());
        let shift = back.map(|back| stands.then_inside(&back)).filter(Matrix::is_move).ok_or_else(|| {
            wrong(format!("“{}” is shown larger, smaller or mirrored, and such a thing cannot be tried", thing.name))
        })?;
        Ok(Self { thing, plan, stands, shift })
    }

    /// For each part that is drawn from here on, which of the solid ones it is and where it stands. `None` when these are
    /// not this item's.
    fn found(&self, drawn: &[Instance]) -> Option<Vec<(Option<usize>, Matrix)>> {
        let (mut found, mut solid) = (Vec::new(), 0);
        for part in &self.plan.parts {
            let is_solid = part.mode != DisplayMode::Background;
            let (key, at) = (part.recipe.key(), self.shift.then_inside(&part.transform));
            let first = found.len();
            while let Some(next) = drawn.get(found.len()).filter(|next| next.mesh_key == key.mesh_key(found.len() - first)) {
                if !agrees(&next.transform, at) {
                    return None;
                }
                found.push((is_solid.then_some(solid), at));
            }
            solid += usize::from(is_solid);
        }
        (!found.is_empty()).then_some(found)
    }
}

fn project(files: &[ProjectFile]) -> Arc<dyn Files> {
    let mut project = ProjectFiles::default();
    for file in files {
        if let Some(bytes) = &file.bytes {
            project.set(&file.path, bytes);
        }
    }
    Arc::new(project)
}

impl<'a> Reader<'a> {
    /// All that is drawn, in one world under one floor.
    fn read(files: Arc<dyn Files>, things: &[TrialThing], instances: &'a [Instance]) -> Result<Self, EngineError> {
        let mut reader = Self {
            planner: planner(),
            files,
            instances,
            world: World::default(),
            parts: Vec::new(),
            cords: Vec::new(),
            skins: Vec::new(),
            finer: Vec::new(),
            things: Vec::new(),
            boards: Boards::default(),
            needs_floor: false,
            problems: Vec::new(),
        };
        reader.all(things)?;
        if reader.world.bodies.is_empty() && reader.world.softs.is_empty() {
            return Err(wrong("There is nothing solid here to try"));
        }
        if reader.needs_floor {
            reader.world.floor = crate::world::floor(&reader.world);
        }
        // Without this a stand is as if filled, and throws out what stands in it.
        let solids = Arc::clone(&SOLIDS.lock().unwrap_or_else(PoisonError::into_inner));
        reader.problems.extend(crate::world::fit(&mut reader.world, &solids).iter().map(ToString::to_string));
        Ok(reader)
    }

    fn all(&mut self, things: &[TrialThing]) -> Result<(), EngineError> {
        let recorder = Recorder::new(&self.files);
        let (mut left, mut trouble) = (Vec::new(), None);
        for thing in things {
            match Read::of(thing, &self.planner, &recorder) {
                Ok(read) => left.push(read),
                // One that is not drawn either does not matter.
                Err(error) => trouble = trouble.or(Some(error)),
            }
        }
        // The drawing has its items in an order of its own.
        while let Some(rest) = self.instances.get(self.parts.len()..).filter(|rest| !rest.is_empty()) {
            let next = left.iter().enumerate().find_map(|(index, read)| Some((index, read.found(rest)?)));
            let Some((index, found)) = next else {
                return Err(trouble.unwrap_or_else(|| wrong("What is shown is not what the files say now, so it cannot be tried")));
            };
            self.thing(&left.remove(index), &found, &recorder)?;
        }
        Ok(())
    }

    fn thing(&mut self, read: &Read<'_>, found: &[(Option<usize>, Matrix)], recorder: &Recorder) -> Result<(), EngineError> {
        let Read { thing, stands, .. } = *read;
        let (mut one, problems) = usd::world(&self.planner, &self.files, &thing.model, &thing.values, &Stop::default())?;
        self.problems.extend(problems.iter().map(ToString::to_string));
        let has = |joint: &str| one.joints.iter().any(|own| own.name == joint);
        let drives = usd::drives(&self.planner, &self.files, &thing.model, &thing.values, &has)?;
        self.boards.take(drives, &mut one, self.world.servos.len());
        let place = Pose::of(&read.shift).0;
        let first = self.world.bodies.len();
        let mut owner = HashMap::new();
        for (index, body) in one.bodies.iter().enumerate() {
            owner.extend(body.parts.iter().map(|part| (*part, index)));
        }
        let shown = self.parts.len();
        for (solid, at) in found {
            let body = solid.and_then(|solid| owner.get(&solid).copied());
            let back = body.and_then(|body| matrix(&place.after(&one.bodies[body].place)).inverse());
            let place = back.map_or(*at, |back| back.then_inside(at));
            self.parts.push(Drawn { body: body.map(|body| body + first), place });
        }

        self.cords(read, &one, found, shown, first)?;
        let softs = self.skins.len();
        self.skins(read, &one, found, shown, &place)?;

        let input = Input { path: &thing.model, files: recorder, overrides: &thing.values, planner: &self.planner };
        let controls = self.planner.kernel(&thing.model)?.controls(&input).unwrap_or_default();
        let mut joints = sliders(&one, &controls, &thing.values);
        for joint in &mut joints {
            joint.carrier = joint.carrier.map(|body| body + first);
            joint.body += first;
            (joint.at, joint.axis) = (place.apply(joint.at), place.turned(joint.axis));
        }
        let hangs = |body: usize| one.joints.iter().any(|joint| joint.body == body);
        let mut roots: Vec<usize> = (0..one.bodies.len()).filter(|body| !hangs(*body)).collect();
        roots.sort_by(|a, b| one.bodies[*b].mass.kilograms.total_cmp(&one.bodies[*a].mass.kilograms));
        let is_fixed =
            one.bodies.iter().any(|body| body.kind.is_set()) || one.joints.iter().any(|joint| joint.carrier.is_none());
        roots.retain(|body| one.bodies[*body].kind == Kind::Free);
        let base = if is_fixed || roots.is_empty() { None } else { Some(roots.remove(0) + first) };
        self.things.push(Thing {
            item: thing.item.clone(),
            name: thing.name.clone(),
            stands,
            base,
            others: roots.into_iter().map(|body| body + first).collect(),
            joints,
            ties: self.world.ties.len()..self.world.ties.len() + one.ties.len(),
            bodies: first..first + one.bodies.len(),
            softs: softs..self.skins.len(),
        });
        self.needs_floor |= one.floor.is_some();
        let prefix = if self.things.len() == 1 { String::new() } else { format!("/Item{}", self.things.len()) };
        join(&mut self.world, one, &place, &prefix);
        Ok(())
    }

    /// The surfaces of the soft parts of an item, tied to their grids. `place` is where the item stands.
    fn skins(&mut self, read: &Read<'_>, one: &World, found: &[(Option<usize>, Matrix)], shown: usize, place: &Pose) -> Result<(), EngineError> {
        let solid: Vec<_> = read.plan.parts.iter().filter(|part| part.mode != DisplayMode::Background).collect();
        for soft in &one.softs {
            let soft = Soft { place: place.after(&soft.place), ..soft.clone() };
            let mut skins = Vec::new();
            for index in &soft.parts {
                let regions = solid[*index].recipe.build(&Stop::default())?.regions;
                let own = found.iter().enumerate().filter(|(_, (own, _))| own == &Some(*index));
                for ((nth, (_, at)), region) in own.zip(&regions) {
                    let Some(back) = at.inverse() else { continue };
                    let mesh = bends::finer(&region.mesh, bends::spacing(&soft));
                    let (supple, points) = Supple::of(&mesh);
                    let surface: Vec<_> = points.iter().map(|point| at.apply(*point).map(|c| c * MILLIMETRE)).collect();
                    skins.push(Skin { part: shown + nth, supple, bend: Bend::new(&soft, &surface), back });
                    self.finer.push(TrialSkin { part: (shown + nth) as u32, mesh });
                }
            }
            self.skins.push(skins);
        }
        Ok(())
    }

    /// The tendons of an item. `shown` and `first` are the first of its parts and of its bodies.
    fn cords(&mut self, read: &Read<'_>, one: &World, found: &[(Option<usize>, Matrix)], shown: usize, first: usize) -> Result<(), EngineError> {
        let Some(back) = read.shift.inverse().filter(|_| !one.tendons.is_empty()) else { return Ok(()) };
        let bodies = one.bodies.iter().enumerate().map(|(index, body)| (body.name.clone(), index + first)).collect();
        let names = read.plan.parts.iter().filter(|part| part.mode != DisplayMode::Background).map(|part| part.name.as_deref());
        for (name, drawn) in usd::drawn_tendons(&self.planner, &self.files, &read.thing.model, &read.thing.values, &bodies)? {
            let Some(solid) = names.clone().position(|own| own == Some(name.as_str())) else { continue };
            let regions = found.iter().enumerate().filter(|(_, (own, _))| *own == Some(solid)).map(|(index, _)| shown + index);
            let skins = regions.zip(drawn.at_rest()).map(|(part, mesh)| (part, Supple::new(&mesh, CREASE_COSINE))).collect();
            let tendon = one.tendons.iter().position(|tendon| tendon.name == name).map(|index| index + self.world.tendons.len());
            self.cords.push(Cord { drawn, skins, tendon, shift: read.shift, back });
        }
        Ok(())
    }
}

#[uniffi::export]
impl TrialRun {
    /// Read what is drawn and stand it up. `instances` are all parts of the drawing.
    #[uniffi::constructor]
    pub fn new(files: Vec<ProjectFile>, things: Vec<TrialThing>, instances: Vec<Instance>) -> Result<Self, EngineError> {
        let files = project(&files);
        on_deep_stack(move || {
            let read = Reader::read(files, &things, &instances)?;
            let made = Self::of(&read.world, read.parts, read.cords, read.skins, read.things, read.boards)?;
            Ok(Self { skins: Mutex::new(read.finer), ..made })
        })
    }

    /// For each part of the drawing, whether a finger can move it.
    pub fn loose(&self) -> Vec<bool> {
        self.loose.clone()
    }

    /// The parts that need a finer mesh than the drawing has. Told once.
    pub fn take_skins(&self) -> Vec<TrialSkin> {
        std::mem::take(&mut *self.skins.lock().unwrap_or_else(PoisonError::into_inner))
    }

    /// The servos that boards drive in it, and how each stands.
    pub fn servos(&self) -> Vec<TrialServo> {
        self.lock().boards.servos()
    }

    /// The slider of a value of a board's program was moved. The program goes there no faster than it states.
    pub fn slide(&self, name: &str, to: f64) {
        let mut run = self.lock();
        if run.boards.slide(name, to) {
            // What has rested has something to do again.
            run.moved = run.frame.time;
        }
    }

    /// Go on by one frame of the trial.
    pub fn next(&self) -> Result<TrialMoment, EngineError> {
        self.lock().next()
    }

    /// Pull a part, by a point in its own millimetres, to one in those of the scene. A tendon is pulled the harder the
    /// further that is from where the finger took hold of it.
    pub fn hold(&self, part: u32, point: Vec<f64>, target: Vec<f64>) {
        self.lock().hold(part as usize, &point, &target);
    }

    pub fn let_go(&self) {
        self.lock().let_go();
    }

    /// Say with every frame from now on how far this part can go, and say it now.
    pub fn look(&self, part: Option<u32>) -> Option<TrialWay> {
        let mut run = self.lock();
        run.looked = part.map(|part| part as usize);
        run.way()
    }

    /// What to tell the scene to keep things as they stood in this frame.
    pub fn kept(&self, places: Vec<u8>) -> TrialKept {
        self.lock().kept(&places)
    }
}

impl TrialRun {
    fn of(world: &World, parts: Vec<Drawn>, cords: Vec<Cord>, skins: Vec<Vec<Skin>>, things: Vec<Thing>, mut boards: Boards) -> Result<Self, EngineError> {
        let written = mjcf(world).map_err(|refusal| wrong(format!("This cannot be tried. {refusal}")))?;
        let mut simulation = written.stand().map_err(|refusal| wrong(format!("This cannot be tried: {refusal}")))?;
        boards.stand(world, &mut simulation).ok_or_else(|| wrong("A servo is lost to the solver"))?;
        let mut known: HashMap<&str, usize> = HashMap::new();
        for (index, name) in simulation.bodies().iter().enumerate().skip(1) {
            known.insert(name, index);
        }
        let bodies = world.bodies.iter().zip(strengths(world)).map(|(body, most)| {
            let index = *known.get(body.name.as_str()).ok_or_else(|| wrong(format!("“{}” is lost to the solver", body.name)))?;
            Ok(Moving { index, name: attempt::words(body.name.rsplit('/').next().unwrap_or_default()), start: body.place, rested: body.place, most })
        });
        let bodies = bodies.collect::<Result<Vec<_>, EngineError>>()?;
        // The frame of a body has the number after its own.
        let can_move = can_move(&parts_of(world).0);
        let leads = leads(world, &cords, &simulation);
        let is_loose = |(index, part): (usize, &Drawn)| leads.contains_key(&index) || part.body.is_some_and(|body| can_move[body + 1]);
        let mut loose: Vec<bool> = parts.iter().enumerate().map(is_loose).collect();
        let pull = world.gravity.iter().map(|part| part * part).sum::<f64>().sqrt();
        let softs = world.softs.iter().zip(skins).map(|(soft, skins)| {
            let (index, points) = simulation
                .softs()
                .iter()
                .enumerate()
                .find(|(_, one)| one.name == soft.name && one.points.len() == soft.points.len())
                .map(|(index, one)| (index, one.points.clone()))
                .ok_or_else(|| wrong(format!("“{}” is lost to the solver", soft.name)))?;
            skins.iter().for_each(|skin| loose[skin.part] = true);
            let start = bends::start(soft);
            let most = PINCH.max(LIFTS * soft.mass * pull);
            Ok(Pliant { skins, points, index, rested: start.clone(), start, most })
        });
        let softs = softs.collect::<Result<Vec<_>, EngineError>>()?;
        let breaks = world.ties.iter().enumerate().filter_map(|(tie, one)| Some(Weak { tie, bears: one.breaks?, holds: true })).collect();
        let run = Run { simulation, frame: Frame::default(), parts, cords, softs, leads, breaks, boards, things, bodies, most: None, pinch: None, tug: None, looked: None, asked: None, moved: 0.0, has_moved: false, ends: Ends::default() };
        Ok(Self { loose, skins: Mutex::default(), run: Mutex::new(run) })
    }

    fn lock(&self) -> MutexGuard<'_, Run> {
        self.run.lock().unwrap_or_else(PoisonError::into_inner)
    }
}

impl Run {
    fn next(&mut self) -> Result<TrialMoment, EngineError> {
        let looks = if self.breaks.iter().any(|weak| weak.holds) { LOOKS } else { 1 };
        let step = |simulation: &mut Simulation, seconds: f64| match simulation.step(seconds) {
            Health::Fine => Ok(()),
            Health::Diverged { what, .. } => Err(wrong(format!("{what}, so the trial has ended"))),
        };
        for look in 0..looks {
            if self.boards.is_empty() {
                step(&mut self.simulation, f64::from(TRIAL_FRAME) * 1e-6 / f64::from(looks))?;
                self.simulation.frame(&mut self.frame);
            } else {
                // The looks of a frame add up to it.
                let left = TRIAL_FRAME * (look + 1) / looks - TRIAL_FRAME * look / looks;
                if self.boards.go_on(left, &mut self.simulation, &mut self.frame, step)? {
                    self.moved = self.frame.time;
                }
            }
            for weak in &mut self.breaks {
                let strain = self.frame.ties.get(weak.tie).copied().unwrap_or_default();
                let still = trial_joint_holds(weak.holds, strain.force, weak.bears.force)
                    && trial_joint_holds(weak.holds, strain.torque, weak.bears.torque);
                if weak.holds && !still {
                    self.simulation.release(weak.tie);
                }
                weak.holds = still;
            }
        }
        self.watch()?;
        let bodies: Vec<Matrix> = self.bodies.iter().map(|body| matrix(&self.pose(body))).collect();
        let mut places = Vec::with_capacity(self.parts.len() * 64);
        for part in &self.parts {
            let place = part.body.map_or(part.place, |body| bodies[body].then_inside(&part.place));
            place.to_columns_f32().iter().for_each(|value| places.extend_from_slice(&value.to_le_bytes()));
        }
        let shapes = self.shapes(&bodies);
        let force = self.tug.as_ref().map_or(self.frame.hand, |tug| self.frame.pulls.get(tug.lead.pull).map_or(0.0, |pull| pull.abs()));
        let force = self.most.map(|_| force);
        let is_at_end = self.is_at_end(force);
        Ok(TrialMoment { places, shapes, force, most: self.most, is_at_end, way: self.way(), is_still: self.most.is_none() && self.frame.time - self.moved >= STILL, has_moved: self.has_moved, says: self.boards.said().cloned() })
    }

    /// The tendons, round where the bodies are now. A pull stretches one by a hundredth at most, which nobody sees.
    fn shapes(&self, bodies: &[Matrix]) -> Vec<TrialShape> {
        let gone: Vec<Matrix> = self
            .bodies
            .iter()
            .zip(bodies)
            .map(|(body, now)| matrix(&body.start).inverse().map_or(Matrix::IDENTITY, |start| now.then_inside(&start)))
            .collect();
        let mut shapes = Vec::new();
        for cord in &self.cords {
            let regions = cord.drawn.follow(|body| cord.back.then_inside(&gone[body]).then_inside(&cord.shift), 0.0);
            for ((part, skin), points) in cord.skins.iter().zip(&regions) {
                let (vertices, edges) = skin.at(points);
                shapes.push(TrialShape { part: *part as u32, vertices, edges });
            }
        }
        for soft in &self.softs {
            let Some(grid) = self.frame.points.get(soft.points.clone()) else { continue };
            for skin in &soft.skins {
                let points: Vec<_> = skin.bend.at(grid).into_iter().map(|at| skin.back.apply(at.map(|c| c / MILLIMETRE))).collect();
                let (vertices, edges) = skin.supple.at(&points);
                shapes.push(TrialShape { part: skin.part as u32, vertices, edges });
            }
        }
        shapes
    }

    /// The joint with a value of its own that a body hangs on.
    fn joint(&self, body: usize) -> Option<&Slider> {
        self.things.iter().flat_map(|thing| &thing.joints).find(|joint| joint.body == body)
    }

    /// How far a body went from its start.
    fn gone(&self, body: usize) -> Pose {
        let body = &self.bodies[body];
        self.pose(body).after(&body.start.inverse())
    }

    /// Whether what a finger holds can go no further.
    fn is_at_end(&mut self, force: Option<f64>) -> bool {
        let (Some(force), Some(most)) = (force, self.most) else { return false };
        let limit = self.ends.body.and_then(|body| self.joint(body)).map(|joint| {
            let share = (joint.now(|body| self.gone(body)) - joint.range[0]) / (joint.range[1] - joint.range[0]);
            at_end((share * RANGE as f64) as i64, [0, RANGE], RANGE / 200, self.ends.limit)
        });
        let limit = limit.unwrap_or(false);
        self.ends.has_left |= !limit;
        self.ends.limit = limit;
        self.ends.most = touch_at_most(touch_force(force as f32), touch_force(most as f32), self.ends.most);
        self.ends.most || limit && self.ends.has_left
    }

    /// How far the part that is looked at can go. A loose part, a soft one and a tendon have no way of their own.
    fn way(&self) -> Option<TrialWay> {
        let part = self.looked.filter(|part| !self.leads.contains_key(part))?;
        let joint = self.joint(self.parts.get(part)?.body?)?;
        let gone = |body: usize| self.gone(body);
        let carrier = joint.carrier.map_or(Pose::HERE, gone);
        let handle = Handle {
            parts: Vec::new(),
            control: joint.control.clone(),
            position: joint.now(gone),
            min: joint.range[0],
            max: joint.range[1],
            turns: joint.turns,
            // From a step of the value to degrees or millimetres.
            ratio: if joint.turns { 1f64.to_degrees() } else { 1.0 / MILLIMETRE } / joint.scale,
            pivot: carrier.apply(joint.at).map(|part| part / MILLIMETRE).to_vec(),
            axis: carrier.turned(joint.axis).to_vec(),
        };
        Some(TrialWay { part: part as u32, handle })
    }

    /// Notes who went anywhere.
    fn watch(&mut self) -> Result<(), EngineError> {
        for index in 0..self.bodies.len() {
            let now = self.pose(&self.bodies[index]);
            let body = &mut self.bodies[index];
            let gone = apart(&now, &body.start);
            self.has_moved |= gone.0 > SEEN.0 || gone.1 > SEEN.1;
            if gone.0 > GONE {
                return Err(wrong(SHOT));
            }
            let (way, turn) = apart(&now, &body.rested);
            if way > CREEP.0 || turn > CREEP.1 {
                (body.rested, self.moved) = (now, self.frame.time);
            }
        }
        for soft in &mut self.softs {
            let Some(now) = self.frame.points.get(soft.points.clone()) else { continue };
            let gone = soft.gone(&self.frame);
            self.has_moved |= gone > SEEN.0;
            if gone > GONE {
                return Err(wrong(SHOT));
            }
            if bends::furthest(now, soft.rested.iter().copied()) > CREEP.0 {
                soft.rested.copy_from_slice(now);
                self.moved = self.frame.time;
            }
        }
        Ok(())
    }

    fn pose(&self, body: &Moving) -> Pose {
        self.frame.bodies.get(body.index).map_or(body.start, |place| Pose { at: place.at, turn: place.turn })
    }

    fn hold(&mut self, index: usize, point: &[f64], target: &[f64]) {
        if let (Some(lead), &[a, b, c]) = (self.leads.get(&index).copied(), target) {
            return self.tug(index, lead, [a, b, c]);
        }
        let (Some(part), &[x, y, z], &[a, b, c]) = (self.parts.get(index), point, target) else { return };
        if let Some(soft) = self.softs.iter().find(|soft| soft.skins.iter().any(|skin| skin.part == index)) {
            // It is bent while the finger holds it, so its nearest point is found once.
            let known = self.pinch.filter(|(part, at, _)| (*part, *at) == (index, [x, y, z])).map(|(_, _, grip)| grip);
            let at = part.place.apply([x, y, z]).map(|value| value * MILLIMETRE);
            let grid = self.frame.points.get(soft.points.clone()).filter(|grid| !grid.is_empty()).unwrap_or(&soft.start);
            let found = || bends::closest(grid, at).map(|point| Grip::Soft { soft: soft.index, point });
            let Some(grip) = known.or_else(found) else { return };
            let to = [a, b, c].map(|value| value * MILLIMETRE);
            self.simulation.hold(Some(Hand { grip, to, stiffness: STIFFNESS, most: soft.most }));
            (self.most, self.pinch) = (Some(soft.most), Some((index, [x, y, z], grip)));
            return;
        }
        let Some(body) = part.body.map(|body| &self.bodies[body]) else { return };
        let grip = Grip::Body { body: body.index, at: part.place.apply([x, y, z]).map(|value| value * MILLIMETRE) };
        let to = [a, b, c].map(|value| value * MILLIMETRE);
        self.simulation.hold(Some(Hand { grip, to, stiffness: STIFFNESS, most: body.most }));
        if self.ends.body != part.body {
            self.ends = Ends { body: part.body, ..Ends::default() };
        }
        self.most = Some(body.most);
    }

    fn tug(&mut self, part: usize, lead: Lead, to: [f64; 3]) {
        if self.tug.as_ref().is_none_or(|tug| tug.part != part) {
            self.let_go();
            self.tug = Some(Tug { part, lead, from: to });
        }
        let from = self.tug.as_ref().map_or(to, |tug| tug.from);
        let moved = (0..3).map(|i| (to[i] - from[i]).powi(2)).sum::<f64>().sqrt() * MILLIMETRE;
        let reach = self.frame.tendons.get(lead.tendon).map_or(0.0, |tendon| tendon.length) * REACH;
        // Before the first frame no length is known.
        let amount = if reach > 0.0 { trial_tendon_pull(lead.most as f32, moved as f32, reach as f32) } else { 0.0 };
        self.simulation.pull(lead.pull, f64::from(amount));
        self.most = Some(lead.most.abs());
    }

    fn let_go(&mut self) {
        if let Some(tug) = self.tug.take() {
            self.simulation.pull(tug.lead.pull, 0.0);
        }
        self.simulation.hold(None);
        (self.most, self.pinch, self.asked, self.ends) = (None, None, None, Ends::default());
    }

    /// The frame that was on the screen, which can be a little older than the solver's last.
    fn kept(&self, places: &[u8]) -> TrialKept {
        // Where each body was, from the first of its parts.
        let mut shown: HashMap<usize, Pose> = HashMap::new();
        for (part, bytes) in self.parts.iter().zip(places.chunks_exact(64)) {
            let Some(body) = part.body.filter(|body| !shown.contains_key(body)) else { continue };
            let mut at = Matrix::IDENTITY;
            for (index, value) in bytes.chunks_exact(4).enumerate() {
                at.0[index % 4][index / 4] = f64::from(f32::from_le_bytes([value[0], value[1], value[2], value[3]]));
            }
            if let Some(back) = part.place.inverse() {
                shown.insert(body, Pose::of(&at.then_inside(&back)).0);
            }
        }
        let gone = |body: usize| {
            let start = self.bodies[body].start;
            shown.get(&body).copied().unwrap_or_else(|| self.pose(&self.bodies[body])).after(&start.inverse())
        };
        let (mut changes, mut broken, mut bent) = (Vec::new(), Vec::new(), Vec::new());
        let is_broken = |thing: &Thing| self.breaks.iter().any(|weak| !weak.holds && thing.ties.contains(&weak.tie));
        for thing in &self.things {
            let base = thing.base.map_or(Pose::HERE, &gone);
            if thing.base.is_some() && !is_near(&base, &Pose::HERE, &thing.stands) {
                let stands = matrix(&base).then_inside(&thing.stands);
                let rows = stands.0[..3].iter().flatten().copied().collect();
                changes.push(SceneItemChange { item: thing.item.clone(), change: SceneTrait::Place { rows: Some(rows) } });
            }
            for joint in &thing.joints {
                // A hundredth of a degree or of a millimetre is as fine as anybody sets one.
                let now = (joint.now(&gone) * 100.0).round() / 100.0;
                if (now - joint.value).abs() >= 0.01 {
                    let value = SceneValue { name: joint.control.clone(), literal: Some(now.to_string()) };
                    changes.push(SceneItemChange { item: thing.item.clone(), change: SceneTrait::Value { value } });
                }
            }
            let is_soft = !thing.softs.is_empty();
            // Things that lie on something soft go where it lets them, and nothing came apart by that.
            if is_broken(thing) || !is_soft && thing.others.iter().any(|body| !is_near(&gone(*body), &base, &matrix(&self.bodies[*body].start))) {
                broken.push(thing.name.clone());
            }
            let is_bent = |soft: &Pliant| {
                let now = self.frame.points.get(soft.points.clone()).unwrap_or(&soft.start);
                bends::furthest(now, soft.start.iter().map(|point| base.apply(*point))) > NEAR.0
            };
            if self.softs[thing.softs.clone()].iter().any(is_bent) {
                bent.push(thing.name.clone());
            }
        }
        TrialKept { changes, broken, bent }
    }
}

/// How far apart two poses are, in metres and as the sine of half the angle.
fn apart(one: &Pose, other: &Pose) -> (f64, f64) {
    let length = |v: &[f64]| v.iter().map(|part| part * part).sum::<f64>().sqrt();
    let way: [f64; 3] = std::array::from_fn(|i| one.at[i] - other.at[i]);
    (length(&way), length(&other.inverse().after(one).turn[1..]))
}

/// Whether two moves take something that stood here to the same place.
fn is_near(one: &Pose, other: &Pose, stood: &Matrix) -> bool {
    let at = [0, 1, 2].map(|row| stood.0[row][3] * MILLIMETRE);
    let stood = Pose { at, ..Pose::HERE };
    let (way, turn) = apart(&one.after(&stood), &other.after(&stood));
    way <= NEAR.0 && turn <= NEAR.1
}
