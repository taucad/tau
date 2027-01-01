//! What a circuit has to be before anything is worked out from it, so that nothing after the reader asks again.
//!
//! Proved in `core/proofs/src/electronics_usd.rs`, which reads this file by its path.

use crate::protocol::circuit::{Actuator, ChannelKind, Functions, Join, Kind, NetRole, Number, Part, Pin, Regulator, Role, Source, Way};

/// What a file's version of the names lets the reader do.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Opens {
    /// Every name is known, and one that is not is a mistake.
    Read,
    /// A newer Rev0 wrote it. It may be looked at, and none of its tests runs.
    Newer,
    /// It says no version, or one that never was.
    Refused,
}

pub fn opens(stated: Option<i32>, known: i32) -> Opens {
    match stated {
        Some(version) if version > known => Opens::Newer,
        Some(version) if version >= 1 => Opens::Read,
        _ => Opens::Refused,
    }
}

/// A number with its range, from what the file states of it. `None` when it is no number, or lies outside its range.
pub fn ranged(value: f64, ends: [Option<f64>; 2], share: f64, is_assumed: bool) -> Option<Number> {
    let number = Number {
        least: ends[0].unwrap_or(value * (1.0 - share)),
        value,
        most: ends[1].unwrap_or(value * (1.0 + share)),
        is_assumed,
    };
    is_ordered(&number).then_some(number)
}

fn is_ordered(number: &Number) -> bool {
    number.least.is_finite() && number.most.is_finite() && number.least <= number.value && number.value <= number.most
}

/// A number of a part or of a pin that a rule here is about.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Which {
    Resistance,
    Capacitance,
    Inductance,
    SeriesResistance,
    Forward,
    Softness,
    Position,
    ContactResistance,
    Draw,
    PinsCurrent,
    Thermal,
    Rating(u8),
    Wire,
    Source,
    SourceVolts,
    SourceResistance,
    SourceCurrent,
    Regulator,
    RegulatorVolts,
    InputLeast,
    InputMost,
    Dropout,
    Efficiency,
    RegulatorOwn,
    RegulatorCurrent,
    Actuator,
    Pulse,
    Period,
    Angle,
    Speed,
    Torque,
    ActuatorIdle,
    ActuatorStall,
    Survives,
    Works,
    PinCurrent,
    Reads,
    Leak,
    PinCapacitance,
    OutResistance,
    Pull,
}

/// Why a circuit is not read.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Fault {
    /// It has another count of pins than its kind.
    Pins { needs: u32 },
    /// Its kind cannot be without it.
    Missing(Which),
    /// It is below or above what it can be.
    Size(Which),
    /// Two of its three pins are one.
    SamePin(Which),
    /// More comes out of the horn than goes in: stall current times least volts is below stall torque times greatest speed.
    MakesPower,
    /// Its high is more than its rail leaves at its greatest current, or its low less than what is left there.
    GivesHigh,
    GivesLow,
}

fn is_from(number: &Number, least: f64) -> bool {
    is_ordered(number) && number.least >= least
}

fn is_above(number: &Number, least: f64) -> bool {
    is_ordered(number) && number.least > least
}

fn hold(is_so: bool, fault: Fault) -> Result<(), Fault> {
    if is_so { Ok(()) } else { Err(fault) }
}

fn above_nought(number: Option<f64>, which: Which) -> Result<(), Fault> {
    hold(number.is_none_or(|number| number > 0.0 && number.is_finite()), Fault::Size(which))
}

/// Both ends are numbers, and the first is no more than the second.
fn in_order(ends: [Option<f64>; 2], which: Which) -> Result<(), Fault> {
    let is_number = |end: Option<f64>| end.is_none_or(f64::is_finite);
    let is_so = match ends {
        [Some(least), Some(most)] => least <= most,
        _ => true,
    };
    hold(is_so && is_number(ends[0]) && is_number(ends[1]), Fault::Size(which))
}

/// What the part must have to be of its kind, and what each of its numbers may be. After this, `laws` leaves no law of the part
/// out for want of a number.
pub fn look_at_part(part: &Part) -> Result<(), Fault> {
    let pins = |needs: u32| hold(part.pins == needs, Fault::Pins { needs });
    let need = |number: Option<Number>, which: Which| match number {
        Some(number) => hold(is_above(&number, 0.0), Fault::Size(which)),
        None => Err(Fault::Missing(which)),
    };
    match part.kind {
        Kind::Resistor | Kind::Fuse => {
            pins(2)?;
            need(part.resistance, Which::Resistance)?;
        }
        Kind::Capacitor => {
            pins(2)?;
            need(part.capacitance, Which::Capacitance)?;
        }
        Kind::Inductor => {
            pins(2)?;
            need(part.inductance, Which::Inductance)?;
            need(part.series_resistance, Which::SeriesResistance)?;
        }
        Kind::Diode | Kind::Led => {
            pins(2)?;
            let Some((volts, amperes)) = part.forward else { return Err(Fault::Missing(Which::Forward)) };
            hold(is_from(&volts, 0.0) && volts.value > 0.0 && amperes > 0.0 && amperes.is_finite(), Fault::Size(Which::Forward))?;
            above_nought(Some(part.softness), Which::Softness)?;
        }
        // One with more legs has them joined inside.
        Kind::Switch | Kind::Button => hold(part.pins >= 2, Fault::Pins { needs: 2 })?,
        Kind::Potentiometer => {
            pins(3)?;
            need(part.resistance, Which::Resistance)?;
            hold((0.0..=1.0).contains(&part.position), Fault::Size(Which::Position))?;
        }
        Kind::Transistor => pins(3)?,
        Kind::Source | Kind::Battery => look_at_source(&part.source.ok_or(Fault::Missing(Which::Source))?)?,
        Kind::Regulator => look_at_regulator(&part.regulator.ok_or(Fault::Missing(Which::Regulator))?)?,
        Kind::Wire => {
            pins(2)?;
            let Some((area, length)) = part.wire else { return Err(Fault::Missing(Which::Wire)) };
            above_nought(Some(area), Which::Wire)?;
            above_nought(Some(length), Which::Wire)?;
        }
        Kind::Servo | Kind::Motor => {
            let least_volts = part.rating[0].ok_or(Fault::Missing(Which::Rating(0)))?;
            look_at_actuator(&part.actuator.ok_or(Fault::Missing(Which::Actuator))?, least_volts)?;
        }
        Kind::Crystal | Kind::Connector | Kind::Breadboard | Kind::Module | Kind::Chip | Kind::Sensor => {}
    }
    if let Some(draw) = part.draw {
        hold(part.supply.is_some() && part.back.is_some(), Fault::Missing(Which::Draw))?;
        hold(part.supply != part.back, Fault::SamePin(Which::Draw))?;
        in_order(draw.map(Some), Which::Draw)?;
    }
    if let Some(ohms) = part.series_resistance {
        hold(is_from(&ohms, 0.0), Fault::Size(Which::SeriesResistance))?;
    }
    if let Some(ohms) = part.contact_resistance {
        hold(is_from(&ohms, 0.0), Fault::Size(Which::ContactResistance))?;
    }
    above_nought(part.pins_current_most, Which::PinsCurrent)?;
    above_nought(part.thermal_resistance, Which::Thermal)?;
    in_order([part.rating[0], part.rating[1]], Which::Rating(1))?;
    above_nought(part.rating[2], Which::Rating(2))?;
    above_nought(part.rating[3], Which::Rating(3))?;
    in_order([part.rating[4], part.rating[5]], Which::Rating(5))
}

fn look_at_source(source: &Source) -> Result<(), Fault> {
    hold(source.plus != source.minus, Fault::SamePin(Which::Source))?;
    hold(is_ordered(&source.volts), Fault::Size(Which::SourceVolts))?;
    hold(is_from(&source.resistance, 0.0), Fault::Size(Which::SourceResistance))?;
    above_nought(source.current_most, Which::SourceCurrent)
}

/// `Regulator.Fair` of `specs/physics/Electronics.lean`.
fn look_at_regulator(regulator: &Regulator) -> Result<(), Fault> {
    let [input, output, back] = [regulator.input, regulator.output, regulator.back];
    hold(input != output && input != back && output != back, Fault::SamePin(Which::Regulator))?;
    hold(is_from(&regulator.volts, 0.0), Fault::Size(Which::RegulatorVolts))?;
    above_nought(Some(regulator.input_least), Which::InputLeast)?;
    let input_most = regulator.input_most.ok_or(Fault::Missing(Which::InputMost))?;
    hold(regulator.input_least <= input_most && input_most.is_finite(), Fault::Size(Which::InputMost))?;
    let dropout = regulator.dropout.unwrap_or(0.0);
    hold(dropout >= 0.0 && dropout.is_finite(), Fault::Size(Which::Dropout))?;
    match (regulator.way, regulator.efficiency_least) {
        (Way::Switching, None) => return Err(Fault::Missing(Which::Efficiency)),
        (_, Some(share)) => hold(share > 0.0 && share <= 1.0, Fault::Size(Which::Efficiency))?,
        (Way::Linear, None) => {}
    }
    hold(is_from(&regulator.own, 0.0), Fault::Size(Which::RegulatorOwn))?;
    above_nought(regulator.current_most, Which::RegulatorCurrent)
}

/// `Servo.Fair` of `specs/physics/Electronics.lean`, at the ends of the ranges where it is hardest.
fn look_at_actuator(actuator: &Actuator, least_volts: f64) -> Result<(), Fault> {
    let [signal, supply, back] = [actuator.signal, actuator.supply, actuator.back];
    hold(signal != supply && signal != back && supply != back, Fault::SamePin(Which::Actuator))?;
    let [first, last] = actuator.pulse;
    hold(first > 0.0 && first < last && last.is_finite(), Fault::Size(Which::Pulse))?;
    let [first, last] = actuator.period;
    // Without a greatest period it takes any.
    hold(first >= 0.0 && first <= last && last > 0.0, Fault::Size(Which::Period))?;
    let [first, last] = actuator.angle;
    hold(first.is_finite() && last.is_finite() && first < last, Fault::Size(Which::Angle))?;
    above_nought(Some(actuator.speed_most), Which::Speed)?;
    hold(is_above(&actuator.torque_stall, 0.0), Fault::Size(Which::Torque))?;
    hold(is_from(&actuator.current_idle, 0.0), Fault::Size(Which::ActuatorIdle))?;
    hold(is_ordered(&actuator.current_stall) && actuator.current_idle.most <= actuator.current_stall.least, Fault::Size(Which::ActuatorStall))?;
    hold(least_volts > 0.0 && least_volts.is_finite(), Fault::Size(Which::Rating(0)))?;
    hold(pays(actuator, least_volts), Fault::MakesPower)
}

/// No more leaves at the horn than comes in at the supply, whatever the copy of the part.
pub fn pays(actuator: &Actuator, least_volts: f64) -> bool {
    actuator.torque_stall.most * actuator.speed_most <= actuator.current_stall.least * least_volts
}

/// `rail` is what the pin of its domain gives at least, where the file says so.
pub fn look_at_pin(pin: &Pin, rail: Option<f64>) -> Result<(), Fault> {
    in_order(pin.survives, Which::Survives)?;
    in_order(pin.works, Which::Works)?;
    above_nought(pin.current_most, Which::PinCurrent)?;
    in_order([pin.reads_low, pin.reads_high], Which::Reads)?;
    // Between the two nothing is said, and a pin that is high and low at once is none.
    hold(pin.reads_low.is_none() || pin.reads_low != pin.reads_high, Fault::Size(Which::Reads))?;
    hold(pin.leak.is_none_or(|leak| leak >= 0.0 && leak.is_finite()), Fault::Size(Which::Leak))?;
    hold(pin.capacitance.is_none_or(|farads| is_from(&farads, 0.0)), Fault::Size(Which::PinCapacitance))?;
    match pin.pull_resistance {
        Some(ohms) => hold(is_above(&ohms, 0.0), Fault::Size(Which::Pull))?,
        None => hold(pin.pull == crate::protocol::circuit::Pull::None, Fault::Missing(Which::Pull))?,
    }
    let number = |volts: Option<f64>| volts.is_none_or(f64::is_finite);
    hold(number(pin.gives_high), Fault::GivesHigh)?;
    hold(number(pin.gives_low), Fault::GivesLow)?;
    let Some(ohms) = pin.out_resistance else { return Ok(()) };
    hold(is_above(&ohms, 0.0), Fault::Size(Which::OutResistance))?;
    let Some(limit) = pin.current_most else { return Ok(()) };
    let drop = ohms.most * limit;
    if let (Some(high), Some(rail)) = (pin.gives_high, rail) {
        hold(high + drop <= rail, Fault::GivesHigh)?;
    }
    match pin.gives_low {
        Some(low) => hold(drop <= low, Fault::GivesLow),
        None => Ok(()),
    }
}

/// What a net is for, when the file does not say. A net's name is never asked.
pub fn role_of(pins: impl Iterator<Item = Role>) -> NetRole {
    let mut found = NetRole::Signal;
    for role in pins {
        match role {
            Role::Ground => return NetRole::Ground,
            Role::PowerIn | Role::PowerOut | Role::Power => found = NetRole::Power,
            Role::Passive | Role::Input | Role::Output | Role::Bidirectional | Role::OpenDrain | Role::Analog | Role::NoConnect => {}
        }
    }
    found
}

/// One more join: the two sets of its ends are one set. Each pin has the number of its set.
pub fn unite(sets: &mut [u32], a: u32, b: u32) {
    let (Some(&to), Some(&from)) = (sets.get(a as usize), sets.get(b as usize)) else { return };
    let mut at = 0;
    while at < sets.len() {
        if sets[at] == from {
            sets[at] = to;
        }
        at += 1;
    }
}

/// The set of each pin after all these joins: its metal, or with the wires among them what it touches.
pub fn united(pins: u32, joins: &[Join], wires: impl Iterator<Item = [u32; 2]>) -> Vec<u32> {
    let mut sets: Vec<u32> = (0..pins).collect();
    for join in joins {
        unite(&mut sets, join.a, join.b);
    }
    for [a, b] in wires {
        unite(&mut sets, a, b);
    }
    sets
}

/// The pin from which volts are counted: a minus of a source among the pins of the ground net, the first that is on the ground of
/// a board which runs a program, or else the first. Another source's minus there may be on another metal, as that of a servo's
/// own supply is when a jumper joins it: the wire has ohms. Volts are counted from one metal all the same, and whether the grounds
/// are joined is asked where the wiring is held against the nets. `None`: no source has its minus on this net.
pub fn ground_of(net: &[u32], is_minus: impl Fn(u32) -> bool, is_of_board: impl Fn(u32) -> bool) -> Option<u32> {
    let mut first = None;
    let mut at = 0;
    while at < net.len() {
        let pin = net[at];
        at += 1;
        if !is_minus(pin) {
            continue;
        }
        if is_of_board(pin) {
            return Some(pin);
        }
        first = first.or(Some(pin));
    }
    first
}

/// Why a channel can drive nothing.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum NoChannel {
    /// The pin is not of the part that runs the program.
    OtherPart,
    /// The chip has no number for the pin.
    NoGpio,
    /// The pin cannot do that.
    Cannot,
    NoPeriod,
}

/// Whether a program can drive a pin, and by which number of the chip.
pub fn channel_of(pin: &Pin, controller: u32, kind: ChannelKind, period: Option<f64>) -> Result<u8, NoChannel> {
    if pin.part != controller {
        return Err(NoChannel::OtherPart);
    }
    let Some(gpio) = pin.gpio else { return Err(NoChannel::NoGpio) };
    let needs = match kind {
        ChannelKind::Level => Functions::GPIO,
        ChannelKind::Pwm => Functions::PWM,
    };
    // A pin of which the file says nothing is taken at the program's word.
    if pin.functions.0 != 0 && pin.functions.0 & needs == 0 {
        return Err(NoChannel::Cannot);
    }
    match (kind, period) {
        (ChannelKind::Level, _) => Ok(gpio),
        (ChannelKind::Pwm, Some(period)) if period > 0.0 && period.is_finite() => Ok(gpio),
        (ChannelKind::Pwm, _) => Err(NoChannel::NoPeriod),
    }
}

/// Whether a wave of these widths always means a place to an actuator that takes those.
pub fn keeps(width: [i64; 2], pulse: [i64; 2]) -> bool {
    pulse[0] <= width[0] && width[1] <= pulse[1]
}
