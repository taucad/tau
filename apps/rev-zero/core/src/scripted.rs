//! What the kernels that build TypeScript share: a script's numbers, its rules, and the sizes that its wishes lead to.
//!
//! Nothing here decides: what a wish leads to is in `facts` and `protocol::seek`, and what is built is up to the kernel.

use std::hash::{DefaultHasher, Hash as _, Hasher as _};
use std::sync::{Mutex, PoisonError};
use std::time::Instant;

use rev_zero_replicad::{self as replicad, Error, Program};

use crate::contact::{self, Together};
use crate::engine::EngineError;
use crate::facts::{self, Made, Sought};
use crate::inspect::{Depth, Measured, Place};
use crate::kernel::{Input, Stop};
use crate::kernel_news;
use crate::protocol::units::ModelUnit;
use crate::reads::Files as _;
use crate::source::{self, Parameter, ParameterChoice, ParameterControl, ParameterOverride};
use crate::terms;
use crate::values::{ModelFacts, RuleNow};

/// What came of the last models whose text asks for something to be measured, the newest first. The scene builds and the
/// panel asks, and each has a kernel of its own, so this belongs to neither.
static FOUND: Mutex<Vec<Found>> = Mutex::new(Vec::new());

/// How many are kept: a person goes back and forth between a few values.
const MOST_FOUND: usize = 16;

/// What was found on a finished model, for the text and the values it was built from.
struct Found {
    path: String,
    text: u64,
    values: Vec<ParameterOverride>,
    sought: Vec<Sought>,
    made: Made,
}

fn text_key(text: &str) -> u64 {
    let mut hasher = DefaultHasher::new();
    text.hash(&mut hasher);
    hasher.finish()
}

pub(crate) fn failed(error: Error) -> EngineError {
    match error {
        Error::Stopped => EngineError::Cancelled,
        Error::OutOfMemory => EngineError::Internal { reason: "there was not enough memory".to_owned() },
        Error::Unfinished(reason) => EngineError::Unfinished { reason },
        Error::Failed(reason) => EngineError::Geometry { reason },
        Error::Script { path, fault } => EngineError::Geometry { reason: format!("{path}: {}", fault.reason) },
    }
}

/// With the line it is about, where that is known.
pub(crate) fn placed(error: Error, input: &Input<'_>, read: &dyn Fn(&str) -> Option<String>) -> EngineError {
    placed_in(error, input.path, read)
}

/// The same for a model that starts in `entry`.
pub(crate) fn placed_in(error: Error, entry: &str, read: &dyn Fn(&str) -> Option<String>) -> EngineError {
    match error {
        Error::Script { path, fault: replicad::Fault { offset: Some(at), reason } } => {
            let line = source::line_of(&read(&path).unwrap_or_default(), at);
            if path == entry {
                EngineError::Source { line, reason }
            } else if crate::reads::surface(&path).is_some() {
                // A file that comes with the app. What it says is about the model and not about a line of its own.
                EngineError::Geometry { reason }
            } else {
                EngineError::Geometry { reason: format!("{path}, line {line}: {reason}") }
            }
        }
        error => failed(error),
    }
}

/// A value with the range, choices or description its comments give, written as OpenSCAD's
/// Customizer has them: `width: 40, // [10:5:80]`.
fn parameter(value: replicad::Value) -> Option<Parameter> {
    let replicad::Value { name, value, above, beside, group, said } = value;
    if said != terms::Said::default() {
        return measured(name, &value, above, group, said);
    }
    let written = format!("// {above}\n{name} = {value}; // {beside}\n");
    let mut found = source::parameters(&written).pop().filter(|found| found.name == name).or_else(|| source::plain(name, &value))?;
    if !group.is_empty() {
        found.group = group;
    }
    Some(found)
}

/// A value with the function round it that says what it is: `width: mm(100, [80, 160])`.
fn measured(name: String, value: &str, above: String, group: String, said: terms::Said) -> Option<Parameter> {
    let mut found = source::plain(name, value)?;
    let (unit, shown) = said.unit.and_then(facts::meant).unzip();
    found.unit = unit;
    found.shown_in = shown.filter(|shown| Some(*shown) != unit);
    found.summary = Some(above).filter(|above| !above.is_empty());
    found.group = group;
    if !said.choices.is_empty() {
        let options = said.choices.into_iter().map(|(literal, label)| ParameterChoice { literal, label }).collect();
        found.control = ParameterControl::Choice { options };
    } else if let Some((min, max)) = said.range.filter(|(min, max)| min.is_finite() && max.is_finite()) {
        let step = said.step.or((unit == Some(ModelUnit::Piece)).then_some(1.0));
        // An eighth of an inch is 3.175 mm, and not the number beside it that a computer finds.
        let whole = |value: f64| (value * 1e6).round() / 1e6;
        found.control = ParameterControl::Slider { min: whole(min), max: whole(max), step };
    }
    Some(found)
}

/// What a script says of itself that cannot be meant. The first that keeps it from running is the reason that it does not.
fn doubts(text: &str) -> Result<Vec<String>, EngineError> {
    let read = replicad::facts(text);
    if let Some(slip) = read.slips.iter().find(|slip| slip.stops) {
        return Err(EngineError::Source { line: source::line_of(text, slip.at), reason: slip.reason.clone() });
    }
    let of = every(text);
    let more = facts::slips(&read.facts, &of);
    let all = read.slips.into_iter().map(|slip| (slip.at, slip.reason)).chain(more);
    Ok(all.map(|(at, reason)| format!("Line {}: {reason}", source::line_of(text, at))).collect())
}

/// What a person can set.
pub(crate) fn parameters(text: &str) -> Vec<Parameter> {
    facts::offered(&said(text), every(text))
}

/// The values as the script takes them.
pub(crate) fn written(values: &[ParameterOverride]) -> String {
    let values = values.iter().filter_map(|it| Some(format!("{:?}:{}", it.name, source::json(&it.literal)?)));
    format!("{{{}}}", values.collect::<Vec<_>>().join(","))
}

/// Everything in `facts`. Most models have none, and this is asked with every step of a drag.
fn said(text: &str) -> Vec<terms::Fact> {
    if text.contains("facts") { replicad::facts(text).facts } else { Vec::new() }
}

/// Every size the script has, also those that give way for a wish.
fn every(text: &str) -> Vec<Parameter> {
    replicad::defaults(text).unwrap_or_default().into_iter().filter_map(parameter).collect()
}

/// How a kernel builds a script, and measures what came of it.
pub(crate) struct Maker<'a, M> {
    pub build: &'a dyn Fn(&Program, &str) -> Result<M, Error>,
    pub measure: &'a dyn Fn(&M) -> Result<Made, EngineError>,
}

/// Runs the model with the person's values and the sizes that its wishes lead to, and says what is wrong with them.
pub(crate) fn run<M>(input: &Input<'_>, stop: &Stop, maker: &Maker<'_, M>) -> Result<(M, Vec<String>), EngineError> {
    let read = |path: &str| Some(std::str::from_utf8(&input.files.read(path)?).ok()?.to_owned());
    let program = Program::load(input.path, &read).map_err(|error| placed(error, input, &read))?;
    let text = input.text()?;
    let mut warnings = doubts(&text)?;
    warnings.extend(not_plain(input));
    let build = |values: &[ParameterOverride]| (maker.build)(&program, &written(values));
    let facts = said(&text);
    if facts.is_empty() {
        return Ok((build(input.overrides).map_err(|error| placed(error, input, &read))?, warnings));
    }
    let model = wished(input, &text, &facts, stop, &build, maker.measure)?.map_err(|error| placed(error, input, &read))?;
    let part = found(input, &text, |found| facts::without_weight(&facts, &found.made)).flatten();
    warnings.extend(part.map(|part| facts::capital(&facts::no_material(&part))));
    let rules = self::facts(input)?.rules;
    warnings.extend(rules.into_iter().filter(|rule| !rule.holds).map(|rule| format!("A rule of the model's own does not hold: {}", rule.name)));
    Ok((model, warnings))
}

/// Lets go of what this model's wishes led to, so that it is looked for as if for the first time.
pub(crate) fn forget(path: &str, text: &str) {
    let text = text_key(text);
    FOUND.lock().unwrap_or_else(PoisonError::into_inner).retain(|it| !(it.path == path && it.text == text));
}

/// Runs the model once, with the sizes that its wishes led to when it was built last.
pub(crate) fn settled<T>(input: &Input<'_>, build: impl FnOnce(&Program, &str) -> Result<T, Error>) -> Result<T, EngineError> {
    let read = |path: &str| Some(std::str::from_utf8(&input.files.read(path)?).ok()?.to_owned());
    let program = Program::load(input.path, &read).map_err(|error| placed(error, input, &read))?;
    let text = input.text()?;
    let (values, ..) = in_force(input, &text, &said(&text), &every(&text));
    build(&program, &written(&values)).map_err(|error| placed(error, input, &read))
}

/// The values that the model at `about` was built from last, as JSON, and which of those set by hand it cannot take.
pub(crate) fn values_of(input: &Input<'_>, about: &str) -> Result<(String, Vec<String>), EngineError> {
    let model = Input { path: about, ..*input };
    let text = model.text()?;
    let (values, ..) = in_force(&model, &text, &said(&text), &every(&text));
    Ok((written(&values), not_plain(input)))
}

fn not_plain(input: &Input<'_>) -> Vec<String> {
    let odd = input.overrides.iter().filter(|entry| source::json(&entry.literal).is_none());
    odd.map(|entry| format!("{} has a value that is not a plain literal", entry.name)).collect()
}

/// Sizes, bodies and faults, by the shapes that are kept from the last build.
pub(crate) fn quick(input: &Input<'_>, depth: Depth<'_>, stop: &Stop) -> Result<Measured, EngineError> {
    let plan = input.planner.plan_within(input.path, input.overrides, input.files, stop)?;
    let name = |name: Option<&str>| {
        let title = name.map_or(plan.title.as_str(), |name| name.trim_start_matches("/Model/"));
        // A script makes a shape over many lines, so there is no one line to point at.
        Place { name: if title.is_empty() { "Part" } else { title }.to_owned(), line: 1, span: None }
    };
    contact::measured(&plan, &input.planner.contacts, Together::Joined, depth, name, stop)
}

/// Whether what its wishes lead to is only known once it was built.
pub(crate) fn has_measure(input: &Input<'_>) -> Result<bool, EngineError> {
    Ok(facts::has_measure(&said(&input.text()?)))
}

pub(crate) fn facts(input: &Input<'_>) -> Result<ModelFacts, EngineError> {
    let text = input.text()?;
    let facts = said(&text);
    if facts.is_empty() {
        return Ok(ModelFacts::default());
    }
    let sizes = every(&text);
    let (values, sought, made) = in_force(input, &text, &facts, &sizes);
    let known = made.map_or_else(|| facts.clone(), |made| facts::measured(&facts, &made));
    Ok(facts::told(facts::now(&known, &sizes, &values), &sought, &sizes))
}

/// The rules that the text alone answers.
pub(crate) fn rules(input: &Input<'_>) -> Result<Vec<RuleNow>, EngineError> {
    let text = input.text()?;
    let (facts, sizes) = (said(&text), every(&text));
    Ok(facts::now(&facts, &sizes, &facts::solved(&facts, &sizes, input.overrides).0).rules)
}

pub(crate) fn controls(input: &Input<'_>) -> Result<Vec<Parameter>, EngineError> {
    let text = input.text()?;
    let values = replicad::defaults(&text)
        .ok_or_else(|| EngineError::Geometry { reason: "The script cannot be read".to_owned() })?;
    Ok(facts::offered(&said(&text), values.into_iter().filter_map(parameter).collect()))
}

/// The values with the sizes that gave way for a wish, what came of the wishes, and what was measured last.
fn in_force(input: &Input<'_>, text: &str, facts: &[terms::Fact], sizes: &[Parameter]) -> (Vec<ParameterOverride>, Vec<Sought>, Option<Made>) {
    let (mut values, mut sought) = facts::solved(facts, sizes, input.overrides);
    let Some((built, made)) = found(input, text, |found| (found.sought.clone(), found.made.clone())) else { return (values, sought, None) };
    // Those that the text alone answers are newer than what was built.
    let built: Vec<Sought> = built.into_iter().filter(|one| sought.iter().all(|it| it.free != one.free)).collect();
    for one in built {
        facts::set(&mut values, &one);
        sought.push(one);
    }
    (values, sought, Some(made))
}

/// The model with the sizes that its wishes lead to. What was measured is kept for [`facts`].
fn wished<M>(
    input: &Input<'_>,
    text: &str,
    facts: &[terms::Fact],
    stop: &Stop,
    run: &dyn Fn(&[ParameterOverride]) -> Result<M, Error>,
    measure: &dyn Fn(&M) -> Result<Made, EngineError>,
) -> Result<Result<M, Error>, EngineError> {
    let sizes = every(text);
    if !facts::has_measure(facts) {
        return Ok(run(&facts::solved(facts, &sizes, input.overrides).0));
    }
    let before = found(input, text, |found| found.sought.clone()).unwrap_or_default();
    let (began, mut tries) = (Instant::now(), 0);
    let mut last = None;
    let mut build = |values: &[ParameterOverride]| {
        stop.check()?;
        tries += 1;
        match run(values) {
            Ok(model) => {
                let made = measure(&model)?;
                last = Some((values.to_vec(), model, made.clone()));
                Ok(Some(made))
            }
            Err(error @ (Error::Stopped | Error::OutOfMemory | Error::Unfinished(_))) => Err(failed(error)),
            Err(_) => Ok(None),
        }
    };
    let (values, sought) = facts::built(facts, &sizes, input.overrides, &before, &mut build)?;
    kernel_news::took("Search for a target", began.elapsed());
    kernel_news::count("Search for a target, builds and not ms", f64::from(tries));
    let (model, made) = match last.filter(|(with, ..)| *with == values) {
        Some((_, model, made)) => (model, made),
        None => match run(&values) {
            Ok(model) => {
                let made = measure(&model)?;
                (model, made)
            }
            Err(error) => return Ok(Err(error)),
        },
    };
    let mut found = FOUND.lock().unwrap_or_else(PoisonError::into_inner);
    let new = Found { path: input.path.to_owned(), text: text_key(text), values: input.overrides.to_vec(), sought, made };
    found.retain(|it| !(it.path == new.path && it.text == new.text && it.values == new.values));
    found.insert(0, new);
    found.truncate(MOST_FOUND);
    Ok(Ok(model))
}

/// What was found for these values, or else for the last ones of the same script.
fn found<T>(input: &Input<'_>, text: &str, take: impl Fn(&Found) -> T) -> Option<T> {
    let (found, text) = (FOUND.lock().unwrap_or_else(PoisonError::into_inner), text_key(text));
    let of = || found.iter().filter(|it| it.path == input.path && it.text == text);
    of().find(|it| it.values == input.overrides).or_else(|| of().next()).map(take)
}
