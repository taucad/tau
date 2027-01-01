//! Lets a USD layer point at any model a kernel reads, as if it were a USD file.
//!
//! OpenUSD asks for an asset by path and reads what comes back. For `core.scad` we answer with a
//! small layer made on the spot: one prim that names the model and declares the values it takes.
//!
//! ```usda
//! def Xform "Model"
//! {
//!     custom asset tau:part:source = @/core.scad@
//!     custom double tau:part:params:width = 80
//! }
//! ```
//!
//! From there everything is ordinary USD. The prim that points at the model can set
//! `tau:part:params:width`, a variant can switch it, and a stronger layer can override it. No
//! geometry is made here, and nothing is written to disk.

use std::fmt::Write as _;
use std::io::{self, Cursor};
use std::sync::Arc;

use openrscad_syntax::customizer::{self, ParamValue};
use openusd::ar::{Asset, ResolvedPath, Resolver};
use openusd::vt::Value;

use super::scripts::{Scripts, is_script};
use crate::reads::{Files, Kernels, Recorder, folder, resolve};
use crate::protocol::units::ModelUnit;
use crate::protocol::{PartValue, part_for_model};
use crate::source::{Parameter, ParameterControl, ParameterOverride, literal};
use crate::warehouse::datasheet::{self, Used};
use crate::warehouse::seal::IN_PROJECT;

pub(super) const SOURCE: &str = "tau:part:source";
pub(super) const PARAMETERS: &str = "tau:part:params:";
/// Endings that USD reads itself, and that of a circuit's script, which gives a layer when it is run ([`super::scripts`]).
pub(super) const LAYERS: &[&str] = if cfg!(feature = "scripts") { &["usda", "usdc", "usd", "usdz", "tsx"] } else { &["usda", "usdc", "usd", "usdz"] };
/// Added to a model's path to say that the layer is ours. USD picks its reader by the ending.
const MAPPED: &str = "#model.usda";

pub(crate) fn is_layer(path: &str) -> bool {
    LAYERS.iter().any(|known| known.eq_ignore_ascii_case(ending(path)))
}

pub(super) fn ending(path: &str) -> &str {
    path.rsplit_once('.').map_or("", |(_, ending)| ending)
}

/// Finds and opens the assets a stage names, among the project's files only.
pub(super) struct Mapper {
    pub files: Recorder,
    pub kernels: Kernels,
    pub scripts: Scripts,
}

/// The project's path inside a resolved one.
pub(super) fn project_path(resolved: &str) -> &str {
    resolved.strip_suffix(MAPPED).unwrap_or(resolved).trim_start_matches('/')
}

struct Bytes(Cursor<Vec<u8>>);

impl io::Read for Bytes {
    fn read(&mut self, buffer: &mut [u8]) -> io::Result<usize> {
        self.0.read(buffer)
    }
}

impl io::Seek for Bytes {
    fn seek(&mut self, to: io::SeekFrom) -> io::Result<u64> {
        self.0.seek(to)
    }
}

impl Asset for Bytes {
    fn size(&self) -> io::Result<u64> {
        Ok(self.0.get_ref().len() as u64)
    }
}

impl Resolver for Mapper {
    fn create_identifier(&self, path: &str, anchor: Option<&ResolvedPath>) -> String {
        let anchor = anchor.map(|anchor| anchor.to_string()).unwrap_or_default();
        let from = if path.starts_with('/') { "" } else { folder(project_path(&anchor)) };
        // A path that leaves the project names nothing, and must not come back in as something else.
        resolve(path, from).map_or_else(String::new, |path| format!("/{path}"))
    }

    fn resolve(&self, path: &str) -> Option<ResolvedPath> {
        let key = project_path(path);
        self.files.digest(key)?;
        // A part's model in a language that nobody here reads has a layer too, so the part can still say what else builds it.
        let mapped = is_script(key) || !is_layer(key) && (self.kernels.reading(key).is_some() || key.starts_with(IN_PROJECT));
        Some(ResolvedPath::new(format!("/{key}{}", if mapped { MAPPED } else { "" })))
    }

    fn resolve_for_new_asset(&self, _path: &str) -> Option<ResolvedPath> {
        None
    }

    fn open_asset(&self, resolved: &ResolvedPath) -> io::Result<Box<dyn Asset>> {
        let resolved = resolved.to_string();
        let key = project_path(&resolved);
        let bytes: Arc<[u8]> = self.files.read(key).ok_or(io::ErrorKind::NotFound)?;
        let bytes = match self.kernels.reading(key) {
            _ if !resolved.ends_with(MAPPED) => bytes.to_vec(),
            _ if is_script(key) => self.scripts.layer(key, &self.files).into_bytes(),
            Some(kernel) => {
                let text = std::str::from_utf8(&bytes).map_err(|_| io::ErrorKind::InvalidData)?;
                layer(key, &kernel.parameters(text)).into_bytes()
            }
            None => layer(key, &[]).into_bytes(),
        };
        Ok(Box::new(Bytes(Cursor::new(bytes))))
    }

    fn modification_timestamp(&self, _path: &str, _resolved: &ResolvedPath) -> Option<std::time::SystemTime> {
        None
    }
}

/// The layer that stands for a model file.
fn layer(path: &str, parameters: &[Parameter]) -> String {
    let mut out = format!(
        "#usda 1.0\n(\n    defaultPrim = \"Model\"\n)\n\ndef Xform \"Model\"\n{{\n    custom asset {SOURCE} = @/{path}@\n"
    );
    for parameter in parameters {
        if let Some(declared) = declaration(&parameter.name, &parameter.literal) {
            // Writing to a string cannot fail.
            let _ = writeln!(out, "    {declared}");
        }
    }
    out.push_str("}\n");
    out
}

/// `custom double tau:part:params:width = 80`. `None` for a name or value USD cannot hold, such as
/// `$fn`.
pub(super) fn declaration(name: &str, literal: &str) -> Option<String> {
    let mut letters = name.chars();
    let starts = letters.next().is_some_and(|c| c.is_ascii_alphabetic() || c == '_');
    if !starts || !letters.all(|c| c.is_ascii_alphanumeric() || c == '_') {
        return None;
    }
    let (kind, value) = match customizer::parse_value(literal)? {
        ParamValue::Number(n) => ("double", n.to_string()),
        ParamValue::Bool(b) => ("bool", b.to_string()),
        // USD reads the same escapes as OpenSCAD in a quoted string.
        ParamValue::Text(_) => ("string", literal.to_owned()),
        ParamValue::Vector(v) => {
            let numbers: Vec<String> = v.iter().map(f64::to_string).collect();
            ("double[]", format!("[{}]", numbers.join(", ")))
        }
    };
    Some(format!("custom {kind} {PARAMETERS}{name} = {value}"))
}

/// A value from a USD attribute, as a parameter takes it.
pub(super) fn parameter_value(value: &Value) -> Option<ParamValue> {
    fn numbers<T: Copy + Into<f64>>(values: &[T]) -> Option<ParamValue> {
        Some(ParamValue::Vector(values.iter().map(|v| (*v).into()).collect()))
    }
    match value {
        Value::Double(v) => Some(ParamValue::Number(*v)),
        // Through text, so 0.1 in single precision stays 0.1.
        Value::Float(v) => v.to_string().parse().ok().map(ParamValue::Number),
        Value::Int(v) => Some(ParamValue::Number(f64::from(*v))),
        Value::Bool(v) => Some(ParamValue::Bool(*v)),
        Value::String(v) => Some(ParamValue::Text(v.clone())),
        Value::Token(v) => Some(ParamValue::Text(v.to_string())),
        Value::DoubleVec(v) => numbers(v),
        Value::FloatVec(v) => numbers(v),
        Value::IntVec(v) => numbers(v),
        Value::Vec2d(v) => numbers(&<[f64; 2]>::from(*v)),
        Value::Vec3d(v) => numbers(&<[f64; 3]>::from(*v)),
        Value::Vec4d(v) => numbers(&<[f64; 4]>::from(*v)),
        Value::Vec2f(v) => numbers(&<[f32; 2]>::from(*v)),
        Value::Vec3f(v) => numbers(&<[f32; 3]>::from(*v)),
        Value::Vec4f(v) => numbers(&<[f32; 4]>::from(*v)),
        _ => None,
    }
}

/// The values a prim sets that differ from the model's own, and what is wrong with the others.
///
/// Values equal to the model's own are left out, so every use of a model as it is shares one plan.
pub(super) fn overrides(
    declared: &[Parameter],
    values: impl IntoIterator<Item = (String, Value)>,
) -> (Vec<ParameterOverride>, Vec<String>) {
    let (mut overrides, mut problems) = (Vec::new(), Vec::new());
    for (name, value) in values {
        let Some(parameter) = declared.iter().find(|parameter| parameter.name == name) else {
            problems.push(format!("has no value called “{name}”"));
            continue;
        };
        match parameter_value(&value) {
            Some(value) if fits(parameter, &value) => {
                let literal = literal(&value);
                if literal != parameter.literal {
                    overrides.push(ParameterOverride { name, literal });
                }
            }
            _ => problems.push(format!("cannot take what was given for “{name}”")),
        }
    }
    overrides.sort_by(|a, b| a.name.cmp(&b.name));
    (overrides, problems)
}

/// What a model of a part from the warehouse is given: the checked value of every parameter that it takes. `own` are values that
/// the part writes for this model alone. A parameter of the part that the model does not take is nothing to tell.
///
/// A model counts in millimetres and degrees, whatever unit the datasheet has (D473).
pub(super) fn given(declared: &[Parameter], used: &Used, own: &[(String, Value)]) -> (Vec<ParameterOverride>, Vec<String>) {
    let held = |one: &Parameter| {
        let held = used.resolved.iter().find(|held| held.name == one.name)?;
        let unit = held.unit.as_deref().and_then(datasheet::unit);
        let first = |unit: ModelUnit| ModelUnit::ALL.into_iter().find(|other| other.quantity() == unit.quantity() && other.size() == (1, 1));
        let value = match part_for_model(unit, one.unit.or_else(|| unit.and_then(first)), &held.value) {
            Some(PartValue::Number(ticks)) => Value::Double(datasheet::number(ticks)),
            Some(PartValue::Flag(flag)) => Value::Bool(flag),
            Some(PartValue::Text(text)) => Value::String(text),
            // What no parameter takes, which is told like any other.
            Some(PartValue::Nothing) | None => Value::ValueBlock,
        };
        Some((one.name.clone(), value))
    };
    let of_part = declared.iter().filter(|one| own.iter().all(|(name, _)| *name != one.name)).filter_map(held);
    overrides(declared, of_part.chain(own.iter().cloned()))
}

/// Whether a layer is one that stands for a model.
pub(super) fn is_mapped(layer: &str) -> bool {
    layer.ends_with(MAPPED)
}

fn fits(parameter: &Parameter, value: &ParamValue) -> bool {
    match (&parameter.control, value) {
        (ParameterControl::Number | ParameterControl::Slider { .. }, ParamValue::Number(_))
        | (ParameterControl::Toggle, ParamValue::Bool(_))
        | (ParameterControl::Text { .. }, ParamValue::Text(_)) => true,
        (ParameterControl::Choice { options }, value) => options.iter().any(|o| o.literal == literal(value)),
        (ParameterControl::Vector { length }, ParamValue::Vector(v)) => v.len() == *length as usize,
        _ => false,
    }
}
