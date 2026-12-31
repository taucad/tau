//! Names of one byte more than the longest that fits, and every shorter one.

use crate::any_below;
use crate::protocol::{PART_NAME_MOST, part_name_ok, part_variant_letter};

const ROOM: usize = PART_NAME_MOST + 1;

/// A name that fits is not empty, not too long, no path, no hidden file, no option of a command, and has nothing that two
/// systems write in two ways.
#[kani::proof]
#[kani::unwind(67)]
fn a_name_is_one_plain_folder() {
    let bytes: [u8; ROOM] = kani::any();
    let name = &bytes[..any_below(ROOM + 1)];
    kani::assume(part_name_ok(name));
    assert!(!name.is_empty() && name.len() <= 64);
    let at = any_below(name.len());
    let byte = name[at];
    assert!(byte.is_ascii() && !byte.is_ascii_control() && !byte.is_ascii_uppercase());
    assert!(!matches!(byte, b'/' | b'\\' | b'.' | b':' | b'@' | b' ' | b'~'));
    assert!(name[0] != b'-' && name[0] != b'_');
}

/// Nothing else is refused: a name of small letters, digits and, after the first, `_` and `-` always fits.
#[kani::proof]
#[kani::unwind(67)]
fn every_plain_name_fits() {
    let mut bytes: [u8; ROOM] = kani::any();
    let length = 1 + any_below(PART_NAME_MOST);
    for at in 0..length {
        let letters: &[u8] = if at == 0 { b"abcdefghijklmnopqrstuvwxyz0123456789" } else { b"abcdefghijklmnopqrstuvwxyz0123456789_-" };
        bytes[at] = letters[any_below(letters.len())];
    }
    assert!(part_name_ok(&bytes[..length]));
}

/// OpenUSD takes every name that is made so, and a label that is such a name already stays as it is. For every character.
#[kani::proof]
fn a_variant_name_is_one_openusd_takes() {
    let letter: char = kani::any();
    let named = part_variant_letter(letter);
    assert!(matches!(named, 'a'..='z' | 'A'..='Z' | '0'..='9' | '_' | '-'));
    assert!(part_variant_letter(named) == named);
    if matches!(letter, 'a'..='z' | 'A'..='Z' | '0'..='9' | '-') {
        assert!(named == letter);
    } else {
        assert!(named == '_');
    }
}
