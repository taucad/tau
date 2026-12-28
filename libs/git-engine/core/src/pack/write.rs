use super::entry::LONGEST;
use super::{Base, HEAD, Pack, Row, TAIL, find_many, head, similar, write_entry, write_index};
use crate::id::sha1;
use crate::{Error, Kind, Level, ObjectId, Result, Sha1, delta, zlib};
use rayon::prelude::*;
use std::collections::HashMap;

/// An object to put in a new pack.
#[derive(Clone, Copy)]
pub struct Item<'a> {
    pub id: ObjectId,
    pub kind: Kind,
    pub data: &'a [u8],
    /// An older object it probably resembles, such as the version before of the same file, and that one's content.
    pub like: Option<(ObjectId, &'a [u8])>,
}

/// A new pack and its index.
pub struct Built {
    pub pack: Vec<u8>,
    pub index: Vec<u8>,
    /// The pack's own hash, which names its files.
    pub hash: [u8; 20],
}

/// Git's own bound. A longer chain makes the newest version slow to read.
const DEEPEST: u32 = 50;

/// Packs new objects. In a `thin` pack a delta's base may be left out when `like` names it: right for a push to someone
/// who has it, wrong for a pack that is stored. `items` holds no object twice.
pub fn build(items: &[Item<'_>], thin: bool, level: Level) -> Result<Built> {
    let count = u32::try_from(items.len()).map_err(|_| Error::TooLarge("objects in a pack"))?;
    // A base comes before its deltas, so no circle can form.
    let mut places: HashMap<ObjectId, usize> = HashMap::with_capacity(items.len());
    let mut depths: Vec<u32> = Vec::with_capacity(items.len());
    let mut bases = Vec::with_capacity(items.len());
    let all: HashMap<&ObjectId, ()> = items.iter().map(|item| (&item.id, ())).collect();
    let compared: Vec<_> = items
        .iter()
        .map(|item| {
            let is_content = matches!(item.kind, Kind::Blob | Kind::Tree);
            let has_like = item.like.is_some_and(|(id, _)| thin || all.contains_key(&id));
            (item.id, is_content.then_some(item.data), !has_like)
        })
        .collect();
    let similar = similar::find(&compared);
    for (at, item) in items.iter().enumerate() {
        let inside = |base: usize| (depths[base] < DEEPEST).then(|| (Some(base), depths[base] + 1));
        let base = match item.like {
            Some((id, _)) if thin && !all.contains_key(&id) => Some((None, 1)),
            Some((id, _)) => places.get(&id).and_then(|&base| inside(base)),
            None => None,
        };
        let base = base.or_else(|| similar[at].filter(|&base| items[base].kind == item.kind).and_then(inside));
        depths.push(base.map_or(0, |(_, depth)| depth));
        bases.push(base.map(|(base, _)| base));
        places.insert(item.id, at);
    }
    let packed: Vec<(bool, u64, Vec<u8>)> = items
        .par_iter()
        .zip(&bases)
        .map(|(item, base)| {
            let base = base.and_then(|base| base.map_or(item.like.map(|(_, data)| data), |at| Some(items[at].data)));
            squeeze(item.data, base, level)
        })
        .collect();

    let mut pack =
        Vec::with_capacity(HEAD + TAIL + packed.iter().map(|(.., data)| data.len() + LONGEST).sum::<usize>());
    pack.extend_from_slice(&head(count));
    let mut rows: Vec<Row> = Vec::with_capacity(items.len());
    for (at, (is_delta, size, data)) in packed.iter().enumerate() {
        let start = pack.len();
        let base = match (is_delta, bases[at], items[at].like) {
            (true, Some(Some(base)), _) => Base::Back(start as u64 - rows[base].offset),
            (true, Some(None), Some((id, _))) => Base::Named(id),
            _ => Base::None(items[at].kind),
        };
        let mut buffer = [0; LONGEST];
        let end = write_entry(base, *size, &mut buffer);
        pack.extend_from_slice(&buffer[..end]);
        pack.extend_from_slice(data);
        rows.push(Row { id: items[at].id, crc: crc32fast::hash(&pack[start..]), offset: start as u64, kind: None });
    }
    let hash = sha1(&[&pack]);
    pack.extend_from_slice(&hash);
    let index = write_index(&mut rows, &hash)?;
    Ok(Built { pack, index, hash })
}

/// The shorter of a delta and the object itself: whether it is a delta, its inflated size, and its compressed bytes.
fn squeeze(data: &[u8], base: Option<&[u8]>, level: Level) -> (bool, u64, Vec<u8>) {
    let delta = base.and_then(|base| delta::encode(base, data, data.len() / 2));
    let small = delta.map(|delta| {
        let mut out = Vec::new();
        zlib::deflate(&delta, level, &mut out);
        (true, delta.len() as u64, out)
    });
    match small {
        // Text rarely compresses to less than an eighth, so there is no need to try.
        Some(small) if small.1 <= data.len() as u64 / 8 => small,
        small => {
            let mut out = Vec::new();
            zlib::deflate(data, level, &mut out);
            small.filter(|small| small.2.len() < out.len()).unwrap_or((false, data.len() as u64, out))
        }
    }
}

/// Which objects of the stored packs to send or keep.
pub enum Choice<'a> {
    /// All of them.
    All,
    /// These. A delta whose base is not among them stays a delta if `other_side_has` says so, and else is sent whole.
    Only { ids: &'a [ObjectId], other_side_has: &'a (dyn Fn(&ObjectId) -> bool + Sync) },
}

/// Makes one pack out of stored ones by copying their compressed bytes, for an answer to a fetch or to tidy up.
///
/// `out` gets the pack in order, in slices as long as possible. An object that is in several packs is taken from the
/// first. Returns the index and the pack's hash.
pub fn join<D: AsRef<[u8]> + Sync>(
    packs: &[&Pack<D>],
    choice: &Choice<'_>,
    mut out: impl FnMut(&[u8]),
) -> Result<(Vec<u8>, [u8; 20])> {
    let mut chosen: Vec<ObjectId> = match choice {
        Choice::All => packs.iter().flat_map(|pack| pack.index().ids()).collect(),
        Choice::Only { ids, .. } => ids.to_vec(),
    };
    chosen.par_sort_unstable();
    chosen.dedup();
    let count = u32::try_from(chosen.len()).map_err(|_| Error::TooLarge("objects in a pack"))?;
    let places = find_many(packs.iter().map(|pack| pack.index()), &chosen);
    // For each pack, the rows to take from it.
    let mut taken: Vec<Vec<usize>> = packs.iter().map(|pack| Vec::with_capacity(pack.index().len())).collect();
    for (id, place) in chosen.iter().zip(&places) {
        let place = place.ok_or(Error::Missing(*id))?;
        taken[place.index].push(place.row);
    }

    use sha1::Digest;
    let mut hash = sha1::Sha1::new();
    let mut written = 0u64;
    let mut send = |bytes: &[u8]| {
        hash.update(bytes);
        out(bytes);
        written += bytes.len() as u64;
        written
    };
    let mut at = send(&head(count));
    let mut rows = Vec::with_capacity(chosen.len());
    for (pack, taken) in packs.iter().zip(taken) {
        if taken.is_empty() {
            continue;
        }
        let bytes = pack.bytes();
        let index = pack.index();
        let is_whole = taken.len() == index.len();
        // Everything in the pack in the order it lies there, so that each entry's end is the next one's start.
        let mut order: Vec<(u64, u32)> =
            (0..index.len()).map(|row| Ok((index.offset(row)?, row as u32))).collect::<Result<_>>()?;
        order.par_sort_unstable();
        let last = (bytes.len() - TAIL) as u64;
        if order.first().is_none_or(|&(first, _)| first != HEAD as u64)
            || order.last().is_some_and(|&(at, _)| at >= last)
        {
            return Err(Error::Malformed("pack index"));
        }
        if is_whole {
            // Distances between entries do not change, so the bytes are right as they are.
            rows.extend(order.iter().map(|&(offset, row)| Row {
                id: index.id(row as usize),
                crc: index.crc(row as usize),
                offset: offset - HEAD as u64 + at,
                kind: None,
            }));
            at = send(&bytes[HEAD..last as usize]);
            continue;
        }
        let mut is_taken = vec![false; index.len()];
        taken.iter().for_each(|&row| is_taken[row] = true);
        // Where each taken entry of this pack starts in the new one.
        let mut moved: HashMap<u64, u64> = HashMap::with_capacity(taken.len());
        for (step, &(offset, row)) in order.iter().enumerate() {
            let row = row as usize;
            if !is_taken[row] {
                continue;
            }
            let end = order.get(step + 1).map_or(last, |&(next, _)| next);
            let id = index.id(row);
            let (base, size, data) = pack.entry(offset)?;
            let data =
                data.get(..(end as usize).saturating_sub(bytes.len() - TAIL - data.len())).ok_or(Error::Truncated)?;
            let base = match base {
                Base::Back(distance) => {
                    let from = offset.checked_sub(distance).ok_or(Error::Malformed("delta base"))?;
                    match moved.get(&from) {
                        Some(&from) => Base::Back(at - from),
                        None => {
                            let place = order.binary_search_by_key(&from, |&(offset, _)| offset);
                            let place = place.map_err(|_| Error::Malformed("delta base"))?;
                            Base::Named(index.id(order[place].1 as usize))
                        }
                    }
                }
                other => other,
            };
            let may_stay = match (base, choice) {
                (Base::Named(base), Choice::Only { other_side_has, .. }) => {
                    chosen.binary_search(&base).is_ok() || other_side_has(&base)
                }
                _ => true,
            };
            let mut whole = Vec::new();
            let (base, size, data) = if may_stay {
                (base, size, data)
            } else {
                let object = pack.read_at(offset)?.checked(&id, Sha1::Fast)?;
                zlib::deflate(&object.data, Level::Fast, &mut whole);
                (Base::None(object.kind), object.data.len() as u64, &whole[..])
            };
            let mut buffer = [0; LONGEST];
            let head = write_entry(base, size, &mut buffer);
            let mut crc = crc32fast::Hasher::new();
            crc.update(&buffer[..head]);
            crc.update(data);
            rows.push(Row { id, crc: crc.finalize(), offset: at, kind: None });
            moved.insert(offset, at);
            send(&buffer[..head]);
            at = send(data);
        }
    }
    let hash: [u8; 20] = hash.finalize().into();
    out(&hash);
    Ok((write_index(&mut rows, &hash)?, hash))
}
