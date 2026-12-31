//! Works out studies of a board's circuit over time: what runs through a lamp, how long until a capacitor is full, how warm
//! a resistor gets. What is wired to what is in the board's file, and the study says what feeds it.
//!
//! Nothing here decides: when something is at rest and how long to wait for it is in `electric/rules.rs`.

use super::keep::Namer;
use super::{
    Study, StudyCause, StudyCheck, StudyFault, StudyField, StudyFinding, StudyHeld, StudyLoad, StudyMix, StudyOff, StudyOutcome, StudyPart,
    StudyPartField, StudyBody, StudyPlace, StudyUnit, study_against, study_plan_whole, study_refused, study_sure,
};
use crate::analysis::Refusal;
use crate::electric::{Board, Circuit, Element, Is, Trace, Wave, rules};

/// How far off a step may be, as a share. The second run is ten times as strict, and says how far off the first was.
const GOOD: [f64; 2] = [1e-4, 1e-5];
/// How long a switch takes, as a share of one turn. No switch is faster than nothing.
const EDGE: f64 = 1e-3;
/// Nothing is seen of a colour that is finer than a part.
pub(super) const UNCUT: f64 = 1e6;

/// What one mix came to.
struct Ran {
    trace: Trace,
    /// The same run, followed more strictly.
    strict: Trace,
    circuit: Circuit,
    names: Vec<String>,
}

pub(super) fn circuit(study: &Study, circuits: &[String], bodies: &[StudyBody]) -> Result<StudyOutcome, StudyFault> {
    let (wiring, board) = board_of(study, circuits)?;
    let of = match study.of.as_deref().map(last) {
        Some(of) if has(&board, of) => Some(of),
        Some(of) => return Err(StudyFault::one(format!("“{of}” does nothing in the circuit, or is not in it. These do: {}.", listed(board.names.iter())))),
        None => None,
    };
    let mixes: Vec<Option<&StudyMix>> = if study.mixes.is_empty() { vec![None] } else { study.mixes.iter().map(Some).collect() };
    let mut outcome = StudyOutcome {
        study: named(study, wiring),
        findings: vec![],
        longest: UNCUT,
        fields: vec![],
        check: StudyCheck { imbalance: 0.0, residual: 0.0, off: None, steps: 0 },
        found: vec![],
        assumed: vec![],
    };
    for mix in mixes {
        let fed = fed(study, mix, &board)?;
        let changes = fed.circuit.elements.iter().any(|e| matches!(e.is, Is::Volts(wave) | Is::Amps(wave) if !matches!(wave, Wave::Steady(_))));
        let seconds = match study.seconds {
            Some(seconds) => seconds,
            None if changes => return Err(StudyFault::one("Something here is switched or swings, so it never comes to rest. Say in “seconds” how long to follow it.")),
            None => slowest(&fed.circuit),
        };
        let run = |good: f64| fed.circuit.run(seconds, good).map_err(|refusal| not_run(&refusal));
        let ran = Ran { trace: run(GOOD[0])?, strict: run(GOOD[1])?, circuit: fed.circuit, names: fed.names };
        outcome.check.steps += (ran.trace.seconds.len() + ran.strict.seconds.len()) as u32;
        outcome.check.imbalance = outcome.check.imbalance.max(ran.strict.unpaid);
        let mix = mix.map(|mix| mix.name.clone());
        for (name, unit, value) in ran.rows(of, changes) {
            let (rough, value) = (value(&ran.trace), value(&ran.strict));
            // What never happens has no number.
            let Some(value) = value else { continue };
            let off = StudyOff { solver: rough.map(|rough| rules::changed(rough, value) + if changes { rules::MISSED } else { 0.0 }), grid: Some(0.0) };
            let one = |limit| StudyFinding { name: name.into(), mix: mix.clone(), value, unit, off, range: None, sure: study_sure(value, off.whole()), at: None, limit };
            let limits: Vec<_> = study.expect.iter().filter(|limit| limit.what == name).collect();
            if limits.is_empty() {
                outcome.findings.push(one(None));
            }
            outcome.findings.extend(limits.into_iter().map(|limit| one(Some(study_against(value, off.whole(), limit)))));
        }
        if let Some(limit) = study.expect.iter().find(|limit| limit.what == "settles_after" && !outcome.findings.iter().any(|f| f.name == limit.what && f.mix == mix)) {
            return Err(StudyFault::one(format!("Within {} s it does not come to rest, so “{}” has no answer. Follow it for longer.", seconds, limit.what)));
        }
        outcome.fields.push(StudyField { name: "loss".into(), mix, unit: StudyUnit::Watt, top: None, frames: 1, parts: ran.warm(bodies, changes), inside: None });
        for sentence in fed.assumed {
            if !outcome.assumed.contains(&sentence) {
                outcome.assumed.push(sentence);
            }
        }
    }
    outcome.assumed.push("Every component has just the value that the board says, and stays as cool as it is. In a shop they differ by 1 to 20%.".into());
    if board.circuit.elements.iter().any(|e| matches!(e.is, Is::Capacitor(..))) {
        outcome.assumed.push("Capacitors are empty when it begins.".into());
    }
    Ok(outcome)
}

/// Whether a board of the model has the component that the study is about.
pub(super) fn is_on_board(study: &Study, circuits: &[String]) -> bool {
    board_of(study, circuits).is_ok_and(|(_, board)| study.of.as_deref().is_none_or(|of| has(&board, last(of))))
}

fn has(board: &Board, component: &str) -> bool {
    board.names.iter().any(|name| name == component)
}

/// The last part of a path such as `/Lantern/Board/LED1`.
fn last(name: &str) -> &str {
    name.rsplit('/').next().unwrap_or(name)
}

fn listed<'a>(names: impl Iterator<Item = &'a String>) -> String {
    let mut all: Vec<&str> = names.map(String::as_str).collect();
    all.sort_unstable();
    all.join(", ")
}

fn named(study: &Study, wiring: &str) -> u64 {
    let shape = Namer::new("board").text(wiring).done();
    let part = StudyPart { shape, grid: 0.0, stuff: vec![], places: vec![], judged_by: vec![], scripts: [0; 16], rest: Namer::new("circuit").done() };
    study_plan_whole(study, &part).name()
}

/// The board that the study is about: the only one, or the one that has all that it names.
fn board_of<'a>(study: &Study, circuits: &'a [String]) -> Result<(&'a String, Board), StudyFault> {
    let read = circuits.iter().map(|circuit| Some((circuit, Board::read(circuit)?))).collect::<Option<Vec<_>>>();
    let mut read = read.ok_or_else(|| StudyFault::one("The circuit of the board cannot be read."))?;
    if read.is_empty() {
        return Err(StudyFault::one("The model has no circuit board. A study of a circuit needs one from tscircuit, such as board.circuit.json."));
    }
    if read.len() == 1 {
        return read.pop().ok_or_else(|| study_refused(&Refusal::Empty));
    }
    let has_all = |board: &Board| {
        let places = study.held.iter().map(|held| &held.on).chain(study.loads.iter().map(|load| &load.on));
        let mut pins = places.filter_map(|on| if let StudyPlace::Named { name } = on { Some(last(name)) } else { None });
        pins.all(|pin| board.pins.contains_key(pin)) && study.of.as_deref().is_none_or(|of| has(board, last(of)))
    };
    let mut fits: Vec<_> = read.into_iter().filter(|(_, board)| has_all(board)).collect();
    match (fits.pop(), fits.is_empty()) {
        (Some(only), true) => Ok(only),
        (Some(_), false) => Err(StudyFault::one("Several boards of the model have everything that the study names. Give the components of each names of their own.")),
        (None, _) => Err(StudyFault::one("No board of the model has everything that the study names.")),
    }
}

/// A place of the study as a pin of the board.
fn pin_of(board: &Board, on: &StudyPlace) -> Result<(String, usize), StudyFault> {
    let StudyPlace::Named { name } = on else {
        return Err(StudyFault::one("In a circuit, “on” is a pin such as R1.1, or a net such as GND."));
    };
    let name = last(name);
    let at = board.pins.get(name).copied();
    let at = at.ok_or_else(|| StudyFault::one(format!("The board has no pin “{name}”. It has: {}.", listed(board.pins.keys().filter(|pin| !pin.contains(".pin"))))))?;
    Ok((name.to_owned(), at))
}

/// The board with what feeds it in one mix.
fn fed(study: &Study, mix: Option<&StudyMix>, board: &Board) -> Result<Board, StudyFault> {
    // Point, wave, and the name for each voltage. Two on one wire would be a short circuit.
    let mut volts: Vec<(usize, String)> = vec![];
    let mut fed = board.clone();
    let mut put = |fed: &mut Board, on: &StudyPlace, wave: Wave| {
        let (pin, at) = pin_of(board, on)?;
        if let Some((_, other)) = volts.iter().find(|(point, _)| *point == at) {
            return Err(StudyFault::one(format!("{other} and {pin} are on one wire, so only one of them can be given a voltage.")));
        }
        fed.circuit.elements.push(Element { is: Is::Volts(wave), ends: [at, 0] });
        fed.names.push(pin.clone());
        volts.push((at, pin));
        Ok(())
    };
    for StudyHeld { on, amount, .. } in &study.held {
        put(&mut fed, on, Wave::Steady(amount.first().copied().unwrap_or(0.0)))?;
    }
    let mut currents = 0;
    for load in &study.loads {
        let times = mix.map_or(1.0, |mix| mix.of.iter().find(|portion| portion.load == load.name).map_or(0.0, |portion| portion.times));
        if times == 0.0 {
            continue;
        }
        let StudyLoad { what, on, amount, .. } = load;
        match (what, &amount[..]) {
            (StudyCause::Amperes, [amperes]) => {
                let (pin, at) = pin_of(board, on)?;
                fed.circuit.elements.push(Element { is: Is::Amps(Wave::Steady(times * amperes)), ends: [0, at] });
                fed.names.push(pin);
                currents += 1;
            }
            (StudyCause::Pulses, [high, hertz, share]) => {
                let every = 1.0 / hertz;
                put(&mut fed, on, Wave::Pulse { low: 0.0, high: times * high, after: 0.0, on: share * every, edge: EDGE * every, every })?;
            }
            (StudyCause::Alternates, [height, hertz]) => put(&mut fed, on, Wave::Sine { middle: 0.0, height: times * height, hertz: *hertz })?,
            _ => {}
        }
    }
    if volts.len() + currents < 2 || volts.is_empty() {
        return Err(StudyFault::one("Current needs a way in and a way out. Give a voltage to the pin that is fed, and 0 V to the one where the current leaves."));
    }
    let fed = fed.without_loose();
    if fed.circuit.elements.iter().all(|e| matches!(e.is, Is::Volts(_) | Is::Amps(_))) {
        return Err(StudyFault::one("Nothing of the board lies between the pins that are fed, as far as the board says."));
    }
    Ok(fed)
}

fn slowest(circuit: &Circuit) -> f64 {
    let sum = |of: fn(Is) -> f64| circuit.elements.iter().map(|e| of(e.is)).sum::<f64>();
    let least = circuit.elements.iter().filter_map(|e| if let Is::Resistor(ohms) = e.is { Some(ohms) } else { None }).fold(f64::INFINITY, f64::min);
    let ohms = sum(|is| if let Is::Resistor(ohms) = is { ohms } else { 0.0 });
    let farads = sum(|is| if let Is::Capacitor(farads, _) = is { farads } else { 0.0 });
    let henries = sum(|is| if let Is::Coil(henries, _) = is { henries } else { 0.0 });
    rules::waits(ohms * farads + henries / least)
}

fn not_run(refusal: &Refusal) -> StudyFault {
    match refusal {
        Refusal::Unusable(what) => StudyFault::one(format!("The circuit cannot be followed: there is something wrong with {what}. Look for a pin that is fed without anything in between, or for a component of no size.")),
        other => study_refused(other),
    }
}

type Row = (&'static str, StudyUnit, Box<dyn Fn(&Trace) -> Option<f64>>);

impl Ran {
    fn is_source(&self, element: usize) -> bool {
        matches!(self.circuit.elements[element].is, Is::Volts(_) | Is::Amps(_))
    }

    /// The watts that turn to heat in an element: at the end, or on average when it never comes to rest.
    fn heat(is: Is, ends: [usize; 2], element: usize, changes: bool) -> impl Fn(&Trace) -> f64 {
        move |trace| {
            if matches!(is, Is::Capacitor(..) | Is::Coil(..) | Is::Volts(_) | Is::Amps(_)) {
                return 0.0;
            }
            let (Some(long), Some(volts), Some(amps)) = (trace.seconds.last(), trace.volts.last(), trace.amps.last()) else { return 0.0 };
            if changes { trace.taken[element] / long } else { (volts[ends[0]] - volts[ends[1]]) * amps[element] }
        }
    }

    /// What is known of `of`, or of the whole board: the current that it is fed with, and the heat of all of it.
    fn rows(&self, of: Option<&str>, changes: bool) -> Vec<Row> {
        let elements: Vec<(usize, Element)> = self.circuit.elements.iter().copied().enumerate().collect();
        let mut rows: Vec<Row> = vec![];
        let one = of.and_then(|of| elements.iter().find(|(i, _)| !self.is_source(*i) && self.names[*i] == of).copied());
        if of.is_some() && one.is_none() {
            // Nothing reaches it.
            let nothing = || Box::new(|_: &Trace| Some(0.0));
            return vec![("current", StudyUnit::Ampere, nothing()), ("voltage", StudyUnit::Volt, nothing()), ("loss", StudyUnit::Watt, nothing())];
        }
        if let Some((i, Element { is, ends })) = one {
            let over = move |volts: &Vec<f64>| volts[ends[0]] - volts[ends[1]];
            let most = |all: &mut dyn Iterator<Item = f64>| Some(all.map(f64::abs).fold(0.0, f64::max));
            rows.push(("current", StudyUnit::Ampere, Box::new(move |t| most(&mut t.amps.iter().map(|amps| amps[i])))));
            rows.push(("voltage", StudyUnit::Volt, Box::new(move |t| most(&mut t.volts.iter().map(over)))));
            let heat = Self::heat(is, ends, i, changes);
            rows.push(("loss", StudyUnit::Watt, Box::new(move |t| Some(heat(t)))));
            if !changes {
                rows.push(("settles_after", StudyUnit::Second, Box::new(move |t| settled(t, &[t.volts.iter().map(over).collect()]))));
            }
            return rows;
        }
        // What leaves the sources of voltage on their first end, and what a source of current drives in, goes into the board.
        let feeds: Vec<(usize, f64)> = elements.iter().filter(|(i, _)| self.is_source(*i)).map(|(i, e)| (*i, if matches!(e.is, Is::Volts(_)) { -1.0 } else { 1.0 })).collect();
        rows.push((
            "current",
            StudyUnit::Ampere,
            Box::new(move |t| Some(t.amps.iter().map(|amps| feeds.iter().map(|(i, way)| (way * amps[*i]).max(0.0)).sum::<f64>()).fold(0.0, f64::max))),
        ));
        let heats: Vec<_> = elements.iter().map(|(i, e)| Self::heat(e.is, e.ends, *i, changes)).collect();
        rows.push(("loss", StudyUnit::Watt, Box::new(move |t| Some(heats.iter().map(|heat| heat(t)).sum()))));
        if !changes {
            rows.push((
                "settles_after",
                StudyUnit::Second,
                Box::new(|t| settled(t, &(0..t.volts.first().map_or(0, Vec::len)).map(|point| t.volts.iter().map(|volts| volts[point]).collect()).collect::<Vec<_>>())),
            ));
        }
        rows
    }

    /// The heat of each component on the parts that are drawn of it.
    fn warm(&self, bodies: &[StudyBody], changes: bool) -> Vec<StudyPartField> {
        let watts = |name: &str| {
            let at = (0..self.names.len()).find(|i| !self.is_source(*i) && self.names[*i] == name)?;
            let Element { is, ends } = self.circuit.elements[at];
            Some(Self::heat(is, ends, at, changes)(&self.strict))
        };
        bodies
            .iter()
            .map(|body| {
                let on_surface = body.name.as_deref().and_then(|name| watts(last(name))).map_or(vec![], |watts| (watts as f32).to_le_bytes().repeat(body.points()));
                StudyPartField { on_surface, moves: None }
            })
            .collect()
    }
}

/// The moment from which each of these stays within 2% of where it ends. `None` when that is only at the very end, so that
/// nobody knows whether it would stay.
fn settled(trace: &Trace, all: &[Vec<f64>]) -> Option<f64> {
    let long = *trace.seconds.last()?;
    let mut latest = 0.0f64;
    for values in all {
        let end = *values.last()?;
        let near = rules::RESTS * values.iter().map(|v| (v - end).abs()).fold(0.0, f64::max);
        let from = rules::rests_from(values.len(), |at| (values[at] - end).abs() <= near);
        if from == 0 {
            continue;
        }
        // Between the last moment outside and the first inside, where the line between them comes in.
        let (out, inside) = ((values[from - 1] - end).abs(), (values[from] - end).abs());
        let share = if out > inside { (out - near) / (out - inside) } else { 1.0 };
        let [a, b] = [trace.seconds[from - 1], trace.seconds[from]];
        latest = latest.max(a + share * (b - a));
    }
    rules::has_come_to_rest(latest, long).then_some(latest)
}
