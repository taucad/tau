//! What is asked of a model. A question changes nothing in it. Nothing here decides: these are the words, and
//! `specs/physics/Question.lean` says what an answer is.

use super::part::{Measure, Signal};

/// What a coordinate counts: how something is now, such as a place or a temperature, or what has passed, such as the
/// voltage of a point added up over time. What is settled may not change in the first and may in the second.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Counts {
    Now,
    Passed,
}

/// What some measures are at first, and how fast some change.
#[derive(Clone, Debug, Default, PartialEq)]
pub struct First {
    pub values: Vec<(Measure, f64)>,
    pub rates: Vec<(Measure, f64)>,
}

/// A number that may be chosen, between two others.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Free {
    pub least: f64,
    pub greatest: f64,
}

#[derive(Clone, Debug, PartialEq)]
pub struct Limit {
    pub of: Signal,
    pub most: f64,
}

#[derive(Clone, Debug, PartialEq)]
pub enum Asks {
    /// Where it comes to rest or to a steady flow, near where it starts.
    Settles(First),
    /// How it goes for so many seconds.
    Over { first: First, time: f64 },
    /// The first so many ways in which it swings about where it settles, or gives way.
    Ways { count: u32, gives: bool },
    /// Which values of the free numbers make a signal the least, while others stay within their limits.
    Best { free: Vec<Free>, least: Signal, within: Vec<Limit> },
}

#[derive(Clone, Debug, PartialEq)]
pub struct Question {
    pub asks: Asks,
    /// What to be told.
    pub tell: Vec<Signal>,
}
