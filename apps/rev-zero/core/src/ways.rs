//! How each part of a model is made, from everything that says so. Nothing here decides: `protocol/way.rs` says which of it
//! counts, and is proved.

use std::collections::HashMap;

use crate::inspect::is_standard;
use crate::materials;
use crate::protocol::{Design, PART_WAYS, PartWay, way_of};

/// What a project says of how its parts are made, beside what the model itself says.
#[derive(uniffi::Record, Clone, Debug, PartialEq)]
pub struct Ways {
    pub design: Design,
    /// What the person picked for single parts, by the names that their [`Instance`](crate::Instance)s have. A model without
    /// named parts goes by an empty name.
    pub picked: HashMap<String, PartWay>,
}

impl Ways {
    /// `material` is the id of the table's row, and `None` when nobody has said or only the project knows it. `made` is what
    /// the model says.
    pub(crate) fn of(&self, name: Option<&str>, made: Option<PartWay>, material: Option<&str>) -> Option<PartWay> {
        let picked = self.picked.get(name.unwrap_or_default()).copied();
        let suits = |design| match material {
            // Nothing that flows is made, so a fluid has no row here.
            Some(id) => materials::material(id).is_some_and(|row| materials::is_made_by(design, row)),
            None => true,
        };
        way_of(picked, made, name.is_some_and(is_standard), self.design, suits)
    }
}

/// How a part of a build is made. `name`, `made` and `material` are those of its [`Instance`](crate::Instance).
#[uniffi::export]
pub fn part_way(ways: &Ways, name: Option<String>, made: Option<PartWay>, material: Option<String>) -> Option<PartWay> {
    ways.of(name.as_deref(), made, material.as_deref())
}

/// What to tell whoever wrote a word for a way that there is not.
pub(crate) fn unknown_way(word: &str) -> String {
    format!("Nothing is made by “{word}”. It can be {}", PART_WAYS.map(PartWay::word).join(", "))
}
