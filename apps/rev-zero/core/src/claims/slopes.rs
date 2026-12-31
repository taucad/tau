//! Bounds of a formula over a box, together with how it slopes there: a plane that it stays close to. The surface of a model is
//! nearly flat in a small box, so this says far more about it than two numbers do.
//!
//! Step by step as `specs/geometry/Slopes.lean` proves it, in whole numbers of 2^-32.
//!
//! Proved in `specs/geometry/Slopes.lean`, and compared by the example `promises`.

use super::bounds::{self, Bounds, MOST, Maybe, ONE, RIGHT, exactly, fit};
use super::form::{Step, Tape};

/// A degree in radians is between this and one more.
const DEGREE: i64 = 74_961_320;

/// Times 2^32, the value is `n` times the way from the middle of the box, and something within `rest`.
#[derive(Clone, Copy, Debug)]
pub struct Slope {
    pub n: [i64; 3],
    pub rest: Bounds,
}

#[derive(Clone, Copy, Debug)]
pub struct Sloped {
    pub range: Bounds,
    pub slope: Slope,
}

/// The middle of a box, how far it goes each way, and what rounding a slope can cost in it.
pub struct Middle {
    pub at: [i64; 3],
    wide: [i64; 3],
    spare: i128,
}

fn down(a: i128) -> i128 {
    a >> 32
}

fn up(a: i128) -> i128 {
    -((-a) >> 32)
}

fn times(a: i64, b: i64) -> i128 {
    i128::from(a) * i128::from(b)
}

fn middle(a: Bounds) -> i64 {
    (a.lo + a.hi) >> 1
}

const fn level(range: Bounds) -> Sloped {
    Sloped { range, slope: Slope { n: [0; 3], rest: range } }
}

/// For an angle of at most `d` degrees: how far its cosine can be below one, and its sine from the angle itself.
fn bend(d: i64) -> (i128, i128) {
    let radians = up(times(d, DEGREE + 1));
    let square = up(radians * radians);
    (square / 2 + 1024, up(square * radians) / 6 + 1024)
}

impl Middle {
    pub fn new(over: &[Bounds]) -> Self {
        let side = |axis: usize| over.get(axis).copied().unwrap_or(exactly(0));
        let at = std::array::from_fn(|axis| middle(side(axis)));
        let wide: [i64; 3] = std::array::from_fn(|axis| (side(axis).hi - at[axis]).max(at[axis] - side(axis).lo));
        Self { at, wide, spare: down(wide.iter().copied().map(i128::from).sum()) + 1 }
    }

    /// What is `k` times the one and `l` times the other, and something within `rest`.
    fn mix(&self, range: Maybe, (k, a): (i64, &Sloped), (l, b): (i64, &Sloped), rest: (i128, i128)) -> Option<Sloped> {
        let range = range?;
        let ends = |k: i64, rest: Bounds| (times(k, rest.lo), times(k, rest.hi));
        let (a_ends, b_ends) = (ends(k, a.slope.rest), ends(l, b.slope.rest));
        let lo = down(a_ends.0.min(a_ends.1) + b_ends.0.min(b_ends.1)) + rest.0 - self.spare;
        let hi = up(a_ends.0.max(a_ends.1) + b_ends.0.max(b_ends.1)) + rest.1 + self.spare;
        let n = [0, 1, 2].map(|axis| down(times(k, a.slope.n[axis]) + times(l, b.slope.n[axis])));
        let is_small = n.iter().all(|n| n.abs() <= MOST.into());
        let Some(rest) = fit(lo, hi).filter(|_| is_small) else { return Some(level(range)) };
        let slope = Slope { n: n.map(|n| n as i64), rest };
        let reach = self.reach(&slope);
        fit(reach.0.max(range.lo.into()), reach.1.min(range.hi.into())).map(|range| Sloped { range, slope })
    }

    fn reach(&self, slope: &Slope) -> (i128, i128) {
        // Each is below 2^124.
        let far = down((0..3).map(|axis| times(slope.n[axis].abs(), self.wide[axis])).sum()) + 1;
        (i128::from(slope.rest.lo) - far, i128::from(slope.rest.hi) + far)
    }

    fn only(&self, range: Maybe, k: i64, a: &Sloped, rest: (i128, i128)) -> Option<Sloped> {
        self.mix(range, (k, a), (0, a), rest)
    }

    fn mul(&self, range: Maybe, a: &Sloped, b: &Sloped) -> Option<Sloped> {
        let (s, t) = (middle(a.range), middle(b.range));
        let around = |r: Bounds, m: i64| Bounds { lo: r.lo - m, hi: r.hi - m };
        let bend = bounds::mul(around(a.range, s), around(b.range, t))?;
        self.mix(range, (t, a), (s, b), (i128::from(bend.lo) - up(times(s, t)), i128::from(bend.hi) - down(times(s, t))))
    }

    fn square(&self, a: &Sloped) -> Option<Sloped> {
        let s = middle(a.range);
        let bend = bounds::square(Bounds { lo: a.range.lo - s, hi: a.range.hi - s })?;
        self.mix(bounds::square(a.range), (s, a), (s, a), (i128::from(bend.lo) - up(times(s, s)), i128::from(bend.hi) - down(times(s, s))))
    }

    fn sqrt(&self, a: &Sloped) -> Option<Sloped> {
        let range = bounds::sqrt(a.range)?;
        let Bounds { lo, hi } = a.range;
        if range.lo <= 0 {
            return Some(level(range));
        }
        let one = i128::from(ONE);
        let slope = (one * one).div_euclid(i128::from(range.lo) + i128::from(range.hi));
        let Some(k) = i64::try_from(slope).ok().filter(|k| *k > 0) else { return Some(level(range)) };
        // It is hollow: least at an end, and under each line that touches it.
        let low = (i128::from(range.lo) - up(times(k, lo))).min(i128::from(range.hi) - 1 - up(times(k, hi)));
        self.only(Some(range), k, a, (low, -(-(one * one)).div_euclid(4 * i128::from(k))))
    }

    /// One divided by what is above zero.
    fn under_one(&self, a: &Sloped) -> Option<Sloped> {
        let range = bounds::div(exactly(ONE), a.range)?;
        let Bounds { lo, hi } = a.range;
        let one = i128::from(ONE);
        let slope = (one * one * one).div_euclid(times(lo, hi));
        // So that its root can be taken.
        let Some(k) = i64::try_from(slope).ok().filter(|k| *k > 0 && *k < 1 << 60) else { return Some(level(range)) };
        let at = |y: i64| -(-(one * one)).div_euclid(i128::from(y)) + up(times(k, y));
        let low = i128::from(bounds::root(4 * one * i128::from(k)));
        self.only(Some(range), -k, a, (low, at(lo).max(at(hi))))
    }

    fn div(&self, a: &Sloped, b: &Sloped) -> Option<Sloped> {
        let range = bounds::div(a.range, b.range)?;
        if b.range.lo > 0 {
            return self.mul(Some(range), a, &self.under_one(b)?);
        }
        let turned = |a: &Sloped| self.only(Some(bounds::negative(a.range)), -ONE, a, (0, 0));
        let (a, b) = (turned(a)?, turned(b)?);
        self.mul(Some(range), &a, &self.under_one(&b)?)
    }

    fn sin(&self, a: &Sloped) -> Option<Sloped> {
        let range = bounds::sin(a.range);
        let s = middle(a.range);
        let d = (a.range.hi - s).max(s - a.range.lo);
        if d > RIGHT || s.abs() > 1 << 60 {
            return Some(level(range));
        }
        let (sine, cosine) = (bounds::sin(exactly(s)), bounds::sin(exactly(s + RIGHT)));
        let rate = bounds::mul(cosine, Bounds { lo: DEGREE, hi: DEGREE + 1 })?;
        let k = middle(rate);
        let (below, off) = bend(d);
        let off = up(times((rate.hi - k).max(k - rate.lo), d)) + 1 + off;
        let (low, high) = (down(-below * i128::from(sine.hi.max(0))), up(-below * i128::from(sine.lo.min(0))));
        self.only(Some(range), k, a, (i128::from(sine.lo) - up(times(k, s)) - off + low, i128::from(sine.hi) - down(times(k, s)) + off + high))
    }

    /// The lesser of two, or with `is_most` the greater.
    fn pick(&self, a: &Sloped, b: &Sloped, is_most: bool) -> Option<Sloped> {
        let gap = self.mix(bounds::sub(a.range, b.range), (ONE, a), (-ONE, b), (0, 0))?.range;
        let range = if is_most { bounds::max(a.range, b.range) } else { bounds::min(a.range, b.range) };
        if gap.hi <= 0 {
            return Some(if is_most { *b } else { *a });
        }
        if gap.lo >= 0 {
            return Some(if is_most { *a } else { *b });
        }
        // Between the two in the share that costs least: any share from none to all is right.
        let (lo, hi) = (i128::from(gap.lo), i128::from(gap.hi));
        let k = ((hi << 32) / (hi - lo)) as i64;
        let more = up(-i128::from(k) * lo).max(up(i128::from(ONE - k) * hi));
        if is_most { self.mix(range, (k, a), (ONE - k, b), (0, more)) } else { self.mix(range, (ONE - k, a), (k, b), (-more, 0)) }
    }
}

/// Follows every step of a tape over a box: `F.slope` in Lean.
pub fn follow(tape: &Tape, over: &[Bounds], out: &mut Vec<Option<Sloped>>) -> Middle {
    let m = Middle::new(over);
    out.clear();
    for step in &tape.steps {
        let of = |id: u32| out[id as usize];
        let two = |a: u32, b: u32, f: &dyn Fn(&Sloped, &Sloped) -> Option<Sloped>| f(&of(a)?, &of(b)?);
        let flat = |a: u32, f: fn(Bounds) -> Maybe| of(a).and_then(|a| f(a.range)).map(level);
        out.push(match step {
            Step::Axis(axis) => over.get(*axis as usize).and_then(|b| fit(b.lo.into(), b.hi.into())).map(|range| {
                let axis = *axis as usize;
                if axis > 2 {
                    return level(range);
                }
                let mut n = [0; 3];
                n[axis] = ONE;
                Sloped { range, slope: Slope { n, rest: exactly(m.at[axis]) } }
            }),
            Step::Number(bits) => super::form::number(f64::from_bits(*bits)).map(level),
            Step::Add(a, b) => two(*a, *b, &|a, b| m.mix(bounds::add(a.range, b.range), (ONE, a), (ONE, b), (0, 0))),
            Step::Sub(a, b) => two(*a, *b, &|a, b| m.mix(bounds::sub(a.range, b.range), (ONE, a), (-ONE, b), (0, 0))),
            Step::Mul(a, b) if a == b => of(*a).and_then(|a| m.square(&a)),
            Step::Mul(a, b) => two(*a, *b, &|a, b| m.mul(bounds::mul(a.range, b.range), a, b)),
            Step::Div(a, b) => two(*a, *b, &|a, b| m.div(a, b)),
            Step::Min(a, b) => two(*a, *b, &|a, b| m.pick(a, b, false)),
            Step::Max(a, b) => two(*a, *b, &|a, b| m.pick(a, b, true)),
            Step::Sqrt(a) => of(*a).and_then(|a| m.sqrt(&a)),
            Step::Sin(a) => of(*a).and_then(|a| m.sin(&a)),
            Step::Angle(a, b) => two(*a, *b, &|a, b| Some(level(bounds::angle(a.range, b.range)))),
            Step::Exp(a) => flat(*a, bounds::exp),
            Step::Ln(a) => flat(*a, bounds::ln),
            Step::Floor(a) => flat(*a, bounds::floor),
            Step::AtMost(a, b) => two(*a, *b, &|a, b| Some(level(bounds::at_most(a.range, b.range)))),
            Step::Pick(t, a, b) => match of(*t).map(|t| t.range) {
                None => None,
                Some(t) if t.lo > 0 => of(*a),
                Some(t) if t.hi <= 0 => of(*b),
                Some(_) => two(*a, *b, &|a, b| bounds::hull(a.range, b.range).map(level)),
            },
            Step::Sum(_) => None,
        });
    }
    m
}
