//! A formula as a list of steps, each written once, with its bounds over a box.
//!
//! `specs/geometry` proves the same steps on a tree. Here equal parts are one step, which changes no answer and saves
//! nearly all of the work.
//!
//! Proved in `specs/geometry/Steps.lean`, and compared by the example `promises`.

use std::collections::HashMap;
use std::rc::Rc;

use super::bounds::{self, Bounds, Maybe, ONE};

pub type Id = u32;

/// One step. Its arguments are earlier steps.
#[derive(Clone, PartialEq, Eq, Hash, Debug)]
pub enum Step {
    /// x, y and z of a point, then the sliders of the model.
    Axis(u32),
    /// The bits of a number.
    Number(u64),
    Add(Id, Id),
    Sub(Id, Id),
    Mul(Id, Id),
    Div(Id, Id),
    Min(Id, Id),
    Max(Id, Id),
    Sqrt(Id),
    /// Of an angle in degrees.
    Sin(Id),
    /// `atan2(y, x)` in degrees.
    Angle(Id, Id),
    Exp(Id),
    Ln(Id),
    Floor(Id),
    /// 1 when the first is at most the second, else 0.
    AtMost(Id, Id),
    /// The second when the first is above zero, else the third.
    Pick(Id, Id, Id),
    /// Whole multiples added up. Only what a formula was taken apart into has these.
    Sum(Rc<[(i64, Id)]>),
}

/// Whole multiples of steps, under least and greatest. In this form equal parts cancel.
#[derive(Clone)]
enum Apart {
    Sum(Vec<(i64, Id)>),
    Least(Rc<Apart>, Rc<Apart>),
    Greatest(Rc<Apart>, Rc<Apart>),
}

/// More pieces than this are not taken apart, and no larger multiples.
const MOST_PIECES: usize = 512;
const MOST_BRANCHES: usize = 1024;
const MOST_TIMES: u128 = 1 << 40;

impl Apart {
    fn size(&self) -> usize {
        match self {
            Self::Sum(_) => 1,
            Self::Least(a, b) | Self::Greatest(a, b) => a.size() + b.size(),
        }
    }

    fn largest(&self) -> u64 {
        match self {
            Self::Sum(terms) => terms.iter().map(|t| t.0.unsigned_abs()).max().unwrap_or(0),
            Self::Least(a, b) | Self::Greatest(a, b) => a.largest().max(b.largest()),
        }
    }

    fn plus(&self, other: &Self, steps: &[Step]) -> Self {
        let both = |a: &Rc<Self>, b: &Rc<Self>, f: &dyn Fn(&Self) -> Self| (Rc::new(f(a)), Rc::new(f(b)));
        match (self, other) {
            // The greatest goes outermost. It is the same number, but its bounds are closer: each part of a wall may then
            // be settled by another side of the region.
            (Self::Greatest(a, b), _) => {
                let (a, b) = both(a, b, &|x| x.plus(other, steps));
                Self::Greatest(a, b)
            }
            (_, Self::Greatest(a, b)) => {
                let (a, b) = both(a, b, &|x| self.plus(x, steps));
                Self::Greatest(a, b)
            }
            (Self::Least(a, b), _) => {
                let (a, b) = both(a, b, &|x| x.plus(other, steps));
                Self::Least(a, b)
            }
            (_, Self::Least(a, b)) => {
                let (a, b) = both(a, b, &|x| self.plus(x, steps));
                Self::Least(a, b)
            }
            (Self::Sum(a), Self::Sum(b)) => {
                let mut sum = b.clone();
                // What is there already, as it is or as its half or its double, is counted together.
                for (n, step) in a {
                    let few = |m: i64| n.unsigned_abs().max(m.unsigned_abs()) as u128 <= MOST_TIMES;
                    let found = sum.iter().enumerate().find_map(|(at, &(m, there))| {
                        let together = if there == *step {
                            (n + m, there)
                        } else if few(m) && is_half(steps, *step, there) {
                            (n + 2 * m, *step)
                        } else if few(m) && is_half(steps, there, *step) {
                            (2 * n + m, there)
                        } else {
                            return None;
                        };
                        Some((at, together))
                    });
                    match found {
                        Some((at, (0, _))) => drop(sum.remove(at)),
                        Some((at, together)) => sum[at] = together,
                        None => sum.push((*n, *step)),
                    }
                }
                Self::Sum(sum)
            }
        }
    }

    /// At most zero where one of the two is. Each part of a greatest may be settled in its own way.
    fn or_else(self: &Rc<Self>, other: &Rc<Self>, steps: &[Step]) -> Rc<Self> {
        Rc::new(match (&**self, &**other) {
            (Self::Greatest(a, b), _) => Self::Greatest(a.or_else(other, steps), b.or_else(other, steps)),
            (_, Self::Greatest(a, b)) => Self::Greatest(self.or_else(a, steps), self.or_else(b, steps)),
            (_, Self::Least(a, b)) => Self::Least(self.or_else(a, steps), self.or_else(b, steps)),
            (Self::Least(a, b), _) => Self::Least(a.or_else(other, steps), b.or_else(other, steps)),
            _ => Self::Least(Rc::new(Self::Least(Rc::clone(self), Rc::clone(other))), Rc::new(self.plus(other, steps))),
        })
    }

    fn times(&self, n: i64) -> Self {
        let both = |a: &Self, b: &Self| (Rc::new(a.times(n)), Rc::new(b.times(n)));
        match self {
            Self::Sum(terms) => Self::Sum(terms.iter().map(|t| (n * t.0, t.1)).collect()),
            Self::Least(a, b) | Self::Greatest(a, b) => {
                let turns = n < 0;
                let (x, y) = both(a, b);
                if matches!(self, Self::Least(..)) != turns { Self::Least(x, y) } else { Self::Greatest(x, y) }
            }
        }
    }

    /// Every part of every sum changed by `scale`, which must scale by something not below zero.
    fn each(&self, scale: &mut impl FnMut(Id) -> Id) -> Self {
        self.over(&mut |n, part| (n, scale(part)))
    }

    /// The same, where `scale` may change how many times a part is taken.
    fn over(&self, scale: &mut impl FnMut(i64, Id) -> (i64, Id)) -> Self {
        match self {
            Self::Sum(terms) => Self::Sum(terms.iter().map(|t| scale(t.0, t.1)).collect()),
            Self::Least(a, b) => {
                let a = a.over(scale);
                Self::Least(Rc::new(a), Rc::new(b.over(scale)))
            }
            Self::Greatest(a, b) => {
                let a = a.over(scale);
                Self::Greatest(Rc::new(a), Rc::new(b.over(scale)))
            }
        }
    }
}

/// Whether one is written as half of the other: see `Form::divided`.
fn is_half(steps: &[Step], half: Id, of: Id) -> bool {
    match (&steps[half as usize], &steps[of as usize]) {
        (Step::Div(a, two), _) if *a == of => steps[*two as usize] == Step::Number(2.0_f64.to_bits()),
        (Step::Number(half), Step::Number(of)) => {
            let (half, of) = (f64::from_bits(*half), f64::from_bits(*of));
            half * 2.0 == of && of / 2.0 == half
        }
        _ => false,
    }
}

/// Steps before a formula is refused.
const MAXIMUM_STEPS: usize = 60_000;

#[derive(Default)]
pub struct Form {
    pub steps: Vec<Step>,
    known: HashMap<Step, Id>,
    apart: HashMap<(Id, bool), Rc<Apart>>,
    /// It grew longer than is allowed, so nothing may be said of it.
    pub is_too_long: bool,
}

// The names are those of `Steps.lean`, which proves what each comes to.
impl Form {
    pub fn put(&mut self, step: Step) -> Id {
        if let Some(id) = self.known.get(&step) {
            return *id;
        }
        if self.steps.len() >= MAXIMUM_STEPS {
            self.is_too_long = true;
            return 0;
        }
        let id = self.steps.len() as Id;
        self.steps.push(step.clone());
        self.known.insert(step, id);
        id
    }

    pub fn number(&mut self, value: f64) -> Id {
        self.put(Step::Number(if value == 0.0 { 0.0_f64 } else { value }.to_bits()))
    }

    pub fn value(&self, id: Id) -> Option<f64> {
        match self.steps[id as usize] {
            Step::Number(bits) => Some(f64::from_bits(bits)),
            _ => None,
        }
    }

    // Less a number below zero is more, and the other way round, so that the same distance is written in one way.

    pub fn less(&mut self, a: Id, b: Id) -> Id {
        match self.value(b) {
            Some(0.0) => a,
            Some(n) if n < 0.0 => {
                let other = self.number(-n);
                self.put(Step::Add(a, other))
            }
            _ => self.put(Step::Sub(a, b)),
        }
    }

    pub fn more(&mut self, a: Id, b: Id) -> Id {
        match (self.value(a), self.value(b)) {
            (_, Some(0.0)) => a,
            (Some(0.0), _) => b,
            (_, Some(n)) if n < 0.0 => {
                let other = self.number(-n);
                self.put(Step::Sub(a, other))
            }
            _ => self.put(Step::Add(a, b)),
        }
    }

    pub fn neg(&mut self, a: Id) -> Id {
        let minus = self.number(-1.0);
        self.put(Step::Mul(minus, a))
    }

    pub fn abs(&mut self, a: Id) -> Id {
        let (other, zero) = (self.neg(a), self.number(0.0));
        let larger = self.put(Step::Max(a, other));
        self.put(Step::Max(larger, zero))
    }

    pub fn up(&mut self, a: Id) -> Id {
        let other = self.neg(a);
        let floor = self.put(Step::Floor(other));
        self.neg(floor)
    }

    /// The whole part of `a` when it is above zero, less that of `b`.
    fn whole_parts(&mut self, a: Id, b: Id) -> Id {
        let zero = self.number(0.0);
        let [a, b] = [a, b].map(|x| {
            let floor = self.put(Step::Floor(x));
            self.put(Step::Max(zero, floor))
        });
        self.put(Step::Sub(a, b))
    }

    pub fn cut_off(&mut self, a: Id) -> Id {
        let other = self.neg(a);
        self.whole_parts(a, other)
    }

    pub fn round(&mut self, a: Id) -> Id {
        let half = self.number(0.5);
        let (above, below) = (self.put(Step::Add(a, half)), self.put(Step::Sub(half, a)));
        self.whole_parts(above, below)
    }

    pub fn rest(&mut self, a: Id, b: Id) -> Id {
        let ratio = self.put(Step::Div(a, b));
        let whole = self.cut_off(ratio);
        let taken = self.put(Step::Mul(b, whole));
        self.put(Step::Sub(a, taken))
    }

    /// 1 when `a` is under `b`.
    pub fn under(&mut self, a: Id, b: Id) -> Id {
        let (one, other) = (self.number(1.0), self.put(Step::AtMost(b, a)));
        self.put(Step::Sub(one, other))
    }

    pub fn same(&mut self, a: Id, b: Id) -> Id {
        let (x, y) = (self.put(Step::AtMost(a, b)), self.put(Step::AtMost(b, a)));
        self.put(Step::Min(x, y))
    }

    pub fn differ(&mut self, a: Id, b: Id) -> Id {
        let (one, same) = (self.number(1.0), self.same(a, b));
        self.put(Step::Sub(one, same))
    }

    pub fn truth(&mut self, a: Id) -> Id {
        let zero = self.number(0.0);
        self.differ(a, zero)
    }

    pub fn both(&mut self, a: Id, b: Id) -> Id {
        let (a, b) = (self.truth(a), self.truth(b));
        self.put(Step::Min(a, b))
    }

    pub fn one_of(&mut self, a: Id, b: Id) -> Id {
        let (a, b) = (self.truth(a), self.truth(b));
        self.put(Step::Max(a, b))
    }

    pub fn sign(&mut self, a: Id) -> Id {
        let zero = self.number(0.0);
        let (above, below) = (self.under(zero, a), self.under(a, zero));
        self.put(Step::Sub(above, below))
    }

    pub fn either(&mut self, t: Id, a: Id, b: Id) -> Id {
        let t = self.truth(t);
        self.put(Step::Pick(t, a, b))
    }

    pub fn cos(&mut self, a: Id) -> Id {
        let right = self.number(90.0);
        let ahead = self.put(Step::Add(a, right));
        self.put(Step::Sin(ahead))
    }

    pub fn tan(&mut self, a: Id) -> Id {
        let (sin, cos) = (self.put(Step::Sin(a)), self.cos(a));
        self.put(Step::Div(sin, cos))
    }

    fn beyond(&mut self, a: Id) -> Id {
        let (one, square) = (self.number(1.0), self.put(Step::Mul(a, a)));
        let rest = self.put(Step::Sub(one, square));
        self.put(Step::Sqrt(rest))
    }

    pub fn asin(&mut self, a: Id) -> Id {
        let beyond = self.beyond(a);
        self.put(Step::Angle(a, beyond))
    }

    pub fn acos(&mut self, a: Id) -> Id {
        let beyond = self.beyond(a);
        self.put(Step::Angle(beyond, a))
    }

    pub fn atan(&mut self, a: Id) -> Id {
        let one = self.number(1.0);
        self.put(Step::Angle(a, one))
    }

    pub fn log(&mut self, a: Id) -> Id {
        let ten = self.number(10.0);
        let (a, ten) = (self.put(Step::Ln(a)), self.put(Step::Ln(ten)));
        self.put(Step::Div(a, ten))
    }

    /// A whole power, by squares.
    pub fn power(&mut self, a: Id, n: u32) -> Id {
        match n {
            0 => self.number(1.0),
            1 => a,
            _ => {
                let half = self.power(a, n / 2);
                let square = self.put(Step::Mul(half, half));
                if n.is_multiple_of(2) { square } else { self.put(Step::Mul(a, square)) }
            }
        }
    }

    /// Any power of a number above zero.
    pub fn any_power(&mut self, a: Id, b: Id) -> Id {
        let ln = self.put(Step::Ln(a));
        let product = self.put(Step::Mul(b, ln));
        self.put(Step::Exp(product))
    }

    pub fn pow(&mut self, a: Id, b: Id) -> Id {
        match self.value(b) {
            Some(0.5) => self.put(Step::Sqrt(a)),
            Some(n) if n.fract() == 0.0 && n.abs() <= 64.0 => {
                let power = self.power(a, n.abs() as u32);
                if n >= 0.0 {
                    return power;
                }
                let one = self.number(1.0);
                self.put(Step::Div(one, power))
            }
            _ => self.any_power(a, b),
        }
    }

    /// At most zero just where one of the two is, as it stands and with equal parts cancelled. The sum adds nothing, but in
    /// it they cancel.
    pub fn or_else(&mut self, a: Id, b: Id) -> [Id; 2] {
        let (least, sum) = (self.put(Step::Min(a, b)), self.put(Step::Add(a, b)));
        let plain = self.put(Step::Min(least, sum));
        let (x, y) = (self.take_apart(a, true), self.take_apart(b, true));
        if x.size() * y.size() > MOST_PIECES {
            return [plain, plain];
        }
        let parts = x.or_else(&y, &self.steps);
        [plain, self.put_together(&parts)]
    }

    // Taking a formula apart: `F.norm` in `Fields.lean`.

    fn whole(&self, id: Id) -> Option<i64> {
        self.value(id).filter(|v| v.fract() == 0.0 && v.abs() < 9e18).map(|v| v as i64)
    }

    fn is_positive(&self, id: Id) -> bool {
        self.value(id).is_some_and(|v| v > 0.0)
    }

    /// A sum of squares, and nothing else.
    fn is_squares(&self, id: Id) -> bool {
        match self.steps[id as usize] {
            Step::Mul(a, b) => a == b,
            Step::Add(a, b) => self.is_squares(a) && self.is_squares(b),
            _ => false,
        }
    }

    /// The greatest side of a sum of squares, either way round.
    fn sides(&mut self, id: Id) -> Rc<Apart> {
        let (a, b) = match self.steps[id as usize] {
            Step::Mul(a, _) => (self.take_apart(a, false), Rc::new(self.take_apart(a, true).times(-1))),
            Step::Add(a, b) => (self.sides(a), self.sides(b)),
            _ => return Rc::new(Apart::Sum(Vec::new())),
        };
        Rc::new(Apart::Greatest(a, b))
    }

    /// `up` says that a bound from above is wanted. Where a root of squares counts against that, it is said aloud that the
    /// root is no less than each side: √(a² + b²) ≥ |a|. What only touches then cancels.
    fn take_apart(&mut self, id: Id, up: bool) -> Rc<Apart> {
        if let Some(known) = self.apart.get(&(id, up)) {
            return Rc::clone(known);
        }
        let alone = || Apart::Sum(vec![(1, id)]);
        let fits = |n: i64, x: &Apart| u128::from(n.unsigned_abs()) * u128::from(x.largest()) <= MOST_TIMES;
        let apart = match self.steps[id as usize] {
            Step::Add(a, b) => {
                let (x, y) = (self.take_apart(a, up), self.take_apart(b, up));
                if x.size() * y.size() <= MOST_PIECES { x.plus(&y, &self.steps) } else { alone() }
            }
            Step::Sub(a, b) => {
                let (x, y) = (self.take_apart(a, up), self.take_apart(b, !up));
                if x.size() * y.size() <= MOST_PIECES { x.plus(&y.times(-1), &self.steps) } else { alone() }
            }
            Step::Mul(a, b) => match (self.whole(a), self.whole(b)) {
                (Some(n), _) => {
                    let y = self.take_apart(b, up == (n >= 0));
                    if fits(n, &y) { y.times(n) } else { alone() }
                }
                (None, Some(n)) => {
                    let x = self.take_apart(a, up == (n >= 0));
                    if fits(n, &x) { x.times(n) } else { alone() }
                }
                (None, None) if self.is_positive(a) => {
                    self.take_apart(b, up).each(&mut |part| self.put(Step::Mul(a, part)))
                }
                (None, None) if self.is_positive(b) => {
                    self.take_apart(a, up).each(&mut |part| self.put(Step::Mul(b, part)))
                }
                (None, None) => alone(),
            },
            Step::Div(a, b) if self.is_positive(b) => {
                self.take_apart(a, up).over(&mut |n, part| self.divided(n, part, b))
            }
            Step::Min(a, b) => {
                let (x, y) = (self.take_apart(a, up), self.take_apart(b, up));
                if x.size() + y.size() <= MOST_BRANCHES { Apart::Least(x, y) } else { alone() }
            }
            Step::Max(a, b) => {
                let (x, y) = (self.take_apart(a, up), self.take_apart(b, up));
                if x.size() + y.size() <= MOST_BRANCHES { Apart::Greatest(x, y) } else { alone() }
            }
            Step::Sqrt(a) if !up && self.is_squares(a) => {
                let sides = self.sides(a);
                if sides.size() <= MOST_PIECES { Apart::Greatest(Rc::new(alone()), sides) } else { alone() }
            }
            _ => alone(),
        };
        let apart = Rc::new(apart);
        self.apart.insert((id, up), Rc::clone(&apart));
        apart
    }

    /// One part of a sum divided by `by`, which is above zero. What was multiplied by it before is as it was, so `2 * r / 2`
    /// cancels with `r`. Half of a number is a number.
    fn divided(&mut self, times: i64, part: Id, by: Id) -> (i64, Id) {
        match (self.whole(by), self.value(part)) {
            (Some(n), _) if times % n == 0 => (times / n, part),
            (Some(2), Some(value)) if value / 2.0 * 2.0 == value => (times, self.number(value / 2.0)),
            _ => (times, self.put(Step::Div(part, by))),
        }
    }

    fn put_together(&mut self, apart: &Apart) -> Id {
        match apart {
            Apart::Sum(terms) => match terms[..] {
                [(1, id)] => id,
                _ => self.put(Step::Sum(terms.clone().into())),
            },
            Apart::Least(a, b) => {
                let (a, b) = (self.put_together(a), self.put_together(b));
                self.put(Step::Min(a, b))
            }
            Apart::Greatest(a, b) => {
                let (a, b) = (self.put_together(a), self.put_together(b));
                self.put(Step::Max(a, b))
            }
        }
    }

    /// The same formula as sums in which equal parts have cancelled, for a bound from above or from below.
    pub fn cancelled(&mut self, id: Id, up: bool) -> Id {
        let apart = self.take_apart(id, up);
        self.put_together(&apart)
    }
}

/// The steps that a few formulas need, in order.
pub struct Tape {
    pub(super) steps: Vec<Step>,
    /// Where each asked-for formula is.
    pub roots: Vec<usize>,
}

impl Tape {
    pub fn new(form: &Form, roots: &[Id]) -> Self {
        let mut needed = vec![false; form.steps.len()];
        roots.iter().for_each(|id| needed[*id as usize] = true);
        roots.iter().for_each(|id| mark(&form.steps, *id as usize, &mut needed));
        let mut places = vec![0; form.steps.len()];
        let mut steps = Vec::new();
        for (id, step) in form.steps.iter().enumerate().filter(|(id, _)| needed[*id]) {
            places[id] = steps.len() as Id;
            steps.push(moved(step, &places));
        }
        Self { steps, roots: roots.iter().map(|id| places[*id as usize] as usize).collect() }
    }

    pub fn len(&self) -> usize {
        self.steps.len()
    }

    /// Bounds of every step over a box: `F.range` in Lean.
    pub fn bounds(&self, over: &[Bounds], out: &mut Vec<Maybe>) {
        out.clear();
        for step in &self.steps {
            let of = |id: Id| out[id as usize];
            let two = |a: Id, b: Id, f: fn(Bounds, Bounds) -> Maybe| of(a).zip(of(b)).and_then(|(a, b)| f(a, b));
            let bounds = match step {
                Step::Axis(axis) => over.get(*axis as usize).and_then(|b| bounds::fit(b.lo.into(), b.hi.into())),
                Step::Number(bits) => number(f64::from_bits(*bits)),
                Step::Add(a, b) => two(*a, *b, bounds::add),
                Step::Sub(a, b) => two(*a, *b, bounds::sub),
                Step::Mul(a, b) if a == b => of(*a).and_then(bounds::square),
                Step::Mul(a, b) => two(*a, *b, bounds::mul),
                Step::Div(a, b) => two(*a, *b, bounds::div),
                Step::Min(a, b) => two(*a, *b, bounds::min),
                Step::Max(a, b) => two(*a, *b, bounds::max),
                Step::Sqrt(a) => of(*a).and_then(bounds::sqrt),
                Step::Sin(a) => of(*a).map(bounds::sin),
                Step::Angle(a, b) => two(*a, *b, |a, b| Some(bounds::angle(a, b))),
                Step::Exp(a) => of(*a).and_then(bounds::exp),
                Step::Ln(a) => of(*a).and_then(bounds::ln),
                Step::Floor(a) => of(*a).and_then(bounds::floor),
                Step::AtMost(a, b) => two(*a, *b, |a, b| Some(bounds::at_most(a, b))),
                Step::Pick(t, a, b) => match of(*t) {
                    None => None,
                    Some(t) if t.lo > 0 => of(*a),
                    Some(t) if t.hi <= 0 => of(*b),
                    Some(_) => two(*a, *b, bounds::hull),
                },
                Step::Sum(terms) => terms
                    .iter()
                    .try_fold((0_i128, 0_i128), |(lo, hi), (n, id)| {
                        let (b, n) = (of(*id)?, i128::from(*n));
                        let (x, y) = (n * i128::from(b.lo), n * i128::from(b.hi));
                        Some((lo + x.min(y), hi + x.max(y)))
                    })
                    .and_then(|(lo, hi)| bounds::fit(lo, hi)),
            };
            out.push(bounds);
        }
    }

    /// The values at a point in ordinary numbers, which decide where to look and nothing else.
    pub fn values(&self, at: &[f64], out: &mut Vec<f64>) {
        out.clear();
        for step in &self.steps {
            let of = |id: &Id| out[*id as usize];
            let value = match step {
                Step::Axis(axis) => at[*axis as usize],
                Step::Number(bits) => f64::from_bits(*bits),
                Step::Add(a, b) => of(a) + of(b),
                Step::Sub(a, b) => of(a) - of(b),
                Step::Mul(a, b) => of(a) * of(b),
                Step::Div(a, b) => of(a) / of(b),
                Step::Min(a, b) => of(a).min(of(b)),
                Step::Max(a, b) => of(a).max(of(b)),
                Step::Sqrt(a) => of(a).sqrt(),
                Step::Sin(a) => of(a).to_radians().sin(),
                Step::Angle(a, b) => of(a).atan2(of(b)).to_degrees(),
                Step::Exp(a) => of(a).exp(),
                Step::Ln(a) => of(a).ln(),
                Step::Floor(a) => of(a).floor(),
                Step::AtMost(a, b) => f64::from(u8::from(of(a) <= of(b))),
                Step::Pick(t, a, b) => if of(t) > 0.0 { of(a) } else { of(b) },
                Step::Sum(terms) => terms.iter().map(|(n, id)| *n as f64 * of(id)).sum(),
            };
            out.push(value);
        }
    }

    /// How fast the formula at `root` changes with every axis, by one run backwards from the values at a point.
    pub fn rates(&self, root: usize, values: &[f64], axes: usize, work: &mut Vec<f64>) -> Vec<f64> {
        work.clear();
        work.resize(self.steps.len(), 0.0);
        work[root] = 1.0;
        let mut rates = vec![0.0; axes];
        for place in (0..=root).rev() {
            let rate = work[place];
            if rate == 0.0 || !rate.is_finite() {
                continue;
            }
            let of = |id: &Id| values[*id as usize];
            let mut give = |id: &Id, by: f64| work[*id as usize] += rate * by;
            match &self.steps[place] {
                Step::Axis(axis) => rates[*axis as usize] += rate,
                Step::Number(_) | Step::Floor(_) | Step::AtMost(..) => {}
                Step::Add(a, b) => {
                    give(a, 1.0);
                    give(b, 1.0);
                }
                Step::Sub(a, b) => {
                    give(a, 1.0);
                    give(b, -1.0);
                }
                Step::Mul(a, b) => {
                    give(a, of(b));
                    give(b, of(a));
                }
                Step::Div(a, b) => {
                    give(a, 1.0 / of(b));
                    give(b, -of(a) / (of(b) * of(b)));
                }
                Step::Min(a, b) => give(if of(a) <= of(b) { a } else { b }, 1.0),
                Step::Max(a, b) => give(if of(a) >= of(b) { a } else { b }, 1.0),
                Step::Sqrt(a) => give(a, 0.5 / values[place].max(1e-9)),
                Step::Sin(a) => give(a, of(a).to_radians().cos().to_radians()),
                Step::Angle(y, x) => {
                    let square = (of(y) * of(y) + of(x) * of(x)).max(1e-9);
                    give(y, (of(x) / square).to_degrees());
                    give(x, (-of(y) / square).to_degrees());
                }
                Step::Exp(a) => give(a, values[place]),
                Step::Ln(a) => give(a, 1.0 / of(a)),
                Step::Pick(t, a, b) => give(if of(t) > 0.0 { a } else { b }, 1.0),
                Step::Sum(terms) => terms.iter().for_each(|(n, id)| give(id, *n as f64)),
            }
        }
        rates
    }
}

/// A number that a computer holds, in parts of one. Scaling by a power of two is exact.
pub(super) fn number(value: f64) -> Maybe {
    let parts = value * ONE as f64;
    (parts.abs() <= bounds::MOST as f64)
        .then(|| bounds::fit((parts.floor() as i64).into(), (parts.ceil() as i64).into()))
        .flatten()
}

fn arguments(step: &Step, mut each: impl FnMut(Id)) {
    match step {
        Step::Axis(_) | Step::Number(_) => {}
        Step::Sqrt(a) | Step::Sin(a) | Step::Exp(a) | Step::Ln(a) | Step::Floor(a) => each(*a),
        Step::Add(a, b) | Step::Sub(a, b) | Step::Mul(a, b) | Step::Div(a, b) | Step::Min(a, b) | Step::Max(a, b)
        | Step::Angle(a, b) | Step::AtMost(a, b) => {
            each(*a);
            each(*b);
        }
        Step::Pick(t, a, b) => [t, a, b].into_iter().for_each(|id| each(*id)),
        Step::Sum(terms) => terms.iter().for_each(|(_, id)| each(*id)),
    }
}

fn mark(steps: &[Step], from: usize, needed: &mut [bool]) {
    let mut left = vec![from];
    while let Some(id) = left.pop() {
        arguments(&steps[id], |id| {
            if !std::mem::replace(&mut needed[id as usize], true) {
                left.push(id as usize);
            }
        });
    }
}

fn moved(step: &Step, places: &[Id]) -> Step {
    let to = |id: &Id| places[*id as usize];
    match step {
        Step::Axis(_) | Step::Number(_) => step.clone(),
        Step::Add(a, b) => Step::Add(to(a), to(b)),
        Step::Sub(a, b) => Step::Sub(to(a), to(b)),
        Step::Mul(a, b) => Step::Mul(to(a), to(b)),
        Step::Div(a, b) => Step::Div(to(a), to(b)),
        Step::Min(a, b) => Step::Min(to(a), to(b)),
        Step::Max(a, b) => Step::Max(to(a), to(b)),
        Step::Sqrt(a) => Step::Sqrt(to(a)),
        Step::Sin(a) => Step::Sin(to(a)),
        Step::Angle(a, b) => Step::Angle(to(a), to(b)),
        Step::Exp(a) => Step::Exp(to(a)),
        Step::Ln(a) => Step::Ln(to(a)),
        Step::Floor(a) => Step::Floor(to(a)),
        Step::AtMost(a, b) => Step::AtMost(to(a), to(b)),
        Step::Pick(t, a, b) => Step::Pick(to(t), to(a), to(b)),
        Step::Sum(terms) => Step::Sum(terms.iter().map(|(n, id)| (*n, to(id))).collect()),
    }
}
