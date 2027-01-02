//! The circuits of a model that is open: read from its stage, with their jumpers as they are drawn, and what a person is told of them.
//!
//! Nothing here decides: `protocol/wiring.rs` says what touches and which hole a pin is over, `protocol/wiring_rules.rs` how
//! each rule stands, `protocol/library.rs` how a number stands and where a jumper lies, and this puts names to their answers.

use std::sync::{Arc, Mutex, PoisonError};

use openusd::usd::{Prim, PrimPredicate, Stage};

use super::circuit::{Circuit, Stands};
use super::names;
use super::usd::Written;
pub(crate) use super::usd::{Reading, Refused};
use super::wiring::{meant, says_both};
use super::pins::rule_stands;
use super::wiring_rules::{Names, RULES, sentence};
use super::keys::Key;
use super::{Found, Model, find, lines, part_name, pin_name, seat_part, sentences};
use crate::kernel::{Identity, KeyHasher, ShapeKey};
use crate::protocol::library::{Basis, PIECES, shares, stands_out};

/// What is said of one rule of wiring.
#[derive(uniffi::Record, Clone, Debug, PartialEq)]
pub struct OpenRule {
    /// Its name in the table of rules, such as `one-ground`.
    pub id: String,
    /// A board may move only when each rule of safety has passed.
    pub is_safety: bool,
    pub stands: Stands,
    /// One sentence for each place where it has not passed.
    pub sentences: Vec<String>,
}

/// What a person is told of one circuit.
#[derive(uniffi::Record, Clone, Debug, PartialEq)]
pub struct OpenCircuit {
    /// The path of its prim.
    pub path: String,
    /// The list for the bench: what is plugged where.
    pub plugged: Vec<String>,
    /// Whether it says both what is meant and what is built. Without that nothing can be said of its wiring.
    pub says_both: bool,
    /// Each place where what is built is not what is meant.
    pub not_as_meant: Vec<String>,
    pub rules: Vec<OpenRule>,
    /// How many numbers its parts state, how many of those are assumed, and how many do not say where they are from.
    pub numbers: u32,
    pub assumed: u32,
    pub unsaid: u32,
}

/// The circuits of a model.
#[derive(uniffi::Record, Clone, Debug, Default, PartialEq)]
pub struct OpenCircuits {
    pub circuits: Vec<OpenCircuit>,
    /// Why a circuit could not be read or worked out.
    pub problems: Vec<String>,
}

/// Which pin sits in which, for parts that say in what they are seated.
fn seats(circuit: &Circuit, places: &[[f64; 3]]) -> Vec<[u32; 2]> {
    let places: Vec<_> = places.iter().copied().map(Some).collect();
    let seated = (0..).zip(&circuit.parts).filter_map(|(part, of)| Some((part, of.seated_in?)));
    seated.flat_map(|(part, board)| seat_part(circuit, &places, part, board).joins).map(|join| [join.a, join.b]).collect()
}

/// Whether anything in a stage is a circuit. Most assemblies have none, and then nothing else is asked.
pub(crate) fn has_circuit(stage: &Stage) -> openusd::Result<bool> {
    for prim in stage.prim("/")?.filtered_descendants(PrimPredicate::DEFAULT.with_instance_proxies(true))? {
        if prim?.has_api_schema(names::CIRCUIT)? {
            return Ok(true);
        }
    }
    Ok(false)
}

/// Whether a prim is a wire of a circuit.
pub(crate) fn is_wire(prim: &Prim) -> openusd::Result<bool> {
    prim.has_api_schema(names::WIRE)
}

/// Whether an attribute is a value of a board's program, and none that an assembly shares.
pub(crate) fn is_program_value(name: &str) -> bool {
    name.starts_with(names::VALUE)
}

/// The circuits of a stage whose values are set.
pub(crate) fn read(stage: &Stage) -> Result<Reading, Refused> {
    Model::from_usd(stage, &seats)
}

/// How the text of a circuit begins that an assembly has and nobody can read. Why follows.
const REFUSED: &str = "#refused\n";

/// Before the sum of a circuit, on the last line of its text.
const SUM: &str = "\n# circuit ";

/// Stands for all that a circuit says. Reading a text back is most of the work of writing one, and a drawing is made far more often
/// than its circuit is tested. So whoever draws sums up what was written, and whoever reads it compares.
fn sum(of: &Written) -> Key {
    use std::fmt::Write;
    struct Sum(KeyHasher);
    impl Write for Sum {
        fn write_str(&mut self, text: &str) -> std::fmt::Result {
            std::hash::Hasher::write(&mut self.0, text.as_bytes());
            Ok(())
        }
    }
    let mut sum = Sum(KeyHasher::new(Identity { id: "circuit-sum", version: "1" }));
    // Every field is named, so that a new one cannot be forgotten here.
    let Written { path, inner, model, pin_paths, net_paths, join_paths, pin_places, part_models, pin_volts, net_classes, channel_paths, joints, programs, scripted } = of;
    // The drive of a joint has 32 bits in USD.
    let joints: Vec<_> = joints.iter().map(|joint| (&joint.path, joint.limits, (joint.most * 1e6) as f32)).collect();
    // Nothing here can fail: a hasher takes every byte.
    let _ = write!(sum, "{path:?}{inner:?}{model:?}{pin_paths:?}{net_paths:?}{join_paths:?}{pin_places:?}{part_models:?}{pin_volts:?}{net_classes:?}{channel_paths:?}{joints:?}{programs:?}{scripted:?}");
    Key(sum.0.key().0)
}

/// The circuits of a stage as texts that stand alone, for whoever tests them: each as USD, or why it cannot be read.
pub(crate) fn texts(read: &Result<Reading, Refused>) -> Vec<String> {
    let refused = |why: String| format!("{REFUSED}{why}");
    let write = |one: &Written| Ok::<_, Refused>(format!("{}{SUM}{:?}\n", one.to_usd_unread()?, sum(one)));
    match read {
        Ok(reading) => {
            let circuits = reading.circuits.iter().map(|one| write(one).unwrap_or_else(|why| refused(why.to_string())));
            circuits.chain(reading.newer.iter().map(|newer| refused(newer.to_string()))).collect()
        }
        Err(why) => vec![refused(why.to_string())],
    }
}

/// The text of a circuit that nobody can read.
#[cfg(feature = "scripts")]
pub(crate) fn refused(why: &str) -> String {
    format!("{REFUSED}{why}")
}

/// Whether the text of a circuit is one of an assembly, and none of a board.
pub(crate) fn is_ours(text: &str) -> bool {
    text.starts_with("#usda") || text.starts_with(REFUSED)
}

/// The circuit of such a text, or why there is none.
pub fn from_text(text: &str) -> Result<Written, String> {
    match text.strip_prefix(REFUSED) {
        Some(why) => Err(why.to_owned()),
        None => {
            let (_, said) = text.rsplit_once(SUM).ok_or("The circuit was cut short.")?;
            let read = Written::from_usd(text, &seats).map_err(|why| why.to_string())?;
            if format!("{:?}\n", sum(&read)) == said { Ok(read) } else { Err("The circuit is not the same when it is read again.".to_owned()) }
        }
    }
}

/// The circuits that were read last, by their texts. The list of tests asks for the same one after every edit of anything else.
static OPEN: Mutex<Vec<(ShapeKey, Arc<Opened>)>> = Mutex::new(Vec::new());
const MOST_OPEN: usize = 4;

/// A circuit that was read, with what is worked out of it once, or why there is none.
pub(crate) type Opened = Result<(Written, Found), String>;

/// The circuit of a text of [`texts`].
pub(crate) fn opened(text: &str) -> Arc<Opened> {
    let mut hasher = KeyHasher::new(Identity { id: "circuit-text", version: "1" });
    std::hash::Hasher::write(&mut hasher, text.as_bytes());
    let key = hasher.key();
    let open = || OPEN.lock().unwrap_or_else(PoisonError::into_inner);
    if let Some((_, known)) = open().iter().find(|(known, _)| *known == key) {
        return known.clone();
    }
    let new = Arc::new(from_text(text).and_then(|written| {
        let circle = |_| "Two of its parts feed each other in a circle.".to_owned();
        let found = find(&written.model.circuit).map_err(circle)?;
        Ok((written, found))
    }));
    let mut all = open();
    all.retain(|(known, _)| *known != key);
    all.insert(0, (key, new.clone()));
    all.truncate(MOST_OPEN);
    new
}

/// A jumper as it is drawn.
pub(crate) struct Jumper {
    /// The path of its prim.
    pub path: String,
    /// Its two seats, and a point straight out of each, one after the other along it. In millimetres with Z up.
    pub points: [[f64; 3]; 4],
    /// The paths of the pins that it is seated in.
    pub pins: [String; 2],
}

/// Where a jumper lies between the points of [`Jumper::points`]. Those beside the seats may be at any distance, because how far
/// it stands out of them goes by how far apart the seats are now.
pub(crate) fn hang([from, out, back, to]: [[f64; 3]; 4]) -> Vec<[f64; 3]> {
    let long = |way: [f64; 3]| way.iter().map(|c| c * c).sum::<f64>().sqrt();
    let between = |a: [f64; 3], b: [f64; 3]| -> [f64; 3] { std::array::from_fn(|i| b[i] - a[i]) };
    let apart = long(between(from, to));
    let beside = |seat: [f64; 3], out: [f64; 3]| -> [f64; 3] {
        let way = between(seat, out);
        let size = long(way).max(1e-12);
        std::array::from_fn(|i| seat[i] + way[i] / size * stands_out(apart))
    };
    let points = [from, beside(from, out), beside(to, back), to];
    let whole = f64::from(PIECES.pow(3));
    let place = |piece: u32| {
        let shares = shares(piece);
        std::array::from_fn(|i| points.iter().zip(shares).map(|(point, share)| point[i] * f64::from(share)).sum::<f64>() / whole)
    };
    (0..=PIECES).map(place).collect()
}

/// The jumpers of a circuit. `out` is the way out of a seat, given the path of its pin.
pub(crate) fn jumpers<E>(of: &Written, mut out: impl FnMut(&str) -> Result<[f64; 3], E>) -> Result<Vec<Jumper>, E> {
    let mut drawn = Vec::new();
    for cord in of.cords() {
        let [from, to] = cord.ends;
        let apart = from.iter().zip(to).map(|(a, b)| (a - b).powi(2)).sum::<f64>().sqrt();
        if apart < 1e-6 {
            continue;
        }
        let first = of.model.circuit.parts[cord.part as usize].first_pin;
        let pins = [first, first + 1].map(|pin| of.pin_paths[seat_of(&of.model.circuit, pin) as usize].clone());
        let mut beside = |pin: &str, at: [f64; 3]| -> Result<[f64; 3], E> {
            let way = out(pin)?;
            Ok(std::array::from_fn(|i| at[i] + way[i]))
        };
        let points = [from, beside(&pins[0], from)?, beside(&pins[1], to)?, to];
        drawn.push(Jumper { path: of.model.part_paths[cord.part as usize].clone(), points, pins });
    }
    Ok(drawn)
}

/// The pin that a wire's pin is in, or itself when it is in none.
fn seat_of(circuit: &Circuit, pin: u32) -> u32 {
    let seats = circuit.joins.iter().filter(|join| join.by == super::circuit::By::Seat);
    seats.filter_map(|join| if join.a == pin { Some(join.b) } else { (join.b == pin).then_some(join.a) }).next().unwrap_or(pin)
}

/// What a person is told of the circuits that were read.
pub(crate) fn said(reading: Result<Reading, Refused>) -> OpenCircuits {
    let reading = match reading {
        Ok(reading) => reading,
        Err(refused) => return OpenCircuits { circuits: Vec::new(), problems: vec![refused.to_string()] },
    };
    let mut open = OpenCircuits { circuits: Vec::new(), problems: reading.newer.iter().map(ToString::to_string).collect() };
    for written in &reading.circuits {
        let (model, root) = (&written.model, written.path.as_str());
        let circuit = &model.circuit;
        let found = match find(circuit) {
            Ok(found) => found,
            Err(circle) => {
                let fed: Vec<&str> = circle.regulators.iter().map(|part| part_name(model, root, *part)).collect();
                open.problems.push(format!("{root}: {} would feed itself through what it gives.", fed.join(" and ")));
                continue;
            }
        };
        let names = Names { pin: &|pin| pin_name(model, root, pin), part: &|part| part_name(model, root, part).to_owned() };
        let rules = RULES.map(|one| {
            let (stands, findings) = rule_stands(one, circuit, &found);
            let sentences = findings.iter().map(|finding| sentence(circuit, finding, &names)).collect();
            OpenRule { id: one.id().to_owned(), is_safety: one.is_safety(), stands, sentences }
        });
        let count = |basis: Basis| model.sources_of_numbers.iter().filter(|number| number.basis() == basis).count() as u32;
        let says_both = says_both(circuit);
        open.circuits.push(OpenCircuit {
            path: root.to_owned(),
            plugged: lines(model, root),
            says_both,
            not_as_meant: if says_both { sentences(model, root, &meant(circuit, &found.sets)) } else { Vec::new() },
            rules: rules.into(),
            numbers: model.sources_of_numbers.len() as u32,
            assumed: count(Basis::Assumed),
            unsaid: count(Basis::Unsaid),
        });
    }
    open
}
