//! Parts with up to six models. `specs/warehouse-lean/Library.lean` has it for any number. And what a model refuses, with names and
//! words of up to three bytes.

use crate::any_below;
use crate::protocol::{part_choose, part_refused};

/// WH-K11: the first model that the device reads is built, and a part is refused only when there is none.
#[kani::proof]
#[kani::unwind(8)]
fn the_first_model_that_is_read() {
    let all: [bool; 6] = kani::any();
    let reads = &all[..any_below(7)];
    match part_choose(reads) {
        Some(at) => {
            assert!(reads[at]);
            let before = any_below(6);
            assert!(before >= at || !reads[before]);
        }
        None => {
            let any = any_below(6);
            assert!(any >= reads.len() || !reads[any]);
        }
    }
}

/// A model in one more language, put last, changes nothing where the part was built before.
#[kani::proof]
#[kani::unwind(8)]
fn one_more_language_changes_no_part() {
    let all: [bool; 6] = kani::any();
    let before = any_below(6);
    let chosen = part_choose(&all[..before]);
    if chosen.is_some() {
        assert!(part_choose(&all[..before + 1]) == chosen);
    }
}

/// A refusal in the one form is read as it was written, and what stands on the next lines is no part of it.
fn is_read_as_written<const ALL: usize>(before: &[u8]) {
    let (name, words) = (1 + any_below(3), 1 + any_below(3));
    let mut said: [u8; ALL] = kani::any();
    let from = before.len();
    said[..from].copy_from_slice(before);
    let (colon, start) = (from + name, from + name + 2);
    for at in from..ALL {
        kani::assume(at >= colon || said[at].is_ascii_alphanumeric() || said[at] == b'_');
        kani::assume(at < start || at >= start + words || said[at] != b'\n');
    }
    said[colon] = b':';
    said[colon + 1] = b' ';
    let is_more = kani::any();
    if is_more {
        said[start + words] = b'\n';
    }
    let length = if is_more { ALL } else { start + words };
    let found = part_refused(&said[..length]);
    assert!(found == Some((from..colon, start..start + words)));
}

#[kani::proof]
#[kani::unwind(20)]
fn a_thrown_refusal_is_read_as_written() {
    is_read_as_written::<15>(b"unfit ");
}

#[kani::proof]
#[kani::unwind(26)]
fn an_asserted_refusal_is_read_as_written() {
    is_read_as_written::<33>(b"Assertion failed: unfit ");
}

/// Nothing else is taken for one, so a mistake in a model is never told as something that a person chose.
#[kani::proof]
#[kani::unwind(20)]
fn a_mistake_is_no_refusal() {
    let mut said: [u8; 12] = kani::any();
    if kani::any() {
        said[..6].copy_from_slice(b"unfit ");
    }
    let said = &said[..any_below(13)];
    let Some((name, words)) = part_refused(said) else { return };
    assert!(said.starts_with(b"unfit ") && name.start == 6 && name.end > 6);
    assert!(said[name.end] == b':' && said[name.end + 1] == b' ' && words.start == name.end + 2);
    assert!(words.end > words.start && (words.end == said.len() || said[words.end] == b'\n'));
    let any = any_below(12);
    assert!(!name.contains(&any) || said[any].is_ascii_alphanumeric() || said[any] == b'_');
    assert!(!words.contains(&any) || said[any] != b'\n');
}
