//! Every name of the schema of circuits in USD, `tau:elec:*`. No other file spells one.
//!
//! What stands over a name here is also what other programs read: `content/schema/tauElec/` is written from this list by
//! `content/schema/tauElec/write.sh`, and CI compares the two. A name that changes its meaning, or a new one, is a new
//! [`VERSION`].
//!
//! Nothing here decides: these are names and what each means.

use crate::protocol::circuit::{ChannelKind, Functions, Kind, NetRole, Pull, Role, Unarmed, Way};

/// The version of the names, which a circuit says in [`SCHEMA`].
pub const VERSION: i32 = 1;

/// What every name begins with, and what every schema does.
pub const OURS: &str = "tau:elec:";
pub const OUR_SCHEMAS: &str = "TauElec";
/// A program's values are `tau:elec:value:<name>`. The names behind it are the author's, so no schema has them.
pub const VALUE: &str = "tau:elec:value:";

/// What `customData` says of a number: where it is from, and whether nobody measured it. The nearest of the attribute, its pin and
/// its part counts.
pub const NUMBER_SOURCE: &str = "source";
pub const NUMBER_ASSUMED: &str = "assumed";
/// What it says of a program's value: its formula, its ends, how far it goes in a second, whether a person moves it, its unit.
pub const VALUE_IS: &str = "is";
pub const VALUE_LEAST: &str = "least";
pub const VALUE_MOST: &str = "most";
pub const VALUE_SPEED: &str = "perSecond";
pub const VALUE_LIVE: &str = "live";
pub const VALUE_UNIT: &str = "unit";
/// The dictionary in `customData` that has all of these.
pub const SAID: &str = "tau";

/// Where the net of a wire is written below it. A net below a part is a join inside it, under whatever name.
pub const JOINED: &str = "Joined";
/// What a wire is made of, which is the name that every part has for it. Version 1 knows the ohms of copper alone.
pub const MATERIAL: &str = crate::world::names::MATERIAL;
pub const COPPER: &str = "copper";

pub const KINDS: [(&str, Kind); 22] = [
    ("resistor", Kind::Resistor),
    ("capacitor", Kind::Capacitor),
    ("inductor", Kind::Inductor),
    ("diode", Kind::Diode),
    ("led", Kind::Led),
    ("switch", Kind::Switch),
    ("button", Kind::Button),
    ("potentiometer", Kind::Potentiometer),
    ("transistor", Kind::Transistor),
    ("source", Kind::Source),
    ("battery", Kind::Battery),
    ("regulator", Kind::Regulator),
    ("fuse", Kind::Fuse),
    ("crystal", Kind::Crystal),
    ("connector", Kind::Connector),
    ("wire", Kind::Wire),
    ("breadboard", Kind::Breadboard),
    ("module", Kind::Module),
    ("chip", Kind::Chip),
    ("servo", Kind::Servo),
    ("motor", Kind::Motor),
    ("sensor", Kind::Sensor),
];
pub const ROLES: [(&str, Role); 11] = [
    ("passive", Role::Passive),
    ("power_in", Role::PowerIn),
    ("power_out", Role::PowerOut),
    ("power", Role::Power),
    ("ground", Role::Ground),
    ("input", Role::Input),
    ("output", Role::Output),
    ("bidirectional", Role::Bidirectional),
    ("open_drain", Role::OpenDrain),
    ("analog", Role::Analog),
    ("no_connect", Role::NoConnect),
];
pub const FUNCTIONS: [(&str, u8); 3] = [("gpio", Functions::GPIO), ("pwm", Functions::PWM), ("adc", Functions::ADC)];
pub const PULLS: [(&str, Pull); 3] = [("none", Pull::None), ("up", Pull::Up), ("down", Pull::Down)];
pub const NET_ROLES: [(&str, NetRole); 3] = [("signal", NetRole::Signal), ("power", NetRole::Power), ("ground", NetRole::Ground)];
pub const WAYS: [(&str, Way); 2] = [("linear", Way::Linear), ("switching", Way::Switching)];
pub const DECODES: [(&str, ()); 1] = [("pulseWidth", ())];
pub const CHANNEL_KINDS: [(&str, ChannelKind); 2] = [("level", ChannelKind::Level), ("pwm", ChannelKind::Pwm)];
pub const UNARMED: [(&str, Unarmed); 3] = [("low", Unarmed::Low), ("high", Unarmed::High), ("open", Unarmed::Open)];

/// The words alone of such a list.
const fn words<T: Copy, const N: usize>(list: [(&'static str, T); N]) -> [&'static str; N] {
    let mut out = [""; N];
    let mut at = 0;
    while at < N {
        out[at] = list[at].0;
        at += 1;
    }
    out
}

/// What a property is. USD's `uniform`: it cannot change over time.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Form {
    Number,
    Whole,
    Flag,
    /// A flag that is part of what the thing is.
    Fixed,
    Text,
    Texts,
    /// One of a list of words.
    Word,
    Words,
    /// A relationship to one prim or property.
    One,
    Many,
}

pub struct Name {
    pub text: &'static str,
    pub form: Form,
    /// The words that it takes. Empty where it takes any.
    pub words: &'static [&'static str],
    /// What holds when nothing is written, as USD writes it.
    pub otherwise: Option<&'static str>,
    pub says: &'static str,
}

pub struct Schema {
    pub name: &'static str,
    pub says: &'static str,
    pub names: &'static [Name],
}

macro_rules! schemas {
    ($(
        $(#[doc = $about:literal])+
        $api:ident = $api_name:literal {
            $( $(#[doc = $says:literal])+ $name:ident = $text:literal, $form:ident $([$words:expr])? $(= $otherwise:literal)?; )*
        }
    )*) => {
        $(
            $(#[doc = $about])+
            pub const $api: &str = $api_name;
            $( $(#[doc = $says])+ pub const $name: &str = $text; )*
        )*
        /// All of them, in the order of the charter.
        pub const SCHEMAS: &[Schema] = &[$(Schema {
            name: $api_name,
            says: concat!($($about),+),
            names: &[$(Name {
                text: $text,
                form: Form::$form,
                words: { const WORDS: &[&str] = schemas!(@words $($words)?); WORDS },
                otherwise: schemas!(@otherwise $($otherwise)?),
                says: concat!($($says),+),
            }),*],
        }),*];
    };
    (@words) => { &[] };
    (@words $words:expr) => { &words($words) };
    (@otherwise) => { None };
    (@otherwise $otherwise:literal) => { Some($otherwise) };
}

schemas! {
    /// On the Xform or Scope that holds a circuit. Everything below it is that circuit.
    CIRCUIT = "TauElecCircuitAPI" {
        /// Required. The version of these names that the circuit is written in: 1.
        SCHEMA = "tau:elec:schema", Whole;
        /// One net. Volts are counted from the metal that holds the minus pin of a source among this net's pins. The one on the ground of a board that runs a program counts where there are several, or else the first, and a net without one is refused.
        GROUND = "tau:elec:circuit:ground", One;
    }

    /// On the Xform of an electronic part. Its pins are below it, by convention under a child Pins. What it joins inside are nets below it, under Joined or Strips. The parts inside a module are below it, under Inside.
    PART = "TauElecPartAPI" {
        /// Required. What kind of part it is.
        KIND = "tau:elec:part:kind", Word [KINDS];
        /// What a shop calls it.
        MODEL = "tau:elec:part:model", Text = "\"\"";
        /// Ohms of a resistor, a fuse, or a potentiometer from end to end.
        RESISTANCE = "tau:elec:part:resistance", Number;
        /// Farads of a capacitor.
        CAPACITANCE = "tau:elec:part:capacitance", Number;
        /// Henries of a coil.
        INDUCTANCE = "tau:elec:part:inductance", Number;
        /// The resistance, capacitance or inductance may be this share more or less: 0.05 is 5 %.
        TOLERANCE = "tau:elec:part:tolerance", Number = "0";
        /// Ohms inside a capacitor or a coil.
        SERIES_RESISTANCE = "tau:elec:part:seriesResistance", Number;
        /// Pin 1 is the plus.
        POLARISED = "tau:elec:part:polarised", Fixed = "false";
        /// Volts of a point on a diode's curve. The current of the point is forward:current.
        FORWARD_VOLTAGE = "tau:elec:part:forward:voltage", Number;
        /// Amperes of that point.
        FORWARD_CURRENT = "tau:elec:part:forward:current", Number;
        /// How sharply a diode begins: its ideality.
        SOFTNESS = "tau:elec:part:softness", Number = "1";
        /// Whether a switch or a button is closed. A test may try both.
        CLOSED = "tau:elec:part:closed", Flag = "false";
        /// Where a potentiometer stands, from 0 at its first pin to 1 at its third.
        POSITION = "tau:elec:part:position", Number = "0.5";
        /// Ohms of each seat in this part.
        CONTACT_RESISTANCE = "tau:elec:part:contactResistance", Number;
        /// One pin of the part, where its own draw goes in.
        SUPPLY = "tau:elec:part:supply", One;
        /// One pin of the part, where its own draw comes out. Its pins count their volts from here.
        RETURN = "tau:elec:part:return", One;
        /// The least amperes of that draw. Refused without supply, return and current:max.
        CURRENT_IDLE = "tau:elec:part:current:idle", Number;
        /// The most amperes of that draw.
        CURRENT_MOST = "tau:elec:part:current:max", Number;
        /// Amperes that all its driven pins may give together.
        PINS_CURRENT_MOST = "tau:elec:part:pins:current:max", Number;
        /// Kelvin for each watt, from the part to the air.
        THERMAL_RESISTANCE = "tau:elec:part:thermalResistance", Number;
        /// One part. Each pin of this part is in the pin of that part which it stands over: within 0.6 mm across, and from 0.5 mm below to 4 mm above.
        SEATED_IN = "tau:elec:part:seatedIn", One;
        /// The least volts across the part for it to work.
        RATED_VOLTAGE_LEAST = "tau:elec:rating:voltage:min", Number;
        /// The most volts across the part.
        RATED_VOLTAGE_MOST = "tau:elec:rating:voltage:max", Number;
        /// The most amperes through the part.
        RATED_CURRENT_MOST = "tau:elec:rating:current:max", Number;
        /// The most watts that it may lose.
        RATED_POWER_MOST = "tau:elec:rating:power:max", Number;
        /// The least kelvin that it works at.
        RATED_TEMPERATURE_LEAST = "tau:elec:rating:temperature:min", Number;
        /// The most kelvin that it works at.
        RATED_TEMPERATURE_MOST = "tau:elec:rating:temperature:max", Number;
    }

    /// On the Xform of one pin, below its part. Where the Xform is, the pin is.
    PIN = "TauElecPinAPI" {
        /// The pin as the part's drawing counts it.
        NUMBER = "tau:elec:pin:number", Whole;
        /// The pin as its board's chip numbers it, which is what a program names: GP15 of a Pico is 15, and its number is 20.
        GPIO = "tau:elec:pin:gpio", Whole;
        /// What a person reads. Without it, the prim's name.
        PIN_NAME = "tau:elec:pin:name", Text;
        /// What the pin does.
        ROLE = "tau:elec:pin:role", Word [ROLES] = "\"passive\"";
        /// What the chip can do with it.
        FUNCTION = "tau:elec:pin:functions", Words [FUNCTIONS] = "[]";
        /// One pin: the supply whose volts are this pin's high.
        DOMAIN = "tau:elec:pin:domain", One;
        /// A supply that a regulator makes for logic. No actuator may be fed from it.
        LOGIC_SUPPLY = "tau:elec:pin:logicSupply", Fixed = "false";
        /// The volts that a supply pin gives.
        VOLTAGE = "tau:elec:pin:voltage", Number;
        /// The least volts that the pin survives, counted from its part's return.
        VOLTAGE_LEAST = "tau:elec:pin:voltage:min", Number;
        /// The most volts that the pin survives. More is a fault of safety.
        VOLTAGE_MOST = "tau:elec:pin:voltage:max", Number;
        /// The least volts that it works at.
        WORKS_LEAST = "tau:elec:pin:works:min", Number;
        /// The most volts that it works at.
        WORKS_MOST = "tau:elec:pin:works:max", Number;
        /// The most amperes that it may give or take.
        PIN_CURRENT_MOST = "tau:elec:pin:current:max", Number;
        /// It reads as high from these volts. More than low:max.
        READS_HIGH = "tau:elec:pin:high:min", Number;
        /// It reads as low up to these volts.
        READS_LOW = "tau:elec:pin:low:max", Number;
        /// The least volts that it gives when it drives high. With out:resistance x current:max more, no more than the voltage of its domain.
        GIVES_HIGH = "tau:elec:pin:out:high:min", Number;
        /// The most volts that it gives when it drives low. No less than out:resistance x current:max.
        GIVES_LOW = "tau:elec:pin:out:low:max", Number;
        /// Ohms behind a pin that drives.
        OUT_RESISTANCE = "tau:elec:pin:out:resistance", Number;
        /// The most amperes that leak through a pin that reads, either way.
        LEAK = "tau:elec:pin:leak", Number = "0";
        /// Farads of a pin that reads.
        PIN_CAPACITANCE = "tau:elec:pin:capacitance", Number = "0";
        /// Where a resistor in the part pulls the pin: up to its domain, or down to its part's return.
        PULL = "tau:elec:pin:pull", Word [PULLS] = "\"none\"";
        /// Ohms of that resistor.
        PULL_RESISTANCE = "tau:elec:pin:pull:resistance", Number;
        /// One pin that this pin is in. It wins over the part's seatedIn.
        SEAT = "tau:elec:pin:seat", One;
        /// The pin by its name inside the circuit, when seat points at a circuit that a script makes.
        SEAT_NAME = "tau:elec:pin:seat:name", Text;
    }

    /// On a Scope. Below a part it is a join inside the part: its pins are one metal. Below a circuit it is what is meant to be joined.
    NET = "TauElecNetAPI" {
        /// Required. The pins.
        NET_PINS = "tau:elec:net:pins", Many;
        /// One text for each target: the pin by its name where the target is a circuit that a script makes, and empty where it is a pin.
        NET_PINS_NAMES = "tau:elec:net:pins:names", Texts;
        /// What it is for. Without it, ground when it has a ground pin, else power when it has a supply pin, else signal.
        NET_ROLE = "tau:elec:net:role", Word [NET_ROLES];
        /// The volts that a rail is meant to have.
        NET_VOLTAGE = "tau:elec:net:voltage", Number;
        /// A row of the layout rules.
        NET_CLASS = "tau:elec:net:class", Word;
    }

    /// On a part of kind wire. It is drawn between the seats of its two pins, and what it is made of is tau:material:id.
    WIRE = "TauElecWireAPI" {
        /// Square metres of metal across it.
        WIRE_AREA = "tau:elec:wire:area", Number;
        /// Metres. Where the wire lies changes no number.
        WIRE_LENGTH = "tau:elec:wire:length", Number;
    }

    /// On a part of kind source or battery.
    SOURCE = "TauElecSourceAPI" {
        /// Required. One pin of the part.
        SOURCE_PLUS = "tau:elec:source:plus", One;
        /// Required. One pin of the part.
        SOURCE_MINUS = "tau:elec:source:minus", One;
        /// Required. Volts between them.
        SOURCE_VOLTAGE = "tau:elec:source:voltage", Number;
        /// The least that they may be.
        SOURCE_VOLTAGE_LEAST = "tau:elec:source:voltage:min", Number;
        /// The most that they may be.
        SOURCE_VOLTAGE_MOST = "tau:elec:source:voltage:max", Number;
        /// The most amperes that it gives. Nothing is said of what it does beyond.
        SOURCE_CURRENT_MOST = "tau:elec:source:current:max", Number;
        /// Ohms inside it, by which its volts sag.
        SOURCE_RESISTANCE = "tau:elec:source:resistance", Number = "0";
        /// Whether it is there. A test may try it away.
        SOURCE_PRESENT = "tau:elec:source:present", Flag = "true";
    }

    /// On a part of kind regulator: what it takes for what it gives.
    REGULATOR = "TauElecRegulatorAPI" {
        /// Required. One pin of the part.
        REGULATOR_INPUT = "tau:elec:regulator:input", One;
        /// Required. One pin of the part.
        REGULATOR_OUTPUT = "tau:elec:regulator:output", One;
        /// Required. One pin of the part.
        REGULATOR_RETURN = "tau:elec:regulator:return", One;
        /// Required. A linear one takes the current that it gives. A switching one takes the power that it gives, over its efficiency.
        REGULATOR_WAY = "tau:elec:regulator:way", Word [WAYS];
        /// Required. Volts at its output.
        REGULATOR_VOLTAGE = "tau:elec:regulator:voltage", Number;
        /// The least that they may be.
        REGULATOR_VOLTAGE_LEAST = "tau:elec:regulator:voltage:min", Number;
        /// The most that they may be.
        REGULATOR_VOLTAGE_MOST = "tau:elec:regulator:voltage:max", Number;
        /// Required. The least volts at its input at which it works. Above 0.
        INPUT_LEAST = "tau:elec:regulator:input:min", Number;
        /// Required. The most volts at its input.
        INPUT_MOST = "tau:elec:regulator:input:max", Number;
        /// Of a linear one: its input must also stay this many volts above its output.
        DROPOUT = "tau:elec:regulator:dropout", Number = "0";
        /// Required for a switching one. The least share of the power taken that comes out: above 0 and at most 1.
        EFFICIENCY = "tau:elec:regulator:efficiency:min", Number;
        /// Amperes that it takes with nothing on its output.
        REGULATOR_OWN = "tau:elec:regulator:current:own", Number = "0";
        /// The most amperes that its output gives.
        REGULATOR_CURRENT_MOST = "tau:elec:regulator:current:max", Number;
    }

    /// On a part of kind servo or motor: how a circuit drives a joint. The part needs tau:elec:rating:voltage:min as well, and its stall current times those volts is no less than its stall torque times its greatest speed.
    ACTUATOR = "TauElecActuatorAPI" {
        /// Required. A UsdPhysics joint that turns, with a drive. The drive's targetPosition is what the actuator sets.
        JOINT = "tau:elec:actuator:joint", One;
        /// Required. One pin of the part: what it reads. Its levels are counted from return.
        ACTUATOR_SIGNAL = "tau:elec:actuator:signal", One;
        /// Required. One pin of the part, where its current goes in.
        ACTUATOR_SUPPLY = "tau:elec:actuator:supply", One;
        /// Required. One pin of the part, where its current comes out.
        ACTUATOR_RETURN = "tau:elec:actuator:return", One;
        /// How the signal says where to go.
        DECODE = "tau:elec:actuator:decode", Word [DECODES] = "\"pulseWidth\"";
        /// Required. Seconds of the pulse that means angle:min.
        PULSE_LEAST = "tau:elec:actuator:pulse:min", Number;
        /// Required. Seconds of the pulse that means angle:max.
        PULSE_MOST = "tau:elec:actuator:pulse:max", Number;
        /// The least seconds from pulse to pulse that it takes.
        PERIOD_LEAST = "tau:elec:actuator:period:min", Number;
        /// The most.
        PERIOD_MOST = "tau:elec:actuator:period:max", Number;
        /// Degrees. Without it, the joint's lower limit.
        ANGLE_LEAST = "tau:elec:actuator:angle:min", Number;
        /// Degrees. Without it, the joint's upper limit.
        ANGLE_MOST = "tau:elec:actuator:angle:max", Number;
        /// Required. Degrees a second with nothing on the horn. At this speed it gives no torque.
        SPEED = "tau:elec:actuator:speed:max", Number;
        /// Required. Newton metres at a standstill. The drive's maxForce says the same in the units of the file.
        TORQUE = "tau:elec:actuator:torque:stall", Number;
        /// Required. Amperes at rest with no load.
        ACTUATOR_IDLE = "tau:elec:actuator:current:idle", Number;
        /// Required. Amperes at a standstill with full torque.
        ACTUATOR_STALL = "tau:elec:actuator:current:stall", Number;
    }

    /// On a module that runs a program.
    CONTROLLER = "TauElecControllerAPI" {
        /// Required. The kind of board, which says what firmware fits.
        BOARD = "tau:elec:controller:board", Word;
    }

    /// On a Scope below a controller: its program. Its values are double attributes tau:elec:value:<name> of the same prim, which no schema has because their names are the author's. The customData of a value has a dictionary tau with: is, a formula over the other values with numbers, brackets, + - * /, min(a, b) and max(a, b); or live, true for one that a person moves; and least, most, perSecond and unit.
    BEHAVIOUR = "TauElecBehaviourAPI" {
        /// What a board has to understand.
        BEHAVIOUR_SCHEMA = "tau:elec:behaviour:schema", Whole = "1";
    }

    /// On a Scope below a program: what one pin does.
    CHANNEL = "TauElecChannelAPI" {
        /// Required. One pin of the controller, with a gpio.
        CHANNEL_PIN = "tau:elec:channel:pin", One;
        /// Required. A level is high while its value is not 0. A pwm is a wave that is high for as many seconds as its value says.
        CHANNEL_KIND = "tau:elec:channel:kind", Word [CHANNEL_KINDS];
        /// Required for pwm. Seconds from pulse to pulse.
        CHANNEL_PERIOD = "tau:elec:channel:period", Number;
        /// Required for pwm. One value of the program, in seconds.
        CHANNEL_WIDTH = "tau:elec:channel:width", One;
        /// Required for level. One value of the program.
        CHANNEL_LEVEL = "tau:elec:channel:level", One;
        /// Required. What the pin does while the board may move nothing.
        CHANNEL_UNARMED = "tau:elec:channel:unarmed", Word [UNARMED];
    }
}
