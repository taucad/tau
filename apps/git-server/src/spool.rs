//! Bytes that arrive in pieces: in memory while they are few, and in a file without a name when they are many.

use bytes::Bytes;
use std::fs::File;
use std::io::{self, Write};

pub const IN_MEMORY: usize = 1 << 20;

pub struct Spool {
    memory: Vec<u8>,
    file: Option<File>,
    length: u64,
    limit: u64,
}

impl Spool {
    pub fn new(limit: u64) -> Self {
        Self { memory: Vec::new(), file: None, length: 0, limit }
    }

    /// Whether more was offered than it takes. The rest was dropped.
    pub fn is_over(&self) -> bool {
        self.length > self.limit
    }

    pub fn finish(mut self) -> io::Result<Bytes> {
        let Some(mut file) = self.file.take() else { return Ok(self.memory.into()) };
        file.write_all(&self.memory)?;
        map(&file)
    }
}

impl Write for Spool {
    fn write(&mut self, data: &[u8]) -> io::Result<usize> {
        self.length += data.len() as u64;
        if self.is_over() {
            return Ok(data.len());
        }
        self.memory.extend_from_slice(data);
        if self.memory.len() >= IN_MEMORY {
            let file = match &mut self.file {
                Some(file) => file,
                None => self.file.insert(tempfile::tempfile()?),
            };
            file.write_all(&self.memory)?;
            self.memory.clear();
        }
        Ok(data.len())
    }

    fn flush(&mut self) -> io::Result<()> {
        Ok(())
    }
}

/// The file's pages, read when they are first touched. The space is freed when the last user lets go.
fn map(file: &File) -> io::Result<Bytes> {
    // SAFETY: the file has no name and its only handle is dropped here, so nothing can change or shorten it.
    #[allow(unsafe_code)]
    let mapped = unsafe { memmap2::Mmap::map(file)? };
    Ok(Bytes::from_owner(mapped))
}
