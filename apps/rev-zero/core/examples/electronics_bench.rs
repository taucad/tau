//! The worked example of circuits, built here from the plain types: a Pico on a breadboard, a servo, three wires and a
//! capacitor. What the core says of it is held against the result that is kept beside this file: what touches, whether that
//! is as meant, the islands, what is plugged where, and which names an edit changes. Fails where the two differ.
//!
//! `cargo run --release --example electronics_bench`, and with `-- --write` it keeps what it found.
//!
//! The names themselves are not printed: they are others in each build of the core.

use std::{collections::BTreeSet, fmt::Write, process::ExitCode};

use rev_zero_core::electronics::{
    Found, Keys, Model, circuit::*, find, holes_for_wire, keys, lines, part_name, pin_name, put_part, sentences,
    wiring::{Holding, held_metals, is_real, meant, sets, settles},
};

const ROOT: &str = "/Bench";
const PITCH: f64 = 2.54;
const COLUMNS: &str = "abcdefghij";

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
    kind: Kind::Module,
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

fn exactly(value: f64) -> Number {
    Number { least: value, value, most: value, is_assumed: false }
}

fn assumed(least: f64, value: f64, most: f64) -> Number {
    Number { least, value, most, is_assumed: true }
}

/// A circuit while it is made, with a place for each pin in the frame of the board.
#[derive(Clone)]
struct Making {
    model: Model,
    places: Vec<Option<[f64; 3]>>,
}

impl Making {
    fn new() -> Self {
        let circuit = Circuit { schema: 1, parts: vec![], pins: vec![], joins: vec![], nets: vec![], channels: vec![], ground: None };
        let model = Model { circuit, part_paths: vec![], pin_names: vec![], net_names: vec![], sources_of_numbers: vec![], boards: vec![] };
        Self { model, places: vec![] }
    }

    fn part(&mut self, path: &str, part: Part) -> u32 {
        let circuit = &mut self.model.circuit;
        circuit.parts.push(Part { first_pin: circuit.pins.len() as u32, pins: 0, ..part });
        self.model.part_paths.push(format!("{ROOT}/{path}"));
        circuit.parts.len() as u32 - 1
    }

    /// A pin of the part that was made last.
    fn pin(&mut self, name: &str, at: Option<[f64; 3]>, pin: Pin) -> u32 {
        let circuit = &mut self.model.circuit;
        let part = circuit.parts.len() - 1;
        circuit.parts[part].pins += 1;
        circuit.pins.push(Pin { part: part as u32, ..pin });
        self.model.pin_names.push(name.to_owned());
        self.places.push(at);
        circuit.pins.len() as u32 - 1
    }

    /// A pin by its part's name and its own, as `Pico GP15`.
    fn at(&self, name: &str) -> u32 {
        (0..self.places.len() as u32).find(|pin| pin_name(&self.model, ROOT, *pin) == name).unwrap_or_else(|| panic!("no pin {name}"))
    }

    fn part_at(&self, name: &str) -> u32 {
        (0..self.model.part_paths.len() as u32).find(|part| part_name(&self.model, ROOT, *part) == name).unwrap_or_else(|| panic!("no part {name}"))
    }

    fn join(&mut self, a: u32, b: u32, by: By) {
        self.model.circuit.joins.push(Join { a, b, by });
    }

    fn seat(&mut self, pin: &str, into: &str) {
        let (a, b) = (self.at(pin), self.at(into));
        self.join(a, b, By::Seat);
    }

    fn inside(&mut self, pins: &[u32]) {
        pins.windows(2).for_each(|pair| self.join(pair[0], pair[1], By::Inside));
    }

    fn net(&mut self, name: &str, role: NetRole, volts: Option<f64>, pins: &[&str]) {
        let pins = pins.iter().map(|pin| self.at(pin)).collect();
        self.model.circuit.nets.push(Net { pins, role, volts });
        self.model.net_names.push(name.to_owned());
    }

    fn wire(&mut self, name: &str, length: f64) {
        self.part(name, Part { kind: Kind::Wire, wire: Some((1.3e-7, length)), rating: [None, Some(50.0), Some(2.0), None, None, None], ..PART });
        self.pin("A", None, PIN);
        self.pin("B", None, PIN);
    }

    fn two_pins(&mut self, name: &str, part: Part) {
        self.part(name, part);
        self.pin("P", None, Pin { number: Some(1), ..PIN });
        self.pin("N", None, Pin { number: Some(2), ..PIN });
    }

    fn found(&self) -> Found {
        find(&self.model.circuit).unwrap_or_else(|circle| panic!("a circle: {circle:?}"))
    }

    fn keys(&self) -> Keys {
        keys(&self.model, ROOT, &self.found())
    }

    /// Pins of real parts on a metal, without those of the board and the wires.
    fn metal(&self, found: &Found, metal: u32) -> Vec<String> {
        let circuit = &self.model.circuit;
        let is_its = |pin: &u32| found.sets.metal[*pin as usize] == metal && is_real(circuit.parts[circuit.pins[*pin as usize].part as usize].kind);
        let mut names: Vec<String> = (0..circuit.pins.len() as u32).filter(is_its).map(|pin| pin_name(&self.model, ROOT, pin)).collect();
        names.sort();
        names
    }

    /// An island is called by the first pin in it.
    fn island(&self, found: &Found, island: &Island) -> String {
        island.metals.iter().flat_map(|metal| self.metal(found, *metal)).min().unwrap_or_default()
    }
}

/// What differs between the versions of the example.
#[derive(Clone)]
struct Setup {
    signal: (&'static str, f64),
    ground_length: f64,
    farads: f64,
    pico_most: f64,
    port_ohms: f64,
    /// By how many rows everything on the board is further down.
    row: usize,
    capacitor: &'static str,
    /// The pin that drives the servo, and its row.
    drives: (&'static str, usize),
    unarmed: Unarmed,
    without: Option<&'static str>,
}

const SETUP: Setup = Setup {
    signal: ("a", 0.2),
    ground_length: 0.2,
    farads: 0.00047,
    pico_most: 0.35,
    port_ohms: 0.25,
    row: 0,
    capacitor: "C1",
    drives: ("Pico GP15", 20),
    unarmed: Unarmed::Low,
    without: None,
};

fn breadboard(bench: &mut Making) {
    bench.part("Board", Part { kind: Kind::Breadboard, contact_resistance: Some(assumed(0.02, 0.02, 0.02)), rating: [None, Some(50.0), Some(1.0), None, None, None], ..PART });
    let across = |column: usize| column as f64 * PITCH + if column > 4 { 2.0 * PITCH } else { 0.0 };
    let mut strips: Vec<Vec<u32>> = Vec::new();
    for row in 1..=63 {
        let mut holes = Vec::new();
        for (at, column) in COLUMNS.chars().enumerate() {
            holes.push(bench.pin(&format!("{column}{row}"), Some([across(at), -((row - 1) as f64) * PITCH, 0.0]), PIN));
        }
        strips.push(holes[..5].to_vec());
        strips.push(holes[5..].to_vec());
    }
    for (rail, at) in [("lp", -3.0), ("ln", -2.0), ("rn", 13.0), ("rp", 14.0)] {
        let hole = |i: usize| (format!("{rail}{i}"), Some([at * PITCH, -((i - 1 + (i - 1) / 5 + 1) as f64) * PITCH, 0.0]));
        strips.push((1..=50).map(|i| hole(i)).map(|(name, at)| bench.pin(&name, at, PIN)).collect());
    }
    strips.iter().for_each(|strip| bench.inside(strip));
}

const PICO: [&str; 40] = [
    "GP0", "GP1", "GND", "GP2", "GP3", "GP4", "GP5", "GND", "GP6", "GP7", "GP8", "GP9", "GND", "GP10", "GP11", "GP12", "GP13", "GND", "GP14", "GP15", "GP16",
    "GP17", "GND", "GP18", "GP19", "GP20", "GP21", "GND", "GP22", "RUN", "GP26", "GP27", "AGND", "GP28", "ADC_VREF", "P3V3", "P3V3_EN", "GND38", "VSYS", "VBUS",
];

fn pico(bench: &mut Making, most: f64) -> u32 {
    let pico = bench.part("Pico", Part { pins_current_most: Some(0.05), ..PART });
    let first = bench.places.len() as u32;
    let rail = first + 35;
    let mut grounds = Vec::new();
    for (at, label) in PICO.into_iter().enumerate() {
        let number = at as u32 + 1;
        let (x, y) = if at < 20 { (0.0, at) } else { (7.0 * PITCH, 39 - at) };
        let place = Some([x, -(y as f64) * PITCH, 0.0]);
        let pin = Pin { number: Some(number), ..PIN };
        let limit = |most: f64| [None, Some(most)];
        let (name, pin) = match label {
            "GND" => (format!("GND{number}"), Pin { role: Role::Ground, ..pin }),
            "GND38" | "AGND" => (label.to_owned(), Pin { role: Role::Ground, ..pin }),
            "VBUS" => (label.to_owned(), Pin { role: Role::Power, survives: limit(5.5), ..pin }),
            "VSYS" => (label.to_owned(), Pin { role: Role::PowerIn, survives: limit(5.5), works: [Some(1.8), Some(5.5)], ..pin }),
            "P3V3" => (label.to_owned(), Pin { role: Role::Power, is_logic_supply: true, survives: limit(3.63), current_most: Some(0.3), ..pin }),
            "RUN" | "P3V3_EN" => {
                let ohms = if label == "RUN" { 50_000.0 } else { 100_000.0 };
                (label.to_owned(), Pin { role: Role::Input, pull: Pull::Up, pull_resistance: Some(assumed(ohms, ohms, ohms)), ..pin })
            }
            "ADC_VREF" => (label.to_owned(), pin),
            _ => {
                let gpio: u8 = label[2..].parse().unwrap_or_default();
                let functions = Functions(Functions::GPIO | Functions::PWM | if gpio > 25 { Functions::ADC } else { 0 });
                let pad = Pin {
                    gpio: Some(gpio),
                    role: Role::Bidirectional,
                    functions,
                    domain: Some(rail),
                    survives: [Some(-0.5), Some(3.8)],
                    current_most: Some(0.012),
                    reads_high: Some(2.0),
                    reads_low: Some(0.8),
                    gives_high: Some(2.62),
                    gives_low: Some(0.5),
                    out_resistance: Some(exactly(40.0)),
                    capacitance: Some(exactly(5e-12)),
                    ..pin
                };
                (label.to_owned(), pad)
            }
        };
        let is_ground = pin.role == Role::Ground;
        let pin = bench.pin(&name, place, pin);
        if is_ground {
            grounds.push(pin);
        }
    }
    let (vsys, vbus) = (first + 38, first + 39);
    let usb = bench.pin("USB_VBUS", None, Pin { role: Role::PowerIn, survives: [None, Some(5.5)], ..PIN });
    grounds.push(bench.pin("USB_GND", None, Pin { role: Role::Ground, ..PIN }));
    let part = &mut bench.model.circuit.parts[pico as usize];
    (part.supply, part.back, part.draw) = (Some(vsys), Some(first + 37), Some([0.05, most]));

    bench.part("Pico/Inside/D1", Part { kind: Kind::Diode, inside: Some(pico), forward: Some((assumed(0.0, 0.35, 0.35), 1.0)), ..PART });
    let (a, k) = (bench.pin("A", None, PIN), bench.pin("K", None, PIN));
    let regulator = bench.part("Pico/Inside/Reg", Part { kind: Kind::Regulator, inside: Some(pico), ..PART });
    let input = bench.pin("IN", None, Pin { role: Role::PowerIn, ..PIN });
    let output = bench.pin("OUT", None, Pin { role: Role::PowerOut, ..PIN });
    let back = bench.pin("GND", None, Pin { role: Role::Ground, ..PIN });
    bench.model.circuit.parts[regulator as usize].regulator = Some(Regulator {
        input,
        output,
        back,
        way: Way::Switching,
        volts: exactly(3.3),
        input_least: 1.8,
        input_most: Some(5.5),
        dropout: None,
        efficiency_least: Some(0.8),
        own: exactly(0.0),
        current_most: Some(0.3),
    });
    grounds.push(back);
    bench.inside(&grounds);
    bench.inside(&[vbus, usb, a]);
    bench.inside(&[vsys, k, input]);
    bench.inside(&[rail, output]);
    pico
}

fn servo(bench: &mut Making) {
    let servo = bench.part("Servo", Part { kind: Kind::Servo, rating: [Some(4.8), Some(6.0), None, None, None, Some(328.15)], ..PART });
    let survives = [Some(-0.3), Some(6.5)];
    let back = bench.pin("GND", None, Pin { number: Some(1), role: Role::Ground, ..PIN });
    let supply = bench.pin("VCC", None, Pin { number: Some(2), role: Role::PowerIn, survives, ..PIN });
    let signal = bench.pin("SIG", None, Pin { number: Some(3), role: Role::Input, survives, reads_high: Some(2.4), reads_low: Some(0.8), leak: Some(0.0001), ..PIN });
    bench.model.circuit.parts[servo as usize].actuator = Some(Actuator {
        joint: 0,
        signal,
        supply,
        back,
        pulse: [0.0005, 0.0024],
        period: [0.01, 0.03],
        angle: [0.0, std::f64::consts::PI],
        speed_most: 600f64.to_radians(),
        torque_stall: assumed(0.176, 0.176, 0.176),
        current_idle: assumed(0.01, 0.01, 0.01),
        current_stall: assumed(0.65, 0.65, 0.65),
    });
}

/// The port's own numbers, for whatever part plays it.
fn port(bench: &mut Making, name: &str, ohms: f64) {
    let host = bench.part(name, Part { kind: Kind::Source, ..PART });
    let plus = bench.pin("VBUS", None, Pin { role: Role::PowerOut, current_most: Some(0.5), ..PIN });
    let minus = bench.pin("GND", None, Pin { role: Role::Ground, ..PIN });
    bench.model.circuit.parts[host as usize].source =
        Some(Source { plus, minus, volts: assumed(4.4, 5.0, 5.25), current_most: Some(0.5), resistance: assumed(ohms, ohms, ohms), is_present: true });
    bench.model.circuit.ground = Some(minus);
}

fn bench(setup: &Setup) -> Making {
    let mut bench = Making::new();
    let hole = |column: &str, row: usize| format!("Board {column}{}", row + setup.row);
    breadboard(&mut bench);
    let pico = pico(&mut bench, setup.pico_most);
    port(&mut bench, "Host", setup.port_ohms);
    servo(&mut bench);
    let farads = Number { least: setup.farads * 0.8, value: setup.farads, most: setup.farads * 1.2, is_assumed: false };
    let capacitor = Part { kind: Kind::Capacitor, capacitance: Some(farads), series_resistance: Some(exactly(0.2)), is_polarised: true, rating: [None, Some(16.0), None, None, None, None], ..PART };
    bench.two_pins(setup.capacitor, capacitor);
    let there = |name: &str| setup.without != Some(name);
    let wires = [("WireSignal", setup.signal.1), ("WirePower", 0.2), ("WireGround", setup.ground_length)];
    wires.iter().filter(|(name, _)| there(name)).for_each(|(name, length)| bench.wire(name, *length));

    // The Pico goes where its first pin is in the hole, and each other pin is in the hole that it then stands over.
    let (_, seated) = put_part(&bench.model.circuit, &bench.places, bench.at("Pico GP0"), bench.at(&hole("c", 1))).unwrap_or_else(|| panic!("no place"));
    assert!(seated.over_none.is_empty() && seated.joins.len() == 40, "the Pico is not over its holes");
    bench.model.circuit.joins.extend(seated.joins);
    bench.model.circuit.parts[pico as usize].seated_in = Some(bench.part_at("Board"));
    bench.seat("Host VBUS", "Pico USB_VBUS");
    bench.seat("Host GND", "Pico USB_GND");
    bench.seat(&format!("{} P", setup.capacitor), &hole("i", 1));
    bench.seat(&format!("{} N", setup.capacitor), &hole("i", 3));
    let goes = [("WireSignal", hole(setup.signal.0, setup.drives.1), "Servo SIG"), ("WirePower", hole("j", 1), "Servo VCC"), ("WireGround", hole("j", 3), "Servo GND")];
    for (name, from, to) in goes.iter().filter(|(name, _, _)| there(name)) {
        bench.seat(&format!("{name} A"), from);
        bench.seat(&format!("{name} B"), to);
    }

    let capacitor = |pin: &str| format!("{} {pin}", setup.capacitor);
    bench.net("GND", NetRole::Ground, None, &["Host GND", "Pico GND38", "Servo GND", &capacitor("N")]);
    bench.net("V5", NetRole::Power, Some(5.0), &["Host VBUS", "Pico VBUS", "Servo VCC", &capacitor("P")]);
    bench.net("SERVO_SIG", NetRole::Signal, None, &[setup.drives.0, "Servo SIG"]);
    let pin = bench.at(setup.drives.0);
    bench.model.circuit.channels.push(Channel { controller: pico, pin, kind: ChannelKind::Pwm, period: Some(0.02), unarmed: setup.unarmed });
    bench
}

/// The same circuit from a file whose lines are the other way round: parts, the pins of a module and of a servo, joins and
/// the ends of each, nets and their pins. A part of two pins says by their order which is which, so that order stays.
fn reordered(from: &Making) -> Making {
    let old = &from.model.circuit;
    let mut to = Making::new();
    let mut place = vec![0; old.pins.len()];
    let count = old.parts.len() as u32;
    for part in (0..count).rev() {
        let one = &old.parts[part as usize];
        to.part("", Part { inside: one.inside.map(|outer| count - 1 - outer), seated_in: one.seated_in.map(|board| count - 1 - board), ..*one });
        *to.model.part_paths.last_mut().expect("a part") = from.model.part_paths[part as usize].clone();
        let mut pins: Vec<u32> = (one.first_pin..one.first_pin + one.pins).collect();
        if one.pins > 2 {
            pins.reverse();
        }
        for pin in pins {
            place[pin as usize] = to.pin(&from.model.pin_names[pin as usize], from.places[pin as usize], old.pins[pin as usize]);
        }
    }
    let at = |pin: u32| place[pin as usize];
    let new = &mut to.model.circuit;
    for pin in &mut new.pins {
        pin.domain = pin.domain.map(at);
    }
    for part in &mut new.parts {
        (part.supply, part.back) = (part.supply.map(at), part.back.map(at));
        part.source = part.source.map(|one| Source { plus: at(one.plus), minus: at(one.minus), ..one });
        part.regulator = part.regulator.map(|one| Regulator { input: at(one.input), output: at(one.output), back: at(one.back), ..one });
        part.actuator = part.actuator.map(|one| Actuator { signal: at(one.signal), supply: at(one.supply), back: at(one.back), ..one });
    }
    new.joins = old.joins.iter().rev().map(|join| Join { a: at(join.b), b: at(join.a), by: join.by }).collect();
    new.nets = old.nets.iter().rev().map(|net| Net { pins: net.pins.iter().rev().map(|pin| at(*pin)).collect(), ..net.clone() }).collect();
    new.channels = old.channels.iter().map(|one| Channel { controller: count - 1 - one.controller, pin: at(one.pin), ..*one }).collect();
    new.ground = old.ground.map(at);
    to.model.net_names = from.model.net_names.iter().rev().cloned().collect();
    to
}

/// Which names of the one the other does not have.
fn changed(before: &Making, after: &Making) -> String {
    let (old, new) = (before.keys(), after.keys());
    let found = after.found();
    let news = |old: &[_], new: &[_]| -> Vec<usize> {
        let old: BTreeSet<_> = old.iter().collect();
        (0..new.len()).filter(|at| !old.contains(&new[*at])).collect()
    };
    let part = |at: &usize| part_name(&after.model, ROOT, *at as u32).to_owned();
    let net = |at: &usize| after.model.net_names[*at].clone();
    let island = |at: &usize| after.island(&found, &found.islands[*at]);
    let say = |mut names: Vec<String>| {
        names.sort();
        if names.is_empty() { "none".to_owned() } else { names.join(", ") }
    };
    format!(
        "parts: {}; nets: {}; islands: {}; what touches: {}; the circuit: {}",
        say(news(&old.parts, &new.parts).iter().map(part).collect()),
        say(news(&old.nets, &new.nets).iter().map(net).collect()),
        say(news(&old.islands, &new.islands).iter().map(island).collect()),
        if old.joined == new.joined { "same" } else { "new" },
        if old.circuit == new.circuit { "same" } else { "new" },
    )
}

fn form(form: Form) -> String {
    let range = |one: Number| if one.least == one.most { format!("{}", one.value) } else { format!("{} to {}", one.least, one.most) };
    match form {
        Form::Resists(ohms) => format!("resists {:.5}", ohms.value),
        Form::Stores(farads) => format!("stores {}", farads.value),
        Form::Coils(henries) => format!("coils {}", henries.value),
        Form::Passes { volts, .. } => format!("passes with {} V", range(volts)),
        Form::Switches { is_closed } => format!("switches, {}", if is_closed { "closed" } else { "open" }),
        Form::Follows => "follows".to_owned(),
        Form::Feeds { volts, ohms } => format!("feeds {} V behind {}", range(volts), range(ohms)),
        Form::Holds(volts) => format!("holds {} V", range(volts)),
        Form::Takes([least, most]) => format!("takes {least} to {most} A"),
        Form::Converts { .. } => "takes what its output gave".to_owned(),
        Form::Drives { ohms, .. } => format!("drives behind {}", range(ohms)),
    }
}

fn holding(one: Holding) -> &'static str {
    match one {
        Holding::Always => "held in every state",
        Holding::Sometimes => "held in some states",
        Holding::Never => "held by nothing",
    }
}

fn verdict(bench: &Making) -> Vec<String> {
    let circuit = &bench.model.circuit;
    sentences(&bench.model, ROOT, &meant(circuit, &sets(circuit)))
}

fn say(out: &mut String, line: impl AsRef<str>) {
    writeln!(out, "{}", line.as_ref()).expect("a text takes a line");
}

fn show_islands(out: &mut String, bench: &Making) {
    let found = bench.found();
    let name = |at: u32| bench.island(&found, &found.islands[at as usize]);
    let mut pads = 0;
    for (at, island) in found.islands.iter().enumerate() {
        if !settles(&found.laws, island) {
            let is_pad = island.metals.len() == 1 && island.laws.len() == 1 && bench.metal(&found, island.metals[0]).len() == 1;
            assert!(is_pad, "an island that no steady law reaches is more than a pad");
            pads += 1;
            continue;
        }
        say(out, format!("  {}: {}", name(at as u32), holding(found.holdings[at])));
        for metal in &island.metals {
            say(out, format!("    metal: {}", bench.metal(&found, *metal).join(", ")));
        }
        for law in &island.laws {
            let law = &found.laws[*law as usize];
            let pin = |pin| pin_name(&bench.model, ROOT, pin);
            let sort = match law.sort {
                Sort::Edge => "edge",
                Sort::Load => "load",
                Sort::Hold => "hold",
            };
            say(out, format!("    {sort}: {} {}, from {} to {}", part_name(&bench.model, ROOT, law.part), form(law.form), pin(law.a), pin(law.b)));
        }
        let mut held: Vec<String> = island.held.iter().map(|metal| bench.metal(&found, *metal).swap_remove(0)).collect();
        held.sort();
        say(out, format!("    held at its edge: {}", held.join(", ")));
        if !island.reads.is_empty() {
            say(out, format!("    reads first: {}", island.reads.iter().map(|at| name(*at)).collect::<Vec<_>>().join(", ")));
        }
    }
    say(out, format!("  and {pads} of one unused pad each, with its own capacitance"));
}

fn worked() -> String {
    let mut out = String::new();
    let first = bench(&SETUP);
    let circuit = &first.model.circuit;
    let found = first.found();
    let metals = found.sets.metal.iter().max().map_or(0, |last| last + 1);
    let held = held_metals(circuit, &found.sets, &found.laws).iter().filter(|is_held| **is_held).count();
    say(&mut out, format!("{} parts, {} pins, {metals} metals of which {held} are held, {} laws, {} islands", circuit.parts.len(), circuit.pins.len(), found.laws.len(), found.islands.len()));
    let wrong = verdict(&first);
    say(&mut out, if wrong.is_empty() { "wired as meant".to_owned() } else { wrong.join("\n") });

    say(&mut out, "\nthe islands, each after those that it reads");
    show_islands(&mut out, &first);

    say(&mut out, "\nwhat is plugged where");
    lines(&first.model, ROOT).iter().for_each(|line| say(&mut out, format!("  {line}")));

    say(&mut out, "\neach wire out");
    for wire in ["WireSignal", "WirePower", "WireGround"] {
        let without = bench(&Setup { without: Some(wire), ..SETUP });
        let found = without.found();
        let lost: Vec<String> = (0..found.islands.len())
            .filter(|at| found.holdings[*at] != Holding::Always && settles(&found.laws, &found.islands[*at]))
            .map(|at| without.island(&found, &found.islands[at]))
            .collect();
        say(&mut out, format!("  {wire}: {} {} islands, held by nothing: {}", verdict(&without).join(" "), found.islands.len(), lost.join(", ")));
    }

    let mut quiet = Vec::new();
    let mut count = 0;
    for (row, column) in (1..=20).flat_map(|row| [(row, "a"), (row, "j")]) {
        let mut bridged = first.clone();
        let (one, other) = (format!("Board {column}{row}"), format!("Board {column}{}", row + 1));
        bridged.seat(&one, &other);
        count += 1;
        if verdict(&bridged).is_empty() {
            quiet.push(format!("{one} to {other}"));
        }
    }
    say(&mut out, format!("\nbridges between neighbouring rows: {count}, noticed: {}; not a fault, since no part is in the second row: {}", count - quiet.len(), quiet.join(", ")));
    let mut bridged = first.clone();
    bridged.seat("Board j1", "Board j2");
    say(&mut out, format!("  j1 to j2: {}", verdict(&bridged).join(" ")));

    say(&mut out, "\nnames that an edit changes");
    let mut edit = |what: &str, after: &Making| say(&mut out, format!("  {what}\n    {}", changed(&first, after)));
    let signal = |hole, length| Setup { signal: (hole, length), ..SETUP };
    let mut moved = first.clone();
    let servo = first.part_at("Servo");
    for (pin, place) in moved.places.iter_mut().enumerate() {
        if circuit.pins[pin].part == servo {
            *place = Some([200.0, 0.0, 0.0]);
        }
    }
    let mut loaded = first.clone();
    loaded.two_pins("R1", Part { kind: Kind::Resistor, resistance: Some(exactly(330.0)), ..PART });
    loaded.seat("R1 P", "Board i5");
    loaded.seat("R1 N", "Board i8");
    edit("nothing", &bench(&SETUP));
    edit("the servo is moved on the table", &moved);
    edit("the signal wire goes to another hole of its strip, a20 to b20", &bench(&signal("b", 0.2)));
    edit("the signal wire is longer", &bench(&signal("a", 0.3)));
    edit("the ground wire is longer", &bench(&Setup { ground_length: 0.3, ..SETUP }));
    edit("the capacitor is 1000 uF", &bench(&Setup { farads: 0.001, ..SETUP }));
    edit("the Pico takes at most 0.4 A", &bench(&Setup { pico_most: 0.4, ..SETUP }));
    edit("the Pico, the capacitor and the wires go two rows down", &bench(&Setup { row: 2, ..SETUP }));
    edit("the lines of the file are in another order", &reordered(&first));
    edit("the signal comes from GP14 and not GP15", &bench(&Setup { drives: ("Pico GP14", 19), ..SETUP }));
    edit("a resistor from the Pico's 3.3 V to the ground", &loaded);
    edit("GP15 lets go while the board is not allowed to move", &bench(&Setup { unarmed: Unarmed::Open, ..SETUP }));
    edit("the capacitor is called C7", &bench(&Setup { capacitor: "C7", ..SETUP }));
    let mut net = first.clone();
    net.model.net_names[1] = "SUPPLY".to_owned();
    edit("the net V5 is called SUPPLY", &net);
    edit("the red wire is out", &bench(&Setup { without: Some("WirePower"), ..SETUP }));

    say(&mut out, "\nversions with other islands");
    for is_closed in [false, true] {
        let mut switched = first.clone();
        switched.two_pins("S1", Part { kind: Kind::Switch, is_closed, ..PART });
        switched.seat("S1 P", "Board b19");
        switched.seat("S1 N", "Board b20");
        let found = switched.found();
        let joined = found.islands.iter().find(|island| switched.island(&found, island) == "Pico GP14").map(|island| island.metals.len());
        say(&mut out, format!("  a switch from GP14 to GP15, {}: {} islands, and that of GP14 has {} metals", if is_closed { "closed" } else { "open" }, found.islands.len(), joined.unwrap_or(0)));
    }
    let stiff = bench(&Setup { port_ohms: 0.0, ..SETUP });
    let found = stiff.found();
    let steady: Vec<String> = found.islands.iter().filter(|island| settles(&found.laws, island)).map(|island| stiff.island(&found, island)).collect();
    say(&mut out, format!("  a port without resistance: {} islands with a law that settles: {}", steady.len(), steady.join(", ")));

    // A regulator whose input is on its own output through a resistor.
    let mut round = first.clone();
    round.two_pins("R1", Part { kind: Kind::Resistor, resistance: Some(exactly(10.0)), ..PART });
    round.two_pins("R2", Part { kind: Kind::Resistor, resistance: Some(exactly(10.0)), ..PART });
    let regulator = round.part("Boost", Part { kind: Kind::Regulator, ..PART });
    let [input, output, back] = ["IN", "OUT", "GND"].map(|name| round.pin(name, None, PIN));
    round.model.circuit.parts[regulator as usize].regulator = Some(Regulator {
        input,
        output,
        back,
        way: Way::Switching,
        volts: exactly(5.0),
        input_least: 2.0,
        input_most: None,
        dropout: None,
        efficiency_least: Some(0.8),
        own: exactly(0.001),
        current_most: None,
    });
    for (pin, into) in [("Boost GND", "Board j3"), ("R1 P", "Boost OUT"), ("R1 N", "Boost IN")] {
        round.seat(pin, into);
    }
    let said = |bench: &Making| match find(&bench.model.circuit) {
        Ok(found) => format!("{} islands", found.islands.len()),
        Err(circle) => format!("refused, fed from its own output: {}", circle.regulators.iter().map(|part| part_name(&bench.model, ROOT, *part)).collect::<Vec<_>>().join(", ")),
    };
    say(&mut out, format!("  a regulator that feeds itself through a resistor: {}", said(&round)));

    // The port's minus reaches the board by a wire, so the ground of the Pico is not held.
    for (has_capacitor, has_sensor) in [(false, true), (true, false), (true, true)] {
        let mut wired = Making::new();
        breadboard(&mut wired);
        pico(&mut wired, 0.35);
        port(&mut wired, "Supply", 0.25);
        wired.wire("WirePlus", 0.2);
        wired.wire("WireMinus", 0.2);
        for (pin, into) in [("WirePlus A", "Supply VBUS"), ("WirePlus B", "Pico VBUS"), ("WireMinus A", "Supply GND"), ("WireMinus B", "Pico GND38")] {
            wired.seat(pin, into);
        }
        if has_capacitor {
            wired.two_pins("C1", Part { kind: Kind::Capacitor, capacitance: Some(exactly(1e-4)), ..PART });
            wired.seat("C1 P", "Pico VSYS");
            wired.seat("C1 N", "Pico GND28");
        }
        if has_sensor {
            wired.two_pins("R1", Part { kind: Kind::Resistor, resistance: Some(exactly(1000.0)), ..PART });
            wired.seat("R1 P", "Pico P3V3");
            wired.seat("R1 N", "Pico AGND");
        }
        let has = match (has_capacitor, has_sensor) {
            (true, true) => "a capacitor on its supply and a resistor on its 3.3 V",
            (true, false) => "a capacitor on its supply",
            _ => "a resistor on its 3.3 V",
        };
        say(&mut out, format!("  a Pico whose ground comes by a wire, with {has}: {}", said(&wired)));
    }

    say(&mut out, "\nholes for a wire, on the bench without its three wires");
    let mut bare = first.clone();
    let is_wire = |pin: u32| circuit.parts[circuit.pins[pin as usize].part as usize].kind == Kind::Wire;
    bare.model.circuit.joins.retain(|join| !is_wire(join.a) && !is_wire(join.b));
    let sets = sets(&bare.model.circuit);
    for (one, other) in [("Pico GP15", "Servo SIG"), ("Pico VBUS", "Servo VCC"), ("Pico GND38", "Servo GND"), ("Pico GP14", "Pico GP16"), ("Pico VBUS", "Host VBUS")] {
        let mut places = bare.places.clone();
        ["SIG", "VCC", "GND"].into_iter().for_each(|pin| places[bare.at(&format!("Servo {pin}")) as usize] = Some([80.0, -20.0, 0.0]));
        let holes = holes_for_wire(&bare.model.circuit, &sets, &places, bare.at(one), bare.at(other));
        let said = holes.map_or_else(|_| "no room".to_owned(), |holes| holes.map(|pin| pin_name(&bare.model, ROOT, pin)).join(" to "));
        say(&mut out, format!("  {one} to {other}: {said}"));
    }
    out
}

fn main() -> ExitCode {
    let found = worked();
    if std::env::args().any(|word| word == "--write") {
        let path = concat!(env!("CARGO_MANIFEST_DIR"), "/examples/electronics_bench.txt");
        return match std::fs::write(path, found) {
            Ok(()) => ExitCode::SUCCESS,
            Err(error) => {
                eprintln!("{path}: {error}");
                ExitCode::FAILURE
            }
        };
    }
    print!("{found}");
    let kept = include_str!("electronics_bench.txt");
    if found == kept {
        return ExitCode::SUCCESS;
    }
    for (line, (now, before)) in found.lines().zip(kept.lines()).enumerate().filter(|(_, (now, before))| now != before) {
        eprintln!("line {}:\n  kept {before}\n  now  {now}", line + 1);
    }
    eprintln!("This is not what examples/electronics_bench.txt keeps.");
    ExitCode::FAILURE
}
