//! How each part of a model is made, from everything that says so. Nothing here decides: `protocol/way.rs` says which of it
//! counts, and is proved.

use std::collections::HashMap;

use crate::inspect::is_standard;
use crate::materials;
use crate::bom::file::{piece_name, row_name, selector};
use crate::protocol::{BomAbout, Design, PART_WAYS, PartWay, bom_said, way_of};

/// What a project says of how its parts are made, beside what the model itself says.
#[derive(uniffi::Record, Clone, Debug, PartialEq)]
pub struct Ways {
    pub design: Design,
    /// What the project's file says of single pieces and of rows of them ([`bom_picks`](crate::bom_picks)), by what it is about,
    /// such as `piece:/Lid`. A model without named parts goes by an empty name.
    pub picked: HashMap<String, PartWay>,
}

impl Ways {
    /// What was picked for a piece: for itself, and without that for its row.
    pub(crate) fn pick(&self, name: Option<&str>, within: Option<&str>) -> Option<PartWay> {
        if self.picked.is_empty() {
            return None;
        }
        let name = piece_name(name.unwrap_or_default(), within);
        let of = |about, name: &str| self.picked.get(&selector(about, name)).copied();
        bom_said(&of(BomAbout::Piece, &name), &of(BomAbout::Row, &row_name(&name)))
    }

    /// How a piece is made. `within` is what its own file calls it, where an assembly takes all of that file as one part.
    /// `material` is the id of the table's row, and `None` when nobody has said or only the project knows it. `made` is what
    /// the model says.
    pub(crate) fn of(&self, name: Option<&str>, within: Option<&str>, made: Option<PartWay>, material: Option<&str>) -> Option<PartWay> {
        let picked = self.pick(name, within);
        let suits = |design| match material {
            // Nothing that flows is made, so a fluid has no row here.
            Some(id) => materials::material(id).is_some_and(|row| materials::is_made_by(design, row)),
            None => true,
        };
        way_of(picked, made, name.is_some_and(is_standard), self.design, suits)
    }
}

/// How a part of a build is made. `name`, `within`, `made` and `material` are those of its [`Instance`](crate::Instance).
#[uniffi::export]
pub fn part_way(ways: &Ways, name: Option<String>, within: Option<String>, made: Option<PartWay>, material: Option<String>) -> Option<PartWay> {
    ways.of(name.as_deref(), within.as_deref(), made, material.as_deref())
}

/// What the project says of how a part is made, where it does.
#[uniffi::export]
pub fn part_pick(ways: &Ways, name: Option<String>, within: Option<String>) -> Option<PartWay> {
    ways.pick(name.as_deref(), within.as_deref())
}

/// What to tell whoever wrote a word for a way that there is not.
pub(crate) fn unknown_way(word: &str) -> String {
    format!("Nothing is made by “{word}”. It can be {}", PART_WAYS.map(PartWay::word).join(", "))
}
