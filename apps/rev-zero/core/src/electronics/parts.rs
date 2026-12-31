//! A circuit at rest as parts of the physical core (`laws`). Each function is the one of the same word in
//! `specs/physics/Electronics.lean`, where it is proved what its parts mean.
//!
//! Nothing here decides: each law of `circuit::laws` has one way to stand in a state, and `specs/physics/tie.ts` fails when
//! the words differ from there.
//!
//! The coordinate of a metal is what its volts have added up to, so its rate is its volts, and an effort is a current.

use super::circuit::{Form, Law, Number};
use crate::laws::{Curve, Dim, Measure, Part, Prim, Shape, Signal};

/// What a law is while nothing changes. The volts are those of the first point over the second, and the amperes run through it
/// from the first to the second. A closed switch is nought ohms. A source, a regulator's output and a diode that conducts
/// are a difference of volts.
#[derive(Clone, Copy, Debug, PartialEq)]
pub enum Stood {
    Ohms(f64),
    Gap(f64),
    Flows(f64),
}

/// The coordinate of the ground.
pub const GROUND: u32 = 0;

/// What a coordinate counts: the volts of a metal over time, or what has passed through some ohms.
pub fn dim(coordinate: u32, metals: u32) -> Dim {
    if coordinate < metals {
        Dim { length: 2, mass: 1, time: -2, current: -1, ..Dim::NONE }
    } else {
        Dim { time: 1, current: 1, ..Dim::NONE }
    }
}

fn across(a: u32, b: u32) -> Measure {
    Measure::from(Prim::Own(a)).less(Prim::Own(b).into())
}

/// The point that all volts are counted from.
pub fn ground(id: u32) -> Part {
    Part::new(id, vec![Prim::Own(GROUND).into()], Shape::Bounds { lo: Some(0.0), hi: Some(0.0) })
}

impl Stood {
    /// The parts, from the number `id` on. `own` is a coordinate that nothing else uses.
    pub fn parts(self, id: u32, a: u32, b: u32, own: u32) -> Vec<Part> {
        match self {
            // Without a division, so that no number is rounded and nought is one like another. One part gives the current to
            // the points and the volts to what counts it, and the other resists there.
            Self::Ohms(ohms) => {
                let table = [0.0, 1.0, -1.0, 0.0].map(Signal::Steady).to_vec();
                let resists = Shape::Responds { by: Signal::Steady(1.0), rest: Curve::NOTHING, resist: Curve::line(ohms, 0.0), within: None };
                vec![
                    Part::new(id, vec![across(a, b), Prim::Own(own).into()], Shape::Passes(table)),
                    Part::new(id + 1, vec![Prim::Own(own).into()], resists),
                ]
            }
            Self::Gap(volts) => {
                let set = [Signal::Clock(Curve::line(volts, 0.0)), Signal::Steady(volts), Signal::Steady(0.0)];
                vec![Part::new(id, vec![across(a, b)], Shape::Sets(vec![set]))]
            }
            Self::Flows(amperes) => vec![Part::new(id, vec![across(a, b)], Shape::Gives(vec![Signal::Steady(-amperes)]))],
        }
    }
}

/// In which of its ways a law stands. Only a switch and a driven pin have more than one.
#[derive(Clone, Copy, Debug, PartialEq, Eq, PartialOrd, Ord)]
pub enum Stance {
    Always,
    /// A closed switch, or a pin that is driven high: between the first end and the second.
    On,
    /// A pin that is driven low: between the first end and the third.
    Low,
    /// An open switch, or a pin that nothing drives.
    Off,
}

/// The numbers of a law, each with its least, what it is as a rule, and its most: what a steady solve varies. What a load takes
/// is said by whoever knows what is at its other end and behind a regulator, so `takes` is that.
pub fn numbers(law: &Law, takes: [f64; 3]) -> Vec<[f64; 3]> {
    let of = |number: Number| [number.least, number.value, number.most];
    match law.form {
        Form::Resists(ohms) | Form::Drives { ohms, .. } => vec![of(ohms)],
        // Forward, a diode's volts are anything from nought to those of its stated point.
        Form::Passes { volts, .. } => vec![[0.0, volts.value, volts.most]],
        Form::Holds(volts) => vec![of(volts)],
        Form::Feeds { volts, ohms } if ohms.most == 0.0 => vec![of(volts)],
        Form::Feeds { volts, ohms } => vec![of(volts), of(ohms)],
        Form::Takes(_) | Form::Converts { .. } => vec![takes],
        Form::Switches { .. } | Form::Stores(_) | Form::Coils(_) | Form::Follows => Vec::new(),
    }
}

/// What a law is in one state, with its numbers from [`numbers`]. Each is between two pins, or between a pin and the inside of a
/// source, which is `None`.
pub fn stood(law: &Law, stance: Stance, numbers: &[f64]) -> Vec<(Option<u32>, Option<u32>, Stood)> {
    let (a, b) = (Some(law.a), Some(law.b));
    match (law.form, stance, numbers) {
        (_, Stance::Off, _) => Vec::new(),
        (Form::Drives { low, .. }, Stance::Low, [ohms]) => vec![(a, Some(low), Stood::Ohms(*ohms))],
        (Form::Resists(_) | Form::Drives { .. }, _, [ohms]) => vec![(a, b, Stood::Ohms(*ohms))],
        (Form::Switches { .. }, ..) => vec![(a, b, Stood::Ohms(0.0))],
        (Form::Passes { .. } | Form::Holds(_) | Form::Feeds { .. }, _, [volts]) => vec![(a, b, Stood::Gap(*volts))],
        // The volts stand inside, over the minus, and the ohms lie between there and the plus.
        (Form::Feeds { .. }, _, [volts, ohms]) => vec![(None, b, Stood::Gap(*volts)), (a, None, Stood::Ohms(*ohms))],
        (Form::Takes(_) | Form::Converts { .. }, _, [amperes]) => vec![(a, b, Stood::Flows(*amperes))],
        // What stores or coils carries nothing at rest, and nobody asks about a transistor.
        _ => Vec::new(),
    }
}
