//! No block of an answer is lost between bubbles, and a sign that waits for its partner is never seen.

use crate::protocol::*;

/// Four blocks, each more repeats the step: only lines across go, only at the edges, and nothing else is ever lost.
#[kani::proof]
#[kani::unwind(6)]
fn only_lines_at_the_edges_go() {
    let rules: [bool; 4] = kani::any();
    let count: usize = kani::any();
    kani::assume(count <= 4);
    let rules = &rules[..count];
    let kept = within_rules(rules);
    assert!(kept.start <= kept.end && kept.end <= count);
    for place in 0..count {
        assert!(kept.contains(&place) || rules[place]);
    }
    assert!(kept.is_empty() || (!rules[kept.start] && !rules[kept.end - 1]));
}

/// A heading in a list or a quote stays where it is, and one that stands alone always begins a bubble.
#[kani::proof]
fn a_bubble_begins_only_at_the_top() {
    let (top, heading, bold): (bool, bool, bool) = kani::any();
    assert!(!begins_bubble(top, heading, bold) || top);
    assert!(!(top && heading) || begins_bubble(top, heading, bold));
    assert!(begins_bubble(top, false, false) == false);
}

/// The signs of a line are in pairs after it, and code is left as it is.
#[kani::proof]
fn signs_are_in_pairs() {
    let (signs, last, code): (usize, bool, bool) = kani::any();
    kani::assume(signs < usize::MAX);
    let after = match open_sign(signs, last, code) {
        OpenSign::Leave => signs,
        OpenSign::Drop => signs - 1,
        OpenSign::Close => signs + 1,
    };
    assert!(code || after % 2 == 0);
    assert!(!code || after == signs);
}

/// Items of a list with numbers keep them, however deep they stand.
#[kani::proof]
fn a_numbered_item_keeps_its_number() {
    let (numbered, dots): (bool, usize) = kani::any();
    assert!((item_sign(numbered, dots) == ItemSign::Number) == numbered);
}

/// Four letters, each more repeats the step: an address never ends with the mark of a sentence or a bracket that was opened
/// before it, and it goes on for as long as it can.
#[kani::proof]
#[kani::unwind(6)]
fn an_address_ends_before_the_sentence_does() {
    let letters: [u8; 4] = kani::any();
    let count: usize = kani::any();
    kani::assume(count <= 4);
    let letters = &letters[..count];
    let end = address_length(letters);
    assert!(end <= count);
    let is_mark = |letter: u8| matches!(letter, b'?' | b'!' | b'.' | b',' | b':' | b'*' | b'_' | b'~' | b'\'' | b'"' | b';');
    assert!(end == 0 || !is_mark(letters[end - 1]));
    for place in end..count {
        assert!(is_mark(letters[place]) || letters[place] == b')');
    }
}
