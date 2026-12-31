//! Every hash there is, and every text of up to one byte more than a hash or a pin has.

use crate::any_below;
use crate::protocol::{PartHash, PartPin, part_hash_read, part_hash_text, part_pin_read, part_pin_text};

/// What is written is read as what it was.
#[kani::proof]
#[kani::unwind(73)]
fn a_pin_comes_back() {
    let hash = PartHash(kani::any());
    assert!(part_hash_read(&part_hash_text(hash)) == Some(hash));
    assert!(part_pin_read(&part_pin_text(PartPin(hash))) == Some(PartPin(hash)));
}

/// A hash can be written in one way only, so two texts that differ never name one content.
#[kani::proof]
#[kani::unwind(66)]
fn only_its_own_text_is_a_hash() {
    let bytes: [u8; 65] = kani::any();
    let text = &bytes[..any_below(66)];
    if let Some(hash) = part_hash_read(text) {
        assert!(text.len() == 64);
        let at = any_below(64);
        assert!(part_hash_text(hash)[at] == text[at]);
    }
}

#[kani::proof]
#[kani::unwind(73)]
fn only_its_own_text_is_a_pin() {
    let bytes: [u8; 72] = kani::any();
    let text = &bytes[..any_below(73)];
    if let Some(pin) = part_pin_read(text) {
        assert!(text.len() == 71);
        let at = any_below(71);
        assert!(part_pin_text(pin)[at] == text[at]);
    }
}
