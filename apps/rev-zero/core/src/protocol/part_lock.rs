//! How `parts/lock.json` of a project writes the hashes it holds.
//!
//! So far this has the text of one hash and of one pin. The lines, what makes them closed and what a build may take come
//! with the rules of the lock file (docs/decisions/warehouse.md).
#![allow(dead_code)] // Until the first rule that uses it.

use super::{PartHash, PartPin};

/// What a pin begins with.
const PIN_BEGINS: &[u8; 7] = b"sha256:";
const DIGITS: &[u8; 16] = b"0123456789abcdef";

/// A hash as 64 digits, the letters small.
pub fn part_hash_text(hash: PartHash) -> [u8; 64] {
    let mut text = [0; 64];
    for (at, byte) in hash.0.iter().enumerate() {
        text[2 * at] = DIGITS[usize::from(byte >> 4)];
        text[2 * at + 1] = DIGITS[usize::from(byte & 15)];
    }
    text
}

/// The hash that a text writes, or nothing for a text that is not exactly the 64 digits of one.
pub fn part_hash_read(text: &[u8]) -> Option<PartHash> {
    if text.len() != 64 {
        return None;
    }
    let mut hash = [0; 32];
    for (at, byte) in hash.iter_mut().enumerate() {
        *byte = digit(text[2 * at])? << 4 | digit(text[2 * at + 1])?;
    }
    Some(PartHash(hash))
}

/// `sha256:` and the hash.
pub fn part_pin_text(pin: PartPin) -> [u8; 71] {
    let mut text = [0; 71];
    text[..7].copy_from_slice(PIN_BEGINS);
    text[7..].copy_from_slice(&part_hash_text(pin.0));
    text
}

pub fn part_pin_read(text: &[u8]) -> Option<PartPin> {
    part_hash_read(text.strip_prefix(PIN_BEGINS)?).map(PartPin)
}

fn digit(byte: u8) -> Option<u8> {
    match byte {
        b'0'..=b'9' => Some(byte - b'0'),
        b'a'..=b'f' => Some(byte - b'a' + 10),
        _ => None,
    }
}
