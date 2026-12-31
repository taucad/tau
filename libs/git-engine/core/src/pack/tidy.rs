use super::{Built, Item, Pack, build};
use crate::history::{Shallow, missing};
use crate::{Error, Level, Limits, Object, ObjectId, Objects, Result};
use rayon::prelude::*;
use std::collections::{HashMap, HashSet};
use std::sync::atomic::{AtomicU64, Ordering::Relaxed};

/// Makes one small pack out of stored ones by working out the deltas again, along history.
///
/// [`super::join`] is faster and copies what is stored. But a pack that came from one save holds its files whole, so
/// many of those together say the same thing many times. This writes each file once, and then what changed.
///
/// The result holds every object of `packs` and no other, whether history leads to it or not. `store` is the whole
/// repository, `tips` its newest versions, and `known` older ones whose history is not in `packs`, to save looking
/// there. Everything is in memory at once: over [`Limits::kept_bytes`], inflated, this is refused, and `join` is right.
pub fn tidy<D: AsRef<[u8]> + Sync>(
    store: &dyn Objects,
    packs: &[&Pack<D>],
    tips: &[ObjectId],
    known: &[ObjectId],
    level: Level,
    limits: &Limits,
) -> Result<Built> {
    let all: HashSet<ObjectId> = packs.iter().flat_map(|pack| pack.index().ids()).collect();
    // Oldest first, each with the older file at the same path.
    let mut order: Vec<(ObjectId, Option<ObjectId>)> = missing(store, tips, known, &Shallow::default())?
        .into_iter()
        .map(|needed| (needed.link.id, needed.like))
        .filter(|(id, _)| all.contains(id))
        .collect();
    let reached: HashSet<ObjectId> = order.iter().map(|(id, _)| *id).collect();
    let mut others: Vec<ObjectId> = all.difference(&reached).copied().collect();
    others.sort_unstable();
    order.extend(others.into_iter().map(|id| (id, None)));

    let total = AtomicU64::new(0);
    let objects: Vec<Object> = order
        .par_iter()
        .map(|(id, _)| {
            let object = packs.iter().find_map(|pack| pack.read(id).transpose()).ok_or(Error::Missing(*id))??;
            let size = object.data.len() as u64;
            if total.fetch_add(size, Relaxed) + size > limits.kept_bytes as u64 {
                return Err(Error::TooLarge("packs to tidy"));
            }
            Ok(object)
        })
        .collect::<Result<_>>()?;
    let places: HashMap<ObjectId, usize> = order.iter().enumerate().map(|(at, (id, _))| (*id, at)).collect();
    let items: Vec<Item<'_>> = order
        .iter()
        .zip(&objects)
        .map(|((id, like), object)| {
            let like = like.and_then(|like| places.get(&like).map(|&at| (like, &objects[at].data[..])));
            Item { id: *id, kind: object.kind, data: &object.data, like }
        })
        .collect();
    build(&items, false, level)
}
