//! Studies: what somebody wants to know about a model, as plain data, and what came out.
//!
//! A [`Study`] says what is asked and never how it is worked out: which part, how it is held, what pulls at it, and what
//! the answer should be. The assistant's tool, the person's "Check it" and a script all make the same data. It is
//! written as JSON ([`json`]) or as a USD layer of its own ([`layer`]), and either gives the other without loss.
//! [`keep`] finds what has to be solved for it and what is there already.

mod at_rest;
mod balance;
mod bench;
mod circuit;
mod desk;
mod electric;
mod equation;
mod flow;
mod heat;
mod solid;
mod strength;
mod json;
mod keep;
mod lightest;
mod law;
pub(crate) mod layer;
mod model;
mod names;
mod on_grid;
mod outcome;
mod printing;
mod ring;
mod rules;
mod script;
mod shake;
mod seepage;
mod stand;
mod tell;
mod words;

use std::fmt;

pub use bench::*;
pub use desk::*;
pub use electric::*;
pub use flow::StudyFlow;
pub use heat::*;
pub use strength::*;
pub use json::{study_from_json, study_schema, study_to_json};
pub(crate) use keep::Namer;
pub use keep::*;
pub use law::*;
pub use layer::{study_from_usd, study_to_usd};
pub use model::*;
pub use on_grid::*;
pub use outcome::*;
pub use ring::*;
pub use script::*;
pub use shake::*;
pub(crate) use stand::question_name;
pub(crate) use tell::GIVES_WAY;
pub use tell::*;
pub use words::*;

use crate::reads::model_path;

/// How far off an answer may be when nobody says: 5%.
pub const USUAL_ACCURACY: f64 = 0.05;
/// Loads, ways to hold it, mixes and limits, of each. A phone solves for every load.
const MOST: usize = 64;
const LONGEST_NAME: usize = 200;
/// How often something may be switched or swing while a circuit is followed.
const MOST_TURNS: f64 = 2_000.0;

/// A question about a model. Lengths are millimetres with Z up, as everywhere in Rev0.
#[derive(uniffi::Record, Clone, Debug, PartialEq)]
pub struct Study {
    pub name: String,
    /// The part, as the parts list or the assembly calls it. `None` is the whole model.
    pub of: Option<String>,
    pub kind: StudyKind,
    /// An id of the materials table, to try the part in another material. `None` is what the part is made of.
    pub material: Option<String>,
    /// What the material does, in place of what the table says: the rows of a matrix after each other. It turns a slope
    /// into what flows (3 by 3, in the unit of the kind), or a strain into a stress (6 by 6, in MPa; xx, yy, zz, yz, zx,
    /// xy, and the last three count both ways). Empty for what the table says.
    pub law: Vec<f64>,
    pub held: Vec<StudyHeld>,
    pub loads: Vec<StudyLoad>,
    /// Which loads act together. Without any, all of them do.
    pub mixes: Vec<StudyMix>,
    /// Measures of the project's own. A limit can be put on them, too.
    pub own: Vec<StudyOwn>,
    pub expect: Vec<StudyLimit>,
    /// How far off the answer may be, as a share. 0.05 is 5%.
    pub accuracy: f64,
    /// The side of a cube of the grid in millimetres. `None` leaves that to the engine, which is nearly always right.
    pub grid: Option<f64>,
    /// How long to follow it. `None` is the state it comes to in the end.
    pub seconds: Option<f64>,
    /// What to photograph, the most telling first. Without any, the engine picks.
    pub pictures: Vec<String>,
    /// For a circuit that an assembly wires together, with its own sources: at rest, in which of the states that its file declares.
    /// `None` is a circuit over time, from the moment that it is fed.
    #[uniffi(default = None)]
    pub states: Option<StudyStates>,
}

/// Which states of a circuit at rest are tried: switches, driven pins, and the ends of every range.
#[derive(uniffi::Enum, Clone, Copy, Debug, PartialEq, Eq, Hash)]
pub enum StudyStates {
    All,
    /// The same with one thing wrong at a time: a wire or a pin out, or two holes joined that are next to each other.
    SingleFaults,
}

pub(crate) const STATES: &[(StudyStates, &str)] = &[(StudyStates::All, "all"), (StudyStates::SingleFaults, "single-faults")];
/// What a study of a circuit at rest can put a limit on.
const AT_REST: [&str; 5] = ["current", "voltage", "warmth", "inrush", "sags_to"];
/// Those of them that are held at one side only, and that no other study measures.
const ONE_SIDED: [(&str, StudyBound); 3] = [("warmth", StudyBound::Below), ("inrush", StudyBound::Below), ("sags_to", StudyBound::Above)];

/// Where something holds or pulls.
#[derive(uniffi::Enum, Clone, Debug, PartialEq)]
pub enum StudyPlace {
    /// All of the part, or all of its surface that nothing else is said about.
    All,
    /// A face by its name, or where another part touches, by the name of that part.
    Named { name: String },
    /// The surface no further than `within` from a point.
    Near { x: f64, y: f64, z: f64, within: f64 },
    /// The flat end of the part on this side.
    Side { side: StudySide },
}

#[derive(uniffi::Enum, Clone, Copy, Debug, PartialEq, Eq, Hash)]
pub enum StudySide {
    Bottom,
    Top,
    Left,
    Right,
    Front,
    Back,
}

pub(crate) const SIDES: &[(StudySide, &str)] = &[
    (StudySide::Bottom, "bottom"),
    (StudySide::Top, "top"),
    (StudySide::Left, "left"),
    (StudySide::Right, "right"),
    (StudySide::Front, "front"),
    (StudySide::Back, "back"),
];

#[derive(uniffi::Record, Clone, Debug, PartialEq)]
pub struct StudyHeld {
    pub how: StudyHold,
    pub on: StudyPlace,
    /// As many numbers as the way to hold it has units. None for `Fixed`.
    pub amount: Vec<f64>,
}

#[derive(uniffi::Record, Clone, Debug, PartialEq)]
pub struct StudyLoad {
    /// Told from the other loads by it, also in a mix and in a result.
    pub name: String,
    pub what: StudyCause,
    pub on: StudyPlace,
    /// One number, or three for something with a direction.
    pub amount: Vec<f64>,
}

/// Loads that act together, each so many times as large as it is written.
#[derive(uniffi::Record, Clone, Debug, PartialEq)]
pub struct StudyMix {
    pub name: String,
    pub of: Vec<StudyPortion>,
}

#[derive(uniffi::Record, Clone, Debug, PartialEq)]
pub struct StudyPortion {
    pub load: String,
    pub times: f64,
}

/// A measure that a script of the project works out from a result.
#[derive(uniffi::Record, Clone, Debug, PartialEq)]
pub struct StudyOwn {
    pub name: String,
    pub unit: StudyUnit,
    /// The script's path from the project's root.
    pub from: String,
}

/// What the answer should be.
#[derive(uniffi::Record, Clone, Debug, PartialEq)]
pub struct StudyLimit {
    /// A word such as `safety` or `bend`.
    pub what: String,
    pub bound: StudyBound,
    pub value: f64,
    /// In a circuit at rest, the part or the pin that it is on. `None` is what the study is about.
    #[uniffi(default = None)]
    pub on: Option<String>,
}

impl StudyLimit {
    /// What tells the number of a limit in a circuit at rest from others of the same name: where, and which end of its range, for
    /// the least of it is held against one limit and the most against another.
    pub(crate) fn place(&self) -> Option<String> {
        let on = self.on.as_ref()?;
        let inside = on.strip_prefix('/').and_then(|path| path.split_once('/')).map_or(on.as_str(), |(_, inside)| inside);
        let words: Vec<&str> = inside.split('/').filter(|word| *word != "Pins").collect();
        let end = if self.bound == StudyBound::Above { "least" } else { "most" };
        Some(format!("{end} at {}", words.join(" ")))
    }
}

#[derive(uniffi::Enum, Clone, Copy, Debug, PartialEq, Eq, Hash)]
pub enum StudyBound {
    Above,
    Below,
}

/// Why something is not a study, in sentences that say how to put it right.
#[derive(uniffi::Error, thiserror::Error, Clone, Debug, PartialEq)]
pub enum StudyFault {
    #[error("{}", .problems.join("\n"))]
    Problems { problems: Vec<String> },
}

impl StudyFault {
    fn one(problem: impl fmt::Display) -> Self {
        Self::Problems { problems: vec![problem.to_string()] }
    }
}

fn side_word(side: StudyBound) -> &'static str {
    if side == StudyBound::Above { "above" } else { "below" }
}

/// What is wrong with a study. Nothing is, if it can be worked out by the engine for its kind, as far as that can be
/// said without the model.
#[uniffi::export]
pub fn study_problems(study: &Study) -> Vec<String> {
    let mut problems = Vec::new();
    let kind = kind_row(study.kind);
    let mut check = |is_fine: bool, problem: &dyn Fn() -> String| {
        if !is_fine {
            problems.push(problem());
        }
    };
    let is_name = |name: &str| !name.trim().is_empty() && name.len() <= LONGEST_NAME && !name.contains(char::is_control);
    check(is_name(&study.name), &|| "The study needs a name on one line.".into());
    for (what, name) in [("of", &study.of), ("material", &study.material)] {
        check(name.as_deref().is_none_or(is_name), &|| format!("“{what}” needs a name on one line, or leave it out."));
    }
    for (what, count) in [
        ("ways to hold it", study.held.len()),
        ("loads", study.loads.len()),
        ("mixes", study.mixes.len()),
        ("measures of its own", study.own.len()),
        ("limits", study.expect.len()),
        ("pictures", study.pictures.len()),
    ] {
        check(count <= MOST, &|| format!("{count} {what} are more than the {MOST} a study can have."));
    }
    check((0.001..=0.5).contains(&study.accuracy), &|| {
        format!("“accuracy” is a share from 0.001 to 0.5, such as 0.05 for 5%, and not {}.", study.accuracy)
    });
    for (what, value) in [("grid", study.grid), ("seconds", study.seconds)] {
        check(value.is_none_or(|value| value.is_finite() && value > 0.0), &|| format!("“{what}” has to be more than 0."));
    }
    if study.states.is_some() {
        check(study.kind == StudyKind::Circuit, &|| "“states” are those of a circuit.".into());
        let is_bare = study.held.is_empty() && study.loads.is_empty() && study.mixes.is_empty() && study.own.is_empty() && study.material.is_none();
        check(is_bare && study.pictures.is_empty(), &|| {
            "With “states” a circuit is at rest and has its own sources, so leave out “held”, “loads”, “mixes”, “own”, “material” and “pictures”.".into()
        });
        check(study.seconds.is_none() || study.expect.iter().any(|limit| limit.what == "sags_to"), &|| {
            "With “states” a circuit is at rest. “seconds” says only how long its parts take their most at once, for a limit of “sags_to”.".into()
        });
        check(!study.expect.is_empty(), &|| "With “states” the study needs “expect”: what has to be so in each of them.".into());
        for limit in &study.expect {
            check(AT_REST.contains(&limit.what.as_str()), &|| format!("“{}” is not known of a circuit at rest. These are: {}.", limit.what, AT_REST.join(", ")));
            let side = ONE_SIDED.iter().find(|(word, _)| *word == limit.what).map_or(limit.bound, |(_, side)| *side);
            check(side == limit.bound, &|| format!("“{}” is held {} a limit and not {} it.", limit.what, side_word(side), side_word(limit.bound)));
            check(limit.on.as_deref().or(study.of.as_deref()).is_some_and(is_name), &|| format!("The limit of “{}” needs “on”: a part or a pin of the circuit.", limit.what));
        }
    }
    for limit in study.expect.iter().filter(|limit| study.states.is_none() && ONE_SIDED.iter().any(|(word, _)| *word == limit.what)) {
        check(false, &|| format!("“{}” is only known of a circuit with “states”.", limit.what));
    }
    for limit in study.expect.iter().filter(|limit| limit.on.is_some()) {
        check(study.states.is_some(), &|| format!("The limit of “{}” has “on”, which only a study of a circuit with “states” takes.", limit.what));
    }
    if let Err(problem) = checked_law(study.kind, &study.law) {
        check(false, &|| problem.clone());
    }
    for (index, held) in study.held.iter().enumerate() {
        let row = hold_row(held.how);
        let name = format!("held {}", index + 1);
        let allowed = || kind.holds.iter().map(|hold| hold_row(*hold).word).collect::<Vec<_>>().join(", ");
        check(kind.holds.contains(&held.how), &|| wrong_word(&name, row.word, kind.word, &allowed()));
        check(is_amount(&held.amount, row.units.len()), &|| wrong_amount(&name, row));
        check(held.how != StudyHold::Film || held.amount.get(1).is_none_or(|heat| *heat > 0.0), &|| {
            format!("{name}: a film takes away more than 0 W/(m²·K).")
        });
        check(held.how != StudyHold::Radiates || held.amount.get(1).is_none_or(|share| *share > 0.0 && *share <= 1.0), &|| {
            format!("{name}: “radiates” takes a share above 0 and up to 1, such as 0.9 for paint.")
        });
        let is_warm = matches!(held.how, StudyHold::Temperature | StudyHold::Film | StudyHold::Radiates | StudyHold::Starts);
        check(!is_warm || held.amount.first().is_none_or(|degrees| *degrees > -273.15), &|| {
            format!("{name}: nothing is colder than -273.15 °C.")
        });
        check(is_place(&held.on), &|| wrong_place(&name));
        if matches!(held.how, StudyHold::Floats | StudyHold::Sticks) {
            check(held.on == StudyPlace::All, &|| format!("{name}: “{}” is for all of it, so leave out “on”.", row.word));
            check(study.held.len() == 1, &|| format!("“{}” can stand there once.", row.word));
            check(held.amount.iter().all(|high| *high > 0.0), &|| format!("{name}: “{}” takes more than 0 mm.", row.word));
        }
    }
    let has_fades = study.held.iter().filter(|held| held.how == StudyHold::Fades).count();
    check(has_fades <= 1, &|| "“fades” can stand there once.".into());
    for (index, held) in study.held.iter().enumerate() {
        let name = format!("held {}", index + 1);
        check(held.how != StudyHold::Weighs || held.amount.first().is_none_or(|grams| *grams > 0.0), &|| format!("{name}: “weighs” takes more than 0 g."));
        check(held.how != StudyHold::Weighs || held.on != StudyPlace::All, &|| format!("{name}: “weighs” needs “on”, the place where it is fixed."));
        check(held.how != StudyHold::Fades || held.on == StudyPlace::All, &|| format!("{name}: “fades” is for all of it, so leave out “on”."));
        check(held.how != StudyHold::Fades || held.amount.first().is_none_or(|share| *share >= 0.001 && *share <= 0.5), &|| {
            format!("{name}: “fades” takes a share from 0.001 to 0.5, such as 0.01 for metal.")
        });
    }
    for load in study.loads.iter().filter(|load| matches!(load.what, StudyCause::Shake | StudyCause::Sweep | StudyCause::Knock | StudyCause::Fall)) {
        let (name, word) = (format!("load “{}”", load.name), cause_row(load.what).word);
        check(load.on == StudyPlace::All, &|| format!("{name}: “{word}” is for all that holds the part, so leave out “on”."));
        if let [x, y, z, ref last @ ..] = load.amount[..] {
            check([x, y, z].iter().any(|v| *v != 0.0), &|| format!("{name}: “{word}” needs a direction."));
            check(last.iter().all(|last| *last > 0.0), &|| match load.what {
                StudyCause::Shake => format!("{name}: it shakes more than 0 times a second. For every speed, write “sweep”."),
                _ => format!("{name}: a knock takes more than 0 ms."),
            });
        }
    }
    for load in study.loads.iter().filter(|load| matches!(load.what, StudyCause::Pulses | StudyCause::Alternates)) {
        let (name, word) = (format!("load “{}”", load.name), cause_row(load.what).word);
        check(load.amount.first().is_none_or(|volts| *volts != 0.0), &|| format!("{name}: “{word}” needs a voltage."));
        check(load.amount.get(1).is_none_or(|often| *often > 0.0), &|| format!("{name}: “{word}” takes more than 0 times a second."));
        check(load.amount.get(2).is_none_or(|share| *share >= 0.01 && *share <= 0.99), &|| {
            format!("{name}: it is on for a share of the time, from 0.01 to 0.99.")
        });
        let turns = study.seconds.zip(load.amount.get(1)).map_or(0.0, |(seconds, often)| seconds * often);
        check(turns <= MOST_TURNS, &|| format!("{name}: {turns:.0} times are too many to follow. Take a shorter time in “seconds”, for at most {MOST_TURNS:.0}."));
    }
    if study.kind == StudyKind::Heat {
        let has = |how| study.held.iter().any(|held| held.how == how);
        check(study.seconds.is_some() || !has(StudyHold::Starts), &|| {
            "“starts” needs “seconds”: how long to follow it from there.".into()
        });
        check(study.seconds.is_none() || !has(StudyHold::Radiates), &|| {
            "“radiates” works only without “seconds”. With them, let a film take away about 6 W/(m²·K) more.".into()
        });
    }
    for (index, load) in study.loads.iter().enumerate() {
        let row = cause_row(load.what);
        let name = format!("load “{}”", load.name);
        let allowed = || kind.causes.iter().map(|cause| cause_row(*cause).word).collect::<Vec<_>>().join(", ");
        check(is_name(&load.name), &|| format!("Load {} needs a name on one line.", index + 1));
        check(!study.loads[..index].iter().any(|other| other.name == load.name), &|| {
            format!("Two loads are called “{}”.", load.name)
        });
        check(kind.causes.contains(&load.what), &|| wrong_word(&name, row.word, kind.word, &allowed()));
        check(is_amount(&load.amount, row.units.len()), &|| wrong_amount(&name, row));
        check(load.amount.iter().any(|value| *value != 0.0), &|| format!("{name} is 0, so it does nothing."));
        check(is_place(&load.on), &|| wrong_place(&name));
    }
    for (index, mix) in study.mixes.iter().enumerate() {
        check(is_name(&mix.name), &|| format!("Mix {} needs a name on one line.", index + 1));
        check(!study.mixes[..index].iter().any(|other| other.name == mix.name), &|| {
            format!("Two mixes are called “{}”.", mix.name)
        });
        check(!mix.of.is_empty(), &|| format!("The mix “{}” has no load in it.", mix.name));
        for (at, portion) in mix.of.iter().enumerate() {
            check(study.loads.iter().any(|load| load.name == portion.load), &|| {
                format!("The mix “{}” has “{}”, and no load is called that.", mix.name, portion.load)
            });
            check(!mix.of[..at].iter().any(|other| other.load == portion.load), &|| {
                format!("The mix “{}” has “{}” twice.", mix.name, portion.load)
            });
            check(portion.times.is_finite(), &|| format!("The mix “{}” needs a number for “{}”.", mix.name, portion.load));
        }
    }
    for (index, own) in study.own.iter().enumerate() {
        check(is_name(&own.name), &|| format!("Measure {} needs a name on one line.", index + 1));
        // A word has one meaning and one unit, in every study.
        let is_taken = study_measure_unit(own.name.clone()).is_some() || study.own[..index].iter().any(|it| it.name == own.name);
        check(!is_taken, &|| format!("There is a measure “{}” already. Give this one another name.", own.name));
        check(model_path(own.from.clone()).is_some_and(|path| path == own.from && path.ends_with(".ts")), &|| {
            format!("The measure “{}” is from a script, such as studies/shelf.ts, and not from “{}”.", own.name, own.from)
        });
    }
    for (index, limit) in study.expect.iter().enumerate() {
        let is_own = study.own.iter().any(|own| own.name == limit.what);
        check(is_own || kind.measures.contains(&limit.what.as_str()), &|| {
            let own = study.own.iter().map(|own| own.name.as_str());
            let all: Vec<&str> = kind.measures.iter().copied().chain(own).collect();
            wrong_word("expect", &limit.what, kind.word, &all.join(", "))
        });
        let is_repeated = |other: &StudyLimit| other.what == limit.what && other.on == limit.on && other.bound == limit.bound;
        check(!study.expect[..index].iter().any(is_repeated), &|| {
            format!("“{}” has the same kind of limit twice.", limit.what)
        });
        check(limit.value.is_finite(), &|| format!("The limit of “{}” has to be a number.", limit.what));
    }
    for (index, picture) in study.pictures.iter().enumerate() {
        check(is_name(picture) && !study.pictures[..index].contains(picture), &|| {
            "Each picture needs a name of its own.".into()
        });
    }
    problems
}

/// The study if nothing is wrong with it.
fn checked(study: Study) -> Result<Study, StudyFault> {
    let problems = study_problems(&study);
    if problems.is_empty() { Ok(settled(study)) } else { Err(StudyFault::Problems { problems }) }
}

/// The two limits of one word stand together, the lower one first, because JSON has them in one place. Their order means
/// nothing.
fn settled(mut study: Study) -> Study {
    let mut words: Vec<String> = Vec::new();
    let mut places: Vec<(String, Option<String>)> = Vec::new();
    for limit in &study.expect {
        if !words.contains(&limit.what) {
            words.push(limit.what.clone());
        }
        let place = (limit.what.clone(), limit.on.clone());
        if !places.contains(&place) {
            places.push(place);
        }
    }
    let place = |limit: &StudyLimit| {
        let on = places.iter().position(|(what, on)| *what == limit.what && *on == limit.on);
        (words.iter().position(|word| *word == limit.what), on, limit.bound == StudyBound::Below)
    };
    study.expect.sort_by_key(place);
    study
}

fn is_amount(amount: &[f64], count: usize) -> bool {
    amount.len() == count && amount.iter().all(|value| value.is_finite())
}

fn is_place(place: &StudyPlace) -> bool {
    match place {
        StudyPlace::All | StudyPlace::Side { .. } => true,
        StudyPlace::Named { name } => !name.trim().is_empty() && name.len() <= LONGEST_NAME && !name.contains(char::is_control),
        StudyPlace::Near { x, y, z, within } => [x, y, z].iter().all(|v| v.is_finite()) && within.is_finite() && *within > 0.0,
    }
}

fn wrong_word(place: &str, word: &str, kind: &str, allowed: &str) -> String {
    if allowed.is_empty() {
        format!("{place}: a study of {kind} has no “{word}”, and nothing in its place.")
    } else {
        format!("{place}: a study of {kind} has no “{word}”. It has: {allowed}.")
    }
}

fn wrong_amount<T>(place: &str, row: &Row<T>) -> String {
    match row.units {
        [] => format!("{place}: “{}” takes no amount.", row.word),
        [unit] => format!("{place}: “{}” takes one number in {unit}.", row.word),
        units => format!("{place}: “{}” takes {} numbers in {}.", row.word, units.len(), units.join(", ")),
    }
}

fn wrong_place(place: &str) -> String {
    format!("{place}: “on” is a name, a side, or a point with “within” more than 0.")
}
