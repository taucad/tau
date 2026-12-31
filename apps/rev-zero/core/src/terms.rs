//! What a model says about its numbers: units, amounts that follow from its values, rules and wishes. Scripts, OpenSCAD
//! models and assemblies are all read into this, and `facts.rs` works it out. Nothing here decides: these are only names.
//!
//! The crate for Replicad takes in this file too, because it reads the scripts and does not know the core.

/// What an author can write round a number, and how many of the model's own unit it is.
pub const UNITS: [(&str, f64); 16] = [
    ("mm", 1.0),
    ("cm", 10.0),
    ("inch", 25.4),
    ("deg", 1.0),
    ("count", 1.0),
    ("share", 1.0),
    ("grams", 1.0),
    ("kg", 1_000.0),
    ("ml", 1_000.0),
    ("litres", 1_000_000.0),
    ("seconds", 1.0),
    ("newtons", 1.0),
    ("MPa", 1.0),
    ("celsius", 1.0),
    ("mm2", 1.0),
    ("mm3", 1.0),
];

/// What is worked out from the sizes, as a tree that can be calculated, checked and shown.
#[derive(Clone, Debug, PartialEq)]
pub enum Term {
    Number(f64),
    /// A number in the model's own unit, and the unit it was written in.
    Measure(f64, &'static str),
    Text(String),
    /// One of the model's own values.
    Size(String),
    /// How many letters one of them has.
    Letters(String),
    /// What is measured on the finished model, or on one part of it.
    Made { measure: String, part: Option<String> },
    Do(Do, Vec<Term>),
    /// It can only be run, not read.
    Unread,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Do {
    Add,
    Subtract,
    Multiply,
    Divide,
    Remainder,
    Power,
    Minus,
    Least,
    Most,
    Hypotenuse,
    Magnitude,
    Round,
    Floor,
    Ceiling,
    Root,
    Sine,
    Cosine,
    Tangent,
    AtMost,
    AtLeast,
    Below,
    Above,
    Same,
    Different,
    And,
    Or,
    Not,
    /// The first says which of the other two it is.
    Choose,
}

/// What stands round a value.
#[derive(Clone, Debug, Default, PartialEq)]
pub struct Said {
    /// One of [`UNITS`].
    pub unit: Option<&'static str>,
    pub range: Option<(f64, f64)>,
    pub step: Option<f64>,
    /// Each as JSON, with what a person reads.
    pub choices: Vec<(String, String)>,
}

/// One entry of `facts`.
#[derive(Clone, Debug, PartialEq)]
pub struct Fact {
    pub name: String,
    /// Where it stands in the text.
    pub at: usize,
    pub is: Is,
}

#[derive(Clone, Debug, PartialEq)]
pub enum Is {
    /// Worked out and shown.
    Value(Term),
    /// It has to hold.
    Rule(Term),
    /// `free` gives way until `measured` is what is wanted, in the model's own unit.
    Wish { free: Term, measured: Term, wanted: f64, said: Said },
}

/// Something in the text that cannot be meant.
#[derive(Clone, Debug, PartialEq)]
pub struct Slip {
    pub at: usize,
    pub reason: String,
    /// The script cannot run with it.
    pub stops: bool,
}
