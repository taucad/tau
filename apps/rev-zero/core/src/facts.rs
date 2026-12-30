//! What a model says of itself with `facts`, worked out for the values in force: amounts to show, rules that hold or do
//! not, and how far each rule lets a slider go. Nothing runs; the terms were read from the text (`replicad/src/params.rs`).
//!
//! Nothing here decides: which units go together and where a rule ends are in `protocol/formulas.rs`, where a slider stops in
//! `steps.rs` and the search for a wish in `seek.rs`, all proved. This walks through the terms, has the words, and picks where
//! a search begins, which can cost a try and no more, because only what a model measured is said of it.

use std::collections::HashMap;

use openrscad_geom::Mesh;

use crate::protocol::{
    formulas::{Follows, Powers, end, ready},
    seek::{Came, Seek, asks, seek},
    units::{ModelUnit, Quantity},
};
use crate::terms::{Do, Fact, Is, Term, UNITS};
use crate::source::{Parameter, ParameterControl, ParameterOverride};
use crate::values::{ModelFacts, RuleNow, ValueLimit, ValueScale, Worked, value_scale, value_scale_between, value_scale_kept, worked_words};

/// The unit of each name an author can write, in the order of [`UNITS`]: what the model counts in, and what was written.
const MEANT: [(ModelUnit, ModelUnit); UNITS.len()] = [
    (ModelUnit::Millimetre, ModelUnit::Millimetre),
    (ModelUnit::Millimetre, ModelUnit::Centimetre),
    (ModelUnit::Millimetre, ModelUnit::Inch),
    (ModelUnit::Degree, ModelUnit::Degree),
    (ModelUnit::Piece, ModelUnit::Piece),
    (ModelUnit::One, ModelUnit::One),
    (ModelUnit::Gram, ModelUnit::Gram),
    (ModelUnit::Gram, ModelUnit::Kilogram),
    (ModelUnit::CubicMillimetre, ModelUnit::Millilitre),
    (ModelUnit::CubicMillimetre, ModelUnit::Litre),
    (ModelUnit::Second, ModelUnit::Second),
    (ModelUnit::Newton, ModelUnit::Newton),
    (ModelUnit::Megapascal, ModelUnit::Megapascal),
    (ModelUnit::Celsius, ModelUnit::Celsius),
    (ModelUnit::SquareMillimetre, ModelUnit::SquareMillimetre),
    (ModelUnit::CubicMillimetre, ModelUnit::CubicMillimetre),
];

// The two lists say the same sizes, or this does not build.
const _: () = {
    let mut at = 0;
    while at < UNITS.len() {
        let ((n, d), (one, of)) = (MEANT[at].1.size(), MEANT[at].0.size());
        assert!(one == 1 && of == 1 && n as f64 / d as f64 == UNITS[at].1);
        at += 1;
    }
};

/// What a value counts in the model, and the unit it was written in.
pub(crate) fn meant(name: &str) -> Option<(ModelUnit, ModelUnit)> {
    UNITS.iter().position(|(known, _)| *known == name).map(|at| MEANT[at])
}

/// The name of the unit that a measure is in, for the model that gave it.
fn unit_name(measure: &str) -> &'static str {
    match measure {
        "volume" => "mm3",
        "area" => "mm2",
        "mass" => "grams",
        _ => "mm",
    }
}

fn measure(name: &str) -> Option<ModelUnit> {
    Some(match name {
        "mass" => ModelUnit::Gram,
        "volume" | "capacity" => ModelUnit::CubicMillimetre,
        "area" => ModelUnit::SquareMillimetre,
        "size.x" | "size.y" | "size.z" => ModelUnit::Millimetre,
        _ => return None,
    })
}

/// What a term counts, as far as that can be told.
#[derive(Clone, Copy)]
struct Counted {
    /// `None` when something in it has no unit that is known.
    of: Option<Powers>,
    /// A plain number can stand for a size: in `holes * 12` the 12 is mm for each hole. So this takes the unit of what it
    /// stands beside.
    is_soft: bool,
    /// A plain number was multiplied somewhere, so units that do not fit are a question and no fault.
    is_loose: bool,
}

const UNKNOWN: Counted = Counted { of: None, is_soft: false, is_loose: false };

fn exactly(of: Powers) -> Counted {
    Counted { of: Some(of), ..UNKNOWN }
}

/// Why the units of a term do not fit.
struct Unfit {
    reason: String,
    is_loose: bool,
}

fn named(of: Powers) -> &'static str {
    match of.unit() {
        Some(unit) => unit.spoken(false),
        None if of == Powers::NONE => "a plain number",
        None => "something else",
    }
}

fn is_plain(term: &Term) -> bool {
    matches!(term, Term::Number(_))
}

/// All of them have to count the same. A plain number takes the unit of what it stands beside.
fn alike(terms: &[Term], of: &impl Fn(&str) -> Option<ModelUnit>) -> Result<Counted, Unfit> {
    let mut known = Vec::new();
    for term in terms.iter().filter(|term| !is_plain(term)) {
        let counted = counted(term, of)?;
        if counted.of.is_some() {
            known.push(counted);
        }
    }
    let Some(firm) = known.iter().find(|it| !it.is_soft).or(known.first()).copied() else {
        let all = terms.iter().all(is_plain);
        return Ok(if all { Counted { of: Some(Powers::NONE), is_soft: true, is_loose: true } } else { UNKNOWN });
    };
    for other in known.iter().filter(|it| it.of != firm.of && !it.is_soft) {
        let (one, two) = (named(firm.of.unwrap_or(Powers::NONE)), named(other.of.unwrap_or(Powers::NONE)));
        return Err(Unfit { reason: format!("puts {one} and {two} together"), is_loose: firm.is_loose || other.is_loose });
    }
    Ok(firm)
}

fn counted(term: &Term, of: &impl Fn(&str) -> Option<ModelUnit>) -> Result<Counted, Unfit> {
    let (how, terms) = match term {
        Term::Number(_) => return Ok(exactly(Powers::NONE)),
        Term::Measure(_, unit) => return Ok(meant(unit).map_or(UNKNOWN, |(unit, _)| exactly(Powers::of(unit)))),
        Term::Size(name) => return Ok(of(name).map_or(UNKNOWN, |unit| exactly(Powers::of(unit)))),
        Term::Letters(_) => return Ok(exactly(Powers::NONE)),
        Term::Made { measure: name, .. } => return Ok(measure(name).map_or(UNKNOWN, |unit| exactly(Powers::of(unit)))),
        Term::Text(_) | Term::Unread => return Ok(UNKNOWN),
        Term::Do(how, terms) => (*how, terms.as_slice()),
    };
    Ok(match (how, terms) {
        (Do::Add | Do::Subtract | Do::Least | Do::Most | Do::Hypotenuse, _) => alike(terms, of)?,
        (Do::AtMost | Do::AtLeast | Do::Below | Do::Above | Do::Same | Do::Different, _) => {
            alike(terms, of)?;
            exactly(Powers::NONE)
        }
        (Do::And | Do::Or | Do::Not, _) => {
            for term in terms {
                counted(term, of)?;
            }
            exactly(Powers::NONE)
        }
        (Do::Choose, [which, rest @ ..]) => {
            counted(which, of)?;
            alike(rest, of)?
        }
        (Do::Minus | Do::Remainder | Do::Magnitude | Do::Round | Do::Floor | Do::Ceiling, [first, ..]) => counted(first, of)?,
        (Do::Multiply | Do::Divide, [first, second]) => {
            let (one, two) = (counted(first, of)?, counted(second, of)?);
            let (Some(a), Some(b)) = (one.of, two.of) else { return Ok(UNKNOWN) };
            let Some(both) = (if how == Do::Multiply { a.times(b) } else { a.over(b) }) else { return Ok(UNKNOWN) };
            let has_plain = is_plain(first) || is_plain(second);
            Counted { of: Some(both), is_loose: one.is_loose || two.is_loose || has_plain, is_soft: both == Powers::NONE && (one.is_soft || two.is_soft || has_plain) }
        }
        (Do::Power, [first, Term::Number(times)]) => {
            let one = counted(first, of)?;
            // Halves and thirds are as far as anyone goes, as in the side of a cube of a given volume.
            let whole = |d: i8| Some((times * f64::from(d)).round()).filter(|n| (n / f64::from(d) - times).abs() < 1e-9 && n.abs() < 100.0).map(|n| (n as i8, d));
            let raised = one.of.zip([1, 2, 3].into_iter().find_map(whole)).and_then(|(of, (n, d))| of.raised(n, d));
            raised.map_or(UNKNOWN, |of| Counted { of: Some(of), ..one })
        }
        (Do::Root, [first]) => {
            let one = counted(first, of)?;
            one.of.and_then(|of| of.raised(1, 2)).map_or(UNKNOWN, |of| Counted { of: Some(of), ..one })
        }
        (Do::Sine | Do::Cosine | Do::Tangent, [first]) => {
            // `p.lean * Math.PI / 180` has the number in it that says it was turned into radians.
            if counted(first, of)?.of == Some(Powers::of(ModelUnit::Degree)) && !has_pi(first) {
                return Err(Unfit { reason: "gives an angle in degrees to a function that takes radians. Multiply it by Math.PI / 180".into(), is_loose: false });
            }
            exactly(Powers::NONE)
        }
        _ => UNKNOWN,
    })
}

fn has_pi(term: &Term) -> bool {
    match term {
        Term::Number(value) => *value == std::f64::consts::PI,
        Term::Do(_, terms) => terms.iter().any(has_pi),
        _ => false,
    }
}

/// Goes through a term and everything in it.
fn each<'a>(term: &'a Term, see: &mut impl FnMut(&'a Term)) {
    see(term);
    if let Term::Do(_, terms) = term {
        for term in terms {
            each(term, see);
        }
    }
}

/// Whether it can be told before the model is built.
fn is_known(term: &Term) -> bool {
    let mut known = true;
    each(term, &mut |it| known &= !matches!(it, Term::Made { .. } | Term::Unread));
    known
}

/// The values in force, as literals.
struct Values<'a>(HashMap<&'a str, &'a str>);

impl Values<'_> {
    fn number(&self, name: &str) -> Option<f64> {
        match *self.0.get(name)? {
            "true" => Some(1.0),
            "false" => Some(0.0),
            literal => literal.parse().ok(),
        }
    }

    fn text(&self, term: &Term) -> Option<String> {
        match term {
            Term::Text(text) => Some(text.clone()),
            Term::Size(name) => {
                let literal = self.0.get(name.as_str())?.strip_prefix('"')?.strip_suffix('"')?;
                Some(literal.replace("\\\"", "\"").replace("\\\\", "\\"))
            }
            _ => None,
        }
    }
}

/// Sizes differ by rounding alone when they are this near.
const NEAR: f64 = 1e-6;

/// The amount, or 1 and 0 for what holds and what does not. `let_be` stands in for one of the values.
fn worth(term: &Term, values: &Values<'_>, let_be: Option<(&str, f64)>) -> Option<f64> {
    let (how, terms) = match term {
        Term::Number(value) | Term::Measure(value, _) => return Some(*value),
        Term::Size(name) => return let_be.filter(|(it, _)| it == name).map_or_else(|| values.number(name), |(_, value)| Some(value)),
        // JavaScript counts a text in units of 16 bits.
        Term::Letters(name) => return Some(values.text(&Term::Size(name.clone()))?.encode_utf16().count() as f64),
        Term::Text(_) | Term::Made { .. } | Term::Unread => return None,
        Term::Do(how, terms) => (*how, terms.as_slice()),
    };
    let at = |at: usize| worth(terms.get(at)?, values, let_be);
    let truth = |holds: bool| Some(f64::from(u8::from(holds)));
    let all = || terms.iter().map(|term| worth(term, values, let_be)).collect::<Option<Vec<f64>>>();
    match how {
        Do::Add => Some(at(0)? + at(1)?),
        Do::Subtract => Some(at(0)? - at(1)?),
        Do::Multiply => Some(at(0)? * at(1)?),
        Do::Divide => Some(at(0)? / at(1)?),
        Do::Remainder => Some(at(0)? % at(1)?),
        Do::Power => Some(at(0)?.powf(at(1)?)),
        Do::Minus => Some(-at(0)?),
        Do::Least => Some(all()?.into_iter().fold(f64::INFINITY, f64::min)),
        Do::Most => Some(all()?.into_iter().fold(f64::NEG_INFINITY, f64::max)),
        Do::Hypotenuse => Some(all()?.into_iter().map(|it| it * it).sum::<f64>().sqrt()),
        Do::Magnitude => Some(at(0)?.abs()),
        // JavaScript rounds a half up, also below nothing.
        Do::Round => Some((at(0)? + 0.5).floor()),
        Do::Floor => Some(at(0)?.floor()),
        Do::Ceiling => Some(at(0)?.ceil()),
        Do::Root => Some(at(0)?.sqrt()),
        Do::Sine => Some(at(0)?.sin()),
        Do::Cosine => Some(at(0)?.cos()),
        Do::Tangent => Some(at(0)?.tan()),
        Do::AtMost => truth(at(0)? <= at(1)? + NEAR),
        Do::AtLeast => truth(at(0)? + NEAR >= at(1)?),
        Do::Below => truth(at(0)? < at(1)?),
        Do::Above => truth(at(0)? > at(1)?),
        Do::Same | Do::Different => {
            let same = match (values.text(terms.first()?), values.text(terms.get(1)?)) {
                (Some(one), Some(two)) => one == two,
                _ => at(0)? == at(1)?,
            };
            truth(same == (how == Do::Same))
        }
        Do::And => match at(0)? {
            0.0 => Some(0.0),
            _ => at(1),
        },
        Do::Or => match at(0)? {
            0.0 => at(1),
            held => Some(held),
        },
        Do::Not => truth(at(0)? == 0.0),
        Do::Choose => at(if at(0)? == 0.0 { 2 } else { 1 }),
    }
}

/// What a term comes to. A truth is 1 or 0.
pub(crate) fn amount(term: &Term, values: &HashMap<String, String>) -> Option<f64> {
    let values = Values(values.iter().map(|(name, literal)| (name.as_str(), literal.as_str())).collect());
    worth(term, &values, None).filter(|value| value.is_finite())
}

fn follows(term: &Term, name: &str) -> Follows {
    let (how, terms) = match term {
        Term::Size(it) if it == name => return Follows::Evenly,
        Term::Letters(it) if it == name => return Follows::Otherwise,
        Term::Do(how, terms) => (*how, terms.as_slice()),
        _ => return Follows::Not,
    };
    let each: Vec<Follows> = terms.iter().map(|term| follows(term, name)).collect();
    match (how, each.as_slice()) {
        (Do::Add | Do::Subtract, [one, other]) => one.plus(*other),
        (Do::Minus, [one]) => *one,
        (Do::Multiply, [one, other]) => one.times(*other),
        (Do::Divide, [one, other]) => one.over(*other),
        (_, all) if all.iter().all(|one| *one == Follows::Not) => Follows::Not,
        _ => Follows::Otherwise,
    }
}

/// How far a rule lets one value go while the others stay as they are.
fn limits(rule: &Term, rule_name: &str, name: &str, values: &Values<'_>, found: &mut Vec<ValueLimit>) {
    let Term::Do(how, terms) = rule else { return };
    let [left, right] = terms.as_slice() else { return };
    let is_below = match how {
        Do::And => {
            limits(left, rule_name, name, values, found);
            return limits(right, rule_name, name, values, found);
        }
        Do::AtMost | Do::Below => true,
        Do::AtLeast | Do::Above => false,
        _ => return,
    };
    let gap = Term::Do(Do::Subtract, vec![left.clone(), right.clone()]);
    if follows(&gap, name) != Follows::Evenly {
        return;
    }
    let at = |value: f64| worth(&gap, values, Some((name, value)));
    let (Some(none), Some(one)) = (at(0.0), at(1.0)) else { return };
    if let Some((is_most, end)) = end(none, one, is_below) {
        // Where the end itself is not allowed, the last place before it.
        let short = if matches!(how, Do::Below | Do::Above) { NEAR } else { 0.0 };
        found.push(ValueLimit { parameter: name.to_owned(), is_most, at: if is_most { end - short } else { end + short }, rule: rule_name.to_owned() });
    }
}

/// The name without the unit it ends in, `room it holds (ml)`, and that unit.
fn titled(name: &str) -> (&str, Option<ModelUnit>) {
    crate::protocol::typed::noted(name).map_or((name, None), |(name, unit)| (name, Some(unit)))
}

/// What came of a wish. `value` is the size that gave way.
#[derive(Clone, Debug)]
pub(crate) struct Sought {
    pub wish: String,
    pub free: String,
    pub value: f64,
    /// What the model measures with it, and `None` when it does not build.
    pub came: Option<f64>,
    pub wanted: f64,
    pub unit: Option<ModelUnit>,
    /// A part that weighs nobody knows how much, when the wish is a weight.
    pub bare: Option<String>,
}

impl Sought {
    pub fn is_met(&self) -> bool {
        self.came.is_some_and(|came| is_near(came, self.wanted))
    }

    /// What a person and the assistant read of one that is not met.
    pub fn words(&self) -> String {
        let say = |value: f64| worked_words(Worked { name: String::new(), value, unit: self.unit }, ".".into()).text;
        let wish = capital(&self.wish);
        if let Some(part) = &self.bare {
            return format!("{wish}: {}", no_material(part));
        }
        match self.came {
            Some(came) => format!("{wish}: {} is as near as it gets to {}", say(came), say(self.wanted)),
            None => format!("{wish}: the model does not build on the way to {}", say(self.wanted)),
        }
    }
}

/// Why there is no weight.
pub(crate) fn no_material(part: &str) -> String {
    format!("nothing says what {part} is made of, so nobody knows what it weighs")
}

/// Half a hundredth of what is wanted is near enough: more than a printer or a scale can tell.
fn is_near(came: f64, wanted: f64) -> bool {
    (came - wanted).abs() <= (wanted.abs() * 0.005).max(0.001)
}

/// A wish with all that its search needs.
struct Wanted<'a> {
    fact: &'a Fact,
    free: &'a Parameter,
    measured: &'a Term,
    /// As the person set it, or as it is written.
    amount: f64,
    unit: Option<ModelUnit>,
}

fn wanted<'a>(facts: &'a [Fact], parameters: &'a [Parameter], overrides: &[ParameterOverride]) -> Vec<Wanted<'a>> {
    let wish = |fact: &'a Fact| {
        let Is::Wish { free: Term::Size(free), measured, wanted, said } = &fact.is else { return None };
        if not_yet(measured).is_some() {
            return None;
        }
        let set = overrides.iter().find(|it| it.name == fact.name).and_then(|it| it.literal.parse().ok());
        let free = parameters.iter().find(|it| it.name == *free)?;
        Some(Wanted { fact, free, measured, amount: set.unwrap_or(*wanted), unit: said.unit.and_then(meant).map(|(unit, _)| unit) })
    };
    let mut found: Vec<Wanted> = facts.iter().filter_map(wish).collect();
    // One that goes by the size that another changes comes after that one. Those that chase each other were refused.
    let mut sorted = Vec::new();
    while !found.is_empty() {
        let follows = |one: usize, other: usize| one != other && uses(found[one].measured, &found[other].free.name);
        let at = ready(found.len(), follows).unwrap_or(0);
        sorted.push(found.remove(at));
    }
    sorted
}

/// A measure that models do not give yet: what fits into one.
fn not_yet(term: &Term) -> Option<&str> {
    let mut found = None;
    each(term, &mut |it| if let Term::Made { measure, .. } = it && measure == "capacity" { found = Some(measure.as_str()) });
    found
}

/// The places that a size can take on the way.
struct Places {
    least: f64,
    most: f64,
    step: f64,
}

impl Places {
    /// `fine` is the step of a size whose author gave none.
    fn of(free: &Parameter, now: &ModelFacts, fine: f64) -> Self {
        let written = free.literal.parse().unwrap_or(1.0);
        let (scale, own) = match free.control {
            ParameterControl::Slider { min, max, step } => (value_scale_between(min, max, step, free.unit, free.shown_in), step),
            _ => (value_scale(written, written, free.unit, free.shown_in), None),
        };
        let step = own.unwrap_or(if free.unit == Some(ModelUnit::Piece) { 1.0 } else { fine });
        let limits = now.limits.iter().filter(|limit| limit.parameter == free.name).cloned().collect();
        let kept = value_scale_kept(ValueScale { step, ..scale }, limits);
        Self { least: kept.least, most: kept.most, step }
    }

    fn count(&self) -> u32 {
        ((self.most - self.least) / self.step - 1e-6).ceil().clamp(0.0, f64::from(u32::MAX / 2)) as u32
    }

    fn at(&self, place: u32) -> f64 {
        // Steps are added up in millionths, so that no size ends in a row of nines.
        ((self.least + f64::from(place) * self.step).min(self.most) * 1e6).round() / 1e6
    }

    fn place(&self, value: f64) -> u32 {
        ((value - self.least) / self.step).round().clamp(0.0, f64::from(u32::MAX)) as u32
    }
}

const MOST_RETREATS: usize = 8;

/// Seeks one size. `measure` says what the model comes to with it, and nothing when that does not build. `tight` asks for
/// more than near enough, where a try costs nothing.
fn sought<E>(wish: &Wanted, mut places: Places, tight: bool, measure: &mut impl FnMut(f64) -> Result<Option<f64>, E>) -> Result<Sought, E> {
    let mut tries: Vec<(f64, f64)> = Vec::new();
    let mut now = Seek::First { most: places.count() };
    let is_right = |came: f64| if tight { (came - wish.amount).abs() <= wish.amount.abs().max(1.0) * 1e-9 } else { (came - wish.amount).abs() <= wish.amount.abs() * 0.002 };
    let mut broke = false;
    let nearest = |tries: &[(f64, f64)]| tries.iter().min_by(|one, other| (one.1 - wish.amount).abs().total_cmp(&(other.1 - wish.amount).abs())).copied();
    // A straight line through the nearest try on either side.
    let guess = |tries: &[(f64, f64)], places: &Places| {
        let near = |is_under: bool| {
            let side = tries.iter().filter(|(_, came)| (*came < wish.amount) == is_under);
            side.min_by(|one, other| (one.1 - wish.amount).abs().total_cmp(&(other.1 - wish.amount).abs())).copied()
        };
        near(true).zip(near(false)).map_or(0, |(under, over)| places.place(under.0 + (wish.amount - under.1) * (over.0 - under.0) / (over.1 - under.1)))
    };
    let written: Option<f64> = wish.free.literal.parse().ok();
    // Many models break at an end of a slider. Then it starts again with half the way from there to a size that builds, at
    // first the one the author wrote. If what is wanted lies past that half, it goes on into the other one.
    let (mut broken, mut builds) = ([None; 2], [written; 2]);
    let mut retreats = 0;
    while let Some(at) = asks(now, guess(&tries, &places)) {
        let value = places.at(at);
        let known = tries.iter().find(|(tried, _)| *tried == value).map(|(_, came)| *came);
        let came = if known.is_some() { known } else { measure(value)?.filter(|came| came.is_finite()) };
        if came.is_none()
            && let end = usize::from(at != 0)
            && let Some(fine) = builds[end].filter(|fine| (places.least..=places.most).contains(fine) && *fine != value && retreats < MOST_RETREATS)
            && matches!(now, Seek::First { .. } | Seek::Second { .. })
        {
            retreats += 1;
            broken[end] = Some(value);
            let half = places.at(places.place(f64::midpoint(value, fine)));
            if at == 0 { places.least = half } else { places.most = half }
            now = Seek::First { most: places.count() };
            continue;
        }
        // The last retreat broke too: what built before is as near as it gets.
        if came.is_none() && !tries.is_empty() && matches!(now, Seek::First { .. } | Seek::Second { .. }) {
            break;
        }
        broke |= came.is_none();
        tries.extend(came.filter(|_| known.is_none()).map(|came| (value, came)));
        now = seek(now, at, came.map_or(Came::Broken, |came| if is_right(came) { Came::Right } else if came < wish.amount { Came::Under } else { Came::Over }));
        if now == Seek::OutOfReach
            && retreats < MOST_RETREATS
            && let Some((nearest, _)) = nearest(&tries)
            && let end = usize::from(nearest != places.least)
            && let Some(broken) = broken[end].filter(|broken| (broken - nearest).abs() > 2.0 * places.step)
        {
            retreats += 1;
            builds[end] = Some(nearest);
            // Whole steps from the size that builds, so that it stays on the author's own steps.
            let half = nearest + ((broken - nearest) / 2.0 / places.step).round() * places.step;
            (places.least, places.most) = if end == 0 { (half, nearest) } else { (nearest, half) };
            now = Seek::First { most: places.count() };
        }
    }
    let best = nearest(&tries).filter(|best| !broke || is_near(best.1, wish.amount));
    Ok(Sought {
        wish: titled(&wish.fact.name).0.to_owned(),
        free: wish.free.name.clone(),
        // One that breaks on the way leaves the size as the author has it.
        value: best.map_or_else(|| wish.free.literal.parse().unwrap_or(places.least), |best| best.0),
        came: best.map(|best| best.1),
        wanted: wish.amount,
        unit: wish.unit,
        bare: None,
    })
}

pub(crate) fn set(overrides: &mut Vec<ParameterOverride>, found: &Sought) {
    overrides.retain(|it| it.name != found.free);
    overrides.push(ParameterOverride { name: found.free.clone(), literal: found.value.to_string() });
}

/// The wishes on what the text says, such as an inner width. Gives the values with the sizes that gave way.
pub(crate) fn solved(facts: &[Fact], parameters: &[Parameter], overrides: &[ParameterOverride]) -> (Vec<ParameterOverride>, Vec<Sought>) {
    let (mut all, mut found) = (overrides.to_vec(), Vec::new());
    for wish in wanted(facts, parameters, overrides).iter().filter(|wish| is_known(wish.measured)) {
        let places = Places::of(wish.free, &now(facts, parameters, &all), 0.0001);
        let literals = literals(parameters, &all);
        let values = Values(literals.iter().map(|(name, literal)| (name.as_str(), literal.as_str())).collect());
        let mut measure = |value: f64| Ok::<_, ()>(worth(wish.measured, &values, Some((&wish.free.name, value))));
        if let Ok(one) = sought(wish, places, true, &mut measure) {
            set(&mut all, &one);
            found.push(one);
        }
    }
    (all, found)
}

/// Whether something in the facts is measured on the finished model.
pub(crate) fn has_measure(facts: &[Fact]) -> bool {
    facts.iter().any(|fact| match &fact.is {
        Is::Value(term) | Is::Rule(term) | Is::Wish { measured: term, .. } => {
            let mut found = false;
            each(term, &mut |it| found |= matches!(it, Term::Made { .. }));
            found
        }
    })
}

/// A part whose weight a term asks for and that does not say what it is made of.
fn weightless(term: &Term, made: &Made) -> Option<String> {
    let mut found = None;
    each(term, &mut |it| if let Term::Made { measure, part } = it && measure == "mass" { found = found.take().or_else(|| made.bare(part.as_deref())) });
    found
}

/// The same for what is worked out and for the rules. A wish says it itself.
pub(crate) fn without_weight(facts: &[Fact], made: &Made) -> Option<String> {
    facts.iter().find_map(|fact| match &fact.is {
        Is::Value(term) | Is::Rule(term) => weightless(term, made),
        Is::Wish { .. } => None,
    })
}

/// The facts with what the finished model measures in them.
pub(crate) fn measured(facts: &[Fact], made: &Made) -> Vec<Fact> {
    let one = |fact: &Fact| Fact {
        is: match &fact.is {
            Is::Value(term) => Is::Value(filled(term, made)),
            Is::Rule(term) => Is::Rule(filled(term, made)),
            wish => wish.clone(),
        },
        ..fact.clone()
    };
    facts.iter().map(one).collect()
}

/// The wishes on the finished model. `build` gives the measures of the model with these values, or nothing when it does not
/// build. `before` has what came of them last, which is tried first.
pub(crate) fn built<E>(
    facts: &[Fact],
    parameters: &[Parameter],
    overrides: &[ParameterOverride],
    before: &[Sought],
    build: &mut impl FnMut(&[ParameterOverride]) -> Result<Option<Made>, E>,
) -> Result<(Vec<ParameterOverride>, Vec<Sought>), E> {
    let (mut all, mut found) = solved(facts, parameters, overrides);
    let wishes = wanted(facts, parameters, overrides);
    let wishes: Vec<&Wanted> = wishes.iter().filter(|wish| !is_known(wish.measured)).collect();
    let mut came: Vec<Sought> = Vec::new();
    // Each may move what another one measures. Three times round is enough for those that hang together loosely, and the
    // last word of each is what the model measures then.
    for _ in 0..if wishes.len() > 1 { 3 } else { 1 } {
        let mut has_moved = false;
        for (at, wish) in wishes.iter().enumerate() {
            let mut bare = None;
            let mut measure = |value: f64| {
                let with = with(&all, &wish.free.name, value);
                let literals = literals(parameters, &with);
                let values = Values(literals.iter().map(|(name, literal)| (name.as_str(), literal.as_str())).collect());
                // Another size does not say what it is made of either.
                if bare.is_some() {
                    return Ok(None);
                }
                let Some(made) = build(&with)? else { return Ok(None) };
                bare = weightless(wish.measured, &made);
                Ok(worth(&filled(wish.measured, &made), &values, None))
            };
            let known = came.get(at).or_else(|| before.iter().find(|it| it.free == wish.free.name)).map(|it| it.value);
            let places = Places::of(wish.free, &now(facts, parameters, &all), 0.01);
            let known = known.filter(|value| (places.least..=places.most).contains(value));
            let still = match known {
                Some(value) => measure(value)?.filter(|came| (came - wish.amount).abs() <= wish.amount.abs() * 0.002).map(|came| (value, came)),
                None => None,
            };
            let mut one = match still {
                Some((value, came)) => Sought { wish: titled(&wish.fact.name).0.to_owned(), free: wish.free.name.clone(), value, came: Some(came), wanted: wish.amount, unit: wish.unit, bare: None },
                None => {
                    has_moved = true;
                    sought(wish, places, false, &mut measure)?
                }
            };
            one.bare = bare;
            set(&mut all, &one);
            if at < came.len() { came[at] = one } else { came.push(one) }
        }
        if !has_moved {
            break;
        }
    }
    found.extend(came);
    Ok((all, found))
}

fn with(overrides: &[ParameterOverride], name: &str, value: f64) -> Vec<ParameterOverride> {
    let others = overrides.iter().filter(|it| it.name != name).cloned();
    others.chain([ParameterOverride { name: name.to_owned(), literal: value.to_string() }]).collect()
}

/// The measures of a finished model: all of it, and each part by its name.
#[derive(Clone, Debug, Default)]
pub(crate) struct Made {
    pub parts: Vec<(String, Measures)>,
}

#[derive(Clone, Copy, Debug, Default)]
pub(crate) struct Measures {
    pub volume: f64,
    pub area: f64,
    /// In grams. `None` when nothing says what it is made of.
    pub mass: Option<f64>,
    pub min: [f64; 3],
    pub max: [f64; 3],
}

impl Measures {
    /// `density` in kg/m³.
    pub fn of(mesh: &Mesh, density: Option<f64>) -> Self {
        let mut found = Self { min: [f64::INFINITY; 3], max: [f64::NEG_INFINITY; 3], ..Self::default() };
        for point in &mesh.verts {
            for axis in 0..3 {
                found.min[axis] = found.min[axis].min(point[axis]);
                found.max[axis] = found.max[axis].max(point[axis]);
            }
        }
        // Seen from a corner of the box, so that far from the middle nothing large cancels out.
        let from = |corner: u32, base: [f64; 3]| -> [f64; 3] {
            let point = mesh.verts[corner as usize];
            [point[0] - base[0], point[1] - base[1], point[2] - base[2]]
        };
        for &[a, b, c] in &mesh.tris {
            let cross = |u: [f64; 3], v: [f64; 3]| [u[1] * v[2] - u[2] * v[1], u[2] * v[0] - u[0] * v[2], u[0] * v[1] - u[1] * v[0]];
            let (one, two, three) = (from(a, found.min), from(b, found.min), from(c, found.min));
            let turned = cross(two, three);
            found.volume += (one[0] * turned[0] + one[1] * turned[1] + one[2] * turned[2]) / 6.0;
            let corner = mesh.verts[a as usize];
            let flat = cross(from(b, corner), from(c, corner));
            found.area += (flat[0] * flat[0] + flat[1] * flat[1] + flat[2] * flat[2]).sqrt() / 2.0;
        }
        found.mass = density.map(|density| found.volume * density * 1e-6);
        found
    }
}

impl Made {
    /// The first part that does not say what it is made of, among those that count.
    fn bare(&self, part: Option<&str>) -> Option<String> {
        self.parts.iter().find(|(name, it)| part.is_none_or(|part| name == part) && it.mass.is_none()).map(|(name, _)| name.clone())
    }

    fn worth(&self, measure: &str, part: Option<&str>) -> Option<f64> {
        let of: Vec<&Measures> = self.parts.iter().filter(|(name, _)| part.is_none_or(|part| name == part)).map(|(_, it)| it).collect();
        let size = |axis: usize| {
            let (min, max) = of.iter().fold((f64::INFINITY, f64::NEG_INFINITY), |(min, max), it| (min.min(it.min[axis]), max.max(it.max[axis])));
            max - min
        };
        if of.is_empty() {
            return None;
        }
        match measure {
            "volume" => Some(of.iter().map(|it| it.volume).sum()),
            "mass" => of.iter().map(|it| it.mass).sum(),
            "area" => Some(of.iter().map(|it| it.area).sum()),
            "size.x" => Some(size(0)),
            "size.y" => Some(size(1)),
            "size.z" => Some(size(2)),
            _ => None,
        }
    }
}

/// A term with the measures of the finished model in it as numbers.
fn filled(term: &Term, made: &Made) -> Term {
    match term {
        Term::Made { measure, part } => made.worth(measure, part.as_deref()).map_or(Term::Unread, |value| Term::Measure(value, unit_name(measure))),
        Term::Do(how, terms) => Term::Do(*how, terms.iter().map(|term| filled(term, made)).collect()),
        other => other.clone(),
    }
}

/// What a person can set: a wish stands in the place of the size that gives way for it.
pub(crate) fn offered(facts: &[Fact], parameters: Vec<Parameter>) -> Vec<Parameter> {
    let wishes: Vec<(String, Parameter)> = wanted(facts, &parameters, &[])
        .iter()
        .map(|wish| {
            let Is::Wish { said, .. } = &wish.fact.is else { unreachable!("only wishes are gathered") };
            let control = said.range.map_or(ParameterControl::Number, |(min, max)| ParameterControl::Slider { min, max, step: said.step });
            let shown = said.unit.and_then(meant).map(|(_, shown)| shown).filter(|shown| Some(*shown) != wish.unit);
            let offered = Parameter { name: wish.fact.name.clone(), summary: None, unit: wish.unit, shown_in: shown, literal: ((wish.amount * 1e6).round() / 1e6).to_string(), control, ..wish.free.clone() };
            (wish.free.name.clone(), offered)
        })
        .collect();
    parameters.into_iter().map(|one| wishes.iter().find(|(free, _)| *free == one.name).map_or(one, |(_, wish)| wish.clone())).collect()
}

fn literals(parameters: &[Parameter], overrides: &[ParameterOverride]) -> HashMap<String, String> {
    let own = parameters.iter().map(|it| (it.name.clone(), it.literal.clone()));
    own.chain(overrides.iter().map(|it| (it.name.clone(), it.literal.clone()))).collect()
}

/// Adds what came of the wishes: the sizes that gave way are amounts now, and a wish that is not met is a rule that does not hold.
pub(crate) fn told(mut now: ModelFacts, sought: &[Sought], parameters: &[Parameter]) -> ModelFacts {
    for one in sought.iter().rev() {
        let unit = parameters.iter().find(|it| it.name == one.free).and_then(|it| it.shown_in.or(it.unit).zip(it.unit));
        let value = unit.map_or(one.value, |(shown, unit)| one.value * per(unit, shown));
        now.worked.insert(0, Worked { name: capital(&crate::adjust::plain_name(&one.free)), value, unit: unit.map(|(shown, _)| shown) });
        // One that is met is seen at the value that was wished for.
        if !one.is_met() {
            now.rules.insert(0, RuleNow { name: one.words(), holds: false });
        }
    }
    now.limits.retain(|limit| sought.iter().all(|one| one.free != limit.parameter));
    now
}

pub(crate) fn capital(name: &str) -> String {
    let mut letters = name.chars();
    letters.next().map_or_else(String::new, |first| first.to_uppercase().chain(letters).collect())
}

fn per(from: ModelUnit, to: ModelUnit) -> f64 {
    let ((n, d), (tn, td)) = (from.size(), to.size());
    n as f64 * td as f64 / (d as f64 * tn as f64)
}

/// Everything that can be told without building the model.
pub(crate) fn now(facts: &[Fact], parameters: &[Parameter], overrides: &[ParameterOverride]) -> ModelFacts {
    let mut literals: HashMap<&str, &str> = parameters.iter().map(|it| (it.name.as_str(), it.literal.as_str())).collect();
    literals.extend(overrides.iter().map(|it| (it.name.as_str(), it.literal.as_str())));
    let values = Values(literals);
    let unit = |name: &str| parameters.iter().find(|it| it.name == name)?.unit;
    let mut found = ModelFacts::default();
    for fact in facts {
        let (name, said) = titled(&fact.name);
        match &fact.is {
            Is::Value(term) if is_known(term) => {
                let counted = counted(term, &unit).ok().filter(|it| !it.is_soft).and_then(|it| it.of);
                let Some(value) = worth(term, &values, None).filter(|value| value.is_finite()) else { continue };
                found.worked.push(Worked { name: name.to_owned(), value, unit: said.or_else(|| counted.and_then(Powers::unit)) });
            }
            Is::Rule(term) if is_known(term) => {
                let Some(holds) = worth(term, &values, None) else { continue };
                found.rules.push(RuleNow { name: name.to_owned(), holds: holds != 0.0 });
                for parameter in parameters {
                    limits(term, name, &parameter.name, &values, &mut found.limits);
                }
            }
            // What is measured on the finished model comes with the wishes.
            _ => {}
        }
    }
    // An end that lies outside a value's own range says nothing.
    found.limits.retain(|limit| {
        parameters.iter().find(|it| it.name == limit.parameter).is_some_and(|it| match it.control {
            ParameterControl::Slider { min, max, .. } => if limit.is_most { limit.at < max - NEAR } else { limit.at > min + NEAR },
            _ => true,
        })
    });
    found
}

/// Whether a term goes by one of the values.
fn uses(term: &Term, name: &str) -> bool {
    let mut found = false;
    each(term, &mut |it| found |= matches!(it, Term::Size(used) | Term::Letters(used) if used == name));
    found
}

/// What cannot be meant in the facts, each with where it stands.
pub(crate) fn slips(facts: &[Fact], parameters: &[Parameter]) -> Vec<(usize, String)> {
    let unit = |name: &str| parameters.iter().find(|it| it.name == name)?.unit;
    let names = || parameters.iter().map(|it| it.name.as_str()).take(8).collect::<Vec<_>>().join(", ");
    let mut found = Vec::new();
    let mut free: Vec<(&str, &str, &Term)> = Vec::new();
    for fact in facts {
        let name = &fact.name;
        let mut say = |reason: String| found.push((fact.at, format!("“{name}” {reason}")));
        let terms: Vec<&Term> = match &fact.is {
            Is::Value(term) | Is::Rule(term) => vec![term],
            Is::Wish { free, measured, .. } => vec![free, measured],
        };
        let mut missing = None;
        for term in &terms {
            each(term, &mut |it| {
                if let Term::Size(used) | Term::Letters(used) = it
                    && !parameters.iter().any(|known| known.name == *used)
                {
                    missing = Some(used);
                }
            });
        }
        if let Some(used) = missing {
            say(format!("uses {used}, and there is no such value. There are: {}", names()));
            continue;
        }
        if let Some(early) = terms.iter().find_map(|term| not_yet(term)) {
            say(format!("asks for made.{early}, which cannot be measured yet. made.volume, made.mass, made.area and made.size can"));
            continue;
        }
        for term in &terms {
            if let Err(unfit) = counted(term, &unit)
                && !unfit.is_loose
            {
                say(unfit.reason);
            }
        }
        let Is::Wish { free: gives, measured, said, .. } = &fact.is else { continue };
        let Term::Size(gives) = gives else {
            say(format!("has to name one value that gives way, as in solve(p.wall, …). There are: {}", names()));
            continue;
        };
        if let Some((other, ..)) = free.iter().find(|(_, taken, _)| taken == gives) {
            say(format!("and “{other}” both change {gives}, so only one of them can be reached. Let another value give way"));
        } else if is_known(measured) && follows(measured, gives) == Follows::Not {
            say(format!("does not go by {gives}, so changing that can never reach it"));
        } else if let Some((other, ..)) = free.iter().find(|(_, taken, other)| uses(measured, taken) && uses(other, gives)) {
            say(format!("and “{other}” each go by the value that the other changes, so they would chase each other. Take that value out of one of them"));
        }
        free.push((name, gives, measured));
        let wanted = said.unit.and_then(meant).map(|(unit, _)| Powers::of(unit));
        if let (Some(wanted), Ok(Counted { of: Some(of), is_soft: false, .. })) = (wanted, counted(measured, &unit))
            && wanted != of
        {
            say(format!("asks for {}, and what is measured is in {}", named(wanted), named(of)));
        }
    }
    found
}
