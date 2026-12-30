//! A number of a model as a person sees, types and drags it. Nothing here decides: the rules are in
//! `protocol/{units,typed,steps}.rs` and proved there. This turns the model's numbers into ticks and back, and has the words.

use crate::protocol::{
    steps::{Ends, ends_in, inward, snapped, step_in, stops_at},
    typed::{Entered, Slip, entered, says_a_unit},
    units::{Quantity, Shown, TICKS, ModelUnit, digits_exact, digits_for, digits_in_full, shown, tens},
};
use crate::source::{Parameter, ParameterControl};

/// Where a slider begins and ends, and its steps.
#[derive(uniffi::Record, Clone, Copy, Debug, PartialEq)]
pub struct ValueScale {
    pub least: f64,
    pub most: f64,
    pub step: f64,
}

/// A value as it stands in its row.
#[derive(uniffi::Record, Clone, Debug, PartialEq)]
pub struct ValueWords {
    /// `80 mm`, as it stands in the field.
    pub text: String,
    /// “80 millimetres”, for VoiceOver.
    pub spoken: String,
}

/// An amount that the model works out. It is shown and cannot be set.
#[derive(uniffi::Record, Clone, Debug, PartialEq)]
pub struct Worked {
    pub name: String,
    pub value: f64,
    pub unit: Option<ModelUnit>,
}

/// A rule that the model says of itself, for the values in force.
#[derive(uniffi::Record, Clone, Debug, PartialEq)]
pub struct RuleNow {
    pub name: String,
    pub holds: bool,
}

/// How far a rule lets one value go while the others stay as they are.
#[derive(uniffi::Record, Clone, Debug, PartialEq)]
pub struct ValueLimit {
    pub parameter: String,
    pub is_most: bool,
    pub at: f64,
    pub rule: String,
}

/// What a model says of itself besides its values. Empty for one that says nothing.
#[derive(uniffi::Record, Clone, Debug, Default, PartialEq)]
pub struct ModelFacts {
    pub worked: Vec<Worked>,
    pub rules: Vec<RuleNow>,
    pub limits: Vec<ValueLimit>,
}

/// What comes of leaving the field.
#[derive(uniffi::Enum, Clone, Debug, PartialEq)]
pub enum ValueEntered {
    Same,
    Set { value: f64 },
    /// Nothing was set, and why, in a sentence.
    Slipped { reason: String },
}

fn ticks(value: f64) -> i64 {
    // A number too large is held at the largest there is.
    (value * TICKS as f64).round() as i64
}

fn number(ticks: i64) -> f64 {
    ticks as f64 / TICKS as f64
}

/// The scale of a value whose model gives none. `written` is the number in the model, so the scale stays where it is while
/// the slider moves. It is wider only when the value in force, `now`, lies outside.
#[uniffi::export]
pub fn value_scale(written: f64, now: f64, unit: Option<ModelUnit>, shown_in: Option<ModelUnit>) -> ValueScale {
    let ends = ends_in(unit, ticks(written));
    let step = step_in(unit, shown_in, ends);
    ValueScale { least: number(ends.least).min(now), most: number(ends.most).max(now), step: number(step) }
}

/// The scale of a value whose model gives its ends. Without a step of the model's, it has a round one.
#[uniffi::export]
pub fn value_scale_between(least: f64, most: f64, step: Option<f64>, unit: Option<ModelUnit>, shown_in: Option<ModelUnit>) -> ValueScale {
    let step = step.unwrap_or_else(|| number(step_in(unit, shown_in, Ends { least: ticks(least), most: ticks(most) })));
    ValueScale { least, most, step }
}

/// A scale with the ends that the model's rules leave at this moment. A rule that leaves no place at all is not kept here:
/// then another value has to give way, and the rule itself says that it does not hold.
#[uniffi::export]
pub fn value_scale_kept(scale: ValueScale, limits: Vec<ValueLimit>) -> ValueScale {
    let ends = Ends { least: ticks(scale.least), most: ticks(scale.most) };
    let kept = limits.iter().fold(ends, |ends, limit| {
        // A step may not go past the rule by rounding.
        let at = if limit.is_most { (limit.at * TICKS as f64 + 0.01).floor() } else { (limit.at * TICKS as f64 - 0.01).ceil() };
        inward(ends, ticks(scale.step), limit.is_most, at as i64).unwrap_or(ends)
    });
    ValueScale { least: number(kept.least), most: number(kept.most), step: scale.step }
}

/// The rule that keeps a value from going on, when it stands at an end that a rule has set: `own` is the scale without rules.
#[uniffi::export]
pub fn value_stopped(value: f64, own: ValueScale, kept: ValueScale, limits: Vec<ValueLimit>) -> Option<String> {
    let ends = |scale: ValueScale| Ends { least: ticks(scale.least), most: ticks(scale.most) };
    let is_most = stops_at(ticks(value), ends(own), ends(kept))?;
    let nearest = |one: &&ValueLimit, other: &&ValueLimit| if is_most { one.at.total_cmp(&other.at) } else { other.at.total_cmp(&one.at) };
    limits.iter().filter(|limit| limit.is_most == is_most).min_by(nearest).map(|limit| format!("Stops here: {}", limit.rule))
}

/// An amount that was worked out, with three digits that count, or all that stand before the point.
#[uniffi::export]
pub fn worked_words(worked: Worked, point: String) -> ValueWords {
    let (value, unit) = match worked.unit {
        // Nobody thinks in thousands of these.
        Some(ModelUnit::CubicMillimetre) if worked.value.abs() >= 1_000_000.0 => (worked.value / 1_000_000.0, Some(ModelUnit::Litre)),
        Some(ModelUnit::CubicMillimetre) if worked.value.abs() >= 1_000.0 => (worked.value / 1_000.0, Some(ModelUnit::Millilitre)),
        Some(ModelUnit::Gram) if worked.value.abs() >= 1_000.0 => (worked.value / 1_000.0, Some(ModelUnit::Kilogram)),
        unit => (worked.value, unit),
    };
    let part = match value.abs() {
        large if large >= 100.0 => 1.0,
        middle if middle >= 10.0 => 10.0,
        _ => 100.0,
    };
    value_words((value * part).round() / part, unit, None, 0.0, None, point)
}

/// The place of a slider nearest to the finger.
#[uniffi::export]
pub fn value_snapped(value: f64, scale: ValueScale) -> f64 {
    let ends = Ends { least: ticks(scale.least), most: ticks(scale.most) };
    snapped(ticks(value), ends, ticks(scale.step)).map_or(value, number)
}

/// A value in words. `step` is the model's own, and then all places of the slider have the same digits, so that nothing
/// jumps under the finger.
#[uniffi::export]
pub fn value_words(value: f64, unit: Option<ModelUnit>, shown_in: Option<ModelUnit>, least: f64, step: Option<f64>, point: String) -> ValueWords {
    let ticks_now = ticks(value);
    if let (Some(model), Some(liked)) = (unit, shown_in)
        && let digits = digits_exact(ticks_now, model, liked).max(step.map_or(0, |step| digits_for(ticks(step), model, liked)))
        && let Some(there) = shown(ticks_now, model, liked, digits)
    {
        let bare = there.text(ModelUnit::One, point.chars().next().unwrap_or('.'));
        let is_one = there.mantissa == tens(there.digits);
        return ValueWords { spoken: format!("{bare} {}", liked.spoken(is_one)), text: liked.beside(&bare) };
    }
    let own = digits_in_full(ticks_now, 0);
    let digits = step.map_or(own, |step| own.max(digits_in_full(ticks(step), ticks(least))));
    let shown = Shown { mantissa: (value * tens(digits) as f64).round() as i64, digits };
    let bare = shown.text(ModelUnit::One, point.chars().next().unwrap_or('.'));
    let Some(unit) = unit else { return ValueWords { text: bare.clone(), spoken: bare } };
    let name = unit.spoken(ticks_now == TICKS);
    ValueWords { spoken: if name.is_empty() { bare.clone() } else { format!("{bare} {name}") }, text: unit.beside(&bare) }
}

/// What was typed into the field of a value that showed `before` and is `now`.
#[uniffi::export]
pub fn value_entered(text: String, before: String, now: f64, unit: Option<ModelUnit>, shown_in: Option<ModelUnit>, point: String) -> ValueEntered {
    let slipped = |reason: String| ValueEntered::Slipped { reason };
    let same = |text: &str| text.trim() == before.trim();
    if unit.is_none() && !same(&text) && says_a_unit(&text) {
        return slipped("The model does not say what this counts. Type only the number.".into());
    }
    let model = unit.unwrap_or(ModelUnit::One);
    match entered(&before, &text, ticks(now), model, shown_in.unwrap_or(model), point == ",") {
        Entered::Same => ValueEntered::Same,
        Entered::Set { ticks } => ValueEntered::Set { value: number(ticks) },
        Entered::Slipped { slip } => slipped(match slip {
            Slip::NotANumber => "Type a number, such as 12.5.".into(),
            Slip::Unclear => format!("{} can be read in two ways. Leave out the comma or the point.", text.trim()),
            Slip::UnknownUnit => "This unit is not known.".into(),
            Slip::OtherQuantity { typed } => format!("This is {}, so it cannot be in {}.", thing(model.quantity()), typed.spoken(false)),
            Slip::NotWhole => "Only whole numbers fit here.".into(),
            Slip::TooLarge => "That is too large for a model.".into(),
        }),
    }
}

/// What the assistant gave for a value.
#[derive(uniffi::Enum, Clone, Debug, PartialEq)]
pub enum ValueTold {
    Taken { literal: String },
    Slipped { reason: String },
}

/// A value as the assistant writes it: a literal of the model, or a number with a unit, such as `2.5 cm`.
#[uniffi::export]
pub fn value_told(parameter: Parameter, text: String) -> ValueTold {
    let is_number = matches!(parameter.control, ParameterControl::Number | ParameterControl::Slider { .. });
    if !is_number || text.trim().parse::<f64>().is_ok() {
        return ValueTold::Taken { literal: text };
    }
    // Nothing that can be typed is infinite, so every number is a new one.
    match value_entered(text.clone(), String::new(), f64::INFINITY, parameter.unit, parameter.shown_in, ".".into()) {
        ValueEntered::Set { value } => ValueTold::Taken { literal: value.to_string() },
        ValueEntered::Same => ValueTold::Taken { literal: text },
        ValueEntered::Slipped { reason } => ValueTold::Slipped { reason },
    }
}

/// A literal with its unit, as the assistant reads it: `80 mm`. A list has it once, at the end. It is always the model's own
/// unit, because that is what its text works in.
#[uniffi::export]
pub fn value_with_unit(literal: String, unit: Option<ModelUnit>) -> String {
    unit.map_or(literal.clone(), |unit| unit.beside(&literal))
}

fn thing(quantity: Quantity) -> &'static str {
    match quantity {
        Quantity::Length => "a length",
        Quantity::Angle => "an angle",
        Quantity::Count => "a count",
        Quantity::Ratio => "a share",
        Quantity::Mass => "a weight",
        Quantity::Area => "an area",
        Quantity::Volume => "a volume",
        Quantity::Time => "a time",
        Quantity::Force => "a force",
        Quantity::Pressure => "a pressure",
        Quantity::Temperature => "a temperature",
    }
}
