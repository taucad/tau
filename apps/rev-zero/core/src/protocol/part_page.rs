//! What the page of parts makes of the words somebody typed, what the sheet of one part keeps when something else is chosen, and
//! what can be done about a part that is not built (docs/decisions/warehouse.md, D714 and D731).
//!
//! “M3 screw 12” means a thread and a length, so the part is offered with both. A word means a choice only when it is that
//! choice, letter for letter. What nobody asked for stays as the part has it.

use super::part_datasheet::{PartDatasheet, PartValue, part_check, part_chosen};

/// The words of sizes that are written as one: `M3x12` and `4X20` as two each, and `12mm` as a number. What was typed stays in
/// front, because some parts are called so, as a fan of 40x40 is. `say` gets one letter after another.
pub fn part_question(text: &[u8], mut say: impl FnMut(u8)) {
    for sign in text {
        say(*sign);
    }
    let mut from = 0;
    while from < text.len() {
        let mut end = from;
        let mut is_apart = false;
        while end < text.len() && !text[end].is_ascii_whitespace() {
            is_apart |= part_parts_at(&text[from..], end - from) > 0;
            end += 1;
        }
        if is_apart {
            say(b' ');
            let mut at = from;
            while at < end {
                let skipped = part_parts_at(&text[from..], at - from);
                say(if skipped > 0 { b' ' } else { text[at] });
                at += skipped.max(1);
            }
        }
        from = end + 1;
    }
}

/// How many letters at this place only stand between two sizes, or say after one that it is in millimetres.
pub fn part_parts_at(word: &[u8], at: usize) -> usize {
    let is_digit = |at: Option<usize>| at.and_then(|at| word.get(at)).is_some_and(u8::is_ascii_digit);
    if !is_digit(at.checked_sub(1)) {
        return 0;
    }
    let is = |at: usize, small: u8| word.get(at).is_some_and(|sign| sign.to_ascii_lowercase() == small);
    if is(at, b'x') && is_digit(Some(at + 1)) {
        return 1;
    }
    let is_unit = is(at, b'm') && is(at + 1, b'm') && word.get(at + 2).is_none_or(|sign| !sign.is_ascii_alphanumeric());
    if is_unit { 2 } else { 0 }
}

/// Which label of one parameter the words mean: of those whose words were all asked for, the one with the most, and the first of
/// these. Its words are used up, so that no word means two things. `used` has a bit for each word, and those after the 64th mean
/// nothing. `labels` has the words of each label.
pub fn part_meant<Word: PartialEq, Label: AsRef<[Word]>>(asked: &[Word], used: &mut u64, labels: &[Label]) -> Option<usize> {
    let (before, mut best, mut words) = (*used, None, 0);
    for at in 0..labels.len() {
        let label = labels[at].as_ref();
        if label.len() <= words {
            continue;
        }
        if let Some(taken) = takes(asked, before, label) {
            (best, words, *used) = (Some(at), label.len(), taken);
        }
    }
    best
}

/// `used` with a word that was asked for and was free for each word of a label. `None` when there is none for one of them.
fn takes<Word: PartialEq>(asked: &[Word], mut used: u64, label: &[Word]) -> Option<u64> {
    let count = asked.len().min(64);
    for word in label {
        let mut free = count;
        for at in 0..count {
            if free == count && used >> at & 1 == 0 && asked[at] == *word {
                free = at;
            }
        }
        if free == count {
            return None;
        }
        used |= 1 << free;
    }
    Some(used)
}

/// The choices and values that fit together, moved to the front in the order they came, and how many of each. A choice that is not
/// there any more goes, and so does a value that does not fit the choices, and the part's own takes its place. What is left has no
/// fault.
pub fn part_fitting<T: Clone + PartialEq>(
    sheet: &impl PartDatasheet<T>,
    picks: &mut [(T, PartValue<T>)],
    values: &mut [(T, PartValue<T>)],
) -> (usize, usize) {
    let outer = sheet.outer();
    // An outer choice that is not there would hide the sets that come with the part's own.
    let count = to_front(picks, |(name, label)| outer.iter().find(|set| set.name == *name).is_none_or(|set| set.labels.contains(label)));
    let inner = sheet.inner(part_chosen(sheet, &picks[..count]).outer());
    let is_there = |(name, label): &(T, PartValue<T>)| outer.iter().chain(inner).find(|set| set.name == *name).is_some_and(|set| set.labels.contains(label));
    let count = to_front(&mut picks[..count], is_there);
    let declared = sheet.declared(&part_chosen(sheet, &picks[..count]));
    let held = to_front(values, |value| {
        let mut fits = true;
        part_check(declared, std::slice::from_ref(value), &mut |_| fits = false);
        fits
    });
    (count, held)
}

fn to_front<One>(all: &mut [One], stays: impl Fn(&One) -> bool) -> usize {
    let mut count = 0;
    for at in 0..all.len() {
        if stays(&all[at]) {
            all.swap(count, at);
            count += 1;
        }
    }
    count
}

/// Why a part is not built, as far as it decides what can be done.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
#[cfg_attr(not(kani), derive(uniffi::Enum))]
#[cfg_attr(kani, derive(kani::Arbitrary))]
pub enum PartStop {
    /// What it is set to does not fit, or breaks a rule of the part.
    Values,
    /// Something in the project says of it what only the part may say.
    Sealed,
    /// Its copy is not what was added.
    Changed,
    /// Something that it needs is not held as it is needed.
    Open,
    /// The project does not hold it.
    Missing,
    /// It cannot be read or built here.
    Unreadable,
}

/// What a person can do about it.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
#[cfg_attr(not(kani), derive(uniffi::Enum))]
#[cfg_attr(kani, derive(kani::Arbitrary))]
pub enum PartRemedy {
    /// Set it to something else.
    Set,
    PutBack,
    MakeYours,
    /// Take it, or all that it needs, from the library as it is now.
    Take,
    TakeAway,
}

pub const PART_REMEDIES: [PartRemedy; 5] = [PartRemedy::Set, PartRemedy::PutBack, PartRemedy::MakeYours, PartRemedy::Take, PartRemedy::TakeAway];

/// Whether this can be offered. `is_own` is a part of the project's own, `is_thing` one that stands in the scene by itself and not in
/// a file, and `is_offered` one that the app's library has.
pub fn part_remedy_helps(stop: PartStop, remedy: PartRemedy, is_own: bool, is_thing: bool, is_offered: bool) -> bool {
    match remedy {
        PartRemedy::Set => stop == PartStop::Values && is_thing,
        PartRemedy::PutBack => stop == PartStop::Changed && !is_own,
        PartRemedy::MakeYours => matches!(stop, PartStop::Changed | PartStop::Sealed) && !is_own,
        PartRemedy::Take => matches!(stop, PartStop::Open | PartStop::Missing) && is_offered && !is_own,
        PartRemedy::TakeAway => is_thing,
    }
}

/// What the plus of a part of another project does.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
#[cfg_attr(not(kani), derive(uniffi::Enum))]
#[cfg_attr(kani, derive(kani::Arbitrary))]
pub enum PartGoods {
    /// It is taken from there and placed.
    New,
    /// The project has it, so one more is placed as it is here (D706).
    Held,
    /// The same, and the other project has it otherwise now. Taking that is a wish of its own.
    Newer,
    /// It cannot be taken, and is not here.
    Unfit,
}

/// `is_fit` says that nothing is known that keeps it from being taken, `is_held` that the open project has it, and `differs` that
/// taking it again would change something here or be a clash.
pub fn part_goods(is_fit: bool, is_held: bool, differs: bool) -> PartGoods {
    match (is_held, is_fit) {
        (true, true) if differs => PartGoods::Newer,
        (true, _) => PartGoods::Held,
        (false, true) => PartGoods::New,
        (false, false) => PartGoods::Unfit,
    }
}

/// What one tap on a way out of a clash does.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
#[cfg_attr(not(kani), derive(uniffi::Enum))]
#[cfg_attr(kani, derive(kani::Arbitrary))]
pub enum PartTap {
    /// All of it, and the part is added.
    Adds,
    /// It opens the other project, where the person goes on.
    Opens,
    /// There is nothing to tap. It is only said.
    Nothing,
}

/// How a way out is offered, or that it is left out. `is_there` is one that is gone in the other project, `is_own` one that makes an
/// own copy, `goes` says that it was tried with the part and everything would land, and `is_near` that the other project is on this
/// device.
pub fn part_tap(is_there: bool, is_own: bool, goes: bool, is_near: bool) -> Option<PartTap> {
    match (is_there, goes) {
        (true, _) => Some(if is_near { PartTap::Opens } else { PartTap::Nothing }),
        (false, true) => Some(PartTap::Adds),
        // An update that is not there yet can still be waited for.
        (false, false) => (!is_own).then_some(PartTap::Nothing),
    }
}
