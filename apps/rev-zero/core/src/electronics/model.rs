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
