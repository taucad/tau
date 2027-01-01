//! Names of at most six bytes. Longer ones differ only in how often the loops turn.

use crate::any_below;
use crate::protocol::*;

const MOST: usize = 6;

fn is_separator(byte: u8) -> bool {
    byte == b'_' || byte == b' '
}

/// A name is cut only where a copy's number begins: what is cut off is one or more of `_` and space and then one or more
/// digits to the end, and what is left is not empty. A name that no number ends is whole. And it is always cut there, so that
/// `Rafter_1` and `Rafter_2` are one row.
#[kani::proof]
#[kani::unwind(8)]
fn a_copys_number_is_all_that_goes() {
    let bytes: [u8; MOST] = kani::any();
    let long = any_below(MOST + 1);
    let name = &bytes[..long];
    let left = bom_unnumbered(name);
    assert!(left <= long);
    if long == 0 || !name[long - 1].is_ascii_digit() {
        assert!(left == long);
    }
    if left < long {
        assert!(left > 0 && !is_separator(name[left - 1]));
        assert!(is_separator(name[left]) && name[long - 1].is_ascii_digit());
        // Separators, then digits, and nothing else.
        let at = any_below(MOST);
        kani::assume(left <= at && at + 1 < long);
        assert!(is_separator(name[at]) || name[at].is_ascii_digit());
        assert!(!name[at].is_ascii_digit() || name[at + 1].is_ascii_digit());
    }
    // Wherever something, a separator and digits make up a name, no more is left than that something.
    let cut = any_below(MOST);
    kani::assume(cut > 0 && cut + 1 < long && is_separator(name[cut]));
    if (cut + 1..long).all(|at| name[at].is_ascii_digit()) && (0..cut).any(|at| !is_separator(name[at])) {
        assert!(left <= cut && (left == cut || is_separator(name[cut - 1])));
    }
    kani::cover!(left < long && left > 1);
}

/// The name of a row is the name with every part of it unnumbered and all that stands between the parts kept, for two parts of up
/// to three bytes. So copies of a thing within copies of another are one row, and things that differ in more are not.
#[kani::proof]
#[kani::unwind(9)]
fn a_row_is_every_part_unnumbered() {
    let (one, two): ([u8; 3], [u8; 3]) = (kani::any(), kani::any());
    let (first, second) = (any_below(4), any_below(4));
    let is_mark = |byte: u8| byte == b'/' || byte == b'>';
    kani::assume(one.into_iter().all(|byte| !is_mark(byte)) && two.into_iter().all(|byte| !is_mark(byte)));
    let mark = if kani::any() { b'/' } else { b'>' };
    let (mut name, mut long) = ([0u8; 7], 0);
    for at in 0..first {
        name[long] = one[at];
        long += 1;
    }
    name[long] = mark;
    long += 1;
    for at in 0..second {
        name[long] = two[at];
        long += 1;
    }
    let (mut row, mut wrote) = ([0u8; 7], 0);
    bom_row_name(&name[..long], |byte| {
        row[wrote] = byte;
        wrote += 1;
    });
    let (a, b) = (bom_unnumbered(&one[..first]), bom_unnumbered(&two[..second]));
    assert!(wrote == a + 1 + b && row[a] == mark);
    let at = any_below(3);
    assert!(at >= a || row[at] == one[at]);
    assert!(at >= b || row[a + 1 + at] == two[at]);
    kani::cover!(a < first && b < second);
}

fn any_text<const N: usize>() -> ([u8; N], usize) {
    (kani::any(), any_below(N + 1))
}

/// A text that is written reads back as itself, and what is written holds nothing that stands between two texts. So
/// the texts of a name of several can be told apart again, whatever they hold: `#8-32`, `a|b`, `100%`.
#[kani::proof]
#[kani::unwind(13)]
fn an_escaped_text_reads_back() {
    let (text, long) = any_text::<4>();
    let (mut written, mut wrote) = ([0u8; 12], 0);
    bom_escaped(&text[..long], |byte| {
        written[wrote] = byte;
        wrote += 1;
    });
    assert!(wrote >= long && wrote <= 3 * long);
    let at = any_below(12);
    assert!(at >= wrote || written[at] != BOM_BETWEEN);
    let (mut read, mut got) = ([0u8; 12], 0);
    assert!(bom_unescaped(&written[..wrote], |byte| {
        read[got] = byte;
        got += 1;
    }));
    assert!(got == long);
    let at = any_below(4);
    assert!(at >= long || read[at] == text[at]);
    kani::cover!(wrote == 3 * long && long == 4);
}

/// Only what is written is read: a text that reads as something is what that something is written as. So no two
/// written texts read alike, and a name that was made by hand wrongly matches nothing.
#[kani::proof]
#[kani::unwind(13)]
fn only_what_is_written_reads() {
    let (written, long) = any_text::<4>();
    let (mut read, mut got) = ([0u8; 4], 0);
    let is_read = bom_unescaped(&written[..long], |byte| {
        read[got] = byte;
        got += 1;
    });
    if is_read {
        let (mut again, mut wrote) = ([0u8; 12], 0);
        bom_escaped(&read[..got], |byte| {
            again[wrote] = byte;
            wrote += 1;
        });
        assert!(wrote == long);
        let at = any_below(4);
        assert!(at >= long || again[at] == written[at]);
    }
    kani::cover!(is_read && got < long);
    kani::cover!(!is_read);
}

/// What a fact is about is what stands before its first colon, when that is one of the seven words, and its name is all that
/// comes after, colons included. Anything else has no kind that this version knows.
#[kani::proof]
#[kani::unwind(9)]
fn a_kind_is_before_the_first_colon() {
    let (text, long) = any_text::<8>();
    let text = &text[..long];
    let mut colon = 0;
    while colon < long && text[colon] != b':' {
        colon += 1;
    }
    let same = |word: &[u8]| word.len() == colon && (0..colon).all(|at| word[at] == text[at]);
    match bom_about(text) {
        Some((about, start)) => assert!(start == colon + 1 && start <= long && same(bom_word(about))),
        None => assert!(colon == long || BOM_ABOUTS.into_iter().all(|about| !same(bom_word(about)))),
    }
    kani::cover!(matches!(bom_about(text), Some((BomAbout::Way, 4))));
    kani::cover!(matches!(bom_about(text), Some((BomAbout::Piece, 6))) && long == 8 && text[7] == b':');
}
