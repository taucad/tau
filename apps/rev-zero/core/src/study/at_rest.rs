//! Works out studies of a circuit that an assembly wires together, at rest and in every state that it declares: what a source
//! gives, and what a part or a pin gets.
//!
//! Nothing here decides: `electronics/study.rs` works it out and `protocol/circuit_study.rs` says what may be said of it. This finds
//! what the study names in the circuit and hands on the numbers.

use std::collections::BTreeSet;
use std::sync::Arc;

use super::keep::Namer;
use super::stand::question_name;
use super::{Study, StudyAgainst, StudyBound, StudyCheck, StudyFault, StudyFinding, StudyLimit, StudyOff, StudyOutcome, StudyRange, StudyStates, StudyUnit, study_measure_unit};
use crate::electronics::open::{Opened, opened};
use crate::electronics::circuit::Stands;
use crate::electronics::faults::{self, Fault};
use crate::electronics::study::{Asked, Check, Judged, amount, assumed, found as told, reason};
use crate::electronics::wiring_rules::Names;
use crate::electronics::names;
use crate::electronics::{Written, inrush, part_name, pin_name, rest_key, rules_key};
use crate::protocol::faults::{Stood, is_worse, over_all, without_number};
use crate::protocol::{LimitSide, StudyMet, TestAgainst, judged};
use crate::verify::on_assumed;

/// Raise it when an answer is worked out in another way.
const CODE: &str = "circuit at rest 1";
/// Names that a refusal lists.
const NAMES: usize = 40;

/// The circuit that has all that the study names, and what each of its limits asks.
fn asked(study: &Study, circuits: &[String]) -> Result<(Arc<Opened>, Vec<Check>), StudyFault> {
    let mut fault = StudyFault::one("The model has no circuit that an assembly wires together. A board of a script is followed over time, so leave out “states”.");
    let mut fits = Vec::new();
    for text in circuits {
        let one = opened(text);
        match one.as_ref() {
            Err(why) => fault = StudyFault::one(why),
            Ok((written, _)) => match study.expect.iter().map(|limit| check_of(study, limit, written)).collect::<Result<Vec<_>, _>>() {
                Ok(checks) => fits.push((one.clone(), checks)),
                Err(more) => fault = more,
            },
        }
    }
    match (fits.pop(), fits.is_empty()) {
        (Some(only), true) => Ok(only),
        (Some(_), false) => Err(StudyFault::one("Several circuits of the model have everything that the study names. Write whole paths, such as /Bench/Servo.")),
        (None, _) => Err(fault),
    }
}

/// What a limit asks: the current is that of a source or a regulator, and the volts are over a part, or from a pin to the return of
/// its part.
fn check_of(study: &Study, limit: &StudyLimit, written: &Written) -> Result<Check, StudyFault> {
    let on = limit.on.as_deref().or(study.of.as_deref()).unwrap_or_default();
    let circuit = &written.model.circuit;
    let part = the_one(on, &written.model.part_paths)?;
    let is_sag = limit.what == "sags_to";
    if limit.what == "inrush" {
        let feeds = |at: &u32| circuit.parts[*at as usize].source.is_some();
        return part.filter(feeds).map(Check::Inrush).ok_or_else(|| {
            let all = (0..circuit.parts.len() as u32).filter(feeds).map(|at| written.model.part_paths[at as usize].as_str());
            StudyFault::one(format!("A limit of inrush is on a source, and “{on}” is none. There are: {}.", all.collect::<Vec<_>>().join(", ")))
        });
    }
    if limit.what == "current" {
        let gives = |at: &u32| circuit.parts[*at as usize].source.is_some() || circuit.parts[*at as usize].regulator.is_some();
        return part.filter(gives).map(Check::Gives).ok_or_else(|| {
            let all = (0..circuit.parts.len() as u32).filter(gives).map(|at| written.model.part_paths[at as usize].as_str());
            StudyFault::one(format!("A limit of current is on a source or a regulator, and “{on}” is none. There are: {}.", all.collect::<Vec<_>>().join(", ")))
        });
    }
    if limit.what == "warmth" {
        let says = |at: &u32| circuit.parts[*at as usize].thermal_resistance.is_some();
        return part.filter(says).map(Check::Warmth).ok_or_else(|| {
            let all: Vec<_> = (0..circuit.parts.len() as u32).filter(says).map(|at| written.model.part_paths[at as usize].as_str()).collect();
            let there = if all.is_empty() { "None does".to_owned() } else { format!("These do: {}", all.join(", ")) };
            StudyFault::one(format!("How warm “{on}” gets is known only of a part whose file says how many degrees a watt makes it warmer ({}). {there}.", names::THERMAL_RESISTANCE))
        });
    }
    if let Some(at) = part {
        return Ok(if is_sag { Check::Sags(at) } else { Check::Rated(at) });
    }
    match the_one(on, &written.pin_paths)? {
        Some(at) => Ok(if is_sag { Check::SagsAt(at) } else { Check::Works(at) }),
        None => {
            let real = written.model.part_paths.iter().take(NAMES).cloned().collect::<Vec<_>>();
            Err(StudyFault::one(format!("The circuit has no part and no pin “{on}”. Its parts are: {}.", real.join(", "))))
        }
    }
}

/// The place of what goes by this name: a whole path, or its end.
fn the_one(name: &str, paths: &[String]) -> Result<Option<u32>, StudyFault> {
    if let Some(at) = paths.iter().position(|path| path == name) {
        return Ok(Some(at as u32));
    }
    let is_it = |path: &str| path.strip_suffix(name).is_some_and(|before| before.ends_with('/'));
    let mut all = (0..).zip(paths).filter(|(_, path)| is_it(path)).map(|(at, _)| at);
    match (all.next(), all.next()) {
        (Some(_), Some(_)) => Err(StudyFault::one(format!("Several things of the circuit are called “{name}”. Write its whole path."))),
        (one, _) => Ok(one),
    }
}

fn name(study: &Study, (written, found): &(Written, crate::electronics::Found), checks: &[Check]) -> Vec<u8> {
    let is_assumed = assumed(written);
    let at_rest = crate::electronics::study::Study::new(&written.model.circuit, found, Asked { is_assumed: &is_assumed, ..Asked::default() });
    let key = rest_key(&written.model, &written.path, found, &at_rest.reads_of(checks));
    let mut name = Namer::new(CODE).bytes(&question_name(study)).bytes(&key.0);
    // A moment reads the whole circuit: what hangs beside what, and each capacitor.
    if study.states == Some(StudyStates::SingleFaults) || checks.iter().any(Check::is_moment) {
        name = name.bytes(&rules_key(&written.model, &written.path).map_or([0; 16], |key| key.0));
    }
    if study.states == Some(StudyStates::SingleFaults) {
        // What is out or joined is called by its name in the answer, and does what touches then.
        for version in faults::versions(written) {
            let touch: Vec<u8> = version.touch.iter().flat_map(|set| set.to_le_bytes()).collect();
            name = name.text(&called(version.fault, written)).bytes(&touch);
        }
    }
    name.done().to_vec()
}

/// Stands for everything that the study reads of these circuits. `None` when none of them has what it names.
pub(super) fn name_of(study: &Study, circuits: &[String]) -> Option<Vec<u8>> {
    let (opened, checks) = asked(study, circuits).ok()?;
    opened.as_ref().as_ref().ok().map(|circuit| name(study, circuit, &checks))
}

pub(super) fn answer(study: &Study, circuits: &[String], read: Option<&[u8]>) -> Result<StudyOutcome, StudyFault> {
    let (opened, checks) = asked(study, circuits)?;
    let circuit = opened.as_ref().as_ref().map_err(StudyFault::one)?;
    let named = name(study, circuit, &checks);
    if read.is_some_and(|read| read != named) {
        return Err(StudyFault::one("The model or the study is another one than the check was made for."));
    }
    let (written, found) = circuit;
    let (model, root) = (&written.model, written.path.as_str());
    let names = Names { pin: &|pin| pin_name(model, root, pin), part: &|part| part_name(model, root, part).to_owned() };
    let is_assumed = assumed(written);
    let asked = Asked { is_assumed: &is_assumed, ..Asked::default() };
    let mut at_rest = crate::electronics::study::Study::new(&model.circuit, found, asked);
    let reads = at_rest.reads_of(&checks);
    let mut outcome = StudyOutcome {
        study: named.iter().take(8).fold(0, |all, byte| all << 8 | u64::from(*byte)),
        findings: vec![],
        longest: super::circuit::UNCUT,
        fields: vec![],
        // Every answer was put back into its equations over fractions, and nothing is left.
        check: StudyCheck { imbalance: 0.0, residual: 0.0, off: None, steps: 0 },
        found: vec![],
        assumed: vec![],
    };
    if study.states == Some(StudyStates::SingleFaults) {
        each_fault(study, circuit, asked, &checks, &names, &mut outcome);
        return Ok(outcome);
    }
    let mut said: BTreeSet<String> = BTreeSet::new();
    let mut most = 0;
    for (limit, check) in study.expect.iter().zip(&checks) {
        let got = if check.is_moment() { inrush::measure(&model.circuit, found, asked, *check, study.seconds) } else { at_rest.measure(*check) };
        let Some(one) = got else {
            outcome.found.push(format!("Nothing is joined to {}.", limit.on.as_deref().or(study.of.as_deref()).unwrap_or_default()));
            continue;
        };
        let words = told(&one, &names);
        if said.insert(words.clone()) {
            outcome.found.push(words);
        }
        most = most.max(one.beside.assumed);
        outcome.findings.extend(held_against(limit, &one).map(|(_, finding)| finding));
    }
    if !at_rest.kept_to(&reads) {
        return Err(StudyFault::one("The study worked out more than its name says."));
    }
    outcome.assumed = on_assumed(most);
    Ok(outcome)
}

/// What one limit says of what it is about: how it stands, and the number with the two that it surely lies between.
fn held_against(limit: &StudyLimit, one: &Judged) -> Option<(StudyMet, StudyFinding)> {
    let (sure, got) = (one.sure?, one.got?);
    let (at, side) = if limit.bound == StudyBound::Above { (0, LimitSide::Above) } else { (1, LimitSide::Below) };
    let [lowest, highest] = sure[at];
    let met = judged(&[Some(TestAgainst { reach: Some((lowest, highest)), side, limit: limit.value })]);
    let finding = StudyFinding {
        name: limit.what.clone(),
        mix: limit.place(),
        value: got[at],
        unit: study_measure_unit(limit.what.clone()).unwrap_or(StudyUnit::Volt),
        // Where what surely occurs reaches what no state is beyond, the end of the range is known exactly.
        off: StudyOff { solver: Some(0.0), grid: (highest - lowest <= 1e-9 * got[at].abs()).then_some(0.0) },
        range: None,
        sure: Some(StudyRange { lowest, highest }),
        at: None,
        limit: Some(StudyAgainst { bound: limit.bound, value: limit.value, met }),
    };
    Some((met, finding))
}

// ---- One thing wrong at a time

/// How many of the worst faults are named.
const WORST: usize = 3;

/// What was done to the circuit, for a person.
fn called(fault: Fault, written: &Written) -> String {
    let (model, root) = (&written.model, written.path.as_str());
    match fault {
        Fault::Wire(at) => format!("without {}", part_name(model, root, at)),
        Fault::Seat(pin) => format!("with {} out of its hole", pin_name(model, root, pin)),
        Fault::Bridge(one, other) => format!("with {} and {} joined", pin_name(model, root, one), pin_name(model, root, other)),
    }
}

/// Says for each limit in how many of the faults it breaks and which are the worst. Its number is that of the worst version.
fn each_fault(study: &Study, (written, found): &(Written, crate::electronics::Found), asked: Asked, checks: &[Check], names: &Names, outcome: &mut StudyOutcome) {
    let versions = faults::versions(written);
    let tried = faults::measure(written, found, asked, checks, study.seconds, &versions);
    let mut most = 0;
    for (place, limit) in study.expect.iter().enumerate() {
        let side = if limit.bound == StudyBound::Above { LimitSide::Above } else { LimitSide::Below };
        // The circuit as it is stands first, and the version of each fault behind it.
        let stood: Vec<(Stood, Option<StudyFinding>, Option<&Judged>)> = tried
            .got
            .iter()
            .map(|got| {
                let answer = got.as_ref().map(|all| &all[place]);
                let one = answer.and_then(|answer| answer.judged.as_ref());
                most = most.max(one.map_or(0, |one| one.beside.assumed));
                match one.and_then(|one| held_against(limit, one)) {
                    Some((met, finding)) => (Stood { met, got: Some(finding.value) }, Some(finding), one),
                    // No solve says what it gets, and it is too little whatever it is.
                    None if side == LimitSide::Above && answer.and_then(|answer| answer.most).is_some_and(|most| most < limit.value) => {
                        (Stood { met: StudyMet::No, got: answer.and_then(|answer| answer.most).map(|most| most.max(0.0)) }, None, None)
                    }
                    None => {
                        let is_loose = got.is_some() && one.is_none_or(|one| one.stands == Stands::Failed && one.got.is_none());
                        (Stood { met: without_number(is_loose, side), got: None }, None, one)
                    }
                }
            })
            .collect();
        let count = |met: StudyMet| stood[1..].iter().filter(|(one, ..)| one.met == met).count();
        let (breaks, unclear) = (count(StudyMet::No), count(StudyMet::TooClose));
        let of = versions.len();
        let unit = study_measure_unit(limit.what.clone()).unwrap_or(StudyUnit::Volt).sign();
        let on = limit.on.as_deref().or(study.of.as_deref()).unwrap_or_default();
        let word = if limit.bound == StudyBound::Above { "above" } else { "below" };
        let mut words = format!("“{}” of {on} {word} {} breaks in {breaks} of {of} single faults", limit.what, amount(limit.value, unit));
        if unclear > 0 {
            words.push_str(&format!(" and is not clear in {unclear}"));
        }
        words.push_str(match stood[0].0.met {
            StudyMet::Yes => ".",
            StudyMet::No => ". It breaks without any fault, too.",
            StudyMet::TooClose => ". Without any fault it is not clear, either.",
        });
        let mut order: Vec<usize> = (1..stood.len()).filter(|at| stood[*at].0.met == if breaks > 0 { StudyMet::No } else { StudyMet::TooClose }).collect();
        order.sort_by(|one, other| {
            let (one, other) = (stood[*one].0, stood[*other].0);
            if is_worse(one, other, side) { std::cmp::Ordering::Less } else if is_worse(other, one, side) { std::cmp::Ordering::Greater } else { std::cmp::Ordering::Equal }
        });
        for at in order.iter().take(WORST) {
            let what = called(versions[*at - 1].fault, written);
            let gets = match (stood[*at].0.got, stood[*at].2) {
                (Some(got), None) => format!("it is no more than {}", amount(got, unit)),
                (Some(got), Some(_)) => format!("it is {}", amount(got, unit)),
                (None, None) if tried.got[*at].is_none() => "a regulator feeds itself".to_owned(),
                (None, None) => "nothing is joined to it".to_owned(),
                (None, Some(one)) => one.why.first().map_or(String::new(), |why| reason(*why, names)).trim_end_matches('.').to_owned(),
            };
            words.push_str(&format!(" {}: {gets}.", begin(&what)));
        }
        outcome.found.push(words);
        // The worst of all, the circuit as it is among them, is the number of this limit.
        let worst = (0..stood.len()).fold(0, |worst, at| if is_worse(stood[at].0, stood[worst].0, side) { at } else { worst });
        let met = over_all(&stood.iter().map(|(one, ..)| *one).collect::<Vec<_>>());
        let nothing = StudyFinding {
            name: limit.what.clone(),
            mix: limit.place(),
            value: 0.0,
            unit: study_measure_unit(limit.what.clone()).unwrap_or(StudyUnit::Volt),
            off: StudyOff { solver: Some(0.0), grid: Some(0.0) },
            range: None,
            sure: (met == StudyMet::No).then_some(StudyRange { lowest: 0.0, highest: 0.0 }),
            at: None,
            limit: None,
        };
        let finding = stood[worst].1.clone().unwrap_or(nothing);
        outcome.findings.push(StudyFinding { limit: Some(StudyAgainst { bound: limit.bound, value: limit.value, met }), ..finding });
    }
    let [first, all, alone] = tried.solves;
    outcome.found.push(format!(
        "{} single faults were tried: each wire or pin out, and each two neighbouring holes joined, where that changes what touches. Only what a fault touches was solved again: {} solves beside the {first} of the circuit as it is, and not {}.",
        versions.len(),
        all - first,
        alone - first,
    ));
    outcome.assumed = on_assumed(most);
}

fn begin(name: &str) -> String {
    let mut letters = name.chars();
    letters.next().map_or(String::new(), |one| one.to_uppercase().chain(letters).collect())
}
