//! What becomes of a circuit's script where there is something to decide: how its parts are called, what a net is for, from
//! which net volts are counted, and what copper a board has for its traces.
//!
//! Proved in `core/proofs/src/circuit_script.rs`. `core/src/tscircuit` reads the script and asks here.

/// A letter of a name as USD takes it in the name of a prim. One that it takes stays as it is.
pub fn name_letter(letter: char, is_first: bool) -> char {
    let fits = letter == '_' || letter.is_ascii_alphabetic() || (!is_first && letter.is_ascii_digit());
    if fits { letter } else { '_' }
}

/// What a script says that a net is for.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum MeantFor {
    Ground,
    Power,
}

/// What a net is for that several words of a script are about. Nothing where none says it: a word such as `GND` is a name and says
/// nothing (ELC-D7). The error is that one says ground and another power, which nobody can settle here.
pub fn meant_for(said: &[Option<MeantFor>]) -> Result<Option<MeantFor>, ()> {
    let mut found = None;
    let mut at = 0;
    while at < said.len() {
        match (found, said[at]) {
            (Some(MeantFor::Ground), Some(MeantFor::Power)) | (Some(MeantFor::Power), Some(MeantFor::Ground)) => return Err(()),
            (None, one) => found = one,
            _ => {}
        }
        at += 1;
    }
    Ok(found)
}

/// What a net has to do with the ground.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Low {
    /// The minus of a source is on it.
    pub has_minus: bool,
    /// The script says that it is the ground, or a pin of it is one.
    pub is_ground: bool,
}

/// The net from which volts are counted. Only one with the minus of a source can be (`ground_of` in `usd/rules.rs`), and one that is
/// said to be the ground goes before others. `None` where no source has its minus on a net.
pub fn ground_net(nets: &[Low]) -> Option<usize> {
    let mut first = None;
    let mut at = 0;
    while at < nets.len() {
        if nets[at].has_minus {
            if nets[at].is_ground {
                return Some(at);
            }
            if first.is_none() {
                first = Some(at);
            }
        }
        at += 1;
    }
    first
}

/// The pads of a board: one for each pin that is in a net, in the order of the pins, as that pin and its net. Copper joins the pads
/// of one net and no others, so what is built is what the traces say.
pub fn pads(net_of: &[Option<u32>]) -> Vec<(u32, u32)> {
    let mut pads = Vec::with_capacity(net_of.len());
    let mut pin = 0;
    while pin < net_of.len() {
        if let Some(net) = net_of[pin] {
            pads.push((pin as u32, net));
        }
        pin += 1;
    }
    pads
}

/// The pad before this one that copper joins it with: the nearest on the same net. `None` for the first pad of its net.
pub fn joined_with(pads: &[(u32, u32)], at: usize) -> Option<usize> {
    let mut before = at;
    while before > 0 {
        before -= 1;
        if pads[before].1 == pads[at].1 {
            return Some(before);
        }
    }
    None
}

/// The pads that copper joins, each with the one before it on the same net. Places are those in [`pads`].
pub fn copper(pads: &[(u32, u32)]) -> Vec<[u32; 2]> {
    (0..pads.len()).filter_map(|at| joined_with(pads, at).map(|before| [before as u32, at as u32])).collect()
}

/// The two sides of a push button or a switch, as two of its pins, where `side` is the metal of each pin. What it closes is
/// between those. `None` when its pins have not exactly two sides: then the script has to say which legs are one.
pub fn two_sides(side: &[u32]) -> Option<[usize; 2]> {
    if side.is_empty() {
        return None;
    }
    let mut other = None;
    let mut at = 1;
    while at < side.len() {
        if side[at] != side[0] {
            match other {
                None => other = Some(at),
                Some(known) if side[known] == side[at] => {}
                Some(_) => return None,
            }
        }
        at += 1;
    }
    other.map(|other| [0, other])
}
