use super::{Base, HEAD, Index, TAIL, count, split_entry};
use crate::id::sha1;
use crate::{Error, Kind, Limits, Object, ObjectId, Objects, Result, Sha1, delta, zlib};

/// A stored pack and its index.
pub struct Pack<D> {
    data: D,
    index: Index<D>,
    pub(super) limits: Limits,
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
        Ok(Self { data, index, limits })
    }

    pub fn index(&self) -> &Index<D> {
        &self.index
    }

    pub fn bytes(&self) -> &[u8] {
        self.data.as_ref()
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
        // The deltas on the way to the whole object, newest first.
        let mut deltas: Vec<Vec<u8>> = Vec::new();
        loop {
            let (base, size, data) = self.entry(offset)?;
            let mut out = Vec::new();
            zlib::inflate(data, size as usize, &mut out)?;
            match base {
                Base::None(kind) => {
                    for delta in deltas.iter().rev() {
                        out = delta::apply(&out, delta, self.limits.object_bytes)?;
                    }
                    return Ok(Object { kind, data: out });
                }
                Base::Back(distance) => {
                    offset = offset.checked_sub(distance).filter(|_| distance > 0).ok_or(BAD_BASE)?;
                }
                Base::Named(id) => {
                    offset = self.index.offset(self.index.find(&id).ok_or(Error::Missing(id))?)?;
                }
            }
            // Also ends a loop of named bases.
            if deltas.len() >= self.limits.delta_depth as usize {
                return Err(Error::TooLarge("delta depth"));
            }
            deltas.push(out);
        }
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
