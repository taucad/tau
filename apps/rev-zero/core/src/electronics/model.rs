//! A circuit with what a person reads beside it: paths, names, and where each number is from.
//!
//! Nothing here decides: these are types, and what is worked out reads only the plain circuit in it.

use super::circuit::Circuit;

/// Each list of names is beside the circuit's list of the same things: the name of part 3 is `part_paths[3]`.
#[derive(Clone, Debug, PartialEq)]
pub struct Model {
    pub circuit: Circuit,
    /// The path of each part's prim.
    pub part_paths: Vec<String>,
    pub pin_names: Vec<String>,
    pub net_names: Vec<String>,
    /// One for each number that the file states.
    pub sources_of_numbers: Vec<SourceOfNumber>,
    /// One for each part that runs a program.
    pub boards: Vec<Board>,
}

/// A part that runs a program, and which kind of board the file says it is.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Board {
    /// The part, as its place in the circuit's parts. A channel's `controller` is this.
    pub part: u32,
    /// `tau:elec:controller:board`: the file's word for the kind, as `pico-w`. The link sends a board's kind as a number, and
    /// which number a word stands for is a constant of `core/link`. A word that it does not know is refused by name.
    pub kind: String,
}

/// Where a number of the file is from, as the nearest of its attribute, its pin and its part says.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct SourceOfNumber {
    /// The path of the prim that has the number.
    pub path: String,
    /// Its attribute, as `tau:elec:part:resistance`.
    pub name: String,
    /// `tau.source`: a sheet of its maker, a measurement.
    pub source: String,
    /// `tau.assumed`: nobody measured it and no maker prints it.
    pub is_assumed: bool,
}
