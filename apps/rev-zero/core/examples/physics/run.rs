//! One run of an example, and the questions a measurement asks of it. Metres, seconds, newtons and degrees.

// Not every question is asked yet: the examples come from several pull requests.
#![allow(dead_code)]

use std::cell::RefCell;
use std::collections::BTreeMap;
use std::error::Error;
use std::fmt::{Display, Write as _};
use std::path::Path;

use rev_zero_core::laws::hand::can_move;
use rev_zero_core::physics::{Frame, Grip, Hand, Health, Simulation, Strain};
use rev_zero_core::world::{self, Hold, Kind, Motion, Pose, SoftForm, World};
use rev_zero_core::{Engine, ParameterOverride, PartMesh, ProjectFile, Study, StudyDesk, StudyOutcome, StudyPlacedPart, study_from_json};

use crate::verdict::{Event, Tally, is_inside, is_paid};

pub type Outcome = Result<(), Box<dyn Error>>;
pub type Vector = [f64; 3];

/// m/s².
const GRAVITY: f64 = 9.81;

pub struct Example {
    /// As in the charter: "C4".
    pub id: &'static str,
    /// In `content/examples`.
    pub folder: &'static str,
    pub entry: &'static str,
    /// Why it is outside its band, while it is. It is told each time and counts as failed, and the check goes on.
    pub fails: Option<&'static str>,
    pub measure: fn(&Example, &mut Report) -> Outcome,
}

impl Example {
    pub fn is(&self, name: &str) -> bool {
        self.id.eq_ignore_ascii_case(name) || self.folder == name
    }

    pub fn run(&self) -> Result<Run, Box<dyn Error>> {
        self.run_with(&[], |_| {})
    }

    /// Runs it with other values of its sliders, and with the world changed: a slope is a gravity that leans.
    pub fn run_with(&self, values: &[(&str, f64)], change: impl FnOnce(&mut World)) -> Result<Run, Box<dyn Error>> {
        self.run_of(|_| {}, values, change)
    }

    /// The same with its files changed first, for a part whose kernel is not here.
    pub fn run_of(
        &self,
        replace: impl FnOnce(&mut BTreeMap<String, Vec<u8>>),
        values: &[(&str, f64)],
        change: impl FnOnce(&mut World),
    ) -> Result<Run, Box<dyn Error>> {
        let folder = Path::new(env!("CARGO_MANIFEST_DIR")).join("../content/examples").join(self.folder);
        let mut files = BTreeMap::new();
        read(&folder, &folder, &mut files)?;
        replace(&mut files);
        let files = files.into_iter().map(|(path, bytes)| ProjectFile { path, bytes: Some(bytes) }).collect();
        let values: Vec<_> =
            values.iter().map(|(name, value)| ParameterOverride { name: (*name).to_owned(), literal: value.to_string() }).collect();
        let (mut world, problems) = world::world(files, self.entry, &values)?;
        if !problems.is_empty() {
            return Err(problems.iter().map(ToString::to_string).collect::<Vec<_>>().join("\n").into());
        }
        change(&mut world);
        Run::of(world)
    }
}

impl Example {
    /// A study of its folder, and what comes out of it, as the app answers it.
    pub fn study(&self, name: &str) -> Result<(Study, StudyOutcome), Box<dyn Error>> {
        let folder = Path::new(env!("CARGO_MANIFEST_DIR")).join("../content/examples").join(self.folder);
        let mut files = BTreeMap::new();
        read(&folder, &folder, &mut files)?;
        let text = |path: &str| Ok::<_, Box<dyn Error>>(String::from_utf8(files.get(path).ok_or_else(|| format!("there is no {path}"))?.clone())?);
        let (study, source) = (study_from_json(text(&format!("studies/{name}.json"))?)?, text(self.entry)?);
        let engine = Engine::new(256 << 20, None);
        engine.set_entry(self.entry.into());
        engine.set_files(files.into_iter().map(|(path, bytes)| ProjectFile { path, bytes: Some(bytes) }).collect());
        let build = engine.build(source, vec![], vec![])?;
        // A mesh is handed out once, and parts that are alike share it.
        let mut meshes: BTreeMap<_, PartMesh> = BTreeMap::new();
        let mut parts = vec![];
        for instance in build.instances {
            if let Some(mesh) = engine.take_mesh(instance.mesh_key) {
                meshes.insert(instance.mesh_key, mesh);
            }
            let mesh = meshes.get(&instance.mesh_key).ok_or("a part has no mesh")?.clone();
            parts.push(StudyPlacedPart { mesh, transform: instance.transform, name: instance.name, material: instance.material, circuits: build.circuits.clone() });
        }
        let outcome = StudyDesk::new(600_000_000).answer(study.clone(), parts)?;
        Ok((study, outcome))
    }
}

fn read(root: &Path, folder: &Path, out: &mut BTreeMap<String, Vec<u8>>) -> Outcome {
    for entry in std::fs::read_dir(folder).map_err(|error| format!("{}: {error}", folder.display()))? {
        let path = entry?.path();
        if path.is_dir() {
            read(root, &path, out)?;
        } else {
            out.insert(path.strip_prefix(root)?.to_string_lossy().replace('\\', "/"), std::fs::read(&path)?);
        }
    }
    Ok(())
}

/// What an example measured.
#[derive(Default)]
pub struct Report {
    pub text: String,
    pub tally: Tally,
}

impl Report {
    /// Holds a value against what it should be. `band` is how far it may be off, in the same unit.
    pub fn near(&mut self, what: &str, found: f64, expected: f64, band: f64) {
        let text = format!("{what}: {found:.4}, expected {expected:.4} ± {band:.4}");
        self.row(Event::Measured { is_inside: is_inside(found, expected, band) }, &text);
    }

    /// The same with the band as a share of what is expected: 0.1 is 10%.
    pub fn within(&mut self, what: &str, found: f64, expected: f64, share: f64) {
        self.near(what, found, expected, (expected * share).abs());
    }

    /// Something that has to be so.
    pub fn holds(&mut self, what: &str, is_so: bool) {
        self.row(Event::Measured { is_inside: is_so }, &format!("{what}: {}", if is_so { "yes" } else { "no" }));
    }

    /// Whether the energy of every run came from somewhere and went somewhere. It fails an example, but passes none that
    /// measured nothing else.
    pub fn paid(&mut self, runs: &[Paid]) {
        let is_right = |run: &&Paid| is_paid(run.unpaid, run.lost, run.band);
        let worst = |run: &Paid| run.unpaid.abs().max(-run.lost) / run.band;
        let Some(run) = runs.iter().find(|run| !is_right(run)).or_else(|| runs.iter().max_by(|a, b| worst(a).total_cmp(&worst(b)))) else {
            return;
        };
        let text = format!("energy that nobody can explain, mJ: {:.4}, expected 0 ± {:.4}", run.unpaid * 1e3, run.band * 1e3);
        if is_right(&run) {
            let _ = writeln!(self.text, "  {text}");
        } else {
            self.row(Event::Measured { is_inside: false }, &format!("{text}, and the least that was lost: {:.4}", run.lost * 1e3));
        }
    }

    /// The run came to nothing.
    pub fn broke(&mut self, why: impl Display) {
        self.row(Event::Broke, &why.to_string());
    }

    fn row(&mut self, event: Event, text: &str) {
        let is_right = event == Event::Measured { is_inside: true };
        let _ = writeln!(self.text, "  {}{text}", if is_right { "" } else { "WRONG  " });
        self.tally = self.tally.after(event);
    }
}

/// A model on its way. Bodies, joints, pulls and tendons go by the end of their path: "Block", or "Left/Block" where
/// there are two.
pub struct Run {
    pub world: World,
    simulation: Simulation,
    pub frame: Frame,
    before: Frame,
    /// What the solver counts each body of the world as.
    bodies: Vec<usize>,
    /// Where each joint is, with whole turns counted.
    joints: Vec<f64>,
    /// Ties that have not let go.
    held: Vec<bool>,
    /// What it held when it began. `None` where the solver can't say what is held: in sheets and solids that bend.
    began: Option<f64>,
}

/// What went through a run, in joules.
pub struct Paid {
    /// What nobody can explain of it.
    pub unpaid: f64,
    /// The lesser of what was lost on the way and what went into bending for good. Less than nothing is energy from nowhere.
    pub lost: f64,
    /// How far either may be off: a hundredth of the most that went one way, and what lifts it all by a hundredth of a
    /// millimetre.
    pub band: f64,
}

thread_local! {
    /// The runs of the example that this thread measures.
    static ACCOUNTS: RefCell<Vec<Paid>> = const { RefCell::new(Vec::new()) };
}

/// The runs since the last call.
pub fn accounts() -> Vec<Paid> {
    ACCOUNTS.take()
}

impl Drop for Run {
    fn drop(&mut self) {
        let Some((began, now)) = self.began.zip(self.simulation.account()) else { return };
        let gained = now.kept - began;
        let brought = now.hand + now.pulls + now.led;
        let lost = [now.lost, now.yielded];
        let most = [gained, now.hand, now.pulls, now.led].into_iter().chain(lost).map(f64::abs).fold(0.0, f64::max);
        let weight = GRAVITY * self.world.bodies.iter().filter(|body| matches!(body.kind, Kind::Free)).map(|body| body.mass.kilograms).sum::<f64>();
        ACCOUNTS.with_borrow_mut(|all| {
            all.push(Paid {
                unpaid: brought - lost.iter().sum::<f64>() - gained,
                lost: lost.into_iter().fold(f64::INFINITY, f64::min),
                band: 0.01 * most + 1e-5 * weight,
            });
        });
    }
}

fn find<'a>(what: &str, names: impl Iterator<Item = &'a str>, name: &str) -> Result<usize, Box<dyn Error>> {
    let mut found = names.enumerate().filter(|(_, path)| path.strip_suffix(name).is_some_and(|rest| rest.is_empty() || rest.ends_with('/')));
    match (found.next(), found.next()) {
        (Some((index, _)), None) => Ok(index),
        (None, _) => Err(format!("there is no {what} {name}").into()),
        _ => Err(format!("there is more than one {what} {name}").into()),
    }
}

pub fn less(a: Vector, b: Vector) -> Vector {
    std::array::from_fn(|i| a[i] - b[i])
}

pub fn length(a: Vector) -> f64 {
    a.iter().map(|c| c * c).sum::<f64>().sqrt()
}

impl Run {
    pub fn of(world: World) -> Result<Self, Box<dyn Error>> {
        let mut simulation = world::mjcf(&world)?.stand()?;
        if world.softs.iter().all(|soft| matches!(soft.form, SoftForm::Wire { .. })) {
            simulation.open_account();
        }
        let began = simulation.account().map(|account| account.kept);
        let names = simulation.bodies();
        let bodies = world
            .bodies
            .iter()
            .map(|body| names.iter().position(|name| *name == body.name).ok_or_else(|| format!("{} got lost", body.name)))
            .collect::<Result<_, _>>()?;
        let mut run = Self {
            bodies,
            joints: world.joints.iter().map(|joint| joint.position).collect(),
            held: vec![true; world.ties.len()],
            simulation,
            began,
            frame: Frame::default(),
            before: Frame::default(),
            world,
        };
        run.simulation.frame(&mut run.frame);
        run.before = run.frame.clone();
        Ok(run)
    }

    /// The world with everything where it is now and at rest, to go on from there with something changed. Only for a world
    /// without joints: they would start anew.
    pub fn world_now(&self) -> World {
        let mut world = self.world.clone();
        for (body, own) in world.bodies.iter_mut().enumerate() {
            own.place = self.place(&self.frame, body);
        }
        world
    }

    /// One step of the solver.
    pub fn step(&mut self) -> Outcome {
        if let Health::Diverged { what, when } = self.simulation.step(self.world.step) {
            return Err(format!("{what}, {when:.3} s after the start").into());
        }
        std::mem::swap(&mut self.frame, &mut self.before);
        self.simulation.frame(&mut self.frame);
        for index in 0..self.joints.len() {
            let now = self.joint_now(index);
            let turn = std::f64::consts::TAU;
            self.joints[index] = match self.world.joints[index].motion {
                Motion::Slide { .. } => now,
                _ => now + ((self.joints[index] - now) / turn).round() * turn,
            };
        }
        for (index, tie) in self.world.ties.iter().enumerate() {
            let (Some(bears), Some(strain)) = (tie.breaks, self.frame.ties.get(index)) else { continue };
            if self.held[index] && (strain.force > bears.force || strain.torque > bears.torque) {
                self.held[index] = false;
                self.simulation.release(index);
            }
        }
        Ok(())
    }

    /// Lets time pass.
    pub fn go(&mut self, seconds: f64) -> Outcome {
        self.each(seconds, |_| false).map(drop)
    }

    /// Lets time pass and looks after every step, until `look` is satisfied. Says whether it ever was.
    pub fn each(&mut self, seconds: f64, mut look: impl FnMut(&mut Self) -> bool) -> Result<bool, Box<dyn Error>> {
        let end = self.time() + seconds;
        while self.time() < end - self.world.step / 2.0 {
            self.step()?;
            if look(self) {
                return Ok(true);
            }
        }
        Ok(false)
    }

    pub fn time(&self) -> f64 {
        self.frame.time
    }

    pub fn body(&self, name: &str) -> Result<usize, Box<dyn Error>> {
        find("body", self.world.bodies.iter().map(|body| &*body.name), name)
    }

    /// Kilograms.
    pub fn mass(&self, body: usize) -> f64 {
        self.world.bodies[body].mass.kilograms
    }

    fn place(&self, frame: &Frame, body: usize) -> Pose {
        let place = &frame.bodies[self.bodies[body]];
        Pose { at: place.at, turn: place.turn }
    }

    /// How a body has moved and turned since the start.
    pub fn moved(&self, body: usize) -> Pose {
        self.place(&self.frame, body).after(&self.world.bodies[body].place.inverse())
    }

    /// Where the centre of mass of a body is.
    pub fn at(&self, body: usize) -> Vector {
        self.place(&self.frame, body).apply(self.world.bodies[body].mass.center)
    }

    /// How fast the centre of mass goes, in metres a second.
    pub fn speed(&self, body: usize) -> Vector {
        let center = self.world.bodies[body].mass.center;
        let gone = less(self.at(body), self.place(&self.before, body).apply(center));
        let time = (self.frame.time - self.before.time).max(f64::MIN_POSITIVE);
        gone.map(|way| way / time)
    }

    /// How fast a body turns, in radians a second.
    pub fn turning(&self, body: usize) -> f64 {
        let turned = self.place(&self.frame, body).after(&self.place(&self.before, body).inverse()).turn;
        let half = length([turned[1], turned[2], turned[3]]).atan2(turned[0].abs());
        2.0 * half / (self.frame.time - self.before.time).max(f64::MIN_POSITIVE)
    }

    /// Where a point of a body is now. `at` is where it was at the start, in the drawing's space but in metres.
    pub fn point(&self, body: usize, at: Vector) -> Vector {
        self.moved(body).apply(at)
    }

    /// How far a direction of a body leans from where it was at the start, in degrees.
    pub fn lean(&self, body: usize, way: Vector) -> f64 {
        let now = self.moved(body).turned(way);
        let along: f64 = now.iter().zip(way).map(|(a, b)| a * b).sum();
        (along / (length(now) * length(way))).clamp(-1.0, 1.0).acos().to_degrees()
    }

    fn joint_now(&self, index: usize) -> f64 {
        let joint = &self.world.joints[index];
        let carrier = joint.carrier.map_or(Pose::HERE, |body| self.moved(body));
        let moved = carrier.inverse().after(&self.moved(joint.body));
        let along = |v: Vector| v.iter().zip(joint.axis).map(|(a, b)| a * b).sum::<f64>();
        let way = match joint.motion {
            Motion::Slide { .. } => along(less(moved.apply(joint.at), joint.at)),
            _ => 2.0 * along([moved.turn[1], moved.turn[2], moved.turn[3]]).atan2(moved.turn[0]),
        };
        joint.position + way
    }

    /// Where a joint is: metres, or degrees with whole turns counted.
    pub fn joint(&self, name: &str) -> Result<f64, Box<dyn Error>> {
        let index = find("joint", self.world.joints.iter().map(|joint| &*joint.name), name)?;
        let value = self.joints[index];
        Ok(if matches!(self.world.joints[index].motion, Motion::Slide { .. }) { value } else { value.to_degrees() })
    }

    /// A part that bends, by the end of its path.
    pub fn soft(&self, name: &str) -> Result<usize, Box<dyn Error>> {
        find("soft part", self.simulation.softs().iter().map(|soft| &*soft.name), name)
    }

    /// Where the points of its grid are now.
    pub fn points(&self, soft: usize) -> &[Vector] {
        &self.frame.points[self.simulation.softs()[soft].points.clone()]
    }

    /// Pulls with so many newtons, or newton metres.
    pub fn pull(&mut self, name: &str, amount: f64) -> Outcome {
        let index = find("pull", self.simulation.pulls().iter().map(|name| &**name), name)?;
        self.simulation.pull(index, amount);
        Ok(())
    }

    /// The length of a tendon in metres and its tension in newtons.
    pub fn tendon(&self, name: &str) -> Result<(f64, f64), Box<dyn Error>> {
        let index = find("tendon", self.simulation.tendons().iter().map(|name| &**name), name)?;
        let tendon = &self.frame.tendons[index];
        Ok((tendon.length, tendon.tension))
    }

    /// What a tie is pulled with. `None` once it has let go.
    pub fn tie(&self, name: &str) -> Result<Option<Strain>, Box<dyn Error>> {
        let index = find("tie", self.world.ties.iter().map(|tie| &*tie.name), name)?;
        if matches!(self.world.ties[index].hold, Hold::Reach { .. }) {
            return Err(format!("{name} is a reach, so ask its tendon").into());
        }
        Ok(self.held[index].then(|| self.frame.ties[index]))
    }

    /// Takes hold of a body at a point, given as for [`Run::point`], with a spring of `stiffness` N/m to where the finger
    /// is. [`Run::frame`]`.hand` says how hard it pulls.
    pub fn hold(&mut self, body: usize, at: Vector, to: Vector, stiffness: f64) {
        let at = self.world.bodies[body].place.inverse().apply(at);
        let grip = Grip::Body { body: self.bodies[body], at };
        self.simulation.hold(Some(Hand { grip, to, stiffness, most: 1e4 }));
    }

    /// Pushes a body at its centre of mass with a force that stays as it is: a very soft spring to a place far away.
    pub fn push(&mut self, body: usize, force: Vector) {
        let at = self.at(body);
        let start = self.moved(body).inverse().apply(at);
        self.hold(body, start, std::array::from_fn(|i| at[i] + force[i]), 1.0);
    }

    /// Pulls a body, or a point of what bends, far to one side for a while with a finger that may pull with `most` newtons,
    /// and holds the hardest that it pulled against that.
    pub fn tug(&mut self, name: &str, way: Vector, most: f64, report: &mut Report) -> Outcome {
        let (grip, from) = if let Ok(soft) = self.soft(name) {
            (Grip::Soft { soft, point: 0 }, self.points(soft)[0])
        } else {
            let body = self.body(name)?;
            (Grip::Body { body: self.bodies[body], at: self.world.bodies[body].mass.center }, self.at(body))
        };
        let to = std::array::from_fn(|i| from[i] + way[i]);
        self.simulation.hold(Some(Hand { grip, to, stiffness: 2000.0, most }));
        let mut hardest: f64 = 0.0;
        self.each(1.0, |run| {
            hardest = hardest.max(run.frame.hand);
            false
        })?;
        self.let_go();
        report.within(&format!("the hardest that a finger of {most} N pulls {name}, N"), hardest, most, 0.01);
        Ok(())
    }

    /// Holds that a finger can move these bodies and none of those.
    pub fn moves(&self, some: &[&str], none: &[&str], report: &mut Report) -> Outcome {
        // The first frame is the ground.
        let can = can_move(&world::parts(&self.world).0);
        for (names, expected) in [(some, true), (none, false)] {
            for name in names {
                let text = format!("a finger {} {name}", if expected { "moves" } else { "does not move" });
                report.holds(&text, can[self.body(name)? + 1] == expected);
            }
        }
        Ok(())
    }

    pub fn let_go(&mut self) {
        self.simulation.hold(None);
    }
}
