//! The rules of wiring: what each has seen when it passes, and that none reaches outside a list.
//!
//! A circuit here is small and otherwise any: which sets its pins are in, which kinds its parts are, what they name of each
//! other. What holds for a list of any length rests on what is said at each proof. The theorems for any size, of the bound
//! and of the ways that a supply can take, are in `specs/wiring/Bound.lean`.
//!
//! Every loop of `wiring_rules.rs` is over a list or over a count that is fixed before it, so what is left to prove of
//! "`bounds` has an answer" is that it reaches outside no list. That is proved one step at a time, since the prover cannot
//! follow them all at once: what is held, what one law puts into the graph, the classes, the ways, the volts of the sides, the
//! bound of one graph, the most of a rail, and `the_bound_answers`, which takes any answer of those steps.
use crate::any_below;
use crate::protocol::circuit::*;
use crate::protocol::wiring_rules::{
    Edge, Given, Graph, Held, Lift, Through, Tie, add, always_leads, bounds_of, by, classes, each_place, each_way, hangs_on, held, holds_limit, is_fed, is_low, lifted, low_voltage, over, reach, side, unite, ways, wider, worse,
};

/// A current that is given is nought or more, and is a number. Ohms are nought or more, or without end where no way of
/// resistors leads to a held metal.
fn given_and_ohms() -> (f64, f64) {
    let (given, ohms): (f64, f64) = (kani::any(), kani::any());
    kani::assume(given >= 0.0 && given.is_finite() && ohms >= 0.0);
    (given, ohms)
}

/// A side of the bound is a number only along a way of resistors, or where nothing is given and something keeps the metal
/// on that side. The number is then what is given times the ohms: never below nought, never without end, and nought where
/// nothing is given.
#[kani::proof]
fn a_side_is_known_only_with_a_way_or_with_nothing_given() {
    let (given, ohms) = given_and_ohms();
    let is_kept: bool = kani::any();
    match side(given, ohms, is_kept) {
        Some(far) => {
            assert!(ohms.is_finite() || (given == 0.0 && is_kept));
            assert!(far >= 0.0 && far.is_finite());
            assert!(given != 0.0 || far == 0.0);
            assert!(!ohms.is_finite() || far == given * ohms);
        }
        None => assert!(given != 0.0 || !is_kept),
    }
    kani::cover!(side(given, ohms, is_kept).is_some_and(|far| far > 0.0));
    kani::cover!(side(given, ohms, is_kept).is_none() && ohms.is_finite());
}

/// No limit passes on a bound that is not known, nor on one beyond it. What is not known is said to be so, and is no
/// failure either.
#[kani::proof]
fn no_limit_passes_what_is_not_known_or_beyond() {
    let limit: f64 = kani::any();
    let got: Option<f64> = if kani::any() { Some(kani::any()) } else { None };
    let is_most: bool = kani::any();
    let stands = holds_limit(limit, got, is_most);
    match got {
        None => assert!(stands == Stands::NotKnown),
        Some(got) => {
            assert!(stands != Stands::NotKnown);
            assert!(stands != Stands::Passed || (is_most && got <= limit) || (!is_most && got >= limit));
            // A number that is none, as nought over nought gives, never passes.
            assert!(!(got.is_nan() || limit.is_nan()) || stands == Stands::Failed);
        }
    }
}

/// What two holds say of one metal is taken together: the wider range has both in it.
#[kani::proof]
fn a_wider_range_holds_both() {
    let (old, new): ([f64; 2], [f64; 2]) = (kani::any(), kani::any());
    kani::assume(old.iter().chain(new.iter()).all(|volts| !volts.is_nan()));
    let both = wider(Some(old), new);
    assert!(both[0] <= old[0] && both[0] <= new[0] && both[1] >= old[1] && both[1] >= new[1]);
    assert!(wider(None, new) == new);
}

// ---- Small circuits

pub(crate) const PIN: Pin = Pin {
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

pub(crate) const PART: Part = Part {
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

pub(crate) const ONE: Number = Number { least: 1.0, value: 1.0, most: 1.0, is_assumed: false };

fn any_kind() -> Kind {
    use Kind::*;
    let all = [
        Resistor, Capacitor, Inductor, Diode, Led, Switch, Button, Potentiometer, Transistor, Source, Battery, Regulator, Fuse, Crystal,
        Connector, Wire, Breadboard, Module, Chip, Servo, Motor, Sensor,
    ];
    all[any_below(all.len())]
}

fn any_role() -> Role {
    use Role::*;
    let all = [Passive, PowerIn, PowerOut, Power, Ground, Input, Output, Bidirectional, OpenDrain, Analog, NoConnect];
    all[any_below(all.len())]
}

fn any_stands() -> Stands {
    [Stands::Passed, Stands::Failed, Stands::NotKnown][any_below(3)]
}

fn any_through() -> Through {
    [Through::Feeding, Through::Any, Through::Stiff, Through::Perhaps, Through::Signal][any_below(5)]
}

fn a_source(plus: u32, minus: u32) -> Source {
    Source { plus, minus, volts: ONE, current_most: None, resistance: ONE, is_present: kani::any() }
}

fn a_regulator(input: u32, output: u32, back: u32) -> Regulator {
    Regulator {
        input,
        output,
        back,
        way: Way::Linear,
        volts: ONE,
        input_least: 1.0,
        input_most: None,
        dropout: None,
        efficiency_least: None,
        own: ONE,
        current_most: None,
    }
}

fn an_actuator(signal: u32, supply: u32, back: u32) -> Actuator {
    Actuator {
        joint: 0,
        signal,
        supply,
        back,
        pulse: [0.0; 2],
        period: [0.0; 2],
        angle: [0.0; 2],
        speed_most: 0.0,
        torque_stall: ONE,
        current_idle: ONE,
        current_stall: ONE,
    }
}

pub(crate) fn a_circuit(parts: Vec<Part>, pins: Vec<Pin>, joins: Vec<Join>, channels: Vec<Channel>, ground: Option<u32>) -> Circuit {
    Circuit { schema: 1, parts, pins, joins, nets: Vec::new(), channels, ground }
}

fn seat(a: u32, b: u32) -> Join {
    Join { a, b, by: By::Seat }
}

fn a_channel(controller: u32, pin: u32) -> Channel {
    let unarmed = [Unarmed::Low, Unarmed::High, Unarmed::Open][any_below(3)];
    Channel { controller, pin, kind: ChannelKind::Level, period: None, unarmed }
}

// ---- Ways

/// One part leads on exactly as the charter says, from and to exactly those of its pins.
///
/// A supply goes through every part of two pins that stands at the top, and a knob: a switch open or closed, a diode either
/// way. From a regulator's output it goes to its input and not back. It never goes through a part inside another, nor
/// through a module or a chip. A transistor is only a perhaps.
#[kani::proof]
#[kani::unwind(5)]
fn a_part_leads_on_as_it_should() {
    use Kind::*;
    let kind = any_kind();
    let is_two = !matches!(kind, Potentiometer | Transistor);
    let part = Part {
        kind,
        inside: if kani::any() { Some(0) } else { None },
        first_pin: 1,
        pins: if is_two { 2 } else { 3 },
        is_closed: kani::any(),
        source: if matches!(kind, Source | Battery) { Some(a_source(1, 2)) } else { None },
        regulator: if kind == Regulator { Some(a_regulator(1, 2, 3)) } else { None },
        actuator: if matches!(kind, Servo | Motor) { Some(an_actuator(3, 2, 1)) } else { None },
        ..PART
    };
    let through = any_through();
    let (from, to) = (1 + any_below(3) as u32, 1 + any_below(3) as u32);
    let mut does_lead = false;
    each_way(&part, through, |a, b| does_lead |= (a, b) == (from, to));
    let is_beside = from.abs_diff(to) == 1 && from.max(to) <= part.pins;
    let is_top = part.inside.is_none();
    let is_there = part.source.is_some_and(|source| source.is_present);
    let must = match (through, kind) {
        (Through::Any | Through::Perhaps, Resistor | Diode | Led | Fuse | Inductor | Switch | Button | Potentiometer) => is_beside && is_top,
        (Through::Stiff, Diode | Fuse | Inductor | Switch | Button) => is_beside && is_top,
        (Through::Any | Through::Stiff | Through::Perhaps, Source | Battery) => is_beside && is_top && is_there,
        (Through::Any | Through::Stiff | Through::Perhaps, Regulator) => (from, to) == (2, 1) && is_top,
        (Through::Perhaps, Transistor | Servo | Motor) => is_beside && is_top,
        (Through::Feeding, Resistor | Fuse | Inductor) => is_beside,
        (Through::Feeding, Switch | Button) => is_beside && part.is_closed,
        (Through::Feeding, Diode) => (from, to) == (2, 1),
        (Through::Signal, Resistor | Fuse | Inductor | Potentiometer) => is_beside,
        _ => false,
    };
    assert!(does_lead == must);
}

const SETS: usize = 4;

/// A set is reached exactly when a chain of ways leads to it, in circuits of three parts and four sets with any of them an
/// end. The chains are worked out in another way, from every set to every set at once.
///
/// For any size: `reached` in `specs/wiring/Bound.lean` says that a list that is closed under the ways and that only ways
/// have made longer is exactly this one, and that so many rounds as there are sets close it.
#[kani::proof]
#[kani::unwind(8)]
fn what_is_reached_is_what_ways_lead_to() {
    let kinds = [Kind::Resistor, Kind::Diode, Kind::Switch, Kind::Module];
    let part = |first_pin| Part { kind: kinds[any_below(kinds.len())], first_pin, pins: 2, is_closed: kani::any(), ..PART };
    let parts = vec![part(0), part(2), part(4)];
    let touch: [u32; 6] = [0; 6].map(|_| any_below(SETS) as u32);
    let ends: [bool; SETS] = kani::any();
    let through = if kani::any() { Through::Feeding } else { Through::Any };
    let circuit = a_circuit(parts, Vec::new(), Vec::new(), Vec::new(), None);
    let from = any_below(SETS);
    let mut leads = [[false; SETS]; SETS];
    for set in 0..SETS {
        leads[set][set] = true;
    }
    for part in &circuit.parts {
        each_way(part, through, |a, b| {
            let (a, b) = (touch[a as usize] as usize, touch[b as usize] as usize);
            leads[a][b] |= !ends[a];
        });
    }
    for middle in 0..SETS {
        for a in 0..SETS {
            for b in 0..SETS {
                leads[a][b] |= leads[a][middle] && leads[middle][b];
            }
        }
    }
    let is_reached = reach(&circuit, &touch, from as u32, through, &ends);
    let any = any_below(SETS);
    assert!(is_reached[any] == leads[from][any]);
    kani::cover!(is_reached.iter().all(|is_reached| *is_reached));
}

// ---- The rules of safety

/// What the ways lead to, for each kind of way: any sets at all. `what_is_reached_is_what_ways_lead_to` says which they are.
static mut LEADS: [[bool; PLACES]; 5] = [[false; PLACES]; 5];
/// Where the way began and which sets ended it, as the rule asked last.
static mut ASKED: (u32, [bool; PLACES]) = (0, [false; PLACES]);

/// The pins of a small circuit, and so the most sets that it can have.
const PLACES: usize = 6;

fn any_leads() -> [[bool; PLACES]; 5] {
    let leads = kani::any();
    unsafe { LEADS = leads };
    leads
}

/// Stands for `reach` in the proofs of the rules, so that what is between the parts of a circuit is any number of parts.
fn led(_: &Circuit, _: &[u32], from: u32, through: Through, ends: &[bool]) -> Vec<bool> {
    let mut reached = vec![false; ends.len()];
    let mut ended = [false; PLACES];
    for set in 0..ends.len() {
        reached[set] = unsafe { LEADS }[through as usize][set] || set == from as usize;
        ended[set] = ends[set];
    }
    unsafe { ASKED = (from, ended) };
    reached
}

/// A servo, and a board with a supply for its chip, a ground and a pin that a program drives. Its pins: 0 the brown wire, 1 the
/// red, 2 the orange, 3 the chip's supply, 4 the ground, 5 the signal.
fn a_bench() -> Circuit {
    let servo = Part { kind: Kind::Servo, first_pin: 0, pins: 3, actuator: Some(an_actuator(2, 1, 0)), ..PART };
    let board = Part { kind: Kind::Module, first_pin: 3, pins: 3, ..PART };
    let pins = vec![
        Pin { role: Role::Ground, ..PIN },
        Pin { role: Role::PowerIn, ..PIN },
        Pin { role: Role::Input, ..PIN },
        Pin { part: 1, role: Role::Power, is_logic_supply: true, ..PIN },
        Pin { part: 1, role: Role::Ground, ..PIN },
        Pin { part: 1, role: Role::Bidirectional, ..PIN },
    ];
    // A program drives the signal, or a pin that is none, which is as if it drove nothing.
    let channels = vec![a_channel(1, if kani::any() { 5 } else { 3 })];
    let ground = if kani::any() { Some(4) } else { None };
    a_circuit(vec![servo, board], pins, vec![seat(0, 1)], channels, ground)
}

fn verdict(rule: Rule, circuit: &Circuit, touch: &[u32]) -> Stands {
    let mut stands = Stands::Passed;
    each_place(rule, circuit, touch, &mut |here: Stands, pin: u32, other: Option<u32>, _: Option<[f64; 2]>| {
        // It names pins that there are, and a place is no pass.
        assert!((pin as usize) < circuit.pins.len() && other.is_none_or(|other| (other as usize) < circuit.pins.len()));
        assert!(here != Stands::Passed);
        stands = worse(stands, here);
    });
    stands
}

fn any_touch() -> [u32; PLACES] {
    [0; PLACES].map(|_| any_below(PLACES) as u32)
}

/// `logic-supply` fails whenever a way leads from the servo's red wire to the supply of a chip, and passes only when none
/// does, not even one that is a perhaps. It also fails where the only thing that feeds the servo is a pin that a program
/// drives. The way ends at the ground and nowhere else.
#[kani::proof]
#[kani::unwind(8)]
#[kani::stub(crate::protocol::wiring_rules::reach, led)]
fn no_servo_passes_on_the_supply_of_a_chip() {
    let (circuit, touch, leads) = (a_bench(), any_touch(), any_leads());
    let stands = verdict(Rule::LogicSupply, &circuit, &touch);
    let does_lead = |through: Through, pin: usize| leads[through as usize][touch[pin] as usize] || touch[pin] == touch[1];
    if does_lead(Through::Any, 3) {
        assert!(stands == Stands::Failed);
    } else if does_lead(Through::Perhaps, 3) {
        assert!(stands != Stands::Passed);
    }
    let is_signal = circuit.channels[0].pin == 5 && does_lead(Through::Stiff, 5) && !does_lead(Through::Stiff, 3);
    if stands == Stands::Passed {
        assert!(!is_signal);
    } else {
        assert!(is_signal || does_lead(Through::Any, 3) || does_lead(Through::Perhaps, 3));
    }
    let (from, ends) = unsafe { ASKED };
    let set = any_below(PLACES);
    assert!(from == touch[1] && ends[set] == (circuit.ground.is_some() && touch[4] as usize == set));
    kani::cover!(stands == Stands::Passed);
    kani::cover!(stands == Stands::NotKnown);
}

/// `one-ground` passes exactly when the servo's return touches the ground of the board that signals to it, or the ground of the
/// circuit where none does. Where there is neither it is not known.
#[kani::proof]
#[kani::unwind(8)]
#[kani::stub(crate::protocol::wiring_rules::reach, led)]
fn no_servo_passes_without_its_ground() {
    let (circuit, touch, leads) = (a_bench(), any_touch(), any_leads());
    let stands = verdict(Rule::OneGround, &circuit, &touch);
    let pin = circuit.channels[0].pin as usize;
    let is_signalled = leads[Through::Signal as usize][touch[pin] as usize] || touch[pin] == touch[2];
    // The board's ground pin is the circuit's ground here, where there is one.
    if circuit.ground.is_some() || is_signalled {
        assert!(stands == if touch[0] == touch[4] { Stands::Passed } else { Stands::Failed });
    } else {
        assert!(stands == Stands::NotKnown);
    }
    kani::cover!(stands == Stands::Passed);
    kani::cover!(stands == Stands::NotKnown);
}

/// Where nothing is built, or where the servo does not say which pins it has, neither rule passes and neither fails.
fn is_not_known(rule: Rule, is_said: bool) {
    let mut circuit = a_bench();
    if is_said {
        circuit.joins[0].by = By::Inside;
    } else {
        circuit.parts[0].actuator = None;
    }
    let touch = any_touch();
    any_leads();
    assert!(verdict(rule, &circuit, &touch) == Stands::NotKnown);
}

#[kani::proof]
#[kani::unwind(8)]
#[kani::stub(crate::protocol::wiring_rules::reach, led)]
fn no_supply_is_known_of_what_is_not_built() {
    is_not_known(Rule::LogicSupply, true);
}

#[kani::proof]
#[kani::unwind(8)]
#[kani::stub(crate::protocol::wiring_rules::reach, led)]
fn no_supply_is_known_of_what_is_not_said() {
    is_not_known(Rule::LogicSupply, false);
}

#[kani::proof]
#[kani::unwind(8)]
#[kani::stub(crate::protocol::wiring_rules::reach, led)]
fn no_ground_is_known_of_what_is_not_built() {
    is_not_known(Rule::OneGround, true);
}

#[kani::proof]
#[kani::unwind(8)]
#[kani::stub(crate::protocol::wiring_rules::reach, led)]
fn no_ground_is_known_of_what_is_not_said() {
    is_not_known(Rule::OneGround, false);
}

/// `low-voltage` passes only when each supply says what it gives, none gives more than 24 V, and by the bound no two stand
/// more than that apart. A number that is none, and a bound that is not known, never pass. What a supply says is any number;
/// a bound is one of a few on either side of the limit, since its numbers are only taken from each other and compared.
#[kani::proof]
#[kani::unwind(6)]
fn no_supply_passes_above_24_volts() {
    let volts: [f64; 2] = kani::any();
    let is_said: [bool; 2] = kani::any();
    let supply = |at: usize| {
        let first_pin = 2 * at as u32;
        let source = Source { volts: Number { most: volts[at], ..ONE }, is_present: true, ..a_source(first_pin, first_pin + 1) };
        Part { kind: Kind::Source, first_pin, pins: 2, source: if is_said[at] { Some(source) } else { None }, ..PART }
    };
    let circuit = a_circuit(vec![supply(0), supply(1)], vec![PIN; 4], Vec::new(), Vec::new(), None);
    let side = || if kani::any() { Some([-12.0, 0.0, 12.0, 24.0, 24.5][any_below(5)]) } else { None };
    let bounds: [Bound; 4] = [0; 4].map(|_| Bound { least: side(), most: side() });
    let mut stands = Stands::Passed;
    low_voltage(&circuit, &[0, 1, 2, 3], &bounds, &mut |here: Stands, pin: u32, _: Option<u32>, _: Option<[f64; 2]>| {
        assert!(pin < 4 && here != Stands::Passed);
        stands = worse(stands, here);
    });
    if stands == Stands::Passed {
        assert!(is_said == [true; 2] && volts[0] <= 24.0 && volts[1] <= 24.0);
        let (one, other) = (any_below(4), any_below(4));
        assert!(bounds[one].most.zip(bounds[other].least).is_some_and(|(most, least)| most - least <= 24.0));
    }
    kani::cover!(stands == Stands::Passed);
}

/// Few enough volts are a number, and at most 24.
#[kani::proof]
fn a_number_that_is_none_is_not_few_volts() {
    let volts: f64 = kani::any();
    assert!(is_low(volts) == (volts <= 24.0));
    assert!(!volts.is_nan() || !is_low(volts));
}

/// Two answers together pass only when both do, and fail when either does.
#[kani::proof]
fn two_answers_pass_when_both_do() {
    let (one, other) = (any_stands(), any_stands());
    let both = worse(one, other);
    assert!((both == Stands::Passed) == (one == Stands::Passed && other == Stands::Passed));
    assert!((both == Stands::Failed) == (one == Stands::Failed || other == Stands::Failed));
}

// ---- Every rule answers

/// No rule that reads what touches stops short, whatever the kinds and the roles are, whatever is missing and whatever touches.
/// Two parts and six pins, with a seat and a channel. A longer list is more of the same steps: a rule looks at a pin, at a
/// part or at two pins, and at what `reach` says, which is anything here.
fn answers(rule: Rule) {
    const PINS: usize = PLACES;
    let any_pin = || any_below(PINS) as u32;
    let kind = any_kind();
    let one = Part {
        kind,
        first_pin: 0,
        pins: any_below(4) as u32,
        is_polarised: kani::any(),
        is_closed: kani::any(),
        seated_in: if kani::any() { Some(1) } else { None },
        source: if kani::any() { Some(a_source(any_pin(), any_pin())) } else { None },
        regulator: if kani::any() { Some(a_regulator(any_pin(), any_pin(), any_pin())) } else { None },
        actuator: if kani::any() { Some(an_actuator(any_pin(), any_pin(), any_pin())) } else { None },
        ..PART
    };
    let other = Part { kind: Kind::Module, first_pin: 3, pins: 3, ..PART };
    let mut pins = vec![PIN; PINS];
    for (place, pin) in pins.iter_mut().enumerate() {
        pin.part = u32::from(place > 2);
        pin.role = any_role();
    }
    pins[0].domain = if kani::any() { Some(any_pin()) } else { None };
    pins[3].domain = if kani::any() { Some(any_pin()) } else { None };
    pins[0].number = if kani::any() { Some(1) } else { None };
    pins[3].is_logic_supply = kani::any();
    let joins = vec![Join { by: if kani::any() { By::Seat } else { By::Inside }, ..seat(any_pin(), any_pin()) }];
    let channels = vec![a_channel(1, any_pin())];
    let ground = if kani::any() { Some(any_pin()) } else { None };
    let circuit = a_circuit(vec![one, other], pins, joins, channels, ground);
    let touch = any_touch();
    any_leads();
    verdict(rule, &circuit, &touch);
}

macro_rules! answers {
    ($($name:ident $rule:ident)*) => { $(
        #[kani::proof]
        #[kani::unwind(8)]
        #[kani::stub(crate::protocol::wiring_rules::reach, led)]
        fn $name() {
            answers(Rule::$rule);
        }
    )* };
}

answers! {
    one_driver_answers OneDriver
    fed_answers Fed
    driven_answers Driven
    left_alone_answers LeftAlone
    right_way_answers RightWay
    levels_known_answers LevelsKnown
    seated_answers Seated
    unarmed_held_answers UnarmedHeld
    logic_supply_answers LogicSupply
    one_ground_answers OneGround
}

/// Two classes become one, and no other changes. The labels stay in the list, so whoever looks one up finds it.
#[kani::proof]
#[kani::unwind(6)]
fn two_classes_become_one() {
    const COUNT: usize = 4;
    let before: [usize; COUNT] = [0; COUNT].map(|_| any_below(COUNT));
    let mut after = before;
    let (a, b) = (any_below(COUNT), any_below(COUNT));
    unite(&mut after, a, b);
    let (one, other) = (any_below(COUNT), any_below(COUNT));
    let is_joined = |at: usize| before[at] == before[a] || before[at] == before[b];
    assert!(after[one] < COUNT);
    assert!((after[one] == after[other]) == (before[one] == before[other] || (is_joined(one) && is_joined(other))));
}

fn a_law(form: Form, pins: usize) -> Law {
    let sort = match form {
        Form::Takes(_) | Form::Converts { .. } => Sort::Load,
        Form::Holds(_) => Sort::Hold,
        Form::Feeds { ohms, .. } if ohms.most == 0.0 => Sort::Hold,
        _ => Sort::Edge,
    };
    Law { part: 0, a: any_below(pins) as u32, b: any_below(pins) as u32, form, sort, when: When::Always }
}

/// What a law puts into a graph names only nodes that are in it, whatever metals the law stands between and whatever is held.
/// Three pins in any metals. A diode, a switch, a coil and a transistor put in the same edge as a resistor, and what a regulator
/// takes the same current as a load.
fn names_its_own_nodes(form: Form) {
    let metal: [u32; PINS] = [0; PINS].map(|_| any_below(PINS) as u32);
    let laws = [a_law(form, PINS)];
    let circuit = a_circuit(vec![Part { kind: any_kind(), ..PART }], Vec::new(), Vec::new(), Vec::new(), None);
    let held = (0..PINS).map(|_| if kani::any() { Some([0.0, 3.0]) } else { None }).collect();
    let lifted = (0..PINS).map(|_| if kani::any() { Some((0, [0.0, 3.0])) } else { None }).collect();
    let mut graph = Graph { held, lifted, edges: Vec::new(), given: Vec::new(), starts: Vec::new(), lifts: Vec::new() };
    add(&mut graph, &circuit, &metal, &laws, &laws[0], &kani::any::<[bool; PINS]>(), kani::any());
    let nodes = graph.held.len();
    assert!(nodes >= PINS && graph.lifted.len() == nodes);
    for edge in &graph.edges {
        assert!(edge.a < nodes && edge.b < nodes);
    }
    for given in &graph.given {
        assert!(given.a < nodes && given.b < nodes && given.most >= 0.0 && given.back >= 0.0);
    }
    for (free, held) in &graph.starts {
        assert!(*free < nodes && *held < nodes && graph.held[*free].is_none() && graph.held[*held].is_some());
    }
    for lift in &graph.lifts {
        assert!(lift.top < nodes && lift.minus < nodes && graph.held[lift.top].is_none() && graph.held[lift.minus].is_none());
    }
}

/// What is held has an entry for each metal, a regulator's names its law, and with no ground nothing is held. A source and a
/// regulator between any of three metals.
#[kani::proof]
#[kani::unwind(5)]
fn nothing_is_held_without_a_ground() {
    let metal: [u32; PINS] = [0; PINS].map(|_| any_below(PINS) as u32);
    let laws = [a_law(Form::Holds(ONE), PINS), a_law(Form::Feeds { volts: ONE, ohms: Number { most: 0.0, ..ONE } }, PINS)];
    let ground = if kani::any() { Some(any_below(PINS) as u32) } else { None };
    let circuit = a_circuit(Vec::new(), Vec::new(), Vec::new(), Vec::new(), ground);
    let Held { graph, is_rail, is_done } = held(&circuit, PINS, &metal, &laws);
    assert!(graph.held.len() == PINS && graph.lifted.len() == PINS && is_rail.len() == PINS && is_done.len() == laws.len());
    let any = any_below(PINS);
    assert!(graph.lifted[any].is_none_or(|(law, _)| law == 0 && is_rail[any] && is_done[0]));
    assert!(ground.is_some() || graph.held[any].is_none());
    assert!(ground.is_none_or(|ground| metal[ground as usize] as usize != any) || graph.held[any].is_some());
    kani::cover!(is_done[0] && is_done[1]);
}

const PINS: usize = 3;

macro_rules! names_its_own_nodes {
    ($($name:ident $form:expr)*) => { $(
        #[kani::proof]
        #[kani::unwind(7)]
        fn $name() {
            names_its_own_nodes($form);
        }
    )* };
}

names_its_own_nodes! {
    a_resistor_names_its_nodes Form::Resists(ONE)
    a_capacitor_names_its_nodes Form::Stores(ONE)
    a_supply_names_its_nodes Form::Feeds { volts: ONE, ohms: Number { most: if kani::any() { 0.0 } else { 1.0 }, ..ONE } }
    a_regulator_names_its_nodes Form::Holds(ONE)
    a_load_names_its_nodes Form::Takes(if kani::any() { [-1.0, 1.0] } else { [1.0, 2.0] })
    a_drive_names_its_nodes Form::Drives { ohms: ONE, low: any_below(PINS) as u32 }
}

const NODES: usize = 3;

/// Three nodes, any of them held, with one tie, one part that uses current up, one capacitor and one source of its own. Each
/// may be from a node to itself, which is as if it were not there.
fn a_graph() -> Graph {
    let any_node = || any_below(NODES);
    let tie = [Tie::Ohms(1.0), Tie::Passes, Tie::Loose, Tie::Beyond][any_below(4)];
    let edge = Edge { a: any_node(), b: any_node(), tie };
    let given = Given { a: any_node(), b: any_node(), most: 1.0, back: 0.0, is_sure: kani::any() };
    Graph {
        held: (0..NODES).map(|_| if kani::any() { Some([0.0, 3.0]) } else { None }).collect(),
        lifted: vec![None; NODES],
        edges: vec![edge],
        given: vec![given],
        starts: vec![(any_node(), any_node())],
        lifts: vec![Lift { top: any_node(), minus: any_node(), volts: [1.0, 2.0] }],
    }
}

/// A class is named by one of its nodes, so whoever looks a class up finds it.
#[kani::proof]
#[kani::unwind(5)]
fn a_class_is_named_by_a_node() {
    let class = classes(&a_graph(), kani::any());
    assert!(class.len() == NODES && class[any_below(NODES)] < NODES);
}

/// The ohms and what keeps a node are known for each node. A held node has none, and is kept.
#[kani::proof]
#[kani::unwind(9)]
fn every_node_has_its_way() {
    let graph = a_graph();
    let (ohms, is_kept) = ways(&graph, kani::any());
    let any = any_below(NODES);
    assert!(ohms.len() == NODES && is_kept.len() == NODES && ohms[any] >= 0.0);
    assert!(graph.held[any].is_none() || (ohms[any] == 0.0 && is_kept[any] == [true; 2]));
    // Something is known of a node only where a held one is.
    assert!(!(ohms[any].is_finite() || is_kept[any][0] || is_kept[any][1]) || graph.held.iter().any(|held| held.is_some()));
}

/// The side that it is counted from stands level with itself, and each other side has an entry.
#[kani::proof]
#[kani::unwind(5)]
fn every_side_has_its_volts() {
    let side_of: [usize; NODES] = [0; NODES].map(|_| any_below(NODES));
    let from = any_below(NODES);
    let all = over(&a_graph(), &side_of, from);
    assert!(all.len() == NODES && all[from] == Some([0.0; 2]));
}

/// Stands for `ways`: any that are as `every_node_has_its_way` says.
fn any_ways(graph: &Graph, _: bool) -> (Vec<f64>, Vec<[bool; 2]>) {
    let (mut ohms, mut is_kept) = (vec![0.0; NODES], vec![[true; 2]; NODES]);
    for node in 0..NODES {
        if graph.held[node].is_none() {
            ohms[node] = if kani::any() { 1.0 } else { f64::INFINITY };
            is_kept[node] = kani::any();
        }
    }
    (ohms, is_kept)
}

/// Stands for `over`: any that are as `every_side_has_its_volts` says.
fn any_over(_: &Graph, _: &[usize], from: usize) -> Vec<Option<[f64; 2]>> {
    let mut all = vec![None; NODES];
    for side in 0..NODES {
        all[side] = if side == from { Some([0.0; 2]) } else if kani::any() { Some([1.0, 2.0]) } else { None };
    }
    all
}

/// Worked out by islands or by groups, each node of any graph has an answer: a held one its own volts, and one that has a law
/// beyond the bound none.
fn is_answered(is_grouped: bool) {
    let graph = a_graph();
    let all = by(&graph, is_grouped);
    let any = any_below(NODES);
    assert!(all.len() == NODES);
    let is_known = all[any].least.is_some() || all[any].most.is_some();
    match graph.held[any] {
        Some(range) => assert!(all[any].least == Some(range[0]) && all[any].most == Some(range[1])),
        None => {
            let edge = &graph.edges[0];
            assert!(!is_known || graph.held.iter().any(|held| held.is_some()));
            assert!(!is_known || edge.tie != Tie::Beyond || (edge.a != any && edge.b != any));
        }
    }
    kani::cover!(is_known && graph.held[any].is_none());
}

#[kani::proof]
#[kani::unwind(5)]
#[kani::stub(crate::protocol::wiring_rules::ways, any_ways)]
#[kani::stub(crate::protocol::wiring_rules::over, any_over)]
fn the_bound_answers_by_islands() {
    is_answered(false);
}

#[kani::proof]
#[kani::unwind(7)]
#[kani::stub(crate::protocol::wiring_rules::ways, any_ways)]
#[kani::stub(crate::protocol::wiring_rules::over, any_over)]
fn the_bound_answers_by_groups() {
    is_answered(true);
}

/// What `is_fed` said, where only what follows from it is asked.
static mut IS_FED: bool = false;

fn any_fed(_: &Circuit, _: &[u32], _: &[Law], _: &Regulator) -> bool {
    unsafe { IS_FED }
}

/// Nothing hangs on a rail that may not be fed, nor where the supply of the module is not the input of the regulator. What
/// hangs there is what the module takes at least without the regulator's own, and less through a switching one whose rail is
/// above its least input.
#[kani::proof]
#[kani::unwind(4)]
#[kani::stub(crate::protocol::wiring_rules::is_fed, any_fed)]
fn nothing_hangs_on_a_rail_that_may_not_be_fed() {
    let is_fed = kani::any();
    unsafe { IS_FED = is_fed };
    let supply = any_below(PINS) as u32;
    let way = if kani::any() { Way::Linear } else { Way::Switching };
    let efficiency_least = if kani::any() { Some(0.5) } else { None };
    let regulator = Regulator { way, efficiency_least, volts: Number { most: 2.0, ..ONE }, own: Number { most: 0.5, ..ONE }, ..a_regulator(0, 1, 2) };
    let inner = Part { kind: Kind::Regulator, inside: if kani::any() { Some(1) } else { None }, regulator: Some(regulator), ..PART };
    let module = Part { kind: Kind::Module, supply: Some(supply), draw: Some([4.5, 5.0]), ..PART };
    let is_inside = inner.inside.is_some();
    let circuit = a_circuit(vec![inner, module], Vec::new(), Vec::new(), Vec::new(), None);
    let hangs = hangs_on(&circuit, &[0, 1, 2], &[], &a_law(Form::Holds(ONE), PINS));
    assert!((hangs > 0.0) == (is_fed && is_inside && supply == 0 && (way == Way::Linear || efficiency_least.is_some())));
    assert!(hangs == 0.0 || hangs == if way == Way::Linear { 4.0 } else { 1.0 });
    kani::cover!(hangs == 4.0);
    kani::cover!(hangs == 1.0);
}

/// A supply always comes through a resistor either way, and through a diode in its direction. It is never counted on through a
/// switch, also one that is closed, nor through a knob, a coil, a transistor, a capacitor or a pin that a program drives.
#[kani::proof]
fn no_switch_always_feeds() {
    let passes = Form::Passes { volts: ONE, amperes: 1.0, softness: 1.0 };
    let others = [Form::Switches { is_closed: kani::any() }, Form::Drives { ohms: ONE, low: 0 }, Form::Coils(ONE), Form::Follows, Form::Stores(ONE)];
    let kind = any_kind();
    assert!(always_leads(&Form::Resists(ONE), kind) == [kind != Kind::Potentiometer; 2]);
    assert!(always_leads(&passes, kind) == [true, false]);
    assert!(always_leads(&others[any_below(others.len())], kind) == [false; 2]);
}

/// A regulator whose return is not on the ground, or a circuit without a ground, is not known to be fed.
#[kani::proof]
#[kani::unwind(5)]
fn nothing_is_fed_without_the_ground() {
    let metal: [u32; PINS] = [0; PINS].map(|_| any_below(PINS) as u32);
    let ground = if kani::any() { Some(any_below(PINS) as u32) } else { None };
    kani::assume(ground.is_none_or(|ground| metal[ground as usize] != metal[2] || metal[ground as usize] == metal[0]));
    let circuit = a_circuit(Vec::new(), Vec::new(), Vec::new(), Vec::new(), ground);
    assert!(!is_fed(&circuit, &metal, &[], &a_regulator(0, 1, 2)));
}

/// What lifts a rail has an answer, never below what the regulator gives by itself. There is one exactly for a rail.
#[kani::proof]
#[kani::unwind(5)]
fn a_rail_has_its_most() {
    let mut graph = a_graph();
    let node = any_below(NODES);
    if kani::any() {
        graph.lifted[node] = Some((0, [0.0, 3.0]));
    }
    let metal = [0u32, 1, 2];
    let laws = [a_law(Form::Holds(ONE), PINS)];
    let part = Part { kind: Kind::Regulator, regulator: Some(a_regulator(0, 1, 2)), ..PART };
    let circuit = a_circuit(vec![part], Vec::new(), Vec::new(), Vec::new(), None);
    let class = [0; NODES].map(|_| any_below(NODES));
    let most = lifted(&circuit, &metal, &laws, &graph, &class, node);
    assert!(most.is_some() == graph.lifted[node].is_some() && most.is_none_or(|most| most >= 3.0));
    kani::cover!(most == Some(3.0));
    kani::cover!(most == Some(f64::INFINITY));
}

/// Stands for `by`: any numbers at all, also ones without end and ones that are none.
fn any_bounds(graph: &Graph, _: bool) -> Vec<Bound> {
    let side = || if kani::any() { Some(kani::any()) } else { None };
    (0..graph.held.len()).map(|_| Bound { least: side(), most: side() }).collect()
}

/// Stands for `lifted`: any number, or none. It may grow for ever.
fn any_lift(_: &Circuit, _: &[u32], _: &[Law], _: &Graph, _: &[usize], _: usize) -> Option<f64> {
    if kani::any() { Some(kani::any()) } else { None }
}

/// Stands for `held`: any metals that are held. What a law then puts in is proved above, and `add` has nothing to add here.
fn any_held(_: &Circuit, metals: usize, _: &[u32], laws: &[Law]) -> Held {
    let held = (0..metals).map(|_| if kani::any() { Some([0.0, 3.0]) } else { None }).collect();
    let graph = Graph { held, lifted: vec![None; metals], edges: Vec::new(), given: Vec::new(), starts: Vec::new(), lifts: Vec::new() };
    Held { graph, is_rail: vec![false; metals], is_done: vec![true; laws.len()] }
}

/// Whatever its parts say, `bounds` has an answer for each metal, and no side of it is a number without end. Two metals.
#[kani::proof]
#[kani::unwind(5)]
#[kani::stub(crate::protocol::wiring_rules::held, any_held)]
#[kani::stub(crate::protocol::wiring_rules::by, any_bounds)]
#[kani::stub(crate::protocol::wiring_rules::lifted, any_lift)]
fn the_bound_answers() {
    const METALS: usize = 2;
    let circuit = a_circuit(Vec::new(), Vec::new(), Vec::new(), Vec::new(), None);
    let all = bounds_of(&circuit, METALS, &[0, 1], &[]);
    assert!(all.len() == METALS);
    let bound = all[any_below(METALS)];
    assert!(bound.least.is_none_or(f64::is_finite) && bound.most.is_none_or(f64::is_finite));
    kani::cover!(bound.least.is_some() && bound.most.is_some());
}
