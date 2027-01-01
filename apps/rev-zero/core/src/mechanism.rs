//! How everything in a mechanism stands when some of its joints are set.
//!
//! A mechanism is bodies and the joints between them. The joints may go round in circles: a lid on two hinges, four bars, a
//! scissor lift, a piston on its crank. So what is asked is never where one joint puts one body, but where all the bodies are so
//! that every joint still holds.
//!
//! - **The joints that lead to the bodies** make a tree (`protocol/linkage.rs`), the most important first. Each of the others
//!   closes a circle, and is a condition on the tree.
//! - **Some joints follow.** In a circle only as many can be set as it has ways to move. The least important joints follow, and
//!   which ones these are is read from how the conditions change with each (`Loop::choose`).
//! - **The bodies go there step by step,** from where they are drawn. So a mechanism that could be put together in two ways
//!   stays in the one that was drawn, and where the parts cannot go on it stops, as the real one does.
//!
//! The search is not trusted. What it comes to is taken only if every joint then holds to [`TOGETHER`], measured anew from where
//! the bodies are (`apart`). Nothing here knows of USD. Lengths are in millimetres, and angles in degrees where they are given or
//! told.

use std::f64::consts::TAU;

use crate::protocol::linkage::{self, GROUND, Link};

pub type Vector = [f64; 3];

/// How far apart two sides of a joint may be, in millimetres: the play that a pin has in its hole. Two hinges that are drawn a
/// hair out of line still turn together, as real ones do. An angle counts as what it moves at the reach of its circle.
pub const TOGETHER: f64 = 0.2;
/// How near the search comes.
const SOLVED: f64 = 1e-10;
/// The longest step: degrees, and the share of a circle's reach.
const STEP: (f64, f64) = (4.0, 0.03);
/// A step is halved so many times before the mechanism counts as stopped.
const HALVINGS: u32 = 18;
/// What counts as no change, when a joint goes by a radian or by the reach of its circle: what the play takes up, in
/// millimetres, and as a share of the reach where all is small.
const NOTHING: (f64, f64) = (0.1, 2e-3);

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Kind {
    Turns,
    Slides,
    Holds,
    Ball,
}

/// What a joint goes by that follows another one: as far as the other goes, times `ratio`, and `from` more.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Follows {
    pub joint: usize,
    pub ratio: f64,
    pub from: f64,
}

/// A joint where the bodies are drawn. Body 0 is the ground.
#[derive(Clone, Debug, PartialEq)]
pub struct Joint {
    pub kind: Kind,
    /// The body that carries, and the one that moves.
    pub from: usize,
    pub to: usize,
    pub at: Vector,
    pub axis: Vector,
    pub limits: Option<(f64, f64)>,
    pub follows: Option<Follows>,
    /// Which way it sets out in a circle that is drawn flat or at its dead point, where the parts could go more than one way.
    /// It is heard for the first step and never again, so a number that is only about right will do.
    pub heads: Option<Follows>,
    /// What is set where several could be: the least comes first.
    pub order: u32,
}

/// Where a body went from where it is drawn: `turn` about the origin, and then `by`.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Move {
    pub turn: [Vector; 3],
    pub by: Vector,
}

impl Move {
    pub const NONE: Self = Self { turn: [[1.0, 0.0, 0.0], [0.0, 1.0, 0.0], [0.0, 0.0, 1.0]], by: [0.0; 3] };

    pub fn turned(&self, v: Vector) -> Vector {
        self.turn.map(|row| dot(row, v))
    }

    pub fn apply(&self, p: Vector) -> Vector {
        add(self.turned(p), self.by)
    }

    /// This one after `first`.
    pub fn after(&self, first: &Self) -> Self {
        let columns = transposed(&first.turn).map(|column| self.turned(column));
        Self { turn: transposed(&columns), by: self.apply(first.by) }
    }

    pub fn back(&self) -> Self {
        let turn = transposed(&self.turn);
        Self { turn, by: times(Self { turn, by: [0.0; 3] }.turned(self.by), -1.0) }
    }

    /// A turn about a line, in radians.
    fn about(at: Vector, axis: Vector, angle: f64) -> Self {
        let (sin, cos) = angle.sin_cos();
        let [x, y, z] = axis;
        let t = 1.0 - cos;
        let turn = [
            [t * x * x + cos, t * x * y - sin * z, t * x * z + sin * y],
            [t * x * y + sin * z, t * y * y + cos, t * y * z - sin * x],
            [t * x * z - sin * y, t * y * z + sin * x, t * z * z + cos],
        ];
        let moved = Self { turn, by: [0.0; 3] };
        Self { turn, by: less(at, moved.turned(at)) }
    }
}

fn dot(a: Vector, b: Vector) -> f64 {
    a[0] * b[0] + a[1] * b[1] + a[2] * b[2]
}

fn cross(a: Vector, b: Vector) -> Vector {
    [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]]
}

fn add(a: Vector, b: Vector) -> Vector {
    std::array::from_fn(|i| a[i] + b[i])
}

fn less(a: Vector, b: Vector) -> Vector {
    std::array::from_fn(|i| a[i] - b[i])
}

fn times(a: Vector, by: f64) -> Vector {
    a.map(|v| v * by)
}

fn length(a: Vector) -> f64 {
    dot(a, a).sqrt()
}

fn transposed(m: &[Vector; 3]) -> [Vector; 3] {
    std::array::from_fn(|row| std::array::from_fn(|column| m[column][row]))
}

/// Two ways that stand square to this one and to each other.
fn across(axis: Vector) -> [Vector; 2] {
    let least = (0..3).min_by(|a, b| axis[*a].abs().total_cmp(&axis[*b].abs())).unwrap_or(0);
    let mut other = [0.0; 3];
    other[least] = 1.0;
    let one = cross(axis, other);
    let one = times(one, 1.0 / length(one));
    [one, cross(axis, one)]
}

/// How each joint of the tree stands: a number for one that turns (radians) or slides, and a turn for a ball.
#[derive(Clone, Debug)]
struct Stand {
    at: Vec<f64>,
    balls: Vec<[Vector; 3]>,
    /// Where that puts the bodies.
    moves: Vec<Move>,
}

/// A number that the search may change: a joint of the tree, and for a ball the axis that it turns about.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
struct Free {
    joint: usize,
    ball: Option<usize>,
}

/// Joints that depend on each other: those that close circles which share a joint, and every joint in these.
#[derive(Clone, Debug)]
pub struct Loop {
    /// The joints that close the circles.
    closing: Vec<usize>,
    /// The joints that follow another one in here.
    coupled: Vec<usize>,
    /// What the search works out.
    found: Vec<Free>,
    /// The joints that can be set.
    pub set: Vec<usize>,
    /// How large it is, in millimetres.
    reach: f64,
    /// In how many ways it can still move by itself when all of `set` stand still, as a rod between two balls spins.
    pub idle: usize,
}

/// Why a mechanism does not get to where it was set.
#[derive(Clone, Copy, Debug, PartialEq)]
pub enum Stop {
    /// A joint that follows is at its end.
    AtEnd(usize),
    /// The parts do not reach any further.
    Reach,
}

#[derive(Clone, Debug)]
pub struct Posed {
    pub moves: Vec<Move>,
    /// Where each joint is, in degrees or millimetres. `None` for one that has no number.
    pub positions: Vec<Option<f64>>,
    /// The loops that stopped on the way, by their place in [`Mechanism::loops`], and why.
    pub stopped: Vec<(usize, Stop)>,
    stand: Stand,
}

/// How a body moves when a joint is set a little further.
#[derive(Clone, Copy, Debug, PartialEq)]
pub enum Going {
    /// About a line, by so many degrees for each step.
    Turns { at: Vector, axis: Vector, ratio: f64 },
    /// Along a way, by so many millimetres for each step.
    Slides { axis: Vector, ratio: f64 },
}

#[derive(Clone, Debug)]
pub struct Mechanism {
    pub joints: Vec<Joint>,
    /// The joint that each body hangs on.
    tree: Vec<Option<Link>>,
    /// The bodies, each after the one that carries it.
    bodies: Vec<usize>,
    /// The joints that lead to no body.
    closing: Vec<usize>,
    pub loops: Vec<Loop>,
}

/// The joint that a body hangs on for want of one of its own.
const NESTED: usize = usize::MAX;

impl Mechanism {
    /// `held` are bodies that stay where they are, and `within` is for each body the one that it is drawn inside of, which carries
    /// it when no joint does.
    pub fn new(joints: Vec<Joint>, held: &[usize], within: &[usize]) -> Self {
        let count = within.len().max(1);
        let mut tree: Vec<Option<Link>> = vec![None; count];
        for body in held {
            linkage::link(&mut tree, GROUND, *body, NESTED);
        }
        let mut order: Vec<usize> = (0..joints.len()).collect();
        // What holds fast moves nothing, so it never has to follow.
        order.sort_by_key(|index| (joints[*index].kind != Kind::Holds, joints[*index].order, *index));
        let mut closing = Vec::new();
        for index in order {
            if !linkage::link(&mut tree, joints[index].from, joints[index].to, index) {
                closing.push(index);
            }
        }
        // Of what hangs together and not yet on the ground, the first one carries the others.
        for body in 1..count {
            if linkage::root(&tree, body) != GROUND {
                linkage::link(&mut tree, within[body], body, NESTED);
            }
        }
        let mut bodies = Vec::with_capacity(count);
        let mut depth: Vec<(usize, usize)> = (0..count).map(|body| (way_down(&tree, body).len(), body)).collect();
        depth.sort_unstable();
        bodies.extend(depth.into_iter().map(|(_, body)| body));
        let mut all = Self { joints, tree, bodies, closing, loops: Vec::new() };
        all.loops = all.find_loops();
        all
    }

    fn start(&self) -> Stand {
        Stand {
            at: vec![0.0; self.joints.len()],
            balls: vec![Move::NONE.turn; self.joints.len()],
            moves: vec![Move::NONE; self.tree.len()],
        }
    }

    /// Whether the joint leads to a body, and does not close a circle.
    fn leads(&self, joint: usize) -> bool {
        self.tree.iter().flatten().any(|link| link.joint == joint)
    }

    fn find_loops(&self) -> Vec<Loop> {
        // The joints in the circle that each one closes: the ways down from its two sides, without what they share.
        let mut groups: Vec<(Vec<usize>, Vec<usize>)> = Vec::new();
        for joint in &self.closing {
            let [from, to] = [self.joints[*joint].from, self.joints[*joint].to].map(|body| way_down(&self.tree, body));
            let inside = from.iter().filter(|one| !to.contains(one)).chain(to.iter().filter(|one| !from.contains(one)));
            let mut inside: Vec<usize> = inside.copied().filter(|one| *one != NESTED).collect();
            // What one of them follows says where the circle stands, wherever it is itself.
            let (mut closes, mut at) = (vec![*joint], 0);
            while let Some(one) = closes.iter().chain(&inside).nth(at).copied() {
                at += 1;
                let Some(by) = self.joints[one].follows.map(|by| by.joint) else { continue };
                if self.leads(by) && !inside.contains(&by) {
                    inside.push(by);
                } else if !self.leads(by) && !closes.contains(&by) {
                    closes.push(by);
                    at = 0;
                }
            }
            groups.push((closes, inside));
        }
        // Two that share a joint are one.
        let share = |one: &[usize], other: &[usize]| one.iter().any(|a| self.joints[*a].kind != Kind::Holds && other.contains(a));
        let tied = |one: &(Vec<usize>, Vec<usize>), other: &(Vec<usize>, Vec<usize>)| share(&one.0, &other.0) || share(&one.1, &other.1);
        let mut at = 0;
        while at < groups.len() {
            let with = (at + 1..groups.len()).find(|other| tied(&groups[at], &groups[*other]));
            match with {
                Some(other) => {
                    let (closing, inside) = groups.remove(other);
                    for one in closing {
                        if !groups[at].0.contains(&one) {
                            groups[at].0.push(one);
                        }
                    }
                    for one in inside {
                        if !groups[at].1.contains(&one) {
                            groups[at].1.push(one);
                        }
                    }
                    at = 0;
                }
                None => at += 1,
            }
        }
        groups.into_iter().filter_map(|(closing, inside)| self.a_loop(closing, inside)).collect()
    }

    fn a_loop(&self, mut closing: Vec<usize>, mut inside: Vec<usize>) -> Option<Loop> {
        closing.sort_unstable();
        inside.retain(|joint| self.joints[*joint].kind != Kind::Holds);
        if inside.is_empty() {
            return None;
        }
        inside.sort_by_key(|joint| (self.joints[*joint].order, *joint));
        let coupled: Vec<usize> = closing.iter().chain(&inside).copied().filter(|one| self.joints[*one].follows.is_some()).collect();
        let places = closing.iter().chain(&inside).map(|joint| self.joints[*joint].at);
        let (low, high) = places.fold(([f64::INFINITY; 3], [f64::NEG_INFINITY; 3]), |(low, high), at| {
            (std::array::from_fn(|i| low[i].min(at[i])), std::array::from_fn(|i| high[i].max(at[i])))
        });
        let mut own = Loop { closing, coupled, found: Vec::new(), set: Vec::new(), reach: length(less(high, low)).max(1.0), idle: 0 };
        self.choose(&mut own, &inside);
        Some(own)
    }

    /// Which joints follow: the least important that change what has to hold, until no other one changes more of it.
    fn choose(&self, own: &mut Loop, inside: &[usize]) {
        let balls = inside.iter().filter(|joint| self.joints[**joint].kind == Kind::Ball);
        let mut free: Vec<Free> = balls.flat_map(|joint| (0..3).map(|axis| Free { joint: *joint, ball: Some(axis) })).collect();
        let count = free.len();
        free.extend(inside.iter().rev().filter(|joint| self.joints[**joint].kind != Kind::Ball).map(|joint| Free { joint: *joint, ball: None }));
        // Drawn flat or at its dead point a mechanism seems to have more ways to move than it has. A little further on it
        // shows them as they are, so it is asked at a few other places too, and the one that says most is heard.
        let mut best = self.independent(own, &free, &self.start());
        own.found = free.clone();
        for try_ in 1..=4_u32 {
            let mut next = self.start();
            for (index, one) in free.iter().enumerate().filter(|(_, one)| one.ball.is_none()) {
                // Not the same for all, or what is alike would stay alike.
                let by = f64::from(try_) * [1.0, -0.63, 0.41, -0.87, 0.74, -0.29, 0.58][index % 7];
                next.at[one.joint] = if self.joints[one.joint].kind == Kind::Turns { (2.0 * by).to_radians() } else { 0.02 * by * own.reach };
            }
            self.place(&mut next);
            if self.settle(own, &mut next) {
                let now = self.independent(own, &free, &next);
                if now.len() > best.len() {
                    best = now;
                }
            }
        }
        own.set = free.iter().enumerate().filter(|(at, one)| one.ball.is_none() && !best.contains(at)).map(|(_, one)| one.joint).collect();
        own.set.reverse();
        own.idle = count - best.iter().filter(|at| **at < count).count();
        // A ball is never set, so its turns are always found, whether they are needed or not.
        own.found = free.iter().enumerate().filter(|(at, one)| one.ball.is_some() || best.contains(at)).map(|(_, one)| *one).collect();
    }

    /// The first numbers that each change what has to hold in a way that those before do not.
    fn independent(&self, own: &Loop, free: &[Free], stand: &Stand) -> Vec<usize> {
        let (_, columns) = self.conditions(own, free, stand, true);
        let nothing = NOTHING.0.min(NOTHING.1 * own.reach);
        let (mut basis, mut chosen): (Vec<Vec<f64>>, Vec<usize>) = (Vec::new(), Vec::new());
        for (index, mut column) in columns.into_iter().enumerate() {
            if self.joints[free[index].joint].kind == Kind::Slides {
                column.iter_mut().for_each(|value| *value *= own.reach);
            }
            // Twice, because once loses digits.
            for _ in 0..2 {
                for one in &basis {
                    let by: f64 = one.iter().zip(&column).map(|(a, b)| a * b).sum();
                    column.iter_mut().zip(one).for_each(|(value, one)| *value -= by * one);
                }
            }
            let left = size(&column);
            if left > nothing {
                column.iter_mut().for_each(|value| *value /= left);
                basis.push(column);
                chosen.push(index);
            }
        }
        chosen
    }

    /// Where the bodies are as the joints stand.
    fn place(&self, stand: &mut Stand) {
        for body in &self.bodies {
            let Some(link) = self.tree[*body] else { continue };
            let carrier = stand.moves[link.from];
            stand.moves[*body] = if link.joint == NESTED { carrier } else { carrier.after(&self.own(link, stand)) };
        }
        for joint in &self.closing {
            stand.at[*joint] = self.closes_at(*joint, stand);
        }
    }

    /// What a joint does to the body that hangs on it, where both are drawn.
    fn own(&self, link: Link, stand: &Stand) -> Move {
        let joint = &self.joints[link.joint];
        let own = match joint.kind {
            Kind::Turns => Move::about(joint.at, joint.axis, stand.at[link.joint]),
            Kind::Slides => Move { by: times(joint.axis, stand.at[link.joint]), ..Move::NONE },
            Kind::Holds => Move::NONE,
            Kind::Ball => {
                let turn = Move { turn: stand.balls[link.joint], by: [0.0; 3] };
                Move { by: less(joint.at, turn.turned(joint.at)), ..turn }
            }
        };
        if link.is_reversed { own.back() } else { own }
    }

    /// What has to be nothing for the circles to be closed, and with `is_asked` how each number changes it.
    fn conditions(&self, own: &Loop, free: &[Free], stand: &Stand, is_asked: bool) -> (Vec<f64>, Vec<Vec<f64>>) {
        let mut off = Vec::new();
        let mut columns = vec![Vec::new(); if is_asked { free.len() } else { 0 }];
        for index in &own.closing {
            let joint = &self.joints[*index];
            let sides = [joint.from, joint.to];
            let [a, b] = sides.map(|body| stand.moves[body]);
            let [pa, pb] = [a.apply(joint.at), b.apply(joint.at)];
            let ways = across(joint.axis);
            let apart = less(pa, pb);
            // How each number moves the one side and the other: a turn and a place that it is about.
            let mut screws = Vec::new();
            if is_asked {
                for one in free {
                    screws.push(sides.map(|body| self.screw(*one, body, stand)));
                }
            }
            let speed = |screw: &Option<(Vector, Vector)>, at: Vector| screw.map_or([0.0; 3], |(turn, by)| add(cross(turn, at), by));
            let spin = |screw: &Option<(Vector, Vector)>, v: Vector| screw.map_or([0.0; 3], |(turn, _)| cross(turn, v));
            let meet = |off: &mut Vec<f64>, columns: &mut Vec<Vec<f64>>| {
                off.extend(apart);
                for (column, [one, other]) in columns.iter_mut().zip(&screws) {
                    column.extend(less(speed(one, pa), speed(other, pb)));
                }
            };
            let point = |v: Vector, off: &mut Vec<f64>, columns: &mut Vec<Vec<f64>>| {
                let [va, vb] = [a.turned(v), b.turned(v)];
                off.extend(times(less(va, vb), own.reach));
                for (column, [one, other]) in columns.iter_mut().zip(&screws) {
                    column.extend(times(less(spin(one, va), spin(other, vb)), own.reach));
                }
            };
            match joint.kind {
                Kind::Ball => meet(&mut off, &mut columns),
                Kind::Turns => {
                    meet(&mut off, &mut columns);
                    point(joint.axis, &mut off, &mut columns);
                }
                Kind::Holds => {
                    meet(&mut off, &mut columns);
                    ways.into_iter().for_each(|way| point(way, &mut off, &mut columns));
                }
                Kind::Slides => {
                    ways.into_iter().for_each(|way| point(way, &mut off, &mut columns));
                    for way in ways {
                        let along = a.turned(way);
                        off.push(dot(along, apart));
                        for (column, [one, other]) in columns.iter_mut().zip(&screws) {
                            column.push(dot(spin(one, along), apart) + dot(along, less(speed(one, pa), speed(other, pb))));
                        }
                    }
                }
            }
        }
        for index in &own.coupled {
            let Some(by) = self.joints[*index].follows else { continue };
            // A turn counts as what it moves at the reach, as above.
            let weight = |joint: usize| if self.joints[joint].kind == Kind::Turns { own.reach } else { 1.0 };
            let ratio = by.ratio * self.unit(*index) / self.unit(by.joint);
            off.push(weight(*index) * (stand.at[*index] - ratio * stand.at[by.joint] - by.from * self.unit(*index)));
            for (column, one) in columns.iter_mut().zip(free) {
                column.push(weight(*index) * (self.rate(*index, *one, stand) - ratio * self.rate(by.joint, *one, stand)));
            }
        }
        (off, columns)
    }

    /// What a step of its number is in the units in which it is worked out.
    fn unit(&self, joint: usize) -> f64 {
        if self.joints[joint].kind == Kind::Turns { 1_f64.to_radians() } else { 1.0 }
    }

    /// How a number moves a body: how it turns it, and how fast it takes what is at the origin. `None` when it does not.
    fn screw(&self, free: Free, body: usize, stand: &Stand) -> Option<(Vector, Vector)> {
        let mut at = body;
        loop {
            let link = self.tree[at]?;
            if link.joint == free.joint {
                let joint = &self.joints[free.joint];
                // Both sides of a joint have its place and its axis where they are, so either will do. A ball turns with its carrier.
                let carrier = stand.moves[if link.is_reversed { at } else { link.from }];
                let sign = if link.is_reversed { -1.0 } else { 1.0 };
                let place = carrier.apply(joint.at);
                return Some(match (joint.kind, free.ball) {
                    (Kind::Slides, _) => ([0.0; 3], times(carrier.turned(joint.axis), sign)),
                    (Kind::Ball, Some(axis)) => {
                        let mut way = [0.0; 3];
                        way[axis] = sign;
                        let way = carrier.turned(way);
                        (way, cross(place, way))
                    }
                    _ => {
                        let way = times(carrier.turned(joint.axis), sign);
                        (way, cross(place, way))
                    }
                });
            }
            at = link.from;
        }
    }

    /// Looks for the numbers that close the circles, from where they are. Whether it found them.
    fn settle(&self, own: &Loop, stand: &mut Stand) -> bool {
        let mut last = f64::INFINITY;
        for _ in 0..24 {
            let (off, columns) = self.conditions(own, &own.found, stand, true);
            let now = size(&off);
            if !now.is_finite() {
                return false;
            }
            if now <= SOLVED * own.reach.max(1.0) {
                break;
            }
            // It either gets there fast or not at all.
            if now > 4.0 * last.max(TOGETHER) {
                return false;
            }
            last = now;
            let Some(step) = least(&columns, &off) else { break };
            // What the play has to take up is left, and no step takes it away.
            if step.iter().zip(&columns).all(|(by, column)| by.abs() * size(column) <= SOLVED * own.reach) {
                break;
            }
            for (free, by) in own.found.iter().zip(step) {
                match free.ball {
                    None => stand.at[free.joint] -= by,
                    Some(axis) => {
                        let mut way = [0.0; 3];
                        way[axis] = 1.0;
                        let more = Move::about([0.0; 3], way, -by).after(&Move { turn: stand.balls[free.joint], by: [0.0; 3] });
                        stand.balls[free.joint] = straight(more.turn);
                    }
                }
            }
            self.place(stand);
        }
        self.apart(own, stand) <= TOGETHER
    }

    /// How far the two sides of any joint that closes a circle are apart, measured from where the bodies are and nothing else.
    fn apart(&self, own: &Loop, stand: &Stand) -> f64 {
        self.conditions(own, &[], stand, false).0.into_iter().map(f64::abs).fold(0.0, f64::max)
    }

    /// Where a joint that closes a circle stands, by where its two bodies are. Turns are counted on from where it was.
    fn closes_at(&self, index: usize, stand: &Stand) -> f64 {
        let joint = &self.joints[index];
        let [a, b] = [joint.from, joint.to].map(|body| stand.moves[body]);
        match joint.kind {
            Kind::Turns => {
                let [way, _] = across(joint.axis);
                let (from, to) = (a.turned(way), b.turned(way));
                let angle = dot(a.turned(joint.axis), cross(from, to)).atan2(dot(from, to));
                angle + ((stand.at[index] - angle) / TAU).round() * TAU
            }
            Kind::Slides => dot(a.turned(joint.axis), less(b.apply(joint.at), a.apply(joint.at))),
            Kind::Holds | Kind::Ball => 0.0,
        }
    }

    /// How a number that the search may change moves a joint.
    fn rate(&self, index: usize, free: Free, stand: &Stand) -> f64 {
        if self.leads(index) {
            return if free.joint == index && free.ball.is_none() { 1.0 } else { 0.0 };
        }
        let joint = &self.joints[index];
        let still = ([0.0; 3], [0.0; 3]);
        let [one, other] = [joint.from, joint.to].map(|body| self.screw(free, body, stand).unwrap_or(still));
        let [a, b] = [joint.from, joint.to].map(|body| stand.moves[body]);
        let axis = a.turned(joint.axis);
        if joint.kind == Kind::Turns {
            return dot(axis, less(other.0, one.0));
        }
        let (pa, pb) = (a.apply(joint.at), b.apply(joint.at));
        let speed = |screw: (Vector, Vector), at: Vector| add(cross(screw.0, at), screw.1);
        dot(cross(one.0, axis), less(pb, pa)) + dot(axis, less(speed(other, pb), speed(one, pa)))
    }

    /// The first joint of the circle that follows and is beyond its end.
    fn beyond(&self, own: &Loop, stand: &Stand) -> Option<usize> {
        let is_beyond = |joint: usize, at: f64| self.joints[joint].limits.is_some_and(|(least, most)| at < least - 1e-6 || at > most + 1e-6);
        let found = own.found.iter().filter(|free| free.ball.is_none()).map(|free| free.joint);
        found.chain(own.closing.iter().copied()).find(|joint| is_beyond(*joint, stand.at[*joint] / self.unit(*joint)))
    }

    /// Takes a loop from where it is drawn to where its joints are set, or as far as it goes. Gives how far, from 0 to 1.
    fn walk(&self, own: &Loop, stand: &mut Stand, to: &[f64]) -> (f64, Option<Stop>) {
        let target: Vec<f64> = own.set.iter().map(|joint| to[*joint] * self.unit(*joint)).collect();
        let steps = own.set.iter().zip(&target).map(|(joint, target)| match self.joints[*joint].kind {
            Kind::Turns => target.abs() / STEP.0.to_radians(),
            _ => target.abs() / (STEP.1 * own.reach),
        });
        let longest = 1.0 / steps.fold(1.0, f64::max);
        let (mut gone, mut step) = (0.0_f64, longest);
        // Where it came from, so that the next step starts where it is heading.
        let mut before: Option<(f64, Stand)> = None;
        if !self.settle(own, stand) {
            return (0.0, Some(Stop::Reach));
        }
        while gone < 1.0 {
            let next_gone = if gone + step > 1.0 - 1e-12 { 1.0 } else { gone + step };
            let mut next = stand.clone();
            if let Some((then, old)) = &before {
                let more = (next_gone - gone) / (gone - then);
                for free in own.found.iter().filter(|free| free.ball.is_none()) {
                    next.at[free.joint] += more * (stand.at[free.joint] - old.at[free.joint]);
                }
            } else {
                for free in own.found.iter().filter(|free| free.ball.is_none()) {
                    let Some(heads) = self.joints[free.joint].heads else { continue };
                    let Some(leader) = own.set.iter().position(|joint| *joint == heads.joint) else { continue };
                    let gone = (next_gone - gone) * target[leader] / self.unit(heads.joint);
                    next.at[free.joint] += gone * heads.ratio * self.unit(free.joint);
                }
            }
            own.set.iter().zip(&target).for_each(|(joint, target)| next.at[*joint] = next_gone * target);
            self.place(&mut next);
            let stops = if self.settle(own, &mut next) && self.is_near(own, stand, &next) {
                self.beyond(own, &next).map(Stop::AtEnd)
            } else {
                Some(Stop::Reach)
            };
            if let Some(stop) = stops {
                step = (next_gone - gone) / 2.0;
                if step < longest / f64::from(1_u32 << HALVINGS) {
                    return (gone, Some(stop));
                }
                continue;
            }
            before = Some((gone, std::mem::replace(stand, next)));
            gone = next_gone;
            step = (step * 2.0).min(longest);
        }
        (1.0, None)
    }

    /// Whether what was found is the next place on the way, and not another way to put the same parts together.
    fn is_near(&self, own: &Loop, from: &Stand, to: &Stand) -> bool {
        own.found.iter().filter(|free| free.ball.is_none()).all(|free| {
            let gone = (to.at[free.joint] - from.at[free.joint]).abs();
            match self.joints[free.joint].kind {
                Kind::Turns => gone <= 25_f64.to_radians(),
                _ => gone <= 0.25 * own.reach,
            }
        })
    }

    /// Where everything is when the joints are set to `to`, in degrees or millimetres. Of joints that follow it is not heard.
    pub fn pose(&self, to: &[f64]) -> Posed {
        let mut stand = self.start();
        let mut stopped = Vec::new();
        for (index, own) in self.loops.iter().enumerate() {
            let (_, stop) = self.walk(own, &mut stand, to);
            stopped.extend(stop.map(|stop| (index, stop)));
        }
        self.rest(&mut stand, to);
        let positions = (0..self.joints.len()).map(|joint| match self.joints[joint].kind {
            Kind::Holds | Kind::Ball => None,
            _ => Some(stand.at[joint] / self.unit(joint)),
        });
        Posed { positions: positions.collect(), moves: stand.moves.clone(), stopped, stand }
    }

    /// Sets the joints that are in no loop, and puts everything where that takes it.
    fn rest(&self, stand: &mut Stand, to: &[f64]) {
        for joint in (0..self.joints.len()).filter(|joint| self.leads(*joint) && !self.is_found(*joint)) {
            stand.at[joint] = self.set_to(joint, to, stand) * self.unit(joint);
        }
        self.place(stand);
    }

    /// Whether a loop says where a joint is.
    fn is_found(&self, joint: usize) -> bool {
        self.loops.iter().any(|own| own.found.iter().any(|free| free.joint == joint) || own.set.contains(&joint) || own.closing.contains(&joint))
    }

    /// How a body moves from where it is when a joint is set a little further. `None` when it stays.
    pub fn going(&self, posed: &Posed, to: &[f64], joint: usize, body: usize) -> Option<Going> {
        let step = if self.joints[joint].kind == Kind::Turns { 0.02 } else { 1e-4 * self.loop_of(joint).map_or(10.0, |own| own.reach) };
        // At an end it only goes back.
        [step, -step].into_iter().find_map(|step| {
            let mut stand = posed.stand.clone();
            let own = self.loops.iter().find(|own| own.set.contains(&joint));
            if let Some(own) = own {
                stand.at[joint] += step * self.unit(joint);
                self.place(&mut stand);
                if !self.settle(own, &mut stand) {
                    return None;
                }
            }
            let mut to = to.to_vec();
            to[joint] += step;
            self.rest(&mut stand, &to);
            let went = stand.moves[body].after(&posed.moves[body].back());
            let [x, y, z] = went.turn;
            // Small enough that the turn is its own sine.
            let turn: Vector = [z[1] - y[2], x[2] - z[0], y[0] - x[1]].map(|v| v / 2.0);
            let angle = length(turn);
            if angle > 1e-7 {
                let axis = times(turn, step.signum() / angle);
                // What stays on the line: the move without what goes along it is the turn's alone.
                let by = less(went.by, times(axis, dot(axis, went.by)));
                let at = add(times(by, 0.5), times(cross(turn, by), 0.5 / (angle * (angle / 2.0).tan())));
                return Some(Going::Turns { at, axis, ratio: angle.to_degrees() / step.abs() });
            }
            let far = length(went.by);
            (far > 1e-9).then(|| Going::Slides { axis: times(went.by, step.signum() / far), ratio: far / step.abs() })
        })
    }

    /// The joint that a body hangs on, whether that is the other way round, and what it hangs on.
    pub fn hangs(&self, body: usize) -> Option<(Option<usize>, bool, usize)> {
        self.tree[body].map(|link| ((link.joint != NESTED).then_some(link.joint), link.is_reversed, link.from))
    }

    /// Where a joint outside all circles is set to, with what it follows. One in a circle stands where that put it.
    fn set_to(&self, joint: usize, to: &[f64], stand: &Stand) -> f64 {
        let (mut at, mut sum, mut ratio) = (joint, 0.0, 1.0);
        for _ in 0..=self.joints.len() {
            let Some(by) = self.joints[at].follows else { return sum + ratio * to[at] };
            sum += ratio * by.from;
            ratio *= by.ratio;
            at = by.joint;
            if self.is_found(at) {
                return sum + ratio * stand.at[at] / self.unit(at);
            }
        }
        // They follow each other in a circle, and nothing says where that is.
        0.0
    }

    /// The loop that a joint is part of.
    pub fn loop_of(&self, joint: usize) -> Option<&Loop> {
        self.loops.iter().find(|own| own.set.contains(&joint) || own.closing.contains(&joint) || own.found.iter().any(|free| free.joint == joint))
    }

    /// Whether a joint can be set: it has a number, and neither a circle nor another joint says what it is.
    pub fn is_set(&self, joint: usize) -> bool {
        let own = &self.joints[joint];
        let is_free = matches!(own.kind, Kind::Turns | Kind::Slides) && own.follows.is_none() && self.leads(joint);
        is_free && self.loops.iter().all(|own| own.found.iter().all(|free| free.joint != joint))
    }

    /// How far a joint can go to either side when it is the only one of its loop that can be set. Otherwise its own limits.
    pub fn range(&self, joint: usize) -> Option<(f64, f64)> {
        let limits = self.joints[joint].limits;
        let Some(own) = self.loops.iter().find(|own| own.set == [joint]) else { return limits };
        let (least, most) = limits.or((self.joints[joint].kind == Kind::Turns).then_some((-180.0, 180.0)))?;
        let end = |end: f64| {
            let mut to = vec![0.0; self.joints.len()];
            to[joint] = end;
            let (gone, stop) = self.walk(own, &mut self.start(), &to);
            // A hair before the end, so that it can be set there.
            if stop.is_some() { (gone * end * 1_000.0).trunc() / 1_000.0 } else { end }
        };
        // Limits that leave out where it is drawn say nothing of the way there.
        if least > 0.0 || most < 0.0 { Some((least, most)) } else { Some((end(least), end(most))) }
    }

    /// The bodies that a joint moves.
    pub fn is_moved_by(&self, body: usize, joint: usize) -> bool {
        way_down(&self.tree, body).contains(&joint)
    }
}

/// The joints that a body hangs on, one after the other.
fn way_down(tree: &[Option<Link>], body: usize) -> Vec<usize> {
    let (mut at, mut joints) = (body, Vec::new());
    for _ in 0..tree.len() {
        let Some(link) = tree[at] else { break };
        joints.push(link.joint);
        at = link.from;
    }
    joints
}

fn size(all: &[f64]) -> f64 {
    all.iter().map(|value| value * value).sum::<f64>().sqrt()
}

/// A turn without what rounding made of it.
fn straight(turn: [Vector; 3]) -> [Vector; 3] {
    let x = times(turn[0], 1.0 / length(turn[0]));
    let y = less(turn[1], times(x, dot(x, turn[1])));
    let y = times(y, 1.0 / length(y));
    [x, y, cross(x, y)]
}

/// The smallest step that takes away as much of `off` as the columns can.
fn least(columns: &[Vec<f64>], off: &[f64]) -> Option<Vec<f64>> {
    let count = columns.len();
    let scale = columns.iter().map(|column| size(column)).fold(0.0, f64::max);
    if scale <= 0.0 {
        return None;
    }
    let of = |a: &[f64], b: &[f64]| a.iter().zip(b).map(|(a, b)| a * b).sum::<f64>();
    let mut rows: Vec<Vec<f64>> = (0..count)
        .map(|i| {
            let mut row: Vec<f64> = (0..count).map(|j| of(&columns[i], &columns[j])).collect();
            // Keeps what changes nothing where it is.
            row[i] += 1e-12 * scale * scale;
            row.push(of(&columns[i], off));
            row
        })
        .collect();
    for i in 0..count {
        let most = (i..count).max_by(|a, b| rows[*a][i].abs().total_cmp(&rows[*b][i].abs()))?;
        rows.swap(i, most);
        let head = rows[i].clone();
        if head[i].abs() <= f64::MIN_POSITIVE {
            return None;
        }
        for row in rows.iter_mut().skip(i + 1) {
            let by = row[i] / head[i];
            row.iter_mut().zip(&head).skip(i).for_each(|(value, head)| *value -= by * head);
        }
    }
    let mut step = vec![0.0; count];
    for i in (0..count).rev() {
        let sum: f64 = (i + 1..count).map(|j| rows[i][j] * step[j]).sum();
        step[i] = (rows[i][count] - sum) / rows[i][i];
    }
    step.iter().all(|value| value.is_finite()).then_some(step)
}
