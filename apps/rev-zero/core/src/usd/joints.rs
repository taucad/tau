//! Parts that turn or slide against each other.
//!
//! A joint is one of USD's own physics joints between two bodies. `body0` carries `body1`, so a
//! chain of joints moves everything beyond the one that is changed. Where the parts are written is
//! position 0. Another position is written into the stage as the place of the moved part, so that
//! the viewer, the measurements and an export all show the same pose.
//!
//! Two attributes of ours go beyond USD: the position, and a joint that follows another one, as
//! the second of two gears does.
//!
//! Where the joints of an assembly go round in a circle, as with two hinges on one lid, no joint alone says where a part is.
//! `mechanism.rs` works that out, and this gives it the joints and writes what comes of it on the stage.

use std::collections::BTreeSet;

use openusd::gf::{Mat4d, Quatd, Quatf, Vec3d, Vec3f};
use openusd::sdf::Path;
use openusd::usd::{Prim, PrimPredicate, Stage};
use openusd::vt::Value;
use openusd_schemas::geom::XformCache;

use super::{failed, fasten};
use crate::engine::EngineError;
use crate::protocol::units::ModelUnit;

/// Degrees for a joint that turns, the assembly's unit of length for one that slides.
pub(super) use crate::world::names::POSITION;
use crate::protocol::linkage::joint_rank;
use crate::mechanism::{self, Follows, Going, Mechanism, Move, Stop};
use crate::world::names::{BALL, BY_LOOP, CLOSES_LOOP, COLLISION, DISTANCE, FOLLOWS, HOLDS, KINEMATIC, OTHER_JOINT, RATIO, RIGID_BODY, SLIDES, TURNS};

#[derive(Clone, Copy, PartialEq)]
enum Kind {
    Turns,
    Slides,
    Holds,
    Ball,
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
    /// Where it stands as the parts are now, which is not 0 in a part that was folded to fit ([`fasten::land`]).
    drawn: f64,
    follows: Option<Path>,
    /// How far it goes for each step of the joint it follows.
    ratio: f64,
    /// It follows because a circle of joints makes it so.
    by_loop: bool,
    /// What is set where several joints could be: the least first.
    order: u32,
    /// Whether the author says that it closes a circle.
    closes: bool,
}

impl Joint {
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

/// Where the file sets a joint. One that it leaves alone stays where its part was folded to fit.
pub(super) fn position(prim: &Prim) -> Result<f64, EngineError> {
    Ok(number(prim, POSITION)?.or(number(prim, fasten::DRAWN)?).unwrap_or(0.0))
}

/// Whether a prim is a joint with a position that a person may set. Whether a circle sets it instead is known only once every
/// part is where it belongs, so this says nothing of that.
pub(super) fn can_be_set(prim: &Prim) -> Result<bool, EngineError> {
    let kind = prim.type_name().map_err(failed)?;
    let is_slide = kind.as_ref().is_some_and(|name| name == SLIDES);
    let is_turn = kind.as_ref().is_some_and(|name| name == TURNS);
    let has_ends = number(prim, "physics:lowerLimit")?.zip(number(prim, "physics:upperLimit")?).is_some();
    Ok(target(prim, FOLLOWS)?.is_none() && (is_turn || is_slide && has_ends))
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
        let is_frame = match side {
            Some(side) => fasten::is_frame(&stage.prim(side.clone()).map_err(failed)?)?,
            None => false,
        };
        sides.push((world.transform_affine(point.unwrap_or(Vec3d::from([0.0; 3]))), frame, point.is_some() || is_frame));
    }
    Ok(sides.try_into().ok())
}

/// Every joint of the stage, and what is wrong with the others.
fn list(stage: &Stage, moving: &fasten::Moving) -> Result<(Vec<Joint>, Vec<String>), EngineError> {
    let (mut joints, mut problems) = (Vec::<Joint>::new(), Vec::new());
    let mut places = XformCache::default();
    for prim in stage.prim("/").map_err(failed)?.filtered_descendants(PrimPredicate::DEFAULT).map_err(failed)? {
        let prim = prim.map_err(failed)?;
        let kind = match prim.type_name().map_err(failed)?.as_ref().map(|name| name.as_str()) {
            Some(TURNS) => Kind::Turns,
            Some(SLIDES) => Kind::Slides,
            Some(HOLDS) => Kind::Holds,
            Some(BALL) => Kind::Ball,
            // These leave more than one way to go. They hold once the model is tried (`world`).
            Some(DISTANCE | OTHER_JOINT) => continue,
            _ => continue,
        };
        let path = prim.path().clone();
        // Nothing is fast to this part, so it moves as one with what it is in.
        if moving.is_whole(&path) {
            continue;
        }
        let is = |name: &str| Ok::<_, EngineError>(matches!(prim.attribute(name).get::<Value>().map_err(failed)?, Some(Value::Bool(true))));
        let (closes, by_loop) = (is(CLOSES_LOOP)?, is(BY_LOOP)?);
        let mut wrong = |problem: &str| problems.push(format!("{path}: {problem}"));
        let [carrier, body] = fasten::targets(&prim)?;
        let Some(body) = body else {
            wrong("physics:body1 has to name the part that moves");
            continue;
        };
        let found = ends(stage, &mut places, &prim, [carrier.as_ref(), Some(&body)])?;
        let Some([(at0, frame0, given0), (at1, frame1, given1)]) = found else {
            wrong("it names a part that is not there");
            continue;
        };
        let axis = match prim.attribute("physics:axis").get::<Value>().map_err(failed)? {
            Some(Value::Token(axis)) if axis == "Y" => [0.0, 1.0, 0.0],
            Some(Value::Token(axis)) if axis == "Z" => [0.0, 0.0, 1.0],
            _ => [1.0, 0.0, 0.0],
        };
        // Where a part lies on a second face has been looked at when it was put there, and along the face it may lie anywhere. So its
        // own side says where that is.
        let given0 = given0 && !(given1 && kind == Kind::Holds && number(&prim, fasten::DRAWN)?.is_some());
        // The part's own side unless only the carrier's is given.
        let (pivot, frame) = if given0 && !given1 { (at0, frame0) } else { (at1, frame1) };
        let axis = frame.transform_dir(Vec3d::from(axis)).normalize();
        let drawn = number(&prim, fasten::DRAWN)?.unwrap_or(0.0);
        if given0 && given1 {
            let gone = if kind == Kind::Slides { axis * drawn } else { Vec3d::from([0.0; 3]) };
            let apart = (at0 + gone - at1).length();
            let millimetres = openusd_schemas::geom::stage_meters_per_unit(stage).map_err(failed)? * 1_000.0;
            if apart * millimetres > 0.05 {
                let is_frame = fasten::is_frame(&stage.prim(body.clone()).map_err(failed)?)?;
                let way = match fasten::part(stage, &body)?.filter(|_| is_frame) {
                    Some(part) => format!("leave out where {part} stands, and it is put there"),
                    None => "leave out physics:localPos0, or make both the same place".to_owned(),
                };
                wrong(&format!("its two sides are {:.2} mm apart; {way}", apart * millimetres));
            }
        }
        let limits = number(&prim, "physics:lowerLimit")?.zip(number(&prim, "physics:upperLimit")?);
        let follows = target(&prim, FOLLOWS)?;
        let ratio = number(&prim, RATIO)?.unwrap_or(1.0);
        if limits.is_none() && kind == Kind::Slides && follows.is_none() && !closes {
            wrong("a joint that slides needs physics:lowerLimit and physics:upperLimit");
        }
        let (carrier, body) = (carrier.map(|path| fasten::body(stage, &path)).transpose()?, fasten::body(stage, &body)?);
        if carrier.as_ref() == Some(&body) {
            wrong("both of its sides are on the same part");
            continue;
        }
        let part = fasten::part(stage, &path)?;
        let rank = joint_rank(closes || by_loop, part.is_some(), moving.drives.contains(&body));
        let order = joints.len() as u32 + rank * 1_000_000;
        joints.push(Joint {
            path,
            kind,
            carrier,
            body,
            pivot,
            axis,
            frame: frame.remove_scale_shear().extract_rotation_quat(),
            given: [given0, given1],
            limits: limits.filter(|(lower, upper)| lower < upper),
            drawn,
            follows,
            ratio,
            by_loop,
            order,
            closes,
        });
    }
    Ok((joints, problems))
}

/// The joints of a stage and the mechanism that they make.
pub(super) struct Joints {
    pub all: Vec<Joint>,
    /// What is wrong with those that are left out.
    problems: Vec<String>,
    moving: fasten::Moving,
    /// The body of each place in the mechanism. The ground comes first.
    bodies: Vec<Option<Path>>,
    of: Mechanism,
    /// The millimetres in a unit of the stage.
    millimetres: f64,
}

impl Joints {
    pub fn read(stage: &Stage) -> Result<Self, EngineError> {
        let moving = fasten::moving(stage)?;
        let (all, problems) = list(stage, &moving)?;
        let millimetres = openusd_schemas::geom::stage_meters_per_unit(stage).map_err(failed)? * 1_000.0;
        let mut bodies = vec![None];
        for path in all.iter().flat_map(|joint| [joint.carrier.as_ref(), Some(&joint.body)]).flatten() {
            if !bodies.iter().flatten().any(|known| known == path) {
                bodies.push(Some(path.clone()));
            }
        }
        // Where nothing says what stands on the ground, the first one does. That is one that no joint moves, and rather one that is
        // not said to move, as USD has it.
        let mut ranks = Vec::new();
        for body in bodies.iter().flatten() {
            let schemas = stage.prim(body.clone()).map_err(failed)?.authored_api_schemas().map_err(failed)?;
            ranks.push((all.iter().any(|joint| joint.body == *body), schemas.iter().any(|name| name == RIGID_BODY), ranks.len()));
        }
        let first: Vec<Option<Path>> = bodies.drain(1..).collect();
        ranks.sort_unstable();
        bodies.extend(ranks.into_iter().map(|(.., index)| first[index].clone()));
        // The nearest body around a path. What is in none stays with the ground.
        let around = |path: &Path| path.ancestors().find_map(|here| bodies.iter().position(|body| body.as_ref() == Some(&here))).unwrap_or(0);
        let within: Vec<usize> = bodies.iter().map(|body| body.as_ref().and_then(Path::parent).map_or(0, |parent| around(&parent))).collect();
        let mut held = Vec::new();
        for (index, body) in bodies.iter().enumerate() {
            let Some(body) = body else { continue };
            // What USD calls static, and what moves only when a program says so, unless a joint says that it moves this.
            let schemas = stage.prim(body.clone()).map_err(failed)?.authored_api_schemas().map_err(failed)?;
            let is_rigid = schemas.iter().any(|name| name == RIGID_BODY);
            let is_static = schemas.iter().any(|name| name == COLLISION) && !is_rigid;
            let is_kinematic = is_rigid && matches!(stage.prim(body.clone()).map_err(failed)?.attribute(KINEMATIC).get::<Value>().map_err(failed)?, Some(Value::Bool(true)));
            if (is_static || is_kinematic) && within[index] == 0 && !all.iter().any(|joint| joint.body == *body) {
                held.push(index);
            }
        }
        let place = |path: Option<&Path>| path.map_or(0, around);
        let mut joints: Vec<mechanism::Joint> = all
            .iter()
            .map(|joint| {
                let to = place(Some(&joint.body));
                // Without a carrier it is carried by what the part is in.
                let from = joint.carrier.as_ref().map_or(within[to], |path| place(Some(path)));
                mechanism::Joint {
                    kind: match joint.kind {
                        Kind::Turns => mechanism::Kind::Turns,
                        Kind::Slides => mechanism::Kind::Slides,
                        Kind::Holds => mechanism::Kind::Holds,
                        Kind::Ball => mechanism::Kind::Ball,
                    },
                    from,
                    to,
                    at: (joint.pivot * millimetres).into(),
                    axis: joint.axis.into(),
                    limits: joint.limits.map(|(least, most)| {
                        let unit = if joint.kind == Kind::Slides { millimetres } else { 1.0 };
                        ((least - joint.drawn) * unit, (most - joint.drawn) * unit)
                    }),
                    follows: None,
                    heads: None,
                    order: joint.order,
                }
            })
            .collect();
        // What goes round in a circle follows by itself. The ratio beside it is for programs that do not work that out, and here it
        // says which way the circle opens that is drawn flat.
        let bare = Mechanism::new(joints.clone(), &held, &within);
        for (index, joint) in all.iter().enumerate() {
            let leader = joint.follows.as_ref().and_then(|path| all.iter().position(|other| other.path == *path));
            let Some(leader) = leader.filter(|leader| *leader != index) else { continue };
            let unit = |index: usize| if all[index].kind == Kind::Slides { millimetres } else { 1.0 };
            let ratio = joint.ratio * unit(index) / unit(leader);
            // One that the circle leaves free does follow: nothing else says where it is.
            if joint.by_loop && bare.loop_of(index).is_some() && !bare.is_set(index) {
                joints[index].heads = Some(Follows { joint: leader, ratio, from: 0.0 });
                continue;
            }
            let own = number(&stage.prim(joint.path.clone()).map_err(failed)?, POSITION)?.unwrap_or(0.0) + joint.ratio * all[leader].drawn - joint.drawn;
            joints[index].follows = Some(Follows { joint: leader, ratio, from: own * unit(index) });
        }
        let of = Mechanism::new(joints, &held, &within);
        Ok(Self { all, problems, moving, bodies, of, millimetres })
    }

    /// The stage's units in one of the mechanism's, for how far a joint goes.
    fn unit(&self, joint: usize) -> f64 {
        if self.all[joint].kind == Kind::Slides { self.millimetres } else { 1.0 }
    }

    /// What a slider for the position of a joint runs over. `None` when it is not the person's to set.
    pub fn range(&self, joint: usize) -> Option<(f64, f64)> {
        // One that follows nothing that is there is not theirs either.
        if self.all[joint].follows.is_some() || !self.of.is_set(joint) {
            return None;
        }
        let whole = (self.all[joint].kind == Kind::Turns).then_some((-180.0, 180.0));
        let unit = self.unit(joint);
        let drawn = self.all[joint].drawn;
        self.of.range(joint).map(|(least, most)| (least / unit + drawn, most / unit + drawn)).or(whole)
    }

    /// Where the file sets each joint, in the mechanism's units.
    fn set(&self, stage: &Stage) -> Result<Vec<f64>, EngineError> {
        let each = self.all.iter().enumerate().map(|(index, joint)| Ok((position(&stage.prim(joint.path.clone()).map_err(failed)?)? - joint.drawn) * self.unit(index)));
        each.collect()
    }

    /// What the file would say for a place of a joint in the mechanism.
    fn said(&self, joint: usize, at: f64) -> f64 {
        at / self.unit(joint) + self.all[joint].drawn
    }

    /// Whether anything goes round in a circle.
    fn has_loops(&self) -> bool {
        !self.of.loops.is_empty()
    }

    fn name(&self, joint: usize) -> &str {
        self.all[joint].path.as_str()
    }

    /// What is wrong with how the parts are joined.
    fn told(&self) -> Vec<String> {
        let mut told = Vec::new();
        for own in &self.of.loops {
            let joints: Vec<usize> = (0..self.all.len()).filter(|joint| self.of.loop_of(*joint).is_some_and(|other| std::ptr::eq(other, own))).collect();
            // An author who says that a circle closes knows that it does. A weld that closes one lets nothing go, so it is no step of it,
            // and is found by what it holds.
            let bodies: BTreeSet<usize> = joints.iter().flat_map(|joint| [self.of.joints[*joint].from, self.of.joints[*joint].to]).collect();
            let is_in = |joint: usize| bodies.contains(&self.of.joints[joint].from) && bodies.contains(&self.of.joints[joint].to);
            if !own.set.is_empty() || (0..self.all.len()).any(|joint| self.all[joint].closes && is_in(joint)) {
                continue;
            }
            let names: Vec<&str> = joints.iter().filter(|joint| self.all[**joint].kind != Kind::Holds).map(|joint| self.name(*joint)).collect();
            let why = self.out_of_line(&joints).map_or_else(String::new, |why| format!(". {why}"));
            told.push(format!("These joints hold each other still, so none of them can move: {}{why}", names.join(", ")));
        }
        told
    }

    /// The pieces of parts that nothing holds.
    fn open(&self) -> Vec<String> {
        let mut told: Vec<(&Path, Vec<&str>)> = Vec::new();
        for (piece, part) in &self.moving.open {
            if told.last().is_none_or(|(known, _)| *known != part) {
                told.push((part, Vec::new()));
            }
            told.last_mut().into_iter().for_each(|(_, pieces)| pieces.push(piece.name().unwrap_or_default()));
        }
        let all = told.into_iter().map(|(part, pieces)| {
            format!("{part}: nothing holds {}. Hold each to what it is screwed to, with a PhysicsFixedJoint whose body1 is the piece or its seat", pieces.join(" or "))
        });
        all.collect()
    }

    /// Two pins that should be in one line and are not.
    fn out_of_line(&self, joints: &[usize]) -> Option<String> {
        let turns: Vec<&mechanism::Joint> = joints.iter().map(|joint| &self.of.joints[*joint]).filter(|joint| joint.kind == mechanism::Kind::Turns).collect();
        let name = |joint: &mechanism::Joint| self.of.joints.iter().position(|other| std::ptr::eq(other, joint)).map(|at| self.name(at).to_owned());
        let (one, other, apart) = turns.iter().enumerate().flat_map(|(at, one)| turns[at + 1..].iter().map(move |other| (*one, *other))).find_map(|(one, other)| {
            let axis = Vec3d::from(one.axis);
            let between = Vec3d::from(other.at) - Vec3d::from(one.at);
            let aside = (between - axis * axis.dot(between)).length();
            let angle = axis.cross(Vec3d::from(other.axis)).length().asin().to_degrees();
            (angle < 5.0 && (aside > 0.02 || angle > 0.01)).then_some((one, other, (aside, angle)))
        })?;
        let (aside, angle) = apart;
        let by = if aside > 0.02 { format!("{aside:.2} mm apart") } else { format!("{angle:.2}° askew") };
        Some(format!("The lines of {} and {} are {by}, and hinges of one door have one line", name(one)?, name(other)?))
    }
}

impl Joints {
    /// The joint that carries another one.
    fn below(&self, joint: usize) -> Option<usize> {
        self.of.hangs(self.of.joints[joint].to)?;
        self.moved_by(self.of.joints[joint].from)
    }

    /// The nearest joint that a body hangs on.
    fn moved_by(&self, body: usize) -> Option<usize> {
        let mut at = body;
        for _ in 0..self.bodies.len() {
            let (joint, _, from) = self.of.hangs(at)?;
            if joint.is_some() {
                return joint;
            }
            at = from;
        }
        None
    }

    /// The joint that a hand works when it takes hold of what `joint` moves, the joint whose position that
    /// sets, and how far the first goes for each step of the second. A circle that follows itself has none.
    fn worked(&self, joint: usize) -> Option<(usize, usize, f64)> {
        // Held fast to something: that is what moves.
        let mut hand = joint;
        for _ in 0..self.all.len() {
            if matches!(self.all[hand].kind, Kind::Holds | Kind::Ball) {
                hand = self.below(hand)?;
            }
        }
        let (mut leader, mut ratio) = (hand, 1.0);
        for _ in 0..self.all.len() {
            if let Some(by) = self.of.joints[leader].follows {
                ratio *= by.ratio;
                leader = by.joint;
            }
        }
        // What rides on its own leader swings with it, so the hand works the leader itself.
        let mut under = Some(hand);
        for _ in 0..self.all.len() {
            under = under.and_then(|joint| self.below(joint));
            if under == Some(leader) {
                return Some((leader, leader, 1.0));
            }
        }
        (!matches!(self.all[hand].kind, Kind::Holds | Kind::Ball) && ratio != 0.0).then_some((hand, leader, ratio))
    }

    /// What a hand can take hold of, as the joints are now.
    fn grips(&self, posed: &mechanism::Posed, to: &[f64]) -> Vec<Grip> {
        let mut grips = Vec::new();
        for (body, path) in self.bodies.iter().enumerate() {
            let (Some(path), Some((_, is_reversed, _))) = (path, self.of.hangs(body)) else { continue };
            let Some(joint) = self.moved_by(body) else { continue };
            let grip = match self.of.loop_of(joint) {
                None if !is_reversed => self.grip(joint, path, posed),
                own => {
                    // Of the joints that can be set, the one that moves it most.
                    let sets: Vec<usize> = own.map_or_else(|| vec![joint], |own| own.set.clone());
                    let moving = sets.into_iter().filter_map(|set| Some((set, self.of.going(posed, to, set, body)?)));
                    let most = |going: &Going| match going {
                        Going::Turns { ratio, .. } => *ratio,
                        Going::Slides { ratio, .. } => *ratio,
                    };
                    moving.max_by(|(_, one), (_, other)| most(one).total_cmp(&most(other))).and_then(|(set, going)| self.grip_of(set, path, posed, going))
                }
            };
            grips.extend(grip);
        }
        grips
    }

    fn grip_of(&self, set: usize, body: &Path, posed: &mechanism::Posed, going: Going) -> Option<Grip> {
        let (min, max) = self.range(set)?;
        let unit = self.unit(set);
        let (turns, ratio, pivot, axis) = match going {
            Going::Turns { at, axis, ratio } => (true, ratio * unit, at, axis),
            Going::Slides { axis, ratio } => (false, ratio * unit / self.millimetres, self.of.joints[set].at, axis),
        };
        Some(Grip {
            body: body.clone(),
            control: self.all[set].path.clone(),
            position: self.said(set, posed.positions[set]?),
            min,
            max,
            turns,
            ratio,
            pivot: Vec3d::from(pivot) * (1.0 / self.millimetres),
            axis: Vec3d::from(axis),
        })
    }

    fn grip(&self, joint: usize, body: &Path, posed: &mechanism::Posed) -> Option<Grip> {
        let (hand, leader, ratio) = self.worked(joint)?;
        let (min, max) = self.range(leader)?;
        let own = &self.of.joints[hand];
        let carried = posed.moves[own.from];
        Some(Grip {
            body: body.clone(),
            control: self.all[leader].path.clone(),
            position: self.said(leader, posed.positions[leader]?),
            min,
            max,
            turns: self.all[hand].kind == Kind::Turns,
            ratio: ratio * self.unit(leader) / self.unit(hand),
            pivot: Vec3d::from(carried.apply(own.at)) * (1.0 / self.millimetres),
            axis: Vec3d::from(carried.turned(own.axis)),
        })
    }

    /// A move as the stage has it: a row before the matrix, and its own unit of length.
    fn matrix(&self, by: &Move) -> Mat4d {
        let [x, y, z] = by.turn;
        let [a, b, c] = by.by.map(|v| v / self.millimetres);
        Mat4d::from([[x[0], y[0], z[0], 0.0], [x[1], y[1], z[1], 0.0], [x[2], y[2], z[2], 0.0], [a, b, c, 1.0]])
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

/// What is wrong with the joints of a stage as it is written, whatever is fastened to it.
pub(crate) fn told(stage: &Stage) -> Result<Vec<String>, EngineError> {
    let joints = Joints::read(stage)?;
    let told = joints.told();
    Ok(joints.problems.into_iter().chain(told).collect())
}

/// Put every part where its joint is set to. Returns what a hand can work, and what is wrong with the joints.
pub(super) fn pose(stage: &Stage) -> Result<(Vec<Grip>, Vec<String>), EngineError> {
    let joints = Joints::read(stage)?;
    let mut problems = joints.problems.clone();
    problems.extend(joints.told());
    problems.extend(joints.open());
    let set = joints.set(stage)?;
    let posed = joints.of.pose(&set);
    for (own, stop) in &posed.stopped {
        let own = &joints.of.loops[*own];
        for joint in own.set.iter().filter(|joint| posed.positions[**joint].is_none_or(|is| (is - set[**joint]).abs() > 1e-6)) {
            let (is, unit) = (joints.said(*joint, posed.positions[*joint].unwrap_or(0.0)), joints.said(*joint, set[*joint]));
            let why = match stop {
                Stop::AtEnd(other) => format!("{} is at its end there", joints.name(*other)),
                Stop::Reach => "the parts do not reach any further".to_owned(),
            };
            problems.push(format!("{}: it stops at {is:.2} on the way to {unit}, because {why}", joints.name(*joint)));
        }
    }
    for (index, joint) in joints.all.iter().enumerate().filter(|(index, _)| joints.of.loop_of(*index).is_none()) {
        let position = joints.said(index, posed.positions[index].unwrap_or(0.0));
        if let Some((lower, upper)) = joint.limits.filter(|(lower, upper)| position < lower - 1e-6 || position > upper + 1e-6) {
            problems.push(format!("{}: it is at {position}, outside its limits of {lower} to {upper}", joint.path));
        }
        if joint.follows.as_ref().is_some_and(|path| joints.follows_itself(index, path)) {
            problems.push("The joints go round in a circle, which nothing here can solve; leave one of them out".to_owned());
        }
    }
    problems.dedup();
    let grips = joints.grips(&posed, &set);
    if posed.moves.iter().all(|by| *by == Move::NONE) {
        return Ok((grips, problems));
    }
    let mut places = XformCache::default();
    let mut moves = Vec::new();
    for (index, path) in joints.bodies.iter().enumerate() {
        let Some(path) = path else { continue };
        let within = path.parent().and_then(|parent| parent.ancestors().find_map(|here| joints.bodies.iter().position(|body| body.as_ref() == Some(&here)))).unwrap_or(0);
        let (own, parent) = (joints.matrix(&posed.moves[index]), joints.matrix(&posed.moves[within]));
        if own.is_close(parent, 1e-12) {
            continue;
        }
        let prim = stage.prim(path.clone()).map_err(failed)?;
        let around = places.parent_to_world_transform(&prim).map_err(failed)? * parent;
        let Some(back) = around.inverse() else { continue };
        moves.push((prim.clone(), places.local_to_world_transform(&prim).map_err(failed)? * own * back));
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
    joints.write(stage, &posed)?;
    Ok((grips, problems))
}

impl Joints {
    fn follows_itself(&self, joint: usize, first: &Path) -> bool {
        let mut at = self.all.iter().position(|other| other.path == *first);
        for _ in 0..self.all.len() {
            let Some(here) = at else { return false };
            if here == joint {
                return true;
            }
            at = self.of.joints[here].follows.map(|by| by.joint);
        }
        false
    }

    /// Writes where the joints of each circle came to stand, which the file does not know.
    fn write(&self, stage: &Stage, posed: &mechanism::Posed) -> Result<(), EngineError> {
        if !self.has_loops() {
            return Ok(());
        }
        for (index, joint) in self.all.iter().enumerate().filter(|(index, _)| self.of.loop_of(*index).is_some()) {
            let Some(at) = posed.positions[index] else { continue };
            // Whoever reads one that follows adds what the other gives.
            let leader = joint.follows.as_ref().and_then(|path| self.all.iter().position(|other| other.path == *path));
            let given = leader.and_then(|leader| Some(joint.ratio * self.said(leader, posed.positions[leader]?))).unwrap_or(0.0);
            let attribute = stage.prim(joint.path.clone()).map_err(failed)?.create_attribute(POSITION, "double").map_err(failed)?;
            let value = self.said(index, at) - given;
            let value = if matches!(attribute.get::<Value>().map_err(failed)?, Some(Value::Float(_))) { Value::Float(value as f32) } else { Value::Double(value) };
            attribute.set(value).map_err(failed)?;
        }
        Ok(())
    }
}

/// Give both sides of each joint their place, which programs that simulate need. An author gives one.
/// Call it before [`pose`].
pub(super) fn complete(stage: &Stage) -> Result<(), EngineError> {
    let mut places = XformCache::default();
    let posed = list(stage, &fasten::moving(stage)?)?.0;
    for joint in &posed {
        let prim = stage.prim(joint.path.clone()).map_err(failed)?;
        // A side is counted from what the file names, which is the frame where it names one.
        let sides = fasten::targets(&prim)?;
        fill(stage, &mut places, &prim, sides.each_ref().map(Option::as_ref), joint.pivot, joint.frame, joint.given)?;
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

/// Gives both sides of a joint their place before one of them is moved, while its position is 0.
pub(super) fn settle(stage: &Stage, joint: &Prim) -> Result<(), EngineError> {
    let mut places = XformCache::default();
    let sides = fasten::targets(joint)?;
    let parts = sides.each_ref().map(Option::as_ref);
    let Some([first, second]) = ends(stage, &mut places, joint, parts)? else { return Ok(()) };
    let given = [first.2, second.2];
    let (pivot, frame, _) = if given == [true, false] { first } else { second };
    fill(stage, &mut places, joint, parts, pivot, frame.remove_scale_shear().extract_rotation_quat(), given)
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
