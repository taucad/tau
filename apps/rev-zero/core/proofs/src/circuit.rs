use crate::protocol::circuit::*;

/// Pins of the part that is looked at. No kind has a law that needs more of its own places.
const PINS: usize = 3;

fn any_pin() -> u32 {
    crate::any_below(PINS) as u32
}

fn maybe<T>(value: T) -> Option<T> {
    if kani::any() { Some(value) } else { None }
}

/// Which laws there are never depends on what a number is, but for a source's ohms, which are any.
fn number() -> Number {
    Number { least: 1.0, value: 2.0, most: 3.0, is_assumed: false }
}

fn any_kind() -> Kind {
    use Kind::*;
    let all = [
        Resistor, Capacitor, Inductor, Diode, Led, Switch, Button, Potentiometer, Transistor, Source, Battery, Regulator, Fuse, Crystal,
        Connector, Wire, Breadboard, Module, Chip, Servo, Motor, Sensor,
    ];
    all[crate::any_below(all.len())]
}

fn any_role() -> Role {
    use Role::*;
    let all = [Passive, PowerIn, PowerOut, Power, Ground, Input, Output, Bidirectional, OpenDrain, Analog, NoConnect];
    all[crate::any_below(all.len())]
}

const OTHER: Pin = Pin {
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

fn a_pin() -> Pin {
    Pin {
        role: any_role(),
        domain: maybe(any_pin()),
        out_resistance: maybe(number()),
        leak: maybe(1.0),
        capacitance: maybe(number()),
        pull: if kani::any() { Pull::None } else if kani::any() { Pull::Up } else { Pull::Down },
        pull_resistance: maybe(number()),
        ..OTHER
    }
}

fn a_part(kind: Kind) -> Part {
    let way = if kani::any() { Way::Linear } else { Way::Switching };
    let source = Source {
        plus: any_pin(),
        minus: any_pin(),
        volts: number(),
        current_most: None,
        resistance: Number { most: kani::any(), ..number() },
        is_present: kani::any(),
    };
    let regulator = Regulator {
        input: any_pin(),
        output: any_pin(),
        back: any_pin(),
        way,
        volts: number(),
        input_least: 1.0,
        input_most: None,
        dropout: None,
        efficiency_least: None,
        own: number(),
        current_most: None,
    };
    let actuator = Actuator {
        joint: 0,
        signal: any_pin(),
        supply: any_pin(),
        back: any_pin(),
        pulse: [1.0; 2],
        period: [1.0; 2],
        angle: [1.0; 2],
        speed_most: 1.0,
        torque_stall: number(),
        current_idle: number(),
        current_stall: number(),
    };
    Part {
        kind,
        inside: None,
        first_pin: 0,
        pins: PINS as u32,
        resistance: maybe(number()),
        capacitance: maybe(number()),
        inductance: maybe(number()),
        series_resistance: maybe(number()),
        is_polarised: false,
        forward: maybe((number(), 1.0)),
        softness: 1.0,
        is_closed: kani::any(),
        position: 0.5,
        contact_resistance: None,
        supply: maybe(any_pin()),
        back: maybe(any_pin()),
        draw: maybe([1.0; 2]),
        pins_current_most: None,
        thermal_resistance: None,
        seated_in: None,
        wire: maybe((1.0, 1.0)),
        source: maybe(source),
        regulator: maybe(regulator),
        actuator: maybe(actuator),
        rating: [None; 6],
    }
}

/// One part, with any of its numbers missing, and a channel that may name a pin of it. Its first pin is any, and the others
/// are only there to be named.
fn a_circuit(kind: Kind) -> Circuit {
    let channel = Channel { controller: 0, pin: any_pin(), kind: ChannelKind::Pwm, period: None, unarmed: Unarmed::Low };
    Circuit {
        schema: 1,
        parts: vec![a_part(kind)],
        pins: vec![a_pin(), OTHER, OTHER],
        joins: Vec::new(),
        nets: Vec::new(),
        channels: if kani::any() { vec![channel] } else { Vec::new() },
        ground: None,
    }
}

/// A law is of the part that was asked for, and lies between pins that there are. And its sort is what its form says: a
/// current that does not depend on the volts is a load, volts that are fixed whatever flows are a hold, and all else is an
/// edge. A source holds exactly when it has no ohms.
fn is_right(law: Law) -> bool {
    let sort = match law.form {
        Form::Takes(_) | Form::Converts { .. } => Sort::Load,
        Form::Holds(_) => Sort::Hold,
        Form::Feeds { ohms, .. } if ohms.most == 0.0 => Sort::Hold,
        _ => Sort::Edge,
    };
    let low = if let Form::Drives { low, .. } = law.form { low } else { 0 };
    law.part == 0
        && [law.a, law.b, low].iter().all(|pin| *pin < PINS as u32)
        && law.sort == sort
        && (law.when == When::OverTime) == matches!(law.form, Form::Stores(_) | Form::Coils(_))
}

/// Every part has its own laws, whatever its kind and whichever of its numbers are missing: `each_law` never stops short.
///
/// The laws of its pins follow one pin after another, and the next proof is about any one of them.
#[kani::proof]
#[kani::unwind(5)]
fn every_kind_has_its_laws() {
    let mut circuit = a_circuit(any_kind());
    circuit.parts[0].pins = 0;
    let mut count = 0;
    each_law(&circuit, 0, |law| {
        assert!(is_right(law));
        count += 1;
    });
    assert!(count <= 2);
    kani::cover!(count == 2);
}

/// So has every pin, whatever its role and what it is tied to. One that a program drives takes no leak and stores nothing.
/// A leak is two laws, from the part's supply to the pin and from the pin to the part's return, and each is used up.
#[kani::proof]
#[kani::unwind(5)]
fn every_pin_has_its_laws() {
    let mut circuit = a_circuit(Kind::Breadboard);
    circuit.parts[0].pins = 1;
    let is_driven = is_driven(&circuit, 0);
    let mut count = 0;
    each_law(&circuit, 0, |law| {
        assert!(is_right(law) && (law.a == 0 || law.b == 0) && law.a != law.b);
        assert!(!is_driven || !matches!(law.form, Form::Takes(_) | Form::Stores(_)));
        assert!(!matches!(law.form, Form::Takes([least, _]) if least < 0.0));
        count += 1;
    });
    assert!(count <= 4);
    kani::cover!(count == 4);
}

/// No pin is driven and read at once, and one of two ways is driven exactly when a channel names it.
#[kani::proof]
#[kani::unwind(5)]
fn a_pin_is_driven_or_read() {
    let circuit = a_circuit(Kind::Module);
    let (is_driven, is_reading) = (is_driven(&circuit, 0), is_reading(&circuit, 0));
    assert!(!(is_driven && is_reading));
    if circuit.pins[0].role == Role::Bidirectional {
        assert!(is_driven != is_reading);
        assert!(is_driven == circuit.channels.iter().any(|channel| channel.pin == 0));
    }
}

fn any_rule() -> Rule {
    use Rule::*;
    let all = [
        OneDriver, Fed, Driven, LeftAlone, RightWay, LevelsKnown, Seated, UnarmedHeld, PinCurrent, LogicSupply, OneGround, Survives, LowVoltage,
    ];
    all[crate::any_below(all.len())]
}

/// A file names a rule by its id, so no two have the same.
#[kani::proof]
#[kani::unwind(16)]
fn an_id_names_one_rule() {
    let (one, other) = (any_rule(), any_rule());
    assert!((one.id() == other.id()) == (one == other));
}

fn any_stands() -> Stands {
    if kani::any() { Stands::Passed } else if kani::any() { Stands::Failed } else { Stands::NotKnown }
}

/// Nothing moves unless the person allowed it and said that the bench is like the list, the board is the right one with
/// the right program, every rule of safety has passed, and it is wired as meant where anything says what is meant. What is not known is no pass.
#[kani::proof]
#[kani::unwind(5)]
fn a_board_moves_only_when_all_holds() {
    let bench = Bench {
        is_allowed: kani::any(),
        safety: [any_stands(), any_stands(), any_stands(), any_stands()],
        as_meant: if kani::any() { Some(any_stands()) } else { None },
        is_same_kind: kani::any(),
        is_same_program: kani::any(),
        is_confirmed: kani::any(),
    };
    let one = crate::any_below(4);
    if may_move(&bench) {
        assert!(bench.is_allowed && bench.is_confirmed && bench.is_same_kind && bench.is_same_program);
        assert!(bench.safety[one] == Stands::Passed);
        assert!(bench.as_meant.is_none() || bench.as_meant == Some(Stands::Passed));
    } else {
        let all = bench.is_allowed && bench.is_confirmed && bench.is_same_kind && bench.is_same_program;
        let is_wrong = bench.as_meant.is_some_and(|stands| stands != Stands::Passed);
        assert!(!all || bench.safety != [Stands::Passed; 4] || is_wrong);
    }
}
