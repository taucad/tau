//! The tests that a circuit needs, the name of what each reads, and how one runs.
//!
//! Nothing here decides: how a rule of wiring stands is in `protocol/wiring_rules.rs`, what comes out at rest is worked out in
//! `electronics/study.rs` and judged in `protocol/circuit_study.rs`, and what is kept of a run is in `protocol/circuit_tests.rs`.
//! This says which of their questions a circuit asks, as rows of the list.
//!
//! A test is handed the text of a circuit and works out its own name from it once more. A run that worked out more than its name
//! says has no result. The limits are beside the numbers and not in them, as those of a study are.

use super::list::{called, id, rule_of};
use super::{NeededLimit, NeededTest, TestAsks, TestNumber};
use crate::electronics::circuit::{Circuit, Kind, Stands};
use crate::electronics::study::{Asked, Check, Judged, Study, amount, assumed, found as told};
use crate::electronics::wiring::{meant, net_sets, says_both};
use crate::electronics::wiring_rules::{Names, RULES, sentence};
use crate::electronics::open::{Opened, opened};
use crate::electronics::{Found, Written, is_ours, meant_key, part_name, pin_name, rest_key, rule_stands, rules_key, sentences};
use crate::protocol::circuit_study::KELVIN;
use crate::protocol::circuit_tests::{kept_met, rules_met};
use crate::protocol::{LimitSide, StudyMet, TestCost};
use crate::study::Namer;

/// Raise it when a test of a circuit works something out in another way, so that no older result stands for it.
const CODE: &str = "circuit 2";

const READABLE: &str = "circuit";
const WIRED: &str = "wired";
const WIRING: &str = "wiring";
const BUDGET: &str = "budget";
const INPUT: &str = "input";
const SPARE: &str = "spare";
const OUTPUT: &str = "output";
const VOLTS: &str = "volts";
const LEVELS: &str = "levels";
const WARMTH: &str = "warmth";

/// Whether a test by this name is one of a circuit.
pub(super) fn is_of_circuit(id: &str) -> bool {
    [READABLE, WIRED, WIRING, BUDGET, INPUT, SPARE, OUTPUT, VOLTS, LEVELS, WARMTH].contains(&rule_of(id))
}

/// A test before it is put to the parts that are drawn.
struct Row {
    id: String,
    title: String,
    /// The paths of the parts that it is about. None for the whole.
    on: Vec<String>,
    limits: Vec<NeededLimit>,
    now: Option<Vec<u8>>,
    checks: Vec<Check>,
}

/// What a run found.
pub(super) struct Ran {
    pub met: StudyMet,
    pub words: String,
    pub numbers: Vec<TestNumber>,
    pub assumed: Vec<String>,
}

fn rows(opened: &Opened) -> Vec<Row> {
    match opened {
        Ok((written, found)) => rows_of(written, found),
        // It fails, so that a list without the tests of a circuit is never taken for one that passes.
        Err(why) => vec![Row {
            id: READABLE.to_owned(),
            title: "Its circuit can be tested".to_owned(),
            on: vec![],
            limits: vec![],
            now: Some(Namer::new(CODE).text(READABLE).text(why).done().to_vec()),
            checks: vec![],
        }],
    }
}

/// Which pins are to be read by which driven pin: as it is built, and as it is meant where that is said. So the row stays when the
/// wire between them is taken out.
fn levels(circuit: &Circuit, study: &Study) -> Vec<[u32; 2]> {
    use crate::electronics::circuit::{is_driven, is_reading};
    let mut all = study.levels();
    let sets = net_sets(circuit);
    let pins = || 0..circuit.pins.len() as u32;
    for from in pins().filter(|pin| is_driven(circuit, *pin)) {
        all.extend(pins().filter(|to| *to != from && sets[*to as usize] == sets[from as usize] && is_reading(circuit, *to)).map(|to| [from, to]));
    }
    all.sort_unstable();
    all.dedup();
    all
}

fn rows_of(written: &Written, found: &Found) -> Vec<Row> {
    let (model, root) = (&written.model, written.path.as_str());
    let circuit = &model.circuit;
    let is_assumed = assumed(written);
    let study = Study::new(circuit, found, Asked { is_assumed: &is_assumed, ..Asked::default() });
    let name = |rule: &str, key: &[u8]| Namer::new(CODE).text(rule).bytes(key).done().to_vec();
    let mut rows = Vec::new();
    if says_both(circuit) {
        let now = Some(name(WIRED, &meant_key(model, root, found).0));
        rows.push(Row { id: id(WIRED, Some(root)), title: "It is wired as meant".into(), on: vec![], limits: vec![], now, checks: vec![] });
    }
    let now = rules_key(model, root).map(|key| name(WIRING, &key.0));
    rows.push(Row { id: id(WIRING, Some(root)), title: "It keeps the rules of wiring".into(), on: vec![], limits: vec![], now, checks: vec![] });

    let path = |part: u32| model.part_paths[part as usize].clone();
    let says = |part: u32| called(part_name(model, root, part));
    // `is_said` is whether the circuit states every limit that the row is about. Without it nobody can say that they are kept.
    let mut at_rest = |rule: &str, of: &str, title: String, on: Vec<String>, checks: Vec<Check>, limits: Vec<NeededLimit>, is_said: bool| {
        let now = is_said.then(|| name(rule, &rest_key(model, root, found, &study.reads_of(&checks)).0));
        rows.push(Row { id: id(rule, Some(of)), title, on, limits, now, checks });
    };
    for (at, part) in (0..).zip(&circuit.parts) {
        let of = path(at);
        if let Some(source) = part.source.filter(|source| source.is_present) {
            let title = source.current_most.map_or_else(|| format!("{} gives no more than it may, which nobody says", says(at)), |most| format!("{} gives at most {}", says(at), amount(most, "A")));
            at_rest(BUDGET, &of, title, vec![of.clone()], vec![Check::Gives(at)], limits(CURRENT, [None, source.current_most]), source.current_most.is_some());
        }
        if let Some(regulator) = part.regulator {
            let needs = [Some(regulator.input_least), regulator.input_most];
            at_rest(INPUT, &of, format!("{} gets {}", says(at), between(needs, "V")), vec![of.clone()], vec![Check::Input(at)], limits(VOLTAGE, needs), true);
            if let Some(least) = regulator.dropout.filter(|_| regulator.way == crate::electronics::circuit::Way::Linear) {
                let title = format!("{} gets at least {} more than it gives", says(at), amount(least, "V"));
                at_rest(SPARE, &of, title, vec![of.clone()], vec![Check::Dropout(at)], limits(VOLTAGE, [Some(least), None]), true);
            }
            // One that nobody takes anything from has nothing to keep.
            if let Some(most) = regulator.current_most.filter(|_| study.gives_something(at)) {
                at_rest(OUTPUT, &of, format!("{} gives at most {}", says(at), amount(most, "A")), vec![of.clone()], vec![Check::Gives(at)], limits(CURRENT, [None, Some(most)]), true);
            } else if study.gives_something(at) && regulator.current_most.is_none() {
                at_rest(OUTPUT, &of, format!("{} gives no more than it may, which nobody says", says(at)), vec![of.clone()], vec![], vec![], false);
            }
        }
        if part.actuator.is_some() || matches!(part.kind, Kind::Servo | Kind::Motor) {
            let needs = [part.rating[0], part.rating[1]];
            let is_said = needs[0].is_some();
            let title = if is_said { format!("{} gets {}", says(at), between(needs, "V")) } else { format!("{} gets the volts that it needs, which nobody says", says(at)) };
            at_rest(VOLTS, &of, title, vec![of.clone()], vec![Check::Rated(at)], limits(VOLTAGE, needs), is_said);
        }
    }
    // A part that says both how warm a watt makes it and how warm it may get asks for this by itself.
    for (at, part) in (0..).zip(&circuit.parts) {
        let Some(most) = part.rating[5].filter(|_| part.thermal_resistance.is_some()).map(|kelvin| kelvin - KELVIN) else { continue };
        let of = path(at);
        at_rest(WARMTH, &of, format!("{} stays below {}", says(at), amount(most, "°C")), vec![of.clone()], vec![Check::Warmth(at)], limits(WARM, [None, Some(most)]), true);
    }
    for [from, to] in levels(circuit, &study) {
        let reader = &circuit.pins[to as usize];
        let is_said = reader.reads_high.is_some() && reader.reads_low.is_some();
        let pin = |pin: u32| format!("{} of {}", model.pin_names[pin as usize], says(circuit.pins[pin as usize].part));
        let mut asked = limits(HIGH, [reader.reads_high, None]);
        asked.extend(limits(LOW, [None, reader.reads_low]));
        let on = [from, to].map(|pin| path(circuit.pins[pin as usize].part));
        let of = format!("{}>{}", pin_name(model, root, from), pin_name(model, root, to));
        at_rest(LEVELS, &of, format!("{} can read {}", pin(to), pin(from)), on.to_vec(), vec![Check::High(from, to), Check::Low(from, to)], asked, is_said);
    }
    rows
}

const CURRENT: &str = "Current";
const VOLTAGE: &str = "Voltage";
const HIGH: &str = "High";
const LOW: &str = "Low";
const WARM: &str = "Temperature";

fn between(limits: [Option<f64>; 2], unit: &str) -> String {
    match limits {
        [Some(least), Some(most)] => format!("{} to {}", amount(least, ""), amount(most, unit)),
        [Some(least), None] => format!("at least {}", amount(least, unit)),
        [None, Some(most)] => format!("at most {}", amount(most, unit)),
        [None, None] => String::new(),
    }
}

/// The name of the number at one side of a range.
fn side_name(what: &str, side: LimitSide) -> String {
    match side {
        LimitSide::Above => format!("{what} at the least"),
        LimitSide::Below => format!("{what} at the most"),
    }
}

fn limits(what: &str, [least, most]: [Option<f64>; 2]) -> Vec<NeededLimit> {
    let one = |side, value: Option<f64>| value.map(|value| NeededLimit { what: side_name(what, side), side, value });
    [one(LimitSide::Above, least), one(LimitSide::Below, most)].into_iter().flatten().collect()
}

/// What is kept of one limit: its least and its most, each with between which two numbers it surely is.
fn numbers(one: &Judged) -> Vec<TestNumber> {
    let (what, unit, sides) = match one.check {
        Check::Gives(_) => (CURRENT, "A", [false, true]),
        Check::High(..) => (HIGH, "V", [true, false]),
        Check::Low(..) => (LOW, "V", [false, true]),
        Check::Power(_) => ("Power", "W", [false, true]),
        Check::Warmth(_) => (WARM, "°C", [false, true]),
        Check::Dropout(_) => (VOLTAGE, "V", [true, false]),
        _ => (VOLTAGE, "V", [true, true]),
    };
    let (Some(sure), Some(got)) = (one.sure, one.got) else { return vec![] };
    let all = [LimitSide::Above, LimitSide::Below].into_iter().zip(sure).zip(got).zip(sides).filter(|(_, is_asked)| *is_asked);
    all.map(|(((side, [least, most]), value), _)| TestNumber { name: side_name(what, side), value, unit: unit.to_owned(), least: Some(least), most: Some(most), limit: None }).collect()
}

/// The part that is drawn for one of a circuit: itself with all that is below it, or the nearest that it is in.
fn drawn<'a>(names: &[&'a str], root: &str, part: &str) -> Vec<&'a str> {
    let mut at = part;
    while at.len() > root.len() {
        let below: Vec<&str> = names.iter().copied().filter(|name| name.strip_prefix(at).is_some_and(|rest| rest.is_empty() || rest.starts_with('/'))).collect();
        if !below.is_empty() {
            return below;
        }
        at = at.rsplit_once('/').map_or("", |(above, _)| above);
    }
    vec![]
}

/// The tests of one circuit, on the parts of the drawing. A board of a script has none of these.
pub(super) fn needed(text: &str, names: &[&str]) -> Vec<NeededTest> {
    if !is_ours(text) {
        return vec![];
    }
    let opened = opened(text);
    let root = opened.as_ref().as_ref().map_or("", |(written, _)| written.path.as_str());
    let mut all = Vec::new();
    for row in &rows(&opened) {
        let test = NeededTest {
            id: row.id.clone(),
            title: row.title.clone(),
            part: None,
            asks: TestAsks::Rule,
            limits: row.limits.clone(),
            asked: None,
            now: row.now.clone(),
            cost: TestCost::Quick,
        };
        let mut on: Vec<&str> = row.on.iter().flat_map(|part| drawn(names, root, part)).collect();
        on.sort_unstable();
        on.dedup();
        if on.is_empty() {
            all.push(test);
        } else {
            all.extend(on.into_iter().map(|part| NeededTest { part: Some(part.to_owned()), ..test.clone() }));
        }
    }
    all
}

/// Runs one test on the circuits of the drawing. Without one that reads what the test was made for there is no result.
pub(super) fn run(id: &str, read: &[u8], circuits: &[String]) -> Result<Ran, &'static str> {
    const ANOTHER: &str = "the circuit is another one than the test was made for";
    let is_it = |row: &Row| row.id == id && row.now.as_deref() == Some(read);
    let mut all = circuits.iter().filter(|text| is_ours(text)).map(|text| opened(text));
    let (opened, row) = all.find_map(|one| Some((one.clone(), rows(&one).into_iter().find(is_it)?))).ok_or(ANOTHER)?;
    let (written, found) = match opened.as_ref() {
        Ok(circuit) => circuit,
        Err(why) => return Ok(Ran { met: StudyMet::No, words: why.clone(), numbers: vec![], assumed: vec![] }),
    };
    let (model, root) = (&written.model, written.path.as_str());
    let circuit = &model.circuit;
    let names = Names { pin: &|pin| pin_name(model, root, pin), part: &|part| part_name(model, root, part).to_owned() };
    match rule_of(id) {
        WIRED => {
            let unlike = sentences(model, root, &meant(circuit, &found.sets));
            let met = if unlike.is_empty() { StudyMet::Yes } else { StudyMet::No };
            let words = if unlike.is_empty() { "What is built is what is meant.".to_owned() } else { unlike.join(" ") };
            Ok(Ran { met, words, numbers: vec![], assumed: vec![] })
        }
        WIRING => Ok(rules(written, found, &names)),
        _ => {
            let is_assumed = assumed(written);
            let mut study = Study::new(circuit, found, Asked { is_assumed: &is_assumed, ..Asked::default() });
            let reads = study.reads_of(&row.checks);
            let all: Vec<Judged> = row.checks.iter().filter_map(|check| study.measure(*check)).collect();
            if !study.kept_to(&reads) {
                return Err("the test worked out more than its name says");
            }
            let met = kept_met(&all.iter().map(|one| (one.stands, one.sure.is_some())).collect::<Vec<_>>());
            let words = if all.is_empty() { "Nothing is joined to it, or the circuit does not say enough of it.".to_owned() } else { all.iter().map(|one| told(one, &names)).collect::<Vec<_>>().join(" ") };
            Ok(Ran { met, words, numbers: all.iter().flat_map(numbers).collect(), assumed: on_assumed(all.iter().map(|one| one.beside.assumed).max().unwrap_or(0)) })
        }
    }
}

/// How many of the numbers behind a result are assumed.
pub(crate) fn on_assumed(count: u32) -> Vec<String> {
    match count {
        0 => vec![],
        1 => vec!["1 number that this stands on is assumed: nobody measured it and no maker prints it.".to_owned()],
        _ => vec![format!("{count} numbers that this stands on are assumed: nobody measured them and no maker prints them.")],
    }
}

fn rules(written: &Written, found: &Found, names: &Names) -> Ran {
    let circuit = &written.model.circuit;
    let all = RULES.map(|one| (one, rule_stands(one, circuit, found)));
    let met = rules_met(&all.each_ref().map(|(_, (stands, _))| *stands));
    // Each rule that did not pass by its name, with its places.
    let mut open: Vec<String> = Vec::new();
    for (one, (stands, findings)) in all.iter().filter(|(_, (stands, _))| *stands != Stands::Passed) {
        let mut said: Vec<String> = findings.iter().map(|finding| sentence(circuit, finding, names)).collect();
        said.dedup();
        let sign = if *stands == Stands::Failed { "" } else { ", not known" };
        open.push(format!("{}{sign}: {}", one.id(), said.join(" ")));
    }
    let count = written.model.sources_of_numbers.iter().filter(|number| number.is_assumed && crate::electronics::is_of_rules(&number.name)).count();
    let words = if open.is_empty() { format!("All {} rules pass.", RULES.len()) } else { open.join(" ") };
    let assumed = if count == 0 { vec![] } else { vec![format!("{count} of the numbers that its parts state are assumed: nobody measured them and no maker prints them.")] };
    Ran { met, words, numbers: vec![], assumed }
}
