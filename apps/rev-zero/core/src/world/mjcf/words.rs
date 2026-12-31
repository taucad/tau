//! What parts are in MuJoCo's words. MuJoCo has joints, ties, tendons and motors, and a model has parts, so this looks for
//! the ones that are such a thing. What is none of them is not taken, and it says which.
//!
//! Nothing here decides: what is found is said as parts again and held against the model by `laws/same.rs`, which is proved.
//! So a mistake here refuses a model, and never loses a part of one or changes it.

mod matter;

use std::sync::Arc;

use super::takes::TAKES;
use crate::laws::check::check;
use crate::laws::same::differs;
use crate::laws::{Curve, Live, Measure, Model, Needs, Part, Prim, Region, Shape, Signal, Step, Term, hand};
use crate::world::muscle::{Muscle, Numbers};
use crate::world::parts::{Names, driven, parts};
use crate::world::pose::{Pose, Vector};
use crate::world::refusal::{NotTaken, Refusal};
use crate::world::{BodyPoint, Breaks, Course, Drive, FAR, Form, Guide, GuideKind, Hold, Joint, Kind, Motion, Pair, Pull, PullOn, Route, Servo, Strand, Tendon, Tie, World};

/// The ways of a frame in another that are held, a bit for each.
type Ways = u8;
const PLACE: Ways = 0b00_0111;
const ALL: Ways = 0b11_1111;
/// All but the turn about X, and all but the shift along it.
const TURNS: Ways = ALL & !(1 << 3);
const SLIDES: Ways = ALL & !1;

/// Two frames of which some ways are held at nought.
struct Held {
    a: u32,
    b: u32,
    ways: Ways,
    /// The first part that says so.
    part: u32,
    /// It can let go.
    breaks: Option<Breaks>,
}

/// What a number that the model keeps is for.
#[derive(Clone, Copy, PartialEq)]
enum Kept {
    Nothing,
    /// How far something has yielded, and the effort at which it does.
    Yields(f64),
    /// What a measure is at rest.
    AtRest,
}

/// What a part acts on.
#[derive(Clone, Copy, PartialEq)]
enum On {
    Joint(usize),
    Tendon(usize),
}

/// What is known of a spring, a damper and a motor on one thing.
#[derive(Clone, Copy, Default)]
struct Law {
    stiffness: f64,
    damping: f64,
    rest: Option<[f64; 2]>,
    most: Option<f64>,
    speed: f64,
    yields: Option<f64>,
}

struct Finder<'a> {
    model: &'a Model,
    names: &'a Names,
    /// Of each frame, the loose one that it stands still in.
    bodies: Vec<u32>,
    /// The frame of each body.
    loose: Vec<u32>,
    /// The loose frames that nothing is in, and the joint that moves each. Another goes on from there.
    between: Vec<(u32, Option<usize>)>,
    /// Of each frame, whether something sets where it is.
    kinds: Vec<Kind>,
    kept: Vec<Kept>,
    /// The way that each joint leaves free.
    ways: Vec<Option<Prim>>,
    /// What each tendon is the length of.
    lengths: Vec<Measure>,
    laws: Vec<(On, Law)>,
    /// By their first part, because the ties of a model keep their order.
    ties: Vec<(u32, Tie)>,
    pulls: Vec<(u32, Pull)>,
    servos: Vec<(u32, Servo)>,
    out: World,
    left: Vec<NotTaken>,
}

/// Every part of a model as one of MuJoCo's words.
///
/// # Errors
/// When a part is none of them, or cannot be read at all.
pub fn words(model: &Model, names: &Names) -> Result<World, Refusal> {
    let all: Vec<Part> = model.all_parts().cloned().collect();
    let unfit = check(&all, |prim| model.dim(prim));
    Refusal::unless_none(unfit.into_iter().map(|one| NotTaken::Unfit { name: names.of(one.part).to_owned(), why: one.why }).collect())?;
    let needs: Vec<(u32, Needs)> = all.iter().map(|part| (part.id, Needs::of(part))).collect();
    if let Err(left) = hand(&needs, |(_, needs)| TAKES.iter().any(|row| row.takes(needs))) {
        let named = left.into_iter().map(|at| NotTaken::Part { name: names.of(needs[at].0).to_owned() });
        Refusal::unless_none(named.collect())?;
    }
    // Whatever a body is, it carries something. A frame without that only stands between two joints.
    let carries = |frame: u32| model.parts.iter().filter_map(matter::carried).any(|point| model.home(point) == frame);
    let loose = (0..).zip(&model.frames).filter(|(_, frame)| frame.is_loose).map(|(index, _)| index);
    let (loose, between): (Vec<u32>, Vec<u32>) = loose.partition(|frame| carries(*frame));
    let mut finder = Finder {
        model,
        names,
        bodies: Vec::with_capacity(model.frames.len()),
        loose,
        between: between.into_iter().map(|frame| (frame, None)).collect(),
        kinds: vec![Kind::Free; model.frames.len()],
        kept: model.owns.iter().map(|_| Kept::Nothing).collect(),
        ways: Vec::new(),
        lengths: Vec::new(),
        laws: Vec::new(),
        ties: Vec::new(),
        pulls: Vec::new(),
        servos: Vec::new(),
        out: World::default(),
        left: Vec::new(),
    };
    finder.find();
    let Finder { out, left, .. } = finder;
    Refusal::unless_none(left)?;
    // The words are held against the model: said as parts again, they have to be the same parts. So nothing above can lose a
    // part or change one without this telling.
    let (again, _) = parts(&out);
    match differs(model, &again) {
        None => Ok(out),
        Some(part) => {
            let name = part.map_or(String::new(), |part| names.of(part).to_owned());
            Refusal::unless_none(vec![NotTaken::Part { name }]).map(|()| out)
        }
    }
}

/// The number of a signal that never changes.
fn steady(signal: &Signal) -> Option<f64> {
    match signal {
        Signal::Steady(number) => Some(*number),
        _ => None,
    }
}

/// What sets the six ways of a body: numbers of nought, or a course. The rate and the second rate that a course has are held
/// against these afterwards, like all else.
fn kind(set: &[[Signal; 3]]) -> Option<Kind> {
    if set.iter().flatten().all(|signal| steady(signal) == Some(0.0)) {
        return Some(Kind::Fixed);
    }
    let curves = set.iter().map(|[value, ..]| if let Signal::Clock(curve) = value { Some(curve.clone()) } else { None });
    let curves: Vec<_> = curves.collect::<Option<_>>()?;
    Some(Kind::Moved(Arc::new(Course(curves.try_into().ok()?))))
}

fn single(part: &Part) -> Option<&Measure> {
    match &part.measures[..] {
        [measure] => Some(measure),
        _ => None,
    }
}

/// The two frames and the ways, where all measures are ways of one frame in another.
fn ways(part: &Part) -> Option<(u32, u32, Ways)> {
    let mut all = part.measures.iter().map(|measure| match measure.as_prim() {
        Some(Prim::Apart { a, b, way: way @ 0..6 }) => Some((a, b, 1 << way)),
        _ => None,
    });
    let first = all.next()??;
    all.try_fold(first, |(a, b, ways), next| next.filter(|(c, d, _)| (a, b) == (*c, *d)).map(|(.., way)| (a, b, ways | way)))
}

/// Takes the range off a signal that is held in one.
fn held(signal: &Signal) -> (Option<[f64; 2]>, &Signal) {
    match signal {
        Signal::Curve(curve, inner) if let Some(range) = curve.as_between() => (Some(range), inner),
        _ => (None, signal),
    }
}

/// The four parts of each muscle, taken out of the others: what it makes, what it holds back with, how awake it is, and what
/// wakes it.
fn muscles<'a>(left: &mut Vec<&'a Part>) -> Vec<[&'a Part; 4]> {
    let awake = |part: &Part| matches!(single(part).and_then(Measure::as_prim), Some(Prim::Own(_)));
    let mut found = Vec::new();
    let mut at = 0;
    while let Some(four) = left.get(at..).and_then(|rest| rest.first_chunk::<4>()).copied() {
        let [makes, rest, takes, wakes] = four;
        let is_one = matches!(makes.shape, Shape::Gives(_))
            && matches!(rest.shape, Shape::Responds { .. })
            && matches!(&takes.shape, Shape::Responds { by, .. } if steady(by).is_none())
            && matches!(wakes.shape, Shape::Gives(_))
            && [takes, wakes].into_iter().all(awake);
        if is_one {
            found.push(four);
            left.drain(at..at + 4);
        } else {
            at += 1;
        }
    }
    found
}

/// The body of a joint while the one after it is not found yet.
const NOWHERE: usize = usize::MAX;

impl Finder<'_> {
    fn find(&mut self) {
        for (index, frame) in self.model.frames.iter().enumerate() {
            let body = if frame.is_loose || index == 0 { index as u32 } else { self.bodies[frame.within as usize] };
            self.bodies.push(body);
        }
        for part in &self.model.parts {
            self.keep(part);
        }
        let mut left: Vec<&Part> = self.model.parts.iter().filter(|part| !self.is_kept(part)).collect();
        self.matter(&mut left);
        let muscles = muscles(&mut left);
        let pairs = self.pairs(&mut left);
        pairs.iter().for_each(|pair| self.hang(pair));
        // One that leads to no body.
        for joint in self.out.joints.iter().filter(|joint| joint.body == NOWHERE) {
            self.left.push(NotTaken::Part { name: joint.name.clone() });
        }
        self.name_lengths();
        for part in left {
            if self.take(part).is_none() {
                self.leave(part.id);
            }
        }
        for muscle in &muscles {
            if self.muscle(muscle).is_none() {
                self.leave(muscle[0].id);
            }
        }
        self.put();
    }

    fn leave(&mut self, part: u32) {
        let reason = NotTaken::Part { name: self.names.of(part).to_owned() };
        if !self.left.contains(&reason) {
            self.left.push(reason);
        }
    }

    fn name(&self, part: u32) -> String {
        self.names.of(part).to_owned()
    }

    /// What the numbers are for that the model keeps, and which bodies stay where they are.
    fn keep(&mut self, part: &Part) {
        let own = single(part).and_then(Measure::as_prim).and_then(|prim| if let Prim::Own(own) = prim { Some(own as usize) } else { None });
        match (&part.shape, own) {
            (Shape::Rubs(most), Some(own)) if let Some(most) = steady(most) => self.kept[own] = Kept::Yields(most),
            (Shape::Sets(set), Some(own))
                if let [[Signal::Live(live), rate, second]] = &set[..]
                    && steady(rate) == Some(0.0)
                    && steady(second) == Some(0.0)
                    && matches!(self.model.lives.get(*live as usize), Some(Live::AtRest(_))) =>
            {
                self.kept[own] = Kept::AtRest;
            }
            (Shape::Sets(set), None) if let Some(kind) = kind(set) => {
                if let Some((a, b, ALL)) = ways(part)
                    && self.bodies[a as usize] == 0
                    && self.model.frames[b as usize].is_loose
                {
                    self.kinds[b as usize] = kind;
                }
            }
            _ => {}
        }
    }

    /// Whether [`Self::keep`] has all that a part says.
    fn is_kept(&self, part: &Part) -> bool {
        if part.group.is_some() || part.begins.is_some() || part.ends.is_some() {
            return false;
        }
        match single(part).and_then(Measure::as_prim) {
            Some(Prim::Own(own)) => self.kept[own as usize] != Kept::Nothing,
            _ => matches!(part.shape, Shape::Sets(_)) && ways(part).is_some_and(|(_, b, ways)| ways == ALL && self.kinds[b as usize].is_set()),
        }
    }

    /// Takes out what holds one frame in another, as one entry for each two frames. A way that is held where all others are
    /// already is an end without a width, and stays among the rest.
    fn pairs(&self, left: &mut Vec<&Part>) -> Vec<Held> {
        let mut pairs: Vec<Held> = Vec::new();
        left.retain(|part| {
            let Shape::Bounds { lo: Some(0.0), hi: Some(0.0) } = part.shape else { return true };
            let Some((a, b, ways)) = ways(part).filter(|_| part.begins.is_none() && part.ends.is_none()) else { return true };
            // What shifts bears a force, and what turns a torque.
            let bears = part.most.unwrap_or(f64::INFINITY);
            let is_force = ways & PLACE != 0;
            let own = part.group.map(|_| Breaks {
                force: if is_force { bears } else { f64::INFINITY },
                torque: if is_force { f64::INFINITY } else { bears },
            });
            match pairs.iter_mut().find(|pair| (pair.a, pair.b) == (a, b)) {
                Some(pair) if matches!(pair.ways, TURNS | SLIDES) => return true,
                Some(pair) => {
                    pair.ways |= ways;
                    pair.breaks = pair.breaks.zip(own).map(|(one, other)| Breaks {
                        force: one.force.min(other.force),
                        torque: one.torque.min(other.torque),
                    });
                }
                None => pairs.push(Held { a, b, ways, part: part.id, breaks: own }),
            }
            false
        });
        pairs
    }

    fn body(&self, frame: u32) -> Option<usize> {
        let own = self.bodies[frame as usize];
        self.loose.iter().position(|loose| *loose == own)
    }

    /// Where a frame is at the start.
    fn place(&self, frame: u32) -> Pose {
        let frame = &self.model.frames[frame as usize];
        let own = Pose { at: frame.at, turn: frame.turn };
        if frame.within == 0 { own } else { self.place(frame.within).after(&own) }
    }

    fn point(&self, point: u32) -> BodyPoint {
        let point = self.model.points[point as usize];
        BodyPoint { body: self.body(point.frame), at: self.place(point.frame).apply(point.at) }
    }

    /// Whether what carries `body`, or what carries that, is `other`.
    fn is_under(&self, mut body: Option<usize>, other: usize) -> bool {
        while let Some(own) = body {
            if own == other {
                return true;
            }
            body = self.out.joints.iter().find(|joint| joint.body == own).and_then(|joint| joint.carrier);
        }
        false
    }

    /// The place in `between` of the frame that another stands still in, if it is one of those.
    fn between(&self, frame: u32) -> Option<usize> {
        self.between.iter().position(|(own, _)| *own == self.bodies[frame as usize])
    }

    /// MuJoCo hangs each body on another once at most, and never in a loop. What is beyond that, or can let go, is a tie. Several
    /// joints can follow each other between the two, and each of them turns or slides.
    fn hang(&mut self, held: &Held) {
        let (from, to) = (self.between(held.a), self.between(held.b));
        let after = from.and_then(|from| self.between[from].1);
        if from.is_some() || to.is_some() {
            let is_open = from.is_some() == after.is_some() && to.is_none_or(|to| self.between[to].1.is_none());
            if !is_open || held.breaks.is_some() || !matches!(held.ways, TURNS | SLIDES) {
                return self.leave(held.part);
            }
        }
        let one = after.map_or_else(|| self.body(held.a), |before| self.out.joints[before].carrier);
        let other = if to.is_some() { Some(NOWHERE) } else { self.body(held.b) };
        let Pose { at, turn } = self.place(held.b);
        let axis: Vector = Pose { at: [0.0; 3], turn }.turned([1.0, 0.0, 0.0]);
        let name = self.name(held.part);
        let is_hung = |body: usize| self.out.joints.iter().any(|joint| joint.body == body);
        let can_hang = |body: &usize| {
            let is_set = || self.kinds[self.loose[*body] as usize].is_set();
            *body == NOWHERE || !is_set() && !is_hung(*body) && !self.is_under(one, *body)
        };
        if let Some(body) = other.filter(can_hang).filter(|_| held.breaks.is_none()) {
            let (motion, way) = match held.ways {
                TURNS => (Motion::Turn { limits: None }, Some(3)),
                SLIDES => (Motion::Slide { limits: None }, Some(0)),
                PLACE => (Motion::Ball { cone: None }, None),
                ALL => (Motion::Hold, None),
                _ => return self.leave(held.part),
            };
            let way = way.map(|way| Prim::Apart { a: held.a, b: held.b, way });
            let is_it = |(measure, _): &&(Measure, f64)| way.is_some() && measure.as_prim() == way;
            let position = self.model.first.values.iter().find(is_it).map_or(0.0, |(_, start)| *start);
            self.ways.push(way);
            let index = self.out.joints.len();
            self.out.joints.push(Joint { name, carrier: one, body, after, motion, at, axis, position, drive: None, friction: 0.0 });
            if let Some(to) = to {
                self.between[to].1 = Some(index);
                return;
            }
            let mut before = after;
            while let Some(joint) = before {
                self.out.joints[joint].body = body;
                before = self.out.joints[joint].after;
            }
            return;
        }
        if after.is_some() {
            return self.leave(held.part);
        }
        let bodies: Pair = [one, other];
        let hold = match held.ways {
            TURNS => Hold::Hinge { bodies, at, axis },
            PLACE => Hold::Meet { bodies, at },
            ALL => Hold::Weld { bodies, at },
            _ => return self.leave(held.part),
        };
        self.ties.push((held.part, Tie { name, hold, breaks: held.breaks }));
    }

    /// What has a name is drawn, so it is a tendon even where nothing acts on it.
    fn name_lengths(&mut self) {
        for length in &self.names.lengths {
            if self.length(&length.measure, length.name.clone(), length.area).is_none() {
                self.left.push(NotTaken::Part { name: length.name.clone() });
            }
        }
    }

    fn length(&mut self, measure: &Measure, name: String, area: Option<f64>) -> Option<On> {
        let route = self.route(measure)?;
        let tendon = Tendon { name, route, limits: None, stiffness: 0.0, damping: 0.0, rest: None, yields: None, friction: 0.0, area };
        self.out.tendons.push(tendon);
        self.lengths.push(measure.clone());
        Some(On::Tendon(self.lengths.len() - 1))
    }

    fn joint_of(&self, prim: Prim) -> Option<usize> {
        self.ways.iter().position(|way| *way == Some(prim))
    }

    /// Paths, each divided by a number, or joints, each times one.
    fn route(&self, measure: &Measure) -> Option<Route> {
        if measure.0.is_empty() {
            return None;
        }
        let strand = |term: &Term| match term.of {
            Prim::Along(path) if term.times > 0.0 => {
                let guides = self.model.paths[path as usize].iter().map(|step| self.guide(step)).collect::<Option<_>>()?;
                Some(Strand { divisor: 1.0 / term.times, guides })
            }
            _ => None,
        };
        let strands: Option<Vec<Strand>> = measure.0.iter().map(strand).collect();
        let turns = || measure.0.iter().map(|term| Some((self.joint_of(term.of)?, term.times))).collect::<Option<Vec<_>>>();
        strands.map(Route::Through).or_else(|| turns().map(Route::Winds))
    }

    fn guide(&self, step: &Step) -> Option<Guide> {
        Some(match step {
            Step::Through { point, grip } => {
                let BodyPoint { body, at } = self.point(*point);
                Guide { body, kind: GuideKind::Point(at), friction: *grip }
            }
            Step::Round { region, side, grip } => {
                let region = &self.model.regions[*region as usize];
                let form = guides(&region.region)?;
                let place = self.place(region.frame).after(&Pose { at: region.at, turn: region.turn });
                let kind = GuideKind::Round { form, place, side: side.map(|side| self.point(side)) };
                Guide { body: self.body(region.frame), kind, friction: *grip }
            }
        })
    }

    /// The thing that a measure is of. The free way of a joint is the joint, and any other length is a tendon.
    fn on(&mut self, measure: &Measure, part: u32) -> Option<On> {
        if let Some(known) = self.lengths.iter().position(|length| length == measure) {
            return Some(On::Tendon(known));
        }
        if let Some(joint) = measure.as_prim().and_then(|prim| self.joint_of(prim)) {
            return Some(On::Joint(joint));
        }
        self.length(measure, self.name(part), None)
    }

    /// The measure without the numbers that the model keeps, and what those are for.
    fn beside(&self, measure: &Measure) -> Option<(Measure, Option<f64>, bool)> {
        let (mut plain, mut yields, mut from_rest) = (Measure::default(), None, false);
        for term in &measure.0 {
            let Prim::Own(own) = term.of else {
                plain.0.push(*term);
                continue;
            };
            match self.kept[own as usize] {
                Kept::Yields(most) if term.times == -1.0 && yields.is_none() => yields = Some(most),
                Kept::AtRest if term.times == -1.0 && !from_rest => from_rest = true,
                _ => return None,
            }
        }
        Some((plain, yields, from_rest))
    }

    fn law(&mut self, on: On) -> &mut Law {
        let index = self.laws.iter().position(|(own, _)| *own == on).unwrap_or(self.laws.len());
        if index == self.laws.len() {
            self.laws.push((on, Law::default()));
        }
        &mut self.laws[index].1
    }

    /// `None` where MuJoCo has nothing for it.
    fn take(&mut self, part: &Part) -> Option<()> {
        if part.begins.is_some() || part.ends.is_some() || part.back.is_some() {
            return None;
        }
        let measure = single(part)?;
        match &part.shape {
            Shape::Bounds { lo, hi } => self.bound(part, measure, *lo, *hi),
            Shape::Responds { by, rest, resist, within } => {
                let ([damping, 0.0], Some(1.0)) = (resist.as_line()?, steady(by)) else { return None };
                let (stiffness, band) = rest.as_band()?;
                let (plain, yields, from_rest) = self.beside(measure)?;
                let on = self.on(&plain, part.id)?;
                let is_new = !self.laws.iter().any(|(own, _)| *own == on);
                if !is_new || (from_rest && (band != [0.0; 2] || matches!(on, On::Joint(_)))) {
                    return None;
                }
                let yields = match yields {
                    Some(most) if stiffness > 0.0 => Some(most / stiffness),
                    Some(_) => return None,
                    None => None,
                };
                *self.law(on) = Law { stiffness, damping, rest: (!from_rest).then_some(band), most: *within, speed: 0.0, yields };
                Some(())
            }
            Shape::Rubs(most) => {
                let most = steady(most)?;
                let friction = match self.on(measure, part.id)? {
                    On::Joint(joint) => &mut self.out.joints[joint].friction,
                    On::Tendon(tendon) => &mut self.out.tendons[tendon].friction,
                };
                *friction += most;
                Some(())
            }
            Shape::Gives(given) => self.given(part, measure, &given[0]),
            Shape::Carries(_) | Shape::Passes(_) | Shape::Sets(_) => None,
        }
    }

    fn bound(&mut self, part: &Part, measure: &Measure, lo: Option<f64>, hi: Option<f64>) -> Option<()> {
        match (measure.as_prim(), lo, hi) {
            (Some(Prim::Distance { p, q }), lo, hi) => {
                let [one, other] = [p, q].map(|point| self.point(point));
                let hold =
                    Hold::Reach { bodies: [one.body, other.body], points: [one.at, other.at], least: lo.unwrap_or(0.0), most: hi };
                let breaks = part.group.map(|_| Breaks { force: part.most.unwrap_or(f64::INFINITY), torque: f64::INFINITY });
                self.ties.push((part.id, Tie { name: self.name(part.id), hold, breaks }));
                return Some(());
            }
            // Only a tie can let go.
            _ if part.group.is_some() => return None,
            (Some(Prim::Lean { a, b }), None, Some(most)) => {
                let (one, other) = (self.body(a), self.body(b)?);
                let is_it = |joint: &&mut Joint| (joint.carrier, joint.body) == (one, other) && joint.motion == Motion::Ball { cone: None };
                self.out.joints.iter_mut().find(is_it)?.motion = Motion::Ball { cone: Some(most) };
                return Some(());
            }
            _ => {}
        }
        if lo.is_some() && lo == hi && measure.0.len() == 2 {
            return self.follows(part, measure, lo?);
        }
        let limits = Some([lo.unwrap_or(-FAR), hi.unwrap_or(FAR)]);
        let place = match self.on(measure, part.id)? {
            On::Tendon(tendon) => &mut self.out.tendons[tendon].limits,
            On::Joint(joint) => match &mut self.out.joints[joint].motion {
                Motion::Turn { limits } | Motion::Slide { limits } => limits,
                Motion::Ball { .. } | Motion::Hold => return None,
            },
        };
        if place.is_some() {
            return None;
        }
        *place = limits;
        Some(())
    }

    /// One joint less so many times another. MuJoCo counts both from where they start.
    fn follows(&mut self, part: &Part, measure: &Measure, at: f64) -> Option<()> {
        let [own @ Term { times: 1.0, .. }, other] = measure.0[..] else { return None };
        let (joint, leader, ratio) = (self.joint_of(own.of)?, self.joint_of(other.of)?, -other.times);
        let start = |joint: usize| self.out.joints[joint].position;
        if (start(joint) - ratio * start(leader) - at).abs() > 1e-9 {
            return None;
        }
        self.ties.push((part.id, Tie { name: self.name(part.id), hold: Hold::Follow { joint, leader, ratio }, breaks: None }));
        Some(())
    }

    /// A muscle, if it is one of those that MuJoCo has numbers for.
    fn muscle(&mut self, [makes, rest, takes, _]: &[&Part; 4]) -> Option<()> {
        let measure = single(makes)?;
        let Shape::Gives(given) = &makes.shape else { return None };
        let [Signal::Times(two)] = &given[..] else { return None };
        let gain = steady(&two[0])?;
        // MuJoCo holds what it makes and what it holds back with together within a most, and here only the first is.
        let Signal::Times(two) = &two[1] else { return None };
        let Signal::Times(two) = &two[0] else { return None };
        let [Signal::Curve(by_length, _), Signal::Curve(by_speed, _)] = &**two else { return None };
        let Shape::Responds { rest, .. } = &rest.shape else { return None };
        let Shape::Responds { by: Signal::Plus(two), .. } = &takes.shape else { return None };
        let [Signal::Curve(sleeps, _), Signal::Times(two)] = &**two else { return None };
        let [Signal::Curve(blends, more), Signal::Plus(two)] = &**two else { return None };
        let Signal::Curve(wakes, _) = &two[0] else { return None };
        let Signal::Plus(two) = &**more else { return None };
        let (range, live) = held(&two[0]);
        let Signal::Live(live) = live else { return None };
        if self.model.lives.get(*live as usize) != Some(&Live::Given) {
            return None;
        }
        let (on, gain) = match self.on(measure, makes.id) {
            Some(on) => (on, gain),
            None => (self.on(&measure.clone().times(-1.0), makes.id)?, -gain),
        };
        let on = match on {
            On::Joint(joint) => PullOn::Joint(joint),
            On::Tendon(tendon) => PullOn::Tendon(tendon),
        };
        let [by_length, by_speed, rest, wakes, sleeps, blends] = [by_length, by_speed, rest, wakes, sleeps, blends].map(Curve::clone);
        // Only what gives the same curves again is one of them.
        let muscle = Numbers::of(&Muscle { by_length, by_speed, rest, wakes, sleeps, blends }, gain.abs())?.muscle(gain.abs())?;
        self.pulls.push((makes.id, Pull { name: self.name(makes.id), on, gain, range, most: None, muscle: Some(muscle) }));
        Some(())
    }

    fn given(&mut self, part: &Part, measure: &Measure, signal: &Signal) -> Option<()> {
        // What a drive with a speed pushes with beside its spring.
        if let Some(push) = steady(signal) {
            let (plain, yields, from_rest) = self.beside(measure)?;
            let on = self.on(&plain, part.id)?;
            let law = self.law(on);
            let is_its = law.damping > 0.0 && law.speed == 0.0 && !from_rest && yields.is_some() == law.yields.is_some();
            law.speed = push / law.damping;
            return is_its.then_some(());
        }
        // The same with a greatest force, all in one.
        let (range, inner) = held(signal);
        if let (Some([least, most]), Some([stiffness, target, damping, speed])) = (range, numbers(inner)) {
            let is_whole = least == -most && *inner == driven(measure, stiffness, Signal::Steady(target), damping, speed);
            let (plain, yields, from_rest) = self.beside(measure)?;
            let on = self.on(&plain, part.id)?;
            if !is_whole || from_rest || matches!(on, On::Tendon(_)) || self.laws.iter().any(|(own, _)| *own == on) {
                return None;
            }
            let yields = yields.map(|most| most / stiffness);
            *self.law(on) = Law { stiffness, damping, rest: Some([target; 2]), most: Some(most), speed, yields };
            return Some(());
        }
        // The same with a target that is told.
        if let (Some([least, most]), Some((stiffness, told @ Signal::Live(live), damping))) = (range, told(inner)) {
            let is_whole = least == -most && self.model.lives.get(*live as usize) == Some(&Live::Given);
            let is_it = is_whole && *inner == driven(measure, stiffness, told.clone(), damping, 0.0);
            let On::Joint(joint) = self.on(measure, part.id)? else { return None };
            self.servos.push((part.id, Servo { name: self.name(part.id), joint, stiffness, damping, most }));
            return is_it.then_some(());
        }
        // What a person or a device asks for.
        let Signal::Times(two) = signal else { return None };
        let gain = steady(&two[0])?;
        let (outer, inner) = held(&two[1]);
        // One range alone is that of what is asked.
        let (range, most, inner) = match held(inner) {
            (None, inner) => (outer, None, inner),
            (range, inner) => (range, outer, inner),
        };
        let Signal::Live(live) = inner else { return None };
        if self.model.lives.get(*live as usize) != Some(&Live::Given) {
            return None;
        }
        let on = match self.on(measure, part.id)? {
            On::Joint(joint) => PullOn::Joint(joint),
            On::Tendon(tendon) => PullOn::Tendon(tendon),
        };
        self.pulls.push((part.id, Pull { name: self.name(part.id), on, gain, range, most, muscle: None }));
        Some(())
    }

    /// Gives each joint and each tendon its law.
    fn put(&mut self) {
        self.ties.sort_by_key(|(part, _)| *part);
        self.out.ties = std::mem::take(&mut self.ties).into_iter().map(|(_, tie)| tie).collect();
        self.pulls.sort_by_key(|(part, _)| *part);
        self.out.pulls = std::mem::take(&mut self.pulls).into_iter().map(|(_, pull)| pull).collect();
        self.servos.sort_by_key(|(part, _)| *part);
        self.out.servos = std::mem::take(&mut self.servos).into_iter().map(|(_, servo)| servo).collect();
        for (on, law) in std::mem::take(&mut self.laws) {
            let Law { stiffness, damping, rest, most, speed, yields } = law;
            match on {
                On::Joint(joint) => {
                    let rest = rest.filter(|[least, most]| least == most);
                    let joint = &mut self.out.joints[joint];
                    let Some([target, _]) = rest else {
                        self.left.push(NotTaken::Part { name: joint.name.clone() });
                        continue;
                    };
                    joint.drive = Some(Drive { stiffness, damping, target, speed, most, yields });
                }
                On::Tendon(tendon) => {
                    let tendon = &mut self.out.tendons[tendon];
                    if most.is_some() || speed != 0.0 {
                        self.left.push(NotTaken::Part { name: tendon.name.clone() });
                    }
                    (tendon.stiffness, tendon.damping, tendon.yields) = (stiffness, damping, yields);
                    tendon.rest = rest.filter(|_| stiffness > 0.0);
                }
            }
        }
    }
}

/// The four numbers of [`driven`], if a signal has its form at all.
fn numbers(signal: &Signal) -> Option<[f64; 4]> {
    let Signal::Plus(sides) = signal else { return None };
    let side = |signal: &Signal| {
        let Signal::Times(two) = signal else { return None };
        let Signal::Plus(from) = &two[1] else { return None };
        Some([steady(&two[0])?, steady(&from[0])?])
    };
    let ([stiffness, target], [damping, speed]) = (side(&sides[0])?, side(&sides[1])?);
    Some([stiffness, target, damping, speed])
}

/// The same for one whose target is a signal: its stiffness, that signal and its damping.
fn told(signal: &Signal) -> Option<(f64, &Signal, f64)> {
    let Signal::Plus(sides) = signal else { return None };
    let (Signal::Times(still), Signal::Times(moving)) = (&sides[0], &sides[1]) else { return None };
    let Signal::Plus(from) = &still[1] else { return None };
    Some((steady(&still[0])?, &from[0], steady(&moving[0])?))
}

/// What a tendon can go round: a ball, or a round bar, which has no end for it.
fn guides(region: &Region) -> Option<Form> {
    match region {
        Region::Image { by, of } if **of == Region::Point.round(false, 1.0) && by[0] == by[1] && by[1] == by[2] => Some(Form::Ellipsoid(*by)),
        Region::Stretch { way: 2, half, of } => match &**of {
            Region::Round { flat: true, radius, of } if **of == Region::Point => Some(Form::Cylinder(*radius, *half)),
            _ => None,
        },
        _ => None,
    }
}

