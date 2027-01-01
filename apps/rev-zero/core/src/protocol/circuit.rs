//! A circuit as plain data: what the proved functions of wiring, of the rules and of the bench read.
//!
//! Nothing here has a name in words. A part, a pin, a net and a joint are their places in the lists of [`Circuit`], so a
//! sentence about one is made by the caller, who has the names. The module has no dependencies.
//!
//! Units are those of the schema: volts, amperes, ohms, farads, henries, seconds, radians, newton metres, kelvin.

/// A number of the model with the range that it may lie in. `least <= value <= most`, which the reader holds.
/// A tolerance is not kept: the reader has turned it into `least` and `most`.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Number {
    pub least: f64,
    pub value: f64,
    pub most: f64,
    /// Nobody measured it and no maker prints it. A result that read it says so (ELC-D30).
    pub is_assumed: bool,
}

/// `tau:elec:part:kind`.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Kind {
    Resistor,
    Capacitor,
    Inductor,
    Diode,
    Led,
    Switch,
    Button,
    Potentiometer,
    Transistor,
    Source,
    Battery,
    Regulator,
    Fuse,
    Crystal,
    Connector,
    Wire,
    Breadboard,
    Module,
    Chip,
    Servo,
    Motor,
    Sensor,
}

/// `tau:elec:pin:role`.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Role {
    Passive,
    /// It takes its part's supply.
    PowerIn,
    /// It gives a supply and nothing else may drive its wire.
    PowerOut,
    /// A rail that is brought out: it may feed others and may be fed. It feeds as `PowerOut` does for `fed`, and is
    /// no driver for `one-driver`.
    Power,
    Ground,
    Input,
    Output,
    Bidirectional,
    OpenDrain,
    Analog,
    NoConnect,
}

/// `tau:elec:pin:pull`.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Pull {
    None,
    /// To the pin of its domain.
    Up,
    /// To its part's return.
    Down,
}

/// `tau:elec:pin:functions`, one bit each.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Functions(pub u8);

impl Functions {
    pub const GPIO: u8 = 1;
    pub const PWM: u8 = 2;
    pub const ADC: u8 = 4;
}

/// One pin of one part.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Pin {
    /// Its part, as a place in [`Circuit::parts`].
    pub part: u32,
    /// `tau:elec:pin:number`. In a name a pin is this number when it has one (ELC-D7).
    pub number: Option<u32>,
    /// `tau:elec:pin:gpio`: the pin as its board's chip numbers it, which is what a program's table names. GP15 of a Pico
    /// is 15 here and 20 in `number`. A channel on a pin without one is refused where the file is read.
    pub gpio: Option<u8>,
    pub role: Role,
    pub functions: Functions,
    /// `tau:elec:pin:domain`: the pin whose volts are this pin's high.
    pub domain: Option<u32>,
    /// `tau:elec:pin:logicSupply`: a rail for logic, which no actuator may be fed from.
    pub is_logic_supply: bool,
    /// `tau:elec:pin:voltage:min` and `:max`: what it survives, counted from its part's return when the part has one,
    /// and from the circuit's ground otherwise.
    pub survives: [Option<f64>; 2],
    /// `tau:elec:pin:works:min` and `:max`.
    pub works: [Option<f64>; 2],
    /// `tau:elec:pin:current:max`.
    pub current_most: Option<f64>,
    /// `tau:elec:pin:high:min` and `:low:max`: what it reads.
    pub reads_high: Option<f64>,
    pub reads_low: Option<f64>,
    /// `tau:elec:pin:out:high:min`, `:out:low:max` and `:out:resistance`: what it gives.
    pub gives_high: Option<f64>,
    pub gives_low: Option<f64>,
    pub out_resistance: Option<Number>,
    /// `tau:elec:pin:leak`: the most that goes in or out of a pin that reads.
    pub leak: Option<f64>,
    pub capacitance: Option<Number>,
    pub pull: Pull,
    pub pull_resistance: Option<Number>,
}

/// `tau:elec:source:*`.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Source {
    pub plus: u32,
    pub minus: u32,
    pub volts: Number,
    pub current_most: Option<f64>,
    /// Nought is allowed, and then the source holds.
    pub resistance: Number,
    pub is_present: bool,
}

/// `tau:elec:regulator:way`.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Way {
    /// It takes the current that it gives.
    Linear,
    /// It takes the power that it gives, over its efficiency.
    Switching,
}

/// `tau:elec:regulator:*`.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Regulator {
    pub input: u32,
    pub output: u32,
    pub back: u32,
    pub way: Way,
    pub volts: Number,
    pub input_least: f64,
    pub input_most: Option<f64>,
    pub dropout: Option<f64>,
    pub efficiency_least: Option<f64>,
    pub own: Number,
    pub current_most: Option<f64>,
}

/// `tau:elec:actuator:*`. Only a servo that reads the width of a pulse is in schema 1.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Actuator {
    /// The joint that it turns, by its number in the scene.
    pub joint: u32,
    pub signal: u32,
    pub supply: u32,
    pub back: u32,
    pub pulse: [f64; 2],
    pub period: [f64; 2],
    pub angle: [f64; 2],
    pub speed_most: f64,
    pub torque_stall: Number,
    pub current_idle: Number,
    pub current_stall: Number,
}

/// One part. A number that the part does not have is `None`; which kinds must have which is the reader's table.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Part {
    pub kind: Kind,
    /// The part that this one is inside (a diode inside a module), or `None` at the top of its circuit.
    pub inside: Option<u32>,
    /// Its pins are `Circuit::pins[first_pin .. first_pin + pins]`, in the order of the library's file.
    pub first_pin: u32,
    pub pins: u32,
    pub resistance: Option<Number>,
    pub capacitance: Option<Number>,
    pub inductance: Option<Number>,
    pub series_resistance: Option<Number>,
    pub is_polarised: bool,
    /// `tau:elec:part:forward:voltage` and `:forward:current`: a point that the diode's curve goes through.
    pub forward: Option<(Number, f64)>,
    pub softness: f64,
    pub is_closed: bool,
    pub position: f64,
    pub contact_resistance: Option<Number>,
    /// `tau:elec:part:supply` and `:return`, with `:current:idle` and `:current:max`: its own draw.
    pub supply: Option<u32>,
    pub back: Option<u32>,
    pub draw: Option<[f64; 2]>,
    pub pins_current_most: Option<f64>,
    pub thermal_resistance: Option<f64>,
    pub seated_in: Option<u32>,
    /// `tau:elec:wire:area` and `:length`.
    pub wire: Option<(f64, f64)>,
    pub source: Option<Source>,
    pub regulator: Option<Regulator>,
    pub actuator: Option<Actuator>,
    /// `tau:elec:rating:*`: volts least and most, amperes, watts, kelvin least and most.
    pub rating: [Option<f64>; 6],
}

/// What makes two pins one metal.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum By {
    /// One pin sits in the other: a hole, a socket, a connector. It may be taken out, which is a fault to try.
    Seat,
    /// A part joins them inside: a strip of a breadboard, a rail of a module.
    Inside,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Join {
    pub a: u32,
    pub b: u32,
    pub by: By,
}

/// `tau:elec:net:role`. It is written, or it comes from the pins (a net with a `Ground` pin is `Ground`, else one with a
/// `PowerIn`, `PowerOut` or `Power` pin is `Power`). It is never guessed from the net's name.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum NetRole {
    Signal,
    Power,
    Ground,
}

/// Pins that are meant to be one.
#[derive(Clone, Debug, PartialEq)]
pub struct Net {
    pub pins: Vec<u32>,
    pub role: NetRole,
    pub volts: Option<f64>,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum ChannelKind {
    Level,
    Pwm,
}

/// `tau:elec:channel:unarmed`.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Unarmed {
    Low,
    High,
    Open,
}

/// What a program does with one pin. The program's values and formulas are not here: they are the table of `core/link`.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Channel {
    /// The part that runs the program.
    pub controller: u32,
    pub pin: u32,
    pub kind: ChannelKind,
    pub period: Option<f64>,
    pub unarmed: Unarmed,
}

#[derive(Clone, Debug, PartialEq)]
pub struct Circuit {
    /// `tau:elec:schema`.
    pub schema: u32,
    pub parts: Vec<Part>,
    pub pins: Vec<Pin>,
    pub joins: Vec<Join>,
    pub nets: Vec<Net>,
    pub channels: Vec<Channel>,
    /// `tau:elec:circuit:ground` names a net. This is the minus pin of a source among that net's pins, and volts are counted
    /// from its metal. A net that a wire runs through lies on several metals, and only a source's minus says which one is
    /// nought. The reader takes one that is on a board's ground where the net has several, and refuses a net that has none.
    pub ground: Option<u32>,
}

/// What touches, worked out once by `wiring.rs` and given to every rule. Each list has one entry for each pin.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Sets {
    /// The number of the pin's set for the question "what touches what": seats, joins and wires.
    pub touch: Vec<u32>,
    /// The number of its metal for the question "what volts": seats and joins, and nothing that resists.
    pub metal: Vec<u32>,
}

/// "Wired as meant": what is built, held against what is meant, on the pins of real parts. Empty lists are a pass.
#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct Meant {
    /// Two pins of one net that do not touch.
    pub open: Vec<[u32; 2]>,
    /// Two pins of two nets that touch.
    pub bridged: Vec<[u32; 2]>,
}

/// Whether a law makes one island of its two ends.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Sort {
    /// Its current depends on the volts at both ends. Its ends are in one island. A `Drives` law has three ends and puts
    /// `a` into one island with `b` and with `low`.
    Edge,
    /// A current that does not depend on the volts. It joins nothing, and is a given at each end.
    Load,
    /// It fixes the volts of `a` over `b` whatever current flows. `a` is held when `b` is, and then it joins nothing.
    /// Between two metals of which neither is held it joins them as an edge does, since each then depends on the other.
    Hold,
}

/// When a law is read.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum When {
    Always,
    /// Only by a solve of what changes over time. A steady solve does not read it, and it is no factor there.
    OverTime,
    /// Only by a steady solve.
    Steady,
}

/// What a law says of the current from pin `a` to pin `b` through the part.
#[derive(Clone, Copy, Debug, PartialEq)]
pub enum Form {
    /// Volts over ohms.
    Resists(Number),
    /// Farads times how fast the volts change.
    Stores(Number),
    /// Its volts are henries times how fast the current changes.
    Coils(Number),
    /// One way, from `a` to `b`, by a curve through a point. Forward and up to `amperes` its volts are between nought
    /// and `volts.most`.
    Passes { volts: Number, amperes: f64, softness: f64 },
    /// A switch or a button. It conducts as a join does when closed, and not at all when open. It is an edge in both.
    Switches { is_closed: bool },
    /// A transistor. A solve of an island that has one is refused by name in schema 1.
    Follows,
    /// A source: `volts` from `b` up to `a`, behind `ohms`. With no ohms at all it holds.
    Feeds { volts: Number, ohms: Number },
    /// A regulator's output: `a` is held at `volts` over `b`, under the needed check of its input.
    Holds(Number),
    /// Amperes within a range, from `a` to `b`: out of the metal of `a` and into the metal of `b`. With a least that is
    /// not below nought it is what a part uses up, and it flows only while `a` is above `b`: a part that takes current
    /// never pulls its supply below its return. With a least below nought it also gives current back, whatever the volts.
    Takes([f64; 2]),
    /// A regulator's input: what its output's island gave, by its way, with its own draw. A kept answer. It is used up
    /// as a `Takes` is, and flows only while `a` is above `b`.
    Converts { way: Way, efficiency_least: Option<f64>, own: Number },
    /// A pin that a program drives: to `a` from the pin of its domain when high and from its part's return when low,
    /// through `ohms`. `b` is the domain's pin; `low` is the return's. While its channel says `Open` it conducts to
    /// neither.
    Drives { ohms: Number, low: u32 },
}

#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Law {
    pub part: u32,
    pub a: u32,
    pub b: u32,
    pub form: Form,
    pub sort: Sort,
    pub when: When,
}

impl Law {
    /// Whether a circuit at rest reads it.
    pub fn is_steady(&self) -> bool {
        self.when != When::OverTime
    }

    /// Whether one of its ends is such a pin.
    pub fn touches(&self, is_it: impl Fn(u32) -> bool) -> bool {
        let low = if let Form::Drives { low, .. } = self.form { low } else { self.a };
        is_it(self.a) || is_it(self.b) || is_it(low)
    }
}

/// Ohm metres of a wire: copper at 20 degrees.
pub const COPPER: f64 = 1.72e-8;

fn times(number: Number, by: f64) -> Number {
    Number { least: number.least * by, value: number.value * by, most: number.most * by, is_assumed: number.is_assumed }
}

fn law(part: u32, a: u32, b: u32, form: Form, sort: Sort, when: When) -> Law {
    Law { part, a, b, form, sort, when }
}

/// The pin from which a part's pins count their volts: its own return, or else its actuator's, its regulator's, or its
/// source's minus.
pub fn back_of(part: &Part) -> Option<u32> {
    part.back.or(part.actuator.map(|actuator| actuator.back)).or(part.regulator.map(|regulator| regulator.back)).or(part.source.map(|source| source.minus))
}

/// The pin that feeds a part: its own supply, or else its actuator's, or its regulator's input.
pub fn supply_of(part: &Part) -> Option<u32> {
    part.supply.or(part.actuator.map(|actuator| actuator.supply)).or(part.regulator.map(|regulator| regulator.input))
}

/// The laws of one part, and of its pins. This is the one place that says which word is an edge, a load or a hold:
/// islands, names, the rules and the lowering for a solver all begin here (ELC-D33).
///
/// A part inside another has its own laws under its own number. A part whose needed number is missing has no law for it:
/// the reader has refused such a circuit before this is called.
pub fn laws(circuit: &Circuit, at: u32) -> Vec<Law> {
    let mut all = Vec::new();
    each_law(circuit, at, |law| all.push(law));
    all
}

/// Hands out what [`laws`] lists, in its order. The prover reads this one: it cannot follow a list that grows.
pub fn each_law(circuit: &Circuit, at: u32, mut take: impl FnMut(Law)) {
    let part = &circuit.parts[at as usize];
    let pin = |place: u32| part.first_pin + place;
    match part.kind {
        Kind::Resistor | Kind::Fuse => {
            if let Some(ohms) = part.resistance {
                take(law(at, pin(0), pin(1), Form::Resists(ohms), Sort::Edge, When::Always));
            }
        }
        Kind::Capacitor => {
            if let Some(farads) = part.capacitance {
                take(law(at, pin(0), pin(1), Form::Stores(farads), Sort::Edge, When::OverTime));
            }
        }
        Kind::Inductor => {
            if let Some(ohms) = part.series_resistance {
                take(law(at, pin(0), pin(1), Form::Resists(ohms), Sort::Edge, When::Steady));
            }
            if let Some(henries) = part.inductance {
                take(law(at, pin(0), pin(1), Form::Coils(henries), Sort::Edge, When::OverTime));
            }
        }
        Kind::Diode | Kind::Led => {
            if let Some((volts, amperes)) = part.forward {
                take(law(at, pin(0), pin(1), Form::Passes { volts, amperes, softness: part.softness }, Sort::Edge, When::Always));
            }
        }
        Kind::Switch | Kind::Button => {
            take(law(at, pin(0), pin(1), Form::Switches { is_closed: part.is_closed }, Sort::Edge, When::Always));
        }
        Kind::Potentiometer => {
            if let Some(ohms) = part.resistance {
                take(law(at, pin(0), pin(1), Form::Resists(times(ohms, part.position)), Sort::Edge, When::Always));
                take(law(at, pin(1), pin(2), Form::Resists(times(ohms, 1.0 - part.position)), Sort::Edge, When::Always));
            }
        }
        Kind::Transistor => {
            take(law(at, pin(0), pin(1), Form::Follows, Sort::Edge, When::Always));
            take(law(at, pin(1), pin(2), Form::Follows, Sort::Edge, When::Always));
        }
        Kind::Source | Kind::Battery => {
            if let Some(source) = part.source {
                if source.is_present {
                    let sort = if source.resistance.most == 0.0 { Sort::Hold } else { Sort::Edge };
                    take(law(at, source.plus, source.minus, Form::Feeds { volts: source.volts, ohms: source.resistance }, sort, When::Always));
                }
            }
        }
        Kind::Regulator => {
            if let Some(regulator) = part.regulator {
                take(law(at, regulator.output, regulator.back, Form::Holds(regulator.volts), Sort::Hold, When::Always));
                let form = Form::Converts { way: regulator.way, efficiency_least: regulator.efficiency_least, own: regulator.own };
                take(law(at, regulator.input, regulator.back, form, Sort::Load, When::Always));
            }
        }
        Kind::Wire => {
            if let Some((area, length)) = part.wire {
                let ohms = COPPER * length / area;
                let ohms = Number { least: ohms, value: ohms, most: ohms, is_assumed: false };
                take(law(at, pin(0), pin(1), Form::Resists(ohms), Sort::Edge, When::Always));
            }
        }
        Kind::Crystal | Kind::Connector | Kind::Breadboard => {}
        Kind::Module | Kind::Chip | Kind::Sensor => {
            if let (Some(supply), Some(back), Some(draw)) = (part.supply, part.back, part.draw) {
                take(law(at, supply, back, Form::Takes(draw), Sort::Load, When::Always));
            }
        }
        Kind::Servo | Kind::Motor => {
            if let Some(actuator) = part.actuator {
                let takes = [actuator.current_idle.least, actuator.current_stall.most];
                take(law(at, actuator.supply, actuator.back, Form::Takes(takes), Sort::Load, When::Always));
            }
        }
    }
    let mut place = part.first_pin;
    while place < part.first_pin + part.pins {
        pin_laws(circuit, at, place, &mut take);
        place += 1;
    }
}

/// Whether a program drives this pin: an output, or a pin of two ways that a channel names.
pub fn is_driven(circuit: &Circuit, pin: u32) -> bool {
    match circuit.pins[pin as usize].role {
        Role::Output => true,
        Role::Bidirectional => circuit.channels.iter().any(|channel| channel.pin == pin),
        _ => false,
    }
}

/// Whether the pin reads: an input, an analog pin, or a pin of two ways that no channel names.
pub fn is_reading(circuit: &Circuit, pin: u32) -> bool {
    match circuit.pins[pin as usize].role {
        Role::Input | Role::Analog => true,
        Role::Bidirectional => !is_driven(circuit, pin),
        _ => false,
    }
}

fn pin_laws(circuit: &Circuit, at: u32, place: u32, take: &mut impl FnMut(Law)) {
    let part = &circuit.parts[at as usize];
    let pin = &circuit.pins[place as usize];
    let back = back_of(part).filter(|back| *back != place);
    // A pin is no rail of itself: no law has both ends on one pin.
    let domain = pin.domain.filter(|domain| *domain != place);
    if is_driven(circuit, place) {
        if let (Some(ohms), Some(domain), Some(back)) = (pin.out_resistance, domain, back) {
            take(law(at, place, domain, Form::Drives { ohms, low: back }, Sort::Edge, When::Always));
        }
    }
    if is_reading(circuit, place) {
        // A leak is no current from nowhere. It comes from the part's supply or goes to its return, so it is two laws.
        if let Some(leak) = pin.leak {
            if let Some(back) = back {
                take(law(at, place, back, Form::Takes([0.0, leak]), Sort::Load, When::Always));
            }
            if let Some(supply) = supply_of(part).filter(|supply| *supply != place) {
                take(law(at, supply, place, Form::Takes([0.0, leak]), Sort::Load, When::Always));
            }
        }
        if let (Some(farads), Some(back)) = (pin.capacitance, back) {
            take(law(at, place, back, Form::Stores(farads), Sort::Edge, When::OverTime));
        }
    }
    if let Some(ohms) = pin.pull_resistance {
        let to = match pin.pull {
            Pull::None => None,
            Pull::Up => domain,
            Pull::Down => back,
        };
        if let Some(to) = to {
            take(law(at, place, to, Form::Resists(ohms), Sort::Edge, When::Always));
        }
    }
}

/// What `islands` refuses with: regulators whose inputs read each other's outputs round in a circle, so that none of their
/// islands could be worked out first. The parts, by their places, in the order of the circle.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Circle {
    pub regulators: Vec<u32>,
}

/// Metals and laws that are worked out together, and alone. From `islands`.
///
/// Metals that are not held are joined when an edge lies between them, whatever its `when` and whatever a switch's state,
/// and when a hold lies between them. A class that no law touches is no island: an empty strip of a breadboard is none.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Island {
    /// Its metals that are not held, by their numbers in [`Sets::metal`], sorted.
    pub metals: Vec<u32>,
    /// Its laws, as places in the list of all laws of the circuit, sorted: its edges, the holds and edges that reach a
    /// held metal at its edge, and the loads with an end in it.
    pub laws: Vec<u32>,
    /// The held metals at its edge.
    pub held: Vec<u32>,
    /// Islands whose kept answers it reads (a regulator's output, for its input). They are worked out first.
    pub reads: Vec<u32>,
    /// With every switch open and every channel as it is while unarmed, each of its metals reaches a held metal through
    /// laws that conduct steadily. A solve asks the same again for the state that it solves: where the answer is no,
    /// nothing holds the island in that state, it is not solved there, every limit on it fails, and its loads count as
    /// nought in every island, in that state. The bound of `survives` does not read this.
    pub is_held: bool,
}

/// The rules of wiring of schema 1.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[cfg_attr(not(kani), derive(uniffi::Enum))]
pub enum Rule {
    OneDriver,
    Fed,
    Driven,
    LeftAlone,
    RightWay,
    LevelsKnown,
    Seated,
    UnarmedHeld,
    PinCurrent,
    LogicSupply,
    OneGround,
    Survives,
    LowVoltage,
}

impl Rule {
    /// A rule of safety is never set aside, and no board is armed unless each has passed (ELC-D20).
    pub const fn is_safety(self) -> bool {
        matches!(self, Rule::LogicSupply | Rule::OneGround | Rule::Survives | Rule::LowVoltage)
    }

    /// `tau:verify:rule` on a check of kind `rule`, and the id in the table of rules.
    pub const fn id(self) -> &'static str {
        match self {
            Rule::OneDriver => "one-driver",
            Rule::Fed => "fed",
            Rule::Driven => "driven",
            Rule::LeftAlone => "left-alone",
            Rule::RightWay => "right-way",
            Rule::LevelsKnown => "levels-known",
            Rule::Seated => "seated",
            Rule::UnarmedHeld => "unarmed-held",
            Rule::PinCurrent => "pin-current",
            Rule::LogicSupply => "logic-supply",
            Rule::OneGround => "one-ground",
            Rule::Survives => "survives",
            Rule::LowVoltage => "low-voltage",
        }
    }
}

/// How a rule stands for one circuit.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[cfg_attr(not(kani), derive(uniffi::Enum))]
pub enum Stands {
    Passed,
    Failed,
    /// It could not be said: a bound is missing, or what it needs is not built. For safety this is not a pass.
    NotKnown,
}

/// One place where a rule is broken. The sentence is made from the rule and the names of these.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Finding {
    pub rule: Rule,
    pub pin: u32,
    pub other: Option<u32>,
    /// What it would get and what it may, where the rule compares numbers.
    pub numbers: Option<[f64; 2]>,
}

/// The volts that a metal can have, without a solve: `None` where no bound is known.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Bound {
    pub least: Option<f64>,
    pub most: Option<f64>,
}

/// What the app knows when it decides whether to ask a board to arm, and whether to go on (ELC-I14).
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Bench {
    /// The person's word for this link stands.
    pub is_allowed: bool,
    /// The four rules of safety, worked out now for the circuit as it is open: logic-supply, one-ground, survives,
    /// low-voltage.
    pub safety: [Stands; 4],
    /// Whether the circuit is wired as its nets say. `None`: it has no nets, and then nothing says what is meant.
    pub as_meant: Option<Stands>,
    /// The board's kind is that of the open circuit's controller.
    pub is_same_kind: bool,
    /// The board's tick names the sum of the open circuit's program.
    pub is_same_program: bool,
    /// The person has said that the bench is like the list of what is plugged where, for the wiring as it is now.
    pub is_confirmed: bool,
}

/// Arm only then; and when this stops being true, send "stop" and no further beat.
pub fn may_move(bench: &Bench) -> bool {
    bench.is_allowed
        && bench.safety.iter().all(|stands| *stands == Stands::Passed)
        && matches!(bench.as_meant, None | Some(Stands::Passed))
        && bench.is_same_kind
        && bench.is_same_program
        && bench.is_confirmed
}
