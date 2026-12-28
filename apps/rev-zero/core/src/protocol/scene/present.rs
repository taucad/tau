//! What a surface reads of a version, and what it has to look at.

use super::list::List;
use super::types::*;

/// The items of a version, from the registers that are set in it: the first item while the project has a starting file, and
/// every other one that is there. They come in one order, the first in front and the others by name, so the same items are
/// the same list whichever way a scene came to them. No file is read for it.
pub fn items(set: &List<Register>) -> List<Item> {
    let mut items = List::new();
    for register in set.iter() {
        let item = match register {
            Register::Start => Item::FIRST,
            Register::Property { item, property: Property::There } if *item != Item::FIRST => *item,
            _ => continue,
        };
        let mut place = 0;
        while items.get(place).is_some_and(|there| *there < item) {
            place += 1;
        }
        if items.get(place) != Some(&item) {
            items.insert(place, item);
        }
    }
    items
}
