//! What becomes of a circuit's script (`protocol/circuit_script.rs`): names, what a net is for, where volts are counted from, and
//! the copper of its board. What is bounded is how many words, nets and pins there are at once, and each proof says how many.
//! The reader of the script itself is not proved: `core/examples/tscircuit.rs` holds it against tscircuit.
use crate::protocol::circuit_script::*;

/// Every letter becomes one that USD takes at its place in a name, and one that it takes stays. For every letter there is.
#[kani::proof]
fn a_name_is_one_that_usd_takes() {
    let (letter, is_first): (char, bool) = (kani::any(), kani::any());
    let made = name_letter(letter, is_first);
    let takes = |one: char| one == '_' || ('a'..='z').contains(&one) || ('A'..='Z').contains(&one) || (!is_first && ('0'..='9').contains(&one));
    assert!(takes(made));
    assert!(!takes(letter) || made == letter);
    kani::cover!(made == letter && letter != '_');
    kani::cover!(made != letter);
}

const WORDS: usize = 5;

fn any_meaning() -> Option<MeantFor> {
    match kani::any::<u8>() {
        0 => Some(MeantFor::Ground),
        1 => Some(MeantFor::Power),
        _ => None,
    }
}

/// A net is for what its words say, and for nothing where none says anything. It is refused exactly where two say otherwise, and the
/// order of the words changes nothing. For up to five words.
#[kani::proof]
#[kani::unwind(7)]
fn a_net_is_for_what_is_said() {
    let all: [Option<MeantFor>; WORDS] = std::array::from_fn(|_| any_meaning());
    let said = &all[..crate::any_below(WORDS + 1)];
    let has = |one: MeantFor| said.iter().any(|word| *word == Some(one));
    let wanted = match (has(MeantFor::Ground), has(MeantFor::Power)) {
        (true, true) => Err(()),
        (true, false) => Ok(Some(MeantFor::Ground)),
        (false, true) => Ok(Some(MeantFor::Power)),
        (false, false) => Ok(None),
    };
    assert!(meant_for(said) == wanted);
    kani::cover!(wanted.is_err());
    kani::cover!(wanted == Ok(Some(MeantFor::Power)) && said.len() == WORDS);
}

const NETS: usize = 5;

/// Volts are counted from a net that has the minus of a source, and there is such a net exactly when one is found. A net that is said
/// to be the ground goes before one that is not. Of several alike it is the first. For up to five nets.
#[kani::proof]
#[kani::unwind(7)]
fn volts_are_counted_from_a_source() {
    let all: [Low; NETS] = std::array::from_fn(|_| Low { has_minus: kani::any(), is_ground: kani::any() });
    let nets = &all[..crate::any_below(NETS + 1)];
    match ground_net(nets) {
        None => assert!(nets.iter().all(|net| !net.has_minus)),
        Some(found) => {
            assert!(found < nets.len() && nets[found].has_minus);
            let other = crate::any_below(nets.len());
            if nets[other].has_minus && other != found {
                let (one, its) = (nets[found], nets[other]);
                assert!(one.is_ground || !its.is_ground);
                assert!(one.is_ground != its.is_ground || found < other);
            }
            kani::cover!(nets[found].is_ground && nets[0].has_minus && found > 1);
        }
    }
}

const PINS: usize = 4;

/// There is one pad for each pin that is in a net, in the order of the pins, and none for another. For four pins in any nets or in
/// none, which is also every smaller number.
#[kani::proof]
#[kani::unwind(7)]
fn a_pin_in_a_net_has_a_pad() {
    let net_of: [Option<u32>; PINS] = kani::any();
    let pads = pads(&net_of);
    assert!(pads.len() == net_of.iter().filter(|net| net.is_some()).count());
    let at = crate::any_below(PINS);
    kani::assume(at < pads.len());
    assert!(net_of[pads[at].0 as usize] == Some(pads[at].1));
    assert!(at == 0 || pads[at - 1].0 < pads[at].0);
    kani::cover!(pads.len() == PINS);
    kani::cover!(pads.len() == 2 && at == 1);
}

const PADS: usize = 8;

/// Copper joins no two pads of different nets. And each pad that is not the first of its net is joined with one before it on that
/// net, so all of a net hang together: each leads back to the first. For up to eight pads on any nets.
#[kani::proof]
#[kani::unwind(10)]
fn copper_joins_a_net_and_nothing_else() {
    let pads: [(u32, u32); PADS] = kani::any();
    let at = crate::any_below(PADS);
    let other = crate::any_below(PADS);
    match joined_with(&pads, at) {
        Some(before) => {
            assert!(before < at && pads[before].1 == pads[at].1);
            assert!(other <= before || other >= at || pads[other].1 != pads[at].1);
            kani::cover!(before == 1 && at == PADS - 1);
        }
        None => {
            assert!(other >= at || pads[other].1 != pads[at].1);
            kani::cover!(at == PADS - 1);
        }
    }
}

const LEGS: usize = 6;

/// What a button closes is between its two sides. Two pins are given exactly when its legs have two sides, and they are one of each,
/// the first leg among them. For up to six legs with any metal.
#[kani::proof]
#[kani::unwind(8)]
fn a_button_has_two_sides() {
    let all: [u32; LEGS] = kani::any();
    let side = &all[..crate::any_below(LEGS + 1)];
    match two_sides(side) {
        Some([one, other]) => {
            assert!(one == 0 && other < side.len() && side[one] != side[other]);
            let leg = crate::any_below(side.len());
            assert!(side[leg] == side[one] || side[leg] == side[other]);
            kani::cover!(side.len() == LEGS && other == 3);
        }
        None => {
            // One side, or three that differ.
            let is_three = (0..side.len()).any(|a| (0..a).any(|b| side[a] != side[0] && side[b] != side[0] && side[a] != side[b]));
            assert!(side.iter().all(|one| *one == side[0]) || is_three);
        }
    }
}
