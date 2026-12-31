//! When a program's servo pulls in a trial, with how much of its torque, and where its wave sends it (ELC-I18).
//!
//! What a word means is `Servo` in `specs/physics/Electronics.lean`: `servo_keeps_its_volts` says that a servo that is held to
//! what [`carried`] gives keeps its least volts in every motion. The rules here are proved in `core/proofs/src/driven.rs`, which
//! reads this file by its path. Numbers that a supply is made of add and multiply without rounding, so nothing is divided.

use crate::protocol::circuit::Stands;
use crate::protocol::circuit_study::Exact;

/// A servo's supply as the servo sees it, and what the servo makes of it.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Supply<N> {
    /// Volts between its two pins while it takes nothing, and the ohms behind them.
    pub open: N,
    pub ohms: N,
    /// Volts that it needs.
    pub least: N,
    /// Amperes with nothing to do, and at a standstill with its whole torque.
    pub idle: N,
    pub stall: N,
}

/// A part of a whole: so many of so many.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Share<N> {
    pub top: N,
    pub under: N,
}

/// The part of its torque at which a servo's supply is left with its least volts, and no more than all of it. `None`: not even
/// for the idle current are there volts enough.
pub fn carried<N: Exact>(supply: &Supply<N>) -> Option<Share<N>> {
    let Supply { open, ohms, least, idle, stall } = supply;
    let less = |from: &N, what: &N| from.plus(&what.minus());
    let nought = N::nought();
    if *ohms < nought || *idle < nought || *stall < *idle {
        return None;
    }
    // What is over once the idle current flows, and what the rest of the current costs.
    let spare = less(&less(open, least), &ohms.times(idle));
    let whole = ohms.times(&less(stall, idle));
    if spare < nought || (spare == nought && whole > nought) {
        None
    } else if spare >= whole {
        Some(Share { top: N::one(), under: N::one() })
    } else {
        Some(Share { top: spare, under: whole })
    }
}

/// What a trial knows of one servo before it begins.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Known {
    /// The trial can turn its joint.
    pub is_there: bool,
    /// Whether something holds its supply pin and its return pin in the state that is tried.
    pub is_held: [bool; 2],
    /// Nothing is in doubt of what its supply was worked out from.
    pub is_clear: bool,
    /// Pins that a program drives and that reach its signal pin.
    pub senders: u32,
    /// The one that does has a program that its board can run, and sends a wave.
    pub is_wave: bool,
    /// How the two tests of levels stand: its high and its low at the signal pin.
    pub levels: [Stands; 2],
    /// Whether it follows every wave that the program can send ([`follows`]).
    pub is_followed: bool,
}

/// Why a servo does not pull.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Slack {
    /// Its joint closes a loop, or is not there.
    NoJoint,
    /// Nothing holds its supply pin, or its return pin.
    NoSupply,
    NoReturn,
    /// What its supply was worked out from is in doubt.
    Unclear,
    /// It gets less than its least volts, even while it takes nothing but its idle current.
    Weak,
    /// Nothing that a program drives reaches its signal pin.
    NoSignal,
    /// More than one pin does.
    Several,
    /// What reaches it is no wave, or its board cannot run the program.
    NoWave,
    /// Its high, or its low, is not surely read as that.
    High,
    Low,
    /// The program can send a wave that it does not follow.
    Strange,
}

/// The part of its torque that a servo may pull with in a trial, or the first reason why it does not pull. A wire that is out
/// comes before what follows from it.
pub fn pulls<N: Exact>(known: &Known, supply: Option<&Supply<N>>) -> Result<Share<N>, Slack> {
    let slack = match known {
        Known { is_there: false, .. } => Slack::NoJoint,
        Known { is_held: [false, _], .. } => Slack::NoSupply,
        Known { is_held: [_, false], .. } => Slack::NoReturn,
        Known { is_clear: false, .. } => Slack::Unclear,
        Known { senders: 0, .. } => Slack::NoSignal,
        Known { senders: 2.., .. } => Slack::Several,
        Known { is_wave: false, .. } => Slack::NoWave,
        Known { levels: [Stands::Failed | Stands::NotKnown, _], .. } => Slack::High,
        Known { levels: [_, Stands::Failed | Stands::NotKnown], .. } => Slack::Low,
        Known { is_followed: false, .. } => Slack::Strange,
        _ => return supply.ok_or(Slack::Unclear).and_then(|supply| carried(supply).ok_or(Slack::Weak)),
    };
    Err(slack)
}

/// Whether a servo follows each wave of this period whose width is in this span: `Servo.Hears`. All in microseconds.
pub fn follows(period: u32, width: [i64; 2], takes: [i64; 2]) -> bool {
    let period = period as i64;
    takes[0] <= period && period <= takes[1] && 0 < width[0] && width[1] < period
}

/// How far between its two ends a width sends a servo: `Servo.aim`. One beyond an end sends it to that end.
pub fn aimed(width: i64, pulse: [i64; 2]) -> Share<i64> {
    let [first, last] = pulse;
    if first >= last {
        return Share { top: 0, under: 1 };
    }
    Share { top: width.clamp(first, last) - first, under: last - first }
}

/// Whether a servo's drive pushes with all that its supply carries, and would have more with a better one.
pub fn is_held_back(push: f64, most: f64, stall: f64) -> bool {
    most < stall && !(push.abs() < most)
}

/// How far the solver goes before the program has its next tick: all that is `left` of a frame, or `until` the tick. Gives
/// that, what is left then, and how long it is until the tick. At nought it is due. All in microseconds.
pub fn stretch(left: u32, until: u32) -> [u32; 3] {
    let by = if left < until { left } else { until };
    [by, left - by, until - by]
}
