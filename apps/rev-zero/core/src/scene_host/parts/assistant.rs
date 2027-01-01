//! What the assistant asks of the parts in the scene, and what its writing brings with it.
//!
//! Nothing here decides: `warehouse/door.rs` reads what is asked and writes what is told, and `parts.rs` plans a change.

use super::*;
use crate::warehouse::door::{self, Door, Wanted};

/// What the assistant is told of parts.
#[derive(uniffi::Enum, Clone, Debug, PartialEq, Eq)]
pub enum PartsTold {
    /// As JSON.
    Found { json: String },
    Refused { told: String },
}

/// A part that is about to be placed as a thing of the scene.
#[derive(uniffi::Enum, Clone, Debug, PartialEq)]
pub enum PartsReady {
    /// The thing shows `path` and has these `values`. `files` go into the same change: the copies that the project lacks, and its list
    /// of parts.
    Ready { path: String, files: Vec<ProjectFile>, values: Vec<SceneValue> },
    /// Nothing changes. It says every reason, for the assistant.
    Refused { told: String },
}

/// Whether a file is the project's list of parts or belongs to a copy from a library, where only the core writes.
#[uniffi::export]
pub fn is_parts_copy(path: String) -> bool {
    crate::reads::resolve(&path, "").is_some_and(|path| is_copy(&path))
}

impl Owner {
    /// A change with the parts that it is the first to name, or as it is where it names none. What was missing before stays so.
    fn with_parts(&self, version: &str, with: SceneChange) -> Option<Result<SceneChange, PartsRefusal>> {
        let missing = |page: &Page| door::missing(page, &uses(&self.title, page));
        let (before, after) = (self.laid_over(version, nothing())?, self.laid_over(version, with.clone())?);
        if !door::brings(&missing(&before), &missing(&after)) {
            return Some(Ok(with));
        }
        self.plan_parts(version, &PartsWish::Take { parts: Vec::new() }, with, self.shelf.library.as_deref())
    }

    /// What the assistant can be told of parts, as a version has them.
    fn door(&self, version: &str) -> Option<Door> {
        Some(Door { library: self.shelf.library.clone(), project: Arc::new(self.laid_over(version, nothing())?) })
    }
}

#[uniffi::export]
impl SceneHost {
    /// The same change with the parts that it is the first to name, which come from the library with it. The assistant's writing goes
    /// through this, so that a file that names a part never lands without the part.
    pub fn change_with_parts(&self, version: String, change: SceneChange) -> Option<PartsPlanned> {
        Some(match self.owner().with_parts(&version, change)? {
            Ok(change) => {
                let read = if change.files.iter().any(|file| file.path == LOCK) { vec![SceneThing::File { path: LOCK.to_owned() }] } else { Vec::new() };
                PartsPlanned::Change { change, read }
            }
            Err(refusal) => PartsPlanned::Refused { refusal },
        })
    }

    /// What the tool `find_part` answers for its input in JSON, about the library and this version of the project.
    pub fn find_part(&self, version: String, input: String) -> PartsTold {
        let refused = |told| PartsTold::Refused { told };
        match Wanted::read(&input) {
            Err(told) => refused(told),
            Ok(Wanted::Part(wanted)) => {
                let door = self.owner().door(&version);
                match door.ok_or_else(|| "This version is gone.".to_owned()).and_then(|door| door.describe(&wanted)) {
                    Ok(told) => PartsTold::Found { json: told.to_string() },
                    Err(told) => refused(told),
                }
            }
            Ok(Wanted::Parts { query, category, standard, limit }) => {
                let found = self.find_parts(query, category, standard, limit.map(|limit| u32::try_from(limit).unwrap_or(u32::MAX)));
                let owner = self.owner();
                let indices: Vec<&Index> = owner.shelf.library.iter().map(|library| &library.index).chain(owner.shelf.of_project.values()).collect();
                let about = |part: &str| {
                    let (library, id) = part.split_once('/')?;
                    indices.iter().find(|index| index.library == library)?.parts.get(id)
                };
                let found = found.iter().filter_map(|found| Some(door::found(&found.part, about(&found.part)?, found.is_held)?)).collect::<Vec<_>>();
                if owner.shelf.library.is_none() && found.is_empty() {
                    return refused("There is no library of parts here at this moment. Go on without it.".to_owned());
                }
                PartsTold::Found { json: door::answers(found, &indices).to_string() }
            }
        }
    }

    /// What places a part as a thing of the scene, from `{ "part", "set" }` in JSON. What it is set to is checked first, so what comes
    /// of this fits. Where it stands is for whoever places it.
    pub fn part_to_place(&self, version: String, input: String) -> PartsReady {
        let refused = |told| PartsReady::Refused { told };
        let gone = || refused("This version is gone.".to_owned());
        let Some(door) = self.owner().door(&version) else { return gone() };
        let (part, values) = match door.values(&input) {
            Ok(placed) => placed,
            Err(told) => return refused(told),
        };
        let (path, mut owner) = (door::file_of(&part), self.owner());
        let item = item_text(Item(owner.name()));
        let says = |change| SceneItemChange { item: item.clone(), change };
        let items = vec![says(SceneTrait::There { is: true }), says(SceneTrait::Model { path: Some(path.clone()) })];
        match owner.with_parts(&version, SceneChange { items, ..nothing() }) {
            None => gone(),
            Some(Err(refusal)) => refused(refusal.told),
            Some(Ok(change)) => {
                let values = values.into_iter().map(|(name, literal)| SceneValue { name, literal: Some(literal) });
                PartsReady::Ready { path, files: change.files, values: values.collect() }
            }
        }
    }
}
