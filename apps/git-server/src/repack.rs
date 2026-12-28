//! Packs objects anew, with fresh differences between versions, where copying what is stored would leave whole copies.
//!
//! Every push brings its own pack. A file's new version is stored whole there if the push had nothing older in it, so
//! packs that are only copied together stay many times larger than they need to be.

use crate::repository::Snapshot;
use std::collections::{HashMap, HashSet};
use tau_git_engine::history::Needed;
use tau_git_engine::pack::{self, Built, Item};
use tau_git_engine::{Level, Object, ObjectId, Objects, Result};

/// A pack of `needed`, which holds no object twice. With `bases` the pack may
/// refer to those objects without holding them.
///
/// Nothing if the objects are more than `most` bytes. Then copying is the better way: it takes no time to compress and
/// no memory.
pub fn build(
    repository: &Snapshot,
    needed: &[Needed],
    bases: &HashSet<ObjectId>,
    most: usize,
) -> Result<Option<Built>> {
    let mut objects: HashMap<ObjectId, Object> = HashMap::with_capacity(needed.len());
    let mut size = 0;
    let outside = needed.iter().filter_map(|needed| needed.like).filter(|like| bases.contains(like));
    for id in needed.iter().map(|needed| needed.link.id).chain(outside) {
        if objects.contains_key(&id) {
            continue;
        }
        let object = repository.need(&id)?;
        size += object.data.len();
        if size > most {
            return Ok(None);
        }
        objects.insert(id, object);
    }
    let items: Vec<Item<'_>> = in_order(needed)
        .into_iter()
        .map(|needed| {
            let object = &objects[&needed.link.id];
            let like = needed.like.and_then(|like| Some((like, objects.get(&like)?.data.as_slice())));
            Item { id: needed.link.id, kind: object.kind, data: &object.data, like }
        })
        .collect();
    pack::build(&items, !bases.is_empty(), Level::Small).map(Some)
}

/// Puts what an object is like before it, because only what comes before can be the base of a difference. The order of
/// `needed` follows the commits' dates, which can be wrong or the same.
fn in_order(needed: &[Needed]) -> Vec<&Needed> {
    let mut left: HashMap<ObjectId, &Needed> = needed.iter().map(|needed| (needed.link.id, needed)).collect();
    let mut ordered = Vec::with_capacity(needed.len());
    for start in needed {
        let first = ordered.len();
        let mut next = Some(start.link.id);
        // Each is taken once, so this ends even if two are like each other.
        while let Some(needed) = next.and_then(|id| left.remove(&id)) {
            ordered.push(needed);
            next = needed.like;
        }
        ordered[first..].reverse();
    }
    ordered
}
