//! What the assistant's tools call: finding a part, from JSON to JSON, and placing one with its choices and values as one
//! change of the scene.
//!
//! Nothing here decides: what is found is in `protocol/part_search.rs`, whether the values fit in `protocol/part_datasheet.rs`,
//! which copy of a part counts in `protocol/part_door.rs` and what the project then holds in `protocol/part_plan.rs`. Everything
//! told here is for the assistant and has the names that a person never reads (docs/decisions/warehouse.md, D738).

use std::collections::BTreeSet;
use std::sync::Arc;

use serde_json::{Map, Value, json};

use super::datasheet::{self, DATASHEET, Sheet, Used};
use super::index::{Index, Indexed};
use super::json::{self, Use};
use super::store::{Library, Lock, PartUse, Tree, faults, own_needs, package_of};
use crate::protocol::{PART_CODE, PartName as _, PartShelf, part_is_brought, part_shelf};

/// What `find_part` is asked.
#[derive(Clone, Debug, PartialEq)]
pub enum Wanted {
    /// The parts that answer a question.
    Parts { query: String, category: Option<String>, standard: Option<String>, limit: Option<usize> },
    /// All about one, and the text that places it in an assembly with these choices and values.
    Part(Box<Use>),
}

const FIELDS: [&str; 4] = ["query", "category", "standard", "limit"];

impl Wanted {
    pub fn read(input: &str) -> Result<Self, String> {
        let asked: Value = serde_json::from_str(input).map_err(|error| format!("This is not JSON: {error}."))?;
        // A field that is there and empty was meant to be left out.
        let asked = filled(asked);
        if asked.get("part").is_some() {
            return Ok(Self::Part(Box::new(used_from(asked, None)?)));
        }
        if let Some(other) = asked.as_object().and_then(|fields| fields.keys().find(|key| !FIELDS.contains(&key.as_str()))) {
            return Err(format!("{other} goes with a part. Name the part too, or give a query."));
        }
        let word = |field: &str| match &asked[field] {
            Value::Null => Ok(None),
            Value::String(text) => Ok(Some(text.clone())),
            _ => Err(format!("{field} is not a text.")),
        };
        let limit = match &asked["limit"] {
            Value::Null => None,
            limit => Some(limit.as_u64().and_then(|limit| usize::try_from(limit).ok()).ok_or("limit is not a whole number.")?),
        };
        let query = word("query")?.ok_or("Say what is wanted with query, or name one part with part.")?;
        Ok(Self::Parts { query, category: word("category")?, standard: word("standard")?, limit })
    }
}

/// Without the fields that hold nothing.
fn filled(mut of: Value) -> Value {
    if let Some(fields) = of.as_object_mut() {
        fields.retain(|_, value| match value {
            Value::Null => false,
            Value::String(text) => !text.trim().is_empty(),
            Value::Object(inside) => !inside.is_empty(),
            _ => true,
        });
    }
    of
}

/// A use of a part from what a tool was given. One without a name is called after its part.
fn used_from(mut asked: Value, name: Option<&str>) -> Result<Use, String> {
    if let Some(fields) = asked.as_object_mut() {
        let part = fields.get("part").and_then(Value::as_str).and_then(|part| part.rsplit('/').next()).unwrap_or_default();
        let called = name.map_or_else(|| prim_name(part), str::to_owned);
        fields.entry("name").or_insert_with(|| json!(called));
    }
    Use::read(&asked)
}

/// `Iso_4762` for `iso-4762`, which a prim can be called.
fn prim_name(part: &str) -> String {
    let mut letters = part.chars().map(|letter| if letter.is_ascii_alphanumeric() { letter } else { '_' });
    let first = letters.next().map(|letter| letter.to_ascii_uppercase()).unwrap_or('_');
    let name: String = std::iter::once(first).chain(letters).collect();
    if first.is_ascii_digit() { format!("_{name}") } else { name }
}

/// Where the parts are that the assistant can be told of: the app's library, and one state of the project.
pub struct Door {
    pub library: Option<Arc<Library>>,
    pub project: Arc<dyn Tree + Send + Sync>,
}

/// A part, and whose copy of it that is.
pub struct Told {
    pub sheet: Sheet,
    pub is_held: bool,
}

impl Door {
    /// The datasheet of the copy that counts.
    pub fn sheet(&self, part: &str) -> Result<Told, String> {
        let lock = Lock::of(&*self.project).map_err(|name| format!("The project's list of parts cannot be read at {name}."))?;
        let is_held = lock.lines.iter().any(|line| line.name == part);
        let offered = self.library.as_ref().filter(|library| library.offers(part));
        let place = format!("{part}/{DATASHEET}");
        let sheet = match (part_shelf(is_held, offered.is_some()), offered) {
            (Some(PartShelf::Project), _) => {
                let project = Arc::clone(&self.project);
                datasheet::open(&place, move |file| project.read(&format!("parts/{file}")))
            }
            (Some(PartShelf::Library), Some(library)) => {
                let library = Arc::clone(library);
                datasheet::open(&place, move |file| library.file(file))
            }
            _ => return Err(format!("There is no part {part}. Search for one with query.")),
        };
        Ok(Told { sheet: sheet.map_err(|reason| format!("unreadable {part}: {reason}"))?, is_held })
    }

    /// All about a part with these choices, and what places it in an assembly or keeps it from fitting.
    pub fn describe(&self, wanted: &Use) -> Result<Value, String> {
        let Told { sheet, is_held } = self.sheet(&wanted.part)?;
        let sets = sheet.sets();
        let picks: Vec<_> = wanted.set.iter().filter(|(name, _)| sets.iter().any(|(set, _)| set.name == *name)).cloned().collect();
        // With a choice that is not there it is told as it comes, and why is among the faults.
        let mut told = json::datasheet(&wanted.part, &sheet, &picks)
            .or_else(|| json::datasheet(&wanted.part, &sheet, &[]))
            .ok_or_else(|| format!("unreadable {}", wanted.part))?;
        told["held"] = json!(is_held);
        match wanted.usda(&sheet) {
            Ok(text) => told["usda"] = json!(text),
            Err(faults) => told["refused"] = json!(faults),
        }
        Ok(told)
    }

    /// The values that a thing of the scene has to have for a part to be as asked, by the names of its parameters, or every reason
    /// why it cannot be so.
    ///
    /// Nothing stands around a thing of the scene, so there is nothing that a value of it could follow.
    pub fn values(&self, input: &str) -> Result<(String, Vec<(String, String)>), String> {
        let asked: Value = serde_json::from_str(input).map_err(|error| format!("This is not JSON: {error}."))?;
        let wanted = used_from(filled(asked), None)?;
        if !wanted.follows.is_empty() {
            let names = wanted.follows.iter().map(|(name, _)| name.as_str()).collect::<Vec<_>>().join(", ");
            return Err(format!("{names} can follow a formula only inside an assembly, where there are sizes to follow. Give find_part the same part, set and follows, and put the text it answers into the assembly."));
        }
        let Told { sheet, is_held } = self.sheet(&wanted.part)?;
        let values: Vec<_> = wanted.set.iter().map(|(name, value)| (name.clone(), datasheet::literal(value).unwrap_or_else(|| "undef".to_owned()))).collect();
        // Held against its datasheet in the way that the build does it afterwards.
        let (supply, notes) = datasheet::supply_of_values(&sheet, &values);
        let checked: Used = datasheet::used(wanted.name, wanted.part.clone(), &sheet, supply, &notes, Vec::new());
        if !checked.faults.is_empty() {
            return Err(checked.faults.iter().map(|fault| fault.told.as_str()).collect::<Vec<_>>().join("; "));
        }
        let wrong = if is_held { faults(&*self.project, &[]) } else { Vec::new() };
        match wrong.into_iter().find(|fault| fault.part == wanted.part) {
            Some(fault) => Err(fault.told),
            None => Ok((wanted.part, values)),
        }
    }
}

/// A part that answers a question, in the words of an index. What the part sets by itself is not in it. Code that only other parts
/// read is nothing to place, and is not told of.
pub fn found(part: &str, about: &Indexed, is_held: bool) -> Option<Value> {
    if about.made == PART_CODE {
        return None;
    }
    let whole = about.json();
    let fields = ["name", "summary", "category", "made", "standard", "maker", "parameters", "mates"];
    let mut told: Map<_, _> = Map::from_iter([("part".to_owned(), json!(part))]);
    told.extend(fields.into_iter().filter_map(|field| Some((field.to_owned(), whole.get(field)?.clone()))));
    told.retain(|_, value| value.as_array().is_none_or(|all| !all.is_empty()));
    told.insert("held".to_owned(), json!(is_held));
    Some(told.into())
}

/// The answer to a question. Where nothing answers it has the kinds that there are.
pub fn answers(found: Vec<Value>, indices: &[&Index]) -> Value {
    if !found.is_empty() {
        return json!({ "parts": found });
    }
    let categories: BTreeSet<&str> = indices.iter().flat_map(|index| index.parts.values()).map(|part| part.category.as_str()).collect();
    json!({ "parts": [], "categories": categories })
}

/// The packages that a project has placed, or that its own parts name, and does not hold.
pub fn missing(tree: &dyn Tree, uses: &[PartUse]) -> BTreeSet<String> {
    let lock = Lock::of(tree).unwrap_or_default();
    let needs = own_needs(tree).into_iter().flat_map(|(_, needs)| needs);
    let named: BTreeSet<String> = uses.iter().map(|one| one.part.clone()).chain(needs).filter(|name| !name.is_own()).collect();
    named.into_iter().filter(|name| !lock.lines.iter().any(|line| line.name == *name)).collect()
}

/// Whether a change after which `after` is missing has to bring parts with it.
pub fn brings(before: &BTreeSet<String>, after: &BTreeSet<String>) -> bool {
    after.iter().any(|name| part_is_brought(true, false, before.contains(name)))
}

/// The file that a thing of the scene shows to be this part.
pub fn file_of(part: &str) -> String {
    let path = format!("parts/{part}/{DATASHEET}");
    debug_assert!(package_of(&path).is_some());
    path
}
