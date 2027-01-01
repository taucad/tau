//! The table that other programs open, for fields of at most four bytes and rows of two fields. `specs/bom-lean/Table.lean`
//! has the same for fields and rows of any length.

use crate::any_below;
use crate::protocol::*;

const MOST: usize = 4;

/// Reads one field as RFC 4180 says, from its opening quote. It answers with what was in it and how many bytes it took, or
/// with nothing where the bytes are no quoted field. Written from the format, not from `bom_field`.
fn read(bytes: &[u8], into: &mut [u8; 2 * MOST + 1]) -> Option<(usize, usize)> {
    if bytes.first() != Some(&b'"') {
        return None;
    }
    let (mut at, mut long) = (1, 0);
    while at < bytes.len() {
        if bytes[at] != b'"' {
            into[long] = bytes[at];
            long += 1;
            at += 1;
        } else if at + 1 < bytes.len() && bytes[at + 1] == b'"' {
            into[long] = b'"';
            long += 1;
            at += 2;
        } else {
            return Some((long, at + 1));
        }
    }
    None
}

/// What a reader should get for a field: the text with every control character as a space, and an apostrophe before it where
/// a spreadsheet would take it for a formula or where it begins with one.
fn meant(text: &[u8], into: &mut [u8; MOST + 1]) -> usize {
    let mut first = None;
    for byte in text.iter() {
        let seen = if *byte < 32 || *byte == 127 { b' ' } else { *byte };
        if first.is_none() && seen != b' ' {
            first = Some(seen);
        }
    }
    let mut long = 0;
    if matches!(first, Some(b'=' | b'+' | b'-' | b'@' | b'\'')) {
        into[0] = b'\'';
        long = 1;
    }
    for byte in text.iter() {
        into[long] = if *byte < 32 || *byte == 127 { b' ' } else { *byte };
        long += 1;
    }
    long
}

/// **A field is read back as what was meant, whatever is in it** (`readField_field`): the reader takes all of it and nothing
/// after it, so a quote, a comma or a line end in a name moves no column. It holds no control character, and what a
/// spreadsheet sees first in it never begins a formula (`never_a_formula`, `no_control_left`).
#[kani::proof]
#[kani::unwind(13)]
fn a_field_is_read_back_whole() {
    let bytes: [u8; MOST] = kani::any();
    let text = &bytes[..any_below(MOST + 1)];
    let (mut out, mut written) = ([0; 2 * MOST + 3], 0);
    bom_field(text, |byte| {
        out[written] = byte;
        written += 1;
    });
    let out = &out[..written];
    let (mut got, mut want) = ([0; 2 * MOST + 1], [0; MOST + 1]);
    let Some((long, taken)) = read(out, &mut got) else { unreachable!() };
    assert!(taken == out.len());
    let wanted = meant(text, &mut want);
    assert!(long == wanted);
    let at = any_below(MOST + 1);
    kani::assume(at < long);
    assert!(got[at] == want[at]);
    // Nothing in it breaks a line, and the first thing seen is no formula.
    let place = any_below(2 * MOST + 3);
    kani::assume(place < out.len());
    assert!(out[place] >= 32 && out[place] != 127);
    let mut first = None;
    for byte in got[..long].iter() {
        if first.is_none() && *byte != b' ' {
            first = Some(*byte);
        }
    }
    assert!(!matches!(first, Some(b'=' | b'+' | b'-' | b'@')));
    assert_eq!(bom_needs_guard(text), long == text.len() + 1);
    kani::cover!(bom_needs_guard(text) && text[0] == b' ');
}

/// **A row is its fields, a comma between them, and one line end** (`read_written`): the second field begins right after the
/// comma that follows the first, and the row ends in the carriage return and the line feed.
#[kani::proof]
#[kani::unwind(16)]
fn a_row_is_its_fields() {
    let (one, two): ([u8; 2], [u8; 2]) = kani::any();
    let (one, two) = (&one[..any_below(3)], &two[..any_below(3)]);
    let (mut out, mut written) = ([0; 15], 0);
    bom_row(&[one, two], |byte| {
        out[written] = byte;
        written += 1;
    });
    let out = &out[..written];
    let mut got = [0; 2 * MOST + 1];
    let Some((_, first)) = read(out, &mut got) else { unreachable!() };
    assert!(out[first] == b',');
    let Some((_, second)) = read(&out[first + 1..], &mut got) else { unreachable!() };
    let end = first + 1 + second;
    assert!(out.len() == end + 2 && out[end] == b'\r' && out[end + 1] == b'\n');
    let mut alone = 0;
    bom_field(one, |_| alone += 1);
    assert!(alone == first);
    let (mut empty, mut long) = ([0; 2], 0);
    bom_row(&[], |byte| {
        empty[long] = byte;
        long += 1;
    });
    assert!(long == 2 && empty == *b"\r\n");
}
