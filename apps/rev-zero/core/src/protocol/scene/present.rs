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

/// An item of a surface, as far as looks go.
#[derive(Clone, Debug, PartialEq, Eq, Hash)]
pub struct Watched<I, R, V> {
    pub item: I,
    /// What the last look that was taken read, with the value of each register. `None` before the first.
    pub read: Option<List<(R, V)>>,
    pub looking: bool,
}

impl<I, R, V: PartialEq> Watched<I, R, V> {
    /// What is shown no longer follows from what the surface reads. `now` is what a register reads there.
    pub fn is_stale(&self, now: impl Fn(&R) -> V) -> bool {
        self.read.as_ref().is_none_or(|read| read.iter().any(|(register, value)| now(register) != *value))
    }

    pub fn needs_look(&self, now: impl Fn(&R) -> V) -> bool {
        !self.looking && self.is_stale(now)
    }

    /// A look ends. `read` holds each register that it read, with the value from when it began. Says whether its answer is
    /// taken: only when the item still needs one. An answer that is out of date already is taken too, or an item whose
    /// value keeps changing would never show anything.
    pub fn look_ended(&mut self, read: List<(R, V)>, now: impl Fn(&R) -> V) -> bool {
        self.looking = false;
        let taken = self.is_stale(now);
        if taken {
            self.read = Some(read);
        }
        taken
    }
}

/// The surface reads another list of items. The ones that stay keep what they show, and a new one has shown nothing yet.
pub fn turn<I: Clone + PartialEq, R: Clone, V: Clone>(
    watched: &List<Watched<I, R, V>>,
    items: &List<I>,
) -> List<Watched<I, R, V>> {
    let mut next = List::new();
    for item in items.iter() {
        let before = watched.iter().find(|watched| watched.item == *item).cloned();
        next.push(before.unwrap_or_else(|| Watched { item: item.clone(), read: None, looking: false }));
    }
    next
}

/// One change of what a surface draws.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Patch<I, D> {
    Put(I, D),
    Remove(I),
}

/// What turns one drawing into another: a patch for each item that differs, and none for the others.
pub fn diff<I: Clone + PartialEq, D: Clone + PartialEq>(
    before: &List<(I, D)>,
    after: &List<(I, D)>,
) -> List<Patch<I, D>> {
    let mut patches = List::new();
    for (item, _) in before.iter() {
        if !after.iter().any(|(other, _)| other == item) {
            patches.push(Patch::Remove(item.clone()));
        }
    }
    for (item, drawing) in after.iter() {
        if !before.iter().any(|(other, old)| other == item && old == drawing) {
            patches.push(Patch::Put(item.clone(), drawing.clone()));
        }
    }
    patches
}
