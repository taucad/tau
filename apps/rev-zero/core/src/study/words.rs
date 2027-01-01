//! The words of a study: which kinds there are, what may hold a part, what may pull at it and what can be measured, each
//! with its unit. A lane that works out something new adds its rows here, and the JSON, the schema and the USD follow.

/// What is worked out. One word for each question a person has, not one for each row of the charter: pressure and
/// spinning are loads of `Strength`, and a printed part is a material.
#[derive(uniffi::Enum, Clone, Copy, Debug, PartialEq, Eq, Hash)]
pub enum StudyKind {
    /// How far it bends, how hard it is stressed, and whether it holds.
    Strength,
    /// At how many times the load a slender part gives way sideways.
    Buckling,
    /// The tones it rings at.
    Tones,
    /// The tones of the air inside it.
    Sound,
    /// How hard it is shaken by what holds it.
    Shaking,
    /// What a knock or a fall does to it.
    Knock,
    /// How hot it gets.
    Heat,
    /// Air or water that flows through or round it.
    Flow,
    /// Water that seeps through sand, foam or a filter.
    Seepage,
    /// Charge and voltage between conductors.
    Charge,
    /// Current through a solid, and what is lost of it.
    Current,
    /// What a circuit board does from the moment that it is fed.
    Circuit,
    /// Magnets and coils at rest.
    Magnetism,
    /// The least material that still holds.
    Lightest,
    /// The warping that printing leaves.
    Printing,
    /// Balance, floating and tipping.
    Balance,
    /// An equation of the project's own, for one number at every place.
    Equation,
}

/// A kind, and what may stand in a study of it.
pub(crate) struct KindRow {
    pub kind: StudyKind,
    pub word: &'static str,
    pub about: &'static str,
    /// Whether the app can work it out. The schema names no other, so that the assistant does not promise one.
    pub is_ready: bool,
    /// Whether twice the load gives twice the answer. Then loads are solved one by one and added up.
    pub is_linear: bool,
    pub holds: &'static [StudyHold],
    pub causes: &'static [StudyCause],
    pub measures: &'static [&'static str],
}

/// How a part is held where something touches it.
#[derive(uniffi::Enum, Clone, Copy, Debug, PartialEq, Eq, Hash)]
pub enum StudyHold {
    /// It cannot move at all, as if it were glued.
    Fixed,
    /// It cannot move into or away from the surface, but along it.
    Slides,
    /// It is kept at a temperature.
    Temperature,
    /// Air or water passes it.
    Film,
    /// It is kept at a voltage.
    Voltage,
    /// Fluid can leave or enter, at no pressure.
    Open,
    /// The number of an equation of one's own is kept at this.
    Value,
    /// It gives off heat rays, and gets some back.
    Radiates,
    /// It lies in water, and does not stand on a floor.
    Floats,
    /// The bed of a printer holds it until it is this high.
    Sticks,
    /// It is this warm when the time begins.
    Starts,
    /// Something heavy is fixed here, and moves along.
    Weighs,
    /// It stops swinging as fast as this.
    Fades,
}

/// What pulls, warms or pushes.
#[derive(uniffi::Enum, Clone, Copy, Debug, PartialEq, Eq, Hash)]
pub enum StudyCause {
    Push,
    Pressure,
    Twist,
    Gravity,
    Spin,
    Warmth,
    Amperes,
    Stream,
    /// Which way a magnet's north looks.
    Magnet,
    /// What an equation of one's own gets here.
    Source,
    /// What holds the part goes to and fro: how it speeds up, as a sine over time, with its peak.
    Shake,
    /// What holds it gets one knock: how it speeds up, as half a sine from nothing to its peak and back.
    Knock,
    /// It falls together with what holds it, and that stops as under a knock: half a sine that takes away all its speed.
    Fall,
    /// What holds the part goes to and fro, slowly and faster, until every speed has had its turn. The worst counts.
    Sweep,
    /// A pin is switched on and off again and again.
    Pulses,
    /// The voltage of a pin swings to and fro, as from a socket.
    Alternates,
}

/// How many numbers something takes, and what they are.
pub(crate) struct Row<T> {
    pub is: T,
    pub word: &'static str,
    pub about: &'static str,
    pub units: &'static [&'static str],
    /// Whether they are the three parts of one direction.
    pub is_direction: bool,
}

/// A direction, and how often or how long.
pub(crate) const MOST_NUMBERS: usize = 4;

const fn row<T>(is: T, word: &'static str, units: &'static [&'static str], about: &'static str) -> Row<T> {
    Row { is, word, about, units, is_direction: false }
}

const fn towards<T>(is: T, word: &'static str, units: &'static [&'static str], about: &'static str) -> Row<T> {
    Row { is, word, about, units, is_direction: true }
}

pub(crate) const HOLDS: &[Row<StudyHold>] = &[
    row(StudyHold::Fixed, "fixed", &[], "cannot move at all"),
    row(StudyHold::Slides, "slides", &[], "can move along the surface, not into it or away from it"),
    row(StudyHold::Temperature, "temperature", &["°C"], "is kept at this temperature"),
    row(StudyHold::Film, "film", &["°C", "W/(m²·K)"], "air or water of this temperature passes it and takes away this much heat"),
    row(StudyHold::Voltage, "voltage", &["V"], "is kept at this voltage"),
    row(StudyHold::Open, "open", &[], "fluid can leave or enter here"),
    row(StudyHold::Value, "value", &["×"], "the number of your equation is kept at this"),
    row(
        StudyHold::Radiates,
        "radiates",
        &["°C", "×"],
        "gives off heat rays in a room of this temperature, as this share of a black surface: about 0.9 for plastic, paint, wood and glass, 0.05 to 0.2 for bare metal",
    ),
    row(StudyHold::Floats, "floats", &[], "lies in water, in place of standing on a floor; on all of it"),
    row(
        StudyHold::Sticks,
        "sticks",
        &["mm"],
        "the printer's bed holds it until it is this high; its full height if it stays on to the end. Leave it out unless somebody said so, and both are worked out",
    ),
    row(StudyHold::Starts, "starts", &["°C"], "is this warm at the start, inside too; on a part by its name, or on all of it"),
    row(StudyHold::Weighs, "weighs", &["g"], "something this heavy is fixed here and moves along, such as a camera or a motor; it holds nothing"),
    row(
        StudyHold::Fades,
        "fades",
        &["×"],
        "how fast it stops swinging, as a share of the damping at which it would not swing at all: about 0.01 for metal, 0.03 for plastic, 0.1 for rubber; on all of it. Leave it out unless somebody measured it",
    ),
];

pub(crate) const CAUSES: &[Row<StudyCause>] = &[
    towards(StudyCause::Push, "push", &["N", "N", "N"], "a force along x, y and z, spread over the place"),
    row(StudyCause::Pressure, "pressure", &["MPa"], "presses on the surface everywhere at a right angle; 0.1 is 1 bar"),
    towards(StudyCause::Twist, "twist", &["N·mm", "N·mm", "N·mm"], "a torque about x, y and z through the middle of the place"),
    towards(StudyCause::Gravity, "gravity", &["m/s²", "m/s²", "m/s²"], "the pull on all of the part; [0, 0, -9.81] on the ground"),
    towards(
        StudyCause::Spin,
        "spin",
        &["1/min", "1/min", "1/min"],
        "turns this fast about x, y and z, through the middle of the place or, without one, of the part",
    ),
    row(StudyCause::Warmth, "warmth", &["W"], "heat that goes in here; on a part by its name, or on all of it, it is made inside"),
    row(StudyCause::Amperes, "current", &["A"], "current that goes in here"),
    towards(StudyCause::Stream, "stream", &["m/s", "m/s", "m/s"], "fluid that comes in here, or at the part from far away"),
    towards(
        StudyCause::Magnet,
        "magnet",
        &["×", "×", "×"],
        "the way that the north of this magnet looks, on a part by its name; how strong it is comes from its material",
    ),
    row(StudyCause::Source, "source", &["×"], "how much of what your equation moves goes in here"),
    row(
        StudyCause::Shake,
        "shake",
        &["m/s²", "m/s²", "m/s²", "Hz"],
        "what holds the part shakes it this hard along x, y and z, so many times a second",
    ),
    row(
        StudyCause::Knock,
        "knock",
        &["m/s²", "m/s²", "m/s²", "ms"],
        "what holds the part gets one knock, this hard along x, y and z at its peak, and so long",
    ),
    row(
        StudyCause::Fall,
        "fall",
        &["mm", "mm", "mm", "ms"],
        "it falls this far along x, y and z, such as [0, 0, -1000], and what holds it stops within so many ms: about 1 on stone, 3 on wood, 10 on foam",
    ),
    row(
        StudyCause::Sweep,
        "sweep",
        &["m/s²", "m/s²", "m/s²"],
        "what holds the part shakes it this hard along x, y and z at every speed, and the worst counts, as with a motor that starts from rest",
    ),
    row(StudyCause::Pulses, "pulses", &["V", "Hz", "×"], "a pin of a circuit goes to this voltage and back to 0, so many times a second, and is on for this share of the time"),
    row(StudyCause::Alternates, "alternates", &["V", "Hz"], "the voltage of a pin swings between this above 0 and as much below, so many times a second; 230 V from a socket peak at 325"),
];

/// Something a study can put a limit on.
pub(crate) struct Measure {
    pub word: &'static str,
    pub unit: StudyUnit,
    pub about: &'static str,
}

/// What a number is in. A result shows it beside every number.
#[derive(uniffi::Enum, Clone, Copy, Debug, PartialEq, Eq, Hash)]
pub enum StudyUnit {
    /// How many times something else, or a share of it.
    Times,
    Millimetre,
    Newton,
    NewtonMillimetre,
    Megapascal,
    Pascal,
    Celsius,
    Kelvin,
    Watt,
    WattPerKelvin,
    WattPerSquareMetre,
    Hertz,
    Second,
    MetrePerSecond,
    Gram,
    Degree,
    Volt,
    VoltPerMillimetre,
    Ampere,
    AmperePerSquareMillimetre,
    Ohm,
    Picofarad,
    Tesla,
}

impl StudyUnit {
    /// In the order of their values. The compiler checks below that none is missing.
    const ALL: &[Self] = &[
        Self::Times,
        Self::Millimetre,
        Self::Newton,
        Self::NewtonMillimetre,
        Self::Megapascal,
        Self::Pascal,
        Self::Celsius,
        Self::Kelvin,
        Self::Watt,
        Self::WattPerKelvin,
        Self::WattPerSquareMetre,
        Self::Hertz,
        Self::Second,
        Self::MetrePerSecond,
        Self::Gram,
        Self::Degree,
        Self::Volt,
        Self::VoltPerMillimetre,
        Self::Ampere,
        Self::AmperePerSquareMillimetre,
        Self::Ohm,
        Self::Picofarad,
        Self::Tesla,
    ];

    pub(crate) fn signs() -> impl Iterator<Item = (Self, &'static str)> + Clone {
        Self::ALL.iter().map(|unit| (*unit, unit.sign()))
    }

    pub(crate) const fn sign(self) -> &'static str {
        match self {
            Self::Times => "×",
            Self::Millimetre => "mm",
            Self::Newton => "N",
            Self::NewtonMillimetre => "N·mm",
            Self::Megapascal => "MPa",
            Self::Pascal => "Pa",
            Self::Celsius => "°C",
            Self::Kelvin => "K",
            Self::Watt => "W",
            Self::WattPerKelvin => "W/K",
            Self::WattPerSquareMetre => "W/m²",
            Self::Hertz => "Hz",
            Self::Second => "s",
            Self::MetrePerSecond => "m/s",
            Self::Gram => "g",
            Self::Degree => "°",
            Self::Volt => "V",
            Self::VoltPerMillimetre => "V/mm",
            Self::Ampere => "A",
            Self::AmperePerSquareMillimetre => "A/mm²",
            Self::Ohm => "Ω",
            Self::Picofarad => "pF",
            Self::Tesla => "T",
        }
    }
}

/// How a unit is written beside a number.
#[uniffi::export]
pub fn study_unit_sign(unit: StudyUnit) -> String {
    unit.sign().to_owned()
}

/// What a word such as `lowest_tone` is called on the screen. A finding and its field share the word, which is how the worst
/// spot finds its field.
#[uniffi::export]
pub fn study_title(word: &str, mix: Option<String>) -> String {
    let words = if word == "bend" { "bending".to_owned() } else { word.replace('_', " ") };
    let mut letters = words.chars();
    let title: String = letters.next().into_iter().flat_map(char::to_uppercase).chain(letters).collect();
    mix.map_or(title.clone(), |mix| format!("{title}, {mix}"))
}

/// The name of a scale. Its colours show the quantity all over, and not only the place that the word is about.
#[uniffi::export]
pub fn study_field_title(word: &str, mix: Option<String>) -> String {
    let quantity = match word {
        "hottest" | "coldest" => "temperature",
        "fastest" => "speed",
        word => word,
    };
    study_title(quantity, mix)
}

/// What the button says that asks what a project wants to know of its model. `kinds` has one for each question, and `None` for
/// a file that is no study.
#[uniffi::export]
pub fn study_ask_title(kinds: &[Option<StudyKind>], is_again: bool) -> String {
    let words = match kinds {
        // Its name says what each of them asks.
        [_, _, ..] => return "Checks".into(),
        [Some(StudyKind::Lightest)] => "Check the weight".to_owned(),
        [Some(StudyKind::Printing)] => "Check the printing".to_owned(),
        [Some(StudyKind::Equation) | None] | [] => "Check it".to_owned(),
        [Some(kind)] => format!("Check {}", kind_row(*kind).word),
    };
    if is_again { format!("{words} again") } else { words }
}

const fn measure(word: &'static str, unit: StudyUnit, about: &'static str) -> Measure {
    Measure { word, unit, about }
}

pub(crate) const MEASURES: &[Measure] = &[
    measure("safety", StudyUnit::Times, "how many times the load it could take before it gives way"),
    measure("bend", StudyUnit::Millimetre, "how far any point of it moves"),
    measure("stress", StudyUnit::Megapascal, "the highest stress in it"),
    measure("stays", StudyUnit::Times, "the share of its material that is needed"),
    measure("mass", StudyUnit::Gram, "what it weighs"),
    measure("buckles", StudyUnit::Times, "at how many times the load it gives way sideways"),
    measure("lowest_tone", StudyUnit::Hertz, "the lowest tone it rings at"),
    measure("second_tone", StudyUnit::Hertz, "the next one above it"),
    measure("third_tone", StudyUnit::Hertz, "the one above that"),
    // How a place speeds up as somebody sees it who stands still. Gravity is not in it: at rest it is 0.
    measure("feels", StudyUnit::Times, "how hard the place is shaken that is shaken hardest, as many times its own weight; at rest it is 0"),
    measure("hottest", StudyUnit::Celsius, "the highest temperature in it"),
    measure("coldest", StudyUnit::Celsius, "the lowest temperature in it"),
    measure("frozen", StudyUnit::Times, "the share of the water in it that is ice; 1 is all of it"),
    measure("gives_off", StudyUnit::Watt, "the heat that leaves it"),
    measure("drag", StudyUnit::Newton, "the push of the stream along its own way"),
    measure("lift", StudyUnit::Newton, "the push of the stream across its way"),
    measure("pressure_loss", StudyUnit::Pascal, "the pressure that the way through costs"),
    measure("fastest", StudyUnit::MetrePerSecond, "the highest speed of the fluid"),
    measure("left", StudyUnit::Times, "the share of its energy of motion that a whirl still has after “seconds”; 1 is all of it"),
    measure("capacity", StudyUnit::Picofarad, "the charge it holds for each volt"),
    measure("field", StudyUnit::VoltPerMillimetre, "the strongest electric field"),
    measure("sparks_at", StudyUnit::Times, "at how many times these volts a spark goes through"),
    measure("resistance", StudyUnit::Ohm, "its resistance"),
    measure("loss", StudyUnit::Watt, "the heat that the current makes; in a circuit at the end, or on average when it is switched"),
    measure("current", StudyUnit::Ampere, "the most current at any moment: through the component of the circuit that “of” names, or into the whole board; at rest what a source gives"),
    measure("voltage", StudyUnit::Volt, "the most volts at any moment over the component of the circuit that “of” names"),
    measure("warmth", StudyUnit::Celsius, "how warm a part of a circuit gets at rest, in the air of a room, from what it takes up and how many degrees its file says a watt makes it warmer; only with “states”"),
    measure("inrush", StudyUnit::Ampere, "what a source of a circuit gives in the moment that it is plugged in, while the capacitors are empty; only with “states”"),
    measure("sags_to", StudyUnit::Volt, "how far the volts of a part or a pin sink when all parts begin to take their most at once, with the capacitors beside them; “seconds” is how long that lasts, and left out it lasts; only with “states”"),
    measure("settles_after", StudyUnit::Second, "how long until the voltages of a circuit stay within 2% of where they end"),
    measure("drop", StudyUnit::Volt, "the volts that the current costs on its way"),
    measure("density", StudyUnit::AmperePerSquareMillimetre, "the most current for its area at any place"),
    measure("pull", StudyUnit::Newton, "how hard the magnet is pulled that the first load names"),
    measure("flux", StudyUnit::Tesla, "the strongest magnetic field"),
    measure("warp", StudyUnit::Millimetre, "how high the edge of its foot lifts off the table when it has cooled"),
    measure("tips_at", StudyUnit::Degree, "the slope at which it falls over; 0 if it falls on a level floor"),
    measure("carries", StudyUnit::Times, "how many times its own weight the water can carry; it floats above 1"),
    measure("draught", StudyUnit::Millimetre, "how deep its lowest point lies in the water"),
    measure("leans", StudyUnit::Degree, "how far it leans when it is left alone in the water"),
    measure("comes_back", StudyUnit::Degree, "how far it can be pushed over in water, whichever way, and still come back"),
    measure("highest", StudyUnit::Times, "the highest number of your equation"),
    measure("lowest", StudyUnit::Times, "the lowest number of your equation"),
];

const SOLID: &[StudyHold] = &[StudyHold::Fixed, StudyHold::Slides];
/// What a study of strength knows besides: how warm the part is, as in one of heat.
const SOLID_OR_WARM: &[StudyHold] =
    &[StudyHold::Fixed, StudyHold::Slides, StudyHold::Temperature, StudyHold::Film, StudyHold::Radiates, StudyHold::Starts];
const PULLS_OR_WARMTH: &[StudyCause] = &[StudyCause::Push, StudyCause::Pressure, StudyCause::Twist, StudyCause::Gravity, StudyCause::Spin, StudyCause::Warmth];
const PULLS: &[StudyCause] = &[StudyCause::Push, StudyCause::Pressure, StudyCause::Twist, StudyCause::Gravity, StudyCause::Spin];

/// What does not grow less with the part.
const PUSHES: &[StudyCause] = &[StudyCause::Push, StudyCause::Pressure, StudyCause::Twist];

const SOLID_AND_HEAVY: &[StudyHold] = &[StudyHold::Fixed, StudyHold::Slides, StudyHold::Weighs];
const SWINGING: &[StudyHold] = &[StudyHold::Fixed, StudyHold::Slides, StudyHold::Weighs, StudyHold::Fades];

const SHAKEN: &[&str] = &["safety", "bend", "stress", "feels", "lowest_tone"];
const RINGING: &[&str] = &["lowest_tone", "second_tone", "third_tone"];

const fn kind(
    kind: StudyKind,
    word: &'static str,
    is_linear: bool,
    holds: &'static [StudyHold],
    causes: &'static [StudyCause],
    measures: &'static [&'static str],
    about: &'static str,
) -> KindRow {
    KindRow { kind, word, about, is_ready: false, is_linear, holds, causes, measures }
}

/// The app can work it out ([`super::StudyDesk`]).
const fn ready(mut row: KindRow) -> KindRow {
    row.is_ready = true;
    row
}

/// In the order a person should see them.
pub(crate) const KINDS: &[KindRow] = &[
    ready(kind(
        StudyKind::Strength,
        "strength",
        true,
        SOLID_OR_WARM,
        PULLS_OR_WARMTH,
        &["safety", "bend", "stress", "mass", "hottest", "coldest"],
        "how far it bends, how hard it is stressed, and whether it holds, also when parts of it are warmer than others",
    )),
    ready(kind(StudyKind::Buckling, "buckling", false, SOLID, PULLS, &["buckles"], "when a slender part gives way sideways")),
    ready(kind(StudyKind::Tones, "tones", false, SOLID_AND_HEAVY, &[], RINGING, "the tones it rings at")),
    ready(kind(StudyKind::Sound, "sound", false, &[StudyHold::Open], &[], RINGING, "the tones of the air inside it")),
    ready(kind(
        StudyKind::Shaking,
        "shaking",
        false,
        SWINGING,
        &[StudyCause::Shake, StudyCause::Sweep],
        SHAKEN,
        "how hard it shakes when a motor, a road or a hand shakes what holds it, and whether it takes that",
    )),
    ready(kind(StudyKind::Knock, "knock", false, SWINGING, &[StudyCause::Knock, StudyCause::Fall], SHAKEN, "what a knock or a fall does to it")),
    ready(kind(
        StudyKind::Heat,
        "heat",
        true,
        &[StudyHold::Temperature, StudyHold::Film, StudyHold::Radiates, StudyHold::Starts],
        &[StudyCause::Warmth],
        &["hottest", "coldest", "gives_off", "frozen"],
        "how hot it gets, in the end or after “seconds”",
    )),
    ready(kind(
        StudyKind::Flow,
        "flow",
        false,
        &[StudyHold::Open],
        &[StudyCause::Stream, StudyCause::Spin],
        &["drag", "lift", "pressure_loss", "fastest", "left"],
        "air or water that flows through or round it, or that fills “of”, spins at the start and slows down for “seconds”",
    )),
    ready(kind(
        StudyKind::Seepage,
        "seepage",
        true,
        &[StudyHold::Open],
        &[StudyCause::Stream],
        &["pressure_loss"],
        "water that seeps through sand, foam or a filter",
    )),
    ready(kind(
        StudyKind::Charge,
        "charge",
        true,
        &[StudyHold::Voltage],
        &[],
        &["capacity", "field", "sparks_at"],
        "charge and voltage between conductors; “voltage” is on a whole part, by its name",
    )),
    ready(kind(
        StudyKind::Current,
        "current",
        true,
        &[StudyHold::Voltage],
        &[StudyCause::Amperes],
        &["resistance", "loss", "drop", "density"],
        "current through a solid, and what is lost of it; keep the place where it leaves at 0 V",
    )),
    ready(kind(
        StudyKind::Circuit,
        "circuit",
        false,
        &[StudyHold::Voltage],
        &[StudyCause::Amperes, StudyCause::Pulses, StudyCause::Alternates],
        &["current", "voltage", "loss", "warmth", "inrush", "sags_to", "settles_after"],
        "what a circuit board does from the moment that it is fed; “of” is a component such as LED1, “on” a pin such as R1.1 or a net such as GND; without “seconds” until it comes to rest. What a chip does is not known, so say what its pins do. With “states” it is instead what an assembly wires together, at rest",
    )),
    ready(kind(
        StudyKind::Magnetism,
        "magnetism",
        false,
        &[],
        &[StudyCause::Magnet],
        &["pull", "flux"],
        "magnets, and the steel round them, at rest; a load “magnet” for each magnet",
    )),
    ready(kind(
        StudyKind::Lightest,
        "lightest",
        false,
        SOLID,
        PUSHES,
        &["stays", "mass", "safety", "bend"],
        "which of its material is needed; put limits on “safety” or “bend”, and it finds the least that keeps them",
    )),
    ready(kind(StudyKind::Printing, "printing", false, &[StudyHold::Sticks], &[], &["warp"], "the warping that printing leaves")),
    ready(kind(
        StudyKind::Balance,
        "balance",
        false,
        &[StudyHold::Floats],
        &[],
        &["tips_at", "mass", "carries", "draught", "leans", "comes_back"],
        "what it weighs and when it falls over; or, with “floats”, how it lies in water",
    )),
    ready(kind(
        StudyKind::Equation,
        "equation",
        true,
        &[StudyHold::Value],
        &[StudyCause::Source],
        &["highest", "lowest"],
        "an equation of your own, for something that flows from high to low; it needs “law”",
    )),
];

pub(crate) fn kind_row(kind: StudyKind) -> &'static KindRow {
    // The compiler checks below that each has a row, in this order.
    &KINDS[kind as usize]
}

pub(crate) fn hold_row(hold: StudyHold) -> &'static Row<StudyHold> {
    &HOLDS[hold as usize]
}

pub(crate) fn cause_row(cause: StudyCause) -> &'static Row<StudyCause> {
    &CAUSES[cause as usize]
}

/// What a word such as `bend` is measured in. `None` for one that no study knows.
#[uniffi::export]
pub fn study_measure_unit(word: String) -> Option<StudyUnit> {
    MEASURES.iter().find(|row| row.word == word).map(|row| row.unit)
}

/// The tables hold together: each row stands where its value says, and a kind measures only what there is.
const _: () = {
    const fn is_same(one: &str, other: &str) -> bool {
        let (one, other) = (one.as_bytes(), other.as_bytes());
        let mut at = 0;
        while at < one.len() && at < other.len() && one[at] == other[at] {
            at += 1;
        }
        at == one.len() && at == other.len()
    }
    let mut at = 0;
    while at < KINDS.len() {
        assert!(KINDS[at].kind as usize == at, "a kind of study is not in its place");
        let mut each = 0;
        while each < KINDS[at].measures.len() {
            let mut row = 0;
            while !is_same(MEASURES[row].word, KINDS[at].measures[each]) {
                row += 1;
                assert!(row < MEASURES.len(), "a kind of study measures something that has no row");
            }
            each += 1;
        }
        at += 1;
    }
    at = 0;
    while at < HOLDS.len() {
        assert!(HOLDS[at].is as usize == at && HOLDS[at].units.len() <= 3, "a way to hold is not in its place");
        at += 1;
    }
    at = 0;
    while at < CAUSES.len() {
        assert!(CAUSES[at].is as usize == at, "a load is not in its place");
        assert!(!CAUSES[at].is_direction || CAUSES[at].units.len() == 3, "a direction has three parts");
        assert!(!CAUSES[at].units.is_empty() && CAUSES[at].units.len() <= MOST_NUMBERS, "a load has a size");
        at += 1;
    }
    at = 0;
    while at < StudyUnit::ALL.len() {
        assert!(StudyUnit::ALL[at] as usize == at, "a unit is not in its place");
        at += 1;
    }
    assert!(StudyUnit::Tesla as usize + 1 == StudyUnit::ALL.len());
    // A name that is one more than the last row would read past the table.
    assert!(StudyKind::Equation as usize + 1 == KINDS.len());
    assert!(StudyHold::Fades as usize + 1 == HOLDS.len());
    assert!(StudyCause::Alternates as usize + 1 == CAUSES.len());
};
