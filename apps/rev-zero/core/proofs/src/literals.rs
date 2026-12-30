//! What a person writes comes back as they wrote it.

use crate::protocol::*;

/// Words between quotes read back as they were, for any letters but the end of a line, which becomes a space. And no quote
/// among them ends them early. For up to four letters; each more repeats the same step.
#[kani::proof]
#[kani::unwind(10)]
fn words_come_back_as_they_were() {
    let words: [char; 4] = kani::any();
    let count: usize = kani::any_where(|count| *count <= 4);
    let (mut written, mut length) = (['\0'; 8], 0);
    write_letters(words[..count].iter().copied(), |letter| {
        written[length] = letter;
        length += 1;
    });
    // A quote always has a mark of its own before it.
    let mut marked = false;
    for place in 0..length {
        assert!(written[place] != '\n' && (written[place] != '"' || marked));
        marked = written[place] == '\\' && !marked;
    }
    assert!(!marked);
    let mut next = 0;
    read_letters(written[..length].iter().copied(), |letter| {
        assert!(next < count && letter == if words[next] == '\n' { ' ' } else { words[next] });
        next += 1;
    });
    assert!(next == count);
}

/// Whatever stands there, reading never gives more letters than it was given, so nothing is made up.
#[kani::proof]
#[kani::unwind(7)]
fn reading_makes_nothing_up() {
    let words: [char; 5] = kani::any();
    let (mut place, mut read) = (0, 0);
    read_letters(words.iter().copied(), |letter| {
        // Every letter is one of those that were given, in their order.
        while place < 5 && words[place] != letter {
            place += 1;
        }
        assert!(place < 5);
        place += 1;
        read += 1;
    });
    assert!(read >= 2);
}

/// A link ends right behind its bracket, has only digits before it, and never leads to another number than it says. For any
/// number that has up to eleven digits, and so also for those that are too large.
#[kani::proof]
#[kani::unwind(14)]
fn a_link_leads_where_it_says() {
    let rest: [u8; 12] = kani::any();
    if let Some((number, length)) = link_end(&rest) {
        assert!(length >= 2 && length <= 12 && rest[length - 1] == b')');
        let mut says = 0_u64;
        for place in 0..length - 1 {
            assert!(rest[place].is_ascii_digit());
            says = says * 10 + u64::from(rest[place] - b'0');
        }
        assert!(number.map(u64::from) == (says <= u64::from(u32::MAX)).then_some(says));
    }
}

/// Every letter of a name is said once and in its order, and a space stands exactly where a mark was or a capital follows a
/// letter that has a case. For names of up to six letters; each more repeats the same step.
#[kani::proof]
#[kani::unwind(8)]
fn a_name_keeps_its_letters() {
    let kinds: [NameLetter; 6] = kani::any();
    let count: usize = kani::any_where(|count| *count <= 6);
    // The next letter that has to come, and whether its space came.
    let (mut next, mut spaced) = (0, false);
    name_letters(0..count, |place| kinds[place], |said| {
        assert!(next < count);
        let is_break = kinds[next] == NameLetter::Break;
        let meets = kinds[next] == NameLetter::Capital
            && next > 0
            && matches!(kinds[next - 1], NameLetter::Small | NameLetter::Capital);
        match said {
            None => {
                assert!(!spaced && (is_break || meets));
                if is_break { next += 1 } else { spaced = true }
            }
            Some(place) => {
                assert!(place == next && !is_break && spaced == meets);
                (next, spaced) = (next + 1, false);
            }
        }
    });
    assert!(next == count && !spaced);
}

/// Places are counted only where there are several, so "1 places" is never said, and no more than two are ever listed.
#[kani::proof]
fn few_places_are_named() {
    let places: usize = kani::any();
    assert!(counts_places(places) == (places >= 3));
}
