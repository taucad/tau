//! Each wire out, each pin out of its hole and each two holes that are next to each other joined, as a version of its own.
//!
//! Nothing here decides: `protocol/faults.rs` says what is a fault and how a limit stands over all of them. This makes the versions
//! and asks `study.rs` the same of each. An island that no fault touches is not solved again: versions share what was solved, by
//! the laws of an island and everything that its answer depends on (`Study::shared`).

use std::cell::{Cell, RefCell};

use super::circuit::{By, Circuit, Join, Kind};
use super::inrush;
use super::islands::{Found, find};
use super::study::{Asked, Check, Handed, Judged, Shared, Study};
use super::usd::Written;
use super::wiring::{is_real, sets};
use super::wiring_rules::bounds;
use crate::protocol::faults::{is_as_before, is_beside};

/// One thing wrong.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Fault {
    /// This wire is out at one end or both.
    Wire(u32),
    /// This pin is out of its hole.
    Seat(u32),
    /// Something joins these two holes.
    Bridge(u32, u32),
}

/// The circuit with a fault, and which pins touch then: what the answer's name has of it.
pub struct Version {
    pub fault: Fault,
    circuit: Circuit,
    pub touch: Vec<u32>,
}

/// Every single fault that changes which pins of parts touch. Most of a breadboard's holes have nothing in their strip.
pub fn versions(written: &Written) -> Vec<Version> {
    let circuit = &written.model.circuit;
    let before = sets(circuit);
    let kind = |pin: u32| circuit.parts[circuit.pins[pin as usize].part as usize].kind;
    let counts = |pin: usize| is_real(kind(pin as u32));
    let mut all: Vec<Version> = Vec::new();
    let mut add = |fault: Fault, joins: Vec<Join>| {
        // Volts are counted from what the ground was: where its own pin comes out, from another pin of it.
        let ground = circuit.ground.map(|ground| match fault {
            Fault::Seat(pin) if pin == ground => {
                let is_it = |other: &u32| *other != pin && before.metal[*other as usize] == before.metal[pin as usize] && is_real(kind(*other));
                (0..circuit.pins.len() as u32).find(is_it).unwrap_or(ground)
            }
            _ => ground,
        });
        let made = Circuit { joins, ground, ..circuit.clone() };
        let touch = sets(&made).touch;
        if !is_as_before(&before.touch, &touch, counts) {
            all.push(Version { fault, circuit: made, touch });
        }
    };
    let without = |is_out: &dyn Fn(u32) -> bool| circuit.joins.iter().filter(|join| join.by != By::Seat || !(is_out(join.a) || is_out(join.b))).copied().collect::<Vec<_>>();
    for (at, _) in (0..).zip(&circuit.parts).filter(|(_, part)| part.kind == Kind::Wire) {
        add(Fault::Wire(at), without(&|pin| circuit.pins[pin as usize].part == at));
    }
    for pin in (0..circuit.pins.len() as u32).filter(|pin| is_real(kind(*pin))) {
        // What sits in a wire's end is out when the wire is.
        let is_own = |join: &Join| join.by == By::Seat && (join.a == pin && kind(join.b) != Kind::Wire || join.b == pin && kind(join.a) != Kind::Wire);
        if circuit.joins.iter().any(is_own) {
            let joins = circuit.joins.iter().filter(|join| !is_own(join)).copied().collect();
            add(Fault::Seat(pin), joins);
        }
    }
    // One bridge for each two strips, and only where something touches both.
    let mut is_used = vec![false; circuit.pins.len()];
    for (pin, set) in before.touch.iter().enumerate() {
        is_used[*set as usize] |= counts(pin);
    }
    let holes: Vec<u32> = (0..circuit.pins.len() as u32).filter(|pin| kind(*pin) == Kind::Breadboard && is_used[before.touch[*pin as usize] as usize]).collect();
    let mut seen: Vec<[u32; 2]> = Vec::new();
    for (at, one) in holes.iter().enumerate() {
        for other in &holes[at + 1..] {
            let strips = [before.metal[*one as usize], before.metal[*other as usize]];
            let place = |pin: u32| written.pin_places[pin as usize];
            if strips[0] != strips[1] && !seen.contains(&strips) && circuit.pins[*one as usize].part == circuit.pins[*other as usize].part && is_beside(place(*one), place(*other)) {
                seen.extend([strips, [strips[1], strips[0]]]);
                let joined = circuit.joins.iter().copied().chain([Join { a: *one, b: *other, by: By::Seat }]).collect();
                add(Fault::Bridge(*one, *other), joined);
            }
        }
    }
    all
}

/// What a check gets in one version.
#[derive(Clone, Debug, PartialEq)]
pub struct Answer {
    pub judged: Option<Judged>,
    /// Volts that it never gets more of, where no solve says what it gets: with its supply out a part would still take its amperes,
    /// and no such state has an answer.
    pub most: Option<f64>,
}

/// Nothing for a version that cannot be worked out, such as one in which a regulator feeds itself.
pub type Got = Option<Vec<Answer>>;

fn ask(circuit: &Circuit, found: &Found, asked: Asked, checks: &[Check], seconds: Option<f64>) -> Vec<Answer> {
    let mut study = Study::new(circuit, found, asked);
    let mut known = None;
    let one = |check: &Check| {
        let judged = if check.is_moment() { inrush::measure(circuit, found, asked, *check, seconds) } else { study.measure(*check) };
        let is_open = judged.as_ref().is_some_and(|one| one.sure.is_none());
        let most = study.pair_of(*check).filter(|_| is_open).and_then(|[upper, lower]| {
            let bounds = known.get_or_insert_with(|| bounds(circuit, &found.sets.metal, &found.laws));
            Some((bounds[upper as usize].most? - bounds[lower as usize].least?).next_up())
        });
        Answer { judged, most }
    };
    checks.iter().map(one).collect()
}

impl Version {
    /// What the checks get with this fault.
    pub fn ask(&self, asked: Asked, checks: &[Check], seconds: Option<f64>) -> Got {
        find(&self.circuit).ok().map(|found| ask(&self.circuit, &found, asked, checks, seconds))
    }
}

/// The answers of all versions. The circuit as it is comes first.
pub struct Tried {
    pub got: Vec<Got>,
    /// Solves of the circuit as it is, those with all versions, and as many as it were if nothing were shared.
    pub solves: [u64; 3],
}

pub fn measure(written: &Written, found: &Found, asked: Asked, checks: &[Check], seconds: Option<f64>, versions: &[Version]) -> Tried {
    let shared = RefCell::new(Shared::default());
    let solves = Cell::new(0);
    let watch = |handed: &Handed| {
        solves.set(solves.get() + 1);
        (asked.watch)(handed);
    };
    let asked = Asked { watch: &watch, shared: Some(&shared), ..asked };
    let mut got = vec![Some(ask(&written.model.circuit, found, asked, checks, seconds))];
    let first = solves.get();
    got.extend(versions.iter().map(|version| version.ask(asked, checks, seconds)));
    let spared = shared.borrow().spared;
    Tried { got, solves: [first, solves.get(), solves.get() + spared] }
}
