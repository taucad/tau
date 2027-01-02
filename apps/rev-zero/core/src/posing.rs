//! Where every part stands while a hand works the joints, without building anything.
//!
//! A joint takes parts that are there to another place. Only what goes from part to part, a tendon or a jumper, gets another
//! shape, and that is the same skin round another line. So a build is not needed to see it, and a finger must not wait for one.
//! What the joints of an assembly make of a value goes along with the model ([`Linkage`]), and whoever draws it asks [`Poses`]
//! in every picture where the newest value puts the parts and the cords. That is one way for every kind of joint and
//! for all that joints do together: turns, slides, balls, what is held fast, followers, chains, circles, and the cords on them.
//!
//! A build and this use the same [`Mechanism`] with the same numbers, so the build that comes at last has every part where the
//! hand left it. `core/examples/posing.rs` holds the two against each other. Nothing here decides: what joints allow is
//! `protocol/linkage.rs`, and what is drawn and asked for when is `protocol/steer.rs`.

use std::collections::BTreeSet;
use std::sync::{Arc, OnceLock};

use crate::codec::{Reader, Writer};
use crate::engine::Handle;
use crate::matrix::Matrix;
use crate::mesh::{CREASE_COSINE, Supple};
use crate::mechanism::{Follows, Going, Joint, Kind, Mechanism, Move, Posed, Vector};
use crate::protocol::scene::Item;
use crate::saved::{point_in, point_out};
use crate::scene_build::{matrix_in, matrix_out};
use crate::scene_draw::called;
use crate::usd::DrawnTendon;
use crate::warehouse::datasheet::is_at;

/// What a joint is for whoever sets it.
#[derive(Clone, Debug, PartialEq)]
pub(crate) struct Control {
    /// What its slider is called. `None` for one outside the assembly's top.
    pub name: Option<String>,
    /// Where it stands as the parts are drawn, in the file's units.
    pub drawn: f64,
    /// The file says that it follows something, which may not be there.
    pub is_tied: bool,
}

/// What goes from part to part, and gets another shape when they move: a tendon, or a jumper.
#[derive(Clone, Debug, PartialEq)]
pub(crate) struct Cord {
    pub name: String,
    /// As it was built, with the bodies that carry its path.
    pub drawn: DrawnTendon,
}

/// The joints of an assembly, with what they move.
#[derive(Clone, Debug)]
pub(crate) struct Linkage {
    /// Of each joint of the mechanism.
    pub controls: Vec<Control>,
    /// The path of each body of the mechanism. The ground comes first, and has none.
    pub bodies: Vec<String>,
    pub held: Vec<usize>,
    pub within: Vec<usize>,
    pub of: Mechanism,
    /// The millimetres in a unit of the file.
    pub millimetres: f64,
    /// Where the file and the values set each joint, in the mechanism's units.
    pub set: Vec<f64>,
    /// From the mechanism's space to the model's.
    pub frame: Matrix,
    /// From the mechanism's space to the one that the shapes of cords are in.
    pub drawn: Matrix,
    /// What is drawn where the parts are and moves with none of them.
    pub cords: Vec<Cord>,
    /// A value of a joint does nothing else than move parts, and cords with them.
    pub only_moves: bool,
}

impl PartialEq for Linkage {
    fn eq(&self, other: &Self) -> bool {
        // The mechanism is worked out from the rest.
        self.of.joints == other.of.joints
            && self.controls == other.controls
            && self.bodies == other.bodies
            && self.held == other.held
            && self.within == other.within
            && self.millimetres == other.millimetres
            && self.set == other.set
            && self.frame == other.frame
            && self.drawn == other.drawn
            && self.cords == other.cords
            && self.only_moves == other.only_moves
    }
}

/// What a hand can take hold of to work a joint, in the mechanism's space.
struct Grip {
    /// The body it moves, with everything in it.
    body: usize,
    /// The joint whose position is to be set.
    control: usize,
    position: f64,
    min: f64,
    max: f64,
    turns: bool,
    /// How far the body goes for each step of the position, in degrees or millimetres.
    ratio: f64,
    pivot: Vector,
    axis: Vector,
}

impl Linkage {
    /// The mechanism's units in one of the file's, for how far a joint goes.
    pub fn unit(&self, joint: usize) -> f64 {
        if self.of.joints[joint].kind == Kind::Slides { self.millimetres } else { 1.0 }
    }

    /// What a slider for the position of a joint runs over. `None` when it is not the person's to set.
    pub fn range(&self, joint: usize) -> Option<(f64, f64)> {
        // One that follows nothing that is there is not theirs either.
        if self.controls[joint].is_tied || !self.of.is_set(joint) {
            return None;
        }
        let whole = (self.of.joints[joint].kind == Kind::Turns).then_some((-180.0, 180.0));
        self.of.range(joint).map(|(least, most)| (self.said(joint, least), self.said(joint, most))).or(whole)
    }

    /// What the file would say for a place of a joint in the mechanism.
    pub fn said(&self, joint: usize, at: f64) -> f64 {
        at / self.unit(joint) + self.controls[joint].drawn
    }

    /// The place in the mechanism of what the file says.
    pub fn meant(&self, joint: usize, position: f64) -> f64 {
        (position - self.controls[joint].drawn) * self.unit(joint)
    }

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

    /// Nobody can set where such a joint is.
    fn has_no_number(&self, joint: usize) -> bool {
        matches!(self.of.joints[joint].kind, Kind::Holds | Kind::Ball)
    }

    /// The joint that a hand works when it takes hold of what `joint` moves, the joint whose position that
    /// sets, and how far the first goes for each step of the second. A circle that follows itself has none.
    fn worked(&self, joint: usize) -> Option<(usize, usize, f64)> {
        let count = self.of.joints.len();
        // Held fast to something: that is what moves.
        let mut hand = joint;
        for _ in 0..count {
            if self.has_no_number(hand) {
                hand = self.below(hand)?;
            }
        }
        let (mut leader, mut ratio) = (hand, 1.0);
        for _ in 0..count {
            if let Some(by) = self.of.joints[leader].follows {
                ratio *= by.ratio;
                leader = by.joint;
            }
        }
        // What rides on its own leader swings with it, so the hand works the leader itself.
        let mut under = Some(hand);
        for _ in 0..count {
            under = under.and_then(|joint| self.below(joint));
            if under == Some(leader) {
                return Some((leader, leader, 1.0));
            }
        }
        (!self.has_no_number(hand) && ratio != 0.0).then_some((hand, leader, ratio))
    }

    /// What a hand can take hold of, as the joints are when they are set to `to`.
    fn grips(&self, posed: &Posed, to: &[f64]) -> Vec<Grip> {
        let mut grips = Vec::new();
        for body in 1..self.bodies.len() {
            let Some((_, is_reversed, _)) = self.of.hangs(body) else { continue };
            let Some(joint) = self.moved_by(body) else { continue };
            let grip = match self.of.loop_of(joint) {
                None if !is_reversed => self.grip(joint, body, posed),
                own => {
                    // Of the joints that can be set, the one that moves it most.
                    let sets: Vec<usize> = own.map_or_else(|| vec![joint], |own| own.set.clone());
                    let moving = sets.into_iter().filter_map(|set| Some((set, self.of.going(posed, to, set, body)?)));
                    let most = |going: &Going| match going {
                        Going::Turns { ratio, .. } | Going::Slides { ratio, .. } => *ratio,
                    };
                    moving.max_by(|(_, one), (_, other)| most(one).total_cmp(&most(other))).and_then(|(set, going)| self.grip_of(set, body, posed, going))
                }
            };
            grips.extend(grip);
        }
        grips
    }

    fn grip_of(&self, set: usize, body: usize, posed: &Posed, going: Going) -> Option<Grip> {
        let (min, max) = self.range(set)?;
        let (turns, ratio, pivot, axis) = match going {
            Going::Turns { at, axis, ratio } => (true, ratio, at, axis),
            Going::Slides { axis, ratio } => (false, ratio, self.of.joints[set].at, axis),
        };
        Some(Grip { body, control: set, position: self.said(set, posed.positions[set]?), min, max, turns, ratio: ratio * self.unit(set), pivot, axis })
    }

    fn grip(&self, joint: usize, body: usize, posed: &Posed) -> Option<Grip> {
        let (hand, leader, ratio) = self.worked(joint)?;
        let (min, max) = self.range(leader)?;
        let own = &self.of.joints[hand];
        let carried = posed.moves[own.from];
        Some(Grip {
            body,
            control: leader,
            position: self.said(leader, posed.positions[leader]?),
            min,
            max,
            turns: own.kind == Kind::Turns,
            ratio: ratio * self.unit(leader),
            pivot: carried.apply(own.at),
            axis: carried.turned(own.axis),
        })
    }

    /// The joints a hand can work, in millimetres with Z up. Each part goes to the joint nearest to it.
    pub fn handles<'a>(&self, parts: impl Iterator<Item = &'a str>) -> Vec<Handle> {
        let grips = self.grips(&self.of.pose(&self.set), &self.set);
        let mut names = vec![BTreeSet::new(); grips.len()];
        for name in parts {
            let nearest = grips.iter().enumerate().filter(|(_, grip)| is_at(&self.bodies[grip.body], name));
            if let Some((index, _)) = nearest.max_by_key(|(_, grip)| self.bodies[grip.body].len()) {
                names[index].insert(name.to_owned());
            }
        }
        let made = grips.iter().zip(names).filter(|(_, names)| !names.is_empty());
        made.filter_map(|(grip, names)| self.handle(grip, names.into_iter().collect(), &self.frame)).collect()
    }

    fn handle(&self, grip: &Grip, parts: Vec<String>, frame: &Matrix) -> Option<Handle> {
        let (origin, tip) = (frame.apply([0.0; 3]), frame.apply(grip.axis));
        let axis: Vector = std::array::from_fn(|i| tip[i] - origin[i]);
        let long = axis.iter().map(|value| value * value).sum::<f64>().sqrt();
        Some(Handle {
            parts,
            control: self.controls[grip.control].name.clone()?,
            position: grip.position,
            min: grip.min,
            max: grip.max,
            turns: grip.turns,
            ratio: if grip.turns { grip.ratio } else { grip.ratio * long },
            pivot: frame.apply(grip.pivot).to_vec(),
            axis: axis.iter().map(|value| value / long).collect(),
        })
    }

    /// The body that a part moves with: the nearest one around it. What is in none stays with the ground, and so does a cord.
    fn body_of(&self, part: &str) -> usize {
        if self.cords.iter().any(|cord| cord.name == part) { 0 } else { self.carrier(part).unwrap_or(0) }
    }

    /// The body that carries what is at a path, if a joint moves it.
    pub fn carrier(&self, path: &str) -> Option<usize> {
        let around = self.bodies.iter().enumerate().skip(1).filter(|(_, body)| is_at(body, path));
        around.max_by_key(|(_, body)| body.len()).map(|(index, _)| index)
    }

    /// The same when the model's space is moved on.
    pub fn moved(&self, into: &Matrix) -> Self {
        Self { frame: into.then_inside(&self.frame), ..self.clone() }
    }

    pub fn encode(&self, w: &mut Writer) {
        let count = |w: &mut Writer, value: usize| w.u64(value as u64);
        w.list(&self.of.joints, |w, joint| {
            w.u8(match joint.kind {
                Kind::Turns => 0,
                Kind::Slides => 1,
                Kind::Holds => 2,
                Kind::Ball => 3,
            });
            count(w, joint.from);
            count(w, joint.to);
            point_out(w, &joint.at);
            point_out(w, &joint.axis);
            w.option(&joint.limits, |w, (least, most)| {
                w.f64(*least);
                w.f64(*most);
            });
            for by in [&joint.follows, &joint.heads] {
                w.option(by, |w, by| {
                    count(w, by.joint);
                    w.f64(by.ratio);
                    w.f64(by.from);
                });
            }
            w.u32(joint.order);
        });
        w.list(&self.controls, |w, control| {
            w.option(&control.name, |w, name| w.bytes(name.as_bytes()));
            w.f64(control.drawn);
            w.u8(u8::from(control.is_tied));
        });
        w.texts(&self.bodies);
        w.list(&self.held, |w, body| count(w, *body));
        w.list(&self.within, |w, body| count(w, *body));
        w.f64(self.millimetres);
        w.list(&self.set, |w, at| w.f64(*at));
        matrix_out(w, &self.frame);
        matrix_out(w, &self.drawn);
        w.list(&self.cords, |w, cord| {
            w.bytes(cord.name.as_bytes());
            cord.drawn.encode(w);
        });
        w.u8(u8::from(self.only_moves));
    }

    pub fn decode(r: &mut Reader<'_>) -> Option<Self> {
        let count = |r: &mut Reader<'_>| usize::try_from(r.u64()?).ok();
        let joints = r.list(70, |r| {
            let kind = match r.u8()? {
                0 => Kind::Turns,
                1 => Kind::Slides,
                2 => Kind::Holds,
                3 => Kind::Ball,
                _ => return None,
            };
            let (from, to, at, axis) = (count(r)?, count(r)?, point_in(r)?, point_in(r)?);
            let limits = r.option(|r| Some((r.f64()?, r.f64()?)))?;
            let by = |r: &mut Reader<'_>| r.option(|r| Some(Follows { joint: count(r)?, ratio: r.f64()?, from: r.f64()? }));
            Some(Joint { kind, from, to, at, axis, limits, follows: by(r)?, heads: by(r)?, order: r.u32()? })
        })?;
        let controls = r.list(10, |r| Some(Control { name: r.option(Reader::text)?, drawn: r.f64()?, is_tied: r.u8()? != 0 }))?;
        let bodies = r.texts()?;
        let (held, within) = (r.list(8, count)?, r.list(8, count)?);
        let millimetres = r.f64()?;
        let set = r.list(8, |r| r.f64())?;
        let (frame, drawn) = (matrix_in(r)?, matrix_in(r)?);
        let cords = r.list(100, |r| Some(Cord { name: r.text()?, drawn: DrawnTendon::decode(r, bodies.len())? }))?;
        let only_moves = r.u8()? != 0;
        // Everything below goes by these numbers without another look.
        let is_body = |body: &usize| *body < bodies.len();
        let is_joint = |by: &Option<Follows>| by.is_none_or(|by| by.joint < joints.len());
        let is_sound = joints.iter().all(|joint| is_body(&joint.from) && is_body(&joint.to) && is_joint(&joint.follows) && is_joint(&joint.heads))
            && held.iter().chain(&within).all(is_body)
            && within.len() == bodies.len()
            && controls.len() == joints.len()
            && set.len() == joints.len();
        is_sound.then(|| Self { of: Mechanism::new(joints, &held, &within), controls, bodies, held, within, millimetres, set, frame, drawn, cords, only_moves })
    }
}

/// A joint's slider, and what it is set to.
#[derive(uniffi::Record, Clone, Debug, PartialEq)]
pub struct JointValue {
    pub control: String,
    pub position: f64,
}

/// The joints of one thing in the scene.
#[derive(uniffi::Record, Clone)]
pub struct ItemPoses {
    /// Which one it is, as an instance says it is beside. `None` for the project's own model.
    pub item: Option<String>,
    pub poses: Arc<Poses>,
}

/// What a cord is drawn as with some values, instead of the mesh that was built. Its triangles are the same ones.
#[derive(uniffi::Record, Clone, Debug, PartialEq)]
pub struct CordShape {
    /// Its place in what [`Poses::cords`] gives.
    pub cord: u32,
    /// Laid out as in a part's mesh, in the part's own millimetres.
    pub vertices: Vec<u8>,
    pub edges: Vec<u8>,
}

/// What the joints make of any values, for a model as it was built with some. Nothing in it ever changes, so the thread that
/// draws asks it without waiting for a build, or for anybody else who asks.
#[derive(uniffi::Object)]
pub struct Poses {
    linkage: Arc<Linkage>,
    /// Whose joints they are. The drawing calls the parts of other things than the first by other names than their files do.
    item: Item,
    /// From the mechanism's space to what is drawn.
    frame: Matrix,
    back: Matrix,
    /// What takes each body from where the build has it to where it is drawn.
    home: Vec<Move>,
    /// For each cord the skin of each of its regions. Worked out when a hand first moves it.
    skins: Vec<OnceLock<Vec<Supple>>>,
}

impl Poses {
    /// `stands` is where the model stands. `None` where it is flattened, which has no way back.
    pub(crate) fn new(linkage: Arc<Linkage>, item: Item, stands: &Matrix) -> Option<Self> {
        let frame = stands.then_inside(&linkage.frame);
        let back = frame.inverse()?;
        let home = linkage.of.pose(&linkage.set).moves.iter().map(Move::back).collect();
        let skins = linkage.cords.iter().map(|_| OnceLock::new()).collect();
        Some(Self { linkage, item, frame, back, home, skins })
    }

    /// Where the joints are set with these values. What is not named stays as it was built.
    fn to(&self, values: &[JointValue]) -> Vec<f64> {
        let mut to = self.linkage.set.clone();
        for value in values.iter().filter(|value| value.position.is_finite()) {
            if let Some(joint) = self.joint(&value.control) {
                to[joint] = self.linkage.meant(joint, value.position);
            }
        }
        to
    }

    fn joint(&self, control: &str) -> Option<usize> {
        self.linkage.controls.iter().position(|known| known.name.as_deref() == Some(control))
    }

    /// What a part is called in its own file.
    fn own<'a>(&self, part: &'a str) -> Option<&'a str> {
        part.strip_prefix(&called(self.item, ""))
    }

    /// A move of the mechanism in another space, by the ways there and back.
    fn placed(by: &Move, into: &Matrix, back: &Matrix) -> Matrix {
        let [x, y, z] = by.turn;
        let row = |turn: Vector, along: f64| [turn[0], turn[1], turn[2], along];
        let own = Matrix([row(x, by.by[0]), row(y, by.by[1]), row(z, by.by[2]), [0.0, 0.0, 0.0, 1.0]]);
        into.then_inside(&own).then_inside(back)
    }
}

#[uniffi::export]
impl Poses {
    /// For each part by its name the number of the body that it moves with, and 0 for one that no joint moves.
    pub fn bodies(&self, parts: Vec<Option<String>>) -> Vec<u32> {
        parts.iter().map(|part| part.as_deref().and_then(|part| self.own(part)).map_or(0, |part| self.linkage.body_of(part) as u32)).collect()
    }

    /// Whether a slider of this name works a joint, so that a value of it is seen at once.
    pub fn works(&self, control: String) -> bool {
        self.joint(&control).is_some_and(|joint| self.linkage.range(joint).is_some())
    }

    /// Whether a value of a joint does nothing else than move parts, so that nothing has to be built before the hand lifts.
    pub fn only_moves(&self) -> bool {
        self.linkage.only_moves
    }

    /// How each body moves from where it was built to where these values put it: for each a 4×4, column by column. Empty when
    /// all of them are there already.
    pub fn moves(&self, values: Vec<JointValue>) -> Vec<f32> {
        let to = self.to(&values);
        if to == self.linkage.set {
            return Vec::new();
        }
        let posed = self.linkage.of.pose(&to);
        posed.moves.iter().zip(&self.home).flat_map(|(now, home)| Self::placed(&now.after(home), &self.frame, &self.back).to_columns_f32()).collect()
    }

    /// Which of these parts each region of each cord is. `None` where the drawing has it otherwise, and it waits for a build.
    pub fn cords(&self, parts: Vec<Option<String>>) -> Vec<Option<u32>> {
        let mut found = Vec::new();
        for cord in &self.linkage.cords {
            let own = |part: &Option<String>| part.as_deref().and_then(|part| self.own(part)) == Some(cord.name.as_str());
            let drawn: Vec<u32> = (0u32..).zip(&parts).filter(|(_, part)| own(part)).map(|(index, _)| index).collect();
            let count = cord.drawn.regions();
            found.extend((0..count).map(|region| drawn.get(region).copied().filter(|_| drawn.len() == count)));
        }
        found
    }

    /// The cords that these values give another shape than they were built with.
    pub fn shapes(&self, values: Vec<JointValue>) -> Vec<CordShape> {
        let to = self.to(&values);
        let (linkage, mut shapes) = (&self.linkage, Vec::new());
        let Some(back) = linkage.drawn.inverse().filter(|_| !linkage.cords.is_empty() && to != linkage.set) else { return shapes };
        let posed = linkage.of.pose(&to);
        let gone: Vec<Move> = posed.moves.iter().zip(&self.home).map(|(now, home)| now.after(home)).collect();
        let moves: Vec<Matrix> = gone.iter().map(|by| Self::placed(by, &linkage.drawn, &back)).collect();
        let mut first = 0;
        for (cord, skins) in linkage.cords.iter().zip(&self.skins) {
            if cord.drawn.bodies().any(|body| moves[body] != Matrix::IDENTITY) {
                let skins = skins.get_or_init(|| cord.drawn.at_rest().iter().map(|mesh| Supple::new(mesh, CREASE_COSINE)).collect());
                for ((index, skin), points) in (first..).zip(skins).zip(cord.drawn.follow(|body| moves[body], 0.0)) {
                    let (vertices, edges) = skin.at(&points);
                    shapes.push(CordShape { cord: index, vertices, edges });
                }
            }
            first += cord.drawn.regions() as u32;
        }
        shapes
    }

    /// A handle of the model as it is with these values: where its joint is, and the line that it goes about or along.
    pub fn handle(&self, built: Handle, values: Vec<JointValue>) -> Handle {
        let to = self.to(&values);
        if to == self.linkage.set {
            return built;
        }
        let Some(part) = built.parts.first() else { return built };
        let grips = self.linkage.grips(&self.linkage.of.pose(&to), &to);
        let near = grips.iter().filter(|grip| is_at(&self.linkage.bodies[grip.body], part));
        let grip = near.max_by_key(|grip| self.linkage.bodies[grip.body].len());
        grip.and_then(|grip| self.linkage.handle(grip, built.parts.clone(), &self.frame)).unwrap_or(built)
    }
}
