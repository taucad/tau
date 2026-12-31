use crate::protocol::{PartWordPlace, part_word_counts};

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
