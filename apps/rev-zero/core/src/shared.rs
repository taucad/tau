//! What a project shares with other devices and with Tau, in Tau's own files: `tau.json`, and one file with the values set
//! over a model's own (`.tau/parameters`). Tau's readers refuse a field they do not know, so nothing is added to either.
//!
//! What such a file holds that Rev0 has no use for stays in it when it is written again.

use openrscad_syntax::customizer::ParamValue;
use serde_json::{Map, Value, json};

use crate::source::{self, ParameterOverride};

const SCHEMA: &str = "https://tau.new/schemas/tau-v1.json";
/// The longest name `tau.json` may hold, in the units JavaScript counts.
const LONGEST_NAME: usize = 200;

/// A file of values with none in it, which is the same as no file.
pub(crate) const NO_VALUES: &str = r#"{"activeGroup":"default","groups":{"default":{"values":{}}}}"#;

/// What `tau.json` says about a project.
#[derive(uniffi::Record, Clone, Debug, PartialEq)]
pub struct Manifest {
    pub name: String,
    /// The file the model starts in. A project of Tau's can have none yet.
    pub start: Option<String>,
}

/// The file of values, and those it cannot hold.
#[derive(uniffi::Record, Clone, Debug, PartialEq)]
pub struct SharedValues {
    /// `None` when there is nothing to keep in one.
    pub file: Option<Vec<u8>>,
    /// Not plain values. No model takes them either, and they stay on this device.
    pub apart: Vec<ParameterOverride>,
}

/// Where the values for the model that starts in a file are.
#[uniffi::export]
pub fn values_path(start: String) -> String {
    format!(".tau/parameters/{start}.json")
}

/// `None` when it is not a manifest, or names a file outside the project.
#[uniffi::export]
pub fn read_manifest(bytes: Vec<u8>) -> Option<Manifest> {
    let manifest = object(&bytes)?;
    if manifest.get("$schema")?.as_str()? != SCHEMA {
        return None;
    }
    let name = manifest.get("name")?.as_str()?.to_owned();
    let start = match manifest.get("assets").and_then(|assets| assets.get("main")) {
        None => None,
        Some(main) => Some(main.get("entryPath")?.as_str().filter(|path| is_inside(path))?.to_owned()),
    };
    Some(Manifest { name, start })
}

/// `tau.json` with this name and start. `before` is the file as it is.
#[uniffi::export]
pub fn write_manifest(name: String, start: String, before: Option<Vec<u8>>) -> Vec<u8> {
    let mut manifest = before.filter(|bytes| read_manifest(bytes.clone()).is_some()).and_then(|bytes| object(&bytes)).unwrap_or_else(|| {
        let mut new = Map::new();
        new.insert("$schema".into(), SCHEMA.into());
        new.insert("name".into(), "".into());
        new.insert("description".into(), "".into());
        new.insert("tags".into(), json!([]));
        new.insert("assets".into(), json!({}));
        new
    });
    let mut units = 0;
    let short: String = name
        .chars()
        .take_while(|character| {
            units += character.len_utf16();
            units <= LONGEST_NAME
        })
        .collect();
    manifest.insert("name".into(), short.into());
    let assets = manifest.entry("assets").or_insert_with(|| json!({}));
    if let Some(main) = assets.get_mut("main").and_then(Value::as_object_mut) {
        main.insert("entryPath".into(), start.into());
    } else {
        *assets = json!({ "main": { "entryPath": start } });
    }
    text(&Value::Object(manifest))
}

/// The values in force, as literals, by name. `None` when it is not a file of values.
#[uniffi::export]
pub fn read_values(bytes: Vec<u8>) -> Option<Vec<ParameterOverride>> {
    let record = object(&bytes)?;
    let group = record.get("groups")?.get(record.get("activeGroup")?.as_str()?)?;
    let values = group.get("values")?.as_object()?;
    let mut found: Vec<ParameterOverride> = values
        .iter()
        .filter(|(name, _)| !is_converted(group, name))
        .filter_map(|(name, value)| Some(ParameterOverride { name: name.clone(), literal: source::literal(&plain(value)?) }))
        .collect();
    found.sort_by(|one, other| one.name.cmp(&other.name));
    Some(found)
}

/// The file with exactly these values. `before` is the file as it is.
#[uniffi::export]
pub fn write_values(values: Vec<ParameterOverride>, before: Option<Vec<u8>>) -> SharedValues {
    let mut apart = Vec::new();
    let mut plain_ones = Vec::new();
    for entry in values {
        // Tau's numbers have an end, and OpenSCAD's need not.
        match source::json(&entry.literal).and_then(|json| serde_json::from_str::<Value>(&json).ok()) {
            Some(value) => plain_ones.push((entry.name, whole(value))),
            None => apart.push(entry),
        }
    }
    let mut record = before.filter(|bytes| read_values(bytes.clone()).is_some()).and_then(|bytes| object(&bytes)).unwrap_or_else(|| {
        let mut new = Map::new();
        new.insert("activeGroup".into(), "default".into());
        new.insert("groups".into(), json!({ "default": { "values": {} } }));
        new
    });
    let active = record.get("activeGroup").and_then(Value::as_str).unwrap_or("default").to_owned();
    let mut is_empty = false;
    if let Some(groups) = record.get_mut("groups").and_then(Value::as_object_mut) {
        let is_only = groups.len() == 1;
        if let Some(group) = groups.get_mut(&active).and_then(Value::as_object_mut) {
            // Those that Rev0 did not show stay, unless one of the same name was set here.
            let as_it_is = Value::Object(group.clone());
            let mut next: Vec<(String, Value)> = as_it_is
                .get("values")
                .and_then(Value::as_object)
                .into_iter()
                .flatten()
                .filter(|(name, value)| (plain(value).is_none() || is_converted(&as_it_is, name)) && !plain_ones.iter().any(|(other, _)| other == *name))
                .map(|(name, value)| (name.clone(), value.clone()))
                .collect();
            // A value from here is in the model's own unit.
            for claims in ["units", "sourceUnits"] {
                if let Some(units) = group.get_mut(claims).and_then(Value::as_object_mut) {
                    units.retain(|pointer, _| !is_converted(&as_it_is, &name_at(pointer)) || !plain_ones.iter().any(|(name, _)| *name == name_at(pointer)));
                }
                if group.get(claims).and_then(Value::as_object).is_some_and(Map::is_empty) {
                    group.shift_remove(claims);
                }
            }
            next.extend(plain_ones);
            next.sort_by(|one, other| one.0.cmp(&other.0));
            is_empty = is_only && next.is_empty() && group.len() == 1;
            group.insert("values".into(), Value::Object(next.into_iter().collect()));
        }
    }
    SharedValues { file: (!is_empty).then(|| text(&Value::Object(record))), apart }
}

pub(crate) fn object(bytes: &[u8]) -> Option<Map<String, Value>> {
    match serde_json::from_slice(bytes) {
        Ok(Value::Object(object)) => Some(object),
        _ => None,
    }
}

/// As Tau writes JSON: two spaces, and a line break at the end.
pub(crate) fn text(value: &Value) -> Vec<u8> {
    let mut text = format!("{value:#}");
    text.push('\n');
    text.into_bytes()
}

/// A path that Tau takes too: written the shortest way, and not out of the project.
fn is_inside(path: &str) -> bool {
    !path.contains(['\0', '\\']) && path.split('/').all(|name| !name.is_empty() && name != "." && name != "..")
}

/// The value as one of a model's own kinds. Tau's can be lists of anything.
fn plain(value: &Value) -> Option<ParamValue> {
    match value {
        Value::Bool(value) => Some(ParamValue::Bool(*value)),
        Value::Number(value) => value.as_f64().map(ParamValue::Number),
        Value::String(value) => Some(ParamValue::Text(value.clone())),
        Value::Array(items) => items.iter().map(Value::as_f64).collect::<Option<_>>().map(ParamValue::Vector),
        Value::Null | Value::Object(_) => None,
    }
}

/// Without a fraction where there is none, as JavaScript writes it.
fn whole(value: Value) -> Value {
    match value {
        Value::Number(number) => match number.as_f64() {
            Some(float) if float.fract() == 0.0 && float.abs() < 9_007_199_254_740_992.0 => (float as i64).into(),
            _ => Value::Number(number),
        },
        Value::Array(items) => items.into_iter().map(whole).collect(),
        other => other,
    }
}

/// Whether the number is in a unit somebody chose, and only a kernel that knows it can read it.
fn is_converted(group: &Value, name: &str) -> bool {
    group.get("sourceUnits").and_then(Value::as_object).is_some_and(|units| units.keys().any(|pointer| name_at(pointer) == name))
}

/// The name of the value that a JSON pointer names. A deeper one belongs to the value it is in.
fn name_at(pointer: &str) -> String {
    pointer.trim_start_matches('/').split('/').next().unwrap_or_default().replace("~1", "/").replace("~0", "~")
}
