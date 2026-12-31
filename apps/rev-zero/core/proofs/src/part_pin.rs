//! Names of one byte more than the longest that fits, and every shorter one. A listing has four files and two needs in any order,
//! with names of up to three letters.

use crate::any_below;
use crate::protocol::{
    PART_NAME_MOST, PartFile, PartHash, PartNeed, PartPin, part_file_ok, part_hash_text, part_library_name, part_listing,
    part_name_ok, part_place_ok, part_variant_letter, part_variant_name,
};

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

/// A text of ASCII letters of this length.
pub(crate) fn any_text<const LENGTH: usize>() -> String {
    let bytes: [u8; LENGTH] = kani::any();
    for byte in bytes {
        kani::assume(byte.is_ascii());
    }
    // SAFETY: every byte is ASCII.
    unsafe { String::from_utf8_unchecked(Vec::from(bytes)) }
}

/// A place is two names with one slash between them, so it is read in one way only.
#[kani::proof]
#[kani::unwind(9)]
fn a_place_is_two_names() {
    let bytes: [u8; 7] = kani::any();
    let place = &bytes[..any_below(8)];
    let at = any_below(7);
    let two = at < place.len() && place[at] == b'/' && part_name_ok(&place[..at]) && part_name_ok(&place[at + 1..]);
    if two {
        assert!(part_place_ok(place));
    }
    if part_place_ok(place) && at < place.len() && place[at] == b'/' {
        assert!(two);
    }
    if part_place_ok(place) {
        assert!(place.contains(&b'/'));
    }
}

/// A file of a package has a plain stem and an ending that the app reads. So it is no folder, no hidden file and no `cases.json`,
/// and in a listing it cannot be taken for a need.
#[kani::proof]
#[kani::unwind(12)]
fn a_file_has_a_stem_and_one_ending() {
    let bytes: [u8; 10] = kani::any();
    let name = &bytes[..any_below(11)];
    let dot = any_below(10);
    kani::assume(dot < name.len() && name[dot] == b'.');
    let at = any_below(10);
    if part_file_ok(name) {
        assert!(dot > 0 && matches!(&name[dot + 1..], b"usda" | b"ts" | b"scad" | b"field"));
        assert!(at >= dot || matches!(name[at], b'a'..=b'z' | b'0'..=b'9' | b'_' | b'-'));
    } else if dot > 0 && matches!(&name[dot + 1..], b"usda" | b"ts" | b"scad" | b"field") {
        let mut plain = true;
        for byte in &name[..dot] {
            plain &= matches!(byte, b'a'..=b'z' | b'0'..=b'9' | b'_' | b'-');
        }
        assert!(!plain);
    }
    assert!(!part_file_ok(b"cases.json") && !part_file_ok(b".DS_Store"));
}

/// A label gives a name that OpenUSD takes, letter by letter.
#[kani::proof]
#[kani::unwind(6)]
fn a_label_gives_a_variant_name() {
    let label = any_text::<4>();
    let name = part_variant_name(&label);
    assert!(name.len() == label.len());
    let at = any_below(4);
    let (was, is) = (label.as_bytes()[at], name.as_bytes()[at]);
    assert!(is.is_ascii_alphanumeric() || matches!(is, b'_' | b'-'));
    assert!(is == was || is == b'_');
}

/// A hash of which one byte can be anything.
pub(crate) fn any_hash() -> PartHash {
    let mut hash = [0x5a; 32];
    hash[31] = kani::any();
    PartHash(hash)
}
