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

/// Degrees for a joint that turns, the assembly's unit of length for one that slides.
pub(super) const POSITION: &str = "tau:joint:position";
const FOLLOWS: &str = "tau:joint:follows";
/// How far this joint goes for each step of the one it follows.
const RATIO: &str = "tau:joint:ratio";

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

/// Every joint of the stage, and what is wrong with the others.
pub(super) fn list(stage: &Stage) -> Result<(Vec<Joint>, Vec<String>), EngineError> {
    let (mut joints, mut problems) = (Vec::<Joint>::new(), Vec::new());
    let mut places = XformCache::default();
    for prim in stage.prim("/").map_err(failed)?.filtered_descendants(PrimPredicate::DEFAULT).map_err(failed)? {
        let prim = prim.map_err(failed)?;
        let kind = match prim.type_name().map_err(failed)?.as_ref().map(|name| name.as_str()) {
            Some("PhysicsRevoluteJoint") => Kind::Turns,
            Some("PhysicsPrismaticJoint") => Kind::Slides,
            Some("PhysicsFixedJoint") => Kind::Holds,
            Some("PhysicsSphericalJoint" | "PhysicsDistanceJoint" | "PhysicsJoint") => {
                problems.push(format!("{}: only revolute, prismatic and fixed joints move parts here", prim.path()));
                continue;
            }
            _ => continue,
        };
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
        let mut sides = Vec::new();
        for (index, side) in [carrier.as_ref(), Some(&body)].into_iter().enumerate() {
            let world = match side {
                Some(side) => {
                    let side = stage.prim(side.clone()).map_err(failed)?;
                    if !side.is_valid().map_err(failed)? {
                        break;
                    }
                    places.local_to_world_transform(&side).map_err(failed)?
                }
                None => Mat4d::IDENTITY,
            };
            let point = prim.attribute(format!("physics:localPos{index}")).get::<Value>().map_err(failed)?;
            let turn = prim.attribute(format!("physics:localRot{index}")).get::<Value>().map_err(failed)?;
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
        let [(at0, frame0, given0), (at1, frame1, given1)] = sides[..] else {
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
        let ratio = number(&prim, RATIO)?.unwrap_or(1.0);
        Ok(own + ratio * self.position(leader, stage, depth + 1)?)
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
        let carried = match (&joint.carrier, joint.body.parent()) {
            (Some(carrier), _) => self.moved(carrier, depth + 1),
            (None, Some(parent)) => self.moved(&parent, depth + 1),
            (None, None) => Mat4d::IDENTITY,
        };
        own * carried
    }
}

/// Put every part where its joint is set to. Returns what is wrong with the joints.
pub(super) fn pose(stage: &Stage) -> Result<Vec<String>, EngineError> {
    let (joints, mut problems) = list(stage)?;
    let mut chain = Chain { joints: &joints, positions: BTreeMap::new(), looped: false };
    for joint in &joints {
        let position = chain.position(joint, stage, 0)?;
        if let Some((lower, upper)) = joint.limits.filter(|(lower, upper)| position < lower - 1e-6 || position > upper + 1e-6) {
            problems.push(format!("{}: it is at {position}, outside its limits of {lower} to {upper}", joint.path));
        }
        chain.positions.insert(&joint.path, position);
    }
    if chain.positions.values().all(|position| *position == 0.0) {
        return Ok(problems);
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
    Ok(problems)
}

/// Give both sides of each joint their place, which programs that simulate need. An author gives one.
/// Call it before [`pose`].
pub(super) fn complete(stage: &Stage) -> Result<(), EngineError> {
    let mut places = XformCache::default();
    for joint in list(stage)?.0 {
        let prim = stage.prim(joint.path.clone()).map_err(failed)?;
        for (index, side) in [joint.carrier.as_ref(), Some(&joint.body)].into_iter().enumerate() {
            if joint.given[index] {
                continue;
            }
            let world = match side {
                Some(side) => {
                    places.local_to_world_transform(&stage.prim(side.clone()).map_err(failed)?).map_err(failed)?
                }
                None => Mat4d::IDENTITY,
            };
            let Some(back) = world.inverse() else { continue };
            let point: Vec3f = back.transform_affine(joint.pivot).to_f32();
            let turn: Quatf = (Mat4d::from_quat(joint.frame) * back).remove_scale_shear().extract_rotation_quat().to_f32();
            for (name, kind, value) in
                [("localPos", "point3f", Value::Vec3f(point)), ("localRot", "quatf", Value::Quatf(turn))]
            {
                prim.create_attribute(format!("physics:{name}{index}"), kind)
                    .and_then(|attribute| attribute.set(value))
                    .map_err(failed)?;
            }
        }
    }
    Ok(())
}
