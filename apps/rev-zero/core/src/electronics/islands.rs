//! The islands of a model over every state that it declares, in an order in which each comes after those that it reads.
//!
//! Nothing here decides: it asks `protocol/wiring.rs` for each in turn and keeps the answers together.

use super::circuit::{Circle, Circuit, Island, Law, Sets};
use super::wiring::{Holding, all_laws, holdings, islands, sets};

/// What is worked out once for a version of a circuit and read by names, rules and solves.
#[derive(Clone, Debug, PartialEq)]
pub struct Found {
    pub sets: Sets,
    pub laws: Vec<Law>,
    /// Each after those that it reads.
    pub islands: Vec<Island>,
    /// For each island, in which states something holds it.
    pub holdings: Vec<Holding>,
}

/// Or the regulators that are fed from their own outputs, by their places in the list of parts.
pub fn find(circuit: &Circuit) -> Result<Found, Circle> {
    let sets = sets(circuit);
    let laws = all_laws(circuit);
    let islands = islands(circuit, &sets, &laws)?;
    let holdings = holdings(circuit, &sets, &laws, &islands);
    Ok(Found { sets, laws, islands, holdings })
}
