//! What a person can change in an assembly without editing it.
//!
//! An assembly offers the values its own file sets on its parts, with the range and the choices
//! the part's model gives them, and its variants. A value the file leaves to the part is not
//! offered, so the author decides what matters by writing it down. Joints are offered too, over
//! the range of their limits.
//!
//! A control is named after its prim and its value: `Core.cell`, or `Top/Cap.port_height`. The
//! prim that holds everything goes by its own name, as in `HeatExchanger.view`.
//!
//! A part of the warehouse offers what its datasheet leaves free, within the ends that hold under the choices made, and a
//! choice by the labels that people read. A thing of the scene that is such a part has nothing around it, so its controls go
//! by the names of the parameters alone, `thread` and `length` (docs/decisions/warehouse.md, D731).

use std::collections::{BTreeSet, HashMap};

use openrscad_syntax::customizer::{self, ParamValue};
use openusd::pcp::SpecSiteRecord;
use openusd::sdf::Path;
use openusd::usd::{Prim, PrimPredicate, Stage};
use openusd::vt::Value;

use super::mapper::{self, PARAMETERS, SOURCE};
use super::used::Found;
use super::{driven, failed, joints, source_of};
use crate::engine::EngineError;
use crate::protocol::{PartKind, PartParameter, PartSet, PartValue, part_chosen};
use crate::reads::{Files as _, Kernels, Recorder};
use crate::source::{Parameter, ParameterChoice, ParameterControl, ParameterOverride, literal};
use crate::warehouse::datasheet::{self, About, Sheet, Supply};
use crate::warehouse::page::heading;

/// What a joint's own control is called, after the joint: `Hinge.position`.
pub(super) const JOINT: &str = "position";

pub(super) fn top(stage: &Stage) -> Option<Path> {
    let name = stage.default_prim().or_else(|| stage.root_prims().ok()?.into_iter().next())?;
    Path::abs_root().append_path(name.as_str()).ok()
}

/// How a control calls a prim.
pub(super) fn called(prim: &Path, top: &Path) -> Option<String> {
    let inside = prim.as_str().strip_prefix(top.as_str())?;
    Some(if inside.is_empty() { top.name()? } else { inside.strip_prefix('/')? }.to_owned())
}

/// `HeatExchanger` as “Heat Exchanger”, `Top/Cap` as “Top Cap” and `cutaway` as “Cutaway”.
pub(super) fn words(name: &str) -> String {
    let mut words = String::new();
    for letter in name.chars() {
        if letter.is_uppercase() && words.ends_with(char::is_lowercase) {
            words.push(' ');
        }
        if words.is_empty() {
            words.extend(letter.to_uppercase());
        } else {
            words.push(if matches!(letter, '/' | '_') { ' ' } else { letter });
        }
    }
    words
}

/// Whether the file itself writes a field of this path, also inside a variant that is chosen.
fn written_here(stage: &Stage, sites: &[SpecSiteRecord], path: &Path, field: &str) -> bool {
    let root = stage.root_layer();
    let here = |site: &&SpecSiteRecord| site.layer == root && site.path.strip_variant_selections() == *path;
    sites.iter().filter(here).any(|site| root.borrow().data().has_field(&site.path, field))
}

/// The files that say something of a prim: the one that is open and those that it brings in there.
fn files_of(stage: &Stage, sites: &[SpecSiteRecord], files: &Recorder) -> BTreeSet<String> {
    let layers = sites.iter().map(|site| &site.layer).cloned().chain([stage.root_layer()]);
    // What was chosen by hand can lie in a layer that is no file.
    let paths = layers.map(|layer| mapper::project_path(layer.identifier()).to_owned());
    paths.filter(|path| files.digest(path).is_some()).collect()
}

/// The controls, with the values that the file gives them. `written` has what it says of each choice that was made by hand.
pub(super) fn list(
    stage: &Stage,
    files: &Recorder,
    kernels: &Kernels,
    written: &HashMap<String, String>,
    parts: &[Found],
) -> Result<Vec<Parameter>, EngineError> {
    let Some(top) = top(stage) else { return Ok(Vec::new()) };
    let mut found = Vec::new();
    let root = stage.prim(top.clone()).map_err(failed)?;
    for prim in root.filtered_subtree(PrimPredicate::DEFAULT).map_err(failed)? {
        let prim = prim.map_err(failed)?;
        let Some(called) = called(prim.path(), &top) else { continue };
        let group = words(&called);
        let sites = prim.prim_stack().map_err(failed)?;
        let said_in = files_of(stage, &sites, files);
        if let Some(part) = parts.iter().find(|part| part.prim == *prim.path()) {
            let read_from: Vec<String> = said_in.into_iter().collect();
            let offered = of_part(stage, &prim, &sites, &called, part, written)?;
            found.extend(offered.into_iter().map(|one| Parameter { group: group.clone(), read_from: read_from.clone(), ..one }));
            continue;
        }
        // What a datasheet writes for the parts and models inside it is not a person's to set.
        if parts.iter().any(|part| part.is_thing() && prim.path().has_prefix(&part.prim)) {
            continue;
        }
        if written_here(stage, &sites, prim.path(), "variantSetNames") {
            for name in prim.variant_sets().names().map_err(failed)? {
                let set = prim.variant_set(name.clone());
                let options = set.names().map_err(failed)?;
                let name = format!("{called}.{name}");
                let literal = match written.get(&name) {
                    Some(written) => written.clone(),
                    None => quoted(&set.selection().map_err(failed)?.unwrap_or_default()),
                };
                found.push(Parameter {
                    name,
                    title: None,
                    group: group.clone(),
                    summary: None,
                    unit: None,
                    shown_in: None,
                    literal,
                    is_variant: true,
                    control: ParameterControl::Choice {
                        options: options.iter().map(|o| ParameterChoice { literal: quoted(o), label: words(o) }).collect(),
                    },
                    read_from: said_in.iter().cloned().collect(),
                });
            }
        }
        let Some(source) = source_of(&prim.attribute(SOURCE)) else {
            // What the assembly has for its parts to share.
            for attribute in prim.authored_attributes().map_err(failed)? {
                let Some(name) = attribute.name().strip_prefix(PARAMETERS).map(str::to_owned) else { continue };
                if !written_here(stage, &attribute.property_stack().map_err(failed)?, attribute.path(), "default") || driven::formula(&attribute).is_some() {
                    continue;
                }
                let Some(value) = attribute.get::<Value>().map_err(failed)? else { continue };
                if let Some(own) = driven::own(&attribute, &name, &value) {
                    found.push(Parameter { name: format!("{called}.{name}"), group: group.clone(), ..own });
                }
            }
            continue;
        };
        let (Some(kernel), Some(text)) = (kernels.reading(&source), files.read(&source)) else { continue };
        let Ok(text) = std::str::from_utf8(&text) else { continue };
        for parameter in kernel.parameters(text) {
            let attribute = prim.attribute(format!("{PARAMETERS}{}", parameter.name));
            if !written_here(stage, &attribute.property_stack().map_err(failed)?, attribute.path(), "default") || driven::formula(&attribute).is_some() {
                continue;
            }
            let value = attribute.get::<Value>().map_err(failed)?;
            found.push(Parameter {
                name: format!("{called}.{}", parameter.name),
                group: group.clone(),
                literal: value.and_then(|v| mapper::parameter_value(&v)).map_or(parameter.literal, |v| literal(&v)),
                read_from: said_in.iter().chain([&source]).cloned().collect::<BTreeSet<_>>().into_iter().collect(),
                ..parameter
            });
        }
    }
    let joints = joints::Joints::read(stage)?;
    for (index, joint) in joints.all.iter().enumerate() {
        let (Some(called), Some((min, max))) = (called(&joint.path, &top), joints.range(index)) else { continue };
        let prim = stage.prim(joint.path.clone()).map_err(failed)?;
        let position = joints::position(&prim)?;
        found.push(Parameter {
            name: format!("{called}.{JOINT}"),
            title: None,
            group: words(&called),
            summary: None,
            unit: joint.unit(stage),
            shown_in: None,
            literal: literal(&ParamValue::Number(position)),
            is_variant: false,
            control: ParameterControl::Slider { min, max, step: joint.step() },
            read_from: files_of(stage, &prim.prim_stack().map_err(failed)?, files).into_iter().collect(),
        });
    }
    Ok(found)
}

/// What a part of the warehouse offers: everything when it is a thing of the scene, and in an assembly what the file writes.
fn of_part(
    stage: &Stage,
    prim: &Prim,
    sites: &[SpecSiteRecord],
    called: &str,
    part: &Found,
    written: &HashMap<String, String>,
) -> Result<Vec<Parameter>, EngineError> {
    let Some(sheet) = part.sheet() else { return Ok(Vec::new()) };
    let mut supply = part.supply(prim, &|_| true)?.0;
    // With a choice that is not there nobody could choose another one.
    let sets = sheet.sets();
    supply.picks.retain(|(set, label)| sets.iter().any(|(one, _)| one.name == *set && one.labels.contains(label)));
    let choice = part_chosen(sheet, &supply.picks);
    let Some(says) = sheet.says(&choice) else { return Ok(Vec::new()) };
    let root = stage.root_layer();
    let is_selected_here = |set: &str| {
        let here = sites.iter().filter(|site| site.layer == root && site.path.strip_variant_selections() == *prim.path());
        here.into_iter().any(|site| match root.borrow().data().try_field(&site.path, "variantSelection").ok().flatten().as_deref() {
            Some(Value::VariantSelectionMap(all)) => all.contains_key(set),
            _ => false,
        })
    };
    let named = |name: &str| if part.is_thing() { name.to_owned() } else { format!("{called}.{name}") };
    let mut found = Vec::new();
    for (one, about) in says.declared.iter().zip(&says.about) {
        let shown = |value: &PartValue<String>| datasheet::literal(value).unwrap_or_default();
        if let Some((set, at)) = sheet.in_force(&choice).find(|(set, _)| set.name == one.name) {
            if !part.is_thing() && !is_selected_here(&set.name) {
                continue;
            }
            // What the file has where another one was chosen by hand.
            let before = written.get(&format!("{called}.{}", set.name)).and_then(|variant| {
                set.labels.iter().find(|label| quoted(&datasheet::label_name(label)) == *variant)
            });
            let own = if part.is_thing() { set.labels.get(set.own) } else { None };
            found.push(chosen(named(&set.name), set, about, before.or(own).or(set.labels.get(at))));
            continue;
        }
        let attribute = prim.attribute(format!("{PARAMETERS}{}", one.name));
        let is_written = || Ok::<_, EngineError>(written_here(stage, &attribute.property_stack().map_err(failed)?, attribute.path(), "default"));
        if !one.free || driven::formula(&attribute).is_some() || !(part.is_thing() || is_written()?) {
            continue;
        }
        let now = if part.is_thing() { None } else { attribute.get::<Value>().map_err(failed)? };
        let literal = now.and_then(|value| mapper::parameter_value(&value)).map_or_else(|| shown(&one.own), |value| literal(&value));
        found.push(Parameter { literal, ..declared(named(&one.name), one, about, false) });
    }
    Ok(found)
}

/// What a part offers before it is placed, with the choices and values of `supply`, which all fit.
pub(crate) fn part_controls(sheet: &Sheet, supply: &Supply) -> Vec<Parameter> {
    let choice = part_chosen(sheet, &supply.picks);
    let Some(says) = sheet.says(&choice) else { return Vec::new() };
    let control = |(one, about): (&PartParameter<String>, &About)| {
        if let Some((set, at)) = sheet.in_force(&choice).find(|(set, _)| set.name == one.name) {
            // Where there is one there is nothing to choose.
            return (set.labels.len() > 1).then(|| chosen(one.name.clone(), set, about, set.labels.get(at)));
        }
        let now = supply.values.iter().find(|(name, _)| *name == one.name).and_then(|(_, value)| datasheet::literal(value));
        let own = one.free.then(|| declared(one.name.clone(), one, about, false))?;
        Some(Parameter { literal: now.unwrap_or(own.literal), ..own })
    };
    says.declared.iter().zip(&says.about).filter_map(control).collect()
}

/// A choice as a control, with the label that is in force.
fn chosen(name: String, set: &PartSet<String>, about: &About, now: Option<&PartValue<String>>) -> Parameter {
    let shown = |label: &PartValue<String>| datasheet::literal(label).unwrap_or_default();
    let (title, summary) = heading(&about.doc);
    Parameter {
        name,
        title,
        group: String::new(),
        summary,
        unit: None,
        shown_in: None,
        literal: now.map(shown).unwrap_or_default(),
        is_variant: true,
        control: ParameterControl::Choice {
            options: set.labels.iter().map(|label| ParameterChoice { literal: shown(label), label: datasheet::text(label) }).collect(),
        },
        read_from: Vec::new(),
    }
}

/// A parameter of a datasheet as a control. `goes_between` leaves out that only some numbers between the ends are there, for whoever
/// asks how far a value may go.
fn declared(name: String, one: &PartParameter<String>, about: &About, goes_between: bool) -> Parameter {
    let unit = about.unit.as_ref().map(|(_, unit)| *unit);
    let number = datasheet::number;
    let is_inside = |ticks: &&i64| one.least.is_none_or(|least| least <= **ticks) && one.most.is_none_or(|most| **ticks <= most);
    let among: Vec<i64> = one.among.iter().flatten().filter(is_inside).copied().collect();
    let ends = one.least.zip(one.most).or_else(|| among.iter().min().copied().zip(among.iter().max().copied()));
    let control = match (one.kind, ends) {
        (PartKind::Flag, _) => ParameterControl::Toggle,
        (PartKind::Text, _) => ParameterControl::Text { max_length: None },
        (PartKind::Number, _) if !among.is_empty() && !goes_between => ParameterControl::Choice {
            options: among
                .iter()
                .map(|ticks| {
                    let number = number(*ticks).to_string();
                    ParameterChoice { label: unit.map_or_else(|| number.clone(), |unit| unit.beside(&number)), literal: number }
                })
                .collect(),
        },
        (PartKind::Number, Some((min, max))) if min < max => {
            ParameterControl::Slider { min: number(min), max: number(max), step: one.step.filter(|step| *step > 0).map(number) }
        }
        (PartKind::Number, _) => ParameterControl::Number,
    };
    let (title, summary) = heading(&about.doc);
    Parameter {
        name,
        title,
        group: String::new(),
        summary,
        unit,
        shown_in: None,
        literal: datasheet::literal(&one.own).unwrap_or_default(),
        is_variant: false,
        control,
        read_from: Vec::new(),
    }
}

/// Every value that the parts take, by the name of its control, with the range that the part works in.
pub(super) fn taken(stage: &Stage, files: &Recorder, kernels: &Kernels, parts: &[Found]) -> Result<HashMap<String, Parameter>, EngineError> {
    let mut found = HashMap::new();
    let Some(top) = top(stage) else { return Ok(found) };
    for prim in stage.prim(top.clone()).map_err(failed)?.filtered_subtree(PrimPredicate::DEFAULT).map_err(failed)? {
        let prim = prim.map_err(failed)?;
        if let Some(part) = parts.iter().find(|part| part.prim == *prim.path()) {
            let (Some(sheet), Some(called)) = (part.sheet(), called(prim.path(), &top)) else { continue };
            let choice = part_chosen(sheet, &part.supply(&prim, &|_| true)?.0.picks);
            for (one, about) in sheet.says(&choice).iter().flat_map(|says| says.declared.iter().zip(&says.about)).filter(|(one, _)| one.free) {
                let name = format!("{called}.{}", one.name);
                found.insert(name.clone(), declared(name, one, about, true));
            }
            continue;
        }
        let (Some(called), Some(source)) = (called(prim.path(), &top), source_of(&prim.attribute(SOURCE))) else { continue };
        let (Some(kernel), Some(text)) = (kernels.reading(&source), files.read(&source)) else { continue };
        let Ok(text) = std::str::from_utf8(&text) else { continue };
        found.extend(kernel.parameters(text).into_iter().map(|it| (format!("{called}.{}", it.name), it)));
    }
    Ok(found)
}

fn quoted(text: &str) -> String {
    literal(&ParamValue::Text(text.to_owned()))
}

/// The prim and the value that a control's name means.
fn meant<'a>(stage: &Stage, top: &Path, name: &'a str) -> Result<Option<(Prim, &'a str)>, EngineError> {
    let Some((called, name)) = name.rsplit_once('.') else { return Ok(None) };
    let path = if top.name() == Some(called) { Ok(top.clone()) } else { top.append_path(called) };
    let Ok(path) = path else { return Ok(None) };
    Ok(Some((stage.prim(path).map_err(failed)?, name)))
}

/// The variant that a value means, if it means one. A switch is a set with the variants `false` and `true`.
fn choice_of(entry: &ParameterOverride) -> Option<String> {
    match customizer::parse_value(&entry.literal)? {
        ParamValue::Text(choice) => Some(choice),
        ParamValue::Bool(flag) => Some(flag.to_string()),
        _ => None,
    }
}

/// Choose the variants that are chosen by hand, whatever order they come in: one can bring the set of another. Returns
/// what the file says of each that was chosen, by its name.
pub(super) fn choose(stage: &Stage, overrides: &[ParameterOverride]) -> Result<HashMap<String, String>, EngineError> {
    let mut written = HashMap::new();
    let Some(top) = top(stage) else { return Ok(written) };
    loop {
        let before = written.len();
        for entry in overrides {
            let Some(choice) = choice_of(entry) else { continue };
            if written.contains_key(&entry.name) {
                continue;
            }
            let Some((prim, name)) = meant(stage, &top, &entry.name)? else { continue };
            let set = prim.variant_set(name);
            let names = set.names().map_err(failed)?;
            // A choice of a part goes by its label, `M2.5`, which is no name in OpenUSD.
            let choice = if names.contains(&choice) { choice } else { datasheet::variant_name(&choice) };
            if names.contains(&choice) {
                written.insert(entry.name.clone(), quoted(&set.selection().map_err(failed)?.unwrap_or_default()));
                set.set_selection(&choice).map_err(failed)?;
            }
        }
        if written.len() == before {
            return Ok(written);
        }
    }
}

/// The choices whose variant is not there any more once all are made, because another choice took it away.
pub(super) fn stale(
    stage: &Stage,
    chosen: &HashMap<String, String>,
    overrides: &[ParameterOverride],
) -> Result<Vec<String>, EngineError> {
    let Some(top) = top(stage) else { return Ok(Vec::new()) };
    let mut stale = Vec::new();
    for entry in overrides.iter().filter(|entry| chosen.contains_key(&entry.name)) {
        let Some(choice) = choice_of(entry) else { continue };
        let Some((prim, name)) = meant(stage, &top, &entry.name)? else { continue };
        let names = prim.variant_set(name).names().map_err(failed)?;
        if !names.contains(&choice) && !names.contains(&datasheet::variant_name(&choice)) {
            stale.push(entry.name.clone());
        }
    }
    Ok(stale)
}

pub(super) fn unsettable(entry: &ParameterOverride) -> String {
    format!("“{}” cannot be set to {}", entry.name, entry.literal)
}

/// Set controls by hand. The file on disk stays as it is. Returns what could not be set.
pub(super) fn apply(stage: &Stage, overrides: &[ParameterOverride]) -> Result<Vec<String>, EngineError> {
    let Some(top) = top(stage) else { return Ok(Vec::new()) };
    let mut problems = Vec::new();
    // What a variant brings is there once it is chosen.
    let chosen = choose(stage, overrides)?;
    for entry in overrides {
        if let Some(formula) = follows(stage, &top, &entry.name)? {
            problems.push(format!("“{}” follows {formula}, so it cannot be set. Change what it follows", entry.name));
        } else if !chosen.contains_key(&entry.name) && !set(stage, &top, entry)? {
            problems.push(unsettable(entry));
        }
    }
    Ok(problems)
}

/// Whether a control says how far a joint has gone.
pub(super) fn is_position(stage: &Stage, top: &Path, name: &str) -> Result<bool, EngineError> {
    Ok(match meant(stage, top, name)? {
        Some((prim, JOINT)) => joints::can_be_set(&prim)?,
        _ => false,
    })
}

/// The formula of a control that follows others.
fn follows(stage: &Stage, top: &Path, name: &str) -> Result<Option<String>, EngineError> {
    let Some((prim, name)) = meant(stage, top, name)? else { return Ok(None) };
    Ok(driven::formula(&prim.attribute(format!("{PARAMETERS}{name}"))))
}

fn set(stage: &Stage, top: &Path, entry: &ParameterOverride) -> Result<bool, EngineError> {
    let Some(value) = customizer::parse_value(&entry.literal) else { return Ok(false) };
    let Some((prim, name)) = meant(stage, top, &entry.name)? else { return Ok(false) };
    if let (JOINT, ParamValue::Number(position)) = (name, &value)
        && joints::can_be_set(&prim)?
    {
        let attribute = prim.create_attribute(joints::POSITION, "double").map_err(failed)?;
        // In whatever type the file gave it.
        let value = match attribute.get::<Value>().map_err(failed)? {
            Some(Value::Float(_)) => Value::Float(*position as f32),
            Some(Value::Int(_)) => return Ok(false),
            _ => Value::Double(*position),
        };
        attribute.set(value).map_err(failed)?;
        return Ok(true);
    }
    let attribute = prim.attribute(format!("{PARAMETERS}{name}"));
    // In the type the attribute already has.
    let value = match (attribute.get::<Value>().map_err(failed)?, value) {
        (Some(Value::Double(_)), ParamValue::Number(n)) => Value::Double(n),
        (Some(Value::Float(_)), ParamValue::Number(n)) => Value::Float(n as f32),
        (Some(Value::Int(_)), ParamValue::Number(n)) if n.fract() == 0.0 => Value::Int(n as i32),
        (Some(Value::Bool(_)), ParamValue::Bool(b)) => Value::Bool(b),
        (Some(Value::String(_)), ParamValue::Text(text)) => Value::String(text),
        (Some(Value::Token(_)), ParamValue::Text(text)) => Value::Token(text.as_str().into()),
        (Some(Value::DoubleVec(_)), ParamValue::Vector(v)) => Value::DoubleVec(v),
        _ => return Ok(false),
    };
    attribute.set(value).map_err(failed)?;
    Ok(true)
}
