//! Circuits worked out at rest, held against what is known of them.
//!
//! `cargo run --release --example circuits` works out a divider, a bridge and a diode with a resistor and fails unless each end
//! of each range is its formula to the last place, over fractions. It works out circuits that must pass, fail or stay "not
//! clear", and what a circuit does in the moment that it gets its power or that a load begins, which has to hold what the same circuit does
//! when it is followed over time. Last comes the worked example of the library: a servo on a Pico that a USB port feeds. Each part that is given to the solver
//! is held against the list of `laws`, and the volts of each metal against `bounds`. It fails when a line differs from
//! `circuits.txt`; `-- --write` writes that anew.

use std::cell::{Cell, RefCell};
use std::fmt::Write as _;
use std::fs;
use std::process::ExitCode;

use dashu_ratio::RBig;
use rev_zero_core::electronics::circuit::*;
use rev_zero_core::electric;
use rev_zero_core::electronics::study::{Asked, Check, End, Handed, Judged, Of, Study, Why, assumed, found as told, said};
use rev_zero_core::electronics::wiring::held_metals;
use rev_zero_core::electronics::wiring_rules::{Names, bounds};
use rev_zero_core::electronics::{Found, Written, find, inrush, part_name, pin_name};
use rev_zero_core::laws::{Curve, Prim, Shape, Signal};

#[path = "electronics_library/read.rs"]
mod example;
use example::{Done, read};

const KEPT: &str = "examples/circuits.txt";

// ---- Making a circuit

fn exact(number: f64) -> RBig {
    RBig::try_from(number).unwrap_or(RBig::ZERO)
}

fn number(value: f64) -> Number {
    between(value, value)
}

fn between(least: f64, most: f64) -> Number {
    Number { least, value: most, most, is_assumed: false }
}

const PIN: Pin = Pin {
    part: 0,
    number: None,
    gpio: None,
    role: Role::Passive,
    functions: Functions(0),
    domain: None,
    is_logic_supply: false,
    survives: [None; 2],
    works: [None; 2],
    current_most: None,
    reads_high: None,
    reads_low: None,
    gives_high: None,
    gives_low: None,
    out_resistance: None,
    leak: None,
    capacitance: None,
    pull: Pull::None,
    pull_resistance: None,
};

const PART: Part = Part {
    kind: Kind::Resistor,
    inside: None,
    first_pin: 0,
    pins: 0,
    resistance: None,
    capacitance: None,
    inductance: None,
    series_resistance: None,
    is_polarised: false,
    forward: None,
    softness: 1.0,
    is_closed: false,
    position: 0.5,
    contact_resistance: None,
    supply: None,
    back: None,
    draw: None,
    pins_current_most: None,
    thermal_resistance: None,
    seated_in: None,
    wire: None,
    source: None,
    regulator: None,
    actuator: None,
    rating: [None; 6],
};

/// A circuit while it is made, whose pins sit in each other.
struct Made {
    circuit: Circuit,
    parts: Vec<String>,
    pins: Vec<String>,
}

impl Made {
    /// Begins with a source whose minus is the ground. Its pins are 0 and 1.
    fn fed(volts: Number, ohms: Number, current_most: Option<f64>) -> Self {
        let circuit = Circuit { schema: 1, parts: vec![], pins: vec![], joins: vec![], nets: vec![], channels: vec![], ground: Some(1) };
        let mut made = Made { circuit, parts: vec![], pins: vec![] };
        let source = Source { plus: 0, minus: 1, volts, current_most, resistance: ohms, is_present: true };
        let pins = [("plus", Pin { role: Role::PowerOut, ..PIN }), ("minus", Pin { role: Role::Ground, ..PIN })];
        made.add("the source", &pins, |_| Part { kind: Kind::Source, source: Some(source), ..PART });
        made
    }

    fn add(&mut self, name: &str, pins: &[(&str, Pin)], fill: impl FnOnce(u32) -> Part) -> u32 {
        let (at, first) = (self.circuit.parts.len() as u32, self.circuit.pins.len() as u32);
        self.circuit.parts.push(Part { first_pin: first, pins: pins.len() as u32, ..fill(first) });
        self.parts.push(name.to_owned());
        for (pin, what) in pins {
            self.circuit.pins.push(Pin { part: at, ..*what });
            self.pins.push(format!("{name}'s {pin}"));
        }
        first
    }

    fn join(&mut self, a: u32, b: u32) {
        self.circuit.joins.push(Join { a, b, by: By::Seat });
    }

    /// A part of two pins, the first of which is joined to `a` and the second, where it is said, to `b`.
    fn two(&mut self, name: &str, part: Part, a: u32, b: Option<u32>) -> u32 {
        let first = self.add(name, &[("first leg", PIN), ("second leg", PIN)], |_| part);
        self.join(first, a);
        if let Some(b) = b {
            self.join(first + 1, b);
        }
        first
    }

    /// A chip that takes this from `supply`.
    fn chip(&mut self, name: &str, draw: [f64; 2], supply: u32, more: &[(&str, Pin)]) -> u32 {
        let own = [("supply", Pin { role: Role::PowerIn, ..PIN }), ("return", Pin { role: Role::Ground, ..PIN })];
        let pins: Vec<(&str, Pin)> = own.into_iter().chain(more.iter().copied()).collect();
        let first = self.add(name, &pins, |first| Part { kind: Kind::Chip, supply: Some(first), back: Some(first + 1), draw: Some(draw), ..PART });
        self.join(first, supply);
        self.join(first + 1, 1);
        first
    }

    /// Its output is the pin after the one that is given.
    fn regulator(&mut self, way: Way, volts: f64, input_least: f64, input: u32) -> u32 {
        let pins = [("input", Pin { role: Role::PowerIn, ..PIN }), ("output", Pin { role: Role::PowerOut, ..PIN }), ("return", Pin { role: Role::Ground, ..PIN })];
        let first = self.add("the regulator", &pins, |first| {
            let regulator = Regulator {
                input: first,
                output: first + 1,
                back: first + 2,
                way,
                volts: number(volts),
                input_least,
                input_most: Some(12.0),
                dropout: (way == Way::Linear).then_some(1.0),
                efficiency_least: (way == Way::Switching).then_some(0.5),
                own: number(0.005),
                current_most: Some(0.5),
            };
            Part { kind: Kind::Regulator, regulator: Some(regulator), ..PART }
        });
        self.join(first, input);
        self.join(first + 2, 1);
        first
    }
}

fn ohms(least: f64, most: f64) -> Part {
    Part { resistance: Some(between(least, most)), ..PART }
}

fn may_take(part: Part, watts: f64) -> Part {
    Part { rating: [None, None, None, Some(watts), None, None], ..part }
}

// ---- What is given to the solver, held against the list of laws

/// A word at rest as its parts say it, read back from them.
enum Said {
    Ohms(f64),
    Gap(f64),
    Flows(f64),
}

/// Reads the parts of one law back, without the code that made them. Each word is between two coordinates.
fn read_back(handed: &Handed, law: u32) -> Option<Vec<(u32, u32, Said)>> {
    let own = |measure: &rev_zero_core::laws::Measure| -> Option<Vec<(u32, f64)>> {
        measure.0.iter().map(|term| if let Prim::Own(own) = term.of { Some((own, term.times)) } else { None }).collect()
    };
    let slope = |curve: &Curve| curve.as_line().filter(|[_, at_rest]| *at_rest == 0.0).map(|[slope, _]| slope);
    let mut left = handed.parts.iter().zip(handed.of).filter(|(_, of)| **of == Some(law)).map(|(part, _)| part);
    let mut all = Vec::new();
    while let Some(part) = left.next() {
        let [(a, 1.0), (b, -1.0)] = own(part.measures.first()?)?[..] else { return None };
        let said = match &part.shape {
            Shape::Passes(table) if table[..] == [0.0, 1.0, -1.0, 0.0].map(Signal::Steady) => {
                let next = left.next()?;
                let counts = own(part.measures.get(1)?)?;
                let Shape::Responds { by: Signal::Steady(1.0), rest, resist, within: None } = &next.shape else { return None };
                let is_alone = handed.parts.iter().filter(|other| other.measures.iter().any(|one| own(one).as_ref() == Some(&counts))).count() == 2;
                if own(next.measures.first()?)? != counts || counts.len() != 1 || !is_alone || rest.at(1.0) != 0.0 || handed.metals.len() as u32 > counts[0].0 {
                    return None;
                }
                Said::Ohms(slope(resist)?)
            }
            Shape::Sets(set) => match &set[..] {
                [[Signal::Clock(value), Signal::Steady(rate), Signal::Steady(0.0)]] if slope(value) == Some(*rate) => Said::Gap(*rate),
                _ => return None,
            },
            Shape::Gives(given) => match given[..] {
                [Signal::Steady(given)] => Said::Flows(-given),
                _ => return None,
            },
            _ => return None,
        };
        all.push((a, b, said));
    }
    Some(all)
}

fn is_in(number: Number, got: f64) -> bool {
    number.least <= got && got <= number.most
}

/// Whether what was given is what the laws say, no more and no less. The laws are asked anew from the circuit, and the parts are read
/// back without the code that makes them.
fn is_as_listed(circuit: &Circuit, found: &Found, runs: bool, handed: &Handed) -> Result<usize, String> {
    let listed: Vec<Law> = (0..circuit.parts.len() as u32).flat_map(|part| laws(circuit, part)).collect();
    let metal = |pin: u32| found.sets.metal[pin as usize];
    if listed != found.laws || handed.of[0].is_some() || handed.of[1..].contains(&None) || handed.metals[0] != circuit.ground.map(metal) {
        return Err("the parts are not of the list".to_owned());
    }
    let held = held_metals(circuit, &found.sets, &listed);
    let mut given = 0;
    for (at, law) in (0..).zip(&listed) {
        let words = read_back(handed, at).ok_or(format!("law {at} is given in another shape"))?;
        given += usize::from(!words.is_empty());
        let has = |pin: u32| handed.metals.contains(&Some(metal(pin)));
        // A load may have its other end in another piece. There it is given again.
        let is_at = |coordinate: u32, pin: u32| handed.metals[coordinate as usize] == Some(metal(pin)) || (coordinate == 0 && law.sort == Sort::Load && !has(pin));
        let is_inside = |coordinate: u32| handed.metals[coordinate as usize].is_none();
        let is_open = match law.form {
            Form::Drives { .. } => !runs || circuit.channels.iter().all(|channel| channel.pin != law.a || channel.unarmed == Unarmed::Open),
            Form::Switches { .. } => true,
            _ => law.when == When::OverTime,
        };
        let is_right = match (law.form, &words[..]) {
            _ if handed.instead == Some(at) => matches!(words[..], [(a, b, Said::Flows(_))] if is_at(a, law.a) && is_at(b, law.b)),
            (_, []) => {
                // What is left out touches no metal whose volts are asked here, is open, or joins a metal to itself.
                let is_near = [law.a, law.b].into_iter().any(|pin| has(pin) && !held[metal(pin) as usize]);
                is_open || !is_near || metal(law.a) == metal(law.b)
            }
            (Form::Resists(ohms), [(a, b, Said::Ohms(got))]) => is_at(*a, law.a) && is_at(*b, law.b) && is_in(ohms, *got),
            (Form::Drives { ohms, low }, [(a, b, Said::Ohms(got))]) => runs && is_at(*a, law.a) && (is_at(*b, law.b) || is_at(*b, low)) && is_in(ohms, *got),
            (Form::Switches { .. }, [(a, b, Said::Ohms(0.0))]) => is_at(*a, law.a) && is_at(*b, law.b),
            (Form::Passes { volts, .. }, [(a, b, Said::Gap(got))]) => is_at(*a, law.a) && is_at(*b, law.b) && (0.0..=volts.most).contains(got),
            (Form::Holds(volts) | Form::Feeds { volts, .. }, [(a, b, Said::Gap(got))]) => is_at(*a, law.a) && is_at(*b, law.b) && is_in(volts, *got),
            (Form::Feeds { volts, ohms }, [(inner, b, Said::Gap(got)), (a, other, Said::Ohms(behind))]) => {
                inner == other && is_inside(*inner) && is_at(*a, law.a) && is_at(*b, law.b) && is_in(volts, *got) && is_in(ohms, *behind)
            }
            (Form::Takes([least, most]), [(a, b, Said::Flows(got))]) => is_at(*a, law.a) && is_at(*b, law.b) && least.min(0.0) <= *got && *got <= most.max(0.0),
            (Form::Converts { .. }, [(a, b, Said::Flows(got))]) => is_at(*a, law.a) && is_at(*b, law.b) && *got >= 0.0,
            _ => false,
        };
        if !is_right {
            return Err(format!("law {at}, {:?}, is not given as it is listed", law.form));
        }
    }
    Ok(given)
}

// ---- Working one out

struct Worked<'a> {
    circuit: &'a Circuit,
    names: Names<'a>,
    is_assumed: &'a dyn Fn(rev_zero_core::electronics::study::Read) -> bool,
    runs: bool,
}

impl Worked<'_> {
    /// Works the circuit out, writes a line for each limit, and gives `ask` what is left to ask. It fails when a part that was given is
    /// not of the list of laws, or when a metal is outside its bound.
    fn out<T>(&self, out: &mut String, ask: impl FnOnce(&mut String, &Found, &mut Study, &[Judged]) -> Done<T>) -> Done<T> {
        let found = find(self.circuit).map_err(|_| "a regulator feeds itself")?;
        let (solves, given, wrong) = (Cell::new(0u32), Cell::new(0usize), RefCell::new(None));
        let watch = |handed: &Handed| match is_as_listed(self.circuit, &found, self.runs, handed) {
            Ok(count) => {
                solves.set(solves.get() + 1);
                given.set(given.get() + count);
            }
            Err(error) => *wrong.borrow_mut() = Some(error),
        };
        let mut study = Study::new(self.circuit, &found, Asked { runs: self.runs, is_assumed: self.is_assumed, watch: &watch, ..Asked::default() });
        let checks = study.checks();
        for one in &checks {
            writeln!(out, "  {}", said(one, &self.names))?;
        }
        let known = bounds(self.circuit, &found.sets.metal, &found.laws);
        let mut compared = 0;
        for (metal, bound) in (0..).zip(&known) {
            let Some([least, most]) = study.volts(metal) else { continue };
            compared += 1;
            // A bound is worked out in floating point, and errs by less than this.
            let near = exact(1e-9);
            if bound.least.is_some_and(|bound| least < exact(bound) - &near) || bound.most.is_some_and(|bound| most > exact(bound) + &near) {
                return Err(format!("metal {metal} is at {} to {} V, outside of {bound:?}", least.to_f64().value(), most.to_f64().value()).into());
            }
        }
        let asked = ask(out, &found, &mut study, &checks)?;
        if let Some(error) = wrong.borrow_mut().take() {
            return Err(error.into());
        }
        writeln!(out, "  Islands: {}. Solves: {}, with {} laws given as they are listed. Metals within their bounds: {compared}.", study.islands(), solves.get(), given.get())?;
        Ok(asked)
    }
}

/// Works a made circuit out, and fails when a limit does not stand as `wanted` says.
fn known(out: &mut String, what: &str, made: &Made, wanted: &[(Check, Stands)], ask: impl FnOnce(&Found, &mut Study, &[Judged]) -> Done<()>) -> Done<()> {
    writeln!(out, "\n{what}")?;
    let names = Names { pin: &|pin| made.pins[pin as usize].clone(), part: &|part| made.parts[part as usize].clone() };
    let one = Worked { circuit: &made.circuit, names, is_assumed: &|_| false, runs: true };
    one.out(out, |_, found, study, checks| {
        for (check, stands) in wanted {
            let got = checks.iter().find(|one| one.check == *check).map(|one| one.stands);
            if got != Some(*stands) {
                return Err(format!("{what}: {check:?} should be {stands:?} and is {got:?}").into());
            }
        }
        ask(found, study, checks)
    })
}

fn is(what: &str, got: Option<[RBig; 2]>, wanted: [RBig; 2]) -> Done<()> {
    if got.as_ref() == Some(&wanted) { Ok(()) } else { Err(format!("{what} is {got:?} and by its formula {wanted:?}").into()) }
}

fn has(checks: &[Judged], check: Check, why: Why) -> Done<()> {
    let one = checks.iter().find(|one| one.check == check).ok_or(format!("{check:?} is not there"))?;
    if one.why.contains(&why) { Ok(()) } else { Err(format!("{check:?} should say {why:?} and says {:?}", one.why).into()) }
}

fn at(found: &Found, pin: u32) -> u32 {
    found.sets.metal[pin as usize]
}

/// The place of the law of the part at this pin.
fn law_at(found: &Found, pin: u32) -> Done<u32> {
    found.laws.iter().position(|law| law.a == pin).map(|at| at as u32).ok_or("there is no law at the pin".into())
}

// ---- Circuits with a formula

fn formulas(out: &mut String) -> Done<()> {
    let of = |numbers: [f64; 5]| numbers.map(exact);

    let mut divider = Made::fed(between(8.5, 9.5), number(0.0), Some(0.01));
    let upper = divider.two("R1", ohms(950.0, 1050.0), 0, None);
    divider.two("R2", ohms(1900.0, 2100.0), upper + 1, Some(1));
    known(out, "A divider: 9 V over 1000 and 2000 ohms, each within 5 percent", &divider, &[(Check::Gives(0), Stands::Passed)], |found, study, _| {
        let volts = |volts: f64, one: f64, two: f64| exact(volts) * exact(two) / (exact(one) + exact(two));
        is("the middle", study.volts(at(found, upper + 1)), [volts(8.5, 1050.0, 1900.0), volts(9.5, 950.0, 2100.0)])?;
        let amperes = |volts: f64, one: f64, two: f64| exact(volts) / (exact(one) + exact(two));
        is("the current", study.amperes(law_at(found, upper)?), [amperes(8.5, 1050.0, 2100.0), amperes(9.5, 950.0, 1900.0)])
    })?;

    let mut bridge = Made::fed(number(6.0), number(0.0), None);
    let left = bridge.two("R1", ohms(100.0, 100.0), 0, None);
    bridge.two("R2", ohms(220.0, 220.0), left + 1, Some(1));
    let right = bridge.two("R3", ohms(330.0, 330.0), 0, None);
    bridge.two("R4", ohms(470.0, 470.0), right + 1, Some(1));
    let across = bridge.two("R5", ohms(50.0, 50.0), left + 1, Some(right + 1));
    known(out, "A bridge: 6 V over 100 and 220 ohms, and over 330 and 470, with 50 between", &bridge, &[], |found, study, _| {
        let [one, two, three, four, five] = of([100.0, 220.0, 330.0, 470.0, 50.0]);
        let open = exact(6.0) * (&two / (&one + &two) - &four / (&three + &four));
        let behind = &one * &two / (&one + &two) + &three * &four / (&three + &four);
        let amperes = open / (behind + five);
        is("the current between", study.amperes(law_at(found, across)?), [amperes.clone(), amperes])
    })?;

    let mut lamp = Made::fed(between(4.75, 5.25), number(0.0), None);
    let resistor = lamp.two("R1", may_take(ohms(209.0, 231.0), 0.25), 0, None);
    lamp.two("the lamp", Part { kind: Kind::Led, forward: Some((number(2.0), 0.03)), ..PART }, resistor + 1, Some(1));
    known(out, "A diode with a resistor: 5 V, 220 ohms, and a lamp of 2 V at up to 30 mA", &lamp, &[(Check::Power(1), Stands::Passed)], |found, study, _| {
        // The drop is anywhere from nought to 2 V.
        is("the current", study.amperes(law_at(found, resistor)?), [(exact(4.75) - exact(2.0)) / exact(231.0), exact(5.25) / exact(209.0)])
    })
}

// ---- Circuits that pass, fail or stay open

/// A resistor of 100 ohms on 5 V takes 0.25 W. At 200 K/W it is 50 degrees warmer than the air.
fn warm(out: &mut String) -> Done<()> {
    for (most, stands) in [(155.0, Stands::Passed), (80.0, Stands::NotKnown), (60.0, Stands::Failed)] {
        let mut made = Made::fed(number(5.0), number(0.0), None);
        let mut resistor = Part { thermal_resistance: Some(200.0), ..ohms(100.0, 100.0) };
        resistor.rating[5] = Some(most + 273.15);
        made.two("R1", resistor, 0, Some(1));
        known(out, &format!("0.25 W in a resistor that gets 200 degrees warmer for each watt, and may get {most} °C"), &made, &[(Check::Warmth(1), stands)], |_, _, checks| {
            let got = checks.iter().find(|one| one.check == Check::Warmth(1)).and_then(|one| one.got);
            let formula = |air: f64| air + 5.0 * 5.0 / 100.0 * 200.0;
            if got == Some([formula(20.0), formula(40.0)]) { Ok(()) } else { Err(format!("the resistor is {got:?} °C and not its formula").into()) }
        })?;
    }
    Ok(())
}

/// 5 V behind 10 ohms into 5 to 20 ohms.
fn into(watts: f64) -> Made {
    let mut made = Made::fed(number(5.0), number(10.0), None);
    made.two("the load", may_take(ohms(5.0, 20.0), watts), 0, Some(1));
    made
}

/// So many metals between resistors in a row.
fn chain(metals: usize) -> Made {
    let mut made = Made::fed(number(5.0), number(0.0), None);
    let mut last = 0;
    for at in 0..metals {
        last = made.two(&format!("R{}", at + 1), ohms(100.0, 100.0), last, None) + 1;
    }
    made.two(&format!("R{}", metals + 1), may_take(ohms(100.0, 100.0), 1.0), last, Some(1));
    made
}

/// A chip whose pin drives another's, with a supply of 3.3 V for the first.
fn drives(needs: f64, unarmed: Option<Unarmed>, pull: Option<f64>) -> (Made, [u32; 2]) {
    let mut made = Made::fed(number(5.0), number(0.0), None);
    let regulator = made.regulator(Way::Linear, 3.3, 4.3, 0);
    let out = Pin { role: Role::Bidirectional, domain: Some(regulator + 1), out_resistance: Some(number(40.0)), survives: [Some(-0.5), Some(3.8)], ..PIN };
    let first = made.chip("the board", [0.01, 0.05], regulator + 1, &[("pin", out)]);
    let reads = Pin { role: Role::Input, leak: Some(1e-5), reads_high: Some(needs), reads_low: Some(1.0), ..PIN };
    let second = made.chip("the reader", [0.001, 0.02], 0, &[("input", reads)]);
    made.join(first + 2, second + 2);
    if let Some(ohms) = pull {
        (made.circuit.pins[second as usize + 2].pull, made.circuit.pins[second as usize + 2].pull_resistance) = (Pull::Down, Some(number(ohms)));
    }
    if let Some(unarmed) = unarmed {
        made.circuit.channels.push(Channel { controller: 2, pin: first + 2, kind: ChannelKind::Level, period: None, unarmed });
    }
    (made, [first + 2, second + 2])
}

fn verdicts(out: &mut String) -> Done<()> {
    let nothing = |_: &Found, _: &mut Study, _: &[Judged]| Ok(());
    // Between the corners it takes 0.625 W, at 10 ohms.
    known(out, "5 V behind 10 ohms into 5 to 20 ohms that may take 0.6 W", &into(0.6), &[(Check::Power(1), Stands::NotKnown)], |_, _, checks| has(checks, Check::Power(1), Why::Between))?;
    known(out, "The same with 0.7 W", &into(0.7), &[(Check::Power(1), Stands::Passed)], nothing)?;
    known(out, "The same with 0.5 W", &into(0.5), &[(Check::Power(1), Stands::Failed)], nothing)?;

    known(out, "Eight metals in a row", &chain(8), &[(Check::Power(9), Stands::Passed)], nothing)?;
    known(out, "Nine metals in a row", &chain(9), &[(Check::Power(10), Stands::NotKnown)], |_, _, checks| {
        let one = checks.iter().find(|one| one.check == Check::Power(10));
        if one.is_some_and(|one| one.why.iter().any(|why| matches!(why, Why::Large(_, 9)))) { Ok(()) } else { Err("nine metals should be named".into()) }
    })?;

    // Its input sinks to 5 - 2.5 x 0.105 V at the most that the chip takes.
    let linear = |behind: f64| {
        let mut made = Made::fed(number(5.0), number(behind), Some(0.5));
        let regulator = made.regulator(Way::Linear, 3.3, 4.5, 0);
        made.circuit.parts[1].rating[3] = Some(0.5);
        let chip = made.chip("the chip", [0.1, 0.1], regulator + 1, &[]);
        made.circuit.pins[chip as usize].works = [Some(3.0), Some(3.6)];
        (made, chip)
    };
    let (made, chip) = linear(2.5);
    known(out, "A linear regulator that has its input", &made, &[(Check::Input(1), Stands::Passed), (Check::Power(1), Stands::Passed), (Check::Works(chip), Stands::Passed)], |found, study, checks| {
        // What it turns into heat is the volts that it takes off times what it passes, and its own draw.
        let input = exact(5.0) - exact(2.5) * (exact(0.1) + exact(0.005));
        // What it takes is given on as two numbers of the computer, one below the sum and one above it.
        let near = |least: RBig, most: RBig, wanted: &RBig| least <= *wanted && *wanted <= most && most - least < exact(1e-15);
        let loss = (&input - exact(3.3)) * exact(0.1) + &input * exact(0.005);
        let power = checks.iter().find(|one| one.check == Check::Power(1)).and_then(|one| one.got).map(|got| got.map(exact));
        let is_input = study.volts(at(found, 2)).is_some_and(|[least, most]| near(least, most, &input));
        let is_loss = power.is_some_and(|[met, above]| above >= loss && above - &loss < exact(1e-15) && &loss - met < exact(1e-15));
        if is_input && is_loss { Ok(()) } else { Err("the input or the loss of the regulator is not its formula".into()) }
    })?;
    let (made, chip) = linear(10.0);
    known(out, "The same behind 10 ohms, so that its input sags", &made, &[(Check::Input(1), Stands::Failed), (Check::Works(chip), Stands::NotKnown)], |_, _, checks| {
        has(checks, Check::Works(chip), Why::Regulator(1))
    })?;

    let (made, [from, to]) = drives(2.0, Some(Unarmed::Low), None);
    known(out, "A 3.3 V pin into an input that reads 2 V as high", &made, &[(Check::High(from, to), Stands::Passed), (Check::Low(from, to), Stands::Passed)], nothing)?;
    let (made, [from, to]) = drives(3.5, Some(Unarmed::Low), None);
    known(out, "A 3.3 V pin into an input that needs 3.5 V", &made, &[(Check::High(from, to), Stands::Failed), (Check::Low(from, to), Stands::Passed)], nothing)?;
    let (made, [from, _]) = drives(2.0, Some(Unarmed::Open), None);
    known(out, "The same pin left open until the board may move", &made, &[(Check::Survives(from), Stands::Failed)], |_, _, checks| has(checks, Check::Survives(from), Why::NothingHolds(from)))?;
    let (made, [from, _]) = drives(2.0, Some(Unarmed::Open), Some(10000.0));
    known(out, "And with a pull down", &made, &[(Check::Survives(from), Stands::Passed)], nothing)?;

    let button = |pull: bool| {
        let mut made = Made::fed(number(3.3), number(0.0), None);
        let reads = Pin { role: Role::Input, survives: [Some(-0.5), Some(3.8)], leak: Some(1e-6), ..PIN };
        let chip = made.chip("the board", [0.01, 0.05], 0, &[("pin", reads)]);
        made.two("the button", Part { kind: Kind::Button, ..PART }, chip + 2, Some(1));
        if pull {
            made.two("the pull", ohms(9500.0, 10500.0), 0, Some(chip + 2));
        }
        (made, chip + 2)
    };
    let (made, pin) = button(true);
    known(out, "A button with a pull up", &made, &[(Check::Survives(pin), Stands::Passed)], nothing)?;
    let (made, pin) = button(false);
    known(out, "A button without one", &made, &[(Check::Survives(pin), Stands::Failed)], |_, _, checks| has(checks, Check::Survives(pin), Why::NothingHolds(pin)))?;

    let mut wrong = Made::fed(number(5.0), number(0.0), None);
    let resistor = wrong.two("R1", may_take(ohms(100.0, 100.0), 1.0), 0, None);
    let first = wrong.two("the lamp", Part { kind: Kind::Led, forward: Some((number(2.0), 0.03)), ..PART }, 1, Some(resistor + 1));
    known(out, "A lamp the wrong way round", &wrong, &[(Check::Power(1), Stands::NotKnown)], |_, _, checks| has(checks, Check::Power(1), Why::Diode(wrong.circuit.pins[first as usize].part)))?;

    // It would pull its supply down to 5 - 10 x 1 V.
    let mut greedy = Made::fed(number(5.0), number(10.0), None);
    let chip = greedy.chip("the chip", [1.0, 1.0], 0, &[]);
    greedy.circuit.pins[chip as usize].works = [Some(3.0), None];
    known(out, "A chip that asks for more than there can be", &greedy, &[(Check::Works(chip), Stands::NotKnown)], |_, _, checks| has(checks, Check::Works(chip), Why::Pulls(1)))?;

    let mut many = Made::fed(number(5.0), number(1.0), None);
    for at in 0..13 {
        let one = ohms(900.0, 1100.0);
        many.two(&format!("R{}", at + 1), if at == 0 { may_take(one, 1.0) } else { one }, 0, Some(1));
    }
    known(out, "Thirteen ranges in one island", &many, &[(Check::Power(1), Stands::NotKnown)], |_, _, checks| {
        let one = checks.iter().find(|one| one.check == Check::Power(1));
        if one.is_some_and(|one| one.why.iter().any(|why| matches!(why, Why::Many(_, 8192)))) { Ok(()) } else { Err("thirteen ranges should be named".into()) }
    })?;

    let mut follows = Made::fed(number(5.0), number(0.0), None);
    let resistor = follows.two("R1", may_take(ohms(100.0, 100.0), 1.0), 0, None);
    let transistor = follows.add("Q1", &[("collector", PIN), ("base", PIN), ("emitter", PIN)], |_| Part { kind: Kind::Transistor, ..PART });
    follows.join(transistor, resistor + 1);
    follows.join(transistor + 2, 1);
    known(out, "A transistor", &follows, &[(Check::Power(1), Stands::NotKnown)], |_, _, checks| has(checks, Check::Power(1), Why::Transistor(2)))
}

// ---- Moments

fn farads(farads: f64, series: Option<f64>) -> Part {
    Part { kind: Kind::Capacitor, capacitance: Some(number(farads)), series_resistance: series.map(number), ..PART }
}

/// 5 V behind 2 ohms, a chip that takes up to so much, and these capacitors beside it.
fn filled(amperes: f64, all: &[(f64, Option<f64>)]) -> (Made, u32) {
    let mut made = Made::fed(number(5.0), number(2.0), None);
    let chip = made.chip("the chip", [0.0, amperes], 0, &[]);
    for (at, (size, series)) in all.iter().enumerate() {
        made.two(&format!("C{}", at + 1), farads(*size, *series), 0, Some(1));
    }
    (made, chip)
}

/// What one limit that is about a moment gets, and its line.
fn moment(out: &mut String, made: &Made, check: Check, seconds: Option<f64>) -> Done<Judged> {
    let names = Names { pin: &|pin| made.pins[pin as usize].clone(), part: &|part| made.parts[part as usize].clone() };
    let found = find(&made.circuit).map_err(|circle| format!("{circle:?}"))?;
    let one = inrush::measure(&made.circuit, &found, Asked::default(), check, seconds).ok_or("nothing is joined to it")?;
    writeln!(out, "  {}", told(&one, &names))?;
    Ok(one)
}

/// The same circuit followed over time: the most that its source gives, and the fewest volts beside it.
fn followed(amperes: f64, all: &[(f64, Option<f64>)], full: f64, seconds: f64) -> Done<[f64; 2]> {
    use electric::{Circuit, Element, Is, Wave};
    // The ground is the point 0, the source is behind its ohms at 2, and each capacitor is behind its own.
    let mut elements = vec![
        Element { is: Is::Volts(Wave::Steady(5.0)), ends: [2, 0] },
        Element { is: Is::Resistor(2.0), ends: [2, 1] },
        Element { is: Is::Amps(Wave::Steady(amperes)), ends: [1, 0] },
    ];
    for (at, (size, series)) in all.iter().enumerate() {
        elements.push(Element { is: Is::Resistor(series.unwrap_or(1e-3)), ends: [1, at + 3] });
        elements.push(Element { is: Is::Capacitor(*size, full), ends: [at + 3, 0] });
    }
    let trace = Circuit { points: all.len() + 3, elements }.run(seconds, 1e-5).map_err(|why| format!("{why:?}"))?;
    let most = trace.amps.iter().map(|amps| amps[1]).fold(0.0, f64::max);
    Ok([most, trace.volts.iter().map(|volts| volts[1]).fold(f64::INFINITY, f64::min)])
}

/// A bound holds what the circuit does when it is followed over time, and is no more than `near` from it.
fn holds(what: &str, surely: [f64; 2], got: f64, near: f64) -> Done<()> {
    let slack = 1e-3 * got.abs();
    if surely[0] - slack <= got && got <= surely[1] + slack && surely[1] - surely[0] <= near { Ok(()) } else { Err(format!("{what}: {got} over time, and {surely:?} without").into()) }
}

fn moments(out: &mut String) -> Done<()> {
    let one: &[(f64, Option<f64>)] = &[(1e-4, Some(0.5))];
    let two: &[(f64, Option<f64>)] = &[(1e-3, Some(0.05)), (2e-3, Some(0.2))];

    writeln!(out, "\n5 V behind 2 ohms into an empty capacitor of 0.5 ohms, and nothing else")?;
    let (made, _) = filled(0.0, one);
    let got = moment(out, &made, Check::Inrush(0), None)?;
    if got.got != Some([2.0, 2.0]) {
        return Err(format!("5 V over 2.5 ohms are 2 A, and not {:?}", got.got).into());
    }

    // Two with other ohms may also fill each other, as fast as the widest gap between their volts lets them: that bound is wide.
    for (what, all, wide) in [("one capacitor of 1 mF", &two[..1], 1.01), ("two of 1 and 2 mF", two, 2.0)] {
        writeln!(out, "\n5 V behind 2 ohms, a chip that takes up to 1 A, and {what}")?;
        let (made, chip) = filled(1.0, all);
        let most = moment(out, &made, Check::Inrush(0), None)?.sure.ok_or("the inrush is not known")?[1];
        let first = followed(0.0, all, 0.0, 0.01)?[0];
        holds("the inrush without the chip", most, first, 1.01)?;
        holds("the inrush with it", most, followed(1.0, all, 0.0, 0.01)?[0], 1.01)?;
        // Without an end, and for a thousandth of a second.
        let rests = moment(out, &made, Check::SagsAt(chip), None)?.sure.ok_or("the volts are not known")?[0];
        holds("the volts in the end", rests, followed(1.0, all, 5.0, 0.1)?[1], 1e-9)?;
        let soon = moment(out, &made, Check::SagsAt(chip), Some(1e-3))?.sure.ok_or("the volts are not known")?[0];
        holds("the volts after a thousandth of a second", soon, followed(1.0, all, 5.0, 1e-3)?[1], wide)?;
    }

    writeln!(out, "\nWhat is not clear")?;
    let says = |one: &Judged, why: Why| if one.why.contains(&why) { Ok(()) } else { Err(format!("it should say {why:?} and says {:?}", one.why)) };
    let (made, chip) = filled(1.0, &[(1e-3, None)]);
    let got = moment(out, &made, Check::SagsAt(chip), Some(1e-3))?;
    says(&got, Why::Series(2))?;
    holds("the volts beside a capacitor that does not say its ohms", got.sure.ok_or("the volts are not known")?[0], 3.0, 2.0)?;
    let (mut made, _) = filled(1.0, one);
    if let Some(source) = &mut made.circuit.parts[0].source {
        source.resistance = number(0.0);
    }
    says(&moment(out, &made, Check::Inrush(0), None)?, Why::Inside(0))?;
    let (mut made, _) = filled(1.0, one);
    let resistor = made.two("R1", ohms(10.0, 10.0), 0, None);
    made.two("C2", farads(1e-4, Some(0.5)), resistor + 1, Some(1));
    says(&moment(out, &made, Check::Inrush(0), None)?, Why::Apart(2, 4))?;
    let (mut made, chip) = filled(1.0, one);
    made.two("L1", Part { kind: Kind::Inductor, inductance: Some(number(1e-3)), series_resistance: Some(number(0.5)), ..PART }, 0, Some(1));
    says(&moment(out, &made, Check::SagsAt(chip), None)?, Why::Coil(3))?;
    Ok(())
}

// ---- The worked example

fn places(number: &RBig) -> String {
    format!("{:.4}", number.to_f64().value())
}

/// The example, with the words a person has for its parts.
fn on_the_bench<T>(out: &mut String, bench: &Written, runs: bool, ask: impl FnOnce(&mut String, &Found, &mut Study, &[Judged]) -> Done<T>) -> Done<T> {
    let (model, root) = (&bench.model, bench.path.as_str());
    let is_assumed = assumed(bench);
    let names = Names { pin: &|pin| pin_name(model, root, pin), part: &|part| part_name(model, root, part).to_owned() };
    Worked { circuit: &model.circuit, names, is_assumed: &is_assumed, runs }.out(out, ask)
}

struct Places {
    host: u32,
    servo: u32,
    red: u32,
    brown: u32,
    vsys: u32,
}

fn places_of(bench: &Written) -> Done<Places> {
    let model = &bench.model;
    let part = |name: &str| (0..).zip(&model.part_paths).find(|(_, path)| path.ends_with(name)).map(|(at, _)| at).ok_or(format!("there is no {name}"));
    let pin = |name: &str| (0..).zip(&bench.pin_paths).find(|(_, path)| path.ends_with(name)).map(|(at, _)| at).ok_or(format!("there is no {name}"));
    Ok(Places { host: part("/Host")?, servo: part("/Servo")?, red: pin("/Servo/Pins/VCC")?, brown: pin("/Servo/Pins/GND")?, vsys: pin("/Pico/Pins/VSYS")? })
}

fn worked_example(out: &mut String) -> Done<()> {
    let bench = read(&[])?;
    let on = places_of(&bench)?;
    writeln!(out, "\nThe servo on a Pico that a USB port feeds")?;
    let wanted = [
        (Check::Gives(on.host), Stands::Failed),
        (Check::Rated(on.servo), Stands::Failed),
        (Check::Survives(on.red), Stands::Passed),
        (Check::Works(on.vsys), Stands::Passed),
    ];
    on_the_bench(out, &bench, true, |out, found, study, checks| {
        for (check, stands) in wanted {
            let got = checks.iter().find(|one| one.check == check).map(|one| one.stands);
            if got != Some(stands) {
                return Err(format!("{check:?} should be {stands:?} and is {got:?}").into());
            }
        }
        if checks.iter().any(|one| matches!(one.check, Check::Input(_) | Check::High(..) | Check::Low(..) | Check::Survives(_)) && one.stands != Stands::Passed) {
            return Err("the regulator, the levels and what each pin survives should pass".into());
        }
        table(out, &bench.model.circuit, &on, found, study)
    })?;

    writeln!(out, "\nThe same when it is plugged in, and while everything takes its most for a tenth of a second and for good")?;
    let (model, root) = (&bench.model, bench.path.as_str());
    let names = Names { pin: &|pin| pin_name(model, root, pin), part: &|part| part_name(model, root, part).to_owned() };
    let (is_assumed, found) = (assumed(&bench), find(&model.circuit).map_err(|circle| format!("{circle:?}"))?);
    for (check, seconds) in [(Check::Inrush(on.host), None), (Check::Sags(on.servo), Some(0.1)), (Check::Sags(on.servo), None), (Check::SagsAt(on.vsys), None)] {
        let one = inrush::measure(&model.circuit, &found, Asked { is_assumed: &is_assumed, ..Asked::default() }, check, seconds).ok_or("nothing is joined to it")?;
        writeln!(out, "  {}", told(&one, &names))?;
    }

    writeln!(out, "\nThe same while the board has no program")?;
    on_the_bench(out, &bench, false, |_, _, _, checks| {
        let is_loose = |one: &&Judged| matches!(one.check, Check::High(..) | Check::Low(..));
        if checks.iter().filter(is_loose).all(|one| one.stands == Stands::Failed && matches!(one.why[..], [Why::NothingHolds(_), ..])) { Ok(()) } else { Err("nothing should hold the signal".into()) }
    })?;

    for (wire, fails) in [("/WireSignal", None), ("/WirePower", Some(Check::Rated(on.servo))), ("/WireGround", Some(Check::Rated(on.servo)))] {
        let mut bench = read(&[])?;
        let part = bench.model.part_paths.iter().position(|path| path.ends_with(wire)).ok_or("there is no such wire")?;
        let first = bench.model.circuit.parts[part].first_pin;
        bench.model.circuit.joins.retain(|join| join.by != By::Seat || ![join.a, join.b].iter().any(|pin| (first..first + 2).contains(pin)));
        writeln!(out, "\nWithout {}", &wire[1..])?;
        on_the_bench(out, &bench, true, |_, _, _, checks| {
            let is_named = |one: &Judged| one.stands == Stands::Failed && one.got.is_none() && one.why.iter().any(|why| matches!(why, Why::NothingHolds(_)));
            let found = match fails {
                Some(check) => checks.iter().any(|one| one.check == check && is_named(one)),
                None => checks.iter().any(is_named),
            };
            if found { Ok(()) } else { Err(format!("without {wire} a limit should fail by the name of what nothing holds").into()) }
        })?;
    }
    Ok(())
}

/// The supply at its corners. Each is held against its formula: the port behind its ohms gives what the Pico and the servo take, the
/// servo's two wires have the same ohms, and the Pico's diode takes off its drop.
fn table(out: &mut String, circuit: &Circuit, on: &Places, found: &Found, study: &mut Study) -> Done<()> {
    let law = |is: &dyn Fn(&Law) -> bool| (0u32..).zip(&found.laws).find(|(_, law)| is(law)).map(|(at, _)| at).ok_or("a law is missing");
    let host = law(&|law| law.part == on.host)?;
    let pico = law(&|law| law.a == on.vsys && matches!(law.form, Form::Takes(_)))?;
    let servo = law(&|law| law.part == on.servo && law.a == on.red && law.b == on.brown)?;
    let diode = law(&|law| matches!(law.form, Form::Passes { .. }))?;
    let from_red = law(&|law| law.a == on.red && law.b != on.brown && matches!(law.form, Form::Takes(_)))?;
    let to_brown = law(&|law| law.b == on.brown && law.a != on.red && matches!(law.form, Form::Takes(_)))?;
    let wire = law(&|law| circuit.parts[law.part as usize].kind == Kind::Wire)?;
    let Form::Resists(copper) = found.laws[wire as usize].form else { return Err("a wire resists".into()) };
    let Form::Feeds { volts, ohms } = found.laws[host as usize].form else { return Err("a port feeds".into()) };
    let (Form::Takes(board), Form::Takes(motor), Form::Passes { volts: drop, .. }, Form::Takes(leak)) =
        (found.laws[pico as usize].form, found.laws[servo as usize].form, found.laws[diode as usize].form, found.laws[from_red as usize].form)
    else {
        return Err("the laws have other words".into());
    };

    let metal = |pin: u32| at(found, pin);
    let across = [(Of::Volts(metal(on.red)), 1), (Of::Volts(metal(on.brown)), -1)];
    let mut rows: [Vec<(Vec<bool>, RBig)>; 3] = Default::default();
    let factors = [(host, 0), (pico, 0), (servo, 0), (diode, 0), (from_red, 0), (to_brown, 0)];
    for (rows, sum) in rows.iter_mut().zip([&[(Of::Out(host, 0), -1)][..], &across[..], &[(Of::Volts(metal(on.vsys)), 1)][..]]) {
        study.each_state(sum, |end, value| rows.push((factors.iter().map(|(law, number)| end(*law, *number) == Some(End::Most)).collect(), value.clone())));
    }
    let pick = |[least, most]: [f64; 2], is_most: bool| exact(if is_most { most } else { least });
    let mut wrong = 0;
    for (which, rows) in rows.iter().enumerate() {
        for (most, got) in rows {
            let (port, board, motor, drop) = (pick([volts.least, volts.most], most[0]), pick(board, most[1]), pick(motor, most[2]), pick([0.0, drop.most], most[3]));
            let (out_of, into) = (pick(leak, most[4]), pick(leak, most[5]));
            let amperes = &board + &motor + &out_of;
            let plug = port - exact(ohms.value) * &amperes;
            let wanted = match which {
                0 => amperes,
                1 => plug - exact(copper.value) * (&motor + out_of) - exact(copper.value) * (&motor + into),
                _ => plug - drop,
            };
            wrong += usize::from(*got != wanted);
        }
    }
    let counts = rows.each_ref().map(Vec::len);
    // The leak at the servo's pin is a range too: once in what the port gives, and twice in what is across the servo.
    if wrong > 0 || counts != [32, 64, 32] {
        return Err(format!("{wrong} of the states {counts:?} are not their formula").into());
    }
    writeln!(out, "\n  The supply at the 16 corners of the port, the Pico, the servo and the drop of the diode, with no leak at the servo's pin.")?;
    writeln!(out, "   port V  Pico A  servo A  drop V |  port gives A  servo gets V  VSYS gets V")?;
    let mut least_most: [[Option<RBig>; 2]; 3] = Default::default();
    let mut fails = [0; 2];
    for state in 0..16u32 {
        let most: Vec<bool> = (0..4).map(|which| state >> (3 - which) & 1 == 1).chain([false, false]).collect();
        let find = |which: usize| rows[which].iter().find(|(has, _)| *has == most).map(|(_, value)| value.clone()).ok_or("a corner is missing");
        let got = [find(0)?, find(1)?, find(2)?];
        let of = |[least, high]: [f64; 2], which: usize| if most[which] { high } else { least };
        writeln!(
            out,
            "   {:<7} {:<7} {:<8} {:<6} |  {:<13} {:<13} {}",
            of([volts.least, volts.most], 0), of(board, 1), of(motor, 2), of([0.0, drop.most], 3), places(&got[0]), places(&got[1]), places(&got[2])
        )?;
        fails[0] += usize::from(got[0] > exact(0.5));
        fails[1] += usize::from(got[1] < exact(4.8));
        for (all, one) in least_most.iter_mut().zip(got) {
            if all[0].as_ref().is_none_or(|least| one < *least) {
                all[0] = Some(one.clone());
            }
            if all[1].as_ref().is_none_or(|most| one > *most) {
                all[1] = Some(one);
            }
        }
    }
    let said: Vec<String> = least_most.iter().map(|ends| ends.iter().flatten().map(places).collect::<Vec<_>>().join(" to ")).collect();
    writeln!(out, "  The port gives {} A, and more than 0.5 A in {} corners. The servo gets {} V, and less than 4.8 V in {}. VSYS gets {} V.", said[0], fails[0], said[1], fails[1], said[2])?;

    // What the servo sees of its supply, with the port at 5 V and the Pico at its most: what its turn is worked out from.
    let end = |law: u32, _: u8| if law == host { End::Value } else if law == pico { End::Most } else { End::Least };
    let [open, behind] = study.seen(servo, end).ok_or("the servo sees nothing")?;
    let ohm = exact(ohms.value);
    if open != exact(volts.value) - &ohm * pick(board, true) || behind != ohm + exact(copper.value) * RBig::from(2) {
        return Err("what the servo sees is not its formula".into());
    }
    writeln!(out, "  With the port at {} V and the Pico at its most the servo sees {} V behind {} ohms.", volts.value, places(&open), places(&behind))?;
    Ok(())
}

fn run() -> Done<()> {
    let mut out = String::from("Circuits at rest, over fractions\n");
    let done = formulas(&mut out).and_then(|()| warm(&mut out)).and_then(|()| verdicts(&mut out)).and_then(|()| moments(&mut out)).and_then(|()| worked_example(&mut out));
    print!("{out}");
    done?;
    if std::env::args().any(|word| word == "--write") {
        fs::write(KEPT, out)?;
    } else if fs::read_to_string(KEPT)? != out {
        return Err(format!("this is not what {KEPT} keeps").into());
    }
    Ok(())
}

fn main() -> ExitCode {
    match run() {
        Ok(()) => ExitCode::SUCCESS,
        Err(error) => {
            eprintln!("{error}");
            ExitCode::FAILURE
        }
    }
}
