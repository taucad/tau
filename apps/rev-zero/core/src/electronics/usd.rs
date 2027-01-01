//! Reads a circuit from USD into the model, and writes it back.
//!
//! ```usda
//! def Xform "Bench" (prepend apiSchemas = ["TauElecCircuitAPI"])
//! {
//!     uniform int tau:elec:schema = 1
//!     rel tau:elec:circuit:ground = </Bench/Nets/GND>
//!     def Xform "R1" (prepend apiSchemas = ["TauElecPartAPI"])
//!     {
//!         uniform token tau:elec:part:kind = "resistor"
//!         double tau:elec:part:resistance = 220
//!         def Scope "Pins" { … }
//!     }
//! }
//! ```
//!
//! A circuit is a prim with everything below it. A name that is not in `names.rs` is refused and not passed over, because a
//! misspelt limit is no limit. What is known and changes nothing is told, as the physics of a file is (`world/told.rs`).
//!
//! Nothing here decides: these are the types and the two ways in and out. What a circuit has to be is in `usd/rules.rs`, and how far
//! a program's values go in `program/reach.rs`.

mod read;
mod refusal;
mod rules;
mod write;

use openusd::usd::Stage;

use super::circuit::Circuit;
use super::model::Model;
use super::names;
use super::program::Program;
use crate::protocol::circuit_script::name_letter;
use crate::world::Told;

pub use refusal::{Refused, Why};

/// A circuit with what the file says beside the model. No rule and no solver reads any of it. Every list stands beside the
/// list of the same things in the model or its circuit.
#[derive(Clone, Debug, PartialEq)]
pub struct Written {
    /// The path of the circuit's prim.
    pub path: String,
    /// The circuits inside it, whose parts and nets are its own.
    pub inner: Vec<String>,
    pub model: Model,
    pub pin_paths: Vec<String>,
    pub net_paths: Vec<String>,
    /// The prim that says each join: the net of a join inside a part, the pin that has a seat, and nothing for a pin that sits
    /// where it stands.
    pub join_paths: Vec<String>,
    /// Where each pin is on the stage, in millimetres with Z up.
    pub pin_places: Vec<[f64; 3]>,
    /// What a shop calls each part, or nothing.
    pub part_models: Vec<String>,
    /// What each pin gives, where it says so.
    pub pin_volts: Vec<Option<f64>>,
    pub net_classes: Vec<Option<String>>,
    pub channel_paths: Vec<String>,
    /// The joints that actuators turn, each once. `Actuator::joint` is a place in this list.
    pub joints: Vec<Turns>,
    pub programs: Vec<Program>,
    /// The pins that are named inside circuits which a script makes. Who builds those finds the pins.
    pub scripted: Vec<Scripted>,
}

/// A joint, as far as a servo needs to know it.
#[derive(Clone, Debug, PartialEq)]
pub struct Turns {
    pub path: String,
    /// Degrees.
    pub limits: [Option<f64>; 2],
    /// The greatest torque of its drive, in newton metres.
    pub most: f64,
}

/// A pin that only the circuit inside a scripted prim knows, by its name there, such as `R1.1`.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Scripted {
    pub from: From,
    /// The prim that the script stands for.
    pub path: String,
    pub name: String,
}

/// A name as the prim of it has it. A script may call a part in letters that USD has not.
pub(crate) fn prim_name(name: &str) -> String {
    let mut out: String = name.chars().enumerate().map(|(at, letter)| name_letter(letter, at == 0)).collect();
    if out.is_empty() {
        out.push('_');
    }
    out
}

/// What means such a pin.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum From {
    /// A net, as a place in the circuit's nets.
    Net(u32),
    /// A pin that sits in it.
    Seat(u32),
}

/// A wire as it is drawn: from seat to seat, in millimetres with Z up.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Cord {
    pub part: u32,
    pub ends: [[f64; 3]; 2],
}

/// The circuits of a stage.
#[derive(Clone, Debug, Default, PartialEq)]
pub struct Reading {
    pub circuits: Vec<Written>,
    /// Those that a newer Rev0 made. They can be looked at, and none of their tests runs.
    pub newer: Vec<Newer>,
    /// What the file says and has no effect here.
    pub told: Vec<Told>,
}

#[derive(Clone, Debug, PartialEq, Eq, thiserror::Error)]
#[error("{path} was made with a newer Rev0. It can be looked at, but not tested")]
pub struct Newer {
    pub path: String,
    pub schema: i32,
}

/// Which pin sits in which, from where they stand: the circuit, with the place of each of its pins. It is asked only for parts that
/// say in what they are seated, and a pin that names its own seat keeps that.
pub type Seats<'a> = dyn Fn(&Circuit, &[[f64; 3]]) -> Vec<[u32; 2]> + 'a;

impl Model {
    /// Every name of the version of the schema that this Rev0 reads.
    pub const SCHEMAS: &'static [names::Schema] = names::SCHEMAS;
    pub const SCHEMA_VERSION: i32 = names::VERSION;

    /// The circuits of a stage whose values are set.
    pub fn from_usd(stage: &Stage, seats: &Seats<'_>) -> Result<Reading, Refused> {
        read::read(stage, seats)
    }
}

impl Written {
    /// The circuit as the text of a USD layer that stands alone. Shapes and what moves are not in it. Reading it gives the same.
    pub fn to_usd(&self) -> Result<String, Refused> {
        write::write(self)
    }

    /// The same text without reading it again. Whoever takes it has to.
    pub(super) fn to_usd_unread(&self) -> Result<String, Refused> {
        write::unread(self)
    }

    /// The circuit that [`Self::to_usd`] wrote.
    pub fn from_usd(text: &str, seats: &Seats<'_>) -> Result<Self, Refused> {
        write::again(text, seats)
    }

    /// Each wire, from the seat of its one pin to that of the other.
    pub fn cords(&self) -> Vec<Cord> {
        write::cords(self)
    }

    /// The metal of each pin, by a number: pins that seats and joins inside parts make one. A wire resists, so it joins nothing here.
    pub fn metals(&self) -> Vec<u32> {
        rules::united(self.pin_paths.len() as u32, &self.model.circuit.joins, std::iter::empty())
    }
}
