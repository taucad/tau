//! The search of the parts warehouse. `specs/warehouse-lean/Lookup.lean` proves the order of the answers for a library of any
//! size. Here it is proved of the code: one more part keeps the best, whatever they were, and six parts are searched as a whole.
//! That the right part scores highest is not a rule: `core/examples/warehouse_find.rs` measures it.

use crate::protocol::{
    PART_FIND_MOST, PartWordPlace, part_find, part_find_step, part_name_asked, part_next_word, part_of_category, part_ranked, part_word_counts, part_word_score, part_words,
};

const PLACES: [PartWordPlace; 3] = [PartWordPlace::Name, PartWordPlace::Label, PartWordPlace::About];

/// A word itself always counts, and twice what a beginning does. One or two letters are the beginning of too much to count.
#[kani::proof]
fn the_word_itself_counts_most() {
    let place = PLACES[crate::any_below(3)];
    let letters = kani::any();
    let (whole, begun) = (part_word_counts(place, true, letters), part_word_counts(place, false, letters));
    assert!(whole > 0 && whole <= 6 && begun < whole);
    assert!(begun == if letters < 3 { 0 } else { whole / 2 });
}

/// A name says more than a label, and a label more than the rest.
#[kani::proof]
fn a_name_counts_before_a_label() {
    let (whole, letters) = (kani::any(), kani::any());
    kani::assume(whole || letters > 2);
    let counts = |place| part_word_counts(place, whole, letters);
    assert!(counts(PartWordPlace::Name) > counts(PartWordPlace::Label));
    assert!(counts(PartWordPlace::Label) > counts(PartWordPlace::About));
}

/// The first word of every text of up to 12 bytes is letters and digits, with at most one dot and that between digits. The other
/// words are each the first of what is left, so this is said of all of them.
#[kani::proof]
#[kani::unwind(14)]
fn a_word_is_letters_and_digits() {
    let text: [u8; 12] = kani::any();
    let Some((word, _)) = part_next_word(&text[..crate::any_below(13)]) else { return };
    assert!(!word.is_empty());
    let at = crate::any_below(word.len());
    let digit = |at: usize| word.get(at).is_some_and(u8::is_ascii_digit);
    if word[at] == b'.' {
        assert!(at > 0 && digit(at - 1) && digit(at + 1));
        let other = crate::any_below(word.len());
        assert!(other == at || word[other] != b'.');
    } else {
        assert!(word[at].is_ascii_alphanumeric());
    }
}

/// What stands before the first word and what is dropped after it holds no letter and no digit, but for the one `s` that ends a
/// longer word. So nothing that was typed is lost, and the text gets shorter with each word.
#[kani::proof]
#[kani::unwind(14)]
fn no_letter_is_lost() {
    let text: [u8; 12] = kani::any();
    let text = &text[..crate::any_below(13)];
    let at = crate::any_below(13);
    kani::assume(at < text.len() && text[at].is_ascii_alphanumeric());
    let (word, rest) = part_next_word(text).unwrap();
    let from = word.as_ptr() as usize - text.as_ptr() as usize;
    let (end, left) = (from + word.len(), text.len() - rest.len());
    assert!(at >= from && left >= end && rest.len() < text.len());
    let plural = at == end && word.len() > 2 && text[at].eq_ignore_ascii_case(&b's') && text[at - 1].is_ascii_alphabetic();
    assert!(at < end || at >= left || plural);
}

/// All words of every text of three bytes are in lower case, and none is empty.
#[kani::proof]
#[kani::unwind(5)]
fn all_words_are_in_lower_case() {
    let text: [u8; 3] = kani::any();
    let words = part_words(&text);
    assert!(words.len() <= 2);
    let Some(word) = words.get(crate::any_below(2)) else { return };
    assert!(!word.is_empty());
    assert!(matches!(word[crate::any_below(word.len())], b'a'..=b'z' | b'0'..=b'9' | b'.'));
}

/// For any three words of up to four letters, a word asked for counts what the best place that has it says, and a beginning
/// counts only where no place has the word itself.
#[kani::proof]
#[kani::unwind(6)]
fn a_word_counts_by_its_best_place() {
    let letters: [[u8; 4]; 4] = kani::any();
    let long: [usize; 4] = [(); 4].map(|()| crate::any_below(5));
    let places = [(); 3].map(|()| PLACES[crate::any_below(3)]);
    let word = |at: usize| &letters[at][..long[at]];
    let asked = word(3);
    let score = part_word_score(asked, (0..3).map(|at| (word(at), places[at])));
    let itself = (0..3).any(|at| word(at) == asked);
    let counts = |at: usize| match word(at) == asked {
        true => part_word_counts(places[at], true, asked.len()),
        false if !itself && word(at).starts_with(asked) => part_word_counts(places[at], false, asked.len()),
        false => 0,
    };
    assert!((0..3).all(|at| counts(at) <= score));
    assert!(score == 0 || (0..3).any(|at| counts(at) == score));
}

/// The words decide, the name only among equals, and whether a part is the usual one only among equals in both: a better score is
/// never overtaken, and what scores nothing stays at nothing. For every score that a question of a million words can reach.
#[kani::proof]
fn a_name_decides_only_among_equals() {
    let (score, other): (u32, u32) = (kani::any(), kani::any());
    let (name, longer): (usize, usize) = (kani::any(), kani::any());
    let (usual, others): (bool, bool) = (kani::any(), kani::any());
    kani::assume(score <= 6_000_000 && other <= 6_000_000);
    assert!(score <= other || part_ranked(score, name, usual) > part_ranked(other, longer, others));
    assert!(score == 0 || name >= longer || longer > 15 || part_ranked(score, name, usual) < part_ranked(score, longer, others));
    assert!(score == 0 || part_ranked(score, name, true) > part_ranked(score, name, false));
    assert!((part_ranked(score, name, usual) == 0) == (score == 0));
}

/// A name counts with all its words or not at all, for names of up to four words against up to five.
#[kani::proof]
#[kani::unwind(7)]
fn a_name_is_asked_for_with_all_its_words() {
    let (words, others): ([u8; 4], [u8; 5]) = (kani::any(), kani::any());
    let (name, asked) = (&words[..crate::any_below(5)], &others[..crate::any_below(6)]);
    let found = part_name_asked(name, asked);
    assert!(found == 0 || found == name.len());
    let at = crate::any_below(4);
    assert!(found == 0 || at >= name.len() || asked.contains(&name[at]));
    let mut whole = name.len() > 1;
    for word in name {
        whole &= asked.contains(word);
    }
    assert!(whole == (found != 0));
}

type Best = [Option<(u8, u32)>; PART_FIND_MOST];

fn before(one: (u8, u32), other: (u8, u32)) -> bool {
    one.1 > other.1 || (one.1 == other.1 && one.0 < other.0)
}

/// Each answer scores something and stands before the next, none is after an empty place, and there are no more than `limit`.
fn in_order(best: &Best, limit: usize) -> bool {
    (0..PART_FIND_MOST).all(|at| match best[at] {
        Some(one) => at < limit && one.1 > 0 && (at == 0 || best[at - 1].is_some_and(|last| before(last, one))),
        None => true,
    })
}

/// Whether `part` is given, or scores nothing, or comes after every answer when there are as many as asked for.
fn given_or_after(best: &Best, limit: usize, part: (u8, u32)) -> bool {
    part.1 == 0
        || (0..PART_FIND_MOST).any(|at| best[at] == Some(part))
        || (0..limit).all(|at| best[at].is_some_and(|one| before(one, part)))
}

/// A part. The search only compares ids and scores, and ten answers from before with two more parts have at most twelve of each,
/// so sixteen ids, and nought with fifteen scores, stand for all there are.
fn any_part() -> (u8, u32) {
    (kani::any::<u8>() & 15, u32::from(kani::any::<u8>() & 15))
}

/// Any answers there can be so far.
fn any_best(limit: usize) -> Best {
    let best = [(); PART_FIND_MOST].map(|()| if kani::any() { Some(any_part()) } else { None });
    kani::assume(in_order(&best, limit));
    best
}

/// One more part, for a library of any size: whatever the answers were, they are in order again, each was an
/// answer before or is the new part, and what is not given, the new part or one from before, comes after all that are.
#[kani::proof]
#[kani::unwind(12)]
fn one_more_part_keeps_the_best() {
    let limit = crate::any_below(PART_FIND_MOST + 1);
    let (old, part) = (any_best(limit), any_part());
    // No id is there twice.
    kani::assume((0..PART_FIND_MOST).all(|at| old[at].is_none_or(|one| one.0 != part.0)));
    let new = part_find_step(old, limit, part);
    assert!(in_order(&new, limit));
    let at = crate::any_below(PART_FIND_MOST);
    assert!(new[at].is_none() || new[at] == Some(part) || (0..PART_FIND_MOST).any(|was| old[was] == new[at]));
    assert!(given_or_after(&new, limit, part));
    assert!(old[at].is_none_or(|one| given_or_after(&new, limit, one)));
    // And so what was left out before is still after all of them: no answer is worse than the one that stood there.
    assert!(old[at].is_none_or(|was| new[at].is_some_and(|now| now == was || before(now, was))));
}

/// `Lookup.find_reordered`, for a library of any size: two parts that come one after the other can change places, whatever the
/// answers were before them. So no order of the library matters.
#[kani::proof]
#[kani::unwind(12)]
fn the_order_of_the_library_does_not_matter() {
    let limit = crate::any_below(PART_FIND_MOST + 1);
    let (old, one, other) = (any_best(limit), any_part(), any_part());
    kani::assume(one.0 != other.0);
    kani::assume((0..PART_FIND_MOST).all(|at| old[at].is_none_or(|was| was.0 != one.0 && was.0 != other.0)));
    let both = |first, second| part_find_step(part_find_step(old, limit, first), limit, second);
    let at = crate::any_below(PART_FIND_MOST);
    assert!(both(one, other)[at] == both(other, one)[at]);
}

const PARTS: usize = 6;

/// `Lookup.find_sound`, `find_limit`, `find_best` and `find_all_when_few`, for six parts with any scores and any limit, five where
/// none is said and never above ten. The parts come in the order of their ids, and by the proof above every other order gives the
/// same. Again seven scores and nought stand for all there are, and a part that scores nothing for one that is not there.
#[kani::proof]
#[kani::unwind(12)]
fn the_best_are_given_in_order() {
    let mut library = [(0, 0); PARTS];
    for at in 0..PARTS {
        library[at] = (at as u8, u32::from(kani::any::<u8>() & 7));
    }
    let asked: Option<usize> = kani::any();
    let limit = asked.unwrap_or(5).min(10);
    let found = part_find(library, asked);
    let (at, part) = (crate::any_below(PART_FIND_MOST), library[crate::any_below(PARTS)]);
    if let Some(one) = found[at] {
        assert!(at < limit && one.1 > 0 && library[usize::from(one.0) % PARTS] == one);
        assert!(at == 0 || found[at - 1].is_some_and(|last| before(last, one)));
    }
    // A part that scores and is left out comes after whatever stands in any place, and no place is empty.
    let given = (0..PART_FIND_MOST).any(|at| found[at] == Some(part));
    assert!(given || part.1 == 0 || at >= limit || found[at].is_some_and(|one| before(one, part)));
}

/// A category is of a kind when the kind is all of it up to the slash, for texts of up to 6 bytes.
#[kani::proof]
#[kani::unwind(8)]
fn a_kind_ends_at_the_slash() {
    let (category, asked): ([u8; 6], [u8; 6]) = (kani::any(), kani::any());
    let (category, asked) = (&category[..crate::any_below(7)], &asked[..crate::any_below(7)]);
    let begins = category.starts_with(asked);
    let ends = category.len() == asked.len() || category.get(asked.len()) == Some(&b'/');
    assert!(part_of_category(category, asked) == (begins && ends));
}
