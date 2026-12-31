use super::{Base, HEAD, Index, TAIL, count, split_entry};
use crate::id::sha1;
use crate::{Error, Kind, Limits, Object, ObjectId, Objects, Result, Sha1, delta, zlib};
use std::sync::{Arc, Mutex};

/// An offset, and the object there.
type Known = (u64, Kind, Arc<Vec<u8>>);

/// Objects that others were rebuilt from, by their offset. The next object asked for is often built from the same ones,
/// since a tree and its earlier versions form one chain. Each place holds one object, and a new one takes it.
struct Bases {
    places: Vec<Mutex<Option<Known>>>,
    longest: usize,
}

impl Bases {
    const PLACES: usize = 512;

    fn new(limits: &Limits) -> Self {
        Self {
            places: std::iter::repeat_with(Mutex::default).take(Self::PLACES).collect(),
            longest: limits.kept_bytes / Self::PLACES,
        }
    }

    fn place(&self, offset: u64) -> std::sync::MutexGuard<'_, Option<Known>> {
        let place = (offset.wrapping_mul(0x9e37_79b9_7f4a_7c15) >> 55) as usize;
        self.places[place].lock().unwrap_or_else(|poison| poison.into_inner())
    }

    fn get(&self, offset: u64) -> Option<(Kind, Arc<Vec<u8>>)> {
        self.place(offset).as_ref().filter(|(at, ..)| *at == offset).map(|(_, kind, data)| (*kind, data.clone()))
    }

    fn put(&self, offset: u64, kind: Kind, data: &Arc<Vec<u8>>) {
        if data.len() <= self.longest {
            *self.place(offset) = Some((offset, kind, data.clone()));
        }
    }

    fn clear(&self) {
        for place in &self.places {
            *place.lock().unwrap_or_else(|poison| poison.into_inner()) = None;
        }
    }
}

/// A stored pack and its index.
pub struct Pack<D> {
    data: D,
    index: Index<D>,
    pub(super) limits: Limits,
    bases: Bases,
}

impl<D: AsRef<[u8]>> Pack<D> {
    /// Checks that both belong together. Every object is checked when it is read; [`Self::verify`] checks the whole.
    pub fn open(data: D, index: D, limits: Limits) -> Result<Self> {
        let index = Index::open(index)?;
        let bytes = data.as_ref();
        let objects = count(bytes)? as usize;
        if objects != index.len() || bytes[bytes.len() - TAIL..] != index.pack_hash() {
            return Err(Error::Malformed("pack and index do not belong together"));
        }
        Ok(Self { data, index, limits, bases: Bases::new(&limits) })
    }

    pub fn index(&self) -> &Index<D> {
        &self.index
    }

    pub fn bytes(&self) -> &[u8] {
        self.data.as_ref()
    }

    /// Gives back the memory of the objects kept to rebuild others, up to [`Limits::kept_bytes`]. For who keeps a pack
    /// open after the reading is done.
    pub fn rest(&self) {
        self.bases.clear();
    }

    /// Checks pack and index against the hashes at their ends.
    pub fn verify(&self) -> Result<()> {
        let (body, end) = self.bytes().split_at(self.bytes().len() - TAIL);
        if sha1(&[body]) != end { Err(Error::WrongHash) } else { self.index.verify() }
    }

    /// The entries, without head and tail. Offsets count from the start of the pack.
    pub(super) fn entry(&self, offset: u64) -> Result<(Base, u64, &[u8])> {
        let bytes = self.bytes();
        let at = usize::try_from(offset).map_err(|_| Error::Truncated)?;
        if at < HEAD || at >= bytes.len() - TAIL {
            return Err(Error::Malformed("pack offset"));
        }
        let data = &bytes[at..bytes.len() - TAIL];
        let (base, size, head) = split_entry(data)?;
        if size > self.limits.object_bytes {
            return Err(Error::TooLarge("object size"));
        }
        Ok((base, size, &data[head..]))
    }

    /// The object at a row of the index, checked against its name.
    pub fn read_row(&self, row: usize) -> Result<Object> {
        let id = self.index.id(row);
        self.read_at(self.index.offset(row)?)?.checked(&id, Sha1::Fast)
    }

    pub(super) fn read_at(&self, mut offset: u64) -> Result<Object> {
        // The deltas on the way to a whole object, newest first, each with the offset of what it makes.
        let mut deltas: Vec<(u64, Vec<u8>)> = Vec::new();
        let (kind, whole) = loop {
            if !deltas.is_empty()
                && let Some(known) = self.bases.get(offset)
            {
                break known;
            }
            let (base, size, data) = self.entry(offset)?;
            let mut out = Vec::new();
            zlib::inflate(data, size as usize, &mut out)?;
            let next = match base {
                Base::None(kind) if deltas.is_empty() => return Ok(Object { kind, data: out }),
                Base::None(kind) => {
                    let whole = Arc::new(out);
                    self.bases.put(offset, kind, &whole);
                    break (kind, whole);
                }
                Base::Back(distance) => offset.checked_sub(distance).filter(|_| distance > 0).ok_or(BAD_BASE)?,
                Base::Named(id) => self.index.offset(self.index.find(&id).ok_or(Error::Missing(id))?)?,
            };
            // Also ends a loop of named bases.
            if deltas.len() >= self.limits.delta_depth as usize {
                return Err(Error::TooLarge("delta depth"));
            }
            deltas.push((offset, out));
            offset = next;
        };
        let mut whole = whole;
        while let Some((at, delta)) = deltas.pop() {
            let next = delta::apply(&whole, &delta, self.limits.object_bytes)?;
            if deltas.is_empty() {
                return Ok(Object { kind, data: next });
            }
            whole = Arc::new(next);
            self.bases.put(at, kind, &whole);
        }
        Err(BAD_BASE)
    }

    /// The object's kind, without inflating more than headers.
    pub fn kind(&self, row: usize) -> Result<Kind> {
        let mut offset = self.index.offset(row)?;
        for _ in 0..=self.limits.delta_depth {
            match self.entry(offset)?.0 {
                Base::None(kind) => return Ok(kind),
                Base::Back(distance) => {
                    offset = offset.checked_sub(distance).filter(|_| distance > 0).ok_or(BAD_BASE)?;
                }
                Base::Named(id) => offset = self.index.offset(self.index.find(&id).ok_or(Error::Missing(id))?)?,
            }
        }
        Err(Error::TooLarge("delta depth"))
    }

    /// How long the object is, from its header or the start of its delta. Unlike a read, this does not check its hash.
    pub fn size(&self, row: usize) -> Result<u64> {
        let (base, size, data) = self.entry(self.index.offset(row)?)?;
        if matches!(base, Base::None(_)) {
            return Ok(size);
        }
        // Two lengths of at most nine bytes each: the base's and the object's.
        let start = zlib::inflate_start(data, 18)?;
        Ok(delta::sizes(&start)?.1)
    }
}

const BAD_BASE: Error = Error::Malformed("delta base");

impl<D: AsRef<[u8]> + Sync> Objects for Pack<D> {
    fn read(&self, id: &ObjectId) -> Result<Option<Object>> {
        self.index.find(id).map(|row| self.read_row(row)).transpose()
    }

    fn contains(&self, id: &ObjectId) -> Result<bool> {
        Ok(self.index.find(id).is_some())
    }
}

/// Several packs that together are one repository, newest first.
pub struct Packs<D>(pub Vec<Pack<D>>);

impl<D: AsRef<[u8]> + Sync> Objects for Packs<D> {
    fn read(&self, id: &ObjectId) -> Result<Option<Object>> {
        self.0.iter().find_map(|pack| pack.read(id).transpose()).transpose()
    }

    fn contains(&self, id: &ObjectId) -> Result<bool> {
        Ok(self.0.iter().any(|pack| pack.index.find(id).is_some()))
    }
}
