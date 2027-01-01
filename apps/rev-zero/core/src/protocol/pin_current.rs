//! The thirteenth rule of wiring, `pin-current`: no driven pin carries more than it may, and the driven pins of one part carry
//! no more together than they may.
//!
//! What a pin carries is handed in, each way by two numbers: one that surely occurs, and one that no state is beyond.
//! `electronics/pins.rs` has them from the exact answers of `electronics/study.rs`, or from [`along`] where a circuit is too large
//! for one. The rule is proved in `proofs/src/pin_current.rs`. That a way carries no more than `along` says, however many parts are on
//! it, is `carries_no_more` in `specs/electronics/Moments.lean`.
//!
//! It is no rule of safety: a pin that carries too much wears out, and a board may be armed while it does. A number that is missing
//! is said to be so only where something hangs on the pin.

use super::circuit::{Bound, Circuit, Form, Law, Sort, Stands};
use super::wiring_rules::{Take, worse};

/// Amperes at the most: what surely occurs, and what no state is beyond where that is known.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Most {
    pub met: f64,
    pub above: Option<f64>,
}

impl Most {
    pub const UNKNOWN: Self = Self { met: 0.0, above: None };
}

/// A driven pin with what it gives while it is high, and what it takes while it is low.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Carried {
    pub pin: u32,
    /// A law of another part has an end at it.
    pub is_loaded: bool,
    pub most: [Most; 2],
}

/// How one way stands against its limit. A number that is none is not known, and neither is a limit that nobody says.
pub fn carries(limit: Option<f64>, most: Most) -> Stands {
    match (limit, most.above) {
        (Some(limit), _) if most.met > limit => Stands::Failed,
        (Some(limit), Some(above)) if above <= limit => Stands::Passed,
        _ => Stands::NotKnown,
    }
}

/// One more in a sum that is never less than the sum without rounding.
pub fn added(sum: Option<f64>, more: Option<f64>) -> Option<f64> {
    let (sum, more) = (sum?, more?);
    // Nought added to a number is that number.
    Some(if sum == 0.0 || more == 0.0 { sum + more } else { (sum + more).next_up() })
}

/// Holds each loaded pin against its own limit, and the loaded pins of each part against what they may carry together. `together`
/// says of a part what its pins carry at one time. What no state is beyond may be the sum of the pins or what it says. One that is
/// alone is held by its own limit.
pub(crate) fn pin_current(circuit: &Circuit, carried: &[Carried], together: impl Fn(u32) -> [Most; 2], take: &mut impl Take) {
    for one in carried {
        if one.is_loaded {
            let limit = circuit.pins[one.pin as usize].current_most;
            say(limit, one.most, one.pin, None, take);
        }
    }
    for (at, part) in circuit.parts.iter().enumerate() {
        let (mut first, mut last) = (None, None);
        let mut above = [Some(0.0); 2];
        for one in carried {
            if one.is_loaded && circuit.pins[one.pin as usize].part == at as u32 {
                first = first.or(Some(one.pin));
                last = Some(one.pin);
                above = [added(above[0], one.most[0].above), added(above[1], one.most[1].above)];
            }
        }
        if let (Some(first), Some(last)) = (first, last) {
            if first != last {
                let [gives, takes] = together(at as u32);
                let most = [Most { above: lesser(above[0], gives.above), ..gives }, Most { above: lesser(above[1], takes.above), ..takes }];
                say(part.pins_current_most, most, first, Some(last), take);
            }
        }
    }
}

/// The worse way is the one that is told.
fn say(limit: Option<f64>, most: [Most; 2], pin: u32, other: Option<u32>, take: &mut impl Take) {
    let stands = most.map(|most| carries(limit, most));
    match worse(stands[0], stands[1]) {
        Stands::Passed => {}
        Stands::Failed => {
            let got = if most[0].met >= most[1].met { most[0].met } else { most[1].met };
            take(Stands::Failed, pin, other, limit.map(|limit| [got, limit]));
        }
        // What it could be at the most is told where that is known, for it says how much is missing.
        Stands::NotKnown => {
            let above = most[0].above.zip(most[1].above).map(|(gives, takes)| if gives >= takes { gives } else { takes });
            take(Stands::NotKnown, pin, other, above.zip(limit).map(|(above, limit)| [above, limit]));
        }
    }
}

// ---- Without an answer

/// Amperes from one end of a way to the other, at the most: the volts between them over the ohms on it. What else is on the way
/// only takes volts away.
pub fn through(volts: f64, ohms: f64) -> Option<f64> {
    if volts <= 0.0 {
        return Some(0.0);
    }
    let amperes = (volts.next_up() / ohms).next_up();
    amperes.is_finite().then_some(amperes)
}

/// What the loads at a metal take out of it and give into it at the most. Nothing where something else is there too.
fn loads<'a>(all: impl Iterator<Item = (usize, &'a Law)>, is_here: impl Fn(u32) -> bool) -> Option<[Option<f64>; 2]> {
    let mut sum = [Some(0.0); 2];
    for (_, one) in all {
        let (Form::Takes([least, most]), Sort::Load) = (one.form, one.sort) else { return None };
        // Out of its first end and into its second.
        let ways = [most.max(0.0), (-least).max(0.0)];
        let [out, back] = if is_here(one.a) { ways } else { [ways[1], ways[0]] };
        sum = [added(sum[0], Some(out)), added(sum[1], Some(back))];
    }
    Some(sum)
}

/// The smaller of two numbers that nothing is beyond.
pub fn lesser(one: Option<f64>, other: Option<f64>) -> Option<f64> {
    match (one, other) {
        (Some(one), Some(other)) => Some(if one <= other { one } else { other }),
        (one, other) => one.or(other),
    }
}

/// What a driven pin gives and takes, each way, from the volts that each metal can have and the ohms on each way that leads away
/// from it. A way goes on through resistors, diodes and switches as long as nothing else is at the metal between.
///
/// `is_knob` is whether a part is a potentiometer. `law` is the place of the pin's own law among all laws. `sure` says how many
/// volts one metal surely stands above another at once, or nothing: a bound says only what volts can occur, and each of them starts
/// at nought. Each part that uses current up at the pin adds its most. What gives there by itself makes it not known.
///
/// A diode keeps something between nought and its stated volts up to its stated current, and nobody says what beyond. So the most
/// is without what it keeps, and [`surely`] never says more than that current: a lamp with no resistor is found out by it.
pub fn along(metal: &[u32], is_knob: impl Fn(u32) -> bool, laws: &[Law], bounds: &[Bound], law: usize, mut sure: impl FnMut(u32, u32) -> Option<f64>) -> [Most; 2] {
    let own = &laws[law];
    let Form::Drives { ohms: own_ohms, low } = own.form else { return [Most::UNKNOWN; 2] };
    let of = |pin: u32| metal[pin as usize];
    let pin = of(own.a);
    let rails = [of(own.b), of(low)];
    let (high, low) = (bounds[rails[0] as usize], bounds[rails[1] as usize]);
    let is_here = |one: &Law, metal: u32| one.is_steady() && one.touches(|end| of(end) == metal);
    let is_loop = |one: &Law| of(one.a) == of(one.b) && !matches!(one.form, Form::Drives { .. });
    let others = |at: usize, metal: u32| laws.iter().enumerate().filter(move |(place, one)| *place != at && is_here(one, metal) && !is_loop(one));
    let passes = |one: &Law| matches!(one.form, Form::Resists(_) | Form::Passes { .. } | Form::Switches { .. });
    if let Some(sum) = loads(others(law, pin), |end| of(end) == pin) {
        return sum.map(|above| Most { met: 0.0, above });
    }
    let is_alone = others(law, pin).count() == 1;
    let (mut above, mut met) = ([Some(0.0); 2], [0.0; 2]);
    for (place, one) in others(law, pin) {
        if let (Form::Takes(_), Sort::Load) = (one.form, one.sort) {
            let here = loads(std::iter::once((place, one)), |end| of(end) == pin).unwrap_or([None; 2]);
            above = [added(above[0], here[0]), added(above[1], here[1])];
            continue;
        }
        let (mut at, mut next, mut here) = (place, one, pin);
        // With nothing else at the pin, all that it carries goes this way, through its own ohms too.
        let mut ohms = if is_alone { [own_ohms.least, own_ohms.most] } else { [0.0; 2] };
        // The volts that the diodes on the way keep at the most, and the least current at which one of them says so. Each way.
        let mut keeps = [Some((0.0, f64::INFINITY)); 2];
        let mut ends = None;
        // No way is longer than the list.
        for _ in 0..laws.len() {
            let is_ahead = of(next.a) == here;
            match next.form {
                Form::Resists(more) => {
                    // Of a knob only the whole is stated within a range.
                    if !is_knob(next.part) {
                        ohms[0] = (ohms[0] + more.least).next_down();
                    }
                    ohms[1] = (ohms[1] + more.most).next_up();
                }
                Form::Passes { volts, amperes, .. } => {
                    let more = |(kept, least): (f64, f64)| ((kept + volts.most).next_up(), if amperes < least { amperes } else { least });
                    keeps = if is_ahead { [keeps[0].map(more), None] } else { [None, keeps[1].map(more)] };
                }
                Form::Switches { is_closed: true } => {}
                Form::Switches { .. } => keeps = [None; 2],
                _ => break,
            }
            here = if is_ahead { of(next.b) } else { of(next.a) };
            if let Some(sum) = loads(others(at, here), |end| of(end) == here) {
                ends = Some(sum);
                break;
            }
            let mut beyond = others(at, here);
            match (beyond.next(), beyond.next()) {
                (Some((place, one)), None) if here != pin && passes(one) => (at, next) = (place, one),
                _ => break,
            }
        }
        if here == pin {
            // It leads nowhere, or is of a sort that gives by itself.
            return [Most::UNKNOWN; 2];
        }
        let end = bounds[here as usize];
        let most = |from: Option<f64>, to: Option<f64>| from.zip(to).and_then(|(from, to)| through(from - to, ohms[0]));
        let [out, back] = ends.unwrap_or([None; 2]);
        above = [added(above[0], lesser(out, most(high.most, end.least))), added(above[1], lesser(back, most(end.most, low.least)))];
        // Where the way ends at a metal that has its volts whatever the pin does, it has all of them on it.
        if is_alone && ends.is_none() {
            let mut least = |from: u32, to: u32, keeps: Option<(f64, f64)>| match keeps {
                Some((kept, amperes)) => sure(from, to).map_or(0.0, |volts| surely(volts, kept, ohms[1], amperes)),
                None => 0.0,
            };
            met = [least(rails[0], here, keeps[0]), least(here, rails[1], keeps[1])];
        }
    }
    [0, 1].map(|way| Most { met: met[way], above: above[way] })
}

/// Amperes that surely flow along a way: what is left of the volts, over the ohms, and no more than `amperes`.
///
/// Up to the stated current of each diode on the way, the diodes together keep no more than `kept`. So less than this would leave
/// more volts for the ohms than they use up.
pub fn surely(volts: f64, kept: f64, ohms: f64, amperes: f64) -> f64 {
    let left = (volts - kept).next_down();
    if !(left > 0.0 && ohms >= 0.0) {
        return 0.0;
    }
    let through = (left / ohms).next_down();
    let least = if through <= amperes { through } else { amperes };
    if least.is_finite() && least > 0.0 { least } else { 0.0 }
}
