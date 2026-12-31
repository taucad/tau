//! The index of a library, `library.json`: which parts it has, at which pins, and what a search and a list show of each.
//!
//! It is written from the datasheets when the app is built, and is not checked in. Whether a value fits is not asked here but of
//! the datasheet, because the ends of a size can hang on a choice.
//!
//! ```json
//! {
//!   "schema": 1,
//!   "library": "rev0",
//!   "number": 41,
//!   "parts": {
//!     "iso-4762": {
//!       "pin": "sha256:…",
//!       "files": { "model.ts": "<64 digits>", "part.usda": "<64 digits>" },
//!       "needs": {},
//!       "name": "Socket head cap screw",
//!       "summary": "…",
//!       "category": "fasteners/screws",
//!       "made": "bought",
//!       "words": ["allen bolt"],
//!       "standard": ["ISO 4762"],
//!       "designation": "ISO 4762 - {thread} x {length}",
//!       "parameters": [
//!         { "name": "thread", "doc": "Thread size", "type": "string", "set": true, "labels": ["M3", "M4"] },
//!         { "name": "length", "doc": "Length under the head", "type": "double", "unit": "mm", "choices": [5, 6, 8] }
//!       ],
//!       "mates": [{ "name": "Seat", "kind": "seat" }]
//!     }
//!   }
//! }
//! ```
//!
//! What a part does not have is left out: a `maker`, a `designation`, and of a parameter its `unit`, `least`, `most`, `step`,
//! `choices`, `labels` and `inside`, the variant set that its own lies in. `null` is read as left out.
//!
//! Nothing here decides: names and pins are read by `protocol/part_pin.rs` and `protocol/part_lock.rs`, and what is found is in
//! `protocol/part_search.rs`.

use std::collections::BTreeMap;

use serde_json::{Map, Value, json};
use sha2::{Digest as _, Sha256};

use super::datasheet::{Sheet, number, text as said};
use crate::protocol::{part_hash_read, part_hash_text, part_name_ok, part_pin_read, part_pin_text};
pub use crate::protocol::{PartHash, PartPin};

/// What a reader of today understands.
const SCHEMA: u64 = 1;

/// One state of a library.
#[derive(Clone, Debug, PartialEq)]
pub struct Index {
    /// What the library is called in `parts/`.
    pub library: String,
    /// Rises with every state of the library: the app's build number, for the app's own. A pin cannot say which is newer.
    pub number: u64,
    pub parts: BTreeMap<String, Indexed>,
}

/// One part of it.
#[derive(Clone, Debug, PartialEq)]
pub struct Indexed {
    pub pin: PartPin,
    /// The files of the package.
    pub files: BTreeMap<String, PartHash>,
    /// What it needs, by `<library>/<part>`.
    pub needs: BTreeMap<String, PartPin>,
    pub name: String,
    pub summary: String,
    /// `<kind>/<variety>`.
    pub category: String,
    /// A way of making by its word in `protocol/way.rs`, or `code` for a package that only others read.
    pub made: String,
    /// Other names that people use.
    pub words: Vec<String>,
    pub standard: Vec<String>,
    pub maker: Option<String>,
    /// How it is written on an order, with a parameter's name in braces where its label or value goes.
    pub designation: Option<String>,
    pub parameters: Vec<IndexedParameter>,
    pub mates: Vec<IndexedMate>,
}

#[derive(Clone, Debug, PartialEq)]
pub struct IndexedParameter {
    pub name: String,
    /// What it is, in words for a person.
    pub doc: String,
    /// `double`, `int`, `bool` or `string`, as in the datasheet.
    pub kind: String,
    /// Whether it is a variant set, so that it is chosen and not typed.
    pub set: bool,
    /// The set that this one lies inside.
    pub inside: Option<String>,
    /// What the choices of a set are called.
    pub labels: Vec<String>,
    pub unit: Option<String>,
    pub least: Option<f64>,
    pub most: Option<f64>,
    pub step: Option<f64>,
    /// The numbers there are, where not every one between the ends is.
    pub choices: Vec<f64>,
}

/// A place where another thing meets the part.
#[derive(Clone, Debug, PartialEq)]
pub struct IndexedMate {
    pub name: String,
    pub kind: String,
}

impl Index {
    pub fn read(text: &str) -> Result<Self, String> {
        let whole: Value = serde_json::from_str(text).map_err(|error| format!("The index is not JSON: {error}."))?;
        if whole["schema"].as_u64() != Some(SCHEMA) {
            return Err(format!("The index has the schema {}, and this app reads {SCHEMA}.", whole["schema"]));
        }
        let library = string(&whole, "library").filter(|name| part_name_ok(name.as_bytes()));
        let library = library.ok_or("The index does not say which library it is of.")?;
        let number = whole["number"].as_u64().ok_or("The index does not say its number.")?;
        let parts = whole["parts"].as_object().ok_or("The index has no parts.")?.iter().map(|(id, part)| {
            let read = part_name_ok(id.as_bytes()).then(|| Indexed::read(part)).flatten();
            Ok((id.clone(), read.ok_or_else(|| format!("The index cannot be read at {id}."))?))
        });
        Ok(Self { library, number, parts: parts.collect::<Result<_, String>>()? })
    }

    /// The same text for the same parts, whatever the order they were found in.
    pub fn text(&self) -> String {
        let parts: Map<_, _> = self.parts.iter().map(|(id, part)| (id.clone(), part.json())).collect();
        format!("{:#}\n", json!({ "schema": SCHEMA, "library": self.library, "number": self.number, "parts": parts }))
    }
}

impl Indexed {
    /// What the index says of a part with this datasheet, these files and these needs.
    pub fn of(sheet: &Sheet, files: BTreeMap<String, PartHash>, needs: BTreeMap<String, PartPin>) -> Option<Self> {
        let all = sheet.all();
        // A name can hang on a choice. The list shows the one of the part as it is.
        let own = sheet.own()?;
        let sets = sheet.sets();
        let mut parameters: Vec<IndexedParameter> = Vec::new();
        for (parameter, about) in all.iter().flat_map(|says| says.declared.iter().zip(&says.about)) {
            let set = sets.iter().find(|(set, _)| set.name == parameter.name);
            if set.is_none() && !parameter.free {
                continue;
            }
            let (least, most) = (parameter.least.map(number), parameter.most.map(number));
            if let Some(known) = parameters.iter_mut().find(|known| known.name == parameter.name) {
                // The ends can hang on a choice too. These are the widest.
                known.least = known.least.zip(least).map(|(a, b)| a.min(b));
                known.most = known.most.zip(most).map(|(a, b)| a.max(b));
                continue;
            }
            parameters.push(IndexedParameter {
                name: parameter.name.clone(),
                doc: about.doc.clone(),
                kind: about.kind.clone(),
                set: set.is_some(),
                inside: set.and_then(|(_, inside)| inside.clone()),
                labels: set.map(|(set, _)| set.labels.iter().map(said).collect()).unwrap_or_default(),
                unit: about.unit.as_ref().map(|(word, _)| word.clone()),
                least,
                most,
                step: parameter.step.map(number),
                choices: parameter.among.iter().flatten().copied().map(number).collect(),
            });
        }
        Some(Self {
            pin: pin(&files, &needs),
            files,
            needs,
            name: own.name.clone(),
            summary: own.summary.clone(),
            category: own.category.clone(),
            made: own.made.clone(),
            words: own.words.clone(),
            standard: own.standard.clone(),
            maker: own.maker.clone(),
            designation: own.designation.clone(),
            parameters,
            mates: own.mates.iter().map(|mate| IndexedMate { name: mate.name.clone(), kind: mate.kind.clone() }).collect(),
        })
    }

    fn read(part: &Value) -> Option<Self> {
        let files = part["files"].as_object()?.iter().map(|(name, hash)| {
            Some((name.clone(), part_hash_read(hash.as_str()?.as_bytes())?))
        });
        let needs = part["needs"].as_object()?.iter().map(|(name, pin)| {
            let (library, id) = name.split_once('/')?;
            let fits = part_name_ok(library.as_bytes()) && part_name_ok(id.as_bytes());
            fits.then_some((name.clone(), part_pin_read(pin.as_str()?.as_bytes())?))
        });
        Some(Self {
            pin: part_pin_read(part["pin"].as_str()?.as_bytes())?,
            files: files.collect::<Option<_>>()?,
            needs: needs.collect::<Option<_>>()?,
            name: string(part, "name")?,
            summary: string(part, "summary")?,
            category: string(part, "category")?,
            made: string(part, "made")?,
            words: list(part, "words", text)?,
            standard: list(part, "standard", text)?,
            maker: maybe(part, "maker", text)?,
            designation: maybe(part, "designation", text)?,
            parameters: list(part, "parameters", IndexedParameter::read)?,
            mates: list(part, "mates", |mate| Some(IndexedMate { name: string(mate, "name")?, kind: string(mate, "kind")? }))?,
        })
    }

    fn json(&self) -> Value {
        let files: Map<_, _> = self.files.iter().map(|(name, hash)| (name.clone(), digits(&part_hash_text(*hash)))).collect();
        let needs: Map<_, _> = self.needs.iter().map(|(name, pin)| (name.clone(), digits(&part_pin_text(*pin)))).collect();
        let mates = self.mates.iter().map(|mate| json!({ "name": mate.name, "kind": mate.kind }));
        there(json!({
            "pin": digits(&part_pin_text(self.pin)),
            "files": files,
            "needs": needs,
            "name": self.name,
            "summary": self.summary,
            "category": self.category,
            "made": self.made,
            "words": self.words,
            "standard": self.standard,
            "maker": self.maker,
            "designation": self.designation,
            "parameters": self.parameters.iter().map(IndexedParameter::json).collect::<Vec<_>>(),
            "mates": mates.collect::<Vec<_>>(),
        }))
    }
}

/// The hash of a file of a package.
pub fn hash(bytes: &[u8]) -> PartHash {
    PartHash(Sha256::digest(bytes).into())
}

/// The pin of a package: the hash of a line for each file and each need, in the order of the names (D703).
pub fn pin(files: &BTreeMap<String, PartHash>, needs: &BTreeMap<String, PartPin>) -> PartPin {
    let files = files.iter().map(|(name, hash)| (name.clone(), *hash));
    let needs = needs.iter().map(|(name, pin)| (format!("@{name}"), pin.0));
    let lines: BTreeMap<String, PartHash> = files.chain(needs).collect();
    let mut listing = Vec::new();
    for (name, hash) in lines {
        listing.extend(part_hash_text(hash));
        listing.extend(format!("  {name}\n").bytes());
    }
    PartPin(hash(&listing))
}

impl IndexedParameter {
    fn read(of: &Value) -> Option<Self> {
        Some(Self {
            name: string(of, "name")?,
            doc: string(of, "doc")?,
            kind: string(of, "type")?,
            set: maybe(of, "set", Value::as_bool)?.unwrap_or(false),
            inside: maybe(of, "inside", text)?,
            labels: maybe(of, "labels", |labels| each(labels, text))?.unwrap_or_default(),
            unit: maybe(of, "unit", text)?,
            least: maybe(of, "least", Value::as_f64)?,
            most: maybe(of, "most", Value::as_f64)?,
            step: maybe(of, "step", Value::as_f64)?,
            choices: maybe(of, "choices", |choices| each(choices, Value::as_f64))?.unwrap_or_default(),
        })
    }

    fn json(&self) -> Value {
        there(json!({
            "name": self.name,
            "doc": self.doc,
            "type": self.kind,
            "set": self.set.then_some(true),
            "inside": self.inside,
            "labels": (!self.labels.is_empty()).then_some(&self.labels),
            "unit": self.unit,
            "least": self.least,
            "most": self.most,
            "step": self.step,
            "choices": (!self.choices.is_empty()).then_some(&self.choices),
        }))
    }
}

/// Without the fields that hold nothing.
fn there(mut of: Value) -> Value {
    if let Some(fields) = of.as_object_mut() {
        fields.retain(|_, value| !value.is_null());
    }
    of
}

fn text(of: &Value) -> Option<String> {
    of.as_str().map(str::to_owned)
}

fn string(of: &Value, field: &str) -> Option<String> {
    text(&of[field])
}

fn each<T>(of: &Value, read: impl Fn(&Value) -> Option<T>) -> Option<Vec<T>> {
    of.as_array()?.iter().map(read).collect()
}

fn list<T>(of: &Value, field: &str, read: impl Fn(&Value) -> Option<T>) -> Option<Vec<T>> {
    each(&of[field], read)
}

/// `Some(None)` for a field that is not there, and `None` for one that cannot be read.
fn maybe<T>(of: &Value, field: &str, read: impl Fn(&Value) -> Option<T>) -> Option<Option<T>> {
    match &of[field] {
        Value::Null => Some(None),
        value => read(value).map(Some),
    }
}

/// The letters of a hash or a pin, which are all ASCII.
fn digits(text: &[u8]) -> Value {
    Value::String(text.iter().map(|byte| char::from(*byte)).collect())
}
