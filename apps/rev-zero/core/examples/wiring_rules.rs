//! The rules of wiring on circuits that are known, and the bound of the volts against exact answers.
//!
//! `cargo run --release --example wiring_rules` builds each circuit of the list below, asks the rules that ship, and fails when
//! one that must fail passes, when another rule fails with it, or when a line differs from `wiring_rules.txt`, which has the
//! sentences and the numbers. Then it makes small circuits that look like chance and are the same every time, solves each
//! over fractions in its declared states, and fails when a metal is ever outside what `bounds` said of it.
//!
//! `--write` writes the kept lines anew. `-- 20000 7` makes so many circuits, from another start.

use std::collections::{BTreeMap, BTreeSet};
use std::fmt::Write as _;
use std::process::ExitCode;

use dashu_ratio::RBig;
use rev_zero_core::electronics::circuit::*;
use rev_zero_core::electronics::wiring_rules::{Names, RULES, bounds, rule, safety, sentence, takes_at_rail};
use rev_zero_core::electronics::{find, rule_stands};

const KEPT: &str = include_str!("wiring_rules.txt");
const KEPT_AT: &str = concat!(env!("CARGO_MANIFEST_DIR"), "/examples/wiring_rules.txt");

// ---- Making a circuit

fn number(value: f64) -> Number {
    between(value, value, value)
}

fn between(least: f64, value: f64, most: f64) -> Number {
    Number { least, value, most, is_assumed: false }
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
    kind: Kind::Breadboard,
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

/// A circuit while it is made, with what a person calls its parts and pins.
#[derive(Clone)]
struct Made {
    circuit: Circuit,
    parts: Vec<String>,
    pins: Vec<String>,
}

/// The servo's pins.
#[derive(Clone, Copy)]
struct Servo {
    brown: u32,
    red: u32,
    orange: u32,
}

impl Made {
    fn new() -> Self {
        let circuit = Circuit { schema: 1, parts: vec![], pins: vec![], joins: vec![], nets: vec![], channels: vec![], ground: None };
        Made { circuit, parts: vec![], pins: vec![] }
    }

    /// Adds a part whose pins have these names, and gives its first pin. What a part names of its own pins, `fill` is told by
    /// that pin.
    fn add(&mut self, name: &str, pins: &[(&str, Pin)], fill: impl FnOnce(u32) -> Part) -> u32 {
        let (at, first) = (self.circuit.parts.len() as u32, self.circuit.pins.len() as u32);
        self.circuit.parts.push(Part { first_pin: first, pins: pins.len() as u32, ..fill(first) });
        self.parts.push(name.to_string());
        for (pin, what) in pins {
            self.circuit.pins.push(Pin { part: at, ..*what });
            self.pins.push(if pin.is_empty() { name.to_string() } else { format!("{name}'s {pin}") });
        }
        first
    }

    fn seat(&mut self, a: u32, b: u32) {
        self.circuit.joins.push(Join { a, b, by: By::Seat });
    }

    fn inside(&mut self, a: u32, b: u32) {
        self.circuit.joins.push(Join { a, b, by: By::Inside });
    }

    /// A part of two pins between two others.
    fn two(&mut self, name: &str, part: Part, a: u32, b: u32) -> u32 {
        let first = self.add(name, &[("first leg", PIN), ("second leg", PIN)], |_| part);
        self.seat(first, a);
        self.seat(first + 1, b);
        first
    }

    fn wire(&mut self, a: u32, b: u32) -> u32 {
        self.two("a jumper", Part { kind: Kind::Wire, wire: Some((1.3e-7, 0.2)), ..PART }, a, b)
    }

    fn source(&mut self, name: &str, volts: Number, ohms: Number, plus: u32, minus: u32) -> u32 {
        let pins = [("plus", Pin { role: Role::PowerOut, ..PIN }), ("minus", Pin { role: Role::Ground, ..PIN })];
        let first = self.add(name, &pins, |first| {
            let source = Source { plus: first, minus: first + 1, volts, current_most: None, resistance: ohms, is_present: true };
            Part { kind: Kind::Source, source: Some(source), ..PART }
        });
        self.seat(first, plus);
        self.seat(first + 1, minus);
        first
    }

    /// Takes out whatever is plugged into this pin, or it into something.
    fn unplug(&mut self, pin: u32) {
        self.circuit.joins.retain(|join| join.by != By::Seat || (join.a != pin && join.b != pin));
    }

    /// What touches what, as `sets` of `protocol/wiring.rs` has it.
    fn sets(&self) -> Sets {
        let joins = self.circuit.joins.iter().map(|join| (join.a, join.b));
        let wires = self.circuit.parts.iter().filter(|part| part.kind == Kind::Wire).map(|part| (part.first_pin, part.first_pin + 1));
        let metal = numbered(self.circuit.pins.len(), joins.clone());
        Sets { touch: numbered(self.circuit.pins.len(), joins.chain(wires)), metal }
    }

    fn laws(&self) -> Vec<Law> {
        (0..self.circuit.parts.len() as u32).flat_map(|part| laws(&self.circuit, part)).collect()
    }
}

/// The class of each of so many things, numbered from nought in the order of their first members.
fn numbered(count: usize, joins: impl Iterator<Item = (u32, u32)>) -> Vec<u32> {
    let mut group: Vec<usize> = (0..count).collect();
    let root = |group: &[usize], mut at: usize| {
        while group[at] != at {
            at = group[at];
        }
        at
    };
    for (a, b) in joins {
        let (a, b) = (root(&group, a as usize), root(&group, b as usize));
        group[a.max(b)] = a.min(b);
    }
    let mut numbers: BTreeMap<usize, u32> = BTreeMap::new();
    (0..count)
        .map(|at| {
            let next = numbers.len() as u32;
            *numbers.entry(root(&group, at)).or_insert(next)
        })
        .collect()
}

// ---- The worked example of the charter: a Pico W on a breadboard, a servo, three jumpers and a capacitor

const ROWS: u32 = 63;

/// A hole of the board by its column, `a` to `j`, and its row from 1. The board is the first part.
fn hole(column: char, row: u32) -> u32 {
    (row - 1) * 10 + (column as u32 - 'a' as u32)
}

#[derive(Clone)]
struct Bench {
    made: Made,
    /// The Pico's pins by their numbers, from 1. After the 40 come the two of its socket.
    pico: u32,
    host: u32,
    servo: Servo,
    capacitor: u32,
    /// The orange, the red and the brown wire.
    wires: [u32; 3],
}

fn servo_pins() -> [(&'static str, Pin); 3] {
    let survives = [Some(-0.3), Some(6.5)];
    [
        ("brown wire", Pin { role: Role::Ground, number: Some(1), ..PIN }),
        ("red wire", Pin { role: Role::PowerIn, number: Some(2), survives, ..PIN }),
        ("orange wire", Pin { role: Role::Input, number: Some(3), survives, leak: Some(1e-4), reads_high: Some(2.4), reads_low: Some(0.8), ..PIN }),
    ]
}

fn servo_part(first: u32, idle: Number, stall: Number) -> Part {
    let actuator = Actuator {
        joint: 0,
        signal: first + 2,
        supply: first + 1,
        back: first,
        pulse: [0.0005, 0.0024],
        period: [0.01, 0.03],
        angle: [0.0, std::f64::consts::PI],
        speed_most: 10.5,
        torque_stall: number(0.176),
        current_idle: idle,
        current_stall: stall,
    };
    Part { kind: Kind::Servo, actuator: Some(actuator), ..PART }
}

impl Bench {
    fn pin(&self, number: u32) -> u32 {
        self.pico + number - 1
    }

    fn new() -> Self {
        let mut made = Made::new();
        // Holes a1 to j63, then four rails of 50.
        let holes: Vec<(String, Pin)> = (0..830u32)
            .map(|at| if at < ROWS * 10 { format!("hole {}{}", char::from(b'a' + (at % 10) as u8), at / 10 + 1) } else { format!("rail hole {}", at - ROWS * 10 + 1) })
            .map(|name| (name, PIN))
            .collect();
        let holes: Vec<(&str, Pin)> = holes.iter().map(|(name, pin)| (name.as_str(), *pin)).collect();
        made.add("the breadboard", &holes, |_| Part { kind: Kind::Breadboard, ..PART });
        for at in 0..830u32 {
            let strip = if at < ROWS * 10 { 5 } else { 50 };
            if at % strip != strip - 1 {
                made.inside(at, at + 1);
            }
        }
        let pico = pico(&mut made);
        for number in 1..=40 {
            made.seat(pico + number - 1, if number <= 20 { hole('c', number) } else { hole('h', 41 - number) });
        }
        let host = made.source("the port", between(4.4, 5.0, 5.25), number(0.25), pico + 40, pico + 41);
        let brown = made.add("the servo", &servo_pins(), |first| servo_part(first, number(0.01), number(0.65)));
        let servo = Servo { brown, red: brown + 1, orange: brown + 2 };
        let farads = between(0.000376, 0.00047, 0.000564);
        let capacitor = made.two("C1", Part { kind: Kind::Capacitor, capacitance: Some(farads), is_polarised: true, ..PART }, hole('i', 1), hole('i', 3));
        let wires = [made.wire(hole('a', 20), servo.orange), made.wire(hole('j', 1), servo.red), made.wire(hole('j', 3), servo.brown)];
        made.circuit.channels.push(Channel { controller: 1, pin: pico + 19, kind: ChannelKind::Pwm, period: Some(0.02), unarmed: Unarmed::Low });
        made.circuit.ground = Some(host + 1);
        let net = |pins: Vec<u32>, role| Net { pins, role, volts: None };
        made.circuit.nets = vec![
            net(vec![host + 1, pico + 37, servo.brown, capacitor + 1], NetRole::Ground),
            net(vec![host, pico + 39, servo.red, capacitor], NetRole::Power),
            net(vec![pico + 19, servo.orange], NetRole::Signal),
        ];
        Bench { made, pico, host, servo, capacitor, wires }
    }

    /// The red wire goes to the 3.3 V pin through a part, by way of an empty row of the board.
    fn red_through(part: Part) -> Self {
        let mut bench = Bench::new();
        bench.made.unplug(bench.wires[1]);
        bench.made.seat(bench.wires[1], hole('a', 40));
        let three = bench.pin(36);
        bench.made.two("a part between", part, three, hole('b', 40));
        bench
    }

    /// The servo with a supply of its own, whose minus a jumper joins to the Pico's ground.
    fn own_supply(volts: f64) -> Self {
        let mut bench = Bench::new();
        bench.made.unplug(bench.wires[1]);
        bench.made.unplug(bench.wires[2]);
        bench.made.seat(bench.wires[1], hole('a', 50));
        bench.made.seat(bench.wires[2], hole('a', 51));
        bench.made.source("the servo's supply", between(volts * 0.95, volts, volts * 1.05), number(0.1), hole('b', 50), hole('b', 51));
        let ground = bench.pin(38);
        bench.made.wire(hole('c', 51), ground);
        bench
    }
}

/// A Pico W: its pins by their numbers, its diode, its regulator and what it joins inside.
fn pico(made: &mut Made) -> u32 {
    const LABELS: &str = "GP0 GP1 GND GP2 GP3 GP4 GP5 GND GP6 GP7 GP8 GP9 GND GP10 GP11 GP12 GP13 GND GP14 GP15 GP16 GP17 GND GP18 GP19 GP20 GP21 GND GP22 RUN GP26 GP27 AGND GP28 ADC_VREF 3V3 3V3_EN GND VSYS VBUS";
    let first = made.circuit.pins.len() as u32;
    let mut pins: Vec<(&str, Pin)> = LABELS.split(' ').zip(1..).map(|(label, number)| (label, Pin { number: Some(number), ..PIN })).collect();
    for (label, pin) in &mut pins {
        if let Some(gpio) = label.strip_prefix("GP") {
            *pin = Pin {
                role: Role::Bidirectional,
                gpio: gpio.parse().ok(),
                domain: Some(first + 35),
                survives: [Some(-0.5), Some(3.8)],
                reads_high: Some(2.0),
                reads_low: Some(0.8),
                gives_high: Some(2.62),
                gives_low: Some(0.5),
                out_resistance: Some(number(40.0)),
                capacitance: Some(number(5e-12)),
                current_most: Some(0.012),
                ..*pin
            };
        }
        match *label {
            "GND" | "AGND" => pin.role = Role::Ground,
            "RUN" | "3V3_EN" => (pin.role, pin.pull, pin.pull_resistance) = (Role::Input, Pull::Up, Some(number(1e5))),
            "3V3" => (pin.role, pin.is_logic_supply, pin.survives[1]) = (Role::Power, true, Some(3.63)),
            "VSYS" => (pin.role, pin.survives[1]) = (Role::PowerIn, Some(5.5)),
            "VBUS" => (pin.role, pin.survives[1]) = (Role::Power, Some(5.5)),
            _ => {}
        }
    }
    pins.push(("socket's 5 V", Pin { role: Role::PowerIn, survives: [None, Some(5.5)], ..PIN }));
    pins.push(("socket's ground", Pin { role: Role::Ground, ..PIN }));
    let at = made.circuit.parts.len() as u32;
    made.add("the Pico", &pins, |first| Part { kind: Kind::Module, supply: Some(first + 38), back: Some(first + 37), draw: Some([0.05, 0.35]), pins_current_most: Some(0.05), seated_in: Some(0), ..PART });
    let diode = Part { kind: Kind::Diode, inside: Some(at), forward: Some((between(0.0, 0.35, 0.35), 1.0)), ..PART };
    let diode = made.add("the Pico's diode", &[("plus", PIN), ("minus", PIN)], |_| diode);
    let regulator = regulator(made, "the Pico's regulator", Some(at), number(3.3));
    for (place, (label, _)) in pins.iter().enumerate() {
        if ["GND", "AGND", "socket's ground"].contains(label) {
            made.inside(first + place as u32, regulator + 2);
        }
    }
    for (a, b) in [(39, first + 40), (39, diode), (38, diode + 1), (38, regulator), (35, regulator + 1)] {
        made.inside(first + a, b);
    }
    first
}

/// A regulator: its input, its output and its return.
fn regulator(made: &mut Made, name: &str, inside: Option<u32>, volts: Number) -> u32 {
    let pins = [
        ("input", Pin { role: Role::PowerIn, ..PIN }),
        ("output", Pin { role: Role::PowerOut, ..PIN }),
        ("return", Pin { role: Role::Ground, ..PIN }),
    ];
    made.add(name, &pins, |first| {
        let regulator = Regulator {
            input: first,
            output: first + 1,
            back: first + 2,
            way: Way::Switching,
            volts,
            input_least: 1.8,
            input_most: None,
            dropout: None,
            efficiency_least: Some(0.8),
            own: number(0.0),
            current_most: Some(0.3),
        };
        Part { kind: Kind::Regulator, inside, regulator: Some(regulator), ..PART }
    })
}

fn resistor(ohms: f64) -> Part {
    Part { kind: Kind::Resistor, resistance: Some(number(ohms)), ..PART }
}

fn diode(kind: Kind) -> Part {
    Part { kind, forward: Some((between(0.0, 0.7, 0.7), 0.02)), ..PART }
}

fn switch(kind: Kind, is_closed: bool) -> Part {
    Part { kind, is_closed, ..PART }
}

// ---- The circuits that are known

struct Case {
    name: &'static str,
    made: Made,
    /// The rules that must fail, and those that must say "not known". Every other must pass.
    fails: &'static [Rule],
    unknown: &'static [Rule],
    /// Pins whose bound is printed.
    shown: Vec<u32>,
}

fn cases() -> Vec<Case> {
    use Rule::*;
    let mut all: Vec<Case> = Vec::new();
    let mut case = |name, made: &Made, fails, unknown| all.push(Case { name, made: made.clone(), fails, unknown, shown: vec![] });
    let bench = Bench::new;

    case("The worked example", &bench().made, &[], &[]);

    // One for each rule, which breaks that rule and no other.
    let mut one = bench();
    let (from, to) = (one.pin(19), one.pin(20));
    one.made.wire(from, to);
    one.made.circuit.channels.push(Channel { controller: 1, pin: from, kind: ChannelKind::Level, period: None, unarmed: Unarmed::Low });
    case("Two pins that a program drives, on one wire", &one.made, &[OneDriver, PinCurrent], &[]);

    let sensor = |bench: &mut Bench, pins: &[(&str, Pin)], supply: Option<u32>, back: u32| {
        let first = bench.made.add("the sensor", pins, |first| Part { kind: Kind::Sensor, supply: Some(first), back: Some(first + 1), draw: Some([0.0, 0.01]), ..PART });
        if let Some(supply) = supply {
            bench.made.seat(first, supply);
        }
        bench.made.seat(first + 1, back);
        first
    };
    let plain = [("supply", Pin { role: Role::PowerIn, ..PIN }), ("return", Pin { role: Role::Ground, ..PIN })];
    let mut one = bench();
    sensor(&mut one, &plain, None, hole('g', 3));
    case("A sensor whose supply goes nowhere", &one.made, &[Fed], &[]);

    let mut one = bench();
    one.made.unplug(one.wires[0]);
    one.made.unplug(one.wires[0] + 1);
    case("The orange wire out", &one.made, &[Driven], &[]);

    let mut one = bench();
    let pins = [plain[0], plain[1], ("free pin", Pin { role: Role::NoConnect, ..PIN })];
    let first = sensor(&mut one, &pins, Some(hole('g', 1)), hole('g', 3));
    one.made.seat(first + 2, hole('a', 60));
    case("A pin that stays free, in a row of its own", &one.made, &[], &[]);
    one.made.wire(hole('b', 60), hole('f', 1));
    case("A pin that must stay free, on a jumper", &one.made, &[LeftAlone], &[]);

    let mut one = bench();
    one.made.unplug(one.capacitor);
    one.made.unplug(one.capacitor + 1);
    one.made.seat(one.capacitor, hole('i', 3));
    one.made.seat(one.capacitor + 1, hole('i', 1));
    case("The capacitor turned round", &one.made, &[RightWay], &[]);

    let mut one = bench();
    one.made.circuit.pins[one.servo.orange as usize].reads_high = None;
    case("A servo that does not say what it reads as high", &one.made, &[LevelsKnown], &[]);

    let mut one = bench();
    one.made.unplug(one.pin(1));
    case("The Pico's first pin beside its hole", &one.made, &[Seated], &[]);

    let mut one = bench();
    one.made.circuit.channels[0].unarmed = Unarmed::Open;
    case("The signal left open while the board may not move", &one.made, &[UnarmedHeld], &[Survives]);
    one.made.two("a resistor", resistor(1e3), hole('b', 20), hole('g', 3));
    case("The same with 1,000 ohms to the ground", &one.made, &[], &[]);

    let mut one = bench();
    let three = one.pin(36);
    one.made.unplug(one.wires[1]);
    one.made.seat(one.wires[1], three);
    case("The red wire on 3.3 V", &one.made, &[LogicSupply], &[]);

    let mut one = bench();
    one.made.unplug(one.wires[2]);
    one.made.unplug(one.wires[2] + 1);
    case("The brown wire out", &one.made, &[OneGround], &[Survives]);
    one.made.circuit.nets.clear();
    case("The brown wire out, where nobody wrote what is meant", &one.made, &[OneGround], &[Survives]);

    let mut one = bench();
    let pins = [plain[0], plain[1], ("pad", Pin { role: Role::Input, survives: [Some(-0.3), Some(3.8)], ..PIN })];
    let first = sensor(&mut one, &pins, Some(hole('g', 1)), hole('g', 3));
    one.made.seat(first + 2, hole('f', 1));
    case("A pad that survives 3.8 V on 5 V", &one.made, &[Survives], &[]);

    let mut one = bench();
    one.made.source("a big supply", number(30.0), number(0.5), hole('a', 60), hole('g', 3));
    case("A supply of 30 V", &one.made, &[LowVoltage], &[]);

    // What the pins of a chip carry: each alone, and all of them together.
    case("Eight lamps on eight pins, each behind 100 ohms", &lamps(8, 100.0, false).made, &[PinCurrent], &[]);
    // What a lamp gives back into the regulator is not worked out, so nobody knows that the 3.3 V stand.
    case("The same, with the lamps between the pins and 3.3 V", &lamps(8, 100.0, true).made, &[], &[PinCurrent]);
    // What a lamp keeps is stated at one current only, so without it 8.9 mA each are 71 together.
    case("The same behind 330 ohms", &lamps(8, 330.0, false).made, &[], &[PinCurrent]);
    case("The same behind 560 ohms", &lamps(8, 560.0, false).made, &[], &[]);
    case("One lamp with nothing before it", &lamps(1, 0.0, false).made, &[PinCurrent], &[]);
    let mut one = lamps(1, 330.0, false);
    one.made.circuit.pins[one.pico as usize].current_most = None;
    case("A lamp on a pin that does not say what it may carry", &one.made, &[], &[PinCurrent]);
    let mut one = bench();
    for pin in &mut one.made.circuit.pins {
        pin.current_most = None;
    }
    one.made.unplug(one.wires[0]);
    one.made.unplug(one.wires[0] + 1);
    case("No pin says what it may carry, and none has anything on it", &one.made, &[Driven], &[]);

    // More of the rules of safety.
    let mut one = bench();
    one.made.source("a battery", number(12.5), number(0.5), hole('a', 60), hole('g', 3));
    one.made.source("another battery", number(12.5), number(0.5), hole('a', 61), hole('b', 60));
    case("Two batteries of 12.5 V, one on the other", &one.made, &[LowVoltage], &[]);

    case("The red wire on 3.3 V behind an open switch", &Bench::red_through(switch(Kind::Switch, false)).made, &[Fed, LogicSupply], &[Survives]);
    case("The same with the switch closed", &Bench::red_through(switch(Kind::Switch, true)).made, &[LogicSupply], &[Survives]);
    case("The red wire on 3.3 V behind a button", &Bench::red_through(switch(Kind::Button, false)).made, &[Fed, LogicSupply], &[Survives]);
    case("The red wire on 3.3 V behind a fuse", &Bench::red_through(Part { kind: Kind::Fuse, ..resistor(0.1) }).made, &[LogicSupply], &[]);
    case("The red wire on 3.3 V behind a resistor", &Bench::red_through(resistor(1.0)).made, &[LogicSupply], &[]);
    case("The red wire on 3.3 V behind a lamp", &Bench::red_through(diode(Kind::Led)).made, &[Fed, LogicSupply], &[]);
    // Turned so that it lets the current through, a diode has its plus on the 3.3 V.
    case("The red wire on 3.3 V behind a diode", &Bench::red_through(diode(Kind::Diode)).made, &[LogicSupply], &[]);
    let coil = Part { kind: Kind::Inductor, inductance: Some(number(1e-3)), series_resistance: Some(number(0.5)), ..PART };
    case("The red wire on 3.3 V behind a coil", &Bench::red_through(coil).made, &[LogicSupply], &[Survives, LowVoltage]);

    let mut one = Bench::red_through(resistor(1.0));
    let last = one.made.circuit.parts.len() - 1;
    one.made.circuit.parts.remove(last);
    one.made.parts.remove(last);
    let first = one.made.circuit.pins.len() as u32 - 2;
    one.made.circuit.pins.truncate(first as usize);
    one.made.pins.truncate(first as usize);
    one.made.circuit.joins.retain(|join| join.a < first && join.b < first);
    let legs = one.made.add("a transistor", &[("first leg", PIN), ("second leg", PIN), ("third leg", PIN)], |_| Part { kind: Kind::Transistor, ..PART });
    let three = one.pin(36);
    one.made.seat(legs, three);
    one.made.seat(legs + 1, hole('a', 45));
    one.made.seat(legs + 2, hole('b', 40));
    case("The red wire on 3.3 V behind a transistor", &one.made, &[Fed], &[LogicSupply, Survives, LowVoltage]);

    let mut one = bench();
    let two = one.pin(5);
    one.made.unplug(one.wires[1]);
    one.made.seat(one.wires[1], two);
    one.made.circuit.channels.push(Channel { controller: 1, pin: two, kind: ChannelKind::Level, period: None, unarmed: Unarmed::High });
    case("The red wire on a pin that gives a signal", &one.made, &[Fed, LogicSupply], &[PinCurrent]);

    // An indicator lamp on each supply joins neither to the other.
    let mut one = bench();
    let three = one.pin(36);
    for (at, row) in [(hole('g', 1), 55), (three, 56)] {
        one.made.two("a resistor", resistor(1000.0), at, hole('a', row));
        one.made.two("a lamp", diode(Kind::Led), hole('b', row), hole('g', 3));
    }
    case("A lamp on 5 V and one on 3.3 V", &one.made, &[], &[]);

    // X2 of the third review, and its like.
    let mut one = bench();
    let three = one.pin(36);
    one.made.wire(hole('g', 1), three);
    case("A jumper from 5 V to the Pico's 3.3 V pin", &one.made, &[OneDriver, LogicSupply, Survives], &[]);
    for wire in one.wires {
        one.made.unplug(wire);
        one.made.unplug(wire + 1);
    }
    one.made.circuit.parts.retain(|part| part.kind != Kind::Servo);
    one.made.parts.retain(|name| name != "the servo");
    case("The same with no servo", &no_loose_pins(&one.made), &[OneDriver, Survives], &[]);
    let mut one = bench();
    let signal = one.pin(20);
    one.made.wire(hole('g', 1), signal);
    case("A jumper from 5 V to GP15", &one.made, &[OneDriver, PinCurrent, Survives], &[]);

    let mut one = bench();
    let coil = Part { kind: Kind::Inductor, inductance: Some(number(1e-3)), series_resistance: Some(number(0.5)), ..PART };
    one.made.two("a coil", coil, hole('g', 2), one.servo.red);
    case("A coil between the Pico's supply and the servo's", &one.made, &[], &[Survives, LowVoltage]);

    let mut one = bench();
    one.made.unplug(one.wires[1]);
    one.made.unplug(one.wires[1] + 1);
    case("The red wire out", &one.made, &[Fed], &[]);

    let mut one = bench();
    one.made.circuit.joins.retain(|join| join.by == By::Inside);
    one.made.circuit.parts.retain(|part| part.kind != Kind::Wire);
    one.made.parts.retain(|name| name != "a jumper");
    one.made.circuit.parts[1].seated_in = None;
    case("Written, and nothing plugged in", &no_loose_pins(&one.made), &[Fed, Driven], &[LogicSupply, OneGround, Survives, LowVoltage]);

    // A servo with a supply of its own.
    let one = Bench::own_supply(5.0);
    case("The servo on 5 V of its own", &one.made, &[], &[]);
    let one = Bench::own_supply(6.2);
    case("The servo on 6.2 V of its own", &one.made, &[Survives], &[]);
    let mut one = Bench::own_supply(5.0);
    one.made.two("C2", Part { kind: Kind::Capacitor, capacitance: Some(number(1e-3)), is_polarised: true, ..PART }, hole('d', 50), hole('d', 51));
    case("The same on 5 V with a capacitor across it", &one.made, &[], &[]);
    let mut one = Bench::own_supply(5.0);
    one.made.two("a resistor", resistor(1000.0), hole('d', 50), hole('d', 51));
    case("The same with a resistor across it", &one.made, &[], &[Survives, LowVoltage]);
    let mut one = Bench::own_supply(5.0);
    let jumper = one.made.circuit.pins.len() as u32 - 2;
    one.made.unplug(jumper);
    case("The same with its minus joined to nothing", &one.made, &[OneGround], &[Survives, LowVoltage]);

    case("X1 of the review: a switch beside 1,000 ohms, open in the file", &beside_a_switch(false), &[Survives], &[]);
    case("X1 with the switch closed", &beside_a_switch(true), &[Survives], &[]);
    case("X3 of the review: a driven pin through a capacitor", &through_a_capacitor(), &[LevelsKnown], &[Survives]);
    case("A pad behind a diode, with nothing to draw it down", &behind_a_diode(), &[Driven], &[Survives]);
    // B1 of the fourth review: what hangs on the rail does so only while the module is fed.
    case("A sensor whose return is on the rail of a module", &into_the_rail(None, 0.001), &[], &[]);
    case("The same with an open switch before the module", &into_the_rail(Some(switch(Kind::Switch, false)), 0.001), &[Fed], &[Survives, LowVoltage]);
    case("The same with that switch closed", &into_the_rail(Some(switch(Kind::Switch, true)), 0.001), &[], &[Survives, LowVoltage]);
    case("The same with 1,000 ohms before the module", &into_the_rail(Some(resistor(1000.0)), 0.001), &[], &[Survives, LowVoltage]);
    // M2: 22 mA hangs on the rail for the 50 that the module takes.
    case("A sensor of 21 mA whose return is on the rail", &into_the_rail(None, 0.021), &[], &[]);
    case("A sensor of 23 mA whose return is on the rail", &into_the_rail(None, 0.023), &[], &[Survives, LowVoltage]);
    let mut one = bench();
    let three = one.pin(36);
    one.made.two("a capacitor", Part { kind: Kind::Capacitor, capacitance: Some(number(1e-7)), ..PART }, three, hole('g', 3));
    case("A capacitor from the 3.3 V pin to the ground", &one.made, &[], &[]);
    // A bound of the worked example and of the servo's own supply is printed for its pins.
    let one = bench();
    for case in &mut all {
        if ["The worked example", "The servo on 5 V of its own"].contains(&case.name) {
            case.shown = vec![one.host, one.pin(40), one.pin(39), one.pin(36), one.pin(20), one.servo.red, one.servo.orange, one.servo.brown];
        }
        // It starts empty, so the red wire starts at nought.
        if case.name == "The same on 5 V with a capacitor across it" {
            case.shown = vec![one.servo.red];
        }
    }
    all
}

/// The worked example with lamps on the Pico's first pins, which a program drives: each behind a resistor, to the ground or to
/// 3.3 V.
fn lamps(count: usize, ohms: f64, to_three: bool) -> Bench {
    let mut one = Bench::new();
    let lamp = Part { kind: Kind::Led, forward: Some((between(1.8, 2.0, 2.2), 0.02)), ..PART };
    let end = one.pin(if to_three { 36 } else { 38 });
    for (number, row) in [1, 2, 4, 5, 6, 7, 9, 10].into_iter().zip(30..).take(count) {
        let pin = one.pin(number);
        one.made.two("a resistor", resistor(ohms), pin, hole('a', row));
        let (plus, minus) = if to_three { (end, hole('b', row)) } else { (hole('b', row), end) };
        one.made.two("a lamp", lamp, plus, minus);
        one.made.circuit.channels.push(Channel { controller: 1, pin, kind: ChannelKind::Level, period: None, unarmed: Unarmed::Low });
    }
    one
}

/// The same circuit without the pins of parts that were taken out: every list is made anew.
fn no_loose_pins(made: &Made) -> Made {
    let circuit = &made.circuit;
    let mut place: BTreeMap<u32, u32> = BTreeMap::new();
    let mut new = Made { circuit: circuit.clone(), parts: made.parts.clone(), pins: vec![] };
    new.circuit.pins.clear();
    for (at, part) in circuit.parts.iter().enumerate() {
        new.circuit.parts[at].first_pin = new.circuit.pins.len() as u32;
        for pin in part.first_pin..part.first_pin + part.pins {
            place.insert(pin, new.circuit.pins.len() as u32);
            new.circuit.pins.push(Pin { part: at as u32, ..circuit.pins[pin as usize] });
            new.pins.push(made.pins[pin as usize].clone());
        }
    }
    let to = |pin: u32| place[&pin];
    for pin in &mut new.circuit.pins {
        pin.domain = pin.domain.map(to);
    }
    // No part after one that is taken out is inside another, and none names a part but the Pico's own.
    for part in &mut new.circuit.parts {
        (part.supply, part.back) = (part.supply.map(to), part.back.map(to));
        part.source = part.source.map(|source| Source { plus: to(source.plus), minus: to(source.minus), ..source });
        part.regulator = part.regulator.map(|one| Regulator { input: to(one.input), output: to(one.output), back: to(one.back), ..one });
        part.actuator = part.actuator.map(|one| Actuator { signal: to(one.signal), supply: to(one.supply), back: to(one.back), ..one });
    }
    new.circuit.joins = circuit.joins.iter().map(|join| Join { a: to(join.a), b: to(join.b), ..*join }).collect();
    new.circuit.ground = circuit.ground.map(to);
    for channel in &mut new.circuit.channels {
        channel.pin = to(channel.pin);
    }
    new.circuit.nets.retain(|net| net.pins.iter().all(|pin| place.contains_key(pin)));
    for net in &mut new.circuit.nets {
        net.pins.iter_mut().for_each(|pin| *pin = to(*pin));
    }
    new
}

/// A chip with a supply, a return and one more pin.
fn chip(made: &mut Made, name: &str, pin: Pin, at: [u32; 3], draw: [f64; 2]) -> u32 {
    let pins = [("supply", Pin { role: Role::PowerIn, ..PIN }), ("return", Pin { role: Role::Ground, ..PIN }), ("pad", pin)];
    let first = made.add(name, &pins, |first| Part { kind: Kind::Chip, supply: Some(first), back: Some(first + 1), draw: Some(draw), ..PART });
    for (place, to) in (first..).zip(at) {
        made.seat(place, to);
    }
    first
}

fn row(made: &mut Made, count: usize) {
    made.add("the row", &vec![("hole", PIN); count], |_| Part { kind: Kind::Connector, ..PART });
}

fn beside_a_switch(is_closed: bool) -> Made {
    let mut made = Made::new();
    row(&mut made, 3);
    let source = made.source("the supply", number(5.0), number(0.0), 1, 0);
    let first = made.add("the sensor", &[("supply", Pin { role: Role::PowerIn, ..PIN }), ("return", PIN)], |first| Part {
        kind: Kind::Sensor,
        supply: Some(first),
        back: Some(first + 1),
        draw: Some([0.02, 0.02]),
        ..PART
    });
    made.seat(first, 1);
    made.seat(first + 1, 2);
    made.two("a switch", switch(Kind::Switch, is_closed), 2, 0);
    made.two("a resistor", resistor(1000.0), 2, 0);
    chip(&mut made, "the chip", Pin { role: Role::Input, survives: [Some(-0.3), Some(3.8)], ..PIN }, [1, 0, 2], [0.0, 0.01]);
    made.circuit.ground = Some(source + 1);
    made
}

fn through_a_capacitor() -> Made {
    let mut made = Made::new();
    row(&mut made, 4);
    let source = made.source("the supply", number(3.3), number(0.0), 1, 0);
    let giver = Pin { role: Role::Output, domain: Some(source), out_resistance: Some(number(40.0)), ..PIN };
    let first = chip(&mut made, "the board", giver, [1, 0, 2], [0.0, 0.01]);
    made.two("a capacitor", Part { kind: Kind::Capacitor, capacitance: Some(number(1e-7)), ..PART }, 2, 3);
    made.two("a resistor", resistor(1e4), 3, 1);
    chip(&mut made, "the chip", Pin { role: Role::Input, survives: [Some(-0.3), Some(3.8)], ..PIN }, [1, 0, 3], [0.0, 0.01]);
    // A pin beside the driven one, whose chip does not say what it reads.
    chip(&mut made, "another chip", Pin { role: Role::Input, ..PIN }, [1, 0, 2], [0.0, 0.01]);
    made.circuit.channels.push(Channel { controller: 2, pin: first + 2, kind: ChannelKind::Level, period: None, unarmed: Unarmed::Low });
    made.circuit.ground = Some(source + 1);
    made
}

/// A module with a rail of its own on 5 V, behind a part or not, and a sensor on the 5 V whose return is on that rail.
fn into_the_rail(before: Option<Part>, amperes: f64) -> Made {
    let mut made = Made::new();
    row(&mut made, 5);
    let source = made.source("the supply", number(5.0), number(0.0), 1, 0);
    let at = made.circuit.parts.len() as u32;
    let pins = [
        ("supply", Pin { role: Role::PowerIn, survives: [None, Some(5.5)], ..PIN }),
        ("return", Pin { role: Role::Ground, ..PIN }),
        ("rail", Pin { role: Role::Power, survives: [None, Some(3.63)], ..PIN }),
    ];
    let module = made.add("the module", &pins, |first| Part { kind: Kind::Module, supply: Some(first), back: Some(first + 1), draw: Some([0.05, 0.35]), ..PART });
    let regulator = regulator(&mut made, "its regulator", Some(at), number(3.3));
    for place in 0..3 {
        made.inside(module + place, regulator + [0, 2, 1][place as usize]);
    }
    for (place, to) in (module..).zip([if before.is_some() { 2 } else { 1 }, 0, 3]) {
        made.seat(place, to);
    }
    if let Some(part) = before {
        made.two("a part before it", part, 1, 2);
    }
    let pins = [("supply", Pin { role: Role::PowerIn, ..PIN }), ("return", PIN)];
    let sensor = made.add("the sensor", &pins, |first| Part { kind: Kind::Sensor, supply: Some(first), back: Some(first + 1), draw: Some([0.0, amperes]), ..PART });
    made.seat(sensor, 1);
    made.seat(sensor + 1, 4);
    made.two("a resistor", resistor(100.0), 4, 3);
    made.circuit.ground = Some(source + 1);
    made
}

/// A diode keeps the pad from standing below the supply and says nothing of how far above it can stand.
fn behind_a_diode() -> Made {
    let mut made = Made::new();
    row(&mut made, 3);
    let source = made.source("the supply", number(5.0), number(0.0), 1, 0);
    made.two("a diode", diode(Kind::Diode), 1, 2);
    chip(&mut made, "the chip", Pin { role: Role::Input, survives: [Some(-0.3), Some(5.5)], ..PIN }, [1, 0, 2], [0.0, 0.01]);
    made.circuit.ground = Some(source + 1);
    made
}

/// Asks every rule about every known circuit. Gives the lines, and how many answers are not what they must be.
fn known() -> (String, usize) {
    let (mut text, mut wrong) = (String::new(), 0);
    let mut alone: BTreeSet<&str> = BTreeSet::new();
    for case in cases() {
        let circuit = &case.made.circuit;
        let (sets, laws) = (case.made.sets(), case.made.laws());
        // One that feeds itself in a circle has no answer of amperes: only the rules that need none are asked.
        let worked = find(circuit).ok();
        let _ = writeln!(text, "{}", case.name);
        if case.name == "The worked example" {
            let metals = sets.metal.iter().max().map_or(0, |most| most + 1);
            let _ = writeln!(text, "  {} pins, {metals} metals, {} laws", circuit.pins.len(), laws.len());
        }
        let bounds = bounds(circuit, &sets.metal, &laws);
        let side = |volts: Option<f64>| volts.map_or("not known".to_string(), |volts| format!("{volts:.7} V"));
        for pin in &case.shown {
            let bound = bounds[sets.metal[*pin as usize] as usize];
            let _ = writeln!(text, "  {}: {} to {}", case.made.pins[*pin as usize], side(bound.least), side(bound.most));
        }
        let names = Names { pin: &|pin| case.made.pins[pin as usize].clone(), part: &|part| case.made.parts[part as usize].clone() };
        for one in RULES {
            let (stands, found) = match &worked {
                Some(worked) => rule_stands(one, circuit, worked),
                None if one == Rule::PinCurrent => continue,
                None => rule(one, circuit, &sets, &laws),
            };
            let must = if case.fails.contains(&one) {
                Stands::Failed
            } else if case.unknown.contains(&one) {
                Stands::NotKnown
            } else {
                Stands::Passed
            };
            if stands != must {
                wrong += 1;
                println!("WRONG: {}: {} is {stands:?} and must be {must:?}", case.name, one.id());
            }
            if stands != Stands::Passed {
                let _ = writeln!(text, "  {}: {}", one.id(), if stands == Stands::Failed { "failed" } else { "not known" });
                for finding in &found {
                    let _ = writeln!(text, "    {}", sentence(circuit, finding, &names));
                }
            }
            // A rule that does not pass says where.
            if found.is_empty() != (stands == Stands::Passed) {
                wrong += 1;
                println!("WRONG: {}: {} is {stands:?} with {} places", case.name, one.id(), found.len());
            }
        }
        // Two pins that drive one wire drive a current through each other.
        if let ([one], []) | ([one, Rule::PinCurrent], []) | ([one @ (Rule::UnarmedHeld | Rule::OneGround)], _) = (case.fails, case.unknown) {
            alone.insert(one.id());
        }
        let may_move = safety(circuit, &sets, &laws) == [Stands::Passed; 4];
        let must = !case.fails.iter().chain(case.unknown).any(|rule| rule.is_safety());
        wrong += usize::from(may_move != must);
        let _ = writeln!(text, "  {}\n", if may_move { "A board may move this." } else { "No board moves this." });
    }
    for one in RULES {
        if !alone.contains(one.id()) {
            wrong += 1;
            println!("WRONG: no circuit breaks {} alone", one.id());
        }
    }
    (text, wrong)
}

// ---- Circuits that look like chance

struct Chance(u64);

impl Chance {
    fn below(&mut self, most: usize) -> usize {
        self.0 = self.0.wrapping_add(0x9e37_79b9_7f4a_7c15);
        let mut z = self.0;
        z = (z ^ (z >> 30)).wrapping_mul(0xbf58_476d_1ce4_e5b9);
        z = (z ^ (z >> 27)).wrapping_mul(0x94d0_49bb_1331_11eb);
        ((z ^ (z >> 31)) % most as u64) as usize
    }

    fn of<T: Copy>(&mut self, all: &[T]) -> T {
        all[self.below(all.len())]
    }

    /// A number with a tenth to each side, of three places or fewer.
    fn around(&mut self, least: f64, most: f64) -> Number {
        let value = ((least + (most - least) * self.below(1001) as f64 / 1000.0) * 1000.0).round().max(1.0) / 1000.0;
        between(value * 0.875, value, value * 1.125)
    }
}

/// A row of holes, a source whose minus is on the first of them, which is the ground, and two to seven more parts.
fn random(chance: &mut Chance) -> Made {
    let mut made = Made::new();
    let holes = 3 + chance.below(4) as u32;
    row(&mut made, holes as usize);
    let source = |made: &mut Made, chance: &mut Chance, plus: u32, minus: u32| {
        let ohms = if chance.below(3) < 2 { number(0.0) } else { chance.around(0.05, 2.0) };
        let volts = chance.of(&[3.25, 5.0, 9.0]);
        made.source("a source", between(volts * 0.875, volts, volts * 1.0625), ohms, plus, minus)
    };
    let plus = 1 + chance.below(holes as usize - 1) as u32;
    let first = source(&mut made, chance, plus, 0);
    made.circuit.ground = Some(first + 1);
    for _ in 0..2 + chance.below(6) {
        let hole = |chance: &mut Chance| chance.below(holes as usize) as u32;
        let a = hole(chance);
        let b = (a + 1 + chance.below(holes as usize - 1) as u32) % holes;
        let low = if chance.below(4) < 3 { 0 } else { hole(chance) };
        let most = chance.of(&[100.0, 1e4, 1e5]);
        match chance.below(100) {
            0..24 => drop(made.two("a resistor", Part { resistance: Some(chance.around(1.0, most)), ..resistor(1.0) }, a, b)),
            24..32 => drop(made.two("a diode", Part { forward: Some((between(0.0, 0.0, chance.of(&[0.25, 0.75, 2.0])), 0.02)), ..diode(Kind::Diode) }, a, b)),
            32..40 => drop(made.two("a switch", switch(Kind::Switch, false), a, b)),
            40..46 => drop(made.two("a capacitor", Part { kind: Kind::Capacitor, capacitance: Some(number(1e-7)), ..PART }, a, b)),
            46..52 => {
                let position = chance.of(&[0.0, 0.25, 0.5, 1.0]);
                let first = made.add("a knob", &[("", PIN); 3], |_| Part { kind: Kind::Potentiometer, resistance: Some(chance.around(1e3, 1e4)), position, ..PART });
                let c = hole(chance);
                for (place, to) in (first..).zip([a, b, c]) {
                    made.seat(place, to);
                }
            }
            52..57 => drop(made.wire(a, b)),
            // Half of these stand on the ground, the others anywhere.
            57..68 => {
                let minus = if chance.below(3) == 0 { 0 } else { b };
                source(&mut made, chance, a, minus);
            }
            68..73 => drop(random_regulator(&mut made, chance, None, a, b, low)),
            73..89 => random_module(&mut made, chance, a, low, holes),
            89..97 => {
                let mut pins = servo_pins();
                pins[1].1.survives = [None, Some(6.0)];
                (pins[2].1.leak, pins[2].1.capacitance) = (Some(chance.of(&[1e-6, 1e-4])), Some(number(1e-11)));
                let stall = number(chance.of(&[0.25, 0.65]));
                let first = made.add("a servo", &pins, |first| servo_part(first, number(0.01), stall));
                let signal = hole(chance);
                for (place, to) in (first..).zip([low, a, signal]) {
                    made.seat(place, to);
                }
            }
            97..99 => drop(made.two("a coil", Part { kind: Kind::Inductor, inductance: Some(number(1e-3)), series_resistance: Some(number(0.5)), ..PART }, a, b)),
            _ => {
                let first = made.add("a transistor", &[("", PIN); 3], |_| Part { kind: Kind::Transistor, ..PART });
                for (place, to) in (first..).zip([a, b, low]) {
                    made.seat(place, to);
                }
            }
        }
    }
    made
}

fn random_regulator(made: &mut Made, chance: &mut Chance, inside: Option<u32>, input: u32, output: u32, back: u32) -> u32 {
    let volts = chance.of(&[1.75, 3.25]);
    let first = regulator(made, "a regulator", inside, between(volts * 0.96875, volts, volts * 1.03125));
    for (place, to) in (first..).zip([input, output, back]) {
        made.seat(place, to);
    }
    first
}

/// A module with a supply, a return, a rail of its own, a pin that is driven and a pin that reads.
fn random_module(made: &mut Made, chance: &mut Chance, supply: u32, back: u32, holes: u32) {
    let hole = |chance: &mut Chance| chance.below(holes as usize) as u32;
    let (at, first) = (made.circuit.parts.len() as u32, made.circuit.pins.len() as u32);
    let has_rail = chance.below(2) == 0;
    let domain = Some(if has_rail { first + 2 } else { first });
    let role = chance.of(&[Role::Output, Role::Bidirectional]);
    let pull = chance.of(&[Pull::None, Pull::None, Pull::Up, Pull::Down]);
    let pins = [
        ("supply", Pin { role: Role::PowerIn, survives: [None, Some(chance.of(&[3.63, 5.5, 12.0]))], ..PIN }),
        ("return", Pin { role: Role::Ground, ..PIN }),
        ("rail", Pin { role: Role::Power, survives: [None, Some(3.63)], ..PIN }),
        ("output", Pin { role, domain, out_resistance: Some(chance.around(20.0, 60.0)), survives: [Some(-0.3), Some(3.8)], ..PIN }),
        (
            "input",
            Pin {
                role: Role::Input,
                domain,
                leak: Some(chance.of(&[1e-6, 1e-4, 1e-3])),
                capacitance: Some(number(5e-12)),
                survives: [Some(-0.3), Some(chance.of(&[3.6, 5.5]))],
                pull,
                pull_resistance: Some(chance.around(1e4, 5e4)),
                ..PIN
            },
        ),
    ];
    let draw = Some(chance.of(&[[0.02, 0.2], [0.0, 0.1], [-0.01, 0.05]]));
    let kind = chance.of(&[Kind::Module, Kind::Sensor]);
    made.add("a module", &pins, |first| Part { kind, supply: Some(first), back: Some(first + 1), draw, ..PART });
    let (output, input) = (hole(chance), hole(chance));
    for (place, to) in [(0, supply), (1, back), (3, output), (4, input)] {
        made.seat(first + place, to);
    }
    if chance.below(4) < 3 {
        let unarmed = chance.of(&[Unarmed::Low, Unarmed::High, Unarmed::Open]);
        made.circuit.channels.push(Channel { controller: at, pin: first + 3, kind: ChannelKind::Level, period: None, unarmed });
    }
    let rail = hole(chance);
    if has_rail {
        random_regulator(made, chance, Some(at), supply, rail, back);
    }
    if has_rail || chance.below(3) == 0 {
        made.seat(first + 2, rail);
    }
}

// ---- A circuit solved in one state

trait Number_: Clone + PartialOrd {
    fn of(value: f64) -> Self;
    fn add(&self, other: &Self) -> Self;
    fn less(&self, other: &Self) -> Self;
    fn times(&self, other: &Self) -> Self;
    fn over(&self, other: &Self) -> Self;
    /// Whether it counts as nought.
    fn is_none(&self) -> bool;
    /// Whether it is below nought for sure.
    fn is_below(&self) -> bool;
}

impl Number_ for f64 {
    fn of(value: f64) -> Self {
        value
    }
    fn add(&self, other: &Self) -> Self {
        self + other
    }
    fn less(&self, other: &Self) -> Self {
        self - other
    }
    fn times(&self, other: &Self) -> Self {
        self * other
    }
    fn over(&self, other: &Self) -> Self {
        self / other
    }
    fn is_none(&self) -> bool {
        *self == 0.0
    }
    fn is_below(&self) -> bool {
        *self < -1e-6
    }
}

impl Number_ for RBig {
    fn of(value: f64) -> Self {
        // Every number that a file can hold is a fraction. None other is made here.
        RBig::try_from(value).unwrap_or(RBig::ZERO)
    }
    fn add(&self, other: &Self) -> Self {
        self + other
    }
    fn less(&self, other: &Self) -> Self {
        self - other
    }
    fn times(&self, other: &Self) -> Self {
        self * other
    }
    fn over(&self, other: &Self) -> Self {
        self / other
    }
    fn is_none(&self) -> bool {
        *self == RBig::ZERO
    }
    fn is_below(&self) -> bool {
        *self < RBig::ZERO
    }
}

/// What one law does in one state, between two metals.
#[derive(Clone, Copy, Debug, PartialEq)]
enum Does {
    Nothing,
    /// So many ohms, or a join.
    Ohms(f64),
    /// A source: volts and ohms.
    Gives(f64, f64),
    /// A regulator that holds its output so many volts up, and one whose output something else holds above that.
    Holds(f64),
    Idles(f64),
    /// A diode with so many volts across it, and one that blocks.
    Drops(f64),
    Blocks,
    /// A current that is given.
    Takes(f64),
    /// A part that would take more, and gets just so much that its ends are level. At most so many amperes.
    Levels(f64),
}

/// The ways in which one law can stand, each with its two metals.
fn choices(made: &Made, metal: &[u32], law: &Law) -> Vec<(u32, u32, Does)> {
    let (a, b) = (metal[law.a as usize], metal[law.b as usize]);
    let ends = |number: Number| if number.least == number.most { vec![number.most] } else { vec![number.least, number.most] };
    let is_knob = made.circuit.parts[law.part as usize].kind == Kind::Potentiometer;
    let all: Vec<Does> = match law.form {
        // The two halves of a knob are chosen together, by `turned`.
        Form::Resists(_) if is_knob => vec![Does::Nothing],
        Form::Resists(ohms) => ends(ohms).into_iter().map(Does::Ohms).collect(),
        Form::Feeds { volts, ohms } => ends(volts).into_iter().flat_map(|volts| ends(ohms).into_iter().map(move |ohms| Does::Gives(volts, ohms))).collect(),
        Form::Holds(volts) => ends(volts).into_iter().map(Does::Holds).chain([Does::Idles(volts.least)]).collect(),
        Form::Switches { .. } => vec![Does::Ohms(0.0), Does::Nothing],
        Form::Passes { volts, .. } => vec![Does::Drops(0.0), Does::Drops(volts.most), Does::Blocks],
        Form::Takes([least, most]) => [0.0, least, most].into_iter().map(Does::Takes).chain((most > 0.0).then_some(Does::Levels(most))).collect(),
        // What a regulator takes is what it gives by its way, and it gives no more than it says.
        Form::Converts { efficiency_least, own, .. } => {
            let regulator = made.circuit.parts[law.part as usize].regulator;
            let most = regulator.zip(efficiency_least).map_or(f64::INFINITY, |(one, efficiency)| {
                one.current_most.map_or(f64::INFINITY, |most| most * one.volts.most / (one.input_least * efficiency)) + own.most
            });
            let is_said = most.is_finite();
            [0.0, 0.125, if is_said { most } else { 2.0 }].into_iter().map(Does::Takes).chain([Does::Levels(most)]).collect()
        }
        Form::Drives { ohms, low } => {
            let low = metal[low as usize];
            let unarmed = made.circuit.channels.iter().find(|channel| channel.pin == law.a).map(|channel| channel.unarmed);
            let mut all: Vec<_> = ends(ohms).into_iter().flat_map(|ohms| [(a, b, Does::Ohms(ohms)), (a, low, Does::Ohms(ohms))]).collect();
            if !matches!(unarmed, Some(Unarmed::Low | Unarmed::High)) {
                all.push((a, b, Does::Nothing));
            }
            return all;
        }
        // Nothing flows through these when all has settled.
        Form::Stores(_) | Form::Coils(_) | Form::Follows => vec![Does::Nothing],
    };
    all.into_iter().map(|does| (a, b, does)).collect()
}

fn root(group: &[usize], mut at: usize) -> usize {
    while group[at] != at {
        at = group[at];
    }
    at
}

/// The volts of every metal that something ties to the ground, or nothing when this is no state: a diode that lets through
/// and blocks, a part that takes from below its return, or a set of equations without one answer.
fn solve<N: Number_>(metals: usize, ground: usize, state: &[(u32, u32, Does)]) -> Option<Vec<Option<N>>> {
    let mut group: Vec<usize> = (0..metals).collect();
    for (a, b, does) in state {
        if *does == Does::Ohms(0.0) {
            let (a, b) = (root(&group, *a as usize), root(&group, *b as usize));
            group[a] = b;
        }
    }
    let state: Vec<(usize, usize, Does)> = state.iter().map(|(a, b, does)| (root(&group, *a as usize), root(&group, *b as usize), *does)).collect();
    let ground = root(&group, ground);
    let mut tied = vec![false; metals];
    tied[ground] = true;
    let does_tie = |does: Does| matches!(does, Does::Ohms(_) | Does::Gives(..) | Does::Holds(_) | Does::Drops(_) | Does::Levels(_));
    for _ in 0..metals {
        for (a, b, does) in &state {
            if does_tie(*does) && tied[*a] != tied[*b] {
                (tied[*a], tied[*b]) = (true, true);
            }
        }
    }
    let mut place = vec![usize::MAX; metals];
    let mut size = 0;
    for metal in 0..metals {
        if tied[metal] {
            (place[metal], size) = (size, size + 1);
        }
    }
    let has_current = |does: Does| matches!(does, Does::Gives(..) | Does::Holds(_) | Does::Drops(_) | Does::Levels(_));
    let mut kept = Vec::new();
    for (a, b, does) in state {
        if does == Does::Ohms(0.0) {
            continue;
        }
        if tied[a] && tied[b] {
            kept.push((a, b, does, size));
            size += usize::from(has_current(does));
        } else if matches!(does, Does::Takes(amps) if amps != 0.0) {
            return None;
        }
    }
    let zero = N::of(0.0);
    let one = N::of(1.0);
    let mut rows = vec![vec![zero.clone(); size + 1]; size];
    let put = |rows: &mut Vec<Vec<N>>, row: usize, column: usize, more: &N| rows[row][column] = rows[row][column].add(more);
    let minus = zero.less(&one);
    for (a, b, does, k) in &kept {
        let (a, b) = (place[*a], place[*b]);
        match does {
            Does::Ohms(ohms) => {
                let flows = one.over(&N::of(*ohms));
                let back = zero.less(&flows);
                for (p, q) in [(a, b), (b, a)] {
                    put(&mut rows, p, p, &flows);
                    put(&mut rows, p, q, &back);
                }
            }
            Does::Takes(amps) => {
                put(&mut rows, a, size, &N::of(-amps));
                put(&mut rows, b, size, &N::of(*amps));
            }
            // An unknown current from `a` to `b` through the part, or from `b` to `a` for what gives, and its volts.
            Does::Gives(volts, _) | Does::Holds(volts) | Does::Drops(volts) => {
                let is_giver = !matches!(does, Does::Drops(_));
                put(&mut rows, a, *k, if is_giver { &minus } else { &one });
                put(&mut rows, b, *k, if is_giver { &one } else { &minus });
                put(&mut rows, *k, a, &one);
                put(&mut rows, *k, b, &minus);
                put(&mut rows, *k, size, &N::of(*volts));
                if let Does::Gives(_, ohms) = does {
                    put(&mut rows, *k, *k, &N::of(*ohms));
                }
            }
            Does::Levels(_) => {
                put(&mut rows, a, *k, &one);
                put(&mut rows, b, *k, &minus);
                put(&mut rows, *k, a, &one);
                put(&mut rows, *k, b, &minus);
            }
            Does::Nothing | Does::Idles(_) | Does::Blocks => {}
        }
    }
    let g = place[ground];
    rows[g] = vec![zero.clone(); size + 1];
    rows[g][g] = one.clone();
    for column in 0..size {
        // For whole fractions any but nought would do. For the first look in floating point the largest is best.
        let size_of = |row: &Vec<N>| if row[column] < zero { zero.less(&row[column]) } else { row[column].clone() };
        let mut best = column;
        for row in column + 1..size {
            if size_of(&rows[row]) > size_of(&rows[best]) {
                best = row;
            }
        }
        if rows[best][column].is_none() {
            return None;
        }
        rows.swap(column, best);
        let pivot = rows[column].clone();
        for (row, cells) in rows.iter_mut().enumerate() {
            if row != column && !cells[column].is_none() {
                let part = cells[column].over(&pivot[column]);
                for (cell, by) in cells.iter_mut().zip(&pivot).skip(column) {
                    if !by.is_none() {
                        *cell = cell.less(&part.times(by));
                    }
                }
            }
        }
    }
    let found: Vec<N> = (0..size).map(|row| rows[row][size].over(&rows[row][row])).collect();
    for (a, b, does, k) in &kept {
        let across = found[place[*a]].less(&found[place[*b]]);
        let is_state = match does {
            Does::Takes(amps) => *amps <= 0.0 || !across.is_below(),
            Does::Idles(volts) => !across.less(&N::of(*volts)).is_below(),
            Does::Blocks => !zero.less(&across).is_below(),
            Does::Holds(_) => !found[*k].is_below(),
            // A diode with volts across it lets something through, and so does a part that takes all it gets.
            Does::Drops(volts) => !found[*k].is_below() && (*volts == 0.0 || !found[*k].is_none()),
            Does::Levels(most) => !found[*k].is_below() && !found[*k].is_none() && (most.is_infinite() || !N::of(*most).less(&found[*k]).is_below()),
            _ => true,
        };
        if !is_state {
            return None;
        }
    }
    Some((0..metals).map(|metal| Some(root(&group, metal)).filter(|one| tied[*one]).map(|one| found[place[one]].clone())).collect())
}

#[derive(Default)]
struct Count {
    circuits: usize,
    with_own: usize,
    own_known: usize,
    states: usize,
    unfed: usize,
    whole: usize,
    sides: usize,
    unknown: usize,
    outside: usize,
}

/// One circuit in every state, or in some of them where there are many.
fn attack(made: &Made, chance: &mut Chance, count: &mut Count) {
    const STATES: usize = 600;
    let (sets, laws) = (made.sets(), made.laws());
    let metals = sets.metal.iter().max().map_or(0, |most| *most as usize + 1);
    let bounds = bounds(&made.circuit, &sets.metal, &laws);
    let Some(ground) = made.circuit.ground.map(|pin| sets.metal[pin as usize] as usize) else { return };
    let mut ways: Vec<Vec<Vec<(u32, u32, Does)>>> = laws.iter().map(|law| choices(made, &sets.metal, law).into_iter().map(|one| vec![one]).collect()).collect();
    for part in made.circuit.parts.iter().filter(|part| part.kind == Kind::Potentiometer) {
        let at = [0, 1, 2].map(|place| sets.metal[(part.first_pin + place) as usize]);
        let whole = part.resistance.map_or(0.0, |ohms| ohms.most);
        ways.push([0.0, 0.5, 1.0].iter().map(|turn| vec![(at[0], at[1], Does::Ohms(whole * turn)), (at[1], at[2], Does::Ohms(whole * (1.0 - turn)))]).collect());
    }
    // The one thing that is taken as given of the world: a module takes at least its least from its regulator's rail, as long
    // as it is fed. Here that is read from the volts of each state, and never from what `is_fed` says of all of them.
    let mut hangs: Vec<(u32, u32, Does)> = Vec::new();
    let mut fed_by: Vec<(usize, f64)> = Vec::new();
    for law in laws.iter().filter(|law| matches!(law.form, Form::Holds(_))) {
        let Some(regulator) = made.circuit.parts[law.part as usize].regulator else { continue };
        let least = takes_at_rail(&made.circuit, &sets.metal, law);
        if least > 0.0 {
            hangs.push((sets.metal[law.a as usize], sets.metal[law.b as usize], Does::Takes(least)));
            fed_by.push((sets.metal[regulator.input as usize] as usize, regulator.input_least));
        }
    }
    let all = ways.iter().fold(1usize, |all, ways| all.saturating_mul(ways.len()));
    let own: Vec<usize> = made.circuit.parts.iter().filter_map(|part| part.source).map(|source| sets.metal[source.minus as usize] as usize).filter(|metal| *metal != ground).collect();
    count.circuits += 1;
    count.whole += usize::from(all <= STATES);
    count.with_own += usize::from(!own.is_empty());
    count.own_known += usize::from(own.iter().any(|metal| bounds[*metal].most.is_some() && bounds[*metal].least.is_some()));
    for at in 0..all.min(STATES) {
        let mut left = at;
        let mut state = hangs.clone();
        let is_fed: Vec<bool> = hangs.iter().map(|_| chance.below(2) == 0).collect();
        for (hang, is_fed) in state.iter_mut().zip(&is_fed) {
            if !is_fed {
                hang.2 = Does::Nothing;
            }
        }
        for ways in &ways {
            let one = if all <= STATES { left % ways.len() } else { chance.below(ways.len()) };
            left /= ways.len();
            state.extend(&ways[one]);
        }
        // A first look in floating point throws out what is far from being a state. What stays is solved exactly.
        if solve::<f64>(metals, ground, &state).is_none() {
            continue;
        }
        let Some(volts) = solve::<RBig>(metals, ground, &state) else { continue };
        // A module that is fed has its draw, and one that is not has none.
        let has_enough = |(input, least): &(usize, f64)| volts[*input].as_ref().is_some_and(|volts| volts.to_f64().value() >= *least);
        if fed_by.iter().zip(&is_fed).any(|(by, is_fed)| has_enough(by) != *is_fed) {
            continue;
        }
        count.states += 1;
        count.unfed += usize::from(is_fed.contains(&false));
        for (bound, volts) in bounds.iter().zip(&volts) {
            let Some(volts) = volts.as_ref().map(|volts| volts.to_f64().value()) else { continue };
            for (side, is_out) in [(bound.least, bound.least.is_some_and(|least| volts < least - 1e-9)), (bound.most, bound.most.is_some_and(|most| volts > most + 1e-9))] {
                count.sides += usize::from(side.is_some());
                count.unknown += usize::from(side.is_none());
                count.outside += usize::from(is_out);
                if is_out && count.outside == 1 {
                    println!("OUTSIDE: {volts} V, and the bound is {bound:?}");
                    for (law, does) in laws.iter().zip(&state[hangs.len()..]) {
                        println!("  {:?} {:?} {does:?}", made.circuit.parts[law.part as usize].kind, law.form);
                    }
                }
            }
        }
    }
}

fn main() -> ExitCode {
    let words: Vec<String> = std::env::args().skip(1).collect();
    let (text, mut wrong) = known();
    if words.iter().any(|word| word == "--write") {
        if let Err(error) = std::fs::write(KEPT_AT, &text) {
            println!("{KEPT_AT}: {error}");
            wrong += 1;
        }
    } else if text != KEPT {
        wrong += 1;
        for (now, kept) in text.lines().zip(KEPT.lines().chain(std::iter::repeat(""))).filter(|(now, kept)| now != kept).take(10) {
            println!("DIFFERS: {now}\n   kept: {kept}");
        }
        println!("The known circuits do not print what {KEPT_AT} has.");
    }
    println!("{} known circuits, {wrong} wrong answers", cases().len());

    let numbers: Vec<u64> = words.iter().filter_map(|word| word.parse().ok()).collect();
    let (many, start) = (numbers.first().copied().unwrap_or(12_000), numbers.get(1).copied().unwrap_or(4));
    let threads = std::thread::available_parallelism().map_or(1, |count| count.get().min(4)) as u64;
    let counts: Vec<Count> = std::thread::scope(|scope| {
        let work: Vec<_> = (0..threads)
            .map(|thread| {
                scope.spawn(move || {
                    let mut count = Count::default();
                    for at in (thread..many).step_by(threads as usize) {
                        // Each circuit has a start of its own, so the threads change nothing.
                        let mut chance = Chance(start.wrapping_mul(1 << 32).wrapping_add(at.wrapping_mul(0x1000_0000_01b3)));
                        let made = random(&mut chance);
                        attack(&made, &mut chance, &mut count);
                    }
                    count
                })
            })
            .collect();
        work.into_iter().filter_map(|work| work.join().ok()).collect()
    });
    let sum = |of: fn(&Count) -> usize| counts.iter().map(of).sum::<usize>();
    println!(
        "{} random circuits, {} of them in every state; {} states solved exactly, {} of them with a module that is not fed; {} sides of a bound compared, {} not known, {} outside",
        sum(|count| count.circuits),
        sum(|count| count.whole),
        sum(|count| count.states),
        sum(|count| count.unfed),
        sum(|count| count.sides),
        sum(|count| count.unknown),
        sum(|count| count.outside)
    );
    println!("{} of them have a source whose minus is not on the ground, and the bound knows it in {}", sum(|count| count.with_own), sum(|count| count.own_known));
    // A thread that stopped short, or circuits that were hardly compared, are no pass.
    let is_enough = sum(|count| count.circuits) as u64 == many && sum(|count| count.sides) as u64 > many * 10;
    if wrong == 0 && sum(|count| count.outside) == 0 && is_enough { ExitCode::SUCCESS } else { ExitCode::FAILURE }
}
