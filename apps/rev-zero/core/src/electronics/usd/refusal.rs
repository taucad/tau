//! Why a circuit is not read from a file, or not written to one. Nothing here decides: `rules.rs` and the reader do, and this
//! puts it into words.

use std::fmt::{Display, Formatter, Result as Written};

use super::rules::{Fault, NoChannel, Which};
use crate::electronics::names;
use crate::electronics::program::Unfit;

/// The first thing in a file that keeps a circuit from being read. It names the prim and what is said there.
#[derive(Clone, Debug, PartialEq, thiserror::Error)]
#[error("{of}: {why}")]
pub struct Refused {
    /// The path of the prim.
    pub of: String,
    pub why: Why,
}

impl Refused {
    pub(super) fn new(of: impl Display, why: Why) -> Self {
        Self { of: of.to_string(), why }
    }

    pub(super) fn file(error: impl Display) -> Self {
        Self::new("/", Why::File(error.to_string()))
    }
}

#[derive(Clone, Debug, PartialEq, thiserror::Error)]
pub enum Why {
    #[error("the file cannot be read: {0}")]
    File(String),
    #[error("“{0}” is no name that a circuit has")]
    UnknownName(String),
    #[error("“{0}” is no schema that a circuit has")]
    UnknownSchema(String),
    #[error("{} has to say in which version of the names the circuit is written, from 1 to {}", names::SCHEMA, names::VERSION)]
    NoVersion,
    #[error("its program needs version {version} of {}, and this Rev0 knows 1", names::BEHAVIOUR_SCHEMA)]
    NewerProgram { version: i32 },
    #[error("it needs {0}")]
    Needs(&'static str),
    #[error("{name} has to be {what}")]
    NotA { name: String, what: &'static str },
    #[error("{name} cannot be “{word}”. It takes {}", listed(.takes))]
    NoWord { name: &'static str, word: String, takes: &'static [&'static str] },
    #[error("{name} names “{target}”, which is no {what} of this circuit")]
    NotThere { name: &'static str, target: String, what: &'static str },
    #[error("{name} names “{target}”, which is a pin of another part")]
    OtherPart { name: &'static str, target: String },
    #[error("{0} takes one, and names more")]
    Several(&'static str),
    #[error("it has to stand below a prim with {0}")]
    Outside(&'static str),
    #[error("{}", fault(.0))]
    Fault(Fault),
    #[error("a wire of “{metal}” cannot be worked out yet, only one of {}", names::COPPER)]
    Metal { metal: String },
    #[error("no firmware is made for a board of the kind “{0}”")]
    NoBoard(String),
    #[error("it runs a second program, and a board runs one")]
    SecondProgram,
    #[error("no source has its minus on this net, so it cannot be the ground")]
    NoMinus,
    #[error("“{0}” and “{1}” are the minus of two sources and do not touch, so this net is no one ground")]
    TwoGrounds(String, String),
    #[error("{}", no_channel(*.why, .pin))]
    Channel { why: NoChannel, pin: String },
    #[error("its pulse can be from {} to {} ms, and “{actuator}” takes {} to {} ms. Give its value a least and a most", ms(.width[0]), ms(.width[1]), ms(.takes[0]), ms(.takes[1]))]
    Pulse { width: [i64; 2], actuator: String, takes: [i64; 2] },
    #[error("{0}")]
    Program(Unfit),
    #[error("{} is {torque} N m, and the drive of “{joint}” gives at most {drive} N m. They have to be the same", names::TORQUE)]
    Torque { torque: f64, joint: String, drive: f64 },
    #[error("USD has no name for {0}")]
    Unsayable(&'static str),
    #[error("what was written does not read back as the same circuit")]
    NotTheSame,
}

fn listed(words: &[&str]) -> String {
    match words {
        [] => "another word".to_owned(),
        [only] => (*only).to_owned(),
        [first @ .., last] => format!("{} or {last}", first.join(", ")),
    }
}

/// Thousandths of a second, from millionths.
fn ms(micros: i64) -> f64 {
    micros as f64 / 1000.0
}

fn no_channel(why: NoChannel, pin: &str) -> String {
    match why {
        NoChannel::OtherPart => format!("“{pin}” is no pin of the board that runs this program"),
        NoChannel::NoGpio => format!("“{pin}” has no {}, so the board's chip does not know it", names::GPIO),
        NoChannel::Cannot => format!("“{pin}” cannot do that: its {} say what it can", names::FUNCTION),
        NoChannel::NoPeriod => format!("a wave needs {}, above 0", names::CHANNEL_PERIOD),
    }
}

fn fault(fault: &Fault) -> String {
    match fault {
        Fault::Pins { needs } => format!("a part of its kind has {needs} pins"),
        Fault::Missing(which) => format!("a part of its kind needs {}", what(*which)),
        Fault::Size(which) => format!("{} {}", what(*which), takes(*which)),
        Fault::SamePin(which) => format!("{} names one pin twice", what(*which)),
        Fault::MakesPower => format!(
            "its horn would give more than it takes: {} times {} is below {} times {}",
            names::ACTUATOR_STALL, names::RATED_VOLTAGE_LEAST, names::TORQUE, names::SPEED
        ),
        Fault::GivesHigh => format!(
            "{} with {} times {} is more than its {} gives",
            names::GIVES_HIGH, names::OUT_RESISTANCE, names::PIN_CURRENT_MOST, names::DOMAIN
        ),
        Fault::GivesLow => format!("{} is less than {} times {}", names::GIVES_LOW, names::OUT_RESISTANCE, names::PIN_CURRENT_MOST),
    }
}

fn what(which: Which) -> Both {
    use Which::*;
    let (first, second) = match which {
        Resistance => (names::RESISTANCE, ""),
        Capacitance => (names::CAPACITANCE, ""),
        Inductance => (names::INDUCTANCE, ""),
        SeriesResistance => (names::SERIES_RESISTANCE, ""),
        Forward => (names::FORWARD_VOLTAGE, names::FORWARD_CURRENT),
        Softness => (names::SOFTNESS, ""),
        Position => (names::POSITION, ""),
        ContactResistance => (names::CONTACT_RESISTANCE, ""),
        Draw => (names::SUPPLY, names::RETURN),
        PinsCurrent => (names::PINS_CURRENT_MOST, ""),
        Thermal => (names::THERMAL_RESISTANCE, ""),
        Rating(0) => (names::RATED_VOLTAGE_LEAST, ""),
        Rating(1) => (names::RATED_VOLTAGE_LEAST, names::RATED_VOLTAGE_MOST),
        Rating(2) => (names::RATED_CURRENT_MOST, ""),
        Rating(3) => (names::RATED_POWER_MOST, ""),
        Rating(_) => (names::RATED_TEMPERATURE_LEAST, names::RATED_TEMPERATURE_MOST),
        Wire => (names::WIRE_AREA, names::WIRE_LENGTH),
        Source => (names::SOURCE, ""),
        SourceVolts => (names::SOURCE_VOLTAGE, ""),
        SourceResistance => (names::SOURCE_RESISTANCE, ""),
        SourceCurrent => (names::SOURCE_CURRENT_MOST, ""),
        Regulator => (names::REGULATOR, ""),
        RegulatorVolts => (names::REGULATOR_VOLTAGE, ""),
        InputLeast => (names::INPUT_LEAST, ""),
        InputMost => (names::INPUT_MOST, ""),
        Dropout => (names::DROPOUT, ""),
        Efficiency => (names::EFFICIENCY, ""),
        RegulatorOwn => (names::REGULATOR_OWN, ""),
        RegulatorCurrent => (names::REGULATOR_CURRENT_MOST, ""),
        Actuator => (names::ACTUATOR, ""),
        Pulse => (names::PULSE_LEAST, names::PULSE_MOST),
        Period => (names::PERIOD_LEAST, names::PERIOD_MOST),
        Angle => (names::ANGLE_LEAST, names::ANGLE_MOST),
        Speed => (names::SPEED, ""),
        Torque => (names::TORQUE, ""),
        ActuatorIdle => (names::ACTUATOR_IDLE, ""),
        ActuatorStall => (names::ACTUATOR_STALL, ""),
        Survives => (names::VOLTAGE_LEAST, names::VOLTAGE_MOST),
        Works => (names::WORKS_LEAST, names::WORKS_MOST),
        PinCurrent => (names::PIN_CURRENT_MOST, ""),
        Reads => (names::READS_LOW, names::READS_HIGH),
        Leak => (names::LEAK, ""),
        PinCapacitance => (names::PIN_CAPACITANCE, ""),
        OutResistance => (names::OUT_RESISTANCE, ""),
        Pull => (names::PULL_RESISTANCE, ""),
    };
    Both(first, second)
}

/// One name, or two.
struct Both(&'static str, &'static str);

impl Display for Both {
    fn fmt(&self, out: &mut Formatter<'_>) -> Written {
        match self.1 {
            "" => out.write_str(self.0),
            second => write!(out, "{} and {second}", self.0),
        }
    }
}

fn takes(which: Which) -> &'static str {
    use Which::*;
    match which {
        Position => "goes from 0 to 1",
        Efficiency => "is above 0 and at most 1",
        SourceVolts => "has to lie between its least and its most",
        RegulatorVolts => "has to lie between its least and its most, and not below 0",
        InputMost => "cannot be below the least",
        ActuatorStall => "cannot be below what it takes at rest",
        Forward => "are both above 0",
        Pulse => "are both above 0, the first below the second",
        Reads | Angle => "have to be two numbers, the first below the second",
        Draw | Rating(1 | 4 | 5) | Period | Survives | Works => "have to be in order, the first no more than the second",
        ContactResistance | SourceResistance | Dropout | RegulatorOwn | ActuatorIdle | Leak | PinCapacitance => "cannot be below 0",
        Wire => "are both above 0",
        _ => "has to be above 0",
    }
}
