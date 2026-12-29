//! A number of a model as a person sees, types and drags it. The rules are in `protocol/{units,typed,steps}.rs`; this turns
//! the model's numbers into ticks and back, and has the words.

use crate::protocol::{
    steps::{Ends, snapped, usual_ends, usual_step},
    typed::{Entered, Slip, entered},
    units::{Quantity, Shown, TICKS, ModelUnit, digits_in_full, tens},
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
pub fn value_scale(written: f64, now: f64, unit: Option<ModelUnit>) -> ValueScale {
    let quantity = unit.map_or(Quantity::Length, ModelUnit::quantity);
    let ends = match unit {
        // The ends of these are in their first units, degrees and one.
        Some(ModelUnit::Radian | ModelUnit::Turn | ModelUnit::Percent) => usual_ends(Quantity::Length, ticks(written)),
        _ => usual_ends(quantity, ticks(written)),
    };
    let step = match unit {
        Some(ModelUnit::Radian | ModelUnit::Turn) => usual_step(Quantity::Length, ends),
        _ => usual_step(quantity, ends),
    };
    ValueScale { least: number(ends.least).min(now), most: number(ends.most).max(now), step: number(step) }
}

/// The scale of a value whose model gives its ends. Without a step of the model's, it has a round one.
#[uniffi::export]
pub fn value_scale_between(least: f64, most: f64, step: Option<f64>, unit: Option<ModelUnit>) -> ValueScale {
    let quantity = match unit {
        // Whole ones of these are too coarse.
        None | Some(ModelUnit::Radian | ModelUnit::Turn) => Quantity::Length,
        Some(unit) => unit.quantity(),
    };
    let step = step.unwrap_or_else(|| number(usual_step(quantity, Ends { least: ticks(least), most: ticks(most) })));
    ValueScale { least, most, step }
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
pub fn value_words(value: f64, unit: Option<ModelUnit>, least: f64, step: Option<f64>, point: String) -> ValueWords {
    let ticks_now = ticks(value);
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
pub fn value_entered(text: String, before: String, now: f64, unit: Option<ModelUnit>, point: String) -> ValueEntered {
    let slipped = |reason: String| ValueEntered::Slipped { reason };
    let same = |text: &str| text.trim() == before.trim();
    if unit.is_none() && !same(&text) && text.chars().any(|c| c.is_alphabetic() || matches!(c, '%' | '°' | '"' | '\'' | '″' | '′' | '”' | '’')) {
        return slipped("The model does not say what this counts. Type only the number.".into());
    }
    let model = unit.unwrap_or(ModelUnit::One);
    match entered(&before, &text, ticks(now), model, model, point == ",") {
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
    match value_entered(text.clone(), String::new(), f64::INFINITY, parameter.unit, ".".into()) {
        ValueEntered::Set { value } => ValueTold::Taken { literal: value.to_string() },
        ValueEntered::Same => ValueTold::Taken { literal: text },
        ValueEntered::Slipped { reason } => ValueTold::Slipped { reason },
    }
}

/// A literal with its unit, as the assistant reads it: `80 mm`. A list has it once, at the end.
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
        Quantity::Volume => "a volume",
    }
}
