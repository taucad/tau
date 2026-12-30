use crate::protocol::*;

/// Whatever a step ended with, its reason is a piece of it that can be shown: inside the text, in one line, whole letters
/// only, no longer than there is room for, and with something in it as soon as the text has anything.
#[kani::proof]
#[kani::unwind(9)]
fn a_reason_is_one_line_with_something_in_it() {
    let text: [u8; 7] = kani::any();
    let length = kani::any();
    kani::assume(length <= text.len());
    let text = &text[..length];
    // In UTF-8 a letter has at most three later bytes, and none comes first or after a plain letter.
    let mut later = 3;
    for byte in text {
        later = if byte & 0b1100_0000 == 0b1000_0000 { later + 1 } else if byte.is_ascii() { 3 } else { 0 };
        kani::assume(later <= 3);
    }
    let most: usize = kani::any();
    kani::assume(most >= 4 && most <= 8);
    let (from, to) = first_line(text, most);
    assert!(from <= to && to <= length && to - from <= most);
    let mut has_words = false;
    for at in 0..length {
        let is_space = matches!(text[at], b' ' | b'\t' | b'\n' | b'\r');
        has_words |= !is_space;
        if from <= at && at < to {
            assert!(text[at] != b'\n' && text[at] != b'\r');
        }
    }
    assert!((from < to) == has_words);
    for at in [from, to] {
        assert!(at == length || text[at] & 0b1100_0000 != 0b1000_0000);
    }
}
