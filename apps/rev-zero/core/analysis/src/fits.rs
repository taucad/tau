//! Will it fit, when no part comes out exactly as drawn?
//!
//! A gap is a sum of sizes, some of them taken away: a hole less its pin, a frame less all that stands in it. Each size
//! has a way it may be off. The worst case takes all of them at their worst at once, and is proved
//! (`specs/analysis/Fits.lean`). How often it fits takes them to be off by chance, each on its own.

use crate::Refusal;

/// A size that goes into a gap. All in the same unit.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct Size {
    pub is: f64,
    /// How far under and how far over it may come out, both 0 or more.
    pub under: f64,
    pub over: f64,
    /// How often it counts: 1 for a hole, -1 for the pin in it, 0.5 for a radius that is given as a diameter.
    pub times: f64,
}

#[derive(Debug, Clone, PartialEq)]
pub struct Fits {
    /// The gap when all is as drawn.
    pub gap: f64,
    /// The smallest and the largest gap there can be.
    pub worst: [f64; 2],
    /// The middle of the gaps that come out, and how far they spread (one standard deviation).
    pub middle: f64,
    pub spread: f64,
    /// What share of all of them is too tight, and what share too loose.
    pub tight: f64,
    pub loose: f64,
    /// What part of the spread comes from each size. The largest is the one to make better.
    pub from: Vec<f64>,
}

/// `least` and `most` are what the gap has to stay between; infinity for no limit. `within` says how many standard
/// deviations a size may be off: 3 when 99.73% of what a workshop makes is as it promised.
pub fn fits(sizes: &[Size], least: f64, most: f64, within: f64) -> Result<Fits, Refusal> {
    let fine = |s: &Size| s.is.is_finite() && s.times.is_finite() && s.under >= 0.0 && s.over >= 0.0 && (s.under + s.over).is_finite();
    if sizes.is_empty() || !sizes.iter().all(fine) || least.is_nan() || most.is_nan() || least > most || !(within > 0.0 && within.is_finite()) {
        return Err(Refusal::Unusable("a size or its limits"));
    }
    let gap: f64 = sizes.iter().map(|s| s.times * s.is).sum();
    let least_of = |s: &Size| if s.times >= 0.0 { s.times * (s.is - s.under) } else { s.times * (s.is + s.over) };
    let most_of = |s: &Size| if s.times >= 0.0 { s.times * (s.is + s.over) } else { s.times * (s.is - s.under) };
    let worst = [sizes.iter().map(least_of).sum(), sizes.iter().map(most_of).sum()];
    // One that may be off further one way is made for the middle of what is allowed.
    let middle: f64 = sizes.iter().map(|s| s.times * (s.is + (s.over - s.under) / 2.0)).sum();
    let parts: Vec<f64> = sizes.iter().map(|s| (s.times * (s.over + s.under) / (2.0 * within)).powi(2)).collect();
    let all: f64 = parts.iter().sum();
    let spread = all.sqrt();
    let (tight, loose) = if spread > 0.0 {
        (above((middle - least) / spread), above((most - middle) / spread))
    } else {
        (f64::from(u8::from(middle < least)), f64::from(u8::from(middle > most)))
    };
    let from = parts.iter().map(|p| if all > 0.0 { p / all } else { 0.0 }).collect();
    Ok(Fits { gap, worst, middle, spread, tight, loose, from })
}

/// What share of a normal distribution lies more than `z` standard deviations above its middle.
pub fn above(z: f64) -> f64 {
    if z < 0.0 {
        return 1.0 - above(-z);
    }
    if z.is_infinite() {
        return 0.0;
    }
    let bell = (-z * z / 2.0).exp() / (2.0 * std::f64::consts::PI).sqrt();
    if z < 3.0 {
        // z + z³/3 + z⁵/(3·5) + …
        let (mut term, mut sum, mut n) = (z, z, 1.0);
        while term > 1e-17 * sum {
            n += 2.0;
            term *= z * z / n;
            sum += term;
        }
        0.5 - bell * sum
    } else {
        // A fraction in a fraction: 1/(z + 1/(z + 2/(z + 3/(z + …
        bell / (1..200).rev().fold(z, |under, n| z + f64::from(n) / under)
    }
}
