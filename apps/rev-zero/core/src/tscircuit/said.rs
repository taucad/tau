//! What a circuit's script says, before it is anything of Rev0's: parts with pins, words for nets, and what is joined.
//!
//! Nothing here decides: these are the types that the reader fills.

use std::collections::{BTreeMap, BTreeSet};

use super::land::Land;

/// A place in a script: the module, as its place among the program's, and the line there.
pub(super) type At = Option<(usize, usize)>;

/// A word for a part.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(super) enum Kind {
    Resistor,
    Capacitor,
    Inductor,
    Diode,
    Led,
    Button,
    Switch,
    Potentiometer,
    Transistor,
    Mosfet,
    Crystal,
    Fuse,
    Battery,
    Source,
    Chip,
    Header,
    Jumper,
    Connector,
    TestPoint,
}

impl Kind {
    pub fn of(word: &str) -> Option<Self> {
        Some(match word {
            "resistor" => Self::Resistor,
            "capacitor" => Self::Capacitor,
            "inductor" => Self::Inductor,
            "diode" => Self::Diode,
            "led" => Self::Led,
            "pushbutton" => Self::Button,
            "switch" => Self::Switch,
            "potentiometer" => Self::Potentiometer,
            "transistor" => Self::Transistor,
            "mosfet" => Self::Mosfet,
            "crystal" => Self::Crystal,
            "fuse" => Self::Fuse,
            "battery" => Self::Battery,
            "voltagesource" => Self::Source,
            "chip" | "bug" => Self::Chip,
            "pinheader" => Self::Header,
            "jumper" | "solderjumper" => Self::Jumper,
            "connector" => Self::Connector,
            "testpoint" => Self::TestPoint,
            _ => return None,
        })
    }

    pub fn word(self) -> &'static str {
        match self {
            Self::Resistor => "resistor",
            Self::Capacitor => "capacitor",
            Self::Inductor => "inductor",
            Self::Diode => "diode",
            Self::Led => "led",
            Self::Button => "pushbutton",
            Self::Switch => "switch",
            Self::Potentiometer => "potentiometer",
            Self::Transistor => "transistor",
            Self::Mosfet => "mosfet",
            Self::Crystal => "crystal",
            Self::Fuse => "fuse",
            Self::Battery => "battery",
            Self::Source => "voltagesource",
            Self::Chip => "chip",
            Self::Header => "pinheader",
            Self::Jumper => "jumper",
            Self::Connector => "connector",
            Self::TestPoint => "testpoint",
        }
    }
}

#[derive(Clone, Debug, Default, PartialEq)]
pub(super) struct Pin {
    pub number: Option<u32>,
    /// What the script or its kind calls it, the first as a person reads it.
    pub names: Vec<String>,
    /// Whether the script itself gave the names.
    pub is_named: bool,
    /// From the middle of its part, where a drawn footprint or the library says so.
    pub place: Option<[f64; 2]>,
    /// As `names.rs` of circuits has it.
    pub role: Option<&'static str>,
    /// Of a part from the library, where the pin is below its prim: `Pins/GP15`.
    pub path: Option<String>,
}

impl Pin {
    pub fn is_called(&self, said: &str) -> bool {
        self.names.iter().any(|name| name == said) || self.number.is_some() && super::words::number_of(said) == self.number
    }
}

/// Where a part is on its board, in millimetres from above.
#[derive(Clone, Copy, Debug, PartialEq)]
pub(super) struct Place {
    pub x: f64,
    pub y: f64,
    /// Degrees, against the clock.
    pub turn: f64,
    pub is_below: bool,
}

#[derive(Clone, Debug)]
pub(super) struct Part {
    pub at: At,
    pub scope: usize,
    pub name: String,
    pub kind: Kind,
    /// What a shop calls it.
    pub model: String,
    /// The file of the library that has it.
    pub library: Option<String>,
    /// Words that are part of what it is, as `npn` and `schottky`.
    pub words: BTreeMap<&'static str, String>,
    /// Each in SI.
    pub numbers: BTreeMap<&'static str, f64>,
    pub tolerance: Option<f64>,
    pub pins: Vec<Pin>,
    /// Pins that it joins inside, as places in `pins`.
    pub inside: Vec<BTreeSet<usize>>,
    pub place: Option<Place>,
    pub land: Option<Land>,
    /// A model file of the project that is its shape.
    pub shape: Option<String>,
}

/// A circuit, or one inside another. The first is the whole.
#[derive(Clone, Debug, Default)]
pub(super) struct Scope {
    pub parent: Option<usize>,
    pub name: String,
}

/// A word for a net. Several may turn out to be one net.
#[derive(Clone, Debug)]
pub(super) struct Net {
    pub scope: usize,
    pub name: String,
    /// What the script says it is for. A net's word is never asked (ELC-D7).
    pub role: Option<&'static str>,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, PartialOrd, Ord)]
pub(super) enum End {
    /// A part and one of its pins.
    Pin(usize, usize),
    Net(usize),
}

/// A board's edge, in millimetres.
#[derive(Clone, Debug, PartialEq)]
pub(super) struct Board {
    pub edge: Option<Vec<[f64; 2]>>,
    pub thick: f64,
}

#[derive(Clone, Debug, Default)]
pub(super) struct Circuit {
    pub scopes: Vec<Scope>,
    pub parts: Vec<Part>,
    pub nets: Vec<Net>,
    pub joins: Vec<Vec<End>>,
    /// Nothing when the script gives a circuit and no board.
    pub board: Option<Board>,
    /// What was read and has no effect here, by word.
    pub unused: BTreeMap<String, BTreeSet<String>>,
}

/// Ends that are one net.
#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub(super) struct Group {
    pub pins: BTreeSet<(usize, usize)>,
    pub words: BTreeSet<usize>,
}

impl Circuit {
    /// The names of the circuits that one is in, from the outside. The whole has none.
    pub fn within(&self, mut scope: usize) -> Vec<&str> {
        let mut names = Vec::new();
        while let Some(parent) = self.scopes[scope].parent {
            names.push(self.scopes[scope].name.as_str());
            scope = parent;
        }
        names.reverse();
        names
    }

    /// What is joined, each pin and each word once. A pin that nothing names is in none.
    pub fn groups(&self) -> Vec<Group> {
        let mut ends: Vec<End> = (0..self.nets.len()).map(End::Net).chain(self.joins.iter().flatten().copied()).collect();
        ends.sort_unstable();
        ends.dedup();
        let place = |end: &End| ends.binary_search(end).ok().and_then(|at| u32::try_from(at).ok());
        let pairs = self.joins.iter().flat_map(|join| join.windows(2)).filter_map(|pair| Some([place(&pair[0])?, place(&pair[1])?]));
        let sets = crate::protocol::wiring::unite_all(ends.len(), pairs);
        let mut groups: BTreeMap<u32, Group> = BTreeMap::new();
        for (end, set) in ends.iter().zip(sets) {
            let group = groups.entry(set).or_default();
            match *end {
                End::Pin(part, pin) => {
                    group.pins.insert((part, pin));
                }
                End::Net(net) => {
                    group.words.insert(net);
                }
            }
        }
        groups.into_values().collect()
    }
}
