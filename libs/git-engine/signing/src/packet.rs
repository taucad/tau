//! Reading and writing the framing of OpenPGP packets.

use crate::Problem;

pub(crate) const SIGNATURE: u8 = 2;
pub(crate) const PUBLIC_KEY: u8 = 6;
pub(crate) const USER_ID: u8 = 13;

/// A packet with its header. Lengths are in the new format, never partial.
pub(crate) fn write(tag: u8, body: &[u8]) -> Vec<u8> {
    let mut out = Vec::with_capacity(body.len() + 6);
    out.push(0xC0 | tag);
    write_length(&mut out, body.len());
    out.extend_from_slice(body);
    out
}

/// One, two or five bytes, for packets and subpackets alike.
pub(crate) fn write_length(out: &mut Vec<u8>, length: usize) {
    match length {
        0..=191 => out.push(length as u8),
        192..=8383 => {
            let rest = length - 192;
            out.extend_from_slice(&[(rest >> 8) as u8 + 192, rest as u8]);
        }
        _ => {
            out.push(255);
            out.extend_from_slice(&(length as u32).to_be_bytes());
        }
    }
}

/// Reads from the front, and never past the end.
#[derive(Clone, Copy)]
pub(crate) struct Reader<'a>(pub &'a [u8]);

impl<'a> Reader<'a> {
    pub fn is_empty(&self) -> bool {
        self.0.is_empty()
    }

    pub fn take(&mut self, count: usize) -> Result<&'a [u8], Problem> {
        let (front, rest) = self.0.split_at_checked(count).ok_or(Problem::Damaged)?;
        self.0 = rest;
        Ok(front)
    }

    pub fn array<const N: usize>(&mut self) -> Result<[u8; N], Problem> {
        self.take(N)?.try_into().map_err(|_| Problem::Damaged)
    }

    pub fn u8(&mut self) -> Result<u8, Problem> {
        Ok(self.array::<1>()?[0])
    }

    pub fn u16(&mut self) -> Result<usize, Problem> {
        Ok(u16::from_be_bytes(self.array()?).into())
    }

    pub fn u32(&mut self) -> Result<u32, Problem> {
        Ok(u32::from_be_bytes(self.array()?))
    }

    pub fn length(&mut self) -> Result<usize, Problem> {
        Ok(match self.u8()? {
            first @ 0..=191 => first.into(),
            first @ 192..=223 => ((usize::from(first) - 192) << 8) + usize::from(self.u8()?) + 192,
            255 => self.u32()? as usize,
            _ => return Err(Problem::NotOurs), // Partial lengths are for streams.
        })
    }

    /// The next packet: its kind and what is in it. GnuPG still writes the old format.
    pub fn packet(&mut self) -> Result<(u8, &'a [u8]), Problem> {
        let head = self.u8()?;
        let (tag, length) = match head {
            0xC0..=0xFF => (head & 0x3F, self.length()?),
            0x80..=0xBF => {
                let length = match head & 3 {
                    0 => self.u8()?.into(),
                    1 => self.u16()?,
                    2 => self.u32()? as usize,
                    _ => return Err(Problem::NotOurs),
                };
                ((head >> 2) & 0xF, length)
            }
            _ => return Err(Problem::Damaged),
        };
        Ok((tag, self.take(length)?))
    }

    /// A whole number as OpenPGP writes it, back in 32 bytes.
    pub fn number(&mut self) -> Result<[u8; 32], Problem> {
        let bits = self.u16()?;
        if bits > 256 {
            return Err(Problem::Damaged);
        }
        let bytes = self.take(bits.div_ceil(8))?;
        // One number has one form: the count of bits is exact.
        let leading = bytes.first().map_or(0, |first| first.leading_zeros() as usize);
        if bytes.len() * 8 - leading != bits {
            return Err(Problem::Damaged);
        }
        let mut out = [0; 32];
        out[32 - bytes.len()..].copy_from_slice(bytes);
        Ok(out)
    }
}

pub(crate) fn write_number(out: &mut Vec<u8>, value: &[u8; 32]) {
    let zeros = value.iter().take_while(|byte| **byte == 0).count();
    let bytes = &value[zeros..];
    let bits = bytes
        .first()
        .map_or(0, |first| bytes.len() * 8 - first.leading_zeros() as usize);
    out.extend_from_slice(&(bits as u16).to_be_bytes());
    out.extend_from_slice(bytes);
}
