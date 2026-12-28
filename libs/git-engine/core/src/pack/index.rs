use crate::id::sha1;
use crate::{Error, Kind, ObjectId, Result, bytes};

const NAMES: usize = 8 + 256 * 4;

/// A pack's index, version 2: every object's name in order, with its checksum and its place in the pack.
///
/// The bytes come from storage. Reading never fails or reads outside them, whatever they are; a wrong index can only
/// make an object seem absent or fail its hash.
pub struct Index<D> {
    data: D,
    count: usize,
}

/// One line of an index that is being written.
#[derive(Clone, Copy, Debug)]
pub(crate) struct Row {
    pub id: ObjectId,
    pub crc: u32,
    pub offset: u64,
    /// Not written. Known where the object itself was read.
    pub kind: Option<Kind>,
}

impl<D: AsRef<[u8]>> Index<D> {
    /// Checks the shape, not the checksum. See [`Self::verify`].
    pub fn open(data: D) -> Result<Self> {
        const BAD: Error = Error::Malformed("pack index");
        let bytes = data.as_ref();
        if !bytes.starts_with(b"\xfftOc\0\0\0\x02") {
            return Err(BAD);
        }
        let mut before = 0;
        for first in 0..256 {
            let count = bytes::be32(bytes, 8 + first * 4)?;
            if count < before {
                return Err(BAD);
            }
            before = count;
        }
        let count = before as usize;
        // Names, checksums and places; then far places; then two hashes.
        let least = count.checked_mul(28).and_then(|rows| rows.checked_add(NAMES + 40)).ok_or(BAD)?;
        let far = bytes.len().checked_sub(least).ok_or(Error::Truncated)?;
        if far % 8 != 0 || far / 8 > count {
            return Err(BAD);
        }
        Ok(Self { data, count })
    }

    /// Checks the index against the hash at its end.
    pub fn verify(&self) -> Result<()> {
        let bytes = self.data.as_ref();
        let (body, end) = bytes.split_at(bytes.len() - 20);
        if sha1(&[body]) == end { Ok(()) } else { Err(Error::WrongHash) }
    }

    pub fn len(&self) -> usize {
        self.count
    }

    pub fn is_empty(&self) -> bool {
        self.count == 0
    }

    /// The hash at the end of the pack this index belongs to. Git names the files after it.
    pub fn pack_hash(&self) -> [u8; 20] {
        let bytes = self.data.as_ref();
        *bytes[bytes.len() - 40..].first_chunk().expect("a checked length")
    }

    /// The name at `row`, which is below [`Self::len`].
    pub fn id(&self, row: usize) -> ObjectId {
        ObjectId(*self.data.as_ref()[NAMES + row * 20..].first_chunk().expect("a checked length"))
    }

    pub fn ids(&self) -> impl Iterator<Item = ObjectId> + '_ {
        let names = &self.data.as_ref()[NAMES..NAMES + self.count * 20];
        names.as_chunks::<20>().0.iter().map(|name| ObjectId(*name))
    }

    pub(crate) fn crc(&self, row: usize) -> u32 {
        bytes::be32(self.data.as_ref(), NAMES + self.count * 20 + row * 4).expect("a checked length")
    }

    /// Where the object at `row` starts in the pack.
    pub(crate) fn offset(&self, row: usize) -> Result<u64> {
        let bytes = self.data.as_ref();
        let near = bytes::be32(bytes, NAMES + self.count * 24 + row * 4)?;
        if near >> 31 == 0 {
            return Ok(u64::from(near));
        }
        let at = NAMES + self.count * 28 + (near & 0x7fff_ffff) as usize * 8;
        if at + 8 > bytes.len() - 40 { Err(Error::Malformed("pack index")) } else { bytes::be64(bytes, at) }
    }

    /// The rows of names that start with this byte.
    fn bucket(&self, first: u8) -> (usize, usize) {
        let count = |at: usize| bytes::be32(self.data.as_ref(), 8 + at * 4).expect("a checked length") as usize;
        let first = usize::from(first);
        (if first == 0 { 0 } else { count(first - 1) }, count(first))
    }

    /// The row of a name.
    pub fn find(&self, id: &ObjectId) -> Option<usize> {
        let (low, high) = self.bucket(id.0[0]);
        self.search(id, low, high).ok()
    }

    /// Its row, or the row it would have.
    fn search(&self, id: &ObjectId, mut low: usize, mut high: usize) -> std::result::Result<usize, usize> {
        while low < high {
            let middle = low + (high - low) / 2;
            match self.id(middle).cmp(id) {
                std::cmp::Ordering::Less => low = middle + 1,
                std::cmp::Ordering::Greater => high = middle,
                std::cmp::Ordering::Equal => return Ok(middle),
            }
        }
        Err(low)
    }
}

/// Where one of many looked-up objects is.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Place {
    /// Which of the indexes, by its position.
    pub index: usize,
    pub row: usize,
}

/// Looks up many names in several indexes in one pass. `ids` is sorted; the answer has the same order. A name found in
/// more than one index gets the first.
pub fn find_many<'a, D: AsRef<[u8]> + 'a>(
    indexes: impl IntoIterator<Item = &'a Index<D>>,
    ids: &[ObjectId],
) -> Vec<Option<Place>> {
    debug_assert!(ids.is_sorted());
    let mut found = vec![None; ids.len()];
    let mut left = ids.len();
    for (index, names) in indexes.into_iter().enumerate() {
        if left == 0 {
            break;
        }
        let (mut first, mut low, mut high) = (None, 0, 0);
        for (id, place) in ids.iter().zip(&mut found) {
            if place.is_some() {
                continue;
            }
            if first != Some(id.0[0]) {
                first = Some(id.0[0]);
                (low, high) = names.bucket(id.0[0]);
            }
            // The next name is not before this one, so neither is its row.
            match names.search(id, low, high) {
                Ok(row) => {
                    *place = Some(Place { index, row });
                    left -= 1;
                    low = row;
                }
                Err(row) => low = row,
            }
        }
    }
    found
}

/// Writes an index. Sorts `rows`, and refuses a name that is there twice.
pub(crate) fn write_index(rows: &mut [Row], pack_hash: &[u8; 20]) -> Result<Vec<u8>> {
    use rayon::slice::ParallelSliceMut;
    rows.par_sort_unstable_by_key(|row| row.id);
    if rows.windows(2).any(|pair| pair[0].id == pair[1].id) {
        return Err(Error::Malformed("pack: an object twice"));
    }
    let mut out = Vec::with_capacity(NAMES + rows.len() * 28 + 40);
    out.extend_from_slice(b"\xfftOc\0\0\0\x02");
    let mut counts = [0u32; 256];
    rows.iter().for_each(|row| counts[usize::from(row.id.0[0])] += 1);
    let mut total = 0;
    for count in counts {
        total += count;
        out.extend_from_slice(&total.to_be_bytes());
    }
    rows.iter().for_each(|row| out.extend_from_slice(&row.id.0));
    rows.iter().for_each(|row| out.extend_from_slice(&row.crc.to_be_bytes()));
    let mut far = Vec::new();
    for row in rows.iter() {
        let near = u32::try_from(row.offset).ok().filter(|near| near >> 31 == 0);
        let near = near.unwrap_or_else(|| {
            far.push(row.offset);
            0x8000_0000 | (far.len() - 1) as u32
        });
        out.extend_from_slice(&near.to_be_bytes());
    }
    far.iter().for_each(|offset| out.extend_from_slice(&offset.to_be_bytes()));
    out.extend_from_slice(pack_hash);
    let hash = sha1(&[&out]);
    out.extend_from_slice(&hash);
    Ok(out)
}
