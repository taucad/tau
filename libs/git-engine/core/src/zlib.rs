use crate::{Error, Result};
use flate2::{Compress, Compression, Decompress, FlushCompress, FlushDecompress, Status};
use std::cell::RefCell;

/// How hard to compress.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Level {
    /// For a save or a push: the least time.
    Fast,
    /// For what is stored for long and read often.
    Small,
}

thread_local! {
    static INFLATE: RefCell<Decompress> = RefCell::new(Decompress::new(true));
    static FAST: RefCell<Compress> = RefCell::new(Compress::new(Compression::new(1), true));
    static SMALL: RefCell<Compress> = RefCell::new(Compress::new(Compression::new(6), true));
}

/// Inflates one stream from the start of `input`, which must hold exactly `size` bytes, into `out`. Returns how much of
/// `input` it took. The caller has checked `size` against its limit.
pub(crate) fn inflate(input: &[u8], size: usize, out: &mut Vec<u8>) -> Result<usize> {
    out.clear();
    // One byte more than expected, so that a longer stream shows itself.
    out.reserve_exact(size.checked_add(1).ok_or(Error::TooLarge("object size"))?);
    INFLATE.with_borrow_mut(|zlib| {
        zlib.reset(true);
        loop {
            let (read, written) = (zlib.total_in(), zlib.total_out());
            let status = zlib
                .decompress_vec(&input[read as usize..], out, FlushDecompress::Finish)
                .map_err(|_| Error::Malformed("compressed data"))?;
            if out.len() > size {
                return Err(Error::Malformed("object size"));
            }
            match status {
                Status::StreamEnd if out.len() == size => return Ok(zlib.total_in() as usize),
                Status::StreamEnd => return Err(Error::Malformed("object size")),
                _ if (read, written) == (zlib.total_in(), zlib.total_out()) => return Err(Error::Truncated),
                _ => {}
            }
        }
    })
}

/// The first `size` bytes of a stream, or all of a shorter one.
pub(crate) fn inflate_start(input: &[u8], size: usize) -> Result<Vec<u8>> {
    let mut out = Vec::with_capacity(size);
    INFLATE.with_borrow_mut(|zlib| {
        zlib.reset(true);
        loop {
            let (read, written) = (zlib.total_in(), zlib.total_out());
            let status = zlib
                .decompress_vec(&input[read as usize..], &mut out, FlushDecompress::None)
                .map_err(|_| Error::Malformed("compressed data"))?;
            if status == Status::StreamEnd || out.len() == out.capacity() {
                return Ok(());
            }
            if (read, written) == (zlib.total_in(), zlib.total_out()) {
                return Err(Error::Truncated);
            }
        }
    })?;
    Ok(out)
}

/// Appends `data`, compressed, to `out`.
pub(crate) fn deflate(data: &[u8], level: Level, out: &mut Vec<u8>) {
    let run = |zlib: &mut Compress| {
        zlib.reset();
        out.reserve(data.len() / 2 + 64);
        loop {
            let read = zlib.total_in() as usize;
            match zlib.compress_vec(&data[read..], out, FlushCompress::Finish) {
                Ok(Status::StreamEnd) => return,
                // Out of room: the stream itself cannot fail.
                _ => out.reserve(out.capacity().max(256)),
            }
        }
    };
    match level {
        Level::Fast => FAST.with_borrow_mut(run),
        Level::Small => SMALL.with_borrow_mut(run),
    }
}

/// Inflates a whole stream whose size is not known, up to `limit` bytes.
pub(crate) fn inflate_unsized(input: &[u8], limit: u64) -> Result<Vec<u8>> {
    let mut out = Vec::with_capacity(input.len().saturating_mul(3).clamp(256, 1 << 20));
    INFLATE.with_borrow_mut(|zlib| {
        zlib.reset(true);
        loop {
            let (read, written) = (zlib.total_in(), zlib.total_out());
            let status = zlib
                .decompress_vec(&input[read as usize..], &mut out, FlushDecompress::None)
                .map_err(|_| Error::Malformed("compressed data"))?;
            if out.len() as u64 > limit {
                return Err(Error::TooLarge("object size"));
            }
            if status == Status::StreamEnd {
                return Ok(());
            }
            if out.len() == out.capacity() {
                out.reserve(out.capacity());
            } else if (read, written) == (zlib.total_in(), zlib.total_out()) {
                return Err(Error::Truncated);
            }
        }
    })?;
    Ok(out)
}
