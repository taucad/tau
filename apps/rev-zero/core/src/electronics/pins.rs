//! How each rule of wiring stands for a circuit whose islands are known: those of `protocol/wiring_rules.rs`, and `pin-current`, for
//! which the amperes are worked out here.
//!
//! Nothing here decides: `protocol/pin_current.rs` judges, `study.rs` has the exact answers, and the way without one is `along`.

use super::circuit::{Circuit, Finding, Form, Kind, Rule, Stands, is_driven};
use super::islands::Found;
use super::study::{Asked, Study};
use super::wiring_rules::{self, bounds, worse};
use crate::protocol::pin_current::{Carried, Most, along, pin_current};

/// [`wiring_rules::rule`], with the thirteenth.
pub fn rule_stands(one: Rule, circuit: &Circuit, found: &Found) -> (Stands, Vec<Finding>) {
    if one != Rule::PinCurrent {
        return wiring_rules::rule(one, circuit, &found.sets, &found.laws);
    }
    let mut study = Study::new(circuit, found, Asked::default());
    let metal = |pin: u32| found.sets.metal[pin as usize];
    let law_of = |pin: u32| found.laws.iter().position(|law| law.a == pin && matches!(law.form, Form::Drives { .. }));
    let mut known = None;
    let mut carried = Vec::new();
    // What the pins of a part surely carry at one time: each can be driven whatever the others do.
    let mut together = vec![[Most::UNKNOWN; 2]; circuit.parts.len()];
    let mut exact: Vec<Vec<u32>> = vec![Vec::new(); circuit.parts.len()];
    for pin in (0..circuit.pins.len() as u32).filter(|pin| is_driven(circuit, *pin)) {
        let is_loaded = found.laws.iter().any(|law| law.is_steady() && law.part != circuit.pins[pin as usize].part && law.touches(|end| metal(end) == metal(pin)));
        let mut most = [Most::UNKNOWN; 2];
        if let Some(law) = law_of(pin).filter(|_| is_loaded) {
            let part = circuit.pins[pin as usize].part as usize;
            if let Some(known) = study.carried(law as u32) {
                most = known;
                exact[part].push(law as u32);
            } else {
                let bounds = known.get_or_insert_with(|| bounds(circuit, &found.sets.metal, &found.laws));
                most = along(&found.sets.metal, |part| circuit.parts[part as usize].kind == Kind::Potentiometer, &found.laws, bounds, law, |from, to| study.stands_above(from, to));
                for (sum, most) in together[part].iter_mut().zip(most) {
                    sum.met += most.met;
                }
            }
        }
        carried.push(Carried { pin, is_loaded, most });
    }
    for (at, laws) in exact.iter().enumerate().filter(|(_, laws)| !laws.is_empty()) {
        let Some(more) = study.carried_together(laws) else { continue };
        let is_all = carried.iter().filter(|one| one.is_loaded && circuit.pins[one.pin as usize].part as usize == at).count() == laws.len();
        for (sum, more) in together[at].iter_mut().zip(more) {
            *sum = Most { met: sum.met + more.met, above: more.above.filter(|_| is_all) };
        }
    }
    let (mut stands, mut findings) = (Stands::Passed, Vec::new());
    pin_current(circuit, &carried, |part| together[part as usize], &mut |here, pin, other, numbers| {
        stands = worse(stands, here);
        findings.push(Finding { rule: one, pin, other, numbers });
    });
    (stands, findings)
}
