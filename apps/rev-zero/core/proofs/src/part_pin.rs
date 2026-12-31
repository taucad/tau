//! Names of one byte more than the longest that fits, and every shorter one. Four files and two needs, which are six lines, in any
//! order. The text of a listing is that of two files and one need, with any names of two letters.

use crate::any_below;
use crate::protocol::{
    PART_NAME_MOST, PartFile, PartHash, PartPin, part_file_ok, part_hash_text, part_library_name, part_listing,
    part_name_ok, part_place_ok, part_sorted, part_variant_letter, part_variant_name,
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

/// Six lines come out in one order whatever order they were read in, each once and rising strictly.
#[kani::proof]
#[kani::unwind(7)]
fn the_order_of_reading_does_not_matter() {
    const LINES: usize = 6;
    let lines: [(u8, u8); LINES] = kani::any();
    let order: [usize; LINES] = kani::any();
    for at in 0..LINES {
        kani::assume(order[at] < LINES);
        for other in 0..at {
            kani::assume(order[at] != order[other] && lines[at].0 != lines[other].0);
        }
    }
    let before = |a: &(u8, u8), b: &(u8, u8)| a.0 < b.0;
    let sorted = part_sorted(Vec::from(lines), before);
    let again = part_sorted(Vec::from(order.map(|at| lines[at])), before);
    assert!(sorted.len() == LINES && again.len() == LINES);
    let at = any_below(LINES);
    assert!(sorted[at] == again[at]);
    assert!(at == 0 || sorted[at - 1].0 < sorted[at].0);
    let mut found = false;
    for line in &sorted {
        found |= *line == lines[at];
    }
    assert!(found);
}

/// The text is what `sha256sum` prints, a line for each file and for each need, whatever the order. Read by its columns alone it
/// gives back each name with its hash.
#[kani::proof]
#[kani::unwind(80)]
fn a_listing_has_a_line_for_each_file_and_need() {
    let file = || PartFile { name: any_text::<2>(), hash: any_hash() };
    let (first, second) = (file(), file());
    let need = (any_text::<2>(), PartPin(any_hash()));
    let letter = |name: &String| name.as_bytes()[0];
    // A file never begins with `@`, as `a_file_has_a_stem_and_one_ending` says.
    kani::assume(first.name != second.name && letter(&first.name) != b'@' && letter(&second.name) != b'@');
    let text = part_listing(&[first.clone(), second.clone()], &[need.clone()]);
    let again = part_listing(&[second.clone(), first.clone()], &[need.clone()]);
    assert!(text.len() == 2 * 69 + 70 && again.len() == text.len());
    let at = any_below(text.len());
    assert!(text[at] == again[at]);
    // The need's line is one letter longer, so its place says where the others are.
    let place = if text[66] == b'@' { 0 } else if text[69 + 66] == b'@' { 1 } else { 2 };
    let starts = [[70, 139], [0, 139], [0, 69]][place];
    let is = |start: usize, name: &[u8], hash: PartHash| {
        let digits = part_hash_text(hash);
        let mut same = text[start + 64] == b' ' && text[start + 65] == b' ' && text[start + 66 + name.len()] == b'\n';
        for at in 0..64 {
            same &= text[start + at] == digits[at];
        }
        for at in 0..name.len() {
            same &= text[start + 66 + at] == name[at];
        }
        same
    };
    let (low, high) = if first.name.as_bytes() < second.name.as_bytes() { (&first, &second) } else { (&second, &first) };
    assert!(is(starts[0], low.name.as_bytes(), low.hash) && is(starts[1], high.name.as_bytes(), high.hash));
    let name = need.0.as_bytes();
    assert!(is(69 * place, &[b'@', name[0], name[1]], need.1 .0));
}

/// Whatever a source is called, its library gets a name that fits, of which the end is from the source's address. An address that
/// is known keeps its name, and one name is never of two addresses.
#[kani::proof]
#[kani::unwind(10)]
fn a_library_gets_a_name_that_fits() {
    let (label, from, hash) = (any_text::<3>(), any_text::<1>(), PartHash([kani::any(); 32]));
    let known = [(any_text::<3>(), any_text::<1>())];
    match part_library_name(&label, &from, hash, &known) {
        Ok(name) if from == known[0].1 => assert!(name == known[0].0),
        Ok(name) => {
            assert!(part_name_ok(name.as_bytes()) && name != known[0].0);
            assert!(name.len() == 3 + 9 || name.len() == 6 + 9);
        }
        Err(name) => assert!(name == known[0].0 && from != known[0].1),
    }
}
