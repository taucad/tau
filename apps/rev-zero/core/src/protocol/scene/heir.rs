//! When the first item is taken away: the next one takes its place, and the project starts with its file from then on.

use super::types::*;

/// Where the first item keeps what the next one says of `property`. It shows the file that the project starts in, and is
/// there while there is one, so that is said by the starting file.
pub fn moves_up(property: Property) -> Register {
    match property {
        Property::Model | Property::There => Register::Start,
        Property::Place | Property::Material | Property::Name => Register::Property { item: Item::FIRST, property },
    }
}
