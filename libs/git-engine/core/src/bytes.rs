//! Small readers over slices.

use crate::{Error, Result};

pub(crate) fn be32(data: &[u8], at: usize) -> Result<u32> {
    let end = at.checked_add(4).ok_or(Error::Truncated)?;
    let four = data.get(at..end).ok_or(Error::Truncated)?;
    Ok(u32::from_be_bytes([four[0], four[1], four[2], four[3]]))
}

pub(crate) fn be64(data: &[u8], at: usize) -> Result<u64> {
    let high = be32(data, at)?;
    let low = be32(data, at.checked_add(4).ok_or(Error::Truncated)?)?;
    Ok(u64::from(high) << 32 | u64::from(low))
}

/// Splits off the first line, without its newline.
pub(crate) fn line(data: &[u8]) -> Option<(&[u8], &[u8])> {
    let end = data.iter().position(|&byte| byte == b'\n')?;
    Some((&data[..end], &data[end + 1..]))
}

/// A decimal number with no sign, no leading zero and no more than 19 digits.
pub(crate) fn decimal(digits: &[u8]) -> Option<u64> {
    if digits.is_empty() || digits.len() > 19 || (digits.len() > 1 && digits[0] == b'0') {
        return None;
    }
    digits.iter().try_fold(0u64, |value, &digit| match digit {
        b'0'..=b'9' => value.checked_mul(10)?.checked_add(u64::from(digit - b'0')),
        _ => None,
    })
}
