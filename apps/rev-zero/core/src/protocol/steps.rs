//! Where a slider may stand.

use super::units::{ModelUnit, Quantity, TICKS, converted};

/// As far as a value goes, in ticks.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Ends {
    pub least: i64,
    pub most: i64,
}

/// The place of a slider nearest to the finger: a whole number of steps from the least, or the most, which can always be
/// reached. `None` when there is no room at all.
pub fn snapped(value: i64, ends: Ends, step: i64) -> Option<i64> {
    if ends.least > ends.most {
        return None;
    }
    let value = value.clamp(ends.least, ends.most);
    if step <= 0 {
        return Some(value);
    }
    // Unsigned, so that the whole room of two far ends fits.
    let away = value.abs_diff(ends.least);
    let past = away % step as u64;
    let below = value - past as i64;
    let above = if ends.most.abs_diff(below) <= step as u64 { ends.most } else { below + step };
    Some(if value.abs_diff(below) < above.abs_diff(value) { below } else { above })
}

/// The ends of a slider whose model gives none. It is tied to the written value, so it does not move under the finger.
pub fn usual_ends(quantity: Quantity, written: i64) -> Ends {
    let far = written.saturating_abs().saturating_mul(2);
    match quantity {
        // Once around, either way.
        Quantity::Angle if far <= 720 * TICKS => Ends { least: if written < 0 { -360 * TICKS } else { 0 }, most: if written < 0 { 0 } else { 360 * TICKS } },
        Quantity::Count => Ends { least: 0, most: far.max(10 * TICKS) },
        Quantity::Ratio if (0..=TICKS).contains(&written) => Ends { least: 0, most: TICKS },
        _ if written < 0 => Ends { least: -far, most: 0 },
        _ if written == 0 => Ends { least: -10 * TICKS, most: 10 * TICKS },
        _ => Ends { least: 0, most: far },
    }
}

/// The step of a slider whose model gives none: 1, 2 or 5 of a power of ten, at most two hundred of them.
pub fn usual_step(quantity: Quantity, ends: Ends) -> i64 {
    if matches!(quantity, Quantity::Count | Quantity::Angle) {
        return TICKS;
    }
    let room = ends.most.saturating_sub(ends.least).max(0);
    let mut power = 1_000;
    while power < i64::MAX / 100 {
        for times in [1, 2, 5] {
            if room / (power * times) <= 200 {
                return power * times;
            }
        }
        power *= 10;
    }
    power
}

/// The usual ends of a value that the model counts in `unit`.
pub fn ends_in(unit: Option<ModelUnit>, written: i64) -> Ends {
    let quantity = match unit {
        // The ends of these are in their first units, degrees and one.
        None | Some(ModelUnit::Radian | ModelUnit::Turn | ModelUnit::Percent) => Quantity::Length,
        Some(unit) => unit.quantity(),
    };
    usual_ends(quantity, written)
}

/// The usual step of a value that the model counts in `unit`. It is round in the unit the person sees, such as a tenth of an
/// inch in a model of millimetres.
pub fn step_in(unit: Option<ModelUnit>, shown_in: Option<ModelUnit>, ends: Ends) -> i64 {
    if let Some(step) = unit.zip(shown_in).and_then(|(model, liked)| round_in(model, liked, ends)) {
        return step;
    }
    let quantity = match unit {
        // Whole ones of these are too coarse.
        None | Some(ModelUnit::Radian | ModelUnit::Turn) => Quantity::Length,
        Some(unit) => unit.quantity(),
    };
    usual_step(quantity, ends)
}

fn round_in(model: ModelUnit, liked: ModelUnit, ends: Ends) -> Option<i64> {
    let there = Ends { least: converted(ends.least, TICKS, model, liked)?, most: converted(ends.most, TICKS, model, liked)? };
    converted(usual_step(liked.quantity(), there), TICKS, liked, model).filter(|step| *step > 0)
}

/// An end that goes by another value: `times/1000 * other + plus`.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Bound {
    pub is_most: bool,
    pub times: i32,
    pub plus: i64,
    pub other: i64,
}

impl Bound {
    pub fn at(self) -> i64 {
        // Down for a most and up for a least, so that rounding never lets a value past what the other allows.
        let over = self.other.saturating_mul(i64::from(self.times));
        let share = over.div_euclid(1_000) + i64::from(!self.is_most && over.rem_euclid(1_000) != 0);
        share.saturating_add(self.plus)
    }
}

/// The ends as they are now that the others have their values. The model's own ends always hold too. `None` when nothing is
/// left between them, and then the others have to give way first.
pub fn ends_now(own: Ends, bounds: &[Bound]) -> Option<Ends> {
    bounds.iter().try_fold(own, |ends, bound| tightened(ends, bound.is_most, bound.at()))
}

pub fn tightened(ends: Ends, is_most: bool, at: i64) -> Option<Ends> {
    let ends = if is_most { Ends { most: ends.most.min(at), ..ends } } else { Ends { least: ends.least.max(at), ..ends } };
    (ends.least <= ends.most).then_some(ends)
}

/// The ends that a rule leaves, where it lets a value go no further than `at`: on the slider's own steps, or at its own
/// end. `None` when there is no such place, and then another value has to give way first.
pub fn inward(ends: Ends, step: i64, is_most: bool, at: i64) -> Option<Ends> {
    if ends.least > ends.most || if is_most { at < ends.least } else { at > ends.most } {
        return None;
    }
    if if is_most { at >= ends.most } else { at <= ends.least } {
        return Some(ends);
    }
    let past = if step > 0 { at.abs_diff(ends.least) % step as u64 } else { 0 };
    if is_most {
        return Some(Ends { most: at - past as i64, ..ends });
    }
    let up = if past == 0 { 0 } else { step as u64 - past };
    Some(Ends { least: if ends.most.abs_diff(at) < up { ends.most } else { at + up as i64 }, ..ends })
}

/// The end at which a value stands because a rule has set it, the most or the least. `own` are the ends without rules.
pub fn stops_at(at: i64, own: Ends, kept: Ends) -> Option<bool> {
    if kept.most < own.most && at >= kept.most {
        return Some(true);
    }
    (kept.least > own.least && at <= kept.least).then_some(false)
}
