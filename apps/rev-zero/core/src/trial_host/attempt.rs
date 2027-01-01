//! A trial that nobody looks at: it answers a question of the assistant's in words and numbers.
//!
//! Nothing here decides how it goes on or what may be said of it: [`crate::protocol::attempt`] does. This asks the solver,
//! measures how far everything went, and writes it down.

use std::f64::consts::{PI, TAU};
use std::sync::{Mutex, MutexGuard, PoisonError};
use std::time::{Duration, Instant};

use super::{Reader, Run, STILL, TrialRun, TrialShape, TrialSkin, TrialThing, apart, on_deep_stack, project, wrong};
use crate::engine::{Bounds, EngineError, Instance, ProjectFile, planner};
use crate::kernel::Stop;
use crate::matrix::Matrix;
use crate::physics::{Grip, Hand};
use crate::protocol::{
    ATTEMPT_PUT, ATTEMPT_SLOWEST, ATTEMPT_WHOLE, AttemptEnd, AttemptEvent, AttemptKind, AttemptStage, AttemptState, AttemptWay, attempt_begins, attempt_is_there,
    attempt_step, attempt_way,
};
use crate::reads::Recorder;
use crate::usd;
use crate::world::{Body, Form, MILLIMETRE, Pose, World};

/// How long the solver may work on one question. Nobody waits longer for an answer, and what a slow model does in that time
/// is told as what it is: not all of it.
const PATIENCE: Duration = Duration::from_secs(20);
/// How long one call works, so that it can be stopped in between.
const TURN: Duration = Duration::from_millis(100);
/// Newtons for each metre between a hand and what it holds.
const STIFFNESS: f64 = 800.0;
/// Metres. A hand pulls towards a point as far away as this, so the way stays the same and only its strength counts.
const FAR: f64 = 100.0;
/// Metres that a hand goes on once a thing has given way.
const ON: f64 = 0.06;
/// Metres over its lowest point that count as what a thing stands on, so that a rounded edge is all of an edge.
const FOOT: f64 = 1e-3;
/// Metres. Nothing that falls on level ground goes as far. What began inside something else does.
const THROWN: f64 = 1.0;
/// Lines about things that went, and about what each weighs.
const LINES: usize = 12;
/// Frames in a second.
const FRAMES: f64 = 60.0;
/// How many moments of a servo's way are told.
const MOMENTS: usize = 6;
/// What went further than so many times the size of all things is left out of the picture, or nothing would be seen in it.
const NEARBY: f64 = 1.5;

/// The sides are the scene's: +X runs right and +Y runs away from the front.
#[derive(uniffi::Enum, Clone, Copy, Debug, PartialEq, Eq)]
pub enum AttemptSide {
    Left,
    Right,
    Front,
    Behind,
    Up,
    Down,
}

/// What is asked.
#[derive(uniffi::Record, Clone, Debug, PartialEq)]
pub struct AttemptAsk {
    pub kind: AttemptKind,
    /// For a pull, the thing or the part of one, by the name that people call it. For a drive, the value of the program.
    pub part: Option<String>,
    /// Which side of the ground goes down, or which way it is pulled.
    pub towards: AttemptSide,
    /// Degrees or newtons to go up to, or the number that a value goes to.
    pub most: f64,
    /// How long a value takes to go there. The others have their own time.
    pub seconds: f64,
}

/// How it ended.
#[derive(uniffi::Record, Clone, Debug, PartialEq)]
pub struct AttemptAnswer {
    pub end: AttemptEnd,
    /// The answer first, then what was measured, then what it rests on.
    pub report: String,
    /// All parts of the drawing where they were at the end, and the box around those that are still near.
    pub instances: Vec<Instance>,
    /// The parts among them that were bent then, such as tendons, and the finer meshes that some of these need.
    pub shapes: Vec<TrialShape>,
    pub skins: Vec<TrialSkin>,
    pub bounds: Bounds,
}

/// Something that is only there for the trial.
#[derive(uniffi::Record, Clone, Debug, PartialEq)]
pub struct AttemptGuest {
    /// Where its item stands, as three rows of four numbers in millimetres.
    pub place: Vec<f64>,
    /// Its parts, there.
    pub instances: Vec<Instance>,
}

/// One question to physics.
#[derive(uniffi::Object)]
pub struct Attempt {
    work: Mutex<Work>,
}

struct Work {
    run: Run,
    ask: AttemptAsk,
    state: AttemptState,
    world: World,
    instances: Vec<Instance>,
    /// What people call each body.
    names: Vec<String>,
    /// The body that is pulled.
    pulled: Option<usize>,
    /// What a value turns, and the number that the value begins at.
    turns: Vec<Turns>,
    from: f64,
    /// The most that each servo of the trial has pushed with since the value began to move, in newton metres.
    pushed: Vec<f64>,
    /// Where all bodies were when this stage began.
    began: Vec<Pose>,
    /// How far the one that went furthest has gone since then: metres, and radians.
    furthest: (f64, f64),
    /// Seconds in which everything settled.
    settled: f64,
    places: Vec<u8>,
    shapes: Vec<TrialShape>,
    skins: Vec<TrialSkin>,
    spent: Duration,
    /// Why the solver gave up.
    lost: Option<String>,
    unsure: Vec<String>,
}

/// A servo that a value turns.
struct Turns {
    /// Its joint in the world, what the file calls it, and where the program sends it in the end, in radians.
    joint: usize,
    name: String,
    to: f64,
    /// Where it is, counted on over whole turns.
    now: f64,
    /// Where it was in each frame since the value began to move.
    went: Vec<f64>,
}

/// `hole_diameter` and `holeDiameter` both read "Hole diameter", as everywhere in the app.
pub(super) fn words(name: &str) -> String {
    let mut said = String::new();
    for letter in name.trim_start_matches(['_', '$']).chars() {
        if letter == '_' {
            said.push(' ');
            continue;
        }
        if letter.is_uppercase() && said.ends_with(char::is_lowercase) {
            said.push(' ');
        }
        if said.is_empty() { said.extend(letter.to_uppercase()) } else { said.extend(letter.to_lowercase()) }
    }
    said
}

/// A number as people read it: three digits that count, or whole.
pub(super) fn number(value: f64) -> String {
    let digits = if value.abs() >= 100.0 { 0 } else if value.abs() >= 10.0 { 1 } else { 2 };
    let text = format!("{value:.digits$}");
    let text = if text.contains('.') { text.trim_end_matches('0').trim_end_matches('.') } else { &text };
    if text == "-0" { "0".to_owned() } else { text.to_owned() }
}

impl Turns {
    /// Its way in a few moments.
    fn told(&self) -> Option<String> {
        let last = self.went.len().checked_sub(1)?;
        let moment = |of: usize| {
            let frame = last * of / (MOMENTS - 1);
            format!("{}° at {} s", number(self.went[frame].to_degrees()), number(frame as f64 / FRAMES))
        };
        Some(format!("{} on its way: {}.", self.name, (0..MOMENTS).map(moment).collect::<Vec<_>>().join(", ")))
    }
}

impl AttemptSide {
    pub(super) fn way(self) -> [f64; 3] {
        match self {
            Self::Left => [-1.0, 0.0, 0.0],
            Self::Right => [1.0, 0.0, 0.0],
            Self::Front => [0.0, -1.0, 0.0],
            Self::Behind => [0.0, 1.0, 0.0],
            Self::Up => [0.0, 0.0, 1.0],
            Self::Down => [0.0, 0.0, -1.0],
        }
    }

    pub(super) fn word(self) -> &'static str {
        match self {
            Self::Left => "to the left",
            Self::Right => "to the right",
            Self::Front => "to the front",
            Self::Behind => "to the back",
            Self::Up => "up",
            Self::Down => "down",
        }
    }
}

/// Names in one line, or nothing when there are none.
fn listed<'a>(names: impl Iterator<Item = &'a String>) -> Option<String> {
    let names: Vec<_> = names.map(|name| format!("“{name}”")).collect();
    let more = names.len().saturating_sub(LINES);
    let mut said = names.get(..names.len().min(LINES)).unwrap_or_default().join(", ");
    if more > 0 {
        said.push_str(&format!(" and {more} more"));
    }
    (!said.is_empty()).then_some(said)
}

/// A way in words, without the sides that hardly count.
pub(super) fn said(way: [f64; 3]) -> String {
    use AttemptSide::*;
    let most = way.iter().fold(0f64, |most, part| most.max(part.abs()));
    let sides = [[Left, Right], [Front, Behind], [Down, Up]];
    let parts = way.iter().zip(sides).filter(|(part, _)| part.abs() >= 0.2 * most && part.abs() >= 5e-4);
    let parts: Vec<_> =
        parts.map(|(part, [less, more])| format!("{} mm {}", number(part.abs() / MILLIMETRE), if *part < 0.0 { less } else { more }.word())).collect();
    parts.join(", ")
}

/// The lowest and highest corner of a body that stands here, in metres.
fn corners(body: &Body, at: &Pose) -> Option<[[f64; 3]; 2]> {
    corners_under(body, at, f64::INFINITY)
}

/// The same for what of it is no higher than this.
fn corners_under(body: &Body, at: &Pose, height: f64) -> Option<[[f64; 3]; 2]> {
    let mut found: Option<[[f64; 3]; 2]> = None;
    for shape in &body.shapes {
        let place = at.after(&shape.place);
        let mut take = |point: [f64; 3]| {
            let point = place.apply(point);
            if point[2] > height {
                return;
            }
            let [low, high] = found.get_or_insert([point; 2]);
            for axis in 0..3 {
                (low[axis], high[axis]) = (low[axis].min(point[axis]), high[axis].max(point[axis]));
            }
        };
        let half = match &shape.form {
            Form::Mesh(surface) => {
                surface.points.iter().copied().for_each(&mut take);
                continue;
            }
            Form::Plane => continue,
            Form::Box(half) | Form::Ellipsoid(half) => *half,
            Form::Cylinder(radius, half) => [*radius, *radius, *half],
            Form::Capsule(radius, half) => [*radius, *radius, half + radius],
        };
        for corner in 0..8 {
            take(std::array::from_fn(|axis| if corner >> axis & 1 == 0 { -half[axis] } else { half[axis] }));
        }
    }
    found
}

/// The same for a bent part, whose points are in millimetres and in columns of its own.
fn reach(shape: &TrialShape, place: &[f32]) -> Option<[[f64; 3]; 2]> {
    let number = |four: &[u8]| f64::from(f32::from_le_bytes([four[0], four[1], four[2], four[3]]));
    shape.vertices.chunks_exact(24).fold(None, |found, vertex| {
        let point: [f64; 3] = std::array::from_fn(|axis| number(&vertex[axis * 4..axis * 4 + 4]));
        let column = |i: usize, axis: usize| f64::from(place[i * 4 + axis]);
        let there = std::array::from_fn(|axis| (0..3).map(|i| column(i, axis) * point[i]).sum::<f64>() + column(3, axis));
        around(found, Some([there.map(|part| part * MILLIMETRE); 2]))
    })
}

fn around(one: Option<[[f64; 3]; 2]>, other: Option<[[f64; 3]; 2]>) -> Option<[[f64; 3]; 2]> {
    let (Some([low, high]), Some([least, most])) = (one, other) else { return one.or(other) };
    Some([std::array::from_fn(|i| low[i].min(least[i])), std::array::from_fn(|i| high[i].max(most[i]))])
}

/// Stands a thing that is not in the scene where the trial wants it: `turned` in degrees about X, then Y, then Z, and then
/// moved so that what it then stands on, a face, an edge or a corner, has its middle `at` this place. That is what whoever
/// writes a stand knows: where the phone's lower edge goes.
#[uniffi::export]
pub fn attempt_guest(
    files: Vec<ProjectFile>,
    model: String,
    instances: Vec<Instance>,
    turned: Vec<f64>,
    at: Vec<f64>,
) -> Result<AttemptGuest, EngineError> {
    let (&[a, b, c], &[x, y, z]) = (&turned[..], &at[..]) else { return Err(wrong("A turn and a place have three numbers each")) };
    if ![a, b, c, x, y, z].iter().all(|part| part.is_finite() && part.abs() <= 1e5) {
        return Err(wrong("That is too far away"));
    }
    let files = project(&files);
    on_deep_stack(move || {
        let planner = planner();
        let recorder = Recorder::new(&files);
        let plan = planner.plan_within(&model, &[], &recorder, &Stop::default())?;
        let (world, _) = usd::world(&planner, &files, &model, &[], &Stop::default())?;
        let turn = Matrix::rotate([a, b, c]);
        let about = Pose::of(&turn).0;
        let under = |height| world.bodies.iter().map(|body| corners_under(body, &about.after(&body.place), height)).fold(None, around);
        let [lowest, _] = under(f64::INFINITY).ok_or_else(|| wrong("There is nothing solid in it"))?;
        let [low, high] = under(lowest[2] + FOOT).unwrap_or([lowest; 2]);
        let mut shift = turn;
        shift.0[0][3] = x - (low[0] + high[0]) / 2.0 / MILLIMETRE;
        shift.0[1][3] = y - (low[1] + high[1]) / 2.0 / MILLIMETRE;
        shift.0[2][3] = z - low[2] / MILLIMETRE;
        let stands = shift.then_inside(&plan.root.unwrap_or(Matrix::IDENTITY));
        let instances = instances
            .into_iter()
            .map(|instance| Instance { transform: shift.then_inside(&columns(&instance.transform)).to_columns_f32(), beside: Some(model.clone()), ..instance })
            .collect();
        Ok(AttemptGuest { place: stands.0[..3].iter().flatten().copied().collect(), instances })
    })
}

fn columns(numbers: &[f32]) -> Matrix {
    let mut matrix = Matrix::IDENTITY;
    for (index, value) in numbers.iter().take(16).enumerate() {
        matrix.0[index % 4][index / 4] = f64::from(*value);
    }
    matrix
}

#[uniffi::export]
impl Attempt {
    /// Read what is drawn and stand it up. `instances` are all parts of the drawing.
    #[uniffi::constructor]
    pub fn new(files: Vec<ProjectFile>, things: Vec<TrialThing>, instances: Vec<Instance>, ask: AttemptAsk) -> Result<Self, EngineError> {
        if ask.kind == AttemptKind::Drive {
            let longest = f64::from(ATTEMPT_SLOWEST) / FRAMES;
            if !(ask.most.is_finite() && (0.0..=longest).contains(&ask.seconds)) {
                return Err(wrong(format!("Say where the value goes, as a number, and in how many seconds, from 0 to {}", number(longest))));
            }
        } else if !(ask.most.is_finite() && ask.most > 0.0) {
            return Err(wrong("Say how far to go, as a number above 0"));
        }
        if ask.kind == AttemptKind::Tilt && matches!(ask.towards, AttemptSide::Up | AttemptSide::Down) {
            return Err(wrong("The ground can lean to the left, the right, the front or the back"));
        }
        let files = project(&files);
        on_deep_stack(move || {
            let read = Reader::read(files, &things, &instances)?;
            let mut names = vec![String::new(); read.world.bodies.len()];
            for thing in &read.things {
                for body in thing.bodies.clone() {
                    let own = read.world.bodies[body].name.rsplit('/').next().unwrap_or_default();
                    names[body] = match (thing.bodies.len(), read.things.len()) {
                        (1, _) => thing.name.clone(),
                        (_, 1) => words(own),
                        _ => format!("{}: {}", thing.name, words(own).to_lowercase()),
                    };
                }
            }
            let pulled = if ask.kind == AttemptKind::Pull { Some(named(ask.part.as_deref(), &names)?) } else { None };
            // Among them what is hollow and could not be cut into pieces.
            let (unsure, skins) = (read.problems, read.finer);
            let run = TrialRun::of(&read.world, read.parts, read.cords, read.skins, read.things, read.boards)?.run.into_inner().unwrap_or_else(PoisonError::into_inner);
            let (mut turns, mut from) = (Vec::new(), 0.0);
            if ask.kind == AttemptKind::Drive {
                let name = ask.part.as_deref().unwrap_or_default();
                let ([least, most], at) = run.boards.value(name).map_err(wrong)?;
                if !(least..=most).contains(&ask.most) {
                    return Err(wrong(format!("“{name}” goes from {} to {}", number(least), number(most))));
                }
                from = at;
                let servos = run.boards.servos();
                turns = run.boards.sends(name, ask.most).into_iter().map(|(at, servo, to)| {
                    let joint = read.world.servos[servo].joint;
                    Turns { joint, name: servos[at].name.clone(), to, now: read.world.joints[joint].position, went: Vec::new() }
                }).collect();
            }
            let pushed = vec![0.0; run.boards.servos().len()];
            let began = run.bodies.iter().map(|body| body.start).collect();
            let places = instances.iter().flat_map(|instance| &instance.transform).flat_map(|value| value.to_le_bytes()).collect();
            let work = Work {
                run,
                state: attempt_begins(ask.kind, (ask.seconds * FRAMES).round() as u32),
                ask,
                world: read.world,
                instances,
                names,
                pulled,
                turns,
                from,
                pushed,
                began,
                furthest: (0.0, 0.0),
                settled: 0.0,
                places,
                shapes: Vec::new(),
                skins,
                spent: Duration::ZERO,
                lost: None,
                unsure,
            };
            Ok(Self { work: Mutex::new(work) })
        })
    }

    /// Work on it for a moment. It says whether there is an answer now.
    pub fn go_on(&self) -> bool {
        let mut work = self.lock();
        let began = Instant::now();
        while work.state.stage != AttemptStage::Over && began.elapsed() < TURN {
            let since = Instant::now();
            work.frame();
            work.spent += since.elapsed();
            if work.spent > PATIENCE {
                work.state = attempt_step(work.state, AttemptEvent::Late);
            }
        }
        work.state.stage == AttemptStage::Over
    }

    /// What came of it, or of as much as there was time for.
    pub fn answer(&self) -> AttemptAnswer {
        self.lock().answer()
    }
}

impl Attempt {
    fn lock(&self) -> MutexGuard<'_, Work> {
        self.work.lock().unwrap_or_else(PoisonError::into_inner)
    }
}

/// The body with this name.
fn named(name: Option<&str>, names: &[String]) -> Result<usize, EngineError> {
    let there = || names.iter().take(40).cloned().collect::<Vec<_>>().join(", ");
    let Some(name) = name.map(|name| name.trim().to_lowercase()).filter(|name| !name.is_empty()) else {
        return if names.len() == 1 { Ok(0) } else { Err(wrong(format!("Say which part to pull. There are: {}", there()))) };
    };
    let own = |full: &str| full.rsplit(": ").next().unwrap_or(full).to_lowercase();
    let whole = names.iter().position(|full| full.to_lowercase() == name);
    let mut parts = names.iter().enumerate().filter(|(_, full)| own(full) == words(&name).to_lowercase()).map(|(index, _)| index);
    match (whole, parts.next(), parts.next()) {
        (Some(index), ..) | (None, Some(index), None) => Ok(index),
        (None, Some(_), Some(_)) => Err(wrong(format!("More than one part is called “{name}”. There are: {}", there()))),
        (None, None, _) => Err(wrong(format!("Nothing that moves by itself is called “{name}”. There are: {}", there()))),
    }
}

impl Work {
    /// How much of the load there is now, in degrees or newtons.
    fn load(&self, share: u32) -> f64 {
        self.ask.most * f64::from(share) / f64::from(ATTEMPT_WHOLE)
    }

    fn poses(&self) -> Vec<Pose> {
        self.run.bodies.iter().map(|body| self.run.pose(body)).collect()
    }

    fn frame(&mut self) {
        self.press();
        let moment = match self.run.next() {
            Ok(moment) => moment,
            Err(error) => {
                self.lost = Some(error.to_string());
                self.state = attempt_step(self.state, AttemptEvent::Lost);
                return;
            }
        };
        let now = self.poses();
        let gone = now.iter().zip(&self.began).map(|(now, then)| {
            let (way, half) = apart(now, then);
            (way, 2.0 * half.min(1.0).asin())
        });
        self.furthest = gone.fold((0.0, 0.0), |most: (f64, f64), way| {
            // `max` passes over what is no number, and that must not count as staying.
            if way.0.is_nan() || way.1.is_nan() { (f64::NAN, f64::NAN) } else { (most.0.max(way.0), most.1.max(way.1)) }
        });
        let way: AttemptWay = attempt_way(self.state.stage, self.furthest.0, self.furthest.1);
        (self.places, self.shapes) = (moment.places, moment.shapes);
        let before = self.state.stage;
        // A finger may move again, so a part that is held is never at rest for the person's trial. This hand only pulls.
        let is_still = self.run.frame.time - self.run.moved >= STILL;
        let is_there = self.turn(before != AttemptStage::Settling);
        self.state = attempt_step(self.state, AttemptEvent::Frame { way, is_still, is_there });
        if before == AttemptStage::Settling && self.state.stage != before {
            self.settled = self.run.frame.time;
            if self.state.stage == AttemptStage::Loading {
                self.began = self.poses();
            }
        }
    }

    /// Notes where each servo is that the value turns, and with `is_told` also its way. Gives whether there is one and all are
    /// where they are sent.
    fn turn(&mut self, is_told: bool) -> bool {
        let gone = |body: Option<usize>| body.map_or(Pose::HERE, |body| self.run.gone(body));
        for turns in &mut self.turns {
            let joint = &self.world.joints[turns.joint];
            let [w, x, y, z] = gone(joint.carrier).inverse().after(&gone(Some(joint.body))).turn;
            let along = x * joint.axis[0] + y * joint.axis[1] + z * joint.axis[2];
            let at = joint.position + 2.0 * along.atan2(w);
            // It never goes half way round in a frame, so the nearest of its turns is the one.
            turns.now = at + TAU * ((turns.now - at) / TAU).round();
            if is_told {
                turns.went.push(turns.now);
            }
        }
        if is_told {
            for (at, pushed) in self.pushed.iter_mut().enumerate() {
                *pushed = pushed.max(self.run.boards.push(at, &self.run.frame));
            }
        }
        !self.turns.is_empty() && self.turns.iter().all(|turns| attempt_is_there(turns.now - turns.to))
    }

    /// Leans the ground, or pulls, or moves the value as a person moves its slider.
    fn press(&mut self) {
        if !matches!(self.state.stage, AttemptStage::Loading | AttemptStage::Watching) {
            return;
        }
        let (load, side) = (self.load(self.state.load), self.ask.towards.way());
        match (self.ask.kind, self.pulled) {
            (AttemptKind::Tilt, _) => {
                let (across, along) = load.to_radians().sin_cos();
                // Down is turned from the ground's own down towards the side that sinks.
                let pull = self.world.gravity.iter().map(|part| part * part).sum::<f64>().sqrt();
                let down = self.world.gravity.map(|part| part / pull.max(f64::MIN_POSITIVE));
                self.run.simulation.fall(std::array::from_fn(|i| pull * (down[i] * along + side[i] * across)));
            }
            (AttemptKind::Pull, Some(body)) => {
                let moving = &self.run.bodies[body];
                let at = self.world.bodies[body].mass.center;
                let is_loading = self.state.stage == AttemptStage::Loading;
                let from = if is_loading { self.run.pose(moving) } else { self.began[body] }.apply(at);
                let to = std::array::from_fn(|i| from[i] + side[i] * if is_loading { FAR } else { ON });
                let grip = Grip::Body { body: moving.index, at };
                self.run.simulation.hold(Some(Hand { grip, to, stiffness: STIFFNESS, most: load }));
            }
            (AttemptKind::Drive, _) => {
                let share = f64::from(self.state.frames) / f64::from(self.state.loads);
                let to = if self.state.load == ATTEMPT_WHOLE { self.ask.most } else { self.from + share * (self.ask.most - self.from) };
                self.run.boards.slide(self.ask.part.as_deref().unwrap_or_default(), to);
            }
            _ => {}
        }
    }

    fn answer(&self) -> AttemptAnswer {
        let end = self.state.end.unwrap_or(AttemptEnd::Unknown);
        let (instances, bounds) = self.picture();
        AttemptAnswer { end, report: self.report(end), instances, shapes: self.shapes.clone(), skins: self.skins.clone(), bounds }
    }

    fn picture(&self) -> (Vec<Instance>, Bounds) {
        let mut instances = self.instances.clone();
        for (instance, place) in instances.iter_mut().zip(self.places.chunks_exact(64)) {
            instance.transform = place.chunks_exact(4).map(|four| f32::from_le_bytes([four[0], four[1], four[2], four[3]])).collect();
        }
        let bodies = || self.world.bodies.iter();
        let start = bodies().map(|body| corners(body, &body.place)).fold(None, around).unwrap_or_default();
        let size = start[1].iter().zip(start[0]).map(|(high, low)| (high - low).powi(2)).sum::<f64>().sqrt();
        let is_near = |[low, high]: &[[f64; 3]; 2]| (0..3).all(|i| low[i] >= start[0][i] - NEARBY * size && high[i] <= start[1][i] + NEARBY * size);
        let bent = self.shapes.iter().map(|shape| reach(shape, &instances[shape.part as usize].transform));
        let ends: Vec<_> = bodies().zip(self.poses()).map(|(body, at)| corners(body, &at)).chain(bent).collect();
        let near = ends.iter().map(|end| end.filter(is_near)).fold(None, around);
        // Where all have slid away together, the picture goes after them.
        let [low, high] = near.or_else(|| ends.iter().copied().fold(None, around)).unwrap_or(start).map(|corner| corner.map(|part| part / MILLIMETRE));
        (instances, Bounds { min: low.to_vec(), max: high.to_vec() })
    }

    /// The answer, in the order that every tool of this family keeps: what came of it, what was measured, what it rests on,
    /// and what was not looked at.
    fn report(&self, end: AttemptEnd) -> String {
        let load = |share| match self.ask.kind {
            AttemptKind::Stand | AttemptKind::Drive => String::new(),
            AttemptKind::Tilt => format!("{}° {}", number(self.load(share)), self.ask.towards.word()),
            AttemptKind::Pull => {
                let name = self.pulled.map(|body| format!("“{}”", self.names[body])).unwrap_or_default();
                format!("{} N on {name}, {}", number(self.load(share)), self.ask.towards.word())
            }
        };
        let (way, turn) = (self.furthest.0 / MILLIMETRE, self.furthest.1.to_degrees());
        // What nobody can see is no news.
        let came = |more: &str| if way < 0.05 && turn < 0.05 { if self.run.softs.is_empty() { "nothing moved" } else { "nothing stiff moved" }.to_owned() } else { format!("nothing {more} {} mm or {}°", number(way), number(turn)) };
        let far = format!("something went further from where it was put than {} mm or {}°", number(ATTEMPT_PUT.0 / MILLIMETRE), number(ATTEMPT_PUT.1.to_degrees()));
        let mut lines = vec![match (end, self.ask.kind) {
            (AttemptEnd::Arrives { after }, _) => format!("IT ARRIVES: {}. {}, and is there since {} s after the value began to move.", self.moved(), self.ended(), number(f64::from(after) / FRAMES)),
            (AttemptEnd::Short, _) if self.turns.is_empty() => format!("NOTHING TURNS: {}, and no servo follows it.", self.moved()),
            (AttemptEnd::Short, _) => format!("IT DOES NOT ARRIVE: {}. {}, and came no nearer.", self.moved(), self.ended()),
            // A value never ends so, which is proved.
            (AttemptEnd::Stays, AttemptKind::Stand | AttemptKind::Drive) => {
                format!("IT STAYS: {} s after it was let go, {}.", number(self.settled), came("is further from where it was put than"))
            }
            (AttemptEnd::Stays, AttemptKind::Tilt) => format!("IT STAYS up to the {} that were asked for: {}.", load(ATTEMPT_WHOLE), came("moved more than")),
            (AttemptEnd::Stays, AttemptKind::Pull) => format!("IT HOLDS {}: {}.", load(ATTEMPT_WHOLE), came("moved more than")),
            (AttemptEnd::Goes { at }, AttemptKind::Tilt) => format!("IT GOES when the ground leans {}. On level ground it stays.", load(at)),
            (AttemptEnd::Goes { at }, _) => format!("IT GOES at {}. Without that it stays.", load(at)),
            (AttemptEnd::Falls, AttemptKind::Stand) => format!("IT DOES NOT STAY when it is let go: {far}."),
            (AttemptEnd::Falls, _) => format!("IT DOES NOT STAY when it is let go: {far}. So nothing more was tried. Put things where they rest first."),
            (AttemptEnd::Unknown, _) => {
                let reached = if self.state.load > 0 { format!(" It had held {} by then.", load(self.state.load)) } else { String::new() };
                let why = self.lost.clone().unwrap_or_else(|| {
                    let seconds = number(self.run.frame.time);
                    format!("This model is slow to work out, and there was only time for {seconds} s of the trial")
                });
                format!("NOT KNOWN. {}.{reached}", why.trim_end_matches('.'))
            }
        }];
        lines.extend(self.bends());
        if end != AttemptEnd::Unknown {
            lines.extend(self.ways());
            if self.furthest.0 > THROWN {
                lines.push("Something was thrown far away. That happens when things begin inside each other: leave a little air between them.".to_owned());
            }
        }
        if self.ask.kind == AttemptKind::Drive {
            lines.extend(self.turns.iter().filter_map(Turns::told));
            lines.extend(self.run.boards.supplies(&self.pushed).into_iter().map(|said| format!("SUPPLY: {said}")));
        }
        lines.extend(self.weights());
        lines.extend(self.run.boards.said().filter(|_| self.ask.kind != AttemptKind::Drive).map(|said| format!("SERVOS that a program moves, with what it begins with: {said}")));
        lines.extend(self.unsure.iter().map(|problem| format!("NOT CHECKED: {problem}")));
        lines.push("It is a simulation and an estimate, no promise. Nothing in the model was changed.".to_owned());
        lines.join("\n")
    }

    /// What was done to the value.
    fn moved(&self) -> String {
        let name = self.ask.part.as_deref().unwrap_or_default();
        format!("“{name}” went from {} to {} in {} s", number(self.from), number(self.ask.most), number(f64::from(self.state.loads) / FRAMES))
    }

    /// Where the servos are now, and where they were sent.
    fn ended(&self) -> String {
        let one = |turns: &Turns| format!("{} stands at {}° and was sent to {}°", turns.name, number(turns.now.to_degrees()), number(turns.to.to_degrees()));
        self.turns.iter().map(one).collect::<Vec<_>>().join(", ")
    }

    /// How far soft parts went. Nothing is decided by it: a cloth is right to fall and a shelf is not.
    fn bends(&self) -> Option<String> {
        let far = self.world.softs.iter().zip(&self.run.softs).map(|(soft, pliant)| {
            let own = words(soft.name.rsplit('/').next().unwrap_or_default());
            format!("“{own}” {} mm", number(pliant.gone(&self.run.frame) / MILLIMETRE))
        });
        let far: Vec<_> = far.take(LINES).collect();
        (!far.is_empty()).then(|| {
            let far = far.join(", ");
            format!("SOFT PARTS bend, and the line above does not judge that. How far the point that went furthest is from where it was drawn: {far}.")
        })
    }

    /// Where the things that went are now, the farthest first.
    fn ways(&self) -> Vec<String> {
        let mut gone: Vec<_> = self.world.bodies.iter().zip(self.poses()).zip(&self.began).zip(&self.names).filter_map(|(((body, now), then), name)| {
            let (from, to) = (then.apply(body.mass.center), now.apply(body.mass.center));
            let way: [f64; 3] = std::array::from_fn(|i| to[i] - from[i]);
            let length = way.iter().map(|part| part * part).sum::<f64>().sqrt();
            let turn = 2.0 * apart(&now, then).1.min(1.0).asin();
            if length < 5e-4 && turn < PI / 360.0 {
                return None;
            }
            let lies = match (self.world.floor, corners(body, &now)) {
                (Some(floor), Some([low, _])) if low[2] <= floor + 1e-3 => ", on the ground",
                (Some(_), Some(_)) => ", off the ground",
                _ => "",
            };
            Some((length, format!("- “{name}” went {}, and turned {}°{lies}.", Some(said(way)).filter(|way| !way.is_empty()).unwrap_or_else(|| "nowhere".to_owned()), number(turn.to_degrees()))))
        }).collect();
        gone.sort_by(|a, b| b.0.total_cmp(&a.0));
        let more = gone.len().saturating_sub(LINES);
        let mut lines: Vec<_> = gone.into_iter().take(LINES).map(|(_, line)| line).collect();
        if !lines.is_empty() {
            let since = if self.state.load > 0 { "since everything had settled" } else { "from where they were put" };
            lines.insert(0, format!("Where the middles of things went, {since}:"));
        }
        if more > 0 {
            lines.push(format!("- and {more} more things."));
        }
        lines
    }

    /// What it all weighs, and which of that nobody has said.
    fn weights(&self) -> Vec<String> {
        let all = || self.world.bodies.iter().zip(&self.names);
        let more = self.names.len().saturating_sub(LINES);
        let mut said: Vec<_> = all().take(LINES).map(|(body, name)| format!("“{name}” {} g", number(body.mass.kilograms * 1e3))).collect();
        if more > 0 {
            said.push(format!("{more} more"));
        }
        let is_assumed = |body: &Body| body.shapes.iter().any(|shape| shape.material.name.is_none());
        let assumed = listed(all().filter(|(body, _)| is_assumed(body)).map(|(_, name)| name));
        let assumed = assumed.map(|names| format!("ASSUMED: nobody said what these are made of, so they slide and weigh like solid printed PLA: {names}."));
        [Some(format!("Weights: {}.", said.join(", "))), assumed].into_iter().flatten().collect()
    }
}
