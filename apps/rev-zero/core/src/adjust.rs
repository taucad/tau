//! Reading a request that only asks for other parameter values, without a language model.
//!
//! The work is split so that nothing has to be guessed twice. A small decision model on the device says
//! *which* parameter a few words mean and *which way* it goes; it never writes a value. The numbers come
//! from the words themselves, read here, and [`fit`] decides whether the value may be used. Anything that
//! is not plain is `None`, and the request goes to the assistant as before.

use crate::protocol::{
    Course, Span, fit, is_sure, typed,
    units::{Quantity, TICKS, ModelUnit, converted},
};
use crate::source::{Parameter, ParameterControl, ParameterOverride};
use crate::values::value_words;

/// More than this is a design, not an adjustment.
const MOST_WORDS: usize = 40;
const MOST_CLAUSES: usize = 4;
/// Scoring grows with every option.
const MOST_TARGETS: usize = 64;
/// Values are whole ticks.
const UNIT: f64 = TICKS as f64;

/// One thing a request can mean: a parameter, one number of it, or one of its choices.
#[derive(uniffi::Record, Clone, Debug, PartialEq)]
pub struct AdjustTarget {
    pub parameter: String,
    /// What people would call it.
    pub title: String,
    /// What the decision model reads.
    pub meaning: String,
    /// Which way it can go, for the second question. Empty when the first says it all.
    pub ways: Vec<String>,
    /// Which number of a list it is.
    place: Option<u32>,
    /// The value it stands for, when it is a choice.
    choice: Option<String>,
}

/// A few words that ask for one thing.
#[derive(uniffi::Record, Clone, Debug, PartialEq)]
pub struct AdjustClause {
    /// What the decision model reads.
    pub text: String,
    words: String,
}

/// A request that may be an adjustment, ready to be put to the decision model.
#[derive(uniffi::Record, Clone, Debug, PartialEq)]
pub struct AdjustRequest {
    pub clauses: Vec<AdjustClause>,
    pub targets: Vec<AdjustTarget>,
}

/// What the decision model said about one clause. Likelihoods are in thousandths.
#[derive(uniffi::Record, Clone, Debug, PartialEq)]
pub struct AdjustAnswer {
    /// The place in `targets`.
    pub target: u32,
    pub likelihood: u32,
    /// The place in the target's `ways`, if it has any.
    pub way: u32,
    pub way_likelihood: u32,
}

/// One value to change.
#[derive(uniffi::Record, Clone, Debug, PartialEq)]
pub struct Adjustment {
    pub parameter: String,
    pub title: String,
    pub literal: String,
    /// Before and after, in words for a person.
    pub before: String,
    pub after: String,
}

// The decision model was trained with these words. Changing one changes how well it answers.
const NUMBER_WAYS: [&str; 4] =
    ["It goes up: more, bigger, longer.", "It goes down: less, smaller, shorter.", "It becomes exactly the number that is said.", "It is not said here."];
const SWITCH_WAYS: [&str; 3] = ["It is switched on, or added.", "It is switched off, or taken away.", "It is not said here."];

/// What the first question asks.
#[uniffi::export]
pub fn adjust_question() -> String {
    "Which of these should change?".into()
}

/// The last option of the first question.
#[uniffi::export]
pub fn adjust_nothing() -> String {
    "None of these: something else, a new shape, or a question.".into()
}

/// What the second question asks.
#[uniffi::export]
pub fn adjust_way_question(target: AdjustTarget) -> String {
    format!("What should happen to {}?", target.title)
}

/// Prepare a request, or `None` when it cannot be only an adjustment.
///
/// `context` says what is selected or was changed last, in a sentence, so that “a bit more” means something.
#[uniffi::export]
pub fn adjust_request(words: String, context: String, parameters: Vec<Parameter>) -> Option<AdjustRequest> {
    let words = words.split_whitespace().collect::<Vec<_>>();
    if words.is_empty() || words.len() > MOST_WORDS {
        return None;
    }
    let words = words.join(" ");
    let targets: Vec<_> = parameters.iter().flat_map(targets).collect();
    if targets.is_empty() || targets.len() > MOST_TARGETS {
        return None;
    }
    let parts = clauses(&words);
    if parts.is_empty() || parts.len() > MOST_CLAUSES {
        return None;
    }
    let alone = parts.len() == 1;
    let context = if context.is_empty() { context } else { format!("{context} ") };
    let clauses = parts
        .into_iter()
        .map(|part| AdjustClause {
            text: if alone { format!("{context}The person says: {part}") } else { format!("{context}The person says: {words} This is about: {part}") },
            words: part,
        })
        .collect();
    Some(AdjustRequest { clauses, targets })
}

/// Turn the answers into values, all of them or none. `overrides` are the values in force.
#[uniffi::export]
pub fn adjust_settle(
    request: AdjustRequest,
    answers: Vec<AdjustAnswer>,
    parameters: Vec<Parameter>,
    overrides: Vec<ParameterOverride>,
) -> Option<Vec<Adjustment>> {
    if answers.len() != request.clauses.len() {
        return None;
    }
    let mut said = Vec::with_capacity(answers.len());
    for (clause, answer) in request.clauses.iter().zip(&answers) {
        let target = request.targets.get(answer.target as usize)?;
        // A choice says it all by itself.
        let way_likelihood = if target.ways.is_empty() { 1_000 } else { answer.way_likelihood };
        if !is_sure(answer.likelihood, way_likelihood) {
            return None;
        }
        said.push((target, answer.way as usize, clause.words.as_str()));
    }
    let mut found: Vec<Adjustment> = Vec::new();
    for (index, (target, way, words)) in said.iter().enumerate() {
        let parameter = parameters.iter().find(|p| p.name == target.parameter)?;
        let now = overrides.iter().find(|o| o.name == parameter.name).map_or(&parameter.literal, |o| &o.literal);
        // “The walls and the floor thicker”: what one of them leaves out, its neighbour says.
        let unsaid = target.ways.len().checked_sub(1);
        let (way, words) = if !target.ways.is_empty() && Some(*way) == unsaid {
            let (_, way, words) = said[index + 1..]
                .iter()
                .chain(said[..index].iter().rev())
                .find(|(other, way, _)| other.ways == target.ways && Some(*way) != unsaid)?;
            (*way, *words)
        } else {
            (*way, *words)
        };
        let literal = value(target, parameter, now, way, words)?;
        // Two things said about one value contradict each other, or belong to one list and need more care.
        if found.iter().any(|a| a.parameter == parameter.name) {
            return None;
        }
        let show = |literal: &str| shown(literal, target, parameter);
        found.push(Adjustment {
            parameter: parameter.name.clone(),
            title: target.title.clone(),
            before: show(now),
            after: show(&literal),
            literal,
        });
    }
    (!found.is_empty()).then_some(found)
}

// ---------------------------------------------------------------- targets ----

/// `Core.wall_thickness` reads “wall thickness”, as it does on the screen.
pub(crate) fn plain_name(identifier: &str) -> String {
    let last = identifier.rsplit('.').next().unwrap_or(identifier);
    let mut words = String::new();
    let mut before = ' ';
    for c in last.trim_start_matches(['$', '_']).chars() {
        if c == '_' {
            words.push(' ');
        } else {
            if c.is_uppercase() && before.is_lowercase() {
                words.push(' ');
            }
            words.extend(c.to_lowercase());
        }
        before = c;
    }
    words
}

pub(crate) fn targets(parameter: &Parameter) -> Vec<AdjustTarget> {
    let mut title = plain_name(&parameter.name);
    // `has_handle` switches the handle.
    if parameter.control == ParameterControl::Toggle
        && let Some((first, rest)) = title.split_once(' ')
        && matches!(first, "has" | "have" | "with" | "show" | "include" | "add" | "enable" | "use" | "is")
    {
        title = rest.to_owned();
    }
    // In an assembly the same value exists for several parts, and the name says of which.
    let owner = match parameter.name.rsplit_once('.') {
        Some((part, _)) => plain_name(part.rsplit('/').next().unwrap_or(part)),
        None if matches!(parameter.group.to_lowercase().as_str(), "" | "parameters" | "general") => String::new(),
        None => parameter.group.to_lowercase(),
    };
    let start = if owner.is_empty() { title.clone() } else { format!("{owner}: {title}") };
    let summary: String = parameter.summary.as_deref().unwrap_or_default().trim_end_matches('.').chars().take(90).collect();
    let meaning = |detail: &str| {
        let mut text = start.clone();
        for more in [detail, &summary] {
            if !more.is_empty() {
                text.push_str(". ");
                text.push_str(more);
            }
        }
        text.push('.');
        text
    };
    let target = |title: String, detail: &str, ways: &[&str], place, choice| AdjustTarget {
        parameter: parameter.name.clone(),
        title,
        meaning: meaning(detail),
        ways: ways.iter().map(ToString::to_string).collect(),
        place,
        choice,
    };
    match &parameter.control {
        ParameterControl::Number | ParameterControl::Slider { .. } => vec![target(title.clone(), "", &NUMBER_WAYS, None, None)],
        ParameterControl::Toggle => vec![target(title.clone(), "On or off", &SWITCH_WAYS, None, None)],
        ParameterControl::Text { .. } => vec![target(title.clone(), "The words on it", &[], None, None)],
        ParameterControl::Choice { options } => options
            .iter()
            .map(|option| target(title.clone(), &option.label, &[], None, Some(option.literal.clone())))
            .collect(),
        ParameterControl::Vector { length } if *length <= 3 => ["width", "depth", "height"]
            .iter()
            .zip(0..*length)
            .map(|(side, place)| target(format!("{title} {side}"), side, &NUMBER_WAYS, Some(place), None))
            .collect(),
        ParameterControl::Vector { .. } => Vec::new(),
    }
}

// ----------------------------------------------------------------- values ----

fn list(literal: &str) -> Option<Vec<f64>> {
    literal.trim().strip_prefix('[')?.strip_suffix(']')?.split(',').map(|item| item.trim().parse().ok()).collect()
}

fn shown(literal: &str, target: &AdjustTarget, parameter: &Parameter) -> String {
    if let ParameterControl::Choice { options } = &parameter.control
        && let Some(option) = options.iter().find(|o| o.literal == literal)
    {
        return option.label.clone();
    }
    let with_unit = |number: &str| match (parameter.unit, parameter.shown_in, number.parse()) {
        (unit, Some(liked), Ok(value)) => value_words(value, unit, Some(liked), 0.0, None, ".".into()).text,
        (Some(unit), ..) => unit.beside(number),
        _ => number.to_owned(),
    };
    match (literal, target.place) {
        ("true", _) => "on".into(),
        ("false", _) => "off".into(),
        (_, Some(place)) => list(literal).and_then(|v| v.get(place as usize).map(|n| with_unit(&n.to_string()))).unwrap_or_default(),
        _ if literal.parse::<f64>().is_ok() => with_unit(literal),
        _ => literal.trim_matches('"').replace("\\\"", "\"").replace("\\\\", "\\"),
    }
}

/// What a parameter is now, in words for a person.
pub(crate) fn current_value(parameter: &Parameter, overrides: &[ParameterOverride]) -> String {
    let now = overrides.iter().find(|o| o.name == parameter.name).map_or(&parameter.literal, |o| &o.literal);
    // A list is shown whole.
    targets(parameter).first().filter(|t| t.place.is_none()).map_or_else(|| now.clone(), |target| shown(now, target, parameter))
}

fn value(target: &AdjustTarget, parameter: &Parameter, now: &str, way: usize, words: &str) -> Option<String> {
    let literal = match (&target.choice, &parameter.control) {
        (Some(choice), ParameterControl::Choice { options }) => {
            // A number in the words has to be the choice's own.
            let label = &options.iter().find(|o| o.literal == *choice)?.label;
            let known = numbers_as_written(label);
            if !numbers_as_written(words).iter().all(|n| known.contains(n)) {
                return None;
            }
            choice.clone()
        }
        (_, ParameterControl::Toggle) => {
            if words.contains(|c: char| c.is_ascii_digit()) {
                return None;
            }
            (way == 0).to_string()
        }
        (_, ParameterControl::Text { max_length }) => {
            let text = quoted(words)?;
            if max_length.is_some_and(|most| text.chars().count() > most as usize) {
                return None;
            }
            format!("\"{}\"", text.replace('\\', "\\\\").replace('"', "\\\""))
        }
        _ => {
            let course = [Course::Up, Course::Down, Course::To].into_iter().nth(way)?;
            match target.place {
                None => number(now.trim().parse().ok()?, course, words, parameter, &parameter.literal)?.to_string(),
                Some(place) => {
                    let place = place as usize;
                    let (mut values, written) = (list(now)?, list(&parameter.literal)?);
                    let slot = values.get_mut(place)?;
                    *slot = number(*slot, course, words, parameter, &written.get(place)?.to_string())?;
                    format!("[{}]", values.iter().map(f64::to_string).collect::<Vec<_>>().join(", "))
                }
            }
        }
    };
    (literal != now).then_some(literal)
}

/// A new number, or `None` when the words do not say one that fits.
fn number(now: f64, course: Course, words: &str, parameter: &Parameter, written: &str) -> Option<f64> {
    // A name is a guess, and only made where the model does not say.
    let counts = parameter.unit.map_or_else(|| counts_things(&parameter.name), |unit| unit == ModelUnit::Piece);
    let is_none = |word: &str| matches!(word.to_lowercase().as_str(), "no" | "none" | "without");
    let (amount, course) = match amount(words, now, parameter.unit, bare(parameter))? {
        // “No holes” is a number.
        Amount::Unsaid(_) if counts && course != Course::Up && words.split(' ').any(is_none) => (Amount::Number(0.0), Course::To),
        amount => (amount, course),
    };
    let far = written.parse::<f64>().ok()?.abs().max(now.abs());
    let span = match parameter.control {
        ParameterControl::Slider { min, max, step } => {
            Span { least: units(min)?, most: units(max)?, step: units(step.unwrap_or(if counts { 1.0 } else { 0.0 }))? }
        }
        // Without a range of its own, a size stays a size and does not become ten times another.
        _ => Span {
            least: units(if now < 0.0 { -far * 10.0 } else if now == 0.0 { 0.0 } else if counts { 1.0 } else { far / 100.0 })?,
            most: units(if now < 0.0 { 0.0 } else if now == 0.0 { 100.0 } else { far * 10.0 })?,
            step: units(if counts { 1.0 } else { step_near(now) })?,
        },
    };
    // “Shorten it to 150” names the end, and “by 5” never does.
    let course = match (amount, before_number(words).as_deref()) {
        (Amount::Number(_) | Amount::Share(_), Some("to")) => Course::To,
        (Amount::Number(_) | Amount::Share(_), Some("by")) if course == Course::To => return None,
        _ => course,
    };
    let from = units(now)?;
    let (wanted, exact) = match (amount, course) {
        // “Twice as thick” and “half the height” are the same whichever way the model thinks they go.
        (Amount::Times(times), _) => (now * times, true),
        (Amount::Share(share), Course::Up) => (now + now.abs() * share, true),
        (Amount::Share(share), Course::Down) => (now - now.abs() * share, true),
        // “Set the roughness to 40 %” is no share of what it was.
        (Amount::Share(share), Course::To) if parameter.unit.is_some_and(|unit| unit.quantity() == Quantity::Ratio) => (share, true),
        (Amount::Share(share), Course::To) => (now * share, true),
        (Amount::Number(by), Course::Up) => (now + by, true),
        (Amount::Number(by), Course::Down) => (now - by, true),
        (Amount::Number(to), Course::To) => (to, true),
        (Amount::Unsaid(share), Course::Up) => (now + now.abs() * share, false),
        (Amount::Unsaid(share), Course::Down) => (now - now.abs() * share, false),
        (Amount::Unsaid(_), Course::To) => return None,
    };
    let wanted = units(wanted)?;
    if exact && counts && wanted % units(1.0)? != 0 {
        return None;
    }
    fit(from, wanted, course_of(from, wanted, course, amount), exact, span).map(|value| value as f64 / UNIT)
}

/// A factor says its own direction.
fn course_of(from: i64, wanted: i64, course: Course, amount: Amount) -> Course {
    match amount {
        Amount::Times(_) if wanted > from => Course::Up,
        Amount::Times(_) => Course::Down,
        _ => course,
    }
}

fn units(value: f64) -> Option<i64> {
    // Beyond this a ten-thousandth is no longer exact.
    (value.is_finite() && value.abs() < 1e9).then(|| (value * UNIT).round() as i64)
}

/// A round step of a few percent: 0.1 for 3, 1 for 40, 10 for 300.
fn step_near(value: f64) -> f64 {
    if value == 0.0 { 1.0 } else { 10f64.powi(value.abs().log10().floor() as i32 - 1).max(0.01) }
}

/// `hole_count` and `teeth` are whole numbers. `wall_thickness` is not.
fn counts_things(name: &str) -> bool {
    let name = plain_name(name);
    let words: Vec<&str> = name.split(' ').collect();
    if words.iter().any(|w| matches!(*w, "count" | "number" | "num" | "quantity" | "amount" | "n")) {
        return true;
    }
    let is_size = |w: &&str| {
        ["ness", "dius", "ss", "axis", "gap", "size", "width", "height", "depth", "length", "diameter", "angle"].iter().any(|end| w.ends_with(end))
    };
    match words.last() {
        Some(last) if words.iter().any(is_size) || *last == "degrees" => false,
        Some(last) => last.ends_with('s') || *last == "teeth" || *last == "feet",
        None => false,
    }
}

// ------------------------------------------------------------------ words ----

#[derive(Clone, Copy, Debug, PartialEq)]
enum Amount {
    Number(f64),
    /// 0.2 for 20 %.
    Share(f64),
    Times(f64),
    /// No number: a usual share, larger for “much” and smaller for “a bit”.
    Unsaid(f64),
}

/// The words between quotation marks, or after the last word that announces them.
pub(crate) fn quoted(words: &str) -> Option<String> {
    let marks: Vec<_> = words.char_indices().filter(|(_, c)| matches!(c, '"' | '“' | '”' | '„')).collect();
    let text = if let [(start, open), (end, _)] = marks[..] {
        words.get(start + open.len_utf8()..end)?
    } else {
        let lower = words.to_lowercase();
        // Lower case can be longer in some scripts, and then the places differ.
        if lower.len() != words.len() || !marks.is_empty() {
            return None;
        }
        let announced = [" to say ", " to read ", " to ", " say ", " says ", " read ", " reads ", " write ", " with "];
        let after = announced.iter().find_map(|word| lower.find(word).map(|at| at + word.len())).or_else(|| lower.starts_with("write ").then_some(6))?;
        let rest = words.get(after..)?;
        rest.strip_suffix(" instead").or_else(|| rest.strip_suffix(" on it")).or_else(|| rest.strip_suffix(" please")).unwrap_or(rest)
    };
    let text = text.trim().trim_end_matches('.');
    (!text.is_empty()).then(|| text.to_owned())
}

/// Split at commas and at “and”, but not inside a number or quotation marks.
fn clauses(words: &str) -> Vec<String> {
    let mut parts = vec![String::new()];
    let mut is_quoted = false;
    let mut rest = words;
    while let Some(c) = rest.chars().next() {
        let after = &rest[c.len_utf8()..];
        match c {
            '"' => is_quoted = !is_quoted,
            '“' | '„' => is_quoted = true,
            '”' => is_quoted = false,
            _ => {}
        }
        if !is_quoted {
            // “2,5” and “2.5” are numbers; “3, 4” is a list.
            let ends = matches!(c, ',' | '.' | ';' | '!' | '?') && after.chars().next().is_none_or(char::is_whitespace);
            let joint = [" and ", " but ", " then ", " also ", " & ", " plus "].iter().find(|w| starts_with(rest, w));
            if ends || joint.is_some() {
                // A question sounds like a wish without its mark.
                if c == '?'
                    && let Some(part) = parts.last_mut()
                {
                    part.push(c);
                }
                rest = joint.map_or(after, |w| &rest[w.len() - 1..]);
                parts.push(String::new());
                continue;
            }
        }
        if let Some(part) = parts.last_mut() {
            part.push(c);
        }
        rest = after;
    }
    parts.iter().map(|part| polite(part)).filter(|part| !part.is_empty()).collect()
}

fn starts_with(text: &str, start: &str) -> bool {
    text.as_bytes().get(..start.len()).is_some_and(|head| head.eq_ignore_ascii_case(start.as_bytes()))
}

/// What carries no meaning at either end goes.
fn polite(part: &str) -> String {
    const EMPTY: [&str; 18] =
        ["no", "please", "thanks", "thank", "you", "hey", "hi", "ok", "okay", "and", "then", "also", "um", "uh", "so", "well", "yes", "just"];
    let words: Vec<&str> = part.split_whitespace().collect();
    if words.iter().all(|w| EMPTY.contains(&w.to_lowercase().as_str())) {
        return String::new();
    }
    let ends = ["and", "then", "also", "so", "um", "uh"];
    let start = words.iter().position(|w| !ends.contains(&w.to_lowercase().as_str())).unwrap_or(0);
    words[start..].join(" ")
}

/// Every run of digits, as it stands.
fn numbers_as_written(text: &str) -> Vec<&str> {
    text.split(|c: char| !c.is_ascii_digit() && c != '.').map(|n| n.trim_matches('.')).filter(|n| !n.is_empty()).collect()
}

fn spoken(word: &str) -> Option<f64> {
    const WORDS: [&str; 21] = [
        "zero", "one", "two", "three", "four", "five", "six", "seven", "eight", "nine", "ten", "eleven", "twelve", "thirteen", "fourteen",
        "fifteen", "sixteen", "seventeen", "eighteen", "nineteen", "twenty",
    ];
    let tens = ["thirty", "forty", "fifty", "sixty", "seventy", "eighty", "ninety", "hundred"];
    WORDS.iter().position(|w| *w == word).or_else(|| tens.iter().position(|w| *w == word).map(|n| (n + 3) * 10)).map(|n| n as f64)
}

/// What a word after a number says of it.
enum Measure {
    /// How many of the parameter's unit it is.
    Unit(f64),
    Percent,
    Times,
    /// It measures something else than the parameter does.
    Foreign,
    None,
}

fn measure(word: &str, model: Option<ModelUnit>) -> Measure {
    match (word, typed::unit(word)) {
        ("x" | "times" | "×", _) => Measure::Times,
        ("per cent", _) | (_, Some(ModelUnit::Percent)) => Measure::Percent,
        ("n" | "newton" | "newtons" | "cl" | "mil" | "mils" | "minutes" | "hours" | "years" | "people", _) => Measure::Foreign,
        (_, None) => Measure::None,
        // Without a word of the model, lengths are in millimetres and angles in degrees, as they always were.
        (_, Some(said)) => {
            let model = model.or(match said.quantity() {
                Quantity::Length => Some(ModelUnit::Millimetre),
                Quantity::Angle => Some(ModelUnit::Degree),
                _ => None,
            });
            match model.and_then(|model| converted(1_000, 1, said, model)) {
                Some(ticks) => Measure::Unit(ticks as f64 / 1_000.0 / UNIT),
                None => Measure::Foreign,
            }
        }
    }
}

/// `1/4` as 0.25, `3 1/2` as 3.5, and “a quarter inch” or “a quarter of an inch” as 0.25 inch. A date or a slash
/// between words stays as it is, and is refused.
fn unfolded(words: &str) -> String {
    let mut found: Vec<String> = Vec::new();
    let all: Vec<&str> = words.split_whitespace().collect();
    let mut at = 0;
    while let Some(word) = all.get(at) {
        at += 1;
        let digits = word.len() - word.trim_start_matches(|c: char| c.is_ascii_digit() || c == '/').len();
        let (number, rest) = word.split_at(digits);
        let ends = matches!(rest, "" | "." | "," | "\"" | "″") || rest.starts_with(|c: char| c.is_alphabetic());
        if let Some(reading) = Some(number.bytes().fold(typed::START, typed::read)).filter(|r| r.phase == typed::Phase::Under && ends) {
            let whole = found.pop_if(|before| before.bytes().all(|b| b.is_ascii_digit())).and_then(|n| n.parse::<f64>().ok()).unwrap_or(0.0);
            found.push(format!("{}{rest}", whole + reading.n as f64 / reading.d as f64));
        } else if word.eq_ignore_ascii_case("quarter") {
            let of = usize::from(all.get(at) == Some(&"of")) + usize::from(all.get(at + 1).is_some_and(|w| matches!(*w, "a" | "an")));
            if all.get(at + of).is_some_and(|w| typed::unit(w.trim_end_matches(['.', ','])).is_some()) {
                found.pop_if(|before| before.eq_ignore_ascii_case("a"));
                found.push("0.25".into());
                at += of;
            } else {
                found.push((*word).to_owned());
            }
        } else {
            found.push((*word).to_owned());
        }
    }
    found.join(" ")
}

/// The word before the last number in figures.
fn before_number(words: &str) -> Option<String> {
    let words: Vec<&str> = words.split(' ').collect();
    let at = words.iter().rposition(|word| word.starts_with(|c: char| c.is_ascii_digit()))?;
    Some(words.get(at.checked_sub(1)?)?.to_lowercase())
}

/// How many of the model's a bare number means: the person says it in the unit that they see.
fn bare(parameter: &Parameter) -> f64 {
    let there = parameter.shown_in.zip(parameter.unit).and_then(|(liked, model)| converted(1_000, 1, liked, model));
    there.map_or(1.0, |ticks| ticks as f64 / 1_000.0 / UNIT)
}

/// How much the words ask for. `None` when they hold a number that cannot be placed, or more than one.
fn amount(words: &str, now: f64, model: Option<ModelUnit>, bare: f64) -> Option<Amount> {
    let words = &unfolded(words);
    // “6mm” is two words, “M3” is one that cannot be read.
    let mut tokens: Vec<String> = Vec::new();
    for word in words.to_lowercase().split(|c: char| c.is_whitespace() || matches!(c, '-' | '/' | '(' | ')')) {
        let word = word.trim_end_matches(['.', ',', '!', '?', ':']);
        let digits = word.find(|c: char| !c.is_ascii_digit() && c != '.' && c != ',').unwrap_or(word.len());
        for part in [&word[..digits], &word[digits..]] {
            if !part.is_empty() {
                tokens.push(part.to_owned());
            }
        }
    }
    // “-5” and “1/2” lost their sign above.
    if words.contains('/') || words.split_whitespace().any(|w| w.len() > 1 && w.starts_with('-')) {
        return None;
    }
    let has = |word: &str| tokens.iter().any(|t| t == word);
    if ["thousand", "million", "dozen", "hundreds"].iter().any(|w| has(w)) {
        return None;
    }
    let mut numbers: Vec<(usize, f64)> = Vec::new();
    for (at, token) in tokens.iter().enumerate() {
        let next = tokens.get(at + 1).map_or("", String::as_str);
        if token.starts_with(|c: char| c.is_ascii_digit()) {
            numbers.push((at, token.replace(',', ".").parse().ok()?));
        } else if token.contains(|c: char| c.is_ascii_digit()) {
            return None;
        } else if let Some(value) = spoken(token) {
            // “This one” is no number.
            if token != "one" || matches!(next, "more" | "extra" | "less" | "fewer" | "additional" | "another") || !matches!(measure(next, model), Measure::None) {
                numbers.push((at, value));
            }
        } else if matches!(token.as_str(), "a" | "an") && next != "in" && next != "m" && matches!(measure(next, model), Measure::Unit(_)) {
            // “A millimetre thicker”, but not “half a millimetre”.
            if at == 0 || tokens[at - 1] != "half" {
                numbers.push((at, 1.0));
            }
        }
    }
    // “From 3 to 4”.
    if let [(first, before), (second, _)] = numbers[..]
        && first > 0
        && tokens[first - 1] == "from"
        && tokens[second - 1] == "to"
        && before * bare == now
    {
        numbers.remove(0);
    }
    let scaled = if has("half") || has("halve") || has("halved") {
        Some(0.5)
    } else if has("double") || has("twice") || has("doubled") {
        Some(2.0)
    } else if has("triple") {
        Some(3.0)
    } else {
        None
    };
    match (numbers.as_slice(), scaled) {
        // “Half a millimetre” is a length, and “half as much again” is neither.
        ([], Some(times)) => {
            let units = tokens.iter().filter(|t| !matches!(t.as_str(), "in" | "m"));
            let measured = units.filter_map(|t| if let Measure::Unit(scale) = measure(t, model) { Some(scale) } else { None }).next();
            match measured {
                Some(scale) if times == 0.5 => Some(Amount::Number(0.5 * scale)),
                Some(_) => None,
                None if has("again") || has("way") => None,
                None => Some(Amount::Times(times)),
            }
        }
        ([], None) => {
            if has("third") || has("quarter") || has("couple") || has("same") || has("maximum") || has("minimum") || has("max") || has("min") {
                return None;
            }
            let much = has("much") || has("lot") || has("lots") || has("way") || has("far") || has("really");
            let little = ["bit", "little", "slightly", "touch", "tad", "smidge", "hair", "somewhat"].iter().any(|w| has(w));
            Some(Amount::Unsaid(if little { 0.1 } else if much { 0.5 } else { 0.2 }))
        }
        ([(at, value)], None) => {
            let next = tokens.get(at + 1).map_or("", String::as_str);
            match measure(next, model) {
                Measure::Foreign => None,
                Measure::Percent => Some(Amount::Share(value / 100.0)),
                Measure::Times => Some(Amount::Times(*value)),
                Measure::Unit(scale) => Some(Amount::Number(value * scale)),
                Measure::None => Some(Amount::Number(value * bare)),
            }
        }
        _ => None,
    }
}
