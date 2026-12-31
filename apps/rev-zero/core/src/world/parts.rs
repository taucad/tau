//! What everyday words are made of: joints, drives, ties, tendons and pulls as parts of the core (`laws`). Each function is
//! the one of the same word in `specs/physics/Everyday.lean`, where it is proved what the parts of it mean.
//!
//! Nothing here decides: each word has one way to be said, and `specs/physics/tie.ts` fails when the words differ from there.
//!
//! The parts name nothing. What a person calls them is in [`Names`], beside the model.

mod matter;

use std::collections::BTreeMap;
use std::sync::Arc;

pub use matter::{FLAT_YIELDS, ROUND_YIELDS, SHEET_CALMS, SOLID_CALMS, material};

use super::pose::{facing, less, times};
use super::{
    Breaks, Course, Drive, FAR, Form, Guide, GuideKind, Hold, Joint, Kind, Motion, Pair, Pose, Pull, PullOn, Route, Servo, Surface, Tendon, World,
};
use crate::laws::{Counts, Curve, Dim, Frame, Live, Measure, Model, Own, Part, Placed, Point, Prim, Region, Shape, Signal, Step, Term};

/// What the things of a model are called. Two models that differ only in this are the same physics.
#[derive(Clone, Debug, Default)]
pub struct Names {
    /// By frame. A frame that only helps to say something has none.
    pub frames: BTreeMap<u32, String>,
    /// By the first part of a thing.
    pub parts: BTreeMap<u32, String>,
    /// Lengths that are drawn or told by name.
    pub lengths: Vec<Length>,
}

#[derive(Clone, Debug)]
pub struct Length {
    pub measure: Measure,
    pub name: String,
    /// The area of the cross-section, in m²: how thick to draw it, and what stress its effort is.
    pub area: Option<f64>,
}

impl Names {
    /// The thing that a part belongs to.
    pub fn of(&self, part: u32) -> &str {
        self.parts.range(..=part).next_back().map_or("", |(_, name)| name)
    }
}

/// A form as the region that it is. `stores` says where a surface is kept.
pub fn region(form: &Form, store: impl FnOnce(&Arc<Surface>) -> u32) -> Region {
    match form {
        Form::Box([x, y, z]) => Region::Point.stretch(0, *x).stretch(1, *y).stretch(2, *z),
        Form::Ellipsoid(radii) => Region::Point.round(false, 1.0).image(*radii),
        Form::Cylinder(radius, half) => Region::Point.round(true, *radius).stretch(2, *half),
        Form::Capsule(radius, half) => Region::Point.stretch(2, *half).round(false, *radius),
        Form::Plane => Region::Half,
        Form::Mesh(surface) => Region::Bounded(store(surface)),
    }
}

/// The way that a joint leaves free, where it is one.
pub fn free(motion: Motion, a: u32, b: u32) -> Option<Measure> {
    match motion {
        Motion::Turn { .. } => Some(Prim::Apart { a, b, way: 3 }.into()),
        Motion::Slide { .. } => Some(Prim::Apart { a, b, way: 0 }.into()),
        Motion::Ball { .. } | Motion::Hold => None,
    }
}

fn frame_of(body: Option<usize>) -> u32 {
    body.map_or(0, |body| body as u32 + 1)
}

/// A stiffness times how far, and a damping times how fast.
fn number(value: f64) -> Signal {
    Signal::Steady(value)
}

fn both(one: Signal, other: Signal) -> [Signal; 2] {
    [one, other]
}

struct Builder<'a> {
    of: &'a World,
    model: Model,
    names: Names,
    /// The free way of each joint, where it has one.
    ways: Vec<Option<Measure>>,
    /// The frame that a joint moves, where another joint goes on from it to the body. Nothing is in it.
    between: Vec<Option<u32>>,
}

/// A world as parts.
pub fn parts(world: &World) -> (Model, Names) {
    let mut to = Builder { of: world, model: Model::default(), names: Names::default(), ways: Vec::new(), between: Vec::new() };
    to.model.frames.push(Frame { within: 0, is_loose: false, at: Pose::HERE.at, turn: Pose::HERE.turn });
    for body in &world.bodies {
        to.model.frames.push(Frame { within: 0, is_loose: true, at: body.place.at, turn: body.place.turn });
        to.names.frames.insert(to.model.frames.len() as u32 - 1, body.name.clone());
    }
    for (index, joint) in world.joints.iter().enumerate() {
        let goes_on = world.joints.iter().any(|other| other.after == Some(index));
        to.between.push(goes_on.then(|| to.model.frames.len() as u32));
        if goes_on {
            to.model.frames.push(Frame { within: 0, is_loose: true, at: joint.at, turn: facing(joint.axis) });
        }
    }
    for (index, body) in world.bodies.iter().enumerate() {
        to.names.parts.insert(to.next(), body.name.clone());
        match &body.kind {
            Kind::Free => {}
            Kind::Fixed => to.fixed(index, &body.place),
            Kind::Moved(course) => to.moved(index, &body.place, course),
        }
        to.body(index, body);
    }
    if let Some(height) = world.floor {
        to.floor(height);
    }
    world.joints.iter().enumerate().for_each(|(index, joint)| to.joint(index, joint));
    for tie in &world.ties {
        let first = to.next();
        to.names.parts.insert(first, tie.name.clone());
        to.tie(&tie.hold);
        to.breaking(first, tie.breaks);
    }
    let lengths: Vec<Measure> = world.tendons.iter().map(|tendon| to.tendon(tendon)).collect();
    world.pulls.iter().for_each(|pull| to.pull(pull, &lengths));
    world.servos.iter().for_each(|servo| to.servo(servo));
    world.softs.iter().for_each(|soft| to.soft(soft));
    to.model.apart = world.apart.iter().map(|pair| pair.map(|body| frame_of(Some(body)))).collect();
    (to.model, to.names)
}

impl Builder<'_> {
    fn next(&self) -> u32 {
        self.model.parts.len() as u32
    }

    fn part(&mut self, measures: Vec<Measure>, shape: Shape) {
        self.model.parts.push(Part::new(self.next(), measures, shape));
    }

    fn one(&mut self, measure: &Measure, shape: Shape) {
        self.part(vec![measure.clone()], shape);
    }

    /// Another way to see where a body is: a frame that stands still in it.
    fn seen(&mut self, body: Option<usize>, place: &Pose) -> u32 {
        let own = self.on(body, place);
        self.stands(frame_of(body), own)
    }

    fn stands(&mut self, within: u32, Pose { at, turn }: Pose) -> u32 {
        self.model.frames.push(Frame { within, is_loose: false, at, turn });
        self.model.frames.len() as u32 - 1
    }

    fn on(&self, body: Option<usize>, place: &Pose) -> Pose {
        body.map_or(*place, |body| self.of.bodies[body].place.inverse().after(place))
    }

    fn point(&mut self, body: Option<usize>, at: [f64; 3]) -> u32 {
        let at = body.map_or(at, |body| self.of.bodies[body].place.inverse().apply(at));
        self.model.points.push(Point { frame: frame_of(body), at });
        self.model.points.len() as u32 - 1
    }

    fn own(&mut self, dim: Dim) -> u32 {
        self.model.owns.push(Own { counts: Counts::Now, dim, each: None });
        self.model.owns.len() as u32 - 1
    }

    fn live(&mut self, live: Live) -> u32 {
        self.model.lives.push(live);
        self.model.lives.len() as u32 - 1
    }

    /// What a measure counts, when all of it counts the same.
    fn dim(&self, measure: &Measure) -> Dim {
        measure.0.first().and_then(|term| term.counts.times(self.model.dim(term.of))).unwrap_or(Dim::NONE)
    }

    /// Two parts at most: one for the ways that shift, whose effort is a force, and one for those that turn.
    fn locks(&mut self, a: u32, b: u32, shifts: &[u8], turns: &[u8]) {
        for ways in [shifts, turns] {
            if !ways.is_empty() {
                let measures = ways.iter().map(|way| Prim::Apart { a, b, way: *way }.into()).collect();
                self.part(measures, Shape::Bounds { lo: Some(0.0), hi: Some(0.0) });
            }
        }
    }

    /// Each of the six ways is set to what it is at the start.
    fn fixed(&mut self, body: usize, place: &Pose) {
        let a = self.seen(None, place);
        let still = || [number(0.0), number(0.0), number(0.0)];
        let ways = (0..6).map(|way| Prim::Apart { a, b: frame_of(Some(body)), way }.into()).collect();
        self.part(ways, Shape::Sets((0..6).map(|_| still()).collect()));
    }

    /// Each of the six ways is set to what it is at that time.
    fn moved(&mut self, body: usize, place: &Pose, course: &Course) {
        let a = self.seen(None, place);
        let set = |curve: &Curve| {
            let clock = |curve: Option<Curve>| Signal::Clock(curve.unwrap_or(Curve::NOTHING));
            let rate = curve.slope();
            let second = rate.as_ref().and_then(Curve::slope);
            [Signal::Clock(curve.clone()), clock(rate), clock(second)]
        };
        let ways = (0..6).map(|way| Prim::Apart { a, b: frame_of(Some(body)), way }.into()).collect();
        self.part(ways, Shape::Sets(course.0.iter().map(set).collect()));
    }

    /// Between a frame on each side, whose X is the axis of the joint. The first is moved back by where the joint is.
    fn joint(&mut self, index: usize, joint: &Joint) {
        let place = Pose { at: joint.at, turn: facing(joint.axis) };
        let back = match joint.motion {
            Motion::Turn { .. } => {
                let (sin, cos) = (-joint.position / 2.0).sin_cos();
                place.after(&Pose { at: [0.0; 3], turn: [cos, sin, 0.0, 0.0] })
            }
            Motion::Slide { .. } => Pose { at: less(place.at, times(joint.axis, joint.position)), ..place },
            Motion::Ball { .. } | Motion::Hold => place,
        };
        let a = match joint.after.and_then(|before| Some((self.between[before]?, &self.of.joints[before]))) {
            Some((frame, before)) => {
                let there = Pose { at: before.at, turn: facing(before.axis) };
                self.stands(frame, there.inverse().after(&back))
            }
            None => self.seen(joint.carrier, &back),
        };
        let b = match self.between[index] {
            Some(frame) => self.stands(frame, Pose::HERE),
            None => self.seen(Some(joint.body), &place),
        };
        self.names.parts.insert(self.next(), joint.name.clone());
        let free = free(joint.motion, a, b);
        let limits = match joint.motion {
            Motion::Turn { limits } => {
                self.locks(a, b, &[0, 1, 2], &[4, 5]);
                limits
            }
            Motion::Slide { limits } => {
                self.locks(a, b, &[1, 2], &[3, 4, 5]);
                limits
            }
            Motion::Ball { cone } => {
                self.locks(a, b, &[0, 1, 2], &[]);
                if let Some(most) = cone {
                    self.one(&Prim::Lean { a, b }.into(), Shape::Bounds { lo: None, hi: Some(most) });
                }
                None
            }
            Motion::Hold => {
                self.locks(a, b, &[0, 1, 2], &[3, 4, 5]);
                None
            }
        };
        if let Some(way) = &free {
            self.model.first.values.push((way.clone(), joint.position));
            self.within(way, limits);
            if let Some(drive) = joint.drive {
                self.drive(way, drive);
            }
            self.rubbing(way, joint.friction);
        }
        self.ways.push(free);
    }

    fn within(&mut self, measure: &Measure, limits: Option<[f64; 2]>) {
        if let Some([lo, hi]) = limits {
            self.one(measure, Shape::Bounds { lo: (lo > -FAR).then_some(lo), hi: (hi < FAR).then_some(hi) });
        }
    }

    fn rubbing(&mut self, measure: &Measure, most: f64) {
        if most > 0.0 {
            self.one(measure, Shape::Rubs(number(most)));
        }
    }

    /// What yields acts on the difference to a number that the model keeps, and that number is rubbed with the effort at
    /// which it yields. `far` is how far from its rest it goes before that.
    fn yielding(&mut self, measure: &Measure, stiffness: f64, far: Option<f64>) -> Measure {
        let Some(far) = far else { return measure.clone() };
        let set: Measure = Prim::Own(self.own(self.dim(measure))).into();
        self.one(&set, Shape::Rubs(number(stiffness * far)));
        measure.clone().less(set)
    }

    fn drive(&mut self, way: &Measure, drive: Drive) {
        let Drive { stiffness, damping, target, speed, most, yields } = drive;
        let on = self.yielding(way, stiffness, yields);
        let linear = |within| Shape::Responds {
            by: number(1.0),
            rest: Curve::line(stiffness, target),
            resist: Curve::line(damping, 0.0),
            within,
        };
        match most {
            _ if speed == 0.0 => self.one(&on, linear(most)),
            None => {
                self.one(&on, linear(None));
                self.one(&on, Shape::Gives(vec![number(damping * speed)]));
            }
            Some(most) => {
                let push = driven(&on, stiffness, number(target), damping, speed);
                self.one(&on, Shape::Gives(vec![Signal::Curve(Curve::between([-most, most]), Box::new(push))]));
            }
        }
    }

    fn pair(&mut self, bodies: Pair, place: &Pose) -> [u32; 2] {
        bodies.map(|body| self.seen(body, place))
    }

    fn tie(&mut self, hold: &Hold) {
        match hold {
            Hold::Follow { joint, leader, ratio } => {
                let (Some(own), Some(other)) = (self.ways[*joint].clone(), self.ways[*leader].clone()) else { return };
                let start = |joint: &usize| self.of.joints[*joint].position;
                let off = start(joint) - ratio * start(leader);
                let counts = self.dim(&own).over(self.dim(&other)).unwrap_or(Dim::NONE);
                self.one(&own.plus(other.times_of(-ratio, counts)), Shape::Bounds { lo: Some(off), hi: Some(off) });
            }
            Hold::Meet { bodies, at } => {
                let [a, b] = self.pair(*bodies, &Pose { at: *at, ..Pose::HERE });
                self.locks(a, b, &[0, 1, 2], &[]);
            }
            Hold::Hinge { bodies, at, axis } => {
                let [a, b] = self.pair(*bodies, &Pose { at: *at, turn: facing(*axis) });
                self.locks(a, b, &[0, 1, 2], &[4, 5]);
            }
            Hold::Weld { bodies, at } => {
                let [a, b] = self.pair(*bodies, &Pose { at: *at, ..Pose::HERE });
                self.locks(a, b, &[0, 1, 2], &[3, 4, 5]);
            }
            Hold::Reach { bodies: [one, other], points: [from, to], least, most } => {
                let (p, q) = (self.point(*one, *from), self.point(*other, *to));
                self.one(&Prim::Distance { p, q }.into(), Shape::Bounds { lo: Some(*least), hi: *most });
            }
        }
    }

    /// All parts from `first` on let go together, when the force of its first or the torque of the other is too large.
    fn breaking(&mut self, first: u32, breaks: Option<Breaks>) {
        let Some(Breaks { force, torque }) = breaks else { return };
        let bears = |id: u32| Some(if id == first { force } else { torque }).filter(|most| most.is_finite());
        let parts = &mut self.model.parts[first as usize..];
        // A point has no torque to bear, and so none that breaks it.
        if parts.iter().any(|part| bears(part.id).is_some()) {
            parts.iter_mut().for_each(|part| (part.most, part.group) = (bears(part.id), Some(first)));
        }
    }

    fn step(&mut self, guide: &Guide) -> Step {
        let grip = guide.friction;
        match &guide.kind {
            GuideKind::Point(at) => Step::Through { point: self.point(guide.body, *at), grip },
            GuideKind::Round { form, place, side } => {
                let Pose { at, turn } = self.on(guide.body, place);
                // Nothing with a surface is a guide.
                let region = region(form, |_| 0);
                self.model.regions.push(Placed { frame: frame_of(guide.body), at, turn, region });
                let region = self.model.regions.len() as u32 - 1;
                Step::Round { region, side: side.map(|side| self.point(side.body, side.at)), grip }
            }
        }
    }

    fn route(&mut self, route: &Route) -> Measure {
        match route {
            Route::Through(strands) => Measure(
                strands
                    .iter()
                    .map(|strand| {
                        let steps = strand.guides.iter().map(|guide| self.step(guide)).collect();
                        self.model.paths.push(steps);
                        let path = self.model.paths.len() as u32 - 1;
                        Term { times: 1.0 / strand.divisor, counts: Dim::NONE, of: Prim::Along(path) }
                    })
                    .collect(),
            ),
            Route::Winds(turns) => {
                let wound = |(joint, by): &(usize, f64)| {
                    let way = self.ways[*joint].clone()?;
                    let counts = Dim::LENGTH.over(self.dim(&way)).unwrap_or(Dim::NONE);
                    Some(way.times_of(*by, counts))
                };
                turns.iter().filter_map(wound).fold(Measure::default(), Measure::plus)
            }
        }
    }

    /// Gives back its length.
    fn tendon(&mut self, tendon: &Tendon) -> Measure {
        let length = self.route(&tendon.route);
        self.names.lengths.push(Length { measure: length.clone(), name: tendon.name.clone(), area: tendon.area });
        self.names.parts.insert(self.next(), tendon.name.clone());
        self.within(&length, tendon.limits);
        let Tendon { stiffness, damping, .. } = *tendon;
        if stiffness > 0.0 || damping > 0.0 {
            let (from, band) = match tendon.rest {
                Some(band) => (length.clone(), band),
                None if stiffness > 0.0 => (self.from_rest(&length), [0.0; 2]),
                None => (length.clone(), [0.0; 2]),
            };
            let on = self.yielding(&from, stiffness, tendon.yields.filter(|_| stiffness > 0.0));
            let shape = Shape::Responds {
                by: number(1.0),
                rest: Curve::band(stiffness, band),
                resist: Curve::line(damping, 0.0),
                within: None,
            };
            self.one(&on, shape);
        }
        self.rubbing(&length, tendon.friction);
        length
    }

    /// A measure less what it is at rest. That is a number that geometry finds, so the model keeps it.
    fn from_rest(&mut self, measure: &Measure) -> Measure {
        let slack: Measure = Prim::Own(self.own(self.dim(measure))).into();
        let found = self.live(Live::AtRest(measure.clone()));
        self.one(&slack, Shape::Sets(vec![[Signal::Live(found), number(0.0), number(0.0)]]));
        measure.clone().less(slack)
    }

    /// The pull of `Servo.parts` in `specs/physics/Electronics.lean`, with where the wave sends it as what is told. Its line of
    /// torque is the damping of the joint's own drive.
    fn servo(&mut self, servo: &Servo) {
        let Servo { name, joint, stiffness, damping, most } = servo;
        let Some(on) = self.ways[*joint].clone() else { return };
        self.names.parts.insert(self.next(), name.clone());
        let told = Signal::Live(self.live(Live::Given));
        let push = driven(&on, *stiffness, told, *damping, 0.0);
        self.one(&on, Shape::Gives(vec![Signal::Curve(Curve::between([-most, *most]), Box::new(push))]));
    }

    /// Its gain times what a person or a device asks for, held in the range of that first and in its most then.
    fn pull(&mut self, pull: &Pull, lengths: &[Measure]) {
        let Some(on) = (match pull.on {
            PullOn::Tendon(tendon) => Some(lengths[tendon].clone()),
            PullOn::Joint(joint) => self.ways[joint].clone(),
        }) else {
            return;
        };
        let live = Signal::Live(self.live(Live::Given));
        let held = |range: Option<[f64; 2]>, signal: Signal| match range {
            Some(range) => Signal::Curve(Curve::between(range), Box::new(signal)),
            None => signal,
        };
        let asked = held(pull.range, live);
        let Some(muscle) = &pull.muscle else {
            self.names.parts.insert(self.next(), pull.name.clone());
            return self.one(&on, Shape::Gives(vec![product(number(pull.gain), held(pull.most, asked))]));
        };
        for part in 0..4 {
            self.names.parts.insert(self.next() + part, pull.name.clone());
        }
        // `Pull.parts` of the proofs: what it makes, what it holds back with, and how awake it is, which follows what is asked.
        let on = if pull.gain > 0.0 { on.times(-1.0) } else { on };
        let awake: Measure = Prim::Own(self.own(Dim::NONE)).into();
        let is = || Signal::Value(awake.clone());
        let curve = |curve: &Curve, of: Signal| Signal::Curve(curve.clone(), Box::new(of));
        let plus = |one: Signal, other: Signal| Signal::Plus(Box::new(both(one, other)));
        let more = plus(asked, product(number(-1.0), is()));
        let makes = product(product(curve(&muscle.by_length, Signal::Value(on.clone())), curve(&muscle.by_speed, Signal::Rate(on.clone()))), is());
        let sleeps = || curve(&muscle.sleeps, is());
        let takes = plus(
            sleeps(),
            product(curve(&muscle.blends, more.clone()), plus(curve(&muscle.wakes, is()), product(number(-1.0), sleeps()))),
        );
        self.one(&on, Shape::Gives(vec![product(number(-pull.gain.abs()), held(pull.most, makes))]));
        self.one(&on, Shape::Responds { by: number(1.0), rest: muscle.rest.clone(), resist: Curve::NOTHING, within: None });
        self.one(&awake, Shape::Responds { by: takes, rest: Curve::NOTHING, resist: Curve::line(1.0, 0.0), within: None });
        self.one(&awake, Shape::Gives(vec![more]));
    }
}

fn product(one: Signal, other: Signal) -> Signal {
    Signal::Times(Box::new(both(one, other)))
}

/// `stiffness · (target − value) + damping · (speed − rate)`.
pub fn driven(on: &Measure, stiffness: f64, target: Signal, damping: f64, speed: f64) -> Signal {
    let less = |from: Signal, what: Signal| Signal::Plus(Box::new(both(from, Signal::Times(Box::new(both(number(-1.0), what))))));
    let term = |much: f64, of: Signal| Signal::Times(Box::new(both(number(much), of)));
    let still = term(stiffness, less(target, Signal::Value(on.clone())));
    let moving = term(damping, less(number(speed), Signal::Rate(on.clone())));
    Signal::Plus(Box::new(both(still, moving)))
}
