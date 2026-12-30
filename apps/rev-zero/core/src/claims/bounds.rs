//! Bounds in whole numbers of 2^-32, rounded outwards.
//!
//! The same steps as `specs/geometry/Bounds.lean` and `Waves.lean`, which prove that what a step gives lies between the
//! two numbers. Whatever is not certain is `None`. No number here is a float but the first guess of a root, which is
//! put right afterwards, so every device gives the same answer.

/// How many parts one is divided into.
pub const ONE: i64 = 1 << 32;
/// Beyond this a number is given up on. Two of them still add up in 64 bits, and multiply in 128.
pub const MOST: i64 = 1 << 62;
/// 90 and 180 degrees.
pub const RIGHT: i64 = 90 * ONE;
pub const HALF: i64 = 180 * ONE;

/// The value lies between the two.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Bounds {
    pub lo: i64,
    pub hi: i64,
}

pub type Maybe = Option<Bounds>;

pub const fn exactly(q: i64) -> Bounds {
    Bounds { lo: q, hi: q }
}

pub fn fit(lo: i128, hi: i128) -> Maybe {
    (-i128::from(MOST) <= lo && lo <= hi && hi <= i128::from(MOST)).then_some(Bounds { lo: lo as i64, hi: hi as i64 })
}

/// The whole number at or above `a / 2^32`.
fn up(a: i128) -> i128 {
    -((-a) >> 32)
}

fn up_by(a: i128, b: i128) -> i128 {
    -(-a).div_euclid(b)
}

pub fn add(a: Bounds, b: Bounds) -> Maybe {
    fit(i128::from(a.lo) + i128::from(b.lo), i128::from(a.hi) + i128::from(b.hi))
}

pub fn sub(a: Bounds, b: Bounds) -> Maybe {
    fit(i128::from(a.lo) - i128::from(b.hi), i128::from(a.hi) - i128::from(b.lo))
}

pub fn negative(a: Bounds) -> Bounds {
    Bounds { lo: -a.hi, hi: -a.lo }
}

pub fn min(a: Bounds, b: Bounds) -> Maybe {
    fit(a.lo.min(b.lo).into(), a.hi.min(b.hi).into())
}

pub fn max(a: Bounds, b: Bounds) -> Maybe {
    fit(a.lo.max(b.lo).into(), a.hi.max(b.hi).into())
}

/// What holds both.
pub fn hull(a: Bounds, b: Bounds) -> Maybe {
    fit(a.lo.min(b.lo).into(), a.hi.max(b.hi).into())
}

fn product(a: Bounds, b: Bounds) -> (i128, i128) {
    let [al, ah, bl, bh] = [a.lo, a.hi, b.lo, b.hi].map(i128::from);
    let (p, q, r, s) = (al * bl, al * bh, ah * bl, ah * bh);
    (p.min(q).min(r.min(s)) >> 32, up(p.max(q).max(r.max(s))))
}

pub fn mul(a: Bounds, b: Bounds) -> Maybe {
    let (lo, hi) = product(a, b);
    fit(lo, hi)
}

/// A number times itself, which is never below zero.
pub fn square(a: Bounds) -> Maybe {
    let least = if a.lo >= 0 { a.lo } else if a.hi <= 0 { -a.hi } else { 0 };
    let most = a.lo.abs().max(a.hi.abs());
    let [least, most] = [least, most].map(i128::from);
    fit((least * least) >> 32, up(most * most))
}

fn over(a: Bounds, b: Bounds) -> (i128, i128) {
    let [al, ah, bl, bh] = [a.lo, a.hi, b.lo, b.hi].map(i128::from);
    let one = i128::from(ONE);
    (
        (al * one).div_euclid(if a.lo >= 0 { bh } else { bl }),
        up_by(ah * one, if a.hi >= 0 { bl } else { bh }),
    )
}

/// Nothing is known when the divisor may be zero.
pub fn div(a: Bounds, b: Bounds) -> Maybe {
    let (lo, hi) = if b.lo > 0 {
        over(a, b)
    } else if b.hi < 0 {
        over(negative(a), negative(b))
    } else {
        return None;
    };
    fit(lo, hi)
}

/// The whole root of a number below 2^95, rounded down.
pub fn root(v: i128) -> i64 {
    let mut root = (v as f64).sqrt() as i64;
    let square = |r: i64| i128::from(r) * i128::from(r);
    while square(root) > v {
        root -= 1;
    }
    while square(root + 1) <= v {
        root += 1;
    }
    root
}

pub fn sqrt(a: Bounds) -> Maybe {
    if a.lo < 0 {
        return None;
    }
    let (least, most) = (i128::from(a.lo) << 32, i128::from(a.hi) << 32);
    let high = i128::from(root(most));
    // That of a square is itself, so what just touches still counts.
    fit(root(least).into(), if high * high == most { high } else { high + 1 })
}

pub fn floor(a: Bounds) -> Maybe {
    fit((a.lo & -ONE).into(), (a.hi & -ONE).into())
}

/// 1 when `a` is at most `b`, else 0.
pub fn at_most(a: Bounds, b: Bounds) -> Bounds {
    if a.hi <= b.lo {
        exactly(ONE)
    } else if b.hi < a.lo {
        exactly(0)
    } else {
        Bounds { lo: 0, hi: ONE }
    }
}

// The series and the turns below stay far from `MOST`, so nothing is given up on inside them.

fn times(a: Bounds, b: Bounds) -> Bounds {
    let (lo, hi) = product(a, b);
    Bounds { lo: lo as i64, hi: hi as i64 }
}

/// Divided by a whole number above zero.
fn part(a: Bounds, n: i64) -> Bounds {
    Bounds { lo: a.lo.div_euclid(n), hi: -(-a.hi).div_euclid(n) }
}

/// The sine of 0 to 90 degrees.
fn sine_part(x: i64) -> Bounds {
    let r = times(exactly(x), Bounds { lo: 74_961_320, hi: 74_961_321 });
    let u = times(r, r); // `r` is not below zero, so this is its square
    let step = |n: i64, t: Bounds| {
        let t = times(part(u, n), t);
        Bounds { lo: ONE - t.hi, hi: ONE - t.lo }
    };
    let last = part(u, 110);
    let last = Bounds { lo: ONE - last.hi, hi: ONE - last.lo };
    let s = times(r, step(6, step(20, step(42, step(72, last)))));
    Bounds { lo: s.lo, hi: s.hi + 256 }
}

/// The sine of -90 to 90 degrees.
fn sine_at(x: i64) -> Bounds {
    if x >= 0 { sine_part(x) } else { negative(sine_part(-x)) }
}

/// The sine of an angle in degrees.
pub fn sin(a: Bounds) -> Bounds {
    let k = (a.lo + RIGHT).div_euclid(HALF);
    let (l, h) = (a.lo - k * HALF, i128::from(a.hi) - i128::from(k) * i128::from(HALF));
    let r = if h <= RIGHT.into() {
        Bounds { lo: sine_at(l).lo, hi: sine_at(h as i64).hi }
    } else if h <= (RIGHT + HALF).into() {
        Bounds { lo: sine_at(l).lo.min(sine_at(HALF - h as i64).lo), hi: ONE }
    } else {
        Bounds { lo: -ONE, hi: ONE }
    };
    if k & 1 == 0 { r } else { negative(r) }
}

/// The angles whose slope is 1, 1/2, 1/4 and so on.
const SLOPES: [i64; 28] = [
    193_273_528_320, 114_096_026_022, 60_285_206_653, 30_601_712_202, 15_360_239_180, 7_687_607_525, 3_844_741_810,
    1_922_488_225, 961_258_780, 480_631_223, 240_315_841, 120_157_949, 60_078_978, 30_039_490, 15_019_745, 7_509_872,
    3_754_936, 1_877_468, 938_734, 469_367, 234_684, 117_342, 58_671, 29_335, 14_668, 7_334, 3_667, 1_833,
];

/// About the angle of a point. Nothing is claimed of it: what comes out is checked with a sine.
fn guess(y: i64, x: i64) -> i64 {
    let (y, x, mut z) = if x < 0 { (-y, -x, if y >= 0 { HALF } else { -HALF }) } else { (y, x, 0) };
    let n = y.unsigned_abs().max(x.unsigned_abs()).checked_ilog2().unwrap_or(0);
    let near = |v: i64| if n <= 40 { v << (40 - n) } else { v >> (n - 40) };
    let (mut y, mut x) = (near(y), near(x));
    for (i, slope) in SLOPES.iter().enumerate() {
        if y > 0 {
            (y, x, z) = (y - (x >> i), x + (y >> i), z + slope);
        } else {
            (y, x, z) = (y + (x >> i), x - (y >> i), z - slope);
        }
    }
    z
}

/// The angle of a point as `atan2` gives it, where it is known to lie within half a turn of `base`.
fn turn(y: Bounds, x: Bounds, base: i64) -> Bounds {
    const MARGINS: [i64; 3] = [1 << 17, 1 << 21, 1 << 25];
    let corners = [guess(y.lo, x.lo), guess(y.lo, x.hi), guess(y.hi, x.lo), guess(y.hi, x.hi)];
    let (low, high) = corners.iter().fold((i64::MAX, i64::MIN), |(l, h), c| (l.min(*c), h.max(*c)));
    // On which side of the line at the angle `q` the points are.
    let beside = |q: i64| {
        let (a, b) = (product(y, sin(exactly(q + RIGHT))), product(x, sin(exactly(q))));
        (a.0 - b.1, a.1 - b.0)
    };
    let low = MARGINS.iter().map(|m| low - m).find(|q| base <= *q && *q < base + HALF && beside(*q).0 >= 0);
    let high = MARGINS.iter().map(|m| high + m).find(|q| base < *q && *q <= base + HALF && beside(*q).1 <= 0);
    Bounds { lo: low.unwrap_or(base), hi: high.unwrap_or(base + HALF) }
}

/// `atan2(y, x)`, in degrees.
pub fn angle(y: Bounds, x: Bounds) -> Bounds {
    if x.lo > 0 {
        turn(y, x, -RIGHT)
    } else if y.lo > 0 {
        turn(y, x, 0)
    } else if y.hi < 0 {
        turn(y, x, -HALF)
    } else {
        Bounds { lo: -HALF, hi: HALF }
    }
}

/// e to the power of 0 to 1.
fn power_part(q: i64) -> Bounds {
    let x = exactly(q);
    let mut t = part(x, 12);
    t = Bounds { lo: ONE + t.lo, hi: ONE + t.hi };
    for n in (2..=11).rev() {
        t = times(part(x, n), t);
        t = Bounds { lo: ONE + t.lo, hi: ONE + t.hi };
    }
    let s = times(x, t);
    Bounds { lo: ONE + s.lo, hi: ONE + s.hi + 2 }
}

/// Beyond this a power of e is too large to be of use, and below its opposite too small.
const FURTHEST: i64 = 21 * ONE;

fn power_at(q: i64) -> Maybe {
    let whole = |q: i64| {
        let e = power_part(ONE);
        (0..q >> 32).fold(power_part(q & (ONE - 1)), |power, _| times(e, power))
    };
    if q.abs() > FURTHEST {
        None
    } else if q >= 0 {
        Some(whole(q))
    } else {
        div(exactly(ONE), whole(-q))
    }
}

/// e to a power.
pub fn exp(a: Bounds) -> Maybe {
    let high = power_at(a.hi.max(-FURTHEST))?;
    let lo = if a.lo < -FURTHEST { 0 } else { power_at(a.lo)?.lo };
    fit(lo.into(), high.hi.into())
}

/// About the natural logarithm. Nothing is claimed of it: what comes out is checked with a power.
fn guess_ln(q: i64) -> i64 {
    let k = q.ilog2();
    let mut m = if k <= 32 { q << (32 - k) } else { q >> (k - 32) };
    let mut bits = i64::from(k) - 32;
    for _ in 0..24 {
        m = ((i128::from(m) * i128::from(m)) >> 32) as i64;
        bits *= 2;
        if m >= 2 * ONE {
            m >>= 1;
            bits += 1;
        }
    }
    ((i128::from(bits) * 2_977_044_472) >> 24) as i64
}

/// The natural logarithm. Nothing is known of it unless the number is above zero.
pub fn ln(a: Bounds) -> Maybe {
    const MARGINS: [i64; 4] = [1 << 12, 1 << 16, 1 << 20, 1 << 25];
    if a.lo <= 0 {
        return None;
    }
    let (low, high) = (guess_ln(a.lo), guess_ln(a.hi));
    let low = MARGINS.iter().map(|m| low - m).find(|q| power_at(*q).is_some_and(|e| e.hi <= a.lo))?;
    let high = MARGINS.iter().map(|m| high + m).find(|q| power_at(*q).is_some_and(|e| a.hi <= e.lo))?;
    fit(low.into(), high.into())
}
