//! What a person can change in an assembly without editing it.
//!
//! An assembly offers the values its own file sets on its parts, with the range and the choices
//! the part's model gives them, and its variants. A value the file leaves to the part is not
//! offered, so the author decides what matters by writing it down. Joints are offered too, over
//! the range of their limits.
//!
//! A control is named after its prim and its value: `Core.cell`, or `Top/Cap.port_height`. The
//! prim that holds everything goes by its own name, as in `HeatExchanger.view`.

use std::collections::{BTreeSet, HashMap};

use openrscad_syntax::customizer::{self, ParamValue};
use openusd::pcp::SpecSiteRecord;
use openusd::sdf::Path;
use openusd::usd::{Prim, PrimPredicate, Stage};
use openusd::vt::Value;

use super::mapper::{self, PARAMETERS, SOURCE};
use super::{driven, failed, joints, source_of};
use crate::engine::EngineError;
use crate::reads::{Files as _, Kernels, Recorder};
use crate::source::{Parameter, ParameterChoice, ParameterControl, ParameterOverride, literal};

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
    for joint in joints::list(stage)?.0 {
        let (Some(called), Some((min, max))) = (called(&joint.path, &top), joint.range()) else { continue };
        let prim = stage.prim(joint.path.clone()).map_err(failed)?;
        let position = joints::position(&prim)?;
        found.push(Parameter {
            name: format!("{called}.{JOINT}"),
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

/// Every value that the parts take, by the name of its control, with the range that the part works in.
pub(super) fn taken(stage: &Stage, files: &Recorder, kernels: &Kernels) -> Result<HashMap<String, Parameter>, EngineError> {
    let mut found = HashMap::new();
    let Some(top) = top(stage) else { return Ok(found) };
    for prim in stage.prim(top.clone()).map_err(failed)?.filtered_subtree(PrimPredicate::DEFAULT).map_err(failed)? {
        let prim = prim.map_err(failed)?;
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

/// Choose the variants that are chosen by hand, whatever order they come in: one can bring the set of another. Returns
/// what the file says of each that was chosen, by its name.
pub(super) fn choose(stage: &Stage, overrides: &[ParameterOverride]) -> Result<HashMap<String, String>, EngineError> {
    let mut written = HashMap::new();
    let Some(top) = top(stage) else { return Ok(written) };
    loop {
        let before = written.len();
        for entry in overrides {
            let Some(ParamValue::Text(choice)) = customizer::parse_value(&entry.literal) else { continue };
            if written.contains_key(&entry.name) {
                continue;
            }
            let Some((prim, name)) = meant(stage, &top, &entry.name)? else { continue };
            let set = prim.variant_set(name);
            if set.names().map_err(failed)?.contains(&choice) {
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
        let Some(ParamValue::Text(choice)) = customizer::parse_value(&entry.literal) else { continue };
        let Some((prim, name)) = meant(stage, &top, &entry.name)? else { continue };
        if !prim.variant_set(name).names().map_err(failed)?.contains(&choice) {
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

/// The formula of a control that follows others.
fn follows(stage: &Stage, top: &Path, name: &str) -> Result<Option<String>, EngineError> {
    let Some((prim, name)) = meant(stage, top, name)? else { return Ok(None) };
    Ok(driven::formula(&prim.attribute(format!("{PARAMETERS}{name}"))))
}

fn set(stage: &Stage, top: &Path, entry: &ParameterOverride) -> Result<bool, EngineError> {
    let Some(value) = customizer::parse_value(&entry.literal) else { return Ok(false) };
    let Some((prim, name)) = meant(stage, top, &entry.name)? else { return Ok(false) };
    if let (JOINT, ParamValue::Number(position)) = (name, &value)
        && joints::list(stage)?.0.iter().any(|joint| joint.path == *prim.path() && joint.range().is_some())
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
