//! Parts that turn or slide against each other.
//!
//! A joint is one of USD's own physics joints between two bodies. `body0` carries `body1`, so a
//! chain of joints moves everything beyond the one that is changed. Where the parts are written is
//! position 0. Another position is written into the stage as the place of the moved part, so that
//! the viewer, the measurements and an export all show the same pose.
//!
//! Two attributes of ours go beyond USD: the position, and a joint that follows another one, as
//! the second of two gears does.

use std::collections::BTreeMap;

use openusd::gf::{Mat4d, Quatd, Quatf, Rotation, Vec3d, Vec3f};
use openusd::sdf::Path;
use openusd::usd::{Prim, PrimPredicate, Stage};
use openusd::vt::Value;
use openusd_schemas::geom::XformCache;

use super::failed;
use crate::engine::EngineError;
use crate::protocol::units::ModelUnit;

/// Degrees for a joint that turns, the assembly's unit of length for one that slides.
pub(super) use crate::world::names::POSITION;
use crate::world::names::{BALL, CLOSES_LOOP, DISTANCE, FOLLOWS, HOLDS, OTHER_JOINT, RATIO, SLIDES, TURNS};

#[derive(Clone, Copy, PartialEq)]
enum Kind {
    Turns,
    Slides,
    Holds,
}

pub(super) struct Joint {
    pub path: Path,
    kind: Kind,
    carrier: Option<Path>,
    body: Path,
    /// A point the joint goes through and the way its axis points, where the parts are written.
    pivot: Vec3d,
    axis: Vec3d,
    /// How the joint's frame is turned.
    frame: Quatd,
    /// The sides whose place the author gave.
    given: [bool; 2],
    limits: Option<(f64, f64)>,
    follows: Option<Path>,
    /// How far it goes for each step of the joint it follows.
    ratio: f64,
}

impl Joint {
    /// What a slider for the position runs over. `None` when it is not the person's to set.
    pub fn range(&self) -> Option<(f64, f64)> {
        if self.follows.is_some() {
            return None;
        }
        match self.kind {
            Kind::Turns => Some(self.limits.unwrap_or((-180.0, 180.0))),
            Kind::Slides => self.limits,
            Kind::Holds => None,
        }
    }

    /// What its position counts: degrees, or the length that the assembly is written in, if it is one with a name.
    pub fn unit(&self, stage: &Stage) -> Option<ModelUnit> {
        if self.kind == Kind::Turns {
            return Some(ModelUnit::Degree);
        }
        let metres = openusd_schemas::geom::stage_meters_per_unit(stage).ok()?;
        let lengths = [(1e-6, ModelUnit::Micrometre), (1e-3, ModelUnit::Millimetre), (1e-2, ModelUnit::Centimetre), (1.0, ModelUnit::Metre), (0.0254, ModelUnit::Inch), (0.3048, ModelUnit::Foot)];
        lengths.into_iter().find(|(size, _)| (metres / size - 1.0).abs() < 1e-6).map(|(_, unit)| unit)
    }

    /// Whole degrees are as fine as a finger can set.
    pub fn step(&self) -> Option<f64> {
        (self.kind == Kind::Turns).then_some(1.0)
    }
}

fn number(prim: &Prim, name: &str) -> Result<Option<f64>, EngineError> {
    Ok(match prim.attribute(name).get::<Value>().map_err(failed)? {
        Some(Value::Float(value)) => Some(f64::from(value)),
        Some(Value::Double(value)) => Some(value),
        Some(Value::Int(value)) => Some(f64::from(value)),
        _ => None,
    }
    // USD writes “no limit” as infinity.
    .filter(|value| value.is_finite()))
}

pub(super) fn position(prim: &Prim) -> Result<f64, EngineError> {
    Ok(number(prim, POSITION)?.unwrap_or(0.0))
}

fn target(prim: &Prim, name: &str) -> Result<Option<Path>, EngineError> {
    Ok(prim.relationship(name).targets().map_err(failed)?.into_iter().next())
}

/// Where a side of a joint is, how it is turned, and whether the file says where it is.
type End = (Vec3d, Mat4d, bool);

/// Both sides of a joint, or `None` when it names a part that is not there. A side without a part is on the ground.
fn ends(
    stage: &Stage,
    places: &mut XformCache,
    joint: &Prim,
    parts: [Option<&Path>; 2],
) -> Result<Option<[End; 2]>, EngineError> {
    let mut sides = Vec::new();
    for (index, side) in parts.into_iter().enumerate() {
        let world = match side {
            Some(side) => {
                let side = stage.prim(side.clone()).map_err(failed)?;
                if !side.is_valid().map_err(failed)? {
                    return Ok(None);
                }
                places.local_to_world_transform(&side).map_err(failed)?
            }
            None => Mat4d::IDENTITY,
        };
        let point = joint.attribute(format!("physics:localPos{index}")).get::<Value>().map_err(failed)?;
        let turn = joint.attribute(format!("physics:localRot{index}")).get::<Value>().map_err(failed)?;
        let point = match point {
            Some(Value::Vec3f(point)) => Some(Vec3d::from(point)),
            Some(Value::Vec3d(point)) => Some(point),
            _ => None,
        };
        let turn = match turn {
            Some(Value::Quatf(turn)) => Quatd::from(turn),
            Some(Value::Quatd(turn)) => turn,
            _ => Quatd::new(1.0, Vec3d::from([0.0; 3])),
        };
        let frame = Mat4d::from_quat(turn.normalize()) * world;
        sides.push((world.transform_affine(point.unwrap_or(Vec3d::from([0.0; 3]))), frame, point.is_some()));
    }
    Ok(sides.try_into().ok())
}

/// Every joint of the stage, and what is wrong with the others.
pub(super) fn list(stage: &Stage) -> Result<(Vec<Joint>, Vec<String>), EngineError> {
    let (mut joints, mut problems) = (Vec::<Joint>::new(), Vec::new());
    let mut places = XformCache::default();
    for prim in stage.prim("/").map_err(failed)?.filtered_descendants(PrimPredicate::DEFAULT).map_err(failed)? {
        let prim = prim.map_err(failed)?;
        let kind = match prim.type_name().map_err(failed)?.as_ref().map(|name| name.as_str()) {
            Some(TURNS) => Kind::Turns,
            Some(SLIDES) => Kind::Slides,
            Some(HOLDS) => Kind::Holds,
            // These have no position to set. They hold once the model is tried (`world`).
            Some(BALL | DISTANCE) => continue,
            Some(OTHER_JOINT) => {
                problems.push(format!("{}: only joints of a kind move parts here, such as revolute ones", prim.path()));
                continue;
            }
            _ => continue,
        };
        // The joint that closes a loop follows from the others, which only a solver works out.
        if matches!(prim.attribute(CLOSES_LOOP).get::<Value>().map_err(failed)?, Some(Value::Bool(true))) {
            continue;
        }
        let path = prim.path().clone();
        let mut wrong = |problem: &str| problems.push(format!("{path}: {problem}"));
        let carrier = target(&prim, "physics:body0")?;
        let Some(body) = target(&prim, "physics:body1")? else {
            wrong("physics:body1 has to name the part that moves");
            continue;
        };
        if joints.iter().any(|joint| joint.body == body) {
            wrong(&format!("{body} is moved by another joint already"));
            continue;
        }
        let found = ends(stage, &mut places, &prim, [carrier.as_ref(), Some(&body)])?;
        let Some([(at0, frame0, given0), (at1, frame1, given1)]) = found else {
            wrong("it names a part that is not there");
            continue;
        };
        if given0 && given1 {
            let apart = (at0 - at1).length();
            let millimetres = openusd_schemas::geom::stage_meters_per_unit(stage).map_err(failed)? * 1_000.0;
            if apart * millimetres > 0.05 {
                wrong(&format!(
                    "its two sides are {:.2} mm apart; leave out physics:localPos0, or make both the same place",
                    apart * millimetres
                ));
            }
        }
        // The part's own side unless only the carrier's is given.
        let (pivot, frame) = if given0 && !given1 { (at0, frame0) } else { (at1, frame1) };
        let axis = match prim.attribute("physics:axis").get::<Value>().map_err(failed)? {
            Some(Value::Token(axis)) if axis == "Y" => [0.0, 1.0, 0.0],
            Some(Value::Token(axis)) if axis == "Z" => [0.0, 0.0, 1.0],
            _ => [1.0, 0.0, 0.0],
        };
        let limits = number(&prim, "physics:lowerLimit")?.zip(number(&prim, "physics:upperLimit")?);
        let follows = target(&prim, FOLLOWS)?;
        let ratio = number(&prim, RATIO)?.unwrap_or(1.0);
        if limits.is_none() && kind == Kind::Slides && follows.is_none() {
            wrong("a joint that slides needs physics:lowerLimit and physics:upperLimit");
        }
        joints.push(Joint {
            path,
            kind,
            carrier,
            body,
            pivot,
            axis: frame.transform_dir(Vec3d::from(axis)).normalize(),
            frame: frame.remove_scale_shear().extract_rotation_quat(),
            given: [given0, given1],
            limits: limits.filter(|(lower, upper)| lower < upper),
            follows,
            ratio,
        });
    }
    Ok((joints, problems))
}

/// The joints by the part each of them moves, while the way from one to the next is followed.
struct Chain<'a> {
    joints: &'a [Joint],
    positions: BTreeMap<&'a Path, f64>,
    looped: bool,
}

impl Chain<'_> {
    /// How far a joint is from where it is written, with what it follows.
    fn position(&mut self, joint: &Joint, stage: &Stage, depth: usize) -> Result<f64, EngineError> {
        if let Some(known) = self.positions.get(&joint.path) {
            return Ok(*known);
        }
        let prim = stage.prim(joint.path.clone()).map_err(failed)?;
        let own = position(&prim)?;
        let Some(leader) = &joint.follows else { return Ok(own) };
        if depth > self.joints.len() {
            self.looped = true;
            return Ok(own);
        }
        let Some(leader) = self.joints.iter().find(|other| other.path == *leader) else { return Ok(own) };
        Ok(own + joint.ratio * self.position(leader, stage, depth + 1)?)
    }

    /// The move that takes a prim from where it is written to where the joints put it.
    fn moved(&mut self, path: &Path, depth: usize) -> Mat4d {
        let mut at = Some(path.clone());
        let joint = loop {
            let Some(here) = at else { return Mat4d::IDENTITY };
            if let Some(joint) = self.joints.iter().find(|joint| joint.body == here) {
                break joint;
            }
            at = here.parent();
        };
        if depth > self.joints.len() {
            self.looped = true;
            return Mat4d::IDENTITY;
        }
        let position = self.positions.get(&joint.path).copied().unwrap_or(0.0);
        let own = match joint.kind {
            Kind::Turns => {
                let turn = Mat4d::from_quat(Rotation::new(joint.axis, position).quat());
                Mat4d::translation(joint.pivot * -1.0) * turn * Mat4d::translation(joint.pivot)
            }
            Kind::Slides => Mat4d::translation(joint.axis * position),
            Kind::Holds => Mat4d::IDENTITY,
        };
        own * self.carried(joint, depth + 1)
    }

    /// The move that whatever carries a joint has made.
    fn carried(&mut self, joint: &Joint, depth: usize) -> Mat4d {
        match (&joint.carrier, joint.body.parent()) {
            (Some(carrier), _) => self.moved(carrier, depth),
            (None, Some(parent)) => self.moved(&parent, depth),
            (None, None) => Mat4d::IDENTITY,
        }
    }

    /// The joint that carries another one.
    fn below(&self, joint: &Joint) -> Option<&Joint> {
        joint.carrier.as_ref()?.ancestors().find_map(|here| self.joints.iter().find(|joint| joint.body == here))
    }

    /// The joint that a hand works when it takes hold of what `joint` moves, the joint whose position that
    /// sets, and how far the first goes for each step of the second. A circle of joints has none.
    fn worked(&self, joint: &Joint) -> Option<(&Joint, &Joint, f64)> {
        // Held fast to something: that is what moves.
        let mut hand = self.joints.iter().find(|other| other.path == joint.path)?;
        for _ in 0..self.joints.len() {
            if hand.kind == Kind::Holds {
                hand = self.below(hand)?;
            }
        }
        let (mut leader, mut ratio) = (hand, 1.0);
        for _ in 0..self.joints.len() {
            if let Some(path) = &leader.follows {
                ratio *= leader.ratio;
                leader = self.joints.iter().find(|other| other.path == *path)?;
            }
        }
        // What rides on its own leader swings with it, so the hand works the leader itself.
        let mut under = Some(hand);
        for _ in 0..self.joints.len() {
            under = under.and_then(|joint| self.below(joint));
            if under.is_some_and(|joint| joint.path == leader.path) {
                return Some((leader, leader, 1.0));
            }
        }
        (hand.kind != Kind::Holds && ratio != 0.0).then_some((hand, leader, ratio))
    }

    /// What a hand can take hold of, as the joints are now.
    fn grips(&mut self) -> Vec<Grip> {
        let joints = self.joints;
        let mut grips = Vec::new();
        for joint in joints {
            let Some((hand, leader, ratio)) = self.worked(joint) else { continue };
            let Some((min, max)) = leader.range() else { continue };
            let (hand, control) = (hand.path.clone(), leader.path.clone());
            let Some(hand) = joints.iter().find(|joint| joint.path == hand) else { continue };
            let carried = self.carried(hand, 0);
            grips.push(Grip {
                body: joint.body.clone(),
                position: self.positions.get(&control).copied().unwrap_or(0.0),
                control,
                min,
                max,
                turns: hand.kind == Kind::Turns,
                ratio,
                pivot: carried.transform_affine(hand.pivot),
                axis: carried.transform_dir(hand.axis).normalize(),
            });
        }
        grips
    }
}

/// What a hand can take hold of to work a joint, on the stage as it is posed.
pub(super) struct Grip {
    /// The part it moves, with everything in it.
    pub body: Path,
    /// The joint whose position is to be set.
    pub control: Path,
    pub position: f64,
    pub min: f64,
    pub max: f64,
    pub turns: bool,
    /// How far the part goes for each step of the position.
    pub ratio: f64,
    pub pivot: Vec3d,
    pub axis: Vec3d,
}

/// Put every part where its joint is set to. Returns what a hand can work, and what is wrong with the joints.
pub(super) fn pose(stage: &Stage) -> Result<(Vec<Grip>, Vec<String>), EngineError> {
    let (joints, mut problems) = list(stage)?;
    let mut chain = Chain { joints: &joints, positions: BTreeMap::new(), looped: false };
    for joint in &joints {
        let position = chain.position(joint, stage, 0)?;
        if let Some((lower, upper)) = joint.limits.filter(|(lower, upper)| position < lower - 1e-6 || position > upper + 1e-6) {
            problems.push(format!("{}: it is at {position}, outside its limits of {lower} to {upper}", joint.path));
        }
        chain.positions.insert(&joint.path, position);
    }
    let grips = chain.grips();
    if chain.positions.values().all(|position| *position == 0.0) {
        return Ok((grips, problems));
    }
    let mut places = XformCache::default();
    let mut moves = Vec::new();
    for joint in &joints {
        let prim = stage.prim(joint.body.clone()).map_err(failed)?;
        let parent = joint.body.parent().map_or(Mat4d::IDENTITY, |parent| chain.moved(&parent, 0));
        let own = chain.moved(&joint.body, 0);
        if own.is_close(parent, 1e-12) {
            continue;
        }
        let around = places.parent_to_world_transform(&prim).map_err(failed)? * parent;
        let Some(back) = around.inverse() else { continue };
        moves.push((prim.clone(), places.local_to_world_transform(&prim).map_err(failed)? * own * back));
    }
    if chain.looped {
        problems.push("The joints go round in a circle, which nothing here can solve; leave one of them out".to_owned());
    }
    // Written only now, because every place above is worked out from where the parts were.
    for (prim, place) in moves {
        let written = prim
            .create_attribute("xformOp:transform:joint", "matrix4d")
            .and_then(|attribute| attribute.set(Value::Matrix4d(place)))
            .and_then(|_| prim.create_attribute("xformOpOrder", "token[]"))
            .and_then(|order| order.set(Value::token_vec(["xformOp:transform:joint"])));
        if let Err(error) = written {
            problems.push(format!("{}: it cannot be moved: {error}", prim.path()));
        }
    }
    Ok((grips, problems))
}

/// Give both sides of each joint their place, which programs that simulate need. An author gives one.
/// Call it before [`pose`].
pub(super) fn complete(stage: &Stage) -> Result<(), EngineError> {
    let mut places = XformCache::default();
    let posed = list(stage)?.0;
    for joint in &posed {
        let prim = stage.prim(joint.path.clone()).map_err(failed)?;
        fill(stage, &mut places, &prim, [joint.carrier.as_ref(), Some(&joint.body)], joint.pivot, joint.frame, joint.given)?;
    }
    // Those that have no position to set, that close a loop or that name the moving part first.
    let every = stage.prim("/").map_err(failed)?.filtered_descendants(PrimPredicate::DEFAULT).map_err(failed)?;
    for prim in every.collect::<Result<Vec<_>, _>>().map_err(failed)? {
        let kind = prim.type_name().map_err(failed)?;
        let is_joint = kind.is_some_and(|name| matches!(name.as_str(), BALL | HOLDS | SLIDES | TURNS));
        if !is_joint || posed.iter().any(|joint| joint.path == *prim.path()) {
            continue;
        }
        let parts = [target(&prim, "physics:body0")?, target(&prim, "physics:body1")?];
        let parts = parts.each_ref().map(Option::as_ref);
        let Some([first, second]) = ends(stage, &mut places, &prim, parts)? else { continue };
        let given = [first.2, second.2];
        let (pivot, frame, _) = if parts[1].is_none() || given == [true, false] { first } else { second };
        fill(stage, &mut places, &prim, parts, pivot, frame.remove_scale_shear().extract_rotation_quat(), given)?;
    }
    Ok(())
}

/// Write the sides of a joint that the file leaves out.
fn fill(
    stage: &Stage,
    places: &mut XformCache,
    joint: &Prim,
    parts: [Option<&Path>; 2],
    pivot: Vec3d,
    frame: Quatd,
    given: [bool; 2],
) -> Result<(), EngineError> {
    for (index, side) in parts.into_iter().enumerate() {
        if given[index] {
            continue;
        }
        let world = match side {
            Some(side) => places.local_to_world_transform(&stage.prim(side.clone()).map_err(failed)?).map_err(failed)?,
            None => Mat4d::IDENTITY,
        };
        let Some(back) = world.inverse() else { continue };
        let point: Vec3f = back.transform_affine(pivot).to_f32();
        let turn: Quatf = (Mat4d::from_quat(frame) * back).remove_scale_shear().extract_rotation_quat().to_f32();
        for (name, kind, value) in [("localPos", "point3f", Value::Vec3f(point)), ("localRot", "quatf", Value::Quatf(turn))] {
            joint
                .create_attribute(format!("physics:{name}{index}"), kind)
                .and_then(|attribute| attribute.set(value))
                .map_err(failed)?;
        }
    }
    Ok(())
}
