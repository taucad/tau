//! What things weigh, and how sure that is.
//!
//! A weight is a volume times a density. The density is what the author said the part is made of, or what Rev0 assumed, or
//! nothing at all. A sum must not hide which: one assumed part makes the whole an assumption, and one part without a weight
//! makes it a lower limit.
//!
//! Weights are whole micrograms, so that adding them is exact and comes to the same in any order.

/// What one part weighs.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[cfg_attr(not(kani), derive(uniffi::Enum))]
pub enum PartWeight {
    /// Its author said what it is made of.
    Stated { micrograms: u64 },
    /// Nobody said what it is made of or how full it is printed, and Rev0 took what is usual.
    Assumed { micrograms: u64 },
    /// It has a weight, and nobody can say which.
    Unknown,
}

/// Several parts together.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
#[cfg_attr(not(kani), derive(uniffi::Record))]
pub struct WeightSum {
    /// Of the parts whose weight is known.
    pub micrograms: u64,
    /// How many of those rest on an assumption.
    pub assumed: u32,
    pub stated: u32,
    /// Parts that are not in the sum.
    pub unknown: u32,
}

/// How a sum may be spoken of.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[cfg_attr(not(kani), derive(uniffi::Enum))]
pub enum WeightClaim {
    /// Every part is in it, by what its author said.
    Exact,
    /// Every part is in it, and some rest on an assumption.
    Assumed,
    /// Some parts are missing, so the whole weighs more. `assumed` when some of the others rest on an assumption.
    AtLeast { assumed: bool },
    /// Nothing is known.
    Nothing,
}

/// The weight of a volume in mm³ of something with this density in kg/m³. A cubic millimetre of it weighs that many
/// micrograms. `None` for what cannot be a weight: nothing, less than nothing, or no number.
pub fn micrograms(volume: f64, density: f64) -> Option<u64> {
    // A cube of ten metres, and ten times the densest there is. NaN is in no range.
    let is_real = volume > 0.0 && volume <= 1e12 && density > 0.0 && density <= 2e5;
    if !is_real {
        return None;
    }
    let weight = volume * density;
    (weight >= 1.0).then_some((weight + 0.5) as u64)
}

/// What a part weighs once it is made, and what has to be there to make it, both in micrograms. `solid` is its shape full
/// of its material. The estimates of [`material_needed`](super::material_needed) are in whole cubic millimetres, and must
/// not say through that rounding that a part is more than its shape, or more than was taken for it.
pub fn weighed(solid: u64, in_part: Option<u64>, bought: Option<u64>) -> (u64, u64) {
    let in_part = in_part.map_or(solid, |in_part| in_part.min(solid));
    (in_part, bought.map_or(in_part, |bought| bought.max(in_part)))
}

impl WeightSum {
    pub fn with(self, part: PartWeight) -> Self {
        match part {
            PartWeight::Stated { micrograms } => Self {
                micrograms: self.micrograms.saturating_add(micrograms),
                stated: self.stated.saturating_add(1),
                ..self
            },
            PartWeight::Assumed { micrograms } => Self {
                micrograms: self.micrograms.saturating_add(micrograms),
                assumed: self.assumed.saturating_add(1),
                ..self
            },
            PartWeight::Unknown => Self { unknown: self.unknown.saturating_add(1), ..self },
        }
    }
}

/// The parts of a model, or the copies of one part, together.
#[cfg_attr(not(kani), uniffi::export)]
pub fn weight_together(parts: Vec<PartWeight>) -> WeightSum {
    parts.into_iter().fold(WeightSum::default(), WeightSum::with)
}

#[cfg_attr(not(kani), uniffi::export)]
pub fn weight_claim(sum: WeightSum) -> WeightClaim {
    let assumed = sum.assumed > 0;
    match (sum.unknown > 0, assumed || sum.stated > 0) {
        (_, false) => WeightClaim::Nothing,
        (true, true) => WeightClaim::AtLeast { assumed },
        (false, true) if assumed => WeightClaim::Assumed,
        (false, true) => WeightClaim::Exact,
    }
}

/// A weight as a person reads it.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[cfg_attr(not(kani), derive(uniffi::Enum))]
pub enum WeightShown {
    /// Under a twentieth of a gram, which would round to nothing.
    Trace,
    TenthsOfGram { count: u32 },
    Grams { count: u32 },
    HundredthsOfKilogram { count: u64 },
}

/// Finer than a kitchen scale would show for a small part, and no finer than the estimate is for a large one.
#[cfg_attr(not(kani), uniffi::export)]
pub fn weight_shown(micrograms: u64) -> WeightShown {
    // Each limit is where the finer step would round up to the next one, so 999.7 g is 1 kg and not 1,000 g.
    match u32::try_from(micrograms) {
        Ok(0..50_000) => WeightShown::Trace,
        Ok(small @ 50_000..99_950_000) => WeightShown::TenthsOfGram { count: rounded(small, 100_000) },
        Ok(small @ 99_950_000..999_500_000) => WeightShown::Grams { count: rounded(small, 1_000_000) },
        _ => WeightShown::HundredthsOfKilogram { count: up_or_down(micrograms / COARSE, micrograms % COARSE) },
    }
}

/// A hundredth of a kilogram.
pub(crate) const COARSE: u64 = 10_000_000;

/// To the nearest whole number of steps. A half goes up.
fn rounded(value: u32, step: u32) -> u32 {
    value / step + u32::from(value % step >= step / 2)
}

/// The same for `whole` coarse steps and a `rest` of one.
pub(crate) fn up_or_down(whole: u64, rest: u64) -> u64 {
    whole + u64::from(rest >= COARSE / 2)
}
