//! Nothing that is said aloud is lost, or written down as somebody else's.

use crate::protocol::*;

#[kani::proof]
fn no_word_is_lost_or_changes_its_speaker() {
    let (last, from): (Option<Speaker>, Speaker) = kani::any();
    let (is_empty, is_late, person_spoke): (bool, bool, bool) = kani::any();
    // Whoever has the last line has a line.
    kani::assume(last != Some(Speaker::Person) || person_spoke);
    match piece_goes(last, from, is_empty, is_late, person_spoke) {
        // An empty piece never cuts in two what the other one says.
        PieceGoes::Now => assert!(!is_empty),
        PieceGoes::OntoLast => assert!(last == Some(from)),
        PieceGoes::OntoPerson => assert!(from == Speaker::Person && person_spoke),
        PieceGoes::Nowhere => assert!(is_empty),
    }
}

/// The person's newest words begin after the last whole line that they answered, and none of the voice's whole lines is
/// among them. For up to six lines; each more repeats the same step.
#[kani::proof]
#[kani::unwind(8)]
fn the_newest_words_are_all_the_persons() {
    let lines: [SaidLine; 6] = kani::any();
    let count: usize = kani::any_where(|count| *count <= 6);
    let lines = &lines[..count];
    let (begin, last) = (newest_begin(lines), persons_last(lines));
    assert!(begin <= count);
    let end = last.unwrap_or(count);
    assert!(last.is_none() || begin <= end);
    for place in 0..count {
        let line = lines[place];
        let ends = line.speaker == Speaker::Assistant && line.is_whole;
        assert!(!(ends && begin <= place && place < end));
        assert!(place + 1 != begin || ends);
        // Nothing that the person said comes after their last line.
        assert!(last.is_some_and(|last| place <= last) || line.speaker == Speaker::Assistant);
    }
    kani::cover!(begin > 0 && last.is_some_and(|last| last > begin));
}

/// What the person says is always kept, and never in a line of the voice. Lines of two speakers never join.
#[kani::proof]
fn what_the_person_says_is_kept_as_theirs() {
    let (last, from, is_repeating): (Option<Speaker>, Speaker, bool) = kani::any();
    match words_go(last, from, is_repeating) {
        WordsGo::OntoLast => assert!(last == Some(from)),
        WordsGo::NewLine => assert!(last != Some(from)),
        WordsGo::NotKept => assert!(from == Speaker::Assistant && is_repeating),
    }
    assert!(!lines_join(last, from) || (last == Some(from) && from == Speaker::Person));
    assert!(is_whole(Speaker::Person, kani::any(), kani::any()));
}

/// The caption never has the words of both, and words that follow at once are never cut. For any times, damaged ones too.
#[kani::proof]
fn a_caption_is_of_one_speaker() {
    let (last, from): (Option<Speaker>, Speaker) = kani::any();
    let (until, start): (f64, f64) = kani::any();
    let anew = begins_anew(last, until, from, start);
    assert!(last == Some(from) || anew);
    assert!(!(last == Some(from) && start <= until) || !anew);
}
