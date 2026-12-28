use super::entry::LONGEST;
use super::{Base, HEAD, Row, TAIL, count, head, split_entry, write_entry, write_index};
use crate::id::sha1;
use crate::object::{self, Link};
use crate::{Error, Kind, Level, Limits, ObjectId, Objects, Result, Sha1, delta, zlib};
use rayon::prelude::*;
use std::borrow::Cow;
use std::collections::{HashMap, HashSet};
use std::sync::atomic::{AtomicU64, AtomicUsize, Ordering::Relaxed};
use std::sync::{Mutex, OnceLock};

/// Takes in a pack that arrived over the network: names every object, checks it, and writes the index.
pub struct Ingest<'a> {
    pub limits: Limits,
    pub sha1: Sha1,
    /// Whether to refuse what [`object::check`] refuses. A server does; a client that opens an old repository may not.
    pub strict: bool,
    /// Where the bases of a thin pack are looked for. Without it, a thin pack is refused.
    pub bases: Option<&'a dyn Objects>,
}

/// One object of the pack, while its content is in memory.
#[derive(Clone, Copy, Debug)]
pub struct Seen<'a> {
    pub id: ObjectId,
    pub kind: Kind,
    pub data: &'a [u8],
}

/// A pack that may be stored.
pub struct Ingested<'a> {
    /// The bytes as they came, or with the bases of a thin pack added.
    pub pack: Cow<'a, [u8]>,
    pub index: Vec<u8>,
    /// The pack's own hash, which names its files.
    pub hash: [u8; 20],
    /// How many objects it holds.
    pub objects: usize,
    /// Everything its objects refer to that is not in it, by name. The receiver has to have each, of that kind, or the
    /// history has a hole.
    pub outside: Vec<Link>,
}

struct Entry {
    start: usize,
    /// Where the compressed data starts and ends.
    data: usize,
    end: usize,
    size: usize,
    base: Base,
}

/// What is known about an entry once it is resolved.
#[derive(Default)]
struct Slot {
    name: OnceLock<(ObjectId, Kind)>,
    /// The entry's own data, inflated: an object, or a delta.
    kept: OnceLock<Vec<u8>>,
}

/// Compressed data has a two-byte head and a four-byte tail, and an entry a head of at least one byte.
const SMALLEST_ENTRY: usize = 8;
/// How much is inflated before it is handed to another core to be hashed.
const BATCH: usize = 1 << 20;
/// How much may wait for another core. With one core, or slow ones, the reader hashes for itself.
const WAITING: usize = 16 << 20;

impl Ingest<'_> {
    /// Reads the whole pack once. `see` gets every object, from several threads and in no order, and can refuse it.
    pub fn run<'p>(&self, pack: &'p [u8], see: impl Fn(Seen<'_>) -> Result<()> + Sync) -> Result<Ingested<'p>> {
        let objects = count(pack)?;
        let body = &pack[..pack.len() - TAIL];
        if objects > self.limits.objects {
            return Err(Error::TooLarge("objects in a pack"));
        }
        if objects as usize > (body.len() - HEAD) / SMALLEST_ENTRY {
            return Err(Error::Truncated);
        }
        let links = Links::default();
        let mut slots = Vec::new();
        slots.resize_with(objects as usize, Slot::default);
        let work = Work { ingest: self, body, see: &see, links: &links, slots: &slots, total: AtomicU64::new(0) };
        let (entries, hash) = rayon::join(|| work.scan(), || sha1(&[body]));
        let entries = entries?;
        if hash != pack[body.len()..] {
            return Err(Error::WrongHash);
        }
        let added = work.resolve(&entries)?;
        self.finish(pack, hash, &entries, &slots, added, links)
    }

    fn finish<'p>(
        &self,
        pack: &'p [u8],
        mut hash: [u8; 20],
        entries: &[Entry],
        slots: &[Slot],
        added: Vec<(ObjectId, Kind, Vec<u8>)>,
        links: Links,
    ) -> Result<Ingested<'p>> {
        let mut rows: Vec<Row> = entries
            .par_iter()
            .zip(slots)
            .map(|(entry, slot)| {
                let &(id, kind) = slot.name.get().expect("a resolved entry");
                let crc = crc32fast::hash(&pack[entry.start..entry.end]);
                Row { id, crc, offset: entry.start as u64, kind: Some(kind) }
            })
            .collect();
        let mut pack = Cow::Borrowed(pack);
        if !added.is_empty() {
            let total = u32::try_from(entries.len() + added.len()).map_err(|_| Error::TooLarge("objects in a pack"))?;
            let whole = pack.to_mut();
            whole.truncate(whole.len() - TAIL);
            whole[..HEAD].copy_from_slice(&head(total));
            for (id, kind, data) in added {
                let start = whole.len();
                let mut buffer = [0; LONGEST];
                let end = write_entry(Base::None(kind), data.len() as u64, &mut buffer);
                whole.extend_from_slice(&buffer[..end]);
                zlib::deflate(&data, Level::Fast, whole);
                rows.push(Row { id, crc: crc32fast::hash(&whole[start..]), offset: start as u64, kind: Some(kind) });
            }
            hash = sha1(&[whole]);
            whole.extend_from_slice(&hash);
        }
        let index = write_index(&mut rows, &hash)?;
        let outside = links.outside(&rows)?;
        Ok(Ingested { pack, index, hash, objects: rows.len(), outside })
    }
}

struct Work<'a, F> {
    ingest: &'a Ingest<'a>,
    /// The pack without its tail.
    body: &'a [u8],
    see: &'a F,
    links: &'a Links,
    slots: &'a [Slot],
    total: AtomicU64,
}

struct Children {
    /// `(base, child)` by position, for bases given as a distance.
    near: Vec<(u32, u32)>,
    /// The same for bases given by name.
    named: Vec<(ObjectId, u32)>,
}

impl Children {
    fn new(entries: &[Entry]) -> Result<Self> {
        let (mut near, mut named) = (Vec::new(), Vec::new());
        for (at, entry) in entries.iter().enumerate() {
            match entry.base {
                Base::None(_) => {}
                Base::Named(id) => named.push((id, at as u32)),
                Base::Back(distance) => {
                    let start = usize::try_from(distance).ok().and_then(|distance| entry.start.checked_sub(distance));
                    let base =
                        start.and_then(|start| entries[..at].binary_search_by_key(&start, |entry| entry.start).ok());
                    near.push((base.ok_or(Error::Malformed("delta base"))? as u32, at as u32));
                }
            }
        }
        near.par_sort_unstable();
        named.par_sort_unstable();
        Ok(Self { near, named })
    }

    /// The entries whose base is this one.
    fn of(&self, at: Option<u32>, id: &ObjectId) -> impl Iterator<Item = u32> + Clone + '_ {
        let near = at.map_or(&[][..], |at| {
            let from = self.near.partition_point(|&(base, _)| base < at);
            &self.near[from..]
        });
        let from = self.named.partition_point(|(base, _)| base < id);
        let id = *id;
        let near = near.iter().take_while(move |&&(base, _)| Some(base) == at).map(|&(_, child)| child);
        near.chain(self.named[from..].iter().take_while(move |(base, _)| *base == id).map(|&(_, child)| child))
    }
}

impl<F: Fn(Seen<'_>) -> Result<()> + Sync> Work<'_, F> {
    /// Finds where every entry starts and ends, which only inflating can tell, and names the ones that are whole.
    /// Hashing runs on other cores meanwhile.
    fn scan(&self) -> Result<Vec<Entry>> {
        let mut entries = Vec::with_capacity(self.slots.len());
        let failed = Mutex::new(None);
        let room = AtomicUsize::new(self.ingest.limits.kept_bytes);
        let waiting = AtomicUsize::new(0);
        let end = rayon::in_place_scope(|scope| -> Result<usize> {
            let mut at = HEAD;
            let (mut batch, mut batch_bytes) = (Vec::new(), 0);
            for slot in 0..self.slots.len() {
                let (base, size, head) = split_entry(&self.body[at..])?;
                if size > self.ingest.limits.object_bytes {
                    return Err(Error::TooLarge("object size"));
                }
                let size = size as usize;
                let mut data = Vec::new();
                let length = zlib::inflate(&self.body[at + head..], size, &mut data)?;
                entries.push(Entry { start: at, data: at + head, end: at + head + length, size, base });
                at += head + length;
                batch_bytes += size;
                batch.push((slot, base, data));
                if batch_bytes >= BATCH {
                    let batch = std::mem::take(&mut batch);
                    let bytes = std::mem::take(&mut batch_bytes);
                    if waiting.load(Relaxed) > WAITING {
                        self.name(batch, &room)?;
                        continue;
                    }
                    waiting.fetch_add(bytes, Relaxed);
                    let (failed, room, waiting) = (&failed, &room, &waiting);
                    scope.spawn(move |_| {
                        waiting.fetch_sub(bytes, Relaxed);
                        if let Err(error) = self.name(batch, room) {
                            failed.lock().unwrap_or_else(|poison| poison.into_inner()).get_or_insert(error);
                        }
                    });
                }
            }
            self.name(batch, &room)?;
            Ok(at)
        })?;
        if let Some(error) = failed.into_inner().unwrap_or_else(|poison| poison.into_inner()) {
            return Err(error);
        }
        if end == self.body.len() { Ok(entries) } else { Err(Error::Malformed("pack: bytes after the last object")) }
    }

    /// Hashes the whole objects of a batch, and keeps what fits for the deltas that come after.
    fn name(&self, batch: Vec<(usize, Base, Vec<u8>)>, room: &AtomicUsize) -> Result<()> {
        for (slot, base, data) in batch {
            if let Base::None(kind) = base {
                let id = self.admit(kind, &data)?;
                let _ = self.slots[slot].name.set((id, kind));
            }
            if room.try_update(Relaxed, Relaxed, |room| room.checked_sub(data.len())).is_ok() {
                let _ = self.slots[slot].kept.set(data);
            }
        }
        Ok(())
    }

    fn admit(&self, kind: Kind, data: &[u8]) -> Result<ObjectId> {
        let before = self.total.fetch_add(data.len() as u64, Relaxed);
        if before.saturating_add(data.len() as u64) > self.ingest.limits.total_bytes {
            return Err(Error::TooLarge("pack, inflated"));
        }
        let id = ObjectId::compute(kind, data, self.ingest.sha1)?;
        if self.ingest.strict {
            object::check(kind, data)?;
        }
        self.links.add(kind, data)?;
        (self.see)(Seen { id, kind, data })?;
        Ok(id)
    }

    /// Rebuilds every delta, and returns the objects a thin pack left out.
    fn resolve(&self, entries: &[Entry]) -> Result<Vec<(ObjectId, Kind, Vec<u8>)>> {
        let children = Children::new(entries)?;
        if children.near.is_empty() && children.named.is_empty() {
            return Ok(Vec::new());
        }
        entries.par_iter().enumerate().try_for_each(|(at, entry)| {
            let Base::None(kind) = entry.base else { return Ok(()) };
            let (id, _) = self.slots[at].name.get().expect("a named whole object");
            if children.of(Some(at as u32), id).next().is_none() {
                return Ok(());
            }
            self.rebuild(entries, &children, Some(at as u32), id, kind, &self.own_data(entries, at as u32)?)
        })?;
        let mut added = Vec::new();
        let mut wanted: Vec<ObjectId> = children.named.iter().map(|(id, _)| *id).collect();
        wanted.dedup();
        loop {
            let is_open =
                |id: &ObjectId| children.of(None, id).any(|child| self.slots[child as usize].name.get().is_none());
            wanted.retain(is_open);
            if wanted.is_empty() {
                break;
            }
            // A name here can also be another open delta of this pack, which the store then does not have.
            let before = added.len();
            if let Some(bases) = self.ingest.bases {
                let found = wanted.par_iter().filter(|id| is_open(id)).map(|id| {
                    let Some(object) = bases.read(id)? else { return Ok(None) };
                    self.rebuild(entries, &children, None, id, object.kind, &object.data)?;
                    Ok(Some((*id, object.kind, object.data)))
                });
                added.extend(found.collect::<Result<Vec<_>>>()?.into_iter().flatten());
            }
            if added.len() == before {
                return Err(Error::Missing(wanted[0]));
            }
        }
        // A base from the store that a delta of this pack also turned out to make is not left out.
        let made: HashSet<&ObjectId> = match added.is_empty() {
            true => HashSet::new(),
            false => self.slots.iter().filter_map(|slot| slot.name.get()).map(|(id, _)| id).collect(),
        };
        added.retain(|(id, ..)| !made.contains(id));
        if self.slots.iter().all(|slot| slot.name.get().is_some()) {
            Ok(added)
        } else {
            Err(Error::Malformed("delta base"))
        }
    }

    fn own_data(&self, entries: &[Entry], at: u32) -> Result<Cow<'_, [u8]>> {
        if let Some(kept) = self.slots[at as usize].kept.get() {
            return Ok(Cow::Borrowed(kept));
        }
        let entry = &entries[at as usize];
        let mut data = Vec::new();
        zlib::inflate(&self.body[entry.data..entry.end], entry.size, &mut data)?;
        Ok(Cow::Owned(data))
    }

    /// Everything that is a delta to this object, and everything that is a delta to those.
    fn rebuild(
        &self,
        entries: &[Entry],
        children: &Children,
        at: Option<u32>,
        id: &ObjectId,
        kind: Kind,
        data: &[u8],
    ) -> Result<()> {
        let first: Vec<u32> = children.of(at, id).collect();
        first.into_par_iter().try_for_each(|child| {
            // Depth first, so that few objects are in memory at once. Not recursive: a stranger sets the depth.
            let mut above: Vec<(Open, u32)> = Vec::new();
            let mut next = self.rebuild_one(entries, children, kind, data, child)?.map(|open| (open, 1));
            while let Some((mut top, depth)) = next.take().or_else(|| above.pop()) {
                let Some(child) = top.open.pop() else { continue };
                if depth >= self.ingest.limits.delta_depth {
                    return Err(Error::TooLarge("delta depth"));
                }
                next = self.rebuild_one(entries, children, kind, &top.data, child)?.map(|open| (open, depth + 1));
                if !top.open.is_empty() {
                    above.push((top, depth));
                }
            }
            Ok(())
        })
    }

    /// Rebuilds one delta. Returns it when there are deltas to it in turn.
    fn rebuild_one(
        &self,
        entries: &[Entry],
        children: &Children,
        kind: Kind,
        base: &[u8],
        at: u32,
    ) -> Result<Option<Open>> {
        let data = delta::apply(base, &self.own_data(entries, at)?, self.ingest.limits.object_bytes)?;
        let id = self.admit(kind, &data)?;
        // Set before means that this pack holds the base twice, which is refused at the end. Going on would repeat work.
        if self.slots[at as usize].name.set((id, kind)).is_err() {
            return Ok(None);
        }
        let open: Vec<u32> = children.of(Some(at), &id).collect();
        Ok(if open.is_empty() { None } else { Some(Open { data, open }) })
    }
}

struct Open {
    data: Vec<u8>,
    open: Vec<u32>,
}

/// Every name the pack's objects refer to, once.
struct Links([Mutex<HashMap<ObjectId, Kind>>; 64]);

impl Default for Links {
    fn default() -> Self {
        Self(std::array::from_fn(|_| Mutex::default()))
    }
}

impl Links {
    fn add(&self, kind: Kind, data: &[u8]) -> Result<()> {
        let mut clash = false;
        object::links(kind, data, |link| {
            let part = &self.0[usize::from(link.id.0[0]) % self.0.len()];
            let mut part = part.lock().unwrap_or_else(|poison| poison.into_inner());
            clash |= *part.entry(link.id).or_insert(link.kind) != link.kind;
        })?;
        if clash { Err(Error::Malformed("an object named as two kinds")) } else { Ok(()) }
    }

    /// The names that are not in `rows`, which are sorted.
    fn outside(self, rows: &[Row]) -> Result<Vec<Link>> {
        let mut outside: Vec<Link> = self
            .0
            .into_par_iter()
            .flat_map_iter(|part| part.into_inner().unwrap_or_else(|poison| poison.into_inner()))
            .filter_map(|(id, kind)| match rows.binary_search_by_key(&id, |row| row.id) {
                Ok(at) if rows[at].kind == Some(kind) => None,
                Ok(_) => Some(Err(Error::Malformed("an object named as two kinds"))),
                Err(_) => Some(Ok(Link { kind, id })),
            })
            .collect::<Result<_>>()?;
        outside.par_sort_unstable_by_key(|link| link.id);
        Ok(outside)
    }
}
