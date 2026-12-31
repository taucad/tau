//! The page of parts and the sheet of one. Words, names and labels are letters here: the rules only ever compare them.

use crate::protocol::{
    PART_REMEDIES, PartChoice, PartDatasheet, PartKind, PartParameter, PartRemedy, PartSet, PartStop, PartValue, part_check_instance,
    part_fitting, part_meant, part_parts_at, part_question, part_remedy_helps,
};

/// What is taken out of a word of up to 6 letters is an `x` between two digits or the `mm` after one, and never a digit.
#[kani::proof]
#[kani::unwind(8)]
fn only_what_stands_between_sizes_goes() {
    let word: [u8; 6] = kani::any();
    let word = &word[..crate::any_below(7)];
    let at = crate::any_below(7);
    let count = part_parts_at(word, at);
    if count == 0 {
        return;
    }
    assert!(at > 0 && word[at - 1].is_ascii_digit() && at + count <= word.len());
    match count {
        1 => assert!(word[at].eq_ignore_ascii_case(&b'x') && word[at + 1].is_ascii_digit()),
        2 => assert!(word[at..at + 2].eq_ignore_ascii_case(b"mm") && word.get(at + 2).is_none_or(|sign| !sign.is_ascii_alphanumeric())),
        _ => assert!(false),
    }
}

/// For every text of 6 letters: it stays as it was typed, and what comes after it is there only when a word was taken apart. That
/// has every digit again, and is no longer than the text with a space for each word.
#[kani::proof]
#[kani::unwind(8)]
fn what_was_typed_stays() {
    let text: [u8; 6] = kani::any();
    let (mut said, mut digits) = (0, [0, 0]);
    let (mut kept, asked) = (true, crate::any_below(6));
    part_question(&text, |sign| {
        if said == asked {
            kept = sign == text[asked];
        }
        digits[usize::from(said >= 6)] += usize::from(sign.is_ascii_digit());
        said += 1;
    });
    assert!(kept && said >= 6 && said <= 13);
    let is_word = |from: usize, to: usize| (from..to).all(|at| !text[at].is_ascii_whitespace());
    assert!(said > 6 || !(1..5).any(|at| text[at] == b'x' && text[at - 1].is_ascii_digit() && text[at + 1].is_ascii_digit()));
    assert!(said == 6 || digits[1] > 0 && digits[1] <= digits[0]);
    // One word is all there again, but for what only stood between its sizes.
    assert!(said == 6 || !is_word(0, 6) || digits[1] == digits[0]);
}

/// For at most three words and three labels of at most two words each: what is meant was asked for in every word, no word that was
/// used before counts, no label with more words could have been meant, and nothing else is used up.
#[kani::proof]
#[kani::unwind(5)]
fn a_label_is_meant_when_all_of_it_was_asked_for() {
    let (words, count): ([u8; 3], _) = (kani::any(), crate::any_below(4));
    let asked = &words[..count];
    let before: u64 = kani::any();
    let (letters, sizes): ([[u8; 2]; 3], [usize; 3]) = (kani::any(), [crate::any_below(3), crate::any_below(3), crate::any_below(3)]);
    let labels = [&letters[0][..sizes[0]], &letters[1][..sizes[1]], &letters[2][..sizes[2]]];
    let mut used = before;
    let meant = part_meant(asked, &mut used, &labels);
    // How often a word is there and free, which is all that a label can ask of it.
    let free = |word: u8| (0..count).filter(|at| before >> at & 1 == 0 && asked[*at] == word).count();
    let fits = |at: usize| {
        let [one, other] = letters[at];
        match sizes[at] {
            0 => false,
            1 => free(one) > 0,
            _ => free(one) > usize::from(one == other) && free(other) > 0,
        }
    };
    let any = crate::any_below(3);
    match meant {
        Some(at) => {
            assert!(fits(at));
            assert!(!fits(any) || sizes[any] < sizes[at] || sizes[any] == sizes[at] && any >= at);
            assert!((used & !before).count_ones() as usize == sizes[at]);
        }
        None => assert!(!fits(any) && used == before),
    }
    assert!(used & before == before && used & !before < 1 << count);
    let at = crate::any_below(3);
    assert!((used & !before) >> at & 1 == 0 || meant.is_some_and(|meant| labels[meant].contains(&words[at])));
}

type Value = PartValue<u8>;

fn number(value: usize) -> Value {
    PartValue::Number(value as i64)
}

fn set(name: u8) -> PartSet<u8> {
    let mut labels = vec![PartValue::Text(0), PartValue::Text(1)];
    labels.truncate(1 + crate::any_below(2));
    PartSet { name, own: crate::any_below(labels.len()), labels }
}

/// A sound datasheet: a set 0 of one or two labels, a set 1 inside each of them or not, and a size 2 whose ends hang on both.
struct Sheet {
    outer: [PartSet<u8>; 1],
    inner: [[PartSet<u8>; 1]; 2],
    has_inner: [bool; 2],
    size: [[PartParameter<u8>; 1]; 4],
}

impl Sheet {
    fn any() -> Self {
        let size = || {
            let least = crate::any_below(4) as i64;
            [PartParameter { name: 2, kind: PartKind::Number, own: PartValue::Number(least), free: true, least: Some(least), most: Some(4), step: None, among: None }]
        };
        Self { outer: [set(0)], inner: [[set(1)], [set(1)]], has_inner: kani::any(), size: [size(), size(), size(), size()] }
    }
}

impl PartDatasheet<u8> for Sheet {
    fn outer(&self) -> &[PartSet<u8>] {
        &self.outer
    }

    fn inner(&self, outer: &[usize]) -> &[PartSet<u8>] {
        match outer.first() {
            Some(first) if *first < 2 && self.has_inner[*first] => &self.inner[*first],
            _ => &[],
        }
    }

    fn declared(&self, choice: &PartChoice) -> &[PartParameter<u8>] {
        let at = |of: &[usize]| of.first().copied().unwrap_or(0);
        self.size.get(2 * at(choice.outer()) + at(choice.inner())).map_or(&[], |size| size)
    }

    fn has_set(&self, name: &u8) -> bool {
        *name == 0 || *name == 1 && (self.has_inner[0] || self.has_inner[1] && self.outer[0].labels.len() > 1)
    }
}

/// For a set inside another and a size that hangs on both, with at most two choices and two values under any names: what is kept has
/// no fault, is what was given, and is all of it when nothing was wrong.
#[kani::proof]
#[kani::unwind(6)]
fn what_is_kept_fits() {
    let sheet = Sheet::any();
    let pick = || (crate::any_below(3) as u8, PartValue::Text(crate::any_below(3) as u8));
    let value = || (crate::any_below(4) as u8, number(crate::any_below(6)));
    let (mut picks, mut values) = (vec![pick(), pick()], vec![value(), value()]);
    picks.truncate(crate::any_below(3));
    values.truncate(crate::any_below(3));
    // One name is given one label.
    kani::assume(picks.len() < 2 || picks[0].0 != picks[1].0);
    let faults = |picks: &[(u8, Value)], values: &[(u8, Value)]| {
        let mut count = 0;
        part_check_instance(&sheet, picks, values, &mut |_| count += 1);
        count
    };
    let was_good = faults(&picks, &values) == 0;
    let (kept, held) = part_fitting(&sheet, picks.clone(), values.clone());
    assert!(faults(&kept, &held) == 0);
    assert!(kept.iter().all(|one| picks.contains(one)) && held.iter().all(|one| values.contains(one)));
    assert!(!was_good || kept.len() == picks.len() && held.len() == values.len());
    // An outer choice that is there is never given up for anything else.
    assert!(picks.iter().all(|one| one.0 != 0 || !sheet.outer[0].labels.contains(&one.1) || kept.contains(one)));
}

/// Nobody is offered what cannot be done, and a thing of the scene can always go. A part whose copy was changed can always be put
/// right without taking it away.
#[kani::proof]
fn there_is_something_to_do() {
    let (stop, remedy): (PartStop, PartRemedy) = (kani::any(), kani::any());
    let (is_own, is_thing, is_offered) = (kani::any(), kani::any(), kani::any());
    let helps = |remedy| part_remedy_helps(stop, remedy, is_own, is_thing, is_offered);
    assert!(PART_REMEDIES.iter().filter(|one| **one == remedy).count() == 1);
    assert!(!is_thing || helps(PartRemedy::TakeAway));
    assert!(!helps(PartRemedy::Set) || !helps(PartRemedy::PutBack));
    // The project's own part has no copy to go back to, and is the person's already.
    assert!(!is_own || !(helps(PartRemedy::PutBack) || helps(PartRemedy::MakeYours) || helps(PartRemedy::Take)));
    assert!(!helps(PartRemedy::Take) || is_offered);
    assert!(stop != PartStop::Changed || is_own || helps(PartRemedy::PutBack) && helps(PartRemedy::MakeYours));
    assert!(stop != PartStop::Values || helps(PartRemedy::Set) == is_thing);
}
