//! Values that parts of an assembly share. The assembly has a value of its own, and says at the others what they are:
//!
//! ```usda
//! def Xform "Gearbox"
//! {
//!     custom double tau:part:params:shaft = 5.8 (
//!         doc = "Diameter of both shafts"
//!         customData = { dictionary tau = { string unit = "mm" double least = 4 double most = 8 } }
//!     )
//!     def Xform "Pinion" (prepend payload = @./pinion.scad@)
//!     {
//!         double tau:part:params:bore = 6.2 ( customData = { dictionary tau = { string is = "shaft + 0.4" } } )
//!     }
//! }
//! ```
//!
//! A name in a formula is a value of the same prim, or of the nearest one that it stands in. No part knows of another, so
//! they can be written in different languages. The number that is written is a copy for other programs.
//!
//! Nothing here decides: in which order values are worked out, and that a circle is found, is in `protocol/facts.rs`, and
//! what a formula comes to in `facts.rs`. This reads and writes the stage, and has the words.

use std::collections::HashMap;

use openusd::gf::{Vec3d, Vec3f};
use openusd::sdf::Path;
use openusd::usd::{Attribute, Object as _, Prim, PrimPredicate, Stage};
use openusd::vt::Value;
use openusd_schemas::geom;

use super::controls::{called, top, words};
use super::failed;
use super::mapper::{self, PARAMETERS};
use crate::electronics::open;
use crate::engine::EngineError;
use crate::facts;
use crate::formula;
use crate::protocol::facts::ready;
use crate::protocol::typed;
use crate::protocol::units::ModelUnit;
use crate::source::{Parameter, ParameterControl, ParameterOverride, literal, plain};
use crate::terms::{Do, Fact, Is, Term};
use crate::values::{ModelFacts, value_words};

/// What the text of an assembly has when it says any of this.
const MARK: &str = "dictionary tau";

pub(super) fn is_said(text: &str) -> bool {
    text.contains(MARK)
}

fn said(attribute: &Attribute, key: &str) -> Option<Value> {
    attribute.custom_data_by_key(&format!("tau:{key}")).ok()?
}

fn text(value: Option<Value>) -> Option<String> {
    match value? {
        Value::String(text) => Some(text),
        Value::Token(text) => Some(text.to_string()),
        _ => None,
    }
}

fn number(value: Option<Value>) -> Option<f64> {
    match value? {
        Value::Double(value) => Some(value),
        Value::Float(value) => Some(f64::from(value)),
        Value::Int(value) => Some(f64::from(value)),
        _ => None,
    }
}

/// The formula of a value that follows others.
pub(super) fn formula(attribute: &Attribute) -> Option<String> {
    text(said(attribute, "is"))
}

/// A value of the assembly's own, as a person sets it.
pub(super) fn own(attribute: &Attribute, name: &str, value: &Value) -> Option<Parameter> {
    let mut found = plain(name.to_owned(), &literal(&mapper::parameter_value(value)?))?;
    found.unit = text(said(attribute, "unit")).and_then(|word| typed::unit(&word));
    found.summary = attribute.metadata::<String>("documentation").ok().flatten().filter(|words| !words.is_empty());
    if let (Some(min), Some(max)) = (number(said(attribute, "least")), number(said(attribute, "most")))
        && min < max
        && matches!(found.control, ParameterControl::Number)
    {
        let step = number(said(attribute, "step")).filter(|step| *step > 0.0);
        found.control = ParameterControl::Slider { min, max, step: step.or((found.unit == Some(ModelUnit::Piece)).then_some(1.0)) };
    }
    Some(found)
}

/// One value that follows others.
struct Driven {
    attribute: Attribute,
    /// `Pinion.bore`, or `Pinion.xformOp:translate` for one that no part takes.
    name: String,
    /// One for each number. The names in them are those of controls.
    terms: Vec<Term>,
    /// What a millimetre of the formula is there.
    scale: f64,
}

/// The full name of what a formula at `prim` calls `name`.
fn meant(stage: &Stage, top: &Path, prim: &Path, own: &str, name: &str) -> Option<String> {
    let wanted = format!("{PARAMETERS}{name}");
    let mut at = Some(prim.clone());
    while let Some(path) = at.filter(|path| path.as_str().starts_with(top.as_str())) {
        // A value that is worked out from the one of the same name means the assembly's.
        if !(path == *prim && own == wanted) && stage.prim(path.clone()).ok()?.attribute(&wanted).get::<Value>().ok()?.is_some() {
            return Some(format!("{}.{name}", called(&path, top)?));
        }
        at = path.parent();
    }
    None
}

/// Every value that follows others, and what is wrong with the formulas of the rest.
fn all(stage: &Stage) -> Result<(Vec<Driven>, Vec<String>), EngineError> {
    let (mut found, mut problems) = (Vec::new(), Vec::new());
    let Some(top) = top(stage) else { return Ok((found, problems)) };
    let ours = 0.001 / geom::stage_meters_per_unit(stage).map_err(failed)?;
    for prim in stage.prim(top.clone()).map_err(failed)?.filtered_subtree(PrimPredicate::DEFAULT).map_err(failed)? {
        let prim: Prim = prim.map_err(failed)?;
        let Some(called) = called(prim.path(), &top) else { continue };
        for attribute in prim.authored_attributes().map_err(failed)? {
            let Some(formula) = formula(&attribute) else { continue };
            let own = attribute.name().to_string();
            // The board works that one out, tick by tick.
            if open::is_program_value(&own) {
                continue;
            }
            let name = format!("{called}.{}", own.strip_prefix(PARAMETERS).unwrap_or(&own));
            match formula::read(&formula, &|name| meant(stage, &top, prim.path(), &own, name)) {
                Some(terms) => {
                    // Values of parts are in millimetres, and where parts stand is in the assembly's own unit.
                    let is_place = own.starts_with("xformOp:translate") || own.starts_with("physics:localPos");
                    found.push(Driven { attribute, name, terms, scale: if is_place { ours } else { 1.0 } });
                }
                None => problems.push(format!("“{name}” follows “{formula}”, and that cannot be read. It takes names of values here or further out, numbers, + - * /, and functions such as min and sqrt")),
            }
        }
    }
    Ok((found, problems))
}

fn uses(term: &Term, name: &str) -> bool {
    match term {
        Term::Size(used) => used == name,
        Term::Do(_, of) => of.iter().any(|one| uses(one, name)),
        _ => false,
    }
}

/// Those that others follow come first. What goes round in a circle is left out and named.
fn sorted(mut left: Vec<Driven>, problems: &mut Vec<String>) -> Vec<Driven> {
    let mut found = Vec::new();
    while !left.is_empty() {
        let follows = |one: usize, other: usize| left[one].terms.iter().any(|term| uses(term, &left[other].name));
        let Some(at) = ready(left.len(), follows) else {
            let names: Vec<&str> = left.iter().map(|it| it.name.as_str()).collect();
            problems.push(format!("These follow each other in a circle, so none of them is worked out: {}", names.join(", ")));
            break;
        };
        found.push(left.remove(at));
    }
    found
}

/// The value that a name stands for, as it is in the stage now.
fn value_of(stage: &Stage, top: &Path, name: &str) -> Option<String> {
    let (called, name) = name.rsplit_once('.')?;
    let path = if top.name() == Some(called) { top.clone() } else { top.append_path(called).ok()? };
    let value = stage.prim(path).ok()?.attribute(format!("{PARAMETERS}{name}")).get::<Value>().ok()??;
    Some(literal(&mapper::parameter_value(&value)?))
}

fn sizes(terms: &[Term], see: &mut impl FnMut(&str)) {
    for term in terms {
        match term {
            Term::Size(name) => see(name),
            Term::Do(_, of) => sizes(of, see),
            _ => {}
        }
    }
}

/// Works out every value that follows others, and sets it. Returns what is wrong.
pub(super) fn work_out(stage: &Stage) -> Result<Vec<String>, EngineError> {
    let (found, mut problems) = all(stage)?;
    let Some(top) = top(stage) else { return Ok(problems) };
    for one in sorted(found, &mut problems) {
        let mut values = HashMap::new();
        sizes(&one.terms, &mut |name| {
            if let Some(value) = value_of(stage, &top, name) {
                values.insert(name.to_owned(), value);
            }
        });
        let numbers: Option<Vec<f64>> = one.terms.iter().map(|term| Some(facts::amount(term, &values)? * one.scale)).collect();
        let was = one.attribute.get::<Value>().map_err(failed)?;
        let new = match (was, numbers.as_deref()) {
            (_, None) => None,
            (Some(Value::Double(_)), Some([a])) => Some(Value::Double(*a)),
            (Some(Value::Float(_)), Some([a])) => Some(Value::Float(*a as f32)),
            (Some(Value::Int(_)), Some([a])) if a.fract() == 0.0 => Some(Value::Int(*a as i32)),
            (Some(Value::Bool(_)), Some([a])) => Some(Value::Bool(*a != 0.0)),
            (Some(Value::Vec3d(_)), Some([a, b, c])) => Some(Value::Vec3d(Vec3d::from([*a, *b, *c]))),
            (Some(Value::Vec3f(_)), Some([a, b, c])) => Some(Value::Vec3f(Vec3f::from([*a as f32, *b as f32, *c as f32]))),
            (Some(Value::DoubleVec(_)), Some(all)) => Some(Value::DoubleVec(all.to_vec())),
            _ => None,
        };
        match new {
            Some(new) => {
                one.attribute.set(new).map_err(failed)?;
            }
            None => problems.push(format!("“{}” does not come to a value of its own kind", one.name)),
        }
    }
    Ok(problems)
}

/// More terms than this are no formula that a person reads.
const MOST_TERMS: usize = 400;

/// The term with only values in it that a person can set.
fn followed(from: Term, all: &[Driven], offered: &[Parameter], value: &impl Fn(&str) -> Option<String>, left: &mut usize) -> Term {
    let Some(less) = left.checked_sub(1) else { return Term::Unread };
    *left = less;
    match from {
        Term::Size(name) if offered.iter().any(|it| it.name == name) => Term::Size(name),
        Term::Size(name) => match all.iter().find(|it| it.name == name).map(|it| it.terms.as_slice()) {
            Some([one]) => followed(one.clone(), all, offered, value, left),
            Some(_) => Term::Unread,
            None => value(&name).and_then(|it| it.parse().ok()).map_or(Term::Unread, Term::Number),
        },
        Term::Do(how, of) => Term::Do(how, of.into_iter().map(|one| followed(one, all, offered, value, left)).collect()),
        other => other,
    }
}

/// What the assembly says of itself: the values that follow others, its rules, and how far the shared ones go before a part
/// cannot follow. `taken` has every value that the parts take, by the name of its control.
pub(super) fn facts(stage: &Stage, offered: &[Parameter], taken: &HashMap<String, Parameter>, overrides: &[ParameterOverride]) -> Result<ModelFacts, EngineError> {
    let Some(top) = top(stage) else { return Ok(ModelFacts::default()) };
    let mut circles = Vec::new();
    let all = sorted(all(stage)?.0, &mut circles);
    let value = |name: &str| value_of(stage, &top, name);
    let follow = |term: &Term| followed(term.clone(), &all, offered, &value, &mut { MOST_TERMS });
    let (mut found, mut promises) = (Vec::new(), Vec::new());
    let mut add = |name: String, is: Is| found.push(Fact { name, at: 0, is });
    for one in &all {
        let (Some(taken), [term]) = (taken.get(&one.name), one.terms.as_slice()) else { continue };
        let (term, title) = (follow(term), title(&one.name));
        if let ParameterControl::Slider { min, max, .. } = taken.control {
            let say = |value: f64| value_words(value, taken.unit, taken.shown_in, 0.0, None, ".".into()).text;
            let promise = format!("{title} works from {} to {}", say(min), say(max));
            let within = |how, end| Term::Do(how, vec![term.clone(), Term::Number(end)]);
            add(promise.clone(), Is::Rule(Term::Do(Do::And, vec![within(Do::AtLeast, min), within(Do::AtMost, max)])));
            promises.push(promise);
        }
        add(title, Is::Value(term));
    }
    let root = stage.prim(top.clone()).map_err(failed)?;
    if let Some(Value::Dictionary(rules)) = root.custom_data_by_key("tau:rules").map_err(failed)? {
        let mut rules: Vec<(String, String)> = rules.iter().filter_map(|(name, rule)| Some((name.clone(), text(Some(rule.clone()))?))).collect();
        rules.sort();
        for (name, rule) in rules {
            if let Some([term]) = formula::read(&rule, &|name| meant(stage, &top, &top, "", name)).as_deref() {
                add(name, Is::Rule(follow(term)));
            }
        }
    }
    let mut now = facts::now(&found, offered, overrides);
    // A part that can follow is nothing to read about.
    now.rules.retain(|rule| !rule.holds || !promises.contains(&rule.name));
    Ok(now)
}

/// `Top/Cap.port_height` as “Top Cap port height”.
fn title(name: &str) -> String {
    let (prim, value) = name.rsplit_once('.').unwrap_or(("", name));
    format!("{} {}", words(prim), crate::adjust::plain_name(value))
}
