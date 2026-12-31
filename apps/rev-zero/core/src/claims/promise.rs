//! What can be claimed about a model that is a formula, and the check that a claim holds.
//!
//! `specs/geometry/Promises.lean` says what each kind means and proves both answers of [`Promise`]: what passes is true at
//! every point and every position of the sliders, and what is called broken is false. How the space is cut into pieces is
//! decided in `search.rs`, and nothing rests on that.
//!
//! Proved in `specs/geometry/Promises.lean`, and compared by the example `promises`.

use super::bounds::{Bounds, Maybe, ONE, exactly};
use super::form::{Form, Id, Step, Tape};

/// Part of space, whose numbers may follow the sliders.
#[derive(Clone, Copy, Debug)]
pub enum Region {
    /// From and to along x, y and z.
    Box([[Id; 2]; 3]),
    /// Round, along an axis, about the line through two coordinates, in the order of the axes that are left.
    Rod { axis: u32, center: [Id; 2], radius: Id, from: Id, to: Id },
    /// A rod with a rod of the radius `hole` taken out: the wall around a hole.
    Tube { axis: u32, center: [Id; 2], radius: Id, hole: Id, from: Id, to: Id },
    Ball { center: [Id; 3], radius: Id },
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Kind {
    /// No material in the region. Its skin may touch.
    Free,
    /// Nothing but material in the region.
    Solid,
    /// No material outside the region.
    Within,
}

/// The model: its formula, and the box that it is cut off at.
#[derive(Clone, Copy)]
pub struct Model {
    pub field: Id,
    pub bounds: [[Id; 2]; 3],
}

/// No claim is about more than about a kilometre from the origin.
const REACH: i64 = 1 << 52;
pub const SPACE: Bounds = Bounds { lo: -REACH, hi: REACH };

fn across(axis: u32) -> [u32; 2] {
    [u32::from(axis == 0), if axis == 2 { 1 } else { 2 }]
}

impl Region {
    /// A formula that is below zero inside the region.
    pub fn form(&self, form: &mut Form) -> Id {
        fn layer(form: &mut Form, axis: u32, [from, to]: [Id; 2]) -> Id {
            let at = form.put(Step::Axis(axis));
            let (below, above) = (form.less(from, at), form.less(at, to));
            form.put(Step::Max(below, above))
        }
        fn square(form: &mut Form, axis: u32, center: Id) -> Id {
            let at = form.put(Step::Axis(axis));
            let away = form.less(at, center);
            form.put(Step::Mul(away, away))
        }
        fn spread(form: &mut Form, axis: u32, center: [Id; 2]) -> Id {
            let [i, j] = across(axis);
            let (a, b) = (square(form, i, center[0]), square(form, j, center[1]));
            let sum = form.put(Step::Add(a, b));
            form.put(Step::Sqrt(sum))
        }
        match *self {
            Self::Box([x, y, z]) => {
                let (x, y) = (layer(form, 0, x), layer(form, 1, y));
                let flat = form.put(Step::Max(x, y));
                let z = layer(form, 2, z);
                form.put(Step::Max(flat, z))
            }
            Self::Rod { axis, center, radius, from, to } => {
                let spread = spread(form, axis, center);
                let side = form.less(spread, radius);
                let ends = layer(form, axis, [from, to]);
                form.put(Step::Max(side, ends))
            }
            Self::Tube { axis, center, radius, hole, from, to } => {
                let spread = spread(form, axis, center);
                let (outer, inner) = (form.less(spread, radius), form.less(hole, spread));
                let wall = form.put(Step::Max(outer, inner));
                let ends = layer(form, axis, [from, to]);
                form.put(Step::Max(wall, ends))
            }
            Self::Ball { center, radius } => {
                let [x, y, z] = [0, 1, 2].map(|axis| square(form, axis as u32, center[axis]));
                let flat = form.put(Step::Add(x, y));
                let sum = form.put(Step::Add(flat, z));
                let away = form.put(Step::Sqrt(sum));
                form.less(away, radius)
            }
        }
    }

    /// A box around the region for every position of the sliders. `None` when it might hold nothing at one of them:
    /// everything is true of nothing.
    fn around(&self, form: &mut Form, world: &[Bounds]) -> Option<[Bounds; 3]> {
        let of = |id: Id| {
            let (tape, mut work) = (Tape::new(form, &[id]), Vec::new());
            tape.bounds(world, &mut work);
            work[tape.roots[0]]
        };
        let numbers: Vec<(Id, Maybe)> = self.numbers().into_iter().map(|id| (id, of(id))).collect();
        let of = |id: Id| numbers.iter().find(|n| n.0 == id)?.1;
        // Both ends may follow the same slider, so what they share cancels: `above` in Lean.
        let mut from_to = |[from, to]: [Id; 2]| {
            let gap = form.less(to, from);
            let both = [gap, form.cancelled(gap, false)];
            Goal::new(form, both).is_above(world).then_some(())?;
            Some(Bounds { lo: of(from)?.lo, hi: of(to)?.hi })
        };
        let about = |center: Id, radius: Id| {
            let (center, radius) = (of(center)?, of(radius)?);
            (radius.lo > 0).then(|| Bounds { lo: center.lo - radius.hi, hi: center.hi + radius.hi })
        };
        let round = |axis: u32, center: [Id; 2], radius: Id, ends: Option<Bounds>| {
            let mut around = [ends?; 3];
            for (at, center) in across(axis).into_iter().zip(center) {
                around[at as usize] = about(center, radius)?;
            }
            Some(around)
        };
        match *self {
            Self::Box([x, y, z]) => Some([from_to(x)?, from_to(y)?, from_to(z)?]),
            Self::Rod { axis, center, radius, from, to } => round(axis, center, radius, from_to([from, to])),
            Self::Tube { axis, center, radius, hole, from, to } => {
                from_to([hole, radius])?;
                round(axis, center, radius, from_to([from, to]))
            }
            Self::Ball { center: [x, y, z], radius } => Some([about(x, radius)?, about(y, radius)?, about(z, radius)?]),
        }
    }

    fn numbers(&self) -> Vec<Id> {
        match *self {
            Self::Box(sides) => sides.concat(),
            Self::Rod { center, radius, from, to, .. } => vec![center[0], center[1], radius, from, to],
            Self::Tube { center, radius, hole, from, to, .. } => vec![center[0], center[1], radius, hole, from, to],
            Self::Ball { center, radius } => vec![center[0], center[1], center[2], radius],
        }
    }
}

/// A formula that has to be at most zero all over a box, as it stands and with its equal parts cancelled.
pub struct Goal {
    pub tape: Tape,
}

impl Goal {
    fn new(form: &Form, both: [Id; 2]) -> Self {
        Self { tape: Tape::new(form, &both) }
    }

    /// Everywhere in the box it has a value above zero.
    fn is_above(&self, over: &[Bounds]) -> bool {
        let mut work = Vec::new();
        self.tape.bounds(over, &mut work);
        let [plain, cancelled] = [0, 1].map(|i| work[self.tape.roots[i]]);
        plain.is_some_and(|plain| plain.lo > 0 || cancelled.is_some_and(|c| c.lo > 0))
    }

    /// The most that the formula comes to in the box, as far as is known.
    pub fn most(&self, over: &[Bounds], work: &mut Vec<Maybe>) -> f64 {
        self.tape.bounds(over, work);
        let [plain, cancelled] = [0, 1].map(|i| work[self.tape.roots[i]].map(|b| b.hi as f64));
        plain.map_or(f64::INFINITY, |plain| plain.min(cancelled.unwrap_or(plain)))
    }

    /// Everywhere in the box the formula has a value, and it is at most zero.
    pub fn is_settled(&self, over: &[Bounds], work: &mut Vec<Maybe>) -> bool {
        self.tape.bounds(over, work);
        let [plain, cancelled] = [0, 1].map(|i| work[self.tape.roots[i]]);
        plain.is_some_and(|plain| plain.hi <= 0 || cancelled.is_some_and(|c| c.hi <= 0))
    }
}

/// Decides how a box is cut. What is settled is true whatever it says.
pub trait Cut {
    /// Where to cut the box next, or `None` to give up. The box is `depth` cuts small.
    fn axis(&mut self, goal: &Goal, over: &[Bounds], depth: u32) -> Option<usize>;
}

/// Whether the goal is settled over all of the box, cut into pieces as `cut` says: `covers` in Lean.
pub fn covers(goal: &Goal, over: &[Bounds], cut: &mut impl Cut) -> bool {
    let mut work = Vec::new();
    let mut left = vec![(over.to_vec(), 0)];
    while let Some((over, depth)) = left.pop() {
        if goal.is_settled(&over, &mut work) {
            continue;
        }
        let Some(axis) = cut.axis(goal, &over, depth).filter(|axis| *axis < over.len()) else {
            return false;
        };
        let middle = (over[axis].lo + over[axis].hi) >> 1;
        let (mut first, mut second) = (over.clone(), over);
        first[axis].hi = middle;
        second[axis].lo = middle;
        left.push((second, depth + 1));
        left.push((first, depth + 1));
    }
    true
}

/// A claim, made ready to be checked.
pub struct Promise {
    pub kind: Kind,
    sliders: Vec<Bounds>,
    /// What has to be settled, and over which box. All of it for [`Kind::Solid`], one of the two for [`Kind::Within`].
    pub goals: Vec<(Goal, Vec<Bounds>)>,
    /// The region, the model and its box: each is below zero inside.
    parts: Tape,
    /// Above zero where the claim is false, for whoever looks for such a point.
    pub wrong: Tape,
}

impl Promise {
    /// `None` when the region or the model might hold nothing at some position of the sliders, or a number is not known.
    pub fn new(form: &mut Form, kind: Kind, model: Model, region: Region, sliders: &[Bounds]) -> Option<Self> {
        let edge = Region::Box(model.bounds);
        let world: Vec<Bounds> = [SPACE; 3].iter().chain(sliders).copied().collect();
        let (place, whole) = (region.around(form, &world)?, edge.around(form, &world)?);
        let (inside, rim) = (region.form(form), edge.form(form));
        let parts = Tape::new(form, &[inside, model.field, rim]);
        let fault = wrong(form, kind, inside, model.field, rim);
        let wrong = Tape::new(form, &[fault]);
        let over = |sides: [Bounds; 3]| sides.iter().chain(sliders).copied().collect::<Vec<_>>();
        let full = form.put(Step::Max(rim, model.field));
        let goals = match kind {
            Kind::Free => {
                let (a, b) = (form.neg(inside), form.neg(full));
                let both = std::array::from_fn(|i| Bounds {
                    lo: place[i].lo.max(whole[i].lo),
                    hi: place[i].hi.min(whole[i].hi),
                });
                vec![(form.or_else(a, b), over(both))]
            }
            Kind::Solid => {
                let outside = form.neg(inside);
                vec![(form.or_else(outside, rim), over(place)), (form.or_else(outside, model.field), over(place))]
            }
            Kind::Within => {
                let (rim, field) = (form.neg(rim), form.neg(full));
                vec![(form.or_else(inside, rim), over(whole)), (form.or_else(inside, field), over(whole))]
            }
        };
        let goals = goals.into_iter().map(|(goal, over)| (Goal::new(form, goal), over)).collect();
        (!form.is_too_long).then(|| Self { kind, sliders: sliders.to_vec(), goals, parts, wrong })
    }

    /// Whether the claim is true everywhere. `settle` says whether a goal is settled over a box, by [`covers`]; `false`
    /// says nothing.
    pub fn holds(&self, mut settle: impl FnMut(usize, &Goal, &[Bounds]) -> bool) -> bool {
        let mut each = self.goals.iter().enumerate().map(|(way, (goal, over))| {
            // The region lies wholly outside the model.
            (self.kind == Kind::Free && over.iter().any(|side| side.lo > side.hi)) || settle(way, goal, over)
        });
        if self.kind == Kind::Within { each.any(|settled| settled) } else { each.all(|settled| settled) }
    }

    /// Whether the claim is false at this one point and position of the sliders: `Kind.broken` in Lean.
    pub fn is_broken_at(&self, point: &[i64], work: &mut Vec<Maybe>) -> bool {
        let is_in = |(at, side): (&i64, &Bounds)| side.lo <= *at && *at <= side.hi;
        if point.len() != 3 + self.sliders.len() || !point.iter().zip([SPACE; 3].iter().chain(&self.sliders)).all(is_in) {
            return false;
        }
        let over: Vec<Bounds> = point.iter().map(|q| exactly(*q)).collect();
        self.parts.bounds(&over, work);
        let [inside, field, rim] = [0, 1, 2].map(|i| {
            work[self.parts.roots[i]].and_then(|b| if b.hi < 0 { Some(true) } else if b.lo > 0 { Some(false) } else { None })
        });
        match self.kind {
            Kind::Free => inside == Some(true) && field == Some(true) && rim == Some(true),
            Kind::Solid => inside == Some(true) && (field == Some(false) || rim == Some(false)),
            Kind::Within => inside == Some(false) && field == Some(true) && rim == Some(true),
        }
    }
}

/// A formula that is above zero where a claim is false.
fn wrong(form: &mut Form, kind: Kind, inside: Id, field: Id, rim: Id) -> Id {
    let model = form.put(Step::Max(field, rim));
    let (region, model) = match kind {
        Kind::Free => (form.neg(inside), form.neg(model)),
        Kind::Solid => (form.neg(inside), model),
        Kind::Within => (inside, form.neg(model)),
    };
    form.put(Step::Min(region, model))
}

/// A length in parts of one.
pub fn parts(value: f64) -> i64 {
    (value * ONE as f64) as i64
}
