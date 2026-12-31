//! What a package of the parts warehouse may be called, and the pin that names one content of it.
//!
//! So far this has the names, a letter of a variant's name and the two types. The listing that a pin is the SHA-256 of comes with the rules of pins
//! (docs/decisions/warehouse.md, D703).
#![allow(dead_code)] // Until the first rule that uses it.

/// The longest name of a library or of a part, in bytes.
pub const PART_NAME_MOST: usize = 64;

/// The SHA-256 of one file.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct PartHash(pub [u8; 32]);

/// The SHA-256 of a package's listing: its files, and the pins of what it needs. Two pins are the same or not. Neither is newer.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct PartPin(pub PartHash);

/// Whether a library or a part may be called this: small letters without marks, digits, `_` and `-`, with a letter or a
/// digit first.
///
/// So a name is one folder of a path and never leaves it, and it is the same name on a disk that takes `A` for `a`.
pub fn part_name_ok(name: &[u8]) -> bool {
    let plain = |byte: &u8| byte.is_ascii_lowercase() || byte.is_ascii_digit();
    name.len() <= PART_NAME_MOST
        && name.first().is_some_and(plain)
        && name.iter().all(|byte| plain(byte) || matches!(byte, b'_' | b'-'))
}

/// What stands in a variant's name for a character of its label: `M2.5` is the variant `M2_5`, because OpenUSD takes no dot.
pub fn part_variant_letter(letter: char) -> char {
    if letter.is_ascii_alphanumeric() || matches!(letter, '_' | '-') { letter } else { '_' }
}
