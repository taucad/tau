//! What a material takes, and which way it gives way.
//!
//! Nothing here decides: these are the formulas for how hard a stress is, and the example `strength` compares them with known
//! answers. Which way counts, what is crushed and which trials are read are rules in `protocol/strength.rs`.

use crate::{
    analysis::{Values, pulls},
    materials::{Family, Material},
    protocol::{StrengthLasts, strength_crushed, strength_first, strength_lasts},
};

/// The values that decide whether a part holds, in SI units.
#[derive(Clone, Debug, PartialEq)]
pub struct Stuff {
    /// Along the layers or the grain, where there are any.
    pub young: f64,
    pub poisson: f64,
    pub density: f64,
    /// The share of its length that it grows by for each kelvin.
    pub grows: Option<f64>,
    /// Where it starts to stay bent. `None`: it breaks before that, or nobody knows.
    pub yields: Option<f64>,
    /// Where it breaks when it is pulled.
    pub breaks: Option<f64>,
    /// `None` for one that is alike in every direction.
    pub across: Option<Across>,
    /// Loads that were swung to both sides until the material broke, and how often: from the hardest to the gentlest.
    pub trials: Vec<[f64; 2]>,
}

/// What keeps its volume altogether, such as rubber, makes the sum settle ten times slower. Up to here nothing is lost where a
/// part has room to grow to its sides. One that is shut in on all of them comes out too soft.
const YIELDING: f64 = 0.45;

/// Which way a material is weaker.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Across {
    pub made: Made,
    /// The direction that a print was piled up in, or that a tree grew in. Of length 1.
    pub axis: [f64; 3],
    pub young: Option<f64>,
    /// The pull that parts two layers, or two fibres.
    pub breaks: Option<f64>,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Made {
    /// In layers: weaker along the axis than to all sides of it.
    Piled,
    /// In fibres: weaker to all sides of the axis than along it.
    Grown,
}

/// How a part gives way.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum GivesWay {
    /// It stays bent.
    Bends,
    Breaks,
    /// Between two layers or two fibres.
    Parts,
}

/// How often a load can be put on and taken off again.
#[derive(Clone, Copy, Debug, PartialEq)]
pub enum Lasts {
    /// Nobody has tried this material.
    Unknown,
    Fewer(f64),
    AtLeast(f64),
    /// Read between two trials. Pieces that are alike break after numbers that differ several times over.
    About(f64),
}

impl Stuff {
    /// `up` is the direction in which a print is piled up, and `long` the one that wood is cut along. `None` when the table
    /// does not know how stiff the material is.
    pub fn new(material: &Material, up: [f64; 3], long: [f64; 3]) -> Option<Self> {
        let across = material.across;
        let is_weaker = across.young.is_some() || across.tensile_strength.is_some();
        let (made, axis) = if material.family == Family::Wood { (Made::Grown, long) } else { (Made::Piled, up) };
        Some(Self {
            young: material.young?,
            // Most solids are near this, and strength hardly depends on it.
            poisson: material.poisson.unwrap_or(0.35).min(YIELDING),
            density: material.density,
            grows: material.heat.expansion,
            yields: material.yield_strength,
            breaks: material.tensile_strength,
            across: is_weaker.then_some(Across { made, axis, young: across.young, breaks: across.tensile_strength }),
            trials: material.fatigue.iter().map(|f| [f.stress, f.cycles]).collect(),
        })
    }

    /// Stress from strain.
    pub fn values(&self) -> Values {
        let Some(Across { made, axis, young: Some(across), .. }) = self.across else { return Values::stiff(self.young, self.poisson) };
        let v = self.poisson;
        // Stiffness to all sides of the axis and along it, and how much a pull along it thins the rest. Nobody measures
        // how a print shears and thins across its layers, so that is taken as Huber does, from the root of both.
        let (e, z, w) = match made {
            Made::Piled => (self.young, across, v * (across / self.young).sqrt()),
            Made::Grown => (across, self.young, v),
        };
        let both = w * w * e / z;
        let part = 1.0 / ((1.0 + v) * (1.0 - v - 2.0 * both));
        let own = e * (1.0 - both) * part;
        let side = e * (v + both) * part;
        let aside = e * w * (1.0 + v) * part;
        let high = z * (1.0 - v * v) * part;
        let (flat, slant) = (e / (2.0 * (1.0 + v)), (e * z).sqrt() / (2.0 * (1.0 + v)));
        turned(&[
            [own, side, aside, 0.0, 0.0, 0.0],
            [side, own, aside, 0.0, 0.0, 0.0],
            [aside, aside, high, 0.0, 0.0, 0.0],
            [0.0, 0.0, 0.0, slant, 0.0, 0.0],
            [0.0, 0.0, 0.0, 0.0, slant, 0.0],
            [0.0, 0.0, 0.0, 0.0, 0.0, flat],
        ], axis)
    }

    /// How hard a stress is, as a share of what the material takes, and what it would do first. Twice the stress is twice
    /// as hard. Without any strength it is the stress itself.
    pub fn hard(&self, stress: &[f64; 6]) -> (f64, GivesWay) {
        let bends = self.yields.map(|yields| even(stress) / yields);
        let breaks = self.breaks.map(|breaks| ends(stress)[1] / breaks);
        let parts = self.across.and_then(|Across { made, axis, breaks, .. }| {
            let parts = match made {
                Made::Piled => parting(stress, axis),
                Made::Grown => splitting(stress, axis),
            };
            breaks.map(|breaks| parts / breaks)
        });
        let ways = [GivesWay::Bends, GivesWay::Breaks, GivesWay::Parts];
        match strength_first([bends, breaks, parts]) {
            Some((way, hard)) => (hard.max(0.0), ways[way]),
            None => (even(stress), GivesWay::Bends),
        }
    }

    /// What `hard` counts in for this way to give way.
    pub fn takes(&self, way: GivesWay) -> Option<f64> {
        match way {
            GivesWay::Bends => self.yields,
            GivesWay::Breaks => self.breaks,
            GivesWay::Parts => self.across.and_then(|a| a.breaks),
        }
    }

    /// Whether a stress presses harder than anybody has said that this material takes.
    pub fn is_crushed(&self, stress: &[f64; 6]) -> bool {
        strength_crushed(self.yields.is_some(), self.breaks, -ends(stress)[0])
    }

    /// How often a load can be put on and taken off again that makes this stress each time. The stress swings by half of
    /// it round the other half, which counts for more than swinging round nothing (Goodman).
    pub fn lasts(&self, stress: f64) -> Lasts {
        let half = stress.max(0.0) / 2.0;
        let left = self.breaks.or(self.yields).map_or(1.0, |most| 1.0 - half / most);
        self.lasts_swinging(if left > 0.0 { half / left } else { f64::INFINITY })
    }

    /// How often it can swing from this stress to the same one the other way, and back.
    pub fn lasts_swinging(&self, swing: f64) -> Lasts {
        let stresses: Vec<f64> = self.trials.iter().map(|t| t[0]).collect();
        match strength_lasts(swing, &stresses) {
            StrengthLasts::Unknown => Lasts::Unknown,
            StrengthLasts::Fewer => Lasts::Fewer(self.trials[0][1]),
            StrengthLasts::AtLeast => Lasts::AtLeast(self.trials[stresses.len() - 1][1]),
            StrengthLasts::After(at) => {
                // A straight line between the two when both are drawn in powers of ten (Basquin).
                let ([hard, few], [mild, many]) = (self.trials[at], self.trials[at + 1]);
                Lasts::About(few * (swing / hard).powf((many / few).ln() / (mild / hard).ln()))
            }
        }
    }
}

/// The even pull that would strain a metal as much as this stress does (von Mises).
pub fn even([x, y, z, yz, zx, xy]: &[f64; 6]) -> f64 {
    let apart = ((x - y).powi(2) + (y - z).powi(2) + (z - x).powi(2)) / 2.0;
    (apart + 3.0 * (yz * yz + zx * zx + xy * xy)).sqrt()
}

/// The hardest press and the hardest pull, in whatever direction they are. A press is less than nothing.
pub fn ends([x, y, z, yz, zx, xy]: &[f64; 6]) -> [f64; 2] {
    let middle = (x + y + z) / 3.0;
    let (a, b, c) = (x - middle, y - middle, z - middle);
    let wide = ((a * a + b * b + c * c) / 6.0 + (yz * yz + zx * zx + xy * xy) / 3.0).sqrt();
    if wide == 0.0 {
        return [middle; 2];
    }
    let whole = a * (b * c - yz * yz) - xy * (xy * c - yz * zx) + zx * (xy * yz - b * zx);
    let turn = (whole / (2.0 * wide.powi(3))).clamp(-1.0, 1.0).acos() / 3.0;
    let third = 2.0 * std::f64::consts::PI / 3.0;
    [middle + 2.0 * wide * (turn + third).cos(), middle + 2.0 * wide * turn.cos()]
}

/// What pulls two layers apart. Sliding counts as in [`even`], which is on the careful side: nobody measures it.
pub fn parting(stress: &[f64; 6], up: [f64; 3]) -> f64 {
    let pull = pulls(stress, up);
    let apart: f64 = pull.iter().zip(up).map(|(p, u)| p * u).sum();
    let slides: f64 = pull.iter().zip(up).map(|(p, u)| (p - apart * u).powi(2)).sum();
    (apart.max(0.0).powi(2) + 3.0 * slides).sqrt()
}

/// What pulls two fibres apart: the hardest pull to any side of them. Sliding along them counts as in [`parting`].
pub fn splitting(stress: &[f64; 6], along: [f64; 3]) -> f64 {
    let pull = pulls(stress, along);
    let own: f64 = pull.iter().zip(along).map(|(p, a)| p * a).sum();
    let slides: f64 = pull.iter().zip(along).map(|(p, a)| (p - own * a).powi(2)).sum();
    // The two ends of what is left when the fibres' own direction is taken out: half the sum, and half the difference.
    let sum = stress[0] + stress[1] + stress[2] - own;
    let squares: f64 = stress.iter().enumerate().map(|(i, s)| if i < 3 { s * s } else { 2.0 * s * s }).sum();
    let squares = squares - own * own - 2.0 * slides;
    let apart = sum / 2.0 + (squares / 2.0 - sum * sum / 4.0).max(0.0).sqrt();
    (apart.max(0.0).powi(2) + 3.0 * slides).sqrt()
}

/// A stiffness whose third direction is `up`, in the directions of the model.
fn turned(own: &[[f64; 6]; 6], up: [f64; 3]) -> Values {
    // Any two directions along the layers will do.
    let least = (0..3).min_by(|a, b| up[*a].abs().total_cmp(&up[*b].abs())).unwrap_or(0);
    let along: [f64; 3] = std::array::from_fn(|x| f64::from(u8::from(x == least)) - up[least] * up[x]);
    let long = along.iter().map(|v| v * v).sum::<f64>().sqrt();
    let one = along.map(|v| v / long);
    let two = [up[1] * one[2] - up[2] * one[1], up[2] * one[0] - up[0] * one[2], up[0] * one[1] - up[1] * one[0]];
    let axes = [one, two, up];
    // Where a pair of directions stands in the lists of six.
    const PLACE: [[usize; 3]; 3] = [[0, 5, 4], [5, 1, 3], [4, 3, 2]];
    const PAIR: [[usize; 2]; 6] = [[0, 0], [1, 1], [2, 2], [1, 2], [2, 0], [0, 1]];
    Values::Solid(std::array::from_fn(|i| {
        std::array::from_fn(|j| {
            let ([a, b], [c, d]) = (PAIR[i], PAIR[j]);
            let mut sum = 0.0;
            for p in 0..9 {
                for q in 0..9 {
                    let (p, r, q, s) = (p / 3, p % 3, q / 3, q % 3);
                    sum += axes[p][a] * axes[r][b] * axes[q][c] * axes[s][d] * own[PLACE[p][r]][PLACE[q][s]];
                }
            }
            sum
        })
    }))
}
