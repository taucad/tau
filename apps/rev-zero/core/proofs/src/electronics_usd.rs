//! What a circuit has to be before anything is worked out from it (`electronics/usd/rules.rs`), and how far the values of a
//! program can go (`electronics/program/reach.rs`).

use crate::bench::table::{self, BOUND, ONE, SLOWEST, Step, Table, Value};
use crate::electronics_reach::{ANY, Span, Uncounted, hull, joined, millionths, reach, within};
use crate::electronics_rules::*;
use crate::protocol::circuit::*;

fn any_pin() -> u32 {
    kani::any()
}

fn any_number() -> Number {
    Number { least: kani::any(), value: kani::any(), most: kani::any(), is_assumed: kani::any() }
}

fn maybe<T>(make: impl Fn() -> T) -> Option<T> {
    if kani::any() { Some(make()) } else { None }
}

fn is_fine(number: &Number) -> bool {
    number.least.is_finite() && number.most.is_finite() && number.least <= number.value && number.value <= number.most
}

/// A part that says nothing but its kind.
fn part(kind: Kind, pins: u32) -> Part {
    Part {
        kind,
        inside: None,
        first_pin: 0,
        pins,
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
    }
}

fn pin() -> Pin {
    Pin {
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
    }
}

/// How many laws a part alone in its circuit has.
fn laws_of(part: Part) -> usize {
    let circuit = Circuit { schema: 1, parts: vec![part], pins: vec![pin(); part.pins as usize], joins: vec![], nets: vec![], channels: vec![], ground: None };
    let mut found = 0;
    each_law(&circuit, 0, |_| found += 1);
    found
}

/// ELC-D8: no name of a later version is taken for one of ours, and a file without a version is no circuit.
#[kani::proof]
fn only_a_known_version_is_read() {
    let (stated, known): (Option<i32>, i32) = (kani::any(), kani::any());
    kani::assume(known >= 1);
    match opens(stated, known) {
        Opens::Read => assert!(stated.is_some_and(|version| 1 <= version && version <= known)),
        Opens::Newer => assert!(stated.is_some_and(|version| version > known)),
        Opens::Refused => assert!(stated.is_none_or(|version| version < 1)),
    }
}

/// A number that is read lies in its range, and an end that the file states is kept to the bit.
#[kani::proof]
fn a_number_lies_in_its_range() {
    let (value, ends, is_assumed): (f64, [Option<f64>; 2], bool) = (kani::any(), kani::any(), kani::any());
    // The shares of the kit's parts: a product of two free numbers is not finished.
    let share = *[0.0, 0.05, 0.2].get(crate::any_below(3)).unwrap();
    if let Some(number) = ranged(value, ends, share, is_assumed) {
        assert!(is_fine(&number) && number.value.is_finite());
        assert!(number.value == value && number.is_assumed == is_assumed);
        assert!(ends[0].is_none_or(|end| number.least == end) && ends[1].is_none_or(|end| number.most == end));
    }
}

/// Of one kind: the laws that it has once the reader has let it by.
fn has_its_laws(kind: Kind, legs: u32, needs: usize) {
    let mut one = part(kind, kani::any());
    one.resistance = maybe(any_number);
    one.capacitance = maybe(any_number);
    one.inductance = maybe(any_number);
    one.series_resistance = maybe(any_number);
    one.forward = maybe(|| (any_number(), kani::any()));
    one.softness = kani::any();
    one.wire = maybe(|| (1.3e-7, 0.2));
    if look_at_part(&one).is_err() {
        return;
    }
    assert!(one.pins == legs || (matches!(kind, Kind::Switch | Kind::Button) && one.pins >= legs));
    // How many there are does not hang on how large its ohms are.
    one.resistance = one.resistance.map(|_| Number { least: 1.0, value: 1.0, most: 1.0, is_assumed: false });
    assert!(laws_of(Part { pins: legs, ..one }) == needs);
}

/// `laws` leaves out what has no number. After the reader no part has a law too few. A fuse is a resistor to both.
#[kani::proof]
#[kani::unwind(5)]
fn no_law_is_left_out() {
    has_its_laws(Kind::Resistor, 2, 1);
    has_its_laws(Kind::Wire, 2, 1);
}

#[kani::proof]
#[kani::unwind(5)]
fn no_law_that_stores_is_left_out() {
    has_its_laws(Kind::Capacitor, 2, 1);
    has_its_laws(Kind::Inductor, 2, 2);
}

#[kani::proof]
#[kani::unwind(5)]
fn no_law_of_the_others_is_left_out() {
    has_its_laws(Kind::Diode, 2, 1);
    has_its_laws(Kind::Led, 2, 1);
}

#[kani::proof]
#[kani::unwind(5)]
fn no_law_of_three_legs_is_left_out() {
    has_its_laws(Kind::Switch, 2, 1);
    has_its_laws(Kind::Button, 2, 1);
    has_its_laws(Kind::Potentiometer, 3, 2);
    has_its_laws(Kind::Transistor, 3, 2);
}

/// No resistor of nought ohms or fewer, no capacitor of nought farads, no wire of no length or no metal.
#[kani::proof]
fn what_is_divided_by_is_above_nought() {
    let kind = [Kind::Resistor, Kind::Fuse, Kind::Capacitor, Kind::Inductor, Kind::Potentiometer, Kind::Wire][crate::any_below(6)];
    let mut one = part(kind, kani::any());
    one.resistance = maybe(any_number);
    one.capacitance = maybe(any_number);
    one.inductance = maybe(any_number);
    one.series_resistance = maybe(any_number);
    one.position = kani::any();
    one.wire = maybe(|| (kani::any(), kani::any()));
    if look_at_part(&one).is_err() {
        return;
    }
    let is_so = |number: Option<Number>| number.is_some_and(|number| is_fine(&number) && number.least > 0.0);
    match kind {
        Kind::Capacitor => assert!(is_so(one.capacitance)),
        Kind::Inductor => assert!(is_so(one.inductance) && is_so(one.series_resistance)),
        Kind::Wire => assert!(one.wire.is_some_and(|(area, length)| area > 0.0 && length > 0.0 && area.is_finite() && length.is_finite())),
        _ => assert!(is_so(one.resistance)),
    }
    assert!(kind != Kind::Potentiometer || (0.0 <= one.position && one.position <= 1.0));
}

/// `Regulator.Fair` of `Electronics.lean`: what its theorems of the input's current take as given.
#[kani::proof]
#[kani::unwind(9)]
fn a_regulator_that_is_read_is_fair() {
    let regulator = Regulator {
        input: any_pin(),
        output: any_pin(),
        back: any_pin(),
        way: if kani::any() { Way::Linear } else { Way::Switching },
        volts: any_number(),
        input_least: kani::any(),
        input_most: kani::any(),
        dropout: kani::any(),
        efficiency_least: kani::any(),
        own: any_number(),
        current_most: kani::any(),
    };
    let one = Part { regulator: Some(regulator), ..part(Kind::Regulator, 0) };
    if look_at_part(&one).is_err() {
        return;
    }
    assert!(regulator.input_least > 0.0 && regulator.input_most.is_some_and(|most| regulator.input_least <= most));
    assert!(regulator.way == Way::Linear || regulator.efficiency_least.is_some());
    assert!(regulator.efficiency_least.is_none_or(|share| 0.0 < share && share <= 1.0));
    assert!(regulator.dropout.is_none_or(|volts| volts >= 0.0));
    assert!(regulator.volts.least >= 0.0 && regulator.own.least >= 0.0);
    assert!(regulator.input != regulator.output && regulator.output != regulator.back && regulator.input != regulator.back);
}

fn exactly(value: f64) -> Number {
    Number { least: value, value, most: value, is_assumed: false }
}

/// A servo with these four numbers, and anything else.
fn is_fair([torque, speed, stall, volts]: [f64; 4], can_be: bool) {
    let actuator = Actuator {
        joint: 0,
        signal: any_pin(),
        supply: any_pin(),
        back: any_pin(),
        pulse: kani::any(),
        period: kani::any(),
        angle: kani::any(),
        speed_most: speed,
        torque_stall: exactly(torque),
        current_idle: any_number(),
        current_stall: exactly(stall),
    };
    let one = Part { actuator: Some(actuator), rating: [Some(volts), None, None, None, None, None], ..part(Kind::Servo, 0) };
    if look_at_part(&one).is_err() {
        return;
    }
    assert!(can_be);
    assert!(actuator.current_idle.least >= 0.0 && actuator.current_idle.most <= stall);
    assert!(0.0 < actuator.pulse[0] && actuator.pulse[0] < actuator.pulse[1] && actuator.pulse[1].is_finite());
    assert!(actuator.angle[0] < actuator.angle[1] && actuator.period[0] <= actuator.period[1]);
    assert!(actuator.signal != actuator.supply && actuator.signal != actuator.back && actuator.supply != actuator.back);
}

/// `Servo.Fair` of `Electronics.lean`: none can be asked for a place that it has no pulse for, and none of these gives more
/// than it takes. The product is asked of numbers, since one of two free numbers is not finished.
#[kani::proof]
#[kani::unwind(9)]
fn a_servo_that_is_read_is_fair() {
    // The SG90 of the kit, and what stands at each edge.
    is_fair([0.176, 8.7, 0.65, 4.8], true);
    is_fair([0.5, 4.0, 0.5, 4.0], true);
    is_fair([0.5, 4.0, 0.5, 3.75], false);
    is_fair([0.0, 8.7, 0.65, 4.8], false);
    is_fair([0.176, 0.0, 0.65, 4.8], false);
    is_fair([0.0, 8.7, 0.65, 0.0], false);
    is_fair([f64::NAN, 8.7, 0.65, 4.8], false);
}

/// What every other part must have is there, and its two ends are two pins.
#[kani::proof]
#[kani::unwind(9)]
fn a_source_and_a_draw_have_two_ends() {
    let source = Source { plus: any_pin(), minus: any_pin(), volts: any_number(), current_most: kani::any(), resistance: any_number(), is_present: kani::any() };
    let kind = [Kind::Source, Kind::Battery, Kind::Module, Kind::Chip][crate::any_below(4)];
    let one = Part { source: maybe(|| source), supply: kani::any(), back: kani::any(), draw: kani::any(), rating: kani::any(), ..part(kind, 0) };
    if look_at_part(&one).is_err() {
        return;
    }
    if matches!(kind, Kind::Source | Kind::Battery) {
        assert!(one.source.is_some() && source.plus != source.minus && is_fine(&source.volts));
        assert!(is_fine(&source.resistance) && source.resistance.least >= 0.0);
    }
    if let Some([idle, most]) = one.draw {
        assert!(idle <= most && one.supply.is_some() && one.back.is_some() && one.supply != one.back);
    }
    let [least, most, ..] = one.rating;
    assert!(least.zip(most).is_none_or(|(least, most)| least <= most));
}

/// A pin that gives through `ohms` at most `limit`, and anything else. `drop` is their product.
fn keeps_its_word(ohms: f64, limit: f64, drop: f64) {
    let one = Pin {
        current_most: Some(limit),
        gives_high: kani::any(),
        gives_low: kani::any(),
        out_resistance: Some(exactly(ohms)),
        ..pin()
    };
    let rail: Option<f64> = kani::any();
    if look_at_pin(&one, rail).is_ok() {
        assert!(ohms > 0.0 && limit > 0.0);
        assert!(one.gives_low.is_none_or(|low| drop <= low));
        assert!(one.gives_high.zip(rail).is_none_or(|(high, rail)| high + drop <= rail));
    }
}

/// What `Electronics.lean` takes of an output: within its greatest current it is never lower than it says when high, nor higher
/// when low. The product is asked of numbers, since one of two free numbers is not finished.
#[kani::proof]
fn a_pin_that_gives_keeps_its_word() {
    keeps_its_word(40.0, 0.012, 40.0 * 0.012);
    keeps_its_word(50.0, 0.5, 25.0);
    keeps_its_word(0.0, 0.012, 0.0);
    keeps_its_word(40.0, 0.0, 0.0);
}

/// No pin is high and low at once, and what it is said to have is above nought.
#[kani::proof]
fn a_pin_that_reads_is_one_or_the_other() {
    let one = Pin {
        survives: kani::any(),
        works: kani::any(),
        reads_high: kani::any(),
        reads_low: kani::any(),
        leak: kani::any(),
        capacitance: maybe(any_number),
        pull: [Pull::None, Pull::Up, Pull::Down][crate::any_below(3)],
        pull_resistance: maybe(any_number),
        ..pin()
    };
    if look_at_pin(&one, None).is_err() {
        return;
    }
    assert!(one.reads_low.zip(one.reads_high).is_none_or(|(low, high)| low < high));
    assert!(one.survives[0].zip(one.survives[1]).is_none_or(|(least, most)| least <= most));
    assert!(one.pull == Pull::None || one.pull_resistance.is_some_and(|ohms| is_fine(&ohms) && ohms.least > 0.0));
    assert!(one.leak.is_none_or(|leak| leak >= 0.0));
}

/// ELC-D7: a net's role comes from its pins as `types.md` says.
#[kani::proof]
#[kani::unwind(5)]
fn a_net_is_what_its_pins_are() {
    const ALL: [Role; 11] = [
        Role::Passive, Role::PowerIn, Role::PowerOut, Role::Power, Role::Ground, Role::Input, Role::Output, Role::Bidirectional,
        Role::OpenDrain, Role::Analog, Role::NoConnect,
    ];
    let pins: [Role; 3] = std::array::from_fn(|_| ALL[crate::any_below(11)]);
    let count = crate::any_below(4);
    let has = |roles: &[Role]| (0..3).any(|at| at < count && (0..roles.len()).any(|one| roles[one] == pins[at]));
    let wanted = if has(&[Role::Ground]) {
        NetRole::Ground
    } else if has(&[Role::PowerIn, Role::PowerOut, Role::Power]) {
        NetRole::Power
    } else {
        NetRole::Signal
    };
    assert!(role_of(pins.into_iter().take(count)) == wanted);
}

/// One join makes one of two sets, and touches no other. With no join each pin is alone, so after any number of joins two pins
/// are in one set only when joins lead from one to the other.
#[kani::proof]
#[kani::unwind(7)]
fn a_join_makes_one_of_two() {
    let before: [u32; 6] = kani::any();
    let (a, b): (u32, u32) = (kani::any(), kani::any());
    let mut after = before;
    unite(&mut after, a, b);
    let (one, other) = (crate::any_below(6), crate::any_below(6));
    let is_joined = (a as usize) < 6 && (b as usize) < 6;
    let is_in = |pin: usize| is_joined && (before[pin] == before[a as usize] || before[pin] == before[b as usize]);
    assert!((after[one] == after[other]) == (before[one] == before[other] || (is_in(one) && is_in(other))));
}

/// Volts are counted from a source's minus in the ground net, and from no other metal than every such minus is of.
#[kani::proof]
#[kani::unwind(6)]
fn the_ground_is_one_metal() {
    let net: [u32; 4] = std::array::from_fn(|_| crate::any_below(5) as u32);
    let count = crate::any_below(5);
    let metals: [u32; 5] = kani::any();
    let minus: [bool; 5] = kani::any();
    let is_one = |at: usize| at < count && minus[net[at] as usize];
    let any = crate::any_below(4);
    match ground_of(&net[..count], &metals, |pin| minus[pin as usize]) {
        Ok(ground) => {
            assert!((0..4).any(|at| is_one(at) && net[at] == ground));
            assert!(!is_one(any) || metals[net[any] as usize] == metals[ground as usize]);
        }
        Err(NoGround::NoMinus) => assert!(!is_one(any)),
        Err(NoGround::TwoMetals([first, second])) => {
            assert!(metals[first as usize] != metals[second as usize]);
            assert!((0..4).any(|at| is_one(at) && net[at] == first) && (0..4).any(|at| is_one(at) && net[at] == second));
        }
    }
}

/// A program drives a pin of its own part alone, by the chip's number, and a wave always has a length.
#[kani::proof]
fn a_channel_drives_what_it_can() {
    let one = Pin { part: any_pin(), gpio: kani::any(), number: kani::any(), functions: Functions(kani::any()), ..pin() };
    let (controller, period): (u32, Option<f64>) = (any_pin(), kani::any());
    let kind = if kani::any() { ChannelKind::Level } else { ChannelKind::Pwm };
    if let Ok(gpio) = channel_of(&one, controller, kind, period) {
        assert!(one.part == controller && one.gpio == Some(gpio));
        assert!(kind == ChannelKind::Level || period.is_some_and(|period| period > 0.0 && period.is_finite()));
        let needs = if kind == ChannelKind::Pwm { Functions::PWM } else { Functions::GPIO };
        assert!(one.functions.0 == 0 || one.functions.0 & needs != 0);
    } else {
        assert!(one.part != controller || one.gpio.is_none() || one.functions.0 != 0 || kind == ChannelKind::Pwm);
    }
}

/// A number that the board counts is one that it can hold, and is nought only when it was written so.
#[kani::proof]
#[kani::solver(cadical)]
fn a_number_is_counted_or_refused() {
    let number: f64 = kani::any();
    match millionths(number) {
        Ok(count) => {
            assert!(-BOUND <= count && count <= BOUND);
            assert!((count == 0) == (number == 0.0));
            assert!(count == 0 || (count > 0) == (number > 0.0));
        }
        Err(Uncounted::TooSmall) => assert!(number != 0.0 && number.abs() < 1e-6),
        Err(Uncounted::TooLarge) => assert!(!(number.abs() < 1_000_000.0)),
    }
}

fn any_span() -> Span {
    let span: Span = kani::any();
    kani::assume(-BOUND <= span[0] && span[0] <= span[1] && span[1] <= BOUND);
    span
}

fn any_in(span: Span) -> i64 {
    let number = kani::any();
    kani::assume(span[0] <= number && number <= span[1]);
    number
}

/// The least and the most of four, whichever they are.
#[kani::proof]
#[kani::unwind(5)]
fn the_hull_holds_its_corners() {
    let all: [i64; 4] = kani::any();
    let [least, most] = hull(all);
    let any = all[crate::any_below(4)];
    assert!(least <= any && any <= most);
    assert!((0..4).any(|at| all[at] == least) && (0..4).any(|at| all[at] == most));
}

/// Every sum, difference, least and most of two numbers of two spans is in the joined span.
#[kani::proof]
#[kani::unwind(5)]
fn sums_stay_in_reach() {
    let (a, b) = (any_span(), any_span());
    let step = [Step::Add, Step::Subtract, Step::Least, Step::Most][crate::any_below(4)];
    let [least, most] = joined(step, a, b);
    let made = table::join(step, any_in(a), any_in(b)).unwrap();
    assert!(least <= made && made <= most);
}

/// What a formula mostly does: it takes a share of a value, or divides it by a number, here the two of the worked example.
#[kani::proof]
#[kani::unwind(17)]
#[kani::solver(kissat)]
fn the_shares_of_the_example_stay_in_reach() {
    let angle = any_in([0, 180 * ONE]);
    let [least, most] = joined(Step::Divide, [0, 180 * ONE], [180 * ONE; 2]);
    let part = table::join(Step::Divide, angle, 180 * ONE).unwrap();
    assert!(least <= part && part <= most && [least, most] == [0, ONE]);
    let [least, most] = joined(Step::Multiply, [0, ONE], [1900; 2]);
    let part = any_in([0, ONE]);
    let made = table::join(Step::Multiply, part, 1900).unwrap();
    assert!(least <= made && made <= most && [least, most] == [0, 1900]);
}

/// A division whose divisor can be nought says nothing, so whatever it gives is in reach.
#[kani::proof]
#[kani::unwind(17)]
fn a_division_by_nought_says_nothing() {
    let (a, b) = (any_span(), any_span());
    kani::assume(b[0] <= 0 && 0 <= b[1]);
    assert!(joined(Step::Divide, a, b) == ANY);
}

/// The step of the induction over ticks: where a value is in reach and what is wanted of it is in the wanted span, it stays in
/// reach, however slowly it goes. And its start is in reach.
#[kani::proof]
#[kani::unwind(17)]
fn a_value_stays_in_reach() {
    let mut value = Table::EMPTY.value[0];
    value.least = kani::any();
    value.most = kani::any();
    value.start = kani::any();
    value.per_second = kani::any();
    kani::assume(table::look_at_value(&value, 0).is_ok());
    let wanted = any_span();
    let [least, most] = within(&value, wanted);
    assert!(value.least <= least && least <= value.start && value.start <= most && most <= value.most);
    let now = table::toward(&value, any_in([least, most]), any_in(wanted), kani::any());
    assert!(least <= now && now <= most);
}

/// Whatever is asked of a live value, and of one that nothing moves.
#[kani::proof]
#[kani::unwind(17)]
fn what_is_asked_is_in_reach() {
    let mut one = Table { values: 1, ..Table::EMPTY };
    let value: &mut Value = &mut one.value[0];
    value.least = kani::any();
    value.most = kani::any();
    value.start = kani::any();
    value.is_live = kani::any();
    value.per_second = Some(any_in([SLOWEST, BOUND]));
    kani::assume(table::look_at_value(value, 0).is_ok());
    let [least, most] = reach(&one)[0];
    let mut now = [0; table::VALUES];
    now[0] = any_in([least, most]);
    table::tick(&one, &mut now, &kani::any());
    assert!(least <= now[0] && now[0] <= most);
}

/// ELC-I3 for a servo: every width within the wave's reach is one that the servo takes.
#[kani::proof]
fn a_wave_that_is_kept_is_a_place() {
    let (width, pulse): (Span, Span) = (kani::any(), kani::any());
    if keeps(width, pulse) {
        let now = any_in(width);
        assert!(pulse[0] <= now && now <= pulse[1]);
    }
}
