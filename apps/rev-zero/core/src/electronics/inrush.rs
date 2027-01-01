//! What a source gives in the moment that it is plugged in, and how far the volts sag when parts begin to take their most, with
//! the capacitors beside them.
//!
//! Nothing here decides: `protocol/inrush.rs` has the bounds. This puts a source in the place of each capacitor and asks
//! `study.rs` what such a circuit does at rest. Nothing is followed over time.

use std::collections::BTreeSet;

use dashu_ratio::RBig;

use super::circuit::{Circuit, Form, Kind, Number, Part, Regulator, Sort, Source, Stands, Way};
use super::islands::{Found, find};
use super::study::{Asked, Check, Judged, Read, Study, Why};
use super::wiring::ends;
use crate::protocol::circuit_study::{Went, beside};
use crate::protocol::inrush::{greatest, is_one_pair, left};

/// A circuit whose parts begin something, with what holds its capacitors together.
struct Moment<'a> {
    circuit: &'a Circuit,
    found: &'a Found,
    asked: Asked<'a>,
    check: Check,
}

type Known<T> = Result<T, Vec<Why>>;
/// Least and most, each a number that no state is beyond.
type Range = [RBig; 2];

/// One limit that is about a moment. `seconds` is how long the parts take their most, where somebody says so: without it as long as
/// one likes. Nothing where nothing is joined to what it asks about.
pub fn measure(circuit: &Circuit, found: &Found, asked: Asked, check: Check, seconds: Option<f64>) -> Option<Judged> {
    let moment = Moment { circuit, found, asked, check };
    let at_rest = Study::new(circuit, found, asked).measure(check)?;
    let got = match check {
        Check::Inrush(source) => moment.inrush(source, &at_rest),
        _ => moment.sags(seconds, &at_rest),
    };
    Some(got.unwrap_or_else(|why| Judged { stands: Stands::NotKnown, got: None, sure: None, why, ..at_rest }))
}

impl Moment<'_> {
    fn metal(&self, pin: u32) -> u32 {
        self.found.sets.metal[pin as usize]
    }

    fn parts(&self) -> impl Iterator<Item = (u32, &Part)> {
        (0..).zip(&self.circuit.parts)
    }

    /// Every metal that one of these leads to, without a way through the ground. `backward` goes on from the output of a regulator
    /// to its input, since what is behind it stands on that.
    fn reached(&self, from: &[u32], backward: bool) -> BTreeSet<u32> {
        let ground = self.circuit.ground.map(|pin| self.metal(pin));
        let mut all: BTreeSet<u32> = from.iter().copied().filter(|metal| Some(*metal) != ground).collect();
        loop {
            let before = all.len();
            let mut join = |metals: &[u32]| {
                if metals.iter().any(|metal| all.contains(metal)) {
                    all.extend(metals.iter().filter(|metal| Some(**metal) != ground));
                }
            };
            for law in &self.found.laws {
                // What a regulator holds does not lead to its input.
                join(&ends(law).map(|pin| self.metal(pin)));
            }
            for regulator in self.circuit.parts.iter().filter_map(|part| part.regulator).filter(|_| backward) {
                let [input, output] = [self.metal(regulator.input), self.metal(regulator.output)];
                if all.contains(&output) && Some(input) != ground {
                    all.insert(input);
                }
            }
            if all.len() == before {
                return all;
            }
        }
    }

    /// The capacitors at these metals, unless one says too little or they are not side by side. What a regulator holds keeps its
    /// volts, so a capacitor there does nothing for them.
    fn capacitors(&self, all: &BTreeSet<u32>) -> Known<Vec<u32>> {
        let held: Vec<u32> = self.circuit.parts.iter().filter_map(|part| part.regulator).map(|regulator| self.metal(regulator.output)).collect();
        let mut those = Vec::new();
        let mut pairs: Vec<[u32; 2]> = Vec::new();
        for (at, part) in self.parts() {
            let metals = [part.first_pin, part.first_pin + 1].map(|pin| self.metal(pin));
            if matches!(part.kind, Kind::Inductor) && metals.iter().any(|metal| all.contains(metal)) {
                return Err(vec![Why::Coil(at)]);
            }
            let is_there = part.kind == Kind::Capacitor && metals[0] != metals[1] && metals.iter().any(|metal| all.contains(metal) && !held.contains(metal));
            // One with a loose end is on no way.
            let is_loose = |metal: u32| !self.found.laws.iter().any(|law| law.part != at && ends(law).iter().any(|pin| self.metal(*pin) == metal));
            if !is_there || metals.into_iter().any(is_loose) {
                continue;
            }
            if part.capacitance.is_none_or(|farads| farads.least <= 0.0) {
                return Err(vec![Why::Unstated(at)]);
            }
            those.push(at);
            pairs.push(metals);
            if !is_one_pair(&pairs) {
                return Err(vec![Why::Apart(those[0], at)]);
            }
        }
        // A source without ohms would fill a capacitor at once, and its volts would never sag.
        let sources = self.parts().filter(|(_, part)| part.source.is_some_and(|source| source.is_present && source.resistance.least <= 0.0 && all.contains(&self.metal(source.plus))));
        let hard: Vec<Why> = sources.map(|(at, _)| Why::Inside(at)).collect();
        if hard.is_empty() { Ok(those) } else { Err(hard) }
    }

    /// The ohms in series of a capacitor, where its file says them.
    fn series(&self, at: u32) -> Option<Number> {
        self.circuit.parts[at as usize].series_resistance
    }

    /// The circuit with a source of these volts in the place of each of these capacitors.
    fn with_volts(&self, circuit: &Circuit, those: &[u32], volts: &dyn Fn(usize) -> [f64; 2]) -> Circuit {
        let mut made = circuit.clone();
        let nought = Number { least: 0.0, value: 0.0, most: 0.0, is_assumed: false };
        let mut is_hard = false;
        for (which, at) in those.iter().enumerate() {
            let part = &mut made.parts[*at as usize];
            let ohms = part.series_resistance.unwrap_or(nought);
            // Two without ohms, side by side, are one.
            if ohms.most <= 0.0 && std::mem::replace(&mut is_hard, true) {
                part.kind = Kind::Connector;
                continue;
            }
            let [least, most] = volts(which);
            let volts = Number { least, value: least, most, is_assumed: false };
            let [plus, minus] = [part.first_pin, part.first_pin + 1];
            part.source = Some(Source { plus, minus, volts, current_most: None, resistance: ohms, is_present: true });
            part.kind = Kind::Source;
        }
        made
    }

    /// What a made circuit answers, if nothing is missing there.
    fn ask<T>(&self, circuit: &Circuit, ask: impl FnOnce(&mut Study) -> Known<T>) -> Known<T> {
        let found = find(circuit).map_err(|circle| circle.regulators.iter().map(|at| Why::Circle(*at)).collect::<Vec<_>>())?;
        ask(&mut Study::new(circuit, &found, self.asked))
    }

    // ---- Plugged in

    /// What the source gives at the most while it fills the empty capacitors. That alone is a circuit without loads, and each load
    /// adds no more than its most: what it takes before it has its volts nobody says.
    fn inrush(&self, source: u32, at_rest: &Judged) -> Known<Judged> {
        let of = self.circuit.parts[source as usize].source.ok_or_else(|| vec![Why::Unstated(source)])?;
        let all = self.reached(&[self.metal(of.plus), self.metal(of.minus)], false);
        let those = self.capacitors(&all)?;
        let mut study = Study::new(self.circuit, self.found, self.asked);
        let mut reads = study.reads_for(self.check);
        let mut loads = Vec::new();
        for (at, law) in (0..).zip(&self.found.laws).filter(|(_, law)| law.sort == Sort::Load && ends(law).iter().any(|pin| all.contains(&self.metal(*pin)))) {
            loads.push(match self.circuit.parts[law.part as usize].regulator.filter(|_| matches!(law.form, Form::Converts { .. })) {
                Some(regulator) if self.fills(&regulator) => most_of(&regulator).ok_or_else(|| vec![Why::Unstated(law.part)])?,
                _ => study.takes_most(at)?,
            });
        }
        // Empty capacitors, and nobody who takes anything.
        let mut bare = self.with_volts(self.circuit, &those, &|_| [0.0, 0.0]);
        for part in &mut bare.parts {
            (part.draw, part.actuator, part.regulator) = (None, None, None);
        }
        for pin in &mut bare.pins {
            pin.leak = None;
        }
        let first = self.ask(&bare, |study| {
            reads.extend(study.reads_for(self.check));
            study.surely(self.check)
        })?;
        let above = greatest(&first.range[1], &loads.iter().map(|amperes| exact(*amperes)).collect::<Vec<_>>());
        // At rest it gives its most one day. In the first moment it surely gives more only where all ohms on the way are stated.
        let unsaid: Vec<Why> = those.iter().filter(|at| self.series(**at).is_none()).map(|at| Why::Series(*at)).collect();
        let later = at_rest.got.filter(|_| at_rest.sure.is_some()).map_or(RBig::ZERO, |[_, most]| exact(most));
        let met = if unsaid.is_empty() && first.met[1] > later { first.met[1].clone() } else { later };
        let got = [near(&met), up(&above)];
        Ok(self.judged(at_rest, &first.went, reads, got, [got, got], unsaid))
    }

    /// Whether anything hangs on this regulator that is filled through it.
    fn fills(&self, regulator: &Regulator) -> bool {
        let all = self.reached(&[self.metal(regulator.output)], false);
        self.parts().any(|(_, part)| part.kind == Kind::Capacitor && (part.first_pin..part.first_pin + part.pins).any(|pin| all.contains(&self.metal(pin))))
    }

    // ---- A load begins

    /// The fewest volts that a part or a pin gets while loads go from their least to their most, all at once.
    fn sags(&self, seconds: Option<f64>, at_rest: &Judged) -> Known<Judged> {
        let mut study = Study::new(self.circuit, self.found, self.asked);
        let all = self.reached(&study.metals_of(self.check), true);
        let those = self.capacitors(&all)?;
        let mut reads = study.reads_for(self.check);
        let rest = study.surely(self.check)?;
        let Some(first) = those.first() else {
            let got = [near(&rest.met[0]), near(&rest.met[1])];
            return Ok(self.judged(at_rest, &rest.went, reads, got, [[down(&rest.range[0]), got[0]], [got[1], up(&rest.range[1])]], vec![]));
        };
        // One whose ohms nobody says may keep nothing up.
        let unsaid: Vec<Why> = those.iter().filter(|at| self.series(**at).is_none()).map(|at| Why::Series(*at)).collect();
        let seconds = seconds.filter(|_| unsaid.is_empty());
        let pair = |at: u32| [self.circuit.parts[at as usize].first_pin, self.circuit.parts[at as usize].first_pin + 1];
        // All stand over the same metals, and one that is the other way round has the same volts with the other sign.
        let sign = |at: u32| self.metal(pair(at)[0]) == self.metal(pair(*first)[0]);
        let over = |study: &mut Study| study.surely_over(pair(*first)[0], pair(*first)[1]);
        let hull = over(&mut study)?.range;
        let mut idle = self.circuit.clone();
        for part in &mut idle.parts {
            part.draw = part.draw.map(|[least, _]| [least, least]);
            if let Some(actuator) = &mut part.actuator {
                let least = actuator.current_idle.least;
                let one = Number { least, value: least, most: least, ..actuator.current_idle };
                (actuator.current_idle, actuator.current_stall) = (one, one);
            }
        }
        let before = self.ask(&idle, over)?.range;
        let ways = |at: u32, [least, most]: &Range| if sign(at) { [down(least), up(most)] } else { [-up(most), -down(least)] };
        // Without an end to it each comes to where the loads hold it at rest, and never goes below that on the way.
        let mut lowest = vec![hull[0].clone(); those.len()];
        if let Some(seconds) = seconds {
            // What leaves each of them at the most, wherever its volts are: so fast they fall.
            let any = self.with_volts(self.circuit, &those, &|which| ways(those[which], &hull));
            self.ask(&any, |study| {
                for (at, lowest) in those.iter().zip(&mut lowest) {
                    let given = study.surely(Check::Gives(*at))?.range;
                    // Of one that is the other way round, what it takes up is what brings the volts of the first down.
                    let amperes = if sign(*at) { given[1].clone() } else { -given[0].clone() };
                    let farads = self.circuit.parts[*at as usize].capacitance.map_or(0.0, |farads| farads.least);
                    let rate = if amperes > RBig::ZERO { amperes / exact(farads) } else { RBig::ZERO };
                    *lowest = left(&before[0], &hull[0], &rate, &exact(seconds));
                }
                Ok(())
            })?;
        }
        let during = self.with_volts(self.circuit, &those, &|which| ways(those[which], &[lowest[which].clone(), hull[1].clone()]));
        let (during, went) = self.ask(&during, |study| {
            reads.extend(study.reads_for(self.check));
            let got = study.surely(self.check)?;
            Ok((got.range, got.went))
        })?;
        // Ohms that nobody says are any, and between none and no way at all the volts go one way only.
        let least = if unsaid.is_empty() || during[0] < rest.range[0] { &during[0] } else { &rest.range[0] };
        let met = match seconds {
            None => rest.met[0].clone(),
            Some(_) => {
                // In the first moment the capacitors still have what they had.
                let start = self.with_volts(self.circuit, &those, &|which| ways(those[which], &[before[0].clone(), before[0].clone()]));
                self.ask(&start, |study| study.surely(self.check))?.met[0].clone()
            }
        };
        let met = if met > *least { &met } else { least };
        let got = [near(met), near(&rest.met[1])];
        Ok(self.judged(at_rest, &went, reads, got, [[down(least), up(met)], [got[1], up(&rest.range[1])]], unsaid))
    }

    fn judged(&self, at_rest: &Judged, went: &Went, reads: BTreeSet<Read>, got: [f64; 2], sure: [[f64; 2]; 2], why: Vec<Why>) -> Judged {
        let assumed = reads.into_iter().filter(|read| (self.asked.is_assumed)(*read)).count() as u32;
        Judged { check: self.check, stands: Stands::NotKnown, got: Some(got), limits: at_rest.limits, sure: Some(sure), beside: beside(*went, assumed), why }
    }
}

/// What a regulator takes while it gives all that it can, as into an empty capacitor.
fn most_of(regulator: &Regulator) -> Option<f64> {
    let most = regulator.current_most?;
    let through = match regulator.way {
        Way::Linear => most,
        Way::Switching => most * regulator.volts.most / (regulator.efficiency_least.filter(|share| *share > 0.0)? * regulator.input_least),
    };
    let all = (through.next_up().next_up().next_up() + regulator.own.most).next_up();
    (all.is_finite() && all >= 0.0).then_some(all)
}

fn exact(number: f64) -> RBig {
    RBig::try_from(number).unwrap_or(RBig::ZERO)
}

fn near(number: &RBig) -> f64 {
    number.to_f64().value()
}

fn up(number: &RBig) -> f64 {
    let at = near(number);
    if exact(at) < *number { at.next_up() } else { at }
}

fn down(number: &RBig) -> f64 {
    let at = near(number);
    if exact(at) > *number { at.next_down() } else { at }
}
