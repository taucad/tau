//! How a part with moving pieces is fastened to what is around it.
//!
//! The part has everything that is its own: each piece is a rigid body, the joints between them are USD's, and a place where
//! something meets it is a frame (`tau:mate:kind`) on the piece that it belongs to. The assembly says only what is fast to what,
//! with USD's own fixed joint:
//!
//! ```usda
//! def PhysicsFixedJoint "Hinge_on_post"
//! {
//!     rel physics:body0 = </Gate/Post/Hinge_place>
//!     rel physics:body1 = </Gate/Hinge/Fixed_leaf/Seat>
//! }
//! ```
//!
//! - **A joint that names a frame means the body that the frame is on.** That is how USD reads it too.
//! - **A part without a place of its own stands where it is fastened**: its frame comes to lie in the other one, both the same
//!   way round. Z of a frame points out of what carries it, and into what comes onto it.
//! - **A part that is fastened on two sides is folded to fit both**: a hinge round the corner of a box stands at 90° then. Its own
//!   joint still counts from where the part is drawn in its datasheet.
//! - **A part that is fastened nowhere moves as one with what it is in**, as a part without joints does. That is meant for parts
//!   that say where something meets them, with a frame on a piece. In one without, the joints hold as they are written, and so do
//!   they in an assembly of its own that says what stands still, with a body that is not said to move.
//! - **Where two or more pieces have a seat, the part joins two things**, as a hinge does. Then each of these pieces is to be held,
//!   and one that is not is told. A motor has one seat, and its shaft may turn with nothing on it.
//!
//! Nothing here decides when a part moves as one or what is told of its pieces: that is `protocol/part_pieces.rs`, which is proved. Where
//! a part lands and how far it is folded is worked out here, and then looked at anew from where its seats have come to lie (`bend`).

use std::collections::{BTreeMap, BTreeSet};

use openusd::gf::{Mat4d, Quatd, Vec3d};
use openusd::sdf::Path;
use openusd::usd::{Prim, PrimPredicate, Stage};
use openusd::vt::Value;
use openusd_schemas::geom::XformCache;

use super::{failed, joints as posing};
use super::mapper::SOURCE;
use crate::engine::EngineError;
use crate::protocol::{part_is_open, part_is_whole};
use crate::world::names::{BALL, COLLISION, DISTANCE, HOLDS, LOWER_LIMIT, OTHER_JOINT, RIGID_BODY, SIDES, SLIDES, TURNS, UPPER_LIMIT};

/// What makes a prim a frame, and says of what kind.
const FRAME: &str = "tau:mate:kind";
const ORDER: &str = "xformOpOrder";
/// Where a part is put that has no place of its own.
const LANDED: &str = "xformOp:transform:fastened";

/// How far a part's own joint had gone once the part was fastened on all sides. Written here, and never in a file. A fixed joint
/// has it once it is known how the part lies there.
pub(crate) const DRAWN: &str = "tau:joint:drawn";

/// A joint as it is written, whatever its kind.
pub(crate) fn is_joint(prim: &Prim) -> Result<bool, EngineError> {
    let kind = prim.type_name().map_err(failed)?;
    Ok(kind.is_some_and(|name| matches!(name.as_str(), BALL | DISTANCE | HOLDS | OTHER_JOINT | SLIDES | TURNS)))
}

pub(crate) fn is_frame(prim: &Prim) -> Result<bool, EngineError> {
    Ok(prim.attribute(FRAME).get::<Value>().map_err(failed)?.is_some())
}

/// The body that a joint means by a path: what carries the frame that it names, and otherwise the prim itself.
pub(crate) fn body(stage: &Stage, path: &Path) -> Result<Path, EngineError> {
    if !is_frame(&stage.prim(path.clone()).map_err(failed)?)? {
        return Ok(path.clone());
    }
    let Some(parent) = path.parent().filter(|parent| parent.parent().is_some()) else { return Ok(path.clone()) };
    let mut at = Some(parent.clone());
    while let Some(here) = at.filter(|here| here.parent().is_some()) {
        let prim = stage.prim(here.clone()).map_err(failed)?;
        let schemas = prim.authored_api_schemas().map_err(failed)?;
        if schemas.iter().any(|name| name == RIGID_BODY || name == COLLISION) || prim.attribute(SOURCE).get::<Value>().map_err(failed)?.is_some() {
            return Ok(here);
        }
        // What a part is made of is not looked for outside it.
        if is_brought(&prim)? {
            return Ok(here);
        }
        at = here.parent();
    }
    Ok(parent)
}

/// Whether a file brings in another one here, as every part is.
fn is_brought(prim: &Prim) -> Result<bool, EngineError> {
    let sites = prim.prim_stack().map_err(failed)?;
    Ok(sites.iter().any(|site| {
        let layer = site.layer.borrow();
        let found = layer.data().try_field(&site.path, "references").ok().flatten();
        matches!(found.as_deref(), Some(Value::ReferenceListOp(op)) if op.iter().any(|one| !one.asset_path.is_empty()))
    }))
}

/// The part that a prim is a piece of: the nearest thing around it that another file brings in.
pub(crate) fn part(stage: &Stage, path: &Path) -> Result<Option<Path>, EngineError> {
    let mut at = path.parent();
    while let Some(here) = at.filter(|here| here.parent().is_some()) {
        if is_brought(&stage.prim(here.clone()).map_err(failed)?)? {
            return Ok(Some(here));
        }
        at = here.parent();
    }
    Ok(None)
}

pub(crate) fn targets(prim: &Prim) -> Result<[Option<Path>; 2], EngineError> {
    let [one, other] = SIDES.map(|side| prim.relationship(side.body).targets().map(|all| all.into_iter().next()).map_err(failed));
    Ok([one?, other?])
}

/// What there is of parts with joints in them.
#[derive(Default)]
pub(crate) struct Moving {
    /// Those that something is fastened to, or that something fastens.
    pub fastened: BTreeSet<Path>,
    /// Those that have frames on their pieces, of which none stands still by itself, and that are fastened nowhere, so that each
    /// moves as one with what it is in.
    pub whole: BTreeSet<Path>,
    /// Those whose pieces are the bodies, so that what is said of the part as a body means none.
    pub pieces: BTreeSet<Path>,
    /// Pieces that carry a shaft, as what a motor turns does.
    pub drives: BTreeSet<Path>,
    /// Pieces that have a seat and that nothing holds, each with its part, where the part has seats on several.
    pub open: Vec<(Path, Path)>,
}

impl Moving {
    /// Whether a prim is inside a part that moves as one.
    pub fn is_whole(&self, path: &Path) -> bool {
        !self.whole.is_empty() && path.parent().is_some_and(|around| around.ancestors().any(|path| self.whole.contains(&path)))
    }
}

pub(crate) fn moving(stage: &Stage) -> Result<Moving, EngineError> {
    let mut all = Moving::default();
    let (mut joints, mut frames) = (Vec::new(), Vec::new());
    for prim in stage.prim("/").map_err(failed)?.filtered_descendants(PrimPredicate::DEFAULT).map_err(failed)? {
        let prim = prim.map_err(failed)?;
        if is_joint(&prim)? {
            joints.push((prim.path().clone(), targets(&prim)?));
        } else if let Some(Value::Token(kind)) = prim.attribute(FRAME).get::<Value>().map_err(failed)? {
            frames.push((prim.path().clone(), kind));
        }
    }
    // The joints of each part, and what they hold.
    let mut parts = BTreeMap::<Path, BTreeSet<Path>>::new();
    for (joint, sides) in &joints {
        let Some(part) = part(stage, joint)? else { continue };
        let pieces = parts.entry(part).or_default();
        for side in sides.iter().flatten() {
            pieces.insert(body(stage, side)?);
        }
    }
    let mut held = BTreeSet::new();
    for (joint, sides) in &joints {
        for side in sides.iter().flatten() {
            let named = body(stage, side)?;
            let around: Vec<&Path> = parts.keys().filter(|part| side.has_prefix(part) && !joint.has_prefix(part)).collect();
            if !around.is_empty() {
                all.fastened.extend(around.into_iter().cloned());
                held.insert(named);
            }
        }
    }
    let mut seated = Vec::<(Path, Path)>::new();
    for (frame, kind) in frames {
        let Some(part) = part(stage, &frame)?.filter(|part| parts.contains_key(part)) else { continue };
        let piece = body(stage, &frame)?;
        // The part itself is no piece of it, and one that is all there is has nothing around it.
        if piece == part {
            continue;
        }
        if kind == "shaft" {
            all.drives.insert(piece.clone());
        }
        // What is not said to move stands still.
        let mut stands_still = false;
        for piece in parts.get(&part).into_iter().flatten() {
            let schemas = stage.prim(piece.clone()).map_err(failed)?.authored_api_schemas().map_err(failed)?;
            stands_still |= !schemas.iter().any(|name| name == RIGID_BODY);
        }
        let is_alone = part.parent().is_none_or(|around| around.parent().is_none());
        if part_is_whole(all.fastened.contains(&part), is_alone, true, stands_still) {
            all.whole.insert(part.clone());
        }
        if kind == "seat" && !seated.iter().any(|(known, _)| *known == piece) {
            seated.push((piece, part));
        }
    }
    let is_piece = |(part, pieces): &(&Path, &BTreeSet<Path>)| !pieces.contains(*part) && !held.contains(*part) && !all.whole.contains(*part);
    all.pieces = parts.iter().filter(is_piece).map(|(part, _)| part.clone()).collect();
    for (piece, part) in &seated {
        let own: Vec<&Path> = seated.iter().filter(|(_, of)| of == part).map(|(piece, _)| piece).collect();
        let holds: Vec<bool> = own.iter().map(|piece| held.contains(*piece)).collect();
        if own.iter().position(|known| *known == piece).is_some_and(|at| part_is_open(&vec![true; own.len()], &holds, at)) {
            all.open.push((piece.clone(), part.clone()));
        }
    }
    Ok(all)
}

/// Where a side of a joint is in the world: the prim that it names, and what the joint says beyond that.
fn place(stage: &Stage, places: &mut XformCache, joint: &Prim, side: usize, target: Option<&Path>) -> Result<Mat4d, EngineError> {
    let world = match target {
        Some(path) => places.local_to_world_transform(&stage.prim(path.clone()).map_err(failed)?).map_err(failed)?,
        None => Mat4d::IDENTITY,
    };
    let point = match joint.attribute(SIDES[side].at).get::<Value>().map_err(failed)? {
        Some(Value::Vec3f(point)) => Vec3d::from(point),
        Some(Value::Vec3d(point)) => point,
        _ => Vec3d::from([0.0; 3]),
    };
    let turn = match joint.attribute(SIDES[side].turn).get::<Value>().map_err(failed)? {
        Some(Value::Quatf(turn)) => Quatd::from(turn),
        Some(Value::Quatd(turn)) => turn,
        _ => Quatd::new(1.0, Vec3d::from([0.0; 3])),
    };
    // A frame says where and which way round, and never how large.
    let at = world.transform_affine(point);
    let turned = Mat4d::from_quat(turn.normalize()) * Mat4d::from_quat(world.remove_scale_shear().extract_rotation_quat());
    Ok(turned * Mat4d::translation(at))
}

/// A part that one of the assembly's joints names by a frame on it.
struct Fastening {
    joint: Prim,
    part: Path,
    onto: Option<Path>,
    from: Path,
    /// Whether it says where the part is. Another one only says how the part's own joints stand.
    lands: bool,
}

/// Puts every part that has no place of its own where it is fastened, and sets the joints in it so that each other piece lies
/// where that is fastened. Gives what does not fit.
///
/// This comes after the formulas, which may say where a frame is, and before anything asks where things are.
pub(super) fn land(stage: &Stage) -> Result<Vec<String>, EngineError> {
    let mut waiting: Vec<Fastening> = Vec::new();
    // The piece of each part that its place goes by.
    let mut first = BTreeMap::<Path, Path>::new();
    for prim in stage.prim("/").map_err(failed)?.filtered_descendants(PrimPredicate::DEFAULT).map_err(failed)? {
        let prim = prim.map_err(failed)?;
        if !is_joint(&prim)? {
            continue;
        }
        let sides = targets(&prim)?;
        // Who writes the part first means the same.
        for (from, onto) in [(&sides[1], &sides[0]), (&sides[0], &sides[1])] {
            let Some(from) = from else { continue };
            let there = stage.prim(from.clone()).map_err(failed)?;
            if !there.is_valid().map_err(failed)? || !is_frame(&there)? {
                continue;
            }
            let Some(part) = part(stage, from)? else { continue };
            if prim.path().has_prefix(&part) || onto.as_ref().is_some_and(|onto| onto.has_prefix(&part)) {
                continue;
            }
            let onto_frame = match onto {
                Some(onto) => {
                    let onto = stage.prim(onto.clone()).map_err(failed)?;
                    onto.is_valid().map_err(failed)? && is_frame(&onto)?
                }
                None => false,
            };
            let own = stage.prim(part.clone()).map_err(failed)?;
            let is_placed = own.attribute(ORDER).get::<Value>().map_err(failed)?.is_some();
            let is_first = !first.contains_key(&part);
            first.entry(part.clone()).or_insert(body(stage, from)?);
            let is_hold = prim.type_name().map_err(failed)?.is_some_and(|name| name == HOLDS);
            let lands = is_first && !is_placed;
            if lands || !is_first && onto_frame && is_hold {
                waiting.push(Fastening { joint: prim, part, onto: onto.clone(), from: from.clone(), lands });
            }
            break;
        }
    }
    let mut told = Vec::new();
    while !waiting.is_empty() {
        // What something stands on is put there first, with all that says how it stands.
        let waits = |one: &Fastening| waiting.iter().any(|other| {
            one.onto.as_ref().is_some_and(|onto| onto.has_prefix(&other.part)) || other.part == one.part && other.lands && !one.lands
        });
        let ready = waiting.iter().position(|one| !waits(one));
        // Two parts that are held to each other twice wait for each other, and each has a place by then.
        let Some(at) = ready.or_else(|| waiting.iter().position(|one| !one.lands && !waiting.iter().any(|other| other.lands))) else {
            told.extend(waiting.iter().filter(|one| one.lands).map(|one| format!("{}: {} has no place, because what it is fastened to waits for it", one.joint.path(), one.part)));
            return Ok(told);
        };
        let one = waiting.remove(at);
        if one.lands {
            put(stage, &one)?;
        } else if let Some(piece) = first.get(&one.part) {
            told.extend(bend(stage, &one, piece)?);
        }
    }
    Ok(told)
}

fn sides(stage: &Stage, one: &Fastening) -> Result<(Mat4d, Mat4d), EngineError> {
    // Everything that stands on what has moved has moved with it.
    let mut places = XformCache::default();
    let [side0, _] = targets(&one.joint)?;
    let (onto, from) = if side0.as_ref() == Some(&one.from) { (1, 0) } else { (0, 1) };
    Ok((place(stage, &mut places, &one.joint, onto, one.onto.as_ref())?, place(stage, &mut places, &one.joint, from, Some(&one.from))?))
}

/// Moves a prim by what `by` does in the world.
fn shift(stage: &Stage, path: &Path, by: Mat4d) -> Result<(), EngineError> {
    let mut places = XformCache::default();
    let prim = stage.prim(path.clone()).map_err(failed)?;
    let own = places.local_to_world_transform(&prim).map_err(failed)?;
    let Some(out) = places.parent_to_world_transform(&prim).map_err(failed)?.inverse() else { return Ok(()) };
    prim.create_attribute(LANDED, "matrix4d")
        .and_then(|attribute| attribute.set(Value::Matrix4d(own * by * out)))
        .and_then(|_| prim.create_attribute(ORDER, "token[]"))
        .and_then(|order| order.set(Value::token_vec([LANDED])))
        .map_err(failed)
        .map(|_| ())
}

fn put(stage: &Stage, one: &Fastening) -> Result<(), EngineError> {
    let (onto, from) = sides(stage, one)?;
    from.inverse().map_or(Ok(()), |back| shift(stage, &one.part, back * onto))
}

/// Sets the joint between two pieces of a part so that the other piece lies where it is fastened, as a hinge is folded before it
/// is screwed on. How far it goes round a corner comes from which way the two frames point.
fn bend(stage: &Stage, one: &Fastening, held: &Path) -> Result<Option<String>, EngineError> {
    let piece = body(stage, &one.from)?;
    let (onto, from) = sides(stage, one)?;
    let (up, side) = (Vec3d::from([0.0, 0.0, 1.0]), Vec3d::from([1.0, 0.0, 0.0]));
    let origin = |of: &Mat4d| of.transform_affine(Vec3d::from([0.0; 3]));
    let mut joints = Vec::new();
    for prim in stage.prim(one.part.clone()).map_err(failed)?.filtered_descendants(PrimPredicate::DEFAULT).map_err(failed)? {
        let prim = prim.map_err(failed)?;
        if !is_joint(&prim)? {
            continue;
        }
        let [Some(a), Some(b)] = targets(&prim)? else { continue };
        joints.push((prim, body(stage, &a)?, body(stage, &b)?));
    }
    // All that hangs together with a piece when one of the joints is left out.
    let with = |piece: &Path, without: Option<usize>| {
        let mut all = BTreeSet::from([piece.clone()]);
        for _ in 0..joints.len() {
            for (_, a, b) in joints.iter().enumerate().filter(|(index, _)| Some(*index) != without).map(|(_, joint)| joint) {
                if all.contains(a) || all.contains(b) {
                    all.extend([a.clone(), b.clone()]);
                }
            }
        }
        all
    };
    if piece != *held && !with(&piece, None).contains(held) {
        // No joint leads to it, so it goes wherever it is fastened.
        let Some(back) = from.inverse() else { return Ok(None) };
        for piece in with(&piece, None) {
            shift(stage, &piece, back * onto)?;
        }
        return Ok(None);
    }
    let between = joints.iter().position(|(_, a, b)| *a == piece && b == held || *b == piece && a == held);
    if let Some(index) = between {
        let (joint, _, to) = &joints[index];
        let line = place(stage, &mut XformCache::default(), joint, 1, Some(to))?;
        let axis = match joint.attribute("physics:axis").get::<Value>().map_err(failed)? {
            Some(Value::Token(axis)) if axis == "Y" => [0.0, 1.0, 0.0],
            Some(Value::Token(axis)) if axis == "Z" => up.into(),
            _ => side.into(),
        };
        let (at, axis) = (origin(&line), line.transform_dir(Vec3d::from(axis)).normalize());
        let turns = joint.type_name().map_err(failed)?.is_some_and(|name| name == TURNS);
        let slides = joint.type_name().map_err(failed)?.is_some_and(|name| name == SLIDES);
        let (by, far) = if turns {
            let across = |of: &Mat4d, way: Vec3d| {
                let way = of.transform_dir(way);
                way - axis * axis.dot(way)
            };
            // By the way the seats face, or by their other side where they face along the line.
            let way = if across(&from, up).length() > 0.1 { up } else { side };
            let (is, should) = (across(&from, way), across(&onto, way));
            let angle = axis.dot(is.cross(should)).atan2(is.dot(should));
            let turned = Mat4d::translation(at * -1.0) * Mat4d::from_quat(Quatd::new((angle / 2.0).cos(), axis * (angle / 2.0).sin())) * Mat4d::translation(at);
            (turned, angle.to_degrees())
        } else if slides {
            let far = axis.dot(origin(&onto) - origin(&from));
            (Mat4d::translation(axis * far), far)
        } else {
            (Mat4d::IDENTITY, 0.0)
        };
        if far.abs() > 1e-4 {
            let drawn = if *to == piece { far } else { -far };
            let end = |name: &str| Ok::<_, EngineError>(match joint.attribute(name).get::<Value>().map_err(failed)? {
                Some(Value::Float(end)) => Some(f64::from(end)),
                Some(Value::Double(end)) => Some(end),
                _ => None,
            });
            let (least, most) = (end(LOWER_LIMIT)?, end(UPPER_LIMIT)?);
            if least.is_some_and(|least| drawn < least - 1e-3) || most.is_some_and(|most| drawn > most + 1e-3) {
                let (least, most) = (least.unwrap_or(f64::NEG_INFINITY), most.unwrap_or(f64::INFINITY));
                return Ok(Some(format!("{}: {} would have to stand at {drawn:.1} for this, and goes from {least} to {most}", one.joint.path(), joint.path())));
            }
            posing::settle(stage, joint)?;
            for piece in with(&piece, Some(index)) {
                shift(stage, &piece, by)?;
            }
            joint.create_attribute(DRAWN, "double").and_then(|attribute| attribute.set(Value::Double(drawn))).map_err(failed)?;
        }
    }
    // Along the face it may lie anywhere, and off it nowhere.
    one.joint.create_attribute(DRAWN, "double").and_then(|attribute| attribute.set(Value::Double(0.0))).map_err(failed)?;
    let (onto, from) = sides(stage, one)?;
    let (out, is) = (onto.transform_dir(up).normalize(), from.transform_dir(up).normalize());
    let (off, angle) = (out.dot(origin(&from) - origin(&onto)), out.cross(is).length().atan2(out.dot(is)).to_degrees());
    let millimetres = openusd_schemas::geom::stage_meters_per_unit(stage).map_err(failed)? * 1_000.0;
    Ok(if angle > 0.5 {
        Some(format!("{}: {} faces {angle:.1}° away from {}", one.joint.path(), one.from, one.onto.as_ref().map_or("the ground", |onto| onto.as_str())))
    } else if off.abs() * millimetres > 0.05 {
        let way = if off > 0.0 { "above" } else { "inside" };
        Some(format!("{}: {} is {:.2} mm {way} {}, and does not lie on it", one.joint.path(), one.from, off.abs() * millimetres, one.onto.as_ref().map_or("the ground", |onto| onto.as_str())))
    } else {
        None
    })
}
