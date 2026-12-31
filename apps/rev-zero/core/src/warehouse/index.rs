//! The index of a library, `library.json`: which parts it has, at which pins, and the words each is found by.
//!
//! It is written from the datasheets when the app is built, and is not checked in. What a part takes and what fits it is not
//! in it: whoever needs that reads the datasheet, so no number stands in two places.
//!
//! ```json
//! {
//!   "schema": 1,
//!   "state": 41,
//!   "parts": {
//!     "iso-4762": {
//!       "pin": "sha256:…",
//!       "files": { "model.ts": "<64 digits>", "part.usda": "<64 digits>" },
//!       "needs": {},
//!       "name": "Socket head cap screw",
//!       "names": ["allen bolt"],
//!       "summary": "…",
//!       "category": "fasteners/screws",
//!       "standards": ["ISO 4762"],
//!       "made": "bought",
//!       "parameters": [{ "name": "thread", "about": "Thread", "labels": ["M3", "M4"] }]
//!     }
//!   }
//! }
//! ```
//!
//! `maker` stands in it only where a part has one. `needs` gives the pin of each `<library>/<part>` that the part refers to.
//!
//! Nothing here decides: names and pins are read by `protocol/part_pin.rs` and `protocol/part_lock.rs`, and what is found is in
//! `protocol/part_search.rs`.
#![allow(dead_code)] // Until something writes or reads one.

use std::collections::BTreeMap;

use serde_json::{Map, Value, json};

use crate::protocol::{PartHash, PartPin, part_hash_read, part_hash_text, part_name_fits, part_pin_read, part_pin_text};

/// What a reader of today understands.
const SCHEMA: u64 = 1;

/// One state of a library.
#[derive(Clone, Debug, PartialEq)]
pub(crate) struct Index {
    /// Rises with every change of the library, so that of two states it can be said which is newer. A pin cannot say it.
    pub state: u64,
    pub parts: BTreeMap<String, Indexed>,
}

/// One part of it.
#[derive(Clone, Debug, PartialEq)]
pub(crate) struct Indexed {
    pub pin: PartPin,
    /// The files of the package.
    pub files: BTreeMap<String, PartHash>,
    /// What it needs, by `<library>/<part>`.
    pub needs: BTreeMap<String, PartPin>,
    pub name: String,
    /// Other names that people use.
    pub names: Vec<String>,
    pub summary: String,
    /// `<kind>/<variety>`.
    pub category: String,
    pub standards: Vec<String>,
    pub maker: Option<String>,
    /// `bought`, or how it is made.
    pub made: String,
    pub parameters: Vec<IndexedParameter>,
}

#[derive(Clone, Debug, PartialEq)]
pub(crate) struct IndexedParameter {
    pub name: String,
    /// What it is, in words for a person.
    pub about: String,
    /// What its choices are called. None for a number.
    pub labels: Vec<String>,
}

impl Index {
    pub fn read(text: &str) -> Result<Self, String> {
        let whole: Value = serde_json::from_str(text).map_err(|error| format!("The index is not JSON: {error}."))?;
        if whole["schema"].as_u64() != Some(SCHEMA) {
            return Err(format!("The index has the schema {}, and this app reads {SCHEMA}.", whole["schema"]));
        }
        let state = whole["state"].as_u64().ok_or("The index does not say its state.")?;
        let parts = entries(&whole, "parts").ok_or("The index has no parts.")?.iter().map(|(id, part)| {
            let read = part_name_fits(id.as_bytes()).then(|| Indexed::read(part)).flatten();
            Ok((id.clone(), read.ok_or_else(|| format!("The index cannot be read at {id}."))?))
        });
        Ok(Self { state, parts: parts.collect::<Result<_, String>>()? })
    }

    /// The same text for the same parts, whatever the order they were found in.
    pub fn text(&self) -> String {
        let parts: Map<_, _> = self.parts.iter().map(|(id, part)| (id.clone(), part.json())).collect();
        format!("{:#}\n", json!({ "schema": SCHEMA, "state": self.state, "parts": parts }))
    }
}

impl Indexed {
    fn read(part: &Value) -> Option<Self> {
        let files = entries(part, "files")?.iter().map(|(name, hash)| {
            Some((name.clone(), part_hash_read(hash.as_str()?.as_bytes())?))
        });
        let needs = entries(part, "needs")?.iter().map(|(name, pin)| {
            let (library, id) = name.split_once('/')?;
            let fits = part_name_fits(library.as_bytes()) && part_name_fits(id.as_bytes());
            fits.then_some((name.clone(), part_pin_read(pin.as_str()?.as_bytes())?))
        });
        let parameters = part["parameters"].as_array()?.iter().map(|parameter| {
            Some(IndexedParameter {
                name: string(parameter, "name")?,
                about: string(parameter, "about")?,
                labels: strings(parameter, "labels")?,
            })
        });
        Some(Self {
            pin: part_pin_read(part["pin"].as_str()?.as_bytes())?,
            files: files.collect::<Option<_>>()?,
            needs: needs.collect::<Option<_>>()?,
            name: string(part, "name")?,
            names: strings(part, "names")?,
            summary: string(part, "summary")?,
            category: string(part, "category")?,
            standards: strings(part, "standards")?,
            maker: match part.get("maker") {
                Some(maker) => Some(maker.as_str()?.to_owned()),
                None => None,
            },
            made: string(part, "made")?,
            parameters: parameters.collect::<Option<_>>()?,
        })
    }

    fn json(&self) -> Value {
        let files: Map<_, _> = self.files.iter().map(|(name, hash)| (name.clone(), digits(&part_hash_text(*hash)))).collect();
        let needs: Map<_, _> = self.needs.iter().map(|(name, pin)| (name.clone(), digits(&part_pin_text(*pin)))).collect();
        let parameters = self.parameters.iter().map(|parameter| {
            json!({ "name": parameter.name, "about": parameter.about, "labels": parameter.labels })
        });
        let mut part = json!({
            "pin": digits(&part_pin_text(self.pin)),
            "files": files,
            "needs": needs,
            "name": self.name,
            "names": self.names,
            "summary": self.summary,
            "category": self.category,
            "standards": self.standards,
            "made": self.made,
            "parameters": parameters.collect::<Vec<_>>(),
        });
        if let Some(maker) = &self.maker {
            part["maker"] = json!(maker);
        }
        part
    }
}

fn entries<'a>(of: &'a Value, field: &str) -> Option<&'a Map<String, Value>> {
    of[field].as_object()
}

fn string(of: &Value, field: &str) -> Option<String> {
    of[field].as_str().map(str::to_owned)
}

fn strings(of: &Value, field: &str) -> Option<Vec<String>> {
    of[field].as_array()?.iter().map(|text| text.as_str().map(str::to_owned)).collect()
}

/// The letters of a hash or a pin, which are all ASCII.
fn digits(text: &[u8]) -> Value {
    Value::String(text.iter().map(|byte| char::from(*byte)).collect())
}
