use crate::protocol::*;

/// A window is wide when a panel has room beside the model. Said here again, because the text styles have a `WIDE` of
/// their own: a rule that moves away from this no longer passes.
const WIDE: u32 = PANEL + MODEL;

/// In a wide window every tool can be reached whenever there is a composer, whatever has the focus or lost it: the card is
/// open, or the menu that has them all is in the row. Only a note in a narrow column has the row to itself until it is put
/// away, and the keyboard or a list still opens the card then.
#[kani::proof]
fn a_wide_window_never_loses_the_tools() {
    let facts: ComposerFacts = kani::any();
    let form = composer_form(facts);
    if facts.window >= WIDE && !facts.is_taken {
        let without = composer_form(ComposerFacts { has_note: false, ..facts });
        assert!(without.is_open || without.has_menu);
        assert!(form.is_open || form.has_menu || facts.has_note);
    }
    // A list always has the button that it opens at.
    if facts.is_choosing && !facts.is_taken {
        assert!(form.is_open || form.has_menu);
    }
    // Never both, or there would be two of each.
    assert!(!(form.is_open && form.has_menu));
}

/// In a window of any size whoever writes has the tools. The word of the app or that of the system is enough, so one of
/// them alone can be wrong.
#[kani::proof]
fn whoever_writes_has_the_tools() {
    let facts: ComposerFacts = kani::any();
    let form = composer_form(facts);
    if !facts.is_taken && (facts.has_focus || facts.is_written_in) {
        assert!(form.is_open);
    }
    if facts.is_taken {
        assert!(!form.is_open && !form.has_menu);
    }
}

/// A list that was opened from the row at rest does not move the row, so it stays at its button. One that was opened from
/// the card keeps the card open beneath it.
#[kani::proof]
fn a_list_stays_at_its_button() {
    let facts: ComposerFacts = kani::any();
    let before = ComposerFacts { is_choosing: false, ..facts };
    let after = ComposerFacts { is_choosing: true, chose_while_open: composer_form(before).is_open, ..facts };
    if composer_form(before).has_menu {
        assert!(composer_form(after) == composer_form(before));
    }
    // The list takes the focus with it.
    let covered = ComposerFacts { has_focus: false, is_written_in: false, ..after };
    if composer_form(before).is_open {
        assert!(composer_form(covered).is_open);
    }
}

/// What stands in the row leaves the hint its room, and no name stands there that does not exist.
#[kani::proof]
fn the_hint_keeps_its_room() {
    let facts: ComposerFacts = kani::any();
    let form = composer_form(facts);
    let card = card_width(facts.row, facts.buttons);
    assert!(form.names <= facts.names);
    if form.has_menu && form.has_talk {
        assert!(hint_width(card, facts.buttons, form.names, true) >= HINT);
    }
    // A whole hint has the room for it.
    if form.has_menu && facts.row > 0 && !form.is_hint_short {
        assert!(hint_width(card, facts.buttons, form.names, form.has_talk) >= HINT_SHORT);
    }
    if form.names > 0 {
        assert!(form.has_menu && form.has_talk);
        assert!(hint_width(card, facts.buttons, form.names, true) >= HINT_SHORT && !form.is_hint_short);
    }
}

/// The narrowest column that a wide window gives a model has room for the menu beside its three buttons.
#[kani::proof]
fn the_menu_always_fits() {
    let (row, buttons): (u32, u32) = (kani::any(), kani::any());
    kani::assume(row >= MODEL && buttons <= 3);
    let taken = 3 * ROW_INSET + TARGET + if buttons == 0 { TARGET } else { 0 };
    assert!(card_width(row, buttons) >= taken);
}

/// A row that grows never loses a tool.
#[kani::proof]
fn more_room_never_takes_a_tool_away() {
    let facts: ComposerFacts = kani::any();
    let (window, row): (u32, u32) = (kani::any(), kani::any());
    kani::assume(window >= facts.window && row >= facts.row);
    let (before, after) = (composer_form(facts), composer_form(ComposerFacts { window, row, ..facts }));
    if before.has_menu {
        assert!(after.has_menu && after.names >= before.names && (after.has_talk || !before.has_talk));
    }
}
