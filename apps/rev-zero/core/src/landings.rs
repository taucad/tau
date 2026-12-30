//! What an agent goes by in a view that others change too: which landing last changed each file and each value, and what
//! takes a change back.
//!
//! Nothing here decides: who may write, the numbers and what is forgotten are in `protocol/landings.rs`. This keeps the names, and
//! what takes a change back is looked up in what was there before it.

use crate::engine::ProjectFile;
use crate::protocol::{landing_next, landing_takes, landings_forgotten};
use crate::scene_host::{SceneChange, SceneItem, SceneItemChange, SceneTrait, SceneValue};
use std::collections::HashMap;

/// The landings in one view.
#[derive(uniffi::Record, Clone, Debug, PartialEq, Eq)]
pub struct Landings {
    /// How many there were, with the version that it began with.
    pub revision: u64,
    /// Which of them last changed each file, by its path, and each value, by its name after a `=`.
    pub versions: HashMap<String, u64>,
    /// What each of the last ones made, the oldest first.
    pub passed: Vec<LandedVersion>,
}

#[derive(uniffi::Record, Clone, Debug, PartialEq, Eq)]
pub struct LandedVersion {
    pub version: String,
    pub revision: u64,
}

/// A view as it is when somebody begins to count.
#[uniffi::export]
pub fn landings_from(version: String, names: Vec<String>) -> Landings {
    Landings { revision: 1, versions: names.into_iter().map(|name| (name, 1)).collect(), passed: vec![LandedVersion { version, revision: 1 }] }
}

/// The same after one more, which made `version` and changed the files and values `names`. With no number left, it
/// is as if nobody had read anything.
#[uniffi::export]
pub fn landings_after(landings: Landings, version: String, names: Vec<String>) -> Landings {
    let Landings { revision, mut versions, mut passed } = landings;
    let Some(revision) = landing_next(revision) else {
        versions.clear();
        return Landings { revision, versions, passed };
    };
    versions.extend(names.into_iter().map(|name| (name, revision)));
    passed.drain(..landings_forgotten(passed.len()));
    passed.push(LandedVersion { version, revision });
    Landings { revision, versions, passed }
}

/// Which landing made a version, if it is one of the last.
#[uniffi::export]
pub fn landing_of(landings: &Landings, version: &str) -> Option<u64> {
    landings.passed.iter().rev().find(|passed| passed.version == version).map(|passed| passed.revision)
}

/// Whether files and values can be written by somebody who read what `seen` says: nobody has changed any of them since.
#[uniffi::export]
pub fn landings_take(landings: &Landings, names: Vec<String>, seen: HashMap<String, u64>) -> bool {
    landing_takes(&names.iter().map(|name| (seen.get(name).copied(), landings.versions.get(name).copied())).collect::<Vec<_>>())
}

/// What a change finds before it.
#[derive(uniffi::Record, Clone, Debug, PartialEq)]
pub struct SceneBefore {
    pub files: HashMap<String, String>,
    pub start: String,
    pub values: HashMap<String, String>,
    pub items: Vec<SceneItem>,
}

/// What takes a change of files, values and things back.
#[uniffi::export]
pub fn change_undone(change: SceneChange, before: SceneBefore) -> SceneChange {
    let SceneBefore { files, start, values, items } = before;
    SceneChange {
        files: change.files.into_iter().map(|file| ProjectFile { bytes: files.get(&file.path).map(|text| text.clone().into_bytes()), path: file.path }).collect(),
        start: change.start.map(|_| start),
        values: change.values.into_iter().map(|value| SceneValue { literal: values.get(&value.name).cloned(), name: value.name }).collect(),
        items: change
            .items
            .into_iter()
            .map(|said| {
                let item = items.iter().find(|item| item.item == said.item);
                SceneItemChange { change: former(said.change, item), item: said.item }
            })
            .collect(),
    }
}

fn former(said: SceneTrait, item: Option<&SceneItem>) -> SceneTrait {
    match said {
        SceneTrait::There { .. } => SceneTrait::There { is: item.is_some() },
        SceneTrait::Model { .. } => SceneTrait::Model { path: item.map(|item| item.model.clone()) },
        SceneTrait::Name { .. } => SceneTrait::Name { name: item.and_then(|item| item.name.clone()) },
        SceneTrait::Place { .. } => SceneTrait::Place { rows: item.and_then(|item| item.place.clone()) },
        SceneTrait::Finish { .. } => SceneTrait::Finish { finish: item.and_then(|item| item.finish.clone()) },
        SceneTrait::Value { value } => {
            let literal = item.and_then(|item| item.values.iter().find(|set| set.name == value.name)).map(|set| set.literal.clone());
            SceneTrait::Value { value: SceneValue { name: value.name, literal } }
        }
    }
}
