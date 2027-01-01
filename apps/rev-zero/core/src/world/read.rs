//! Reads the physics of a USD stage.
//!
//! What moves as one is a body: a prim with USD's rigid body on it, or one that a joint names. The nearest of these owns
//! all that is below it. A part that none of them owns is still a real thing, so all such parts together are one more body.
//! One that has a collider of its own is what USD calls static, and stays where it is.

mod courses;
mod drawn_in;
mod file;
mod pulls;
mod soft;
mod ways;

use std::collections::{BTreeMap, BTreeSet, HashMap};
use std::fmt::Display;
use std::sync::Arc;

use openrscad_geom::Mesh;
use openusd::gf::{Quatd, Vec3d};
use openusd::sdf::Path;
use openusd::usd::{Prim, PrimPredicate, Stage};
use openusd::vt::Value;
use openusd_schemas::geom::XformCache;
use openusd_schemas::shade::MaterialBindingAPI;

use self::file::File;
use self::ways::Way;
use super::mass::Mass;
use super::pose::{Pose, Vector, add, bounds, cross, dot, length, less, times, unit};
use super::{
    FAR,
    Body, Breaks, Drive, Form, Hold, Joint, Kind, MILLIMETRE, MaterialValues, Motion, Pair, STEP, Shape, Soft, SoftForm, Surface, Tie, Told, TrialPart, Unread, World,
    names,
};
use crate::engine::EngineError;
use crate::materials;
use crate::matrix::Matrix;
use crate::protocol::linkage::{self, GROUND, Link};
use crate::protocol::{mass_given, weight_given};
use crate::usd::{self, fasten};
use crate::inspect::MAXIMUM_TRIANGLES;
use crate::weigh::share;

/// m/s².
const GRAVITY: f64 = 9.81;
/// Printed PLA, which is what a part is taken for when nobody says what it is made of. The values are those of its row in
/// `materials`. Nobody said that it bends, so it is not said how much.
const ASSUMED: MaterialValues = MaterialValues {
        name: None,
        density: 1_240.0,
        friction: 0.35,
        spin: None,
        roll: None,
        bounce: 0.5,
        young: None,
        poisson: None,
        yields: None,
        damping: 0.02,
    };
/// USD's words for a part that is touched as something without hollows.
const FILLED: [&str; 3] = ["convexHull", "boundingCube", "boundingSphere"];
/// What a body weighs when nothing says so, in kilograms. The solver takes no body without a weight.
const ALMOST_NOTHING: f64 = 1e-6;
/// How far apart the two sides of a joint may be written, in metres.
const TOGETHER: f64 = 5e-5;
/// The joint that a fixed body hangs on the ground by.
const HELD: usize = usize::MAX;

fn failed(error: impl Display) -> EngineError {
    EngineError::Geometry { reason: format!("The physics of the assembly cannot be read: {error}") }
}

fn along(axis: usize) -> Vector {
    std::array::from_fn(|i| if i == axis { 1.0 } else { 0.0 })
}

/// What each mass is given for: pieces with their bodies, or whole bodies, by the prim that gives it in kilograms.
type Given = BTreeMap<Path, (f64, Vec<(usize, Mass)>)>;

/// How the file measures, in SI units.
struct Units {
    metre: f64,
    kilogram: f64,
}

impl Units {
    fn density(&self) -> f64 {
        self.kilogram / self.metre.powi(3)
    }

    fn pressure(&self) -> f64 {
        self.kilogram / self.metre
    }
}

/// A joint as it is written, with its bodies found.
struct Written {
    prim: Prim,
    kind: WrittenKind,
    from: Option<usize>,
    to: Option<usize>,
    /// Where each side is, and which way it points.
    sides: [Side; 2],
    /// The side that says where the joint is.
    ours: usize,
    /// For a ball, how far it leans. For a distance, the least and the most.
    limits: Option<[f64; 2]>,
    drive: Option<Drive>,
    friction: f64,
    breaks: Option<Breaks>,
    follows: Option<Path>,
    /// The ways that a joint of no kind leaves free, where there are several.
    ways: Vec<Way>,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum WrittenKind {
    Turns,
    Slides,
    Ball,
    Holds,
    Distance,
    /// Several ways, each with limits and a drive of its own.
    Ways,
}

#[derive(Clone, Copy)]
struct Side {
    at: Vector,
    axis: Vector,
    /// Square to the axis, to see how far it is turned.
    across: Vector,
    has_place: bool,
    has_turn: bool,
}

struct Reader<'a> {
    stage: &'a Stage,
    file: File,
    to_ours: &'a Matrix,
    units: Units,
    places: XformCache,
    prims: Vec<Prim>,
    /// The bodies that the file names.
    named: BTreeMap<Path, usize>,
    /// The joints of the world by the path of their prim.
    joints: HashMap<Path, usize>,
    /// The soft parts that the file names, with what holds each.
    softs: BTreeMap<Path, Vec<Path>>,
    step_is_stated: bool,
    warnings: Vec<Told>,
    world: World,
}

/// The world of a stage with its joints posed. `to_ours` takes the stage's space to millimetres with Z up.
pub(crate) fn read(stage: &Stage, to_ours: &Matrix, parts: &[TrialPart]) -> Result<(World, Vec<Told>), EngineError> {
    let top = stage.prim("/").map_err(failed)?;
    let every = PrimPredicate::DEFAULT.with_instance_proxies(true);
    let prims = top.filtered_descendants(every).map_err(failed)?.collect::<Result<Vec<_>, _>>().map_err(failed)?;
    let kilogram = top.metadata::<f64>("kilogramsPerUnit").map_err(failed)?.filter(|unit| *unit > 0.0).unwrap_or(1.0);
    let metre = to_ours.determinant().abs().cbrt() * MILLIMETRE;
    let mut reader = Reader {
        stage,
        file: File::default(),
        to_ours,
        units: Units { metre, kilogram },
        places: XformCache::default(),
        prims,
        named: BTreeMap::new(),
        joints: HashMap::new(),
        softs: BTreeMap::new(),
        step_is_stated: false,
        warnings: Vec::new(),
        world: World::default(),
    };
    reader.scene()?;
    let joints = reader.bodies()?;
    reader.shapes(parts)?;
    reader.soften(parts)?;
    reader.join(joints)?;
    reader.tendons()?;
    reader.pulls()?;
    reader.filters()?;
    reader.drawn_in();
    reader.ground();
    let unused = reader.file.unused(&reader.prims)?;
    reader.warnings.extend(unused);
    center(&mut reader.world);
    Ok((reader.world, reader.warnings))
}

/// The world of a model that says nothing of physics: one thing.
pub(crate) fn loose(name: &str, parts: &[TrialPart]) -> World {
    let mut world = World { gravity: [0.0, 0.0, -GRAVITY], step: STEP, ..World::default() };
    let mut body = Body {
        name: name.to_owned(),
        parts: (0..parts.len()).collect(),
        place: Pose::HERE,
        mass: Mass::default(),
        kind: Kind::Free,
        shapes: Vec::new(),
    };
    let mut surfaces = Surfaces::default();
    let (united, _) = united(parts);
    for (index, part) in parts.iter().enumerate() {
        let Some((shape, solid)) = surfaces.shape(part, &body.place, ASSUMED) else { continue };
        let solid = match united.get(&index) {
            Some(whole) => whole.as_ref().and_then(|whole| surfaces.shape(whole, &body.place, ASSUMED)).map_or_else(Mass::default, |(_, whole)| whole),
            None => solid,
        };
        body.mass = body.mass.with(&solid.scaled(ASSUMED.density));
        body.shapes.push(shape);
    }
    if body.mass.kilograms > 0.0 {
        world.floor = lowest(&body);
        world.bodies.push(body);
    }
    center(&mut world);
    world
}

/// The parts with pieces that overlap, each as one by the place of its first piece. The others have `None`. And the names of
/// those that are too detailed for that.
fn united(parts: &[TrialPart]) -> (BTreeMap<usize, Option<TrialPart>>, Vec<&str>) {
    let mut groups: BTreeMap<&str, Vec<usize>> = BTreeMap::new();
    for (index, part) in parts.iter().enumerate() {
        groups.entry(&part.name).or_default().push(index);
    }
    let (mut united, mut unclear) = (BTreeMap::new(), Vec::new());
    for (name, pieces) in groups {
        let boxes = pieces.iter().map(|piece| {
            let part = &parts[*piece];
            bounds(&part.mesh.verts.iter().map(|point| part.place.apply(*point)).collect::<Vec<_>>())
        });
        if pieces.len() < 2 || !share(boxes.collect()) {
            continue;
        }
        let count: usize = pieces.iter().map(|piece| parts[*piece].mesh.tris.len()).sum();
        let whole = if count > MAXIMUM_TRIANGLES { None } else { soft::joined(parts, &pieces).flatten() };
        let Some(whole) = whole else {
            unclear.push(name);
            continue;
        };
        united.extend(pieces.iter().map(|piece| (*piece, None)));
        united.insert(pieces[0], Some(whole));
    }
    (united, unclear)
}

/// Puts the origin of what moves freely where its mass is. A solver counts the speed of a body at its origin, and one that
/// spins far from it gains speed out of nothing until it flies away.
fn center(world: &mut World) {
    for (index, body) in world.bodies.iter_mut().enumerate() {
        if body.kind.is_set() || world.joints.iter().any(|joint| joint.body == index) {
            continue;
        }
        let by = body.mass.center;
        body.place.at = body.place.apply(by);
        body.mass.center = [0.0; 3];
        for shape in &mut body.shapes {
            shape.place.at = less(shape.place.at, by);
        }
    }
}

impl Reader<'_> {
    fn warn(&mut self, prim: impl Display, what: Unread) {
        self.warnings.push(Told::new(prim, what));
    }

    /// Says why a prim is not taken at all.
    fn leave_out(&mut self, prim: &Path, why: Unread) {
        self.file.leave(prim);
        self.warn(prim, why);
    }

    /// From a prim's own space to millimetres with Z up.
    fn placed(&mut self, prim: &Prim) -> Result<Matrix, EngineError> {
        let own = self.places.local_to_world_transform(prim).map_err(failed)?;
        Ok(self.to_ours.then_inside(&usd::matrix(own)))
    }

    fn scene(&mut self) -> Result<(), EngineError> {
        let mut scene = None;
        for prim in &self.prims {
            if prim.type_name().map_err(failed)?.is_some_and(|name| name == names::SCENE) {
                scene = Some(prim.clone());
                break;
            }
        }
        let (mut direction, mut magnitude, mut step) = (None, None, None);
        if let Some(scene) = scene {
            direction = self.file.vector(&scene, names::GRAVITY_DIRECTION)?.and_then(unit);
            magnitude = self.file.number(&scene, names::GRAVITY_MAGNITUDE)?.filter(|value| *value >= 0.0);
            // The solver takes no other.
            step = self.file.positive(&scene, names::TIME_STEP)?.map(|step| step.clamp(1e-5, 0.1));
        }
        let origin = self.to_ours.apply([0.0; 3]);
        let down = direction.and_then(|way| unit(less(self.to_ours.apply(way), origin))).unwrap_or([0.0, 0.0, -1.0]);
        self.world.gravity = times(down, magnitude.map_or(GRAVITY, |value| value * self.units.metre));
        self.step_is_stated = step.is_some();
        self.world.step = step.unwrap_or(STEP);
        Ok(())
    }

    /// The nearest body a prim is part of.
    fn owner(&self, path: &Path) -> Option<usize> {
        path.ancestors().find_map(|path| self.named.get(&path).copied())
    }

    /// Finds every body and every joint between them.
    fn bodies(&mut self) -> Result<Vec<Written>, EngineError> {
        let (mut rigid, mut joints) = (BTreeSet::new(), Vec::new());
        // A part that is fastened nowhere moves as one with what it is in, so nothing in it is a body or a joint (`usd/fasten.rs`).
        let moving = fasten::moving(self.stage)?;
        for prim in &self.prims {
            let is_whole = moving.is_whole(prim.path());
            if is_whole && fasten::is_joint(prim)? {
                self.file.leave(prim.path());
                continue;
            }
            if applies(prim, names::SOFT)? {
                self.softs.insert(prim.path().clone(), Vec::new());
            } else if applies(prim, names::RIGID_BODY)? {
                // Of a part with pieces, each piece is a body, and the part is none beside them.
                if is_whole || moving.pieces.contains(prim.path()) {
                    self.file.leave(prim.path());
                    continue;
                }
                rigid.insert(prim.path().clone());
            }
            let kind = match prim.type_name().map_err(failed)?.as_ref().map(|name| name.as_str()) {
                Some(names::TURNS) => Some(WrittenKind::Turns),
                Some(names::SLIDES) => Some(WrittenKind::Slides),
                Some(names::BALL) => Some(WrittenKind::Ball),
                Some(names::HOLDS) => Some(WrittenKind::Holds),
                Some(names::DISTANCE) => Some(WrittenKind::Distance),
                Some(names::OTHER_JOINT) => Some(WrittenKind::Ways),
                _ => continue,
            };
            if self.file.flag(prim, names::JOINT_ENABLED, true)? {
                joints.push((prim.clone(), kind));
            } else {
                self.file.leave(prim.path());
            }
        }
        // What a joint names is a body, unless it is a piece of one.
        let mut found = rigid.clone();
        let mut whole = Vec::new();
        for (prim, kind) in joints {
            let Some(kind) = kind else { continue };
            let sides = names::SIDES.map(|side| self.file.targets(&prim, side.body).map(|targets| targets.into_iter().next()));
            let [Ok(first), Ok(second)] = sides else { return Err(failed("a joint names no body")) };
            let [first, second] = [first, second].map(|path| path.map(|path| self.soft(&path).unwrap_or(path)));
            if [&first, &second].into_iter().flatten().any(|path| self.softs.contains_key(path)) {
                self.hold(&prim, kind, first, second, &mut found);
                continue;
            }
            let mut is_whole = first.is_some() || second.is_some();
            for path in [&first, &second].into_iter().flatten() {
                if !self.stage.prim(path.clone()).map_err(failed)?.is_valid().map_err(failed)? {
                    is_whole = false;
                } else if !path.ancestors().any(|path| rigid.contains(&path)) {
                    found.insert(fasten::body(self.stage, path)?);
                }
            }
            if is_whole {
                whole.push((prim, kind, [first, second]));
            } else {
                self.leave_out(prim.path(), Unread::NoSuchPart);
            }
        }
        let starts = self.starts(&found)?;
        for prim in self.prims.clone() {
            if !found.contains(prim.path()) {
                continue;
            }
            // One that a joint names without saying that it moves is static in USD if it is a collider. Without one it is
            // a part like any other.
            let is_static = !rigid.contains(prim.path()) && applies(&prim, names::COLLISION)?;
            let is_off = !self.file.flag(&prim, names::BODY_ENABLED, true)? || self.file.flag(&prim, names::KINEMATIC, false)?;
            let (place, _) = Pose::of(&self.placed(&prim)?);
            let kind = self.kind(&prim, &place, is_static || is_off, starts)?;
            self.named.insert(prim.path().clone(), self.world.bodies.len());
            self.world.bodies.push(Body {
                name: prim.path().to_string(),
                parts: Vec::new(),
                place,
                mass: Mass::default(),
                kind,
                shapes: Vec::new(),
            });
        }
        let mut written = Vec::new();
        for (prim, kind, sides) in whole {
            if let Some(joint) = self.joint(prim, kind, sides)? {
                written.push(joint);
            }
        }
        Ok(written)
    }

    fn joint(&mut self, prim: Prim, kind: WrittenKind, bodies: [Option<Path>; 2]) -> Result<Option<Written>, EngineError> {
        let (kind, ways) = if kind == WrittenKind::Ways { self.ways(&prim)? } else { (kind, Vec::new()) };
        let is_plain = ways.is_empty();
        // One free way alone is a joint of a kind. It has the names of its way, and the same place in all else.
        let single = <&[Way; 1]>::try_from(&ways[..]).ok().map(|[way]| way.index);
        let own = match single {
            Some(way) => way % 3,
            None if is_plain => self.file.axis(&prim, names::AXIS, 0)?,
            None => 0,
        };
        let mut sides = Vec::with_capacity(2);
        for (names, body) in names::SIDES.iter().zip(&bodies) {
            let place = match body {
                Some(body) => self.placed(&self.stage.prim(body.clone()).map_err(failed)?)?,
                None => *self.to_ours,
            };
            let (at, turn) = (self.file.vector(&prim, names.at)?, self.file.quaternion(&prim, names.turn)?);
            // A frame is a place by itself.
            let is_frame = match body {
                Some(body) => fasten::is_frame(&self.stage.prim(body.clone()).map_err(failed)?)?,
                None => false,
            };
            let origin = place.apply([0.0; 3]);
            let way = |v: Vector| -> Option<Vector> {
                let v = turn.map_or(v, |turn| turn.transform(Vec3d::from(v)).into());
                unit(less(place.apply(v), origin))
            };
            let (Some(axis), Some(across)) = (way(along(own)), way(along((own + 1) % 3))) else {
                self.warn(prim.path(), Unread::Flattened);
                return Ok(None);
            };
            let at_metres = times(place.apply(at.unwrap_or([0.0; 3])), MILLIMETRE);
            sides.push(Side { at: at_metres, axis, across, has_place: at.is_some() || is_frame, has_turn: turn.is_some() });
        }
        let Ok(sides) = <[Side; 2]>::try_from(sides) else { return Ok(None) };
        // The moving part's own side, unless only the other one is given, as where joints are posed.
        let ours = usize::from(bodies[1].is_some() && (sides[1].has_place || !sides[0].has_place));
        let to = bodies[1].as_ref().and_then(|path| self.owner(path));
        // Without a carrier it is carried by what the moving part is in.
        let from = match &bodies[0] {
            Some(path) => self.owner(path),
            None => bodies[1].as_ref().and_then(Path::parent).and_then(|path| self.owner(&path)).filter(|body| Some(*body) != to),
        };
        if from == to {
            self.warn(prim.path(), Unread::SameSides);
            return Ok(None);
        }
        let apart = length(less(sides[0].at, sides[1].at));
        if kind == WrittenKind::Ball && sides[0].has_place && sides[1].has_place && apart > TOGETHER {
            self.warn(prim.path(), Unread::Apart(apart / MILLIMETRE));
        }
        let Units { metre, kilogram } = self.units;
        let (force, torque) = (kilogram * metre, kilogram * metre * metre);
        let (unit, push, drive) = match kind {
            WrittenKind::Slides => (metre, force, &names::LINEAR),
            _ => (1_f64.to_radians(), torque, &names::ANGULAR),
        };
        let limits = match kind {
            _ if !is_plain => ways[0].limits.filter(|_| single.is_some()),
            WrittenKind::Turns | WrittenKind::Slides => {
                let limits = [self.file.number(&prim, names::LOWER_LIMIT)?, self.file.number(&prim, names::UPPER_LIMIT)?];
                let [lower, upper] = limits.map(|limit| limit.map(|limit| limit * unit));
                let range = [lower.unwrap_or(-FAR), upper.unwrap_or(FAR)];
                (limits != [None, None]).then_some(range).filter(|[lower, upper]| lower < upper)
            }
            WrittenKind::Ball => {
                let cones = [self.file.positive(&prim, names::CONES[0])?, self.file.positive(&prim, names::CONES[1])?];
                if let [Some(one), Some(other)] = cones
                    && one != other
                {
                    self.warn(prim.path(), Unread::RoundCone);
                }
                cones.into_iter().flatten().reduce(f64::min).map(|cone| [0.0, cone.min(180.0).to_radians()])
            }
            WrittenKind::Distance => {
                let [least, most] = [self.file.number(&prim, names::LEAST_DISTANCE)?, self.file.number(&prim, names::MOST_DISTANCE)?]
                    .map(|limit| limit.filter(|limit| *limit >= 0.0).map(|limit| limit * metre));
                Some([least.unwrap_or(0.0), most.unwrap_or(FAR)])
            }
            WrittenKind::Holds | WrittenKind::Ways => None,
        };
        let moves = matches!(kind, WrittenKind::Turns | WrittenKind::Slides);
        let drive = if single.is_some() { ways[0].drive } else if moves { self.drive(&prim, drive, unit, push)? } else { None };
        let friction = if moves { self.file.positive(&prim, names::JOINT_FRICTION)?.unwrap_or(0.0) } else { 0.0 };
        let breaks = [self.file.positive(&prim, names::BREAK_FORCE)?, self.file.positive(&prim, names::BREAK_TORQUE)?];
        let breaks = (breaks != [None, None]).then(|| Breaks {
            force: breaks[0].map_or(f64::INFINITY, |most| most * force),
            torque: breaks[1].map_or(f64::INFINITY, |most| most * torque),
        });
        if applies(&prim, names::JOINT_EQUALITY)? {
            self.warn(prim.path(), Unread::Equality);
        }
        let follows = if moves { self.file.targets(&prim, names::FOLLOWS)?.into_iter().next() } else { None };
        Ok(Some(Written { prim, kind, from, to, sides, ours, limits, drive, friction, breaks, follows, ways: if single.is_some() { Vec::new() } else { ways } }))
    }

    fn drive(&mut self, prim: &Prim, names: &names::Drive, unit: f64, push: f64) -> Result<Option<Drive>, EngineError> {
        let [stiffness, damping] = [self.file.positive(prim, names.stiffness)?, self.file.positive(prim, names.damping)?]
            .map(|value| value.unwrap_or(0.0) * push / unit);
        if stiffness == 0.0 && damping == 0.0 {
            return Ok(None);
        }
        if matches!(self.file.value(prim, names.kind)?, Some(Value::Token(kind)) if kind == "acceleration") {
            self.warn(prim.path(), Unread::AsForce);
        }
        Ok(Some(Drive {
            stiffness,
            damping,
            target: self.file.number(prim, names.target)?.unwrap_or(0.0) * unit,
            speed: self.file.number(prim, names.speed)?.unwrap_or(0.0) * unit,
            most: self.file.number(prim, names.most)?.filter(|most| *most >= 0.0).map(|most| most * push),
            yields: self.file.positive(prim, names::DRIVE_YIELD)?.map(|most| most * unit),
        }))
    }

    /// Gives every body its shapes and its mass.
    fn shapes(&mut self, parts: &[TrialPart]) -> Result<(), EngineError> {
        let (mut colliders, mut passable) = (BTreeSet::new(), BTreeSet::new());
        let mut round = Vec::new();
        for prim in self.prims.clone() {
            if !applies(&prim, names::COLLISION)? {
                continue;
            }
            if !self.file.flag(&prim, names::COLLISION_ENABLED, true)? {
                passable.insert(prim.path().clone());
                // It says how it would be touched.
                self.file.ask(&prim, names::APPROXIMATION);
                continue;
            }
            colliders.insert(prim.path().clone());
            if let Some(shape) = self.primitive(&prim, parts)? {
                round.push((prim, shape));
            }
        }
        let surrounding = |set: &BTreeSet<Path>, path: &Path| path.ancestors().find(|path| set.contains(path));

        let (united, unclear) = united(parts);
        for name in unclear {
            self.warn(name, Unread::MayOverlap);
        }
        let mut surfaces = Surfaces::default();
        let mut loose = None;
        // The bodies whose author said what they collide with.
        let mut exact: BTreeSet<usize> = BTreeSet::new();
        for path in &colliders {
            let body = match self.owner(path) {
                Some(body) => body,
                None => self.fixed(path),
            };
            exact.insert(body);
        }
        // Pieces inside a body share a mass there, and those that are in none share one with the bodies beside them.
        let (mut inside, mut beside) = (Given::new(), Given::new());
        for (index, part) in parts.iter().enumerate() {
            let path = Path::new(&part.name).map_err(failed)?;
            if self.soft(&path).is_some() {
                continue;
            }
            // A tendon is drawn so that it can be seen. The solver has its own, which weighs nothing and touches nothing. A jumper
            // is drawn from seat to seat, and nothing holds it there but the picture.
            if usd::is_cord(&self.stage.prim(path.clone()).map_err(failed)?)? {
                continue;
            }
            let body = match (self.owner(&path), loose) {
                (Some(body), _) | (None, Some(body)) => body,
                (None, None) => {
                    let body = self.world.bodies.len();
                    // The assembly itself, for want of a body of its own.
                    let top = path.ancestors().filter(|path| path.parent().is_some()).last().unwrap_or(path.clone());
                    self.world.bodies.push(Body {
                        name: top.to_string(),
                        parts: Vec::new(),
                        place: Pose::HERE,
                        mass: Mass::default(),
                        kind: Kind::Free,
                        shapes: Vec::new(),
                    });
                    loose = Some(body);
                    body
                }
            };
            self.world.bodies[body].parts.push(index);
            let prim = self.stage.prim(path.clone()).map_err(failed)?;
            let material = self.material(&prim)?;
            let density = material.density;
            let place = self.world.bodies[body].place;
            let Some((shape, solid)) = surfaces.shape(part, &place, material) else {
                self.warn(&part.name, Unread::TooThin);
                continue;
            };
            // Where two pieces of a part overlap there is material once, so the first weighs what all of them do.
            let own = match united.get(&index) {
                Some(None) => Mass::default(),
                Some(Some(whole)) => {
                    let whole = surfaces.shape(whole, &place, ASSUMED).map_or(solid, |(_, whole)| whole);
                    self.weighed(&prim, body, whole, density)?
                }
                None => self.weighed(&prim, body, solid, density)?,
            };
            let own = match self.given(&path)? {
                Some((by, kilograms)) => {
                    let given = if self.owner(&path).is_some() { &mut inside } else { &mut beside };
                    given.entry(by).or_insert((kilograms, Vec::new())).1.push((body, own));
                    Mass::default()
                }
                None => own,
            };
            let collides = surrounding(&passable, &path).is_none()
                && (!exact.contains(&body) || surrounding(&colliders, &path).is_some());
            let body = &mut self.world.bodies[body];
            body.mass = body.mass.with(&own);
            if collides {
                let is_filled = self.file.value(&prim, names::APPROXIMATION)?.is_some_and(|how| matches!(how, Value::Token(how) if FILLED.contains(&how.as_str())));
                body.shapes.push(Shape { is_filled, ..shape });
            }
        }
        self.share(inside);
        for (prim, (form, place)) in round {
            let Some(body) = self.owner(prim.path()) else { continue };
            let material = self.material(&prim)?;
            let place = self.world.bodies[body].place.inverse().after(&place);
            if self.world.bodies[body].parts.is_empty()
                && let Some(solid) = solid(&form)
            {
                let own = self.weighed(&prim, body, solid.placed(&place), material.density)?;
                let own = self.given(prim.path())?.filter(|(by, _)| by == prim.path()).map_or(own, |(_, kilograms)| own.scaled(kilograms / own.kilograms));
                let body = &mut self.world.bodies[body];
                body.mass = body.mass.with(&own);
            }
            if matches!(form, Form::Plane) && self.world.bodies[body].kind != Kind::Fixed {
                self.leave_out(prim.path(), Unread::EndlessPlane);
                continue;
            }
            let name = prim.path().to_string();
            self.world.bodies[body].shapes.push(Shape { name, form, place, material, sticks: 0.0, is_filled: false, pieces: Vec::new() });
        }
        self.weigh(beside)
    }

    /// A static collider is a body that stays.
    fn fixed(&mut self, path: &Path) -> usize {
        let body = self.world.bodies.len();
        self.named.insert(path.clone(), body);
        self.world.bodies.push(Body {
            name: path.to_string(),
            parts: Vec::new(),
            place: Pose::HERE,
            mass: Mass::default(),
            kind: Kind::Fixed,
            shapes: Vec::new(),
        });
        body
    }

    /// A collider that is a shape of its own and not a part, and where it is.
    fn primitive(&mut self, prim: &Prim, parts: &[TrialPart]) -> Result<Option<(Form, Pose)>, EngineError> {
        let Some(kind) = prim.type_name().map_err(failed)? else { return Ok(None) };
        let (place, size) = Pose::of(&self.placed(prim)?);
        let size = size.map(|c| c.abs() * MILLIMETRE);
        let read = |name: &str, otherwise: f64| self.file.number(prim, name).map(|value| value.unwrap_or(otherwise).abs());
        let axis = self.file.axis(prim, "axis", 2)?;
        // The shape's own Z along the axis it is written along.
        let (around, turn) = match axis {
            0 => (1, [0.5, 0.5, 0.5, 0.5]),
            1 => (2, [0.5, -0.5, -0.5, -0.5]),
            _ => (0, [1.0, 0.0, 0.0, 0.0]),
        };
        let upright = place.after(&Pose { at: [0.0; 3], turn });
        let across = (size[around] + size[(around + 1) % 3]) / 2.0;
        Ok(Some(match kind.as_str() {
            "Cube" => {
                let half = read("size", 2.0)? / 2.0;
                (Form::Box(size.map(|c| c * half)), place)
            }
            "Sphere" => {
                let radius = read("radius", 1.0)?;
                (Form::Ellipsoid(size.map(|c| c * radius)), place)
            }
            "Cylinder" => (Form::Cylinder(read("radius", 1.0)? * across, read("height", 2.0)? / 2.0 * size[axis]), upright),
            "Capsule" => (Form::Capsule(read("radius", 0.5)? * across, read("height", 1.0)? / 2.0 * size[axis]), upright),
            "Plane" => (Form::Plane, upright),
            // One that is drawn is a part already.
            "Mesh" if !parts.iter().any(|part| *part.name == *prim.path().as_str()) => {
                let Some(mesh) = usd::mesh(prim)? else { return Ok(None) };
                let part = TrialPart { name: prim.path().as_str().into(), mesh: Arc::new(mesh), place: self.placed(prim)? };
                let Some((shape, _)) = Surfaces::default().shape(&part, &Pose::HERE, ASSUMED) else { return Ok(None) };
                (shape.form, shape.place)
            }
            "Cone" => {
                self.leave_out(prim.path(), Unread::Cone);
                return Ok(None);
            }
            _ => return Ok(None),
        }))
    }

    /// The mass that counts for what is at `path`, in kilograms, and the prim that gives it: as on the scales, the outermost that
    /// gives one (D735). A body has one of its own, so this looks no further out than the body that the piece is in.
    fn given(&self, path: &Path) -> Result<Option<(Path, f64)>, EngineError> {
        let mut outward = Vec::new();
        for path in path.ancestors().take_while(|path| path.parent().is_some() && !self.named.contains_key(path)) {
            let prim = self.stage.prim(path.clone()).map_err(failed)?;
            outward.push((path, self.file.positive(&prim, names::MASS)?.map(|mass| mass * self.units.kilogram)));
        }
        let found = weight_given(outward.iter().map(|(_, mass)| mass.and_then(mass_given)));
        Ok(found.and_then(|(place, _)| outward.into_iter().nth(place)).and_then(|(by, mass)| Some((by, mass?))))
    }

    /// Gives each piece or body its share of the mass that is given for several, as their own would have it.
    fn share(&mut self, given: Given) {
        for (kilograms, pieces) in given.into_values() {
            let all: f64 = pieces.iter().map(|(_, own)| own.kilograms).sum();
            for (body, own) in pieces.into_iter().filter(|(_, own)| own.kilograms > 0.0) {
                let body = &mut self.world.bodies[body];
                body.mass = body.mass.with(&own.scaled(kilograms / all));
            }
        }
    }

    /// What one piece of a body weighs by what it is made of. What the piece says itself wins, then what the body says, then its
    /// material.
    fn weighed(&self, prim: &Prim, body: usize, solid: Mass, density: f64) -> Result<Mass, EngineError> {
        let owner = &self.world.bodies[body].name;
        let is_piece = prim.path().as_str() != owner;
        let mut stated = if is_piece { self.file.positive(prim, names::DENSITY)? } else { None };
        if stated.is_none() {
            let owner = self.stage.prim(Path::new(owner).map_err(failed)?).map_err(failed)?;
            stated = self.file.positive(&owner, names::DENSITY)?;
        }
        Ok(solid.scaled(stated.map_or(density, |density| density * self.units.density())))
    }

    /// What each body says of its own mass, and what is given for several of them together, as by a part with a joint in it.
    /// `given` has the pieces beside them.
    fn weigh(&mut self, mut given: Given) -> Result<(), EngineError> {
        for (path, index) in self.named.clone() {
            let prim = self.stage.prim(path.clone()).map_err(failed)?;
            let kilogram = self.units.kilogram;
            let mut mass = self.world.bodies[index].mass;
            if let Some(stated) = self.file.positive(&prim, names::MASS)? {
                let stated = stated * kilogram;
                mass = if mass.kilograms > 0.0 { mass.scaled(stated / mass.kilograms) } else { Mass::ball(stated) };
            }
            // USD measures both along the body's own axes, with its size.
            let (_, size) = Pose::of(&self.placed(&prim)?);
            if let Some(center) = self.file.vector(&prim, names::CENTER)? {
                mass.center = std::array::from_fn(|i| center[i] * size[i] * MILLIMETRE);
            }
            if let Some(diagonal) = self.file.vector(&prim, names::INERTIA)?.filter(|own| own.iter().all(|value| *value > 0.0)) {
                let turn = self.file.quaternion(&prim, names::INERTIA_AXES)?.map_or([1.0, 0.0, 0.0, 0.0], <[f64; 4]>::from);
                let own = times(diagonal, kilogram * self.units.metre.powi(2));
                mass = Mass::along(mass.kilograms, mass.center, own, &Pose { at: [0.0; 3], turn });
            }
            if mass.kilograms <= 0.0 {
                if self.world.bodies[index].kind == Kind::Free {
                    self.warn(&path, Unread::Weightless);
                }
                mass = Mass::ball(ALMOST_NOTHING);
            }
            // A body inside another is weighed alone, as USD has it.
            let around = path.parent().filter(|path| self.owner(path).is_none());
            if let Some((by, kilograms)) = around.map(|path| self.given(&path)).transpose()?.flatten() {
                given.entry(by).or_insert((kilograms, Vec::new())).1.push((index, mass));
                mass = Mass::default();
            }
            self.world.bodies[index].mass = mass;
            let sticks = self.file.positive(&prim, names::STICKINESS)?.unwrap_or(0.0) * kilogram * self.units.metre;
            self.world.bodies[index].shapes.iter_mut().for_each(|shape| shape.sticks = sticks);
        }
        self.share(given);
        Ok(())
    }

    /// What the material that is bound to a prim says. One that only says how it looks says nothing here.
    fn material(&self, prim: &Prim) -> Result<MaterialValues, EngineError> {
        let bound = MaterialBindingAPI::from_prim_unchecked(prim.clone()).bound_material("physics", true).map_err(failed)?;
        let Some(bound) = bound else { return Ok(ASSUMED) };
        let material = self.stage.prim(bound.path().clone()).map_err(failed)?;
        // The row of the table that it names, for what the file does not state itself.
        let row = match self.file.value(&material, names::MATERIAL)? {
            Some(Value::Token(id)) => materials::material(id.as_str()),
            Some(Value::String(id)) => materials::material(id.as_str()),
            _ => None,
        };
        let read = |name: &str| self.file.number(&material, name).map(|value| value.filter(|value| *value >= 0.0));
        let density = read(names::DENSITY)?.filter(|density| *density > 0.0).map(|density| density * self.units.density());
        // The solver has one friction for what slides and what stands still. A second one that differs is not heard.
        let friction = match read(names::FRICTION)? {
            None => read(names::STATIC_FRICTION)?,
            Some(sliding) => {
                self.file.repeats(&material, names::STATIC_FRICTION, &[sliding])?;
                Some(sliding)
            }
        };
        let bounce = read(names::BOUNCE)?;
        let young = self.file.positive(&material, names::YOUNG)?.map(|young| young * self.units.pressure());
        let yields = self.file.positive(&material, names::YIELD_STRENGTH)?.map(|most| most * self.units.pressure());
        let says = row.is_some() || density.or(friction).or(bounce).or(young).is_some();
        Ok(MaterialValues {
            name: says.then(|| material.path().to_string()),
            density: density.or(row.map(|row| row.density)).unwrap_or(ASSUMED.density),
            friction: friction.or(row.map(|row| row.friction)).unwrap_or(ASSUMED.friction),
            spin: read(names::SPIN_FRICTION)?.map(|length| length * self.units.metre),
            roll: read(names::ROLL_FRICTION)?.map(|length| length * self.units.metre),
            bounce: bounce.or(row.map(|row| row.bounce)).unwrap_or(ASSUMED.bounce).min(1.0),
            young: young.or(row.and_then(|row| row.young)),
            poisson: read(names::POISSON)?.or(row.and_then(|row| row.poisson)),
            yields: yields.or(row.and_then(|row| row.yield_strength)),
            damping: read(names::DAMPING)?.or(row.map(|row| row.damping)).unwrap_or(ASSUMED.damping).min(1.0),
        })
    }

    /// Hangs the bodies on each other by their joints. What closes a loop, or can break, becomes a tie.
    fn join(&mut self, written: Vec<Written>) -> Result<(), EngineError> {
        let mut tree: Vec<Option<Link>> = vec![None; self.world.bodies.len() + 1];
        for (index, body) in self.world.bodies.iter().enumerate() {
            if body.kind.is_set() {
                linkage::link(&mut tree, GROUND, index + 1, HELD);
            }
        }
        let node = |body: Option<usize>| body.map_or(GROUND, |body| body + 1);
        let leaders: BTreeSet<&Path> = written.iter().filter_map(|joint| joint.follows.as_ref()).collect();
        // A loop is closed by the joint that loses least by it. One that slides cannot close it, and one that is driven,
        // limited or coupled would lose that.
        let mut order = Vec::new();
        for (index, joint) in written.iter().enumerate() {
            let has_more = joint.limits.is_some()
                || joint.drive.is_some()
                || joint.friction > 0.0
                || joint.follows.is_some()
                || leaders.contains(joint.prim.path());
            let closes = self.file.flag(&joint.prim, names::CLOSES_LOOP, false)?;
            order.push((!matches!(joint.kind, WrittenKind::Slides | WrittenKind::Ways), closes, !has_more, index));
        }
        order.sort_unstable();
        let mut ties = Vec::new();
        for (.., index) in order {
            let joint = &written[index];
            let is_tie = match joint.kind {
                WrittenKind::Distance => true,
                WrittenKind::Slides | WrittenKind::Ways => false,
                _ => joint.breaks.is_some(),
            };
            if is_tie || !linkage::link(&mut tree, node(joint.from), node(joint.to), index) {
                ties.push(index);
            }
        }
        for body in 0..self.world.bodies.len() {
            let Some(link) = tree[body + 1].filter(|link| link.joint != HELD) else { continue };
            let joint = &written[link.joint];
            let side = joint.sides[joint.ours];
            if matches!(joint.kind, WrittenKind::Slides | WrittenKind::Ways) && joint.breaks.is_some() {
                self.warnings.push(Told::new(joint.prim.path(), Unread::OthersBreak));
            }
            if joint.kind == WrittenKind::Ways {
                self.world.joints.extend(joint.chain(link.from.checked_sub(1), body, link.is_reversed, self.world.joints.len()));
                continue;
            }
            let motion = match joint.kind {
                WrittenKind::Turns => Motion::Turn { limits: joint.limits },
                WrittenKind::Slides => Motion::Slide { limits: joint.limits },
                WrittenKind::Ball => Motion::Ball { cone: joint.limits.map(|[_, most]| most) },
                WrittenKind::Holds | WrittenKind::Distance | WrittenKind::Ways => Motion::Hold,
            };
            self.joints.insert(joint.prim.path().clone(), self.world.joints.len());
            let position = self.position(&written, link.joint, 0)?;
            self.world.joints.push(Joint {
                name: joint.prim.path().to_string(),
                carrier: link.from.checked_sub(1),
                body,
                after: None,
                motion,
                at: side.at,
                // Seen from the other side, the same way round is the other way round.
                axis: if link.is_reversed { times(side.axis, -1.0) } else { side.axis },
                position,
                drive: joint.drive,
                friction: joint.friction,
            });
        }
        ties.sort_unstable();
        for index in ties {
            self.tie(&written[index]);
        }
        for joint in &written {
            let Some(leader) = &joint.follows else { continue };
            let path = joint.prim.path();
            let (Some(own), Some(leader)) = (self.joints.get(path).copied(), self.joints.get(leader).copied()) else {
                self.warn(path, Unread::FollowsNothing);
                continue;
            };
            if self.file.flag(&joint.prim, names::BY_LOOP, false)? {
                if !self.is_kept(own) {
                    self.warn(path, Unread::NoLoop);
                }
                continue;
            }
            let unit = |joint: usize| match self.world.joints[joint].motion {
                Motion::Slide { .. } => self.units.metre,
                _ => 1_f64.to_radians(),
            };
            let ratio = self.file.number(&joint.prim, names::RATIO)?.unwrap_or(1.0) * unit(own) / unit(leader);
            self.world.ties.push(Tie {
                name: format!("{path}.follows"),
                hold: Hold::Follow { joint: own, leader, ratio },
                breaks: None,
            });
        }
        self.pass(&written)
    }

    /// Whether something other than the joint itself can hold what it moves: a joint that closes a loop round it, or
    /// something to rest on.
    fn is_kept(&self, joint: usize) -> bool {
        let mut beyond = vec![false; self.world.bodies.len()];
        beyond[self.world.joints[joint].body] = true;
        for _ in 0..self.world.joints.len() {
            for joint in &self.world.joints {
                beyond[joint.body] |= joint.carrier.is_some_and(|carrier| beyond[carrier]);
            }
        }
        let is_beyond = |body: Option<usize>| body.is_some_and(|body| beyond[body]);
        let closes = |tie: &Tie| match tie.hold {
            Hold::Meet { bodies: [one, other], .. }
            | Hold::Hinge { bodies: [one, other], .. }
            | Hold::Weld { bodies: [one, other], .. }
            | Hold::Reach { bodies: [one, other], .. } => is_beyond(one) != is_beyond(other),
            Hold::Follow { .. } => false,
        };
        let rests = |(body, is_beyond): (&Body, &bool)| *is_beyond && !body.shapes.is_empty();
        self.world.ties.iter().any(closes) || self.world.bodies.iter().zip(&beyond).any(rests)
    }

    /// Where a joint is, as the parts stand now.
    fn position(&self, written: &[Written], index: usize, depth: usize) -> Result<f64, EngineError> {
        let joint = &written[index];
        let unit = match joint.kind {
            WrittenKind::Turns => 1_f64.to_radians(),
            WrittenKind::Slides => self.units.metre,
            _ => return Ok(0.0),
        };
        let mut set = self.file.number(&joint.prim, names::POSITION)?.or(self.file.number(&joint.prim, fasten::DRAWN)?).unwrap_or(0.0) * unit;
        if let Some(leader) = joint.follows.as_ref().and_then(|path| written.iter().position(|other| other.prim.path() == path))
            && depth < written.len()
        {
            let from = if written[leader].kind == WrittenKind::Slides { self.units.metre } else { 1_f64.to_radians() };
            let ratio = self.file.number(&joint.prim, names::RATIO)?.unwrap_or(1.0) * unit / from;
            set += ratio * self.position(written, leader, depth + 1)?;
        }
        // A file that gives both sides says by itself how far apart they are.
        let [one, other] = &joint.sides;
        Ok(match joint.kind {
            WrittenKind::Turns if one.has_turn && other.has_turn => {
                let turned = dot(other.axis, cross(one.across, other.across)).atan2(dot(one.across, other.across));
                turned + ((set - turned) / std::f64::consts::TAU).round() * std::f64::consts::TAU
            }
            WrittenKind::Slides if one.has_place && other.has_place => dot(less(other.at, one.at), other.axis),
            _ => set,
        })
    }

    /// A joint that closes a loop, can break or is only a reach.
    fn tie(&mut self, joint: &Written) {
        let path = joint.prim.path();
        let bodies = [joint.from, joint.to];
        let is_fixed = |body: Option<usize>| body.is_none_or(|body| self.world.bodies[body].kind.is_set());
        if bodies.into_iter().all(is_fixed) {
            return;
        }
        let Side { at, axis, .. } = joint.sides[joint.ours];
        let hold = match joint.kind {
            WrittenKind::Turns => Hold::Hinge { bodies, at, axis },
            WrittenKind::Ball => Hold::Meet { bodies, at },
            WrittenKind::Holds => Hold::Weld { bodies, at },
            WrittenKind::Distance => {
                let [least, most] = joint.limits.unwrap_or([0.0, FAR]);
                let points = joint.sides.map(|side| side.at);
                Hold::Reach { bodies, points, least, most: (most < FAR).then_some(most) }
            }
            WrittenKind::Slides | WrittenKind::Ways => {
                self.leave_out(path, Unread::LoopBy);
                return;
            }
        };
        let loses = joint.kind != WrittenKind::Distance && (joint.limits.is_some() || joint.drive.is_some() || joint.friction > 0.0);
        if loses {
            self.warn(path, Unread::LoopIsBare);
        }
        if joint.kind == WrittenKind::Distance && joint.breaks.is_some() {
            self.warn(path, Unread::DistanceBreaks);
        }
        let breaks = joint.breaks.filter(|_| joint.kind != WrittenKind::Distance);
        self.world.ties.push(Tie { name: path.to_string(), hold, breaks });
    }

    /// Lets the two bodies of a joint pass through each other, with what is fast to them, and those of coupled joints too:
    /// the teeth of two gears are inside each other's hulls.
    fn pass(&mut self, written: &[Written]) -> Result<(), EngineError> {
        let mut group: Vec<usize> = (0..self.world.bodies.len()).collect();
        for joint in self.world.joints.iter().filter(|joint| joint.motion == Motion::Hold) {
            let Some(carrier) = joint.carrier else { continue };
            let (from, to) = (group[joint.body], group[carrier]);
            group.iter_mut().filter(|own| **own == from).for_each(|own| *own = to);
        }
        let mut pairs = Vec::new();
        for joint in written {
            if joint.kind != WrittenKind::Distance
                && !self.file.flag(&joint.prim, names::JOINED_COLLIDE, false)?
                && let (Some(from), Some(to)) = (joint.from, joint.to)
            {
                pairs.push([from, to]);
            }
        }
        for tie in &self.world.ties {
            if let Hold::Follow { joint, leader, .. } = tie.hold {
                pairs.push([joint, leader].map(|joint| self.world.joints[joint].body));
            }
        }
        let mut every = Vec::new();
        for [one, other] in pairs {
            let fast = |body: usize| (0..group.len()).filter(|other| group[*other] == group[body]).collect::<Vec<_>>();
            for one in fast(one) {
                every.extend(fast(other).into_iter().map(|other| [one, other]));
            }
        }
        self.part(every);
        Ok(())
    }

    fn part(&mut self, pairs: impl IntoIterator<Item = [usize; 2]>) {
        let mut all: BTreeSet<[usize; 2]> = self.world.apart.iter().copied().collect();
        all.extend(pairs.into_iter().filter(|[one, other]| one != other).map(|[one, other]| [one.min(other), one.max(other)]));
        self.world.apart = all.into_iter().collect();
    }

    /// What the author keeps from touching.
    fn filters(&mut self) -> Result<(), EngineError> {
        let mut pairs = Vec::new();
        let mut groups = Vec::new();
        for prim in &self.prims {
            for target in self.file.targets(prim, names::FILTERED_PAIRS)? {
                pairs.push((self.within(prim.path()), self.within(&target)));
            }
            if prim.type_name().map_err(failed)?.is_some_and(|name| name == names::COLLISION_GROUP) {
                let members: Vec<usize> =
                    self.file.targets(prim, names::GROUP_MEMBERS)?.iter().flat_map(|path| self.within(path)).collect();
                let is_inverted = self.file.flag(prim, names::INVERTED_GROUPS, false)?;
                groups.push((prim.path().clone(), members, self.file.targets(prim, names::FILTERED_GROUPS)?, is_inverted));
            }
        }
        for (_, members, filtered, is_inverted) in &groups {
            for (path, others, ..) in &groups {
                if filtered.contains(path) != *is_inverted {
                    pairs.push((members.clone(), others.clone()));
                }
            }
        }
        for (some, others) in pairs {
            self.part(some.into_iter().flat_map(|one| others.iter().map(move |other| [one, *other])).collect::<Vec<_>>());
        }
        Ok(())
    }

    /// The bodies at a path: all below it, or else the one it is in.
    fn within(&self, path: &Path) -> Vec<usize> {
        let below: Vec<usize> = self.named.iter().filter(|(body, _)| body.has_prefix(path)).map(|(_, body)| *body).collect();
        if below.is_empty() { self.owner(path).into_iter().collect() } else { below }
    }

    /// Puts a floor under a model that would fall.
    fn ground(&mut self) {
        let mut stands: Vec<bool> = self.world.bodies.iter().map(|body| body.kind.is_set()).collect();
        let mut held: Vec<Pair> = self.world.joints.iter().map(|joint| [joint.carrier, Some(joint.body)]).collect();
        held.extend(self.world.ties.iter().filter_map(|tie| tie.hold.bodies()));
        for _ in 0..held.len() {
            for pair in &held {
                let is_held = pair.iter().any(|body| body.is_none_or(|body| stands[body]));
                pair.iter().flatten().for_each(|body| stands[*body] |= is_held);
            }
        }
        let is_plane = |shape: &Shape| matches!(shape.form, Form::Plane);
        let has_ground = self.world.bodies.iter().any(|body| body.shapes.iter().any(is_plane));
        let falls = |soft: &Soft| !soft.held.iter().any(|held| stands[held.body]);
        // What is soft falls, or hangs down to where nobody knows.
        if !has_ground && (stands.contains(&false) || self.world.softs.iter().any(falls)) {
            self.world.floor = floor(&self.world);
        }
    }
}

fn applies(prim: &Prim, schema: &str) -> Result<bool, EngineError> {
    Ok(prim.authored_api_schemas().map_err(failed)?.iter().any(|name| name == schema))
}

/// The height that the lowest of the bodies and soft parts reaches down to.
pub(crate) fn floor(world: &World) -> Option<f64> {
    let deep = |soft: &Soft| {
        let half = match soft.form {
            SoftForm::Solid { .. } => 0.0,
            SoftForm::Sheet { thickness, .. } => thickness / 2.0,
            SoftForm::Wire { radius } => radius,
        };
        soft.points.iter().map(|point| soft.place.apply(*point)[2] - half).reduce(f64::min)
    };
    world.bodies.iter().filter_map(lowest).chain(world.softs.iter().filter_map(deep)).reduce(f64::min)
}

/// How deep a body reaches.
fn lowest(body: &Body) -> Option<f64> {
    let of = |shape: &Shape| -> f64 {
        let place = body.place.after(&shape.place);
        // How far down each of the shape's own axes points.
        let down = [0, 1, 2].map(|axis| place.turned(along(axis))[2]);
        let deep = match &shape.form {
            Form::Box(half) => (0..3).map(|i| (down[i] * half[i]).abs()).sum(),
            Form::Ellipsoid(radii) => length(std::array::from_fn(|i| down[i] * radii[i])),
            Form::Cylinder(radius, half) => radius * down[0].hypot(down[1]) + half * down[2].abs(),
            Form::Capsule(radius, half) => radius + half * down[2].abs(),
            Form::Plane => 0.0,
            Form::Mesh(surface) => {
                return surface.points.iter().map(|point| place.apply(*point)[2]).fold(f64::INFINITY, f64::min);
            }
        };
        place.at[2] - deep
    };
    body.shapes.iter().map(of).reduce(f64::min).filter(|height| height.is_finite())
}

/// A shape of density one.
fn solid(form: &Form) -> Option<Mass> {
    use std::f64::consts::PI;
    Some(match *form {
        Form::Box([x, y, z]) => Mass::round(8.0 * x * y * z, [x * x / 3.0, y * y / 3.0, z * z / 3.0]),
        Form::Ellipsoid([x, y, z]) => Mass::round(4.0 / 3.0 * PI * x * y * z, [x * x / 5.0, y * y / 5.0, z * z / 5.0]),
        Form::Cylinder(r, h) => Mass::round(2.0 * PI * r * r * h, [r * r / 4.0, r * r / 4.0, h * h / 3.0]),
        Form::Capsule(r, h) => {
            let bar = 2.0 * PI * r * r * h;
            let caps = 4.0 / 3.0 * PI * r * r * r;
            let across = (bar * r * r / 4.0 + caps * r * r / 5.0) / (bar + caps);
            let along = (bar * h * h / 3.0 + caps * (h * h + 0.75 * h * r + r * r / 5.0)) / (bar + caps);
            Mass::round(bar + caps, [across, across, along])
        }
        Form::Plane => return None,
        Form::Mesh(ref surface) => return Mass::solid(surface),
    })
    .filter(|solid| solid.kilograms.is_normal())
}

/// The meshes of the parts in metres, each once however often it is placed.
#[derive(Default)]
struct Surfaces(HashMap<(*const Mesh, [u64; 3]), Option<(Arc<Surface>, Mass)>>);

impl Surfaces {
    /// A part as a body has it, and the same as a solid of density one. `None` when there is nothing in it.
    fn shape(&mut self, part: &TrialPart, body: &Pose, material: MaterialValues) -> Option<(Shape, Mass)> {
        let (place, size) = Pose::of(&part.place);
        let mut straight = Matrix::scale(size);
        let origin = place.at;
        // A turn and a size say all, unless the part is sheared.
        let is_plain = (0..3).all(|axis| {
            let there = times(part.place.apply(along(axis)), MILLIMETRE);
            let ours = add(place.turned(times(along(axis), size[axis] * MILLIMETRE)), origin);
            length(less(there, ours)) <= 1e-6 * size[axis].abs() * MILLIMETRE
        });
        let made = if is_plain {
            let key = (Arc::as_ptr(&part.mesh), size.map(f64::to_bits));
            self.0.entry(key).or_insert_with(|| surface(&part.mesh, &straight)).clone()
        } else {
            let back = place.inverse();
            for axis in 0..3 {
                let own = back.turned(less(times(part.place.apply(along(axis)), MILLIMETRE), origin));
                for (row, cell) in own.into_iter().enumerate() {
                    straight.0[row][axis] = cell / MILLIMETRE;
                }
            }
            surface(&part.mesh, &straight)
        };
        let (surface, solid) = made?;
        let place = body.inverse().after(&place);
        let shape = Shape { name: part.name.to_string(), form: Form::Mesh(surface), place, material, sticks: 0.0, is_filled: false, pieces: Vec::new() };
        Some((shape, solid.placed(&place)))
    }
}

fn surface(mesh: &Mesh, by: &Matrix) -> Option<(Arc<Surface>, Mass)> {
    let points: Vec<Vector> = mesh.verts.iter().map(|point| times(by.apply(*point), MILLIMETRE)).collect();
    let is_mirrored = by.determinant() < 0.0;
    let triangles = mesh.tris.iter().map(|[a, b, c]| if is_mirrored { [*a, *c, *b] } else { [*a, *b, *c] }).collect();
    let surface = Surface { points, triangles };
    let solid = Mass::solid(&surface)?;
    Some((Arc::new(surface), solid))
}
