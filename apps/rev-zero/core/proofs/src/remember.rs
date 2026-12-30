//! Nothing that is written to the project memory is refused or lost, whatever its size and however much is there.

use crate::protocol::*;

/// Where the entry that was at `place` is afterwards. `None` when it is gone.
fn moved(step: Remembering, place: u32) -> Option<u32> {
    match step {
        Remembering::Adds | Remembering::Nothing => Some(place),
        Remembering::Replaces { place: gone } | Remembering::TakesAway { place: gone } => match place {
            _ if place == gone => None,
            _ if place > gone => Some(place - 1),
            _ => Some(place),
        },
    }
}

/// Where the new one is, and how many there are.
fn written(step: Remembering, count: u32) -> (Option<u32>, u32) {
    match step {
        Remembering::Adds => (Some(count), count + 1),
        Remembering::Replaces { .. } => (Some(count - 1), count),
        Remembering::TakesAway { .. } => (None, count - 1),
        Remembering::Nothing => (None, count),
    }
}

/// Words are saved, in any memory that can be counted.
#[kani::proof]
fn words_are_always_saved() {
    let (count, same): (u32, Option<u32>) = kani::any();
    kani::assume(count < u32::MAX);
    let step = remember(count, same, SaidText::Words);
    let (new, after) = written(step, count);
    assert!(new == Some(after - 1));
    // And they have a place of their own.
    let other: u32 = kani::any();
    kani::assume(other < count);
    assert!(moved(step, other) != new);
}

/// Of the entries that were there only the one with the same title can go, and only for new words or an empty text. No two
/// come to stand in one place, and they keep their order.
#[kani::proof]
fn nothing_else_goes() {
    let (count, same, text): (u32, Option<u32>, SaidText) = kani::any();
    kani::assume(count < u32::MAX);
    let step = remember(count, same, text);
    let (one, other): (u32, u32) = kani::any();
    kani::assume(one < other && other < count);
    for place in [one, other] {
        let is_gone = moved(step, place).is_none();
        assert!(!is_gone || same == Some(place) && text != SaidText::Missing);
        assert!(moved(step, place).is_none_or(|now| now < written(step, count).1));
    }
    if let (Some(one), Some(other)) = (moved(step, one), moved(step, other)) {
        assert!(one < other);
    }
}

/// An empty text takes away what it names, and a text that did not arrive takes away nothing.
#[kani::proof]
fn only_an_empty_text_takes_away() {
    let (count, same): (u32, Option<u32>) = kani::any();
    assert!(remember(count, same, SaidText::Missing) == Remembering::Nothing);
    if let Some(place) = same.filter(|place| *place < count) {
        assert!(remember(count, same, SaidText::Empty) == Remembering::TakesAway { place });
    }
}

/// No two entries have the same rank, so a request never names more than `MOST_TOLD`. The pinned ones are named first, and
/// among each kind the newer one.
#[kani::proof]
fn a_request_names_the_pinned_and_the_newest() {
    let (one_pinned, one, other_pinned, other, pinned): (bool, u32, bool, u32, u32) = kani::any();
    let (one_of, other_of) = (memory_rank(one_pinned, one, pinned), memory_rank(other_pinned, other, pinned));
    // As the app counts them: a pinned one has fewer newer pinned ones than there are.
    kani::assume(!one_pinned || one < pinned);
    kani::assume(!other_pinned || other < pinned);
    kani::assume(pinned.checked_add(one).is_some() && pinned.checked_add(other).is_some());
    // Two of one kind have not the same number of newer ones.
    kani::assume(one_pinned != other_pinned || one != other);
    assert!(one_of != other_of);
    if one_pinned && !other_pinned || one_pinned == other_pinned && one < other {
        assert!(one_of < other_of);
        assert!(is_told(one_pinned, one, pinned) || !is_told(other_pinned, other, pinned));
    }
    // While there are few, every one is named.
    if other_of < MOST_TOLD {
        assert!(is_told(other_pinned, other, pinned));
    }
}

/// What is asked for comes in full at any length, and the rest of a reading keeps to its size.
#[kani::proof]
fn whatever_is_saved_can_be_read() {
    let (used, length): (u32, u32) = kani::any();
    assert!(reads_in_full(true, used, length));
    if reads_in_full(false, used, length) {
        assert!(used + length <= MOST_LETTERS);
    } else {
        assert!(u64::from(used) + u64::from(length) > u64::from(MOST_LETTERS));
    }
}
