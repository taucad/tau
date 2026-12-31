//! Names of one byte more than the longest that fits, and every shorter one. Four files and two needs, which are six lines, in any
//! order. The text of a listing is that of one
//! file or one need. A label has two letters.

use crate::any_below;
use crate::protocol::{
    PART_NAME_MOST, PartFile, PartHash, PartPin, part_file_ok, part_hash_text, part_library_made, part_library_name, part_listed,
    part_listing, part_name_ok, part_place_ok, part_sorted, part_variant_letter, part_variant_name,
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
        let letters: &[u8] =
            if at == 0 { b"abcdefghijklmnopqrstuvwxyz0123456789" } else { b"abcdefghijklmnopqrstuvwxyz0123456789_-" };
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
fn any_text<const LENGTH: usize>() -> String {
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

/// A file of a package has a plain stem and an ending of USD or of a language for models. So it is no folder, no hidden file and no `cases.json`,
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
        assert!(dot > 0 && matches!(&name[dot + 1..], b"usda" | b"ts" | b"scad" | b"field" | b"kcl" | b"py"));
        assert!(at >= dot || matches!(name[at], b'a'..=b'z' | b'0'..=b'9' | b'_' | b'-'));
    } else if dot > 0 && matches!(&name[dot + 1..], b"usda" | b"ts" | b"scad" | b"field" | b"kcl" | b"py") {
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
#[kani::unwind(4)]
fn a_label_gives_a_variant_name() {
    let label = any_text::<2>();
    let name = part_variant_name(&label);
    assert!(name.len() == label.len());
    let at = any_below(2);
    let (was, is) = (label.as_bytes()[at], name.as_bytes()[at]);
    assert!(is.is_ascii_alphanumeric() || matches!(is, b'_' | b'-'));
    assert!(is == was || is == b'_');
}

/// A hash of which one byte can be anything.
fn any_hash() -> PartHash {
    let mut hash = [0x5a; 32];
    hash[31] = kani::any();
    PartHash(hash)
}

/// Each of six lines comes to the place that says how many names are before its own. That does not hang on the order in which the
/// lines were read, so neither does the listing.
#[kani::proof]
#[kani::unwind(7)]
fn the_order_of_reading_does_not_matter() {
    let lines: [(u8, u8); 6] = kani::any();
    let line = lines[any_below(6)];
    let mut before = 0;
    for at in 0..6 {
        for other in 0..at {
            kani::assume(lines[at].0 != lines[other].0);
        }
        before += (lines[at].0 < line.0) as usize;
    }
    let sorted = part_sorted(Vec::from(lines), |a, b| a.0 < b.0);
    assert!(sorted.len() == 6 && sorted[before] == line);
}

/// A file's line is what `sha256sum` prints: the digits of its hash, two spaces, its name and a line feed.
#[kani::proof]
#[kani::unwind(66)]
fn a_file_has_the_line_that_sha256sum_prints() {
    let hash = any_hash();
    let text = part_listing(&[PartFile { name: "b.ts".to_owned(), hash }], &[]);
    let at = any_below(71);
    assert!(text.len() == 71);
    assert!(text[at] == if at < 64 { part_hash_text(hash)[at] } else { b"  b.ts\n"[at - 64] });
}

/// A need's line is the same with its pin, and `@` before its name.
#[kani::proof]
#[kani::unwind(66)]
fn a_need_has_a_line_of_the_same_form() {
    let pin = any_hash();
    let text = part_listing(&[], &[("a/x".to_owned(), PartPin(pin))]);
    let at = any_below(71);
    assert!(text.len() == 71);
    assert!(text[at] == if at < 64 { part_hash_text(pin)[at] } else { b"  @a/x\n"[at - 64] });
}

/// A file and a need stand in the order of the bytes of their names, where `@` counts, each with its own hash.
#[kani::proof]
#[kani::unwind(5)]
fn a_need_stands_among_the_files() {
    let (name, place) = (any_text::<2>(), any_text::<1>());
    let (hash, pin) = (any_hash(), any_hash());
    let first = name.as_bytes()[0];
    let listed = part_listed(&[PartFile { name, hash }], &[(place, PartPin(pin))]);
    assert!(listed.len() == 2);
    // `a_file_has_a_stem_and_one_ending` says that no file begins with `@`.
    kani::assume(first != b'@');
    let (file, need) = if first < b'@' { (0, 1) } else { (1, 0) };
    assert!(listed[file].0[0] == first && listed[file].1.0[31] == hash.0[31]);
    assert!(listed[need].0[0] == b'@' && listed[need].1.0[31] == pin.0[31]);
}

/// Whatever a source is called, its library gets a name that fits, of which the end is from the source's address.
#[kani::proof]
#[kani::unwind(33)]
fn a_library_gets_a_name_that_fits() {
    let label = any_text::<2>();
    let mut hash = PartHash([0x5a; 32]);
    hash.0[3] = kani::any();
    let (name, length) = part_library_made(&label, hash);
    let begun = length - 9;
    assert!(begun == 2 || begun == 5);
    assert!(part_name_ok(&name[..length]));
    let digits = part_hash_text(hash);
    let at = any_below(8);
    assert!(name[begun] == b'-' && name[begun + 1 + at] == digits[at]);
    // What the source is called can be read in it.
    let letter = label.as_bytes()[1].to_ascii_lowercase();
    assert!(name[begun - 1] == letter || name[begun - 1] == b'-');
}

/// An address that is known keeps its name, whatever the source is called now, and one name is never of two addresses.
#[kani::proof]
#[kani::unwind(3)]
#[kani::stub(crate::protocol::part_library_made, any_made)]
fn a_library_keeps_its_name() {
    let known = [(any_text::<1>(), any_text::<1>()), (any_text::<1>(), any_text::<1>())];
    kani::assume(known[0].0 != known[1].0 && known[0].1 != known[1].1);
    let from = any_text::<1>();
    let pick = any_below(2);
    match part_library_name("", &from, PartHash([0; 32]), &known) {
        Ok(name) => assert!((name == known[pick].0) == (from == known[pick].1)),
        Err(name) => assert!((name == known[0].0 || name == known[1].0) && from != known[pick].1),
    }
}

/// Any name that could be made.
fn any_made(_: &str, _: PartHash) -> ([u8; PART_NAME_MOST], usize) {
    let letter: u8 = kani::any();
    kani::assume(letter.is_ascii());
    ([letter; PART_NAME_MOST], 1)
}
