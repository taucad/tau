//! The page of parts and the sheet of one. Words, names and labels are letters here: the rules only ever compare them.

use crate::protocol::{
    LinkUpdate, PART_REMEDIES, PartChoice, PartDatasheet, PartGoods, PartKind, PartParameter, PartRemedy, PartSet, PartStop, PartTap,
    PartValue, link_remedies, part_check_instance, part_fitting, part_goods, part_meant, part_parts_at, part_question, part_remedy_helps,
    part_tap,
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

/// For every text of 4 letters, which is one more than `3x5` and `3mm`: it stays as it was typed, and what comes after it is there
/// when a word was taken apart, and only then. That has all of the word's digits again, and is no longer than a space and the text.
#[kani::proof]
#[kani::unwind(6)]
fn what_was_typed_stays() {
    let text: [u8; 4] = kani::any();
    let (mut said, mut before, mut after) = (0, 0, 0);
    let (mut kept, asked) = (true, crate::any_below(4));
    part_question(&text, |sign| {
        kept &= said != asked || sign == text[asked];
        *if said < 4 { &mut before } else { &mut after } += u8::from(sign.is_ascii_digit());
        said += 1;
    });
    assert!(kept && said >= 4 && said <= 9);
    let is_apart = (1..4).any(|at| part_parts_at(&text, at) > 0);
    assert!(is_apart == (said > 4));
    assert!(!is_apart || after > 0 && after <= before);
    assert!(!is_apart || after == before || text.iter().any(u8::is_ascii_whitespace));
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

fn set(name: u8, own: usize) -> PartSet<u8> {
    PartSet { name, own, labels: vec![PartValue::Text(0), PartValue::Text(1)] }
}

/// A sound datasheet: a set 0 of two labels, a set 1 inside each of them or not, and a size 2 whose ends hang on both.
struct Sheet {
    outer: [PartSet<u8>; 1],
    inner: [[PartSet<u8>; 1]; 2],
    has_inner: [bool; 2],
    size: [[PartParameter<u8>; 1]; 4],
}

impl Sheet {
    /// `least` says where each size begins.
    fn any(has_inner: [bool; 2], least: impl Fn() -> i64) -> Self {
        let size = || {
            let least = least();
            [PartParameter { name: 2, kind: PartKind::Number, own: PartValue::Number(least), free: true, least: Some(least), most: Some(4), step: None, among: None }]
        };
        Self { outer: [set(0, crate::any_below(2))], inner: [[set(1, crate::any_below(2))], [set(1, crate::any_below(2))]], has_inner, size: [size(), size(), size(), size()] }
    }
}

impl PartDatasheet<u8> for Sheet {
    fn outer(&self) -> &[PartSet<u8>] {
        &self.outer
    }

    fn inner(&self, outer: &[usize]) -> &[PartSet<u8>] {
        match outer.first() {
            Some(0) if self.has_inner[0] => &self.inner[0],
            Some(1) if self.has_inner[1] => &self.inner[1],
            _ => &[],
        }
    }

    fn declared(&self, choice: &PartChoice) -> &[PartParameter<u8>] {
        let at = |of: &[usize]| of.first().copied().unwrap_or(0);
        self.size.get(2 * at(choice.outer()) + at(choice.inner())).map_or(&[], |size| size)
    }

    fn has_set(&self, name: &u8) -> bool {
        *name == 0 || *name == 1 && (self.has_inner[0] || self.has_inner[1])
    }
}

fn faults(sheet: &Sheet, picks: &[(u8, Value)], values: &[(u8, Value)]) -> usize {
    let mut count = 0;
    part_check_instance(sheet, picks, values, &mut |_| count += 1);
    count
}

/// For a set inside each outer label or not, and any label for both, also one that is not there: what is kept has no fault, is what
/// was given, and is all of it when nothing was wrong. An outer choice that is there is never given up for anything else.
#[kani::proof]
#[kani::unwind(4)]
fn the_choices_that_are_kept_fit() {
    let sheet = Sheet::any(kani::any(), || 0);
    let label = || PartValue::Text(crate::any_below(3) as u8);
    let picks = [(0, label()), (1, label())];
    let was_good = faults(&sheet, &picks, &[]) == 0;
    let mut left = picks;
    let (count, held) = part_fitting(&sheet, &mut left, &mut []);
    assert!(count <= 2 && held == 0 && (!was_good || count == 2));
    let kept = &left[..count];
    assert!(faults(&sheet, kept, &[]) == 0);
    assert!(kept.iter().all(|one| *one == picks[0] || *one == picks[1]));
    assert!(picks.iter().all(|one| one.0 != 0 || one.1 == PartValue::Text(2) || kept.contains(one)));
    // Nothing goes that could have stayed. An inner choice stays when the outer one beside it goes and the part's own brings the set.
    assert!(count > 0 || picks.iter().all(|one| faults(&sheet, std::slice::from_ref(one), &[]) > 0));
    std::mem::forget(sheet);
}

/// The same for a value under any name, beside an outer choice that its ends hang on. The choices are settled before a value is
/// looked at, so the two together say it for a sheet.
#[kani::proof]
#[kani::stub(crate::protocol::part_datasheet::misfits, crate::part_datasheet::low_is_wrong)]
#[kani::unwind(4)]
fn the_value_that_is_kept_fits() {
    let sheet = Sheet::any([false, false], || crate::any_below(4) as i64);
    let picks = [(0, PartValue::Text(crate::any_below(3) as u8))];
    let values = [(crate::any_below(4) as u8, number(crate::any_below(6)))];
    let was_good = faults(&sheet, &picks, &values) == 0;
    let (mut left, mut set) = (picks, values);
    let (count, held) = part_fitting(&sheet, &mut left, &mut set);
    assert!(count <= 1 && held <= 1 && (!was_good || count == 1 && held == 1));
    assert!(faults(&sheet, &left[..count], &set[..held]) == 0);
    assert!(left == picks && set == values);
    std::mem::forget(sheet);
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

/// Whatever is held can be placed again, nothing is offered as new or newer that cannot be taken, and nothing that is held is taken
/// as if it were new.
#[kani::proof]
fn what_is_held_can_be_placed_again() {
    let (is_fit, is_held, differs) = (kani::any(), kani::any(), kani::any());
    let goods = part_goods(is_fit, is_held, differs);
    assert!(is_held == matches!(goods, PartGoods::Held | PartGoods::Newer));
    assert!(is_fit || matches!(goods, PartGoods::Held | PartGoods::Unfit));
    assert!((goods == PartGoods::Newer) == (is_held && is_fit && differs));
}

/// Of every clash something is said, a tap that adds the part was tried and goes, and only a project on this device is opened.
#[kani::proof]
fn a_clash_has_a_way_out() {
    let (update, own) = link_remedies(kani::any(), kani::any(), kani::any(), kani::any());
    let (goes, is_near): (bool, bool) = (kani::any(), kani::any());
    let tap = part_tap(update == LinkUpdate::There, false, goes, is_near);
    assert!(tap.is_some());
    assert!(tap != Some(PartTap::Opens) || update == LinkUpdate::There && is_near);
    assert!(tap != Some(PartTap::Adds) || goes);
    // An own copy is one that goes, or it is not spoken of.
    if own {
        assert!(part_tap(false, true, goes, is_near) == goes.then_some(PartTap::Adds));
    }
}
