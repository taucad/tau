//! Differences between two objects, in the form packs store them.

use crate::{Error, Result};

/// A length as deltas write it: seven bits a byte, lowest first. Returns the value and what is left.
pub(crate) fn split_size(data: &[u8]) -> Result<(u64, &[u8])> {
    let mut value = 0u64;
    let mut shift = 0;
    for (at, &byte) in data.iter().enumerate() {
        // Nine bytes hold 63 bits. No real size needs a tenth.
        if at == 9 {
            return Err(Error::TooLarge("delta size"));
        }
        value |= u64::from(byte & 0x7f) << shift;
        shift += 7;
        if byte & 0x80 == 0 {
            return Ok((value, &data[at + 1..]));
        }
    }
    Err(Error::Truncated)
}

pub(crate) fn push_size(mut value: u64, out: &mut Vec<u8>) {
    while value >= 0x80 {
        out.push(value as u8 | 0x80);
        value >>= 7;
    }
    out.push(value as u8);
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum Step<'a> {
    Copy { from: usize, length: usize },
    Insert(&'a [u8]),
}

/// The first instruction of a delta, and what is left after it.
pub(crate) fn split_step(data: &[u8]) -> Result<(Step<'_>, &[u8])> {
    let (&code, mut rest) = data.split_first().ok_or(Error::Truncated)?;
    if code & 0x80 == 0 {
        return match usize::from(code) {
            0 => Err(Error::Malformed("delta instruction")),
            length => {
                rest.split_at_checked(length).map(|(new, rest)| (Step::Insert(new), rest)).ok_or(Error::Truncated)
            }
        };
    }
    let mut field = |bits: std::ops::Range<u32>| -> Result<u32> {
        let mut value = 0;
        for (place, bit) in bits.enumerate() {
            if code & (1 << bit) != 0 {
                let (&byte, after) = rest.split_first().ok_or(Error::Truncated)?;
                value |= u32::from(byte) << (8 * place);
                rest = after;
            }
        }
        Ok(value)
    };
    let from = field(0..4)? as usize;
    let length = match field(4..7)? as usize {
        0 => 0x1_0000,
        length => length,
    };
    Ok((Step::Copy { from, length }, rest))
}

/// The most one copy instruction covers. Git reads longer ones but never writes them, so other readers may not.
const LONGEST_COPY: usize = 0x1_0000;

/// Writes one copy instruction into `out` and returns its length. `length` is 1 to [`LONGEST_COPY`].
pub(crate) fn write_copy(from: u32, length: usize, out: &mut [u8; 7]) -> usize {
    debug_assert!((1..=LONGEST_COPY).contains(&length));
    let mut code = 0x80;
    let mut end = 1;
    let [a, b, c, d] = from.to_le_bytes();
    // 0x10000 has two zero bytes and is written as no bytes at all.
    let [e, f, ..] = length.to_le_bytes();
    let mut bit = 0;
    while bit < 6 {
        let byte = match bit {
            0 => a,
            1 => b,
            2 => c,
            3 => d,
            4 => e,
            _ => f,
        };
        if byte != 0 {
            code |= 1 << bit;
            out[end] = byte;
            end += 1;
        }
        bit += 1;
    }
    out[0] = code;
    end
}

/// The sizes a delta claims: of its base and of its result.
pub fn sizes(delta: &[u8]) -> Result<(u64, u64)> {
    let (base, rest) = split_size(delta)?;
    let (result, _) = split_size(rest)?;
    Ok((base, result))
}

/// Rebuilds an object from its base. `limit` bounds the size of the result.
pub fn apply(base: &[u8], delta: &[u8], limit: u64) -> Result<Vec<u8>> {
    let (from, rest) = split_size(delta)?;
    let (size, mut rest) = split_size(rest)?;
    if from != base.len() as u64 {
        return Err(Error::Malformed("delta base size"));
    }
    if size > limit {
        return Err(Error::TooLarge("object size"));
    }
    let size = usize::try_from(size).map_err(|_| Error::TooLarge("object size"))?;
    let mut out = Vec::with_capacity(size);
    while !rest.is_empty() {
        let (step, after) = split_step(rest)?;
        let piece = match step {
            Step::Copy { from, length } => {
                let end = from.checked_add(length).ok_or(Error::Malformed("delta copy"))?;
                base.get(from..end).ok_or(Error::Malformed("delta copy"))?
            }
            Step::Insert(new) => new,
        };
        if piece.len() > size - out.len() {
            return Err(Error::Malformed("delta result size"));
        }
        out.extend_from_slice(piece);
        rest = after;
    }
    if out.len() == size { Ok(out) } else { Err(Error::Malformed("delta result size")) }
}

/// Whether `delta` turns `base` into exactly `target`. Allocates nothing.
pub(crate) fn rebuilds(base: &[u8], delta: &[u8], target: &[u8]) -> Result<bool> {
    let (from, rest) = split_size(delta)?;
    let (size, mut rest) = split_size(rest)?;
    let mut left = target;
    if from != base.len() as u64 || size != target.len() as u64 {
        return Ok(false);
    }
    while !rest.is_empty() {
        let (step, after) = split_step(rest)?;
        let piece = match step {
            Step::Copy { from, length } => from.checked_add(length).and_then(|end| base.get(from..end)),
            Step::Insert(new) => Some(new),
        };
        match piece.and_then(|piece| left.strip_prefix(piece)) {
            Some(after) => left = after,
            None => return Ok(false),
        }
        rest = after;
    }
    Ok(left.is_empty())
}

struct Writer {
    out: Vec<u8>,
    limit: usize,
}

impl Writer {
    fn copy(&mut self, mut from: usize, mut length: usize) {
        while length > 0 {
            let part = length.min(LONGEST_COPY);
            let mut buffer = [0; 7];
            // `encode` refuses a base whose offsets need more than 32 bits.
            let end = write_copy(from as u32, part, &mut buffer);
            self.out.extend_from_slice(&buffer[..end]);
            from += part;
            length -= part;
        }
    }

    fn insert(&mut self, new: &[u8]) {
        for part in new.chunks(0x7f) {
            self.out.push(part.len() as u8);
            self.out.extend_from_slice(part);
        }
    }

    fn is_over(&self) -> bool {
        self.out.len() > self.limit
    }
}

/// Eight bytes every eight bytes of the base are remembered, so any run of 15 bytes or more that both share is found.
const BLOCK: usize = 8;
/// A shorter match is not worth its instruction.
const SHORTEST_MATCH: usize = 8;
/// How many places with the same eight bytes are tried. Bounds the work on repetitive files.
const TRIES: usize = 16;
const NONE: u32 = u32::MAX;

struct Blocks {
    heads: Vec<u32>,
    next: Vec<u32>,
    shift: u32,
}

impl Blocks {
    fn new(base: &[u8]) -> Self {
        let count = base.len() / BLOCK;
        let bits = (count.max(1).next_power_of_two().trailing_zeros() + 1).min(24);
        let mut blocks = Self { heads: vec![NONE; 1 << bits], next: vec![NONE; count], shift: 64 - bits };
        // From the back, so that a chain starts with the earliest block.
        for block in (0..count).rev() {
            let slot = blocks.slot(eight(base, block * BLOCK));
            blocks.next[block] = blocks.heads[slot];
            blocks.heads[slot] = block as u32;
        }
        blocks
    }

    fn slot(&self, value: u64) -> usize {
        (value.wrapping_mul(0x9e37_79b9_7f4a_7c15) >> self.shift) as usize
    }
}

fn eight(data: &[u8], at: usize) -> u64 {
    data[at..].first_chunk().map_or(0, |bytes| u64::from_le_bytes(*bytes))
}

fn shared_start(a: &[u8], b: &[u8]) -> usize {
    let words = a.as_chunks::<32>().0.iter().zip(b.as_chunks::<32>().0).take_while(|(a, b)| a == b).count() * 32;
    words + a[words..].iter().zip(&b[words..]).take_while(|(a, b)| a == b).count()
}

fn shared_end(a: &[u8], b: &[u8]) -> usize {
    let words = a.rchunks_exact(32).zip(b.rchunks_exact(32)).take_while(|(a, b)| a == b).count() * 32;
    let (a, b) = (&a[..a.len() - words], &b[..b.len() - words]);
    words + a.iter().rev().zip(b.iter().rev()).take_while(|(a, b)| a == b).count()
}

/// The difference that turns `base` into `target`, or nothing when it would be longer than `limit` bytes.
///
/// Most edits touch one place, so what both share at the start and the end is taken off first, and only a middle that
/// is worth it is searched. The result has been run against `base`: a returned delta rebuilds `target`.
pub fn encode(base: &[u8], target: &[u8], limit: usize) -> Option<Vec<u8>> {
    if u32::try_from(base.len()).is_err() || base.is_empty() || target.is_empty() {
        return None;
    }
    let mut writer = Writer { out: Vec::with_capacity(limit.min(256)), limit };
    push_size(base.len() as u64, &mut writer.out);
    push_size(target.len() as u64, &mut writer.out);
    let start = shared_start(base, target);
    let end = shared_end(&base[start..], &target[start..]);
    // A couple of shared bytes are cheaper inside the text around them.
    let start = if start < 4 { 0 } else { start };
    let end = if end < 4 { 0 } else { end };
    let middle = &target[start..target.len() - end];
    writer.copy(0, start);
    // Finding a match costs one pass over the base. A short middle cannot repay it.
    if middle.len() <= 48 || base.len() < BLOCK {
        writer.insert(middle);
    } else {
        search(base, middle, &mut writer)?;
    }
    writer.copy(base.len() - end, end);
    if writer.is_over() || rebuilds(base, &writer.out, target) != Ok(true) { None } else { Some(writer.out) }
}

fn search(base: &[u8], target: &[u8], writer: &mut Writer) -> Option<()> {
    let blocks = Blocks::new(base);
    let (mut at, mut done) = (0, 0);
    while at + BLOCK <= target.len() {
        let value = eight(target, at);
        let mut block = blocks.heads[blocks.slot(value)];
        let (mut from, mut best) = (0, 0);
        for _ in 0..TRIES {
            if block == NONE {
                break;
            }
            let start = block as usize * BLOCK;
            if eight(base, start) == value {
                let length = shared_start(&base[start..], &target[at..]);
                if length > best {
                    (from, best) = (start, length);
                }
            }
            block = blocks.next[block as usize];
        }
        if best < SHORTEST_MATCH {
            at += 1;
            continue;
        }
        let back = shared_end(&base[..from], &target[done..at]);
        writer.insert(&target[done..at - back]);
        writer.copy(from - back, best + back);
        if writer.is_over() {
            return None;
        }
        at += best;
        done = at;
    }
    writer.insert(&target[done..]);
    Some(())
}
