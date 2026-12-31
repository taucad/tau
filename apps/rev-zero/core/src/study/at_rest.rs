//! Works out studies of a circuit that an assembly wires together, at rest and in every state that it declares: what a source
//! gives, and what a part or a pin gets.
//!
//! Nothing here decides: `electronics/study.rs` works it out and `protocol/circuit_study.rs` says what may be said of it. This finds
//! what the study names in the circuit and hands on the numbers.

use std::collections::BTreeSet;
use std::sync::Arc;

use super::keep::Namer;
use super::stand::question_name;
use super::{Study, StudyAgainst, StudyBound, StudyCheck, StudyFault, StudyFinding, StudyLimit, StudyOff, StudyOutcome, StudyRange, StudyUnit};
use crate::electronics::open::{Opened, opened};
use crate::electronics::study::{Asked, Check, assumed, found as told};
use crate::electronics::wiring_rules::Names;
use crate::electronics::{Written, part_name, pin_name, rest_key};
use crate::protocol::{LimitSide, TestAgainst, judged};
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
    if limit.what == "current" {
        let gives = |at: &u32| circuit.parts[*at as usize].source.is_some() || circuit.parts[*at as usize].regulator.is_some();
        return part.filter(gives).map(Check::Gives).ok_or_else(|| {
            let all = (0..circuit.parts.len() as u32).filter(gives).map(|at| written.model.part_paths[at as usize].as_str());
            StudyFault::one(format!("A limit of current is on a source or a regulator, and “{on}” is none. There are: {}.", all.collect::<Vec<_>>().join(", ")))
        });
    }
    if let Some(at) = part {
        return Ok(Check::Rated(at));
    }
    match the_one(on, &written.pin_paths)? {
        Some(at) => Ok(Check::Works(at)),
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
    Namer::new(CODE).bytes(&question_name(study)).bytes(&key.0).done().to_vec()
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
    let mut at_rest = crate::electronics::study::Study::new(&model.circuit, found, Asked { is_assumed: &is_assumed, ..Asked::default() });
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
    let mut said: BTreeSet<String> = BTreeSet::new();
    let mut most = 0;
    for (limit, check) in study.expect.iter().zip(&checks) {
        let Some(one) = at_rest.measure(*check) else {
            outcome.found.push(format!("Nothing is joined to {}.", limit.on.as_deref().or(study.of.as_deref()).unwrap_or_default()));
            continue;
        };
        let words = told(&one, &names);
        if said.insert(words.clone()) {
            outcome.found.push(words);
        }
        most = most.max(one.beside.assumed);
        let (Some(sure), Some(got)) = (one.sure, one.got) else { continue };
        let (at, side) = if limit.bound == StudyBound::Above { (0, LimitSide::Above) } else { (1, LimitSide::Below) };
        let [lowest, highest] = sure[at];
        let met = judged(&[Some(TestAgainst { reach: Some((lowest, highest)), side, limit: limit.value })]);
        outcome.findings.push(StudyFinding {
            name: limit.what.clone(),
            mix: limit.place(),
            value: got[at],
            unit: if limit.what == "current" { StudyUnit::Ampere } else { StudyUnit::Volt },
            // Where what surely occurs reaches what no state is beyond, the end of the range is known exactly.
            off: StudyOff { solver: Some(0.0), grid: (highest - lowest <= 1e-9 * got[at].abs()).then_some(0.0) },
            range: None,
            sure: Some(StudyRange { lowest, highest }),
            at: None,
            limit: Some(StudyAgainst { bound: limit.bound, value: limit.value, met }),
        });
    }
    if !at_rest.kept_to(&reads) {
        return Err(StudyFault::one("The study worked out more than its name says."));
    }
    outcome.assumed = on_assumed(most);
    Ok(outcome)
}
