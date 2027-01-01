//! The composer: when it is open, and which of its tools stand in its row while it is not.
//!
//! The tools are what can be chosen for a request: pictures, the assistant's model, the design, the kernel, the team. They
//! once stood only in the open card, and only the keyboard's focus opened it. When the focus was lost, so were they. Now
//! two things have to fail together. Whoever has the keyboard has the tools, in a window of any size. And where the
//! window has the room, the way to every tool is in the row at rest, whatever has the focus.
//!
//! A press outside the open card puts it back to rest (D583).

use super::columns::{MODEL, PANEL};
use super::spacing::{MARGIN, ROW, ROW_GAP, ROW_INSET, TARGET};

/// As wide as a window that has a panel beside the model. A narrower one, such as a phone, has a quiet row at rest.
pub const COMPOSER_WIDE: u32 = PANEL + MODEL;
/// The most that a name takes in the row at rest, such as that of the assistant's model, with the room around it.
pub const NAME: u32 = 120;
/// What the hint keeps when all else has its place: a word or two beside the microphone.
pub const HINT: u32 = 72;
/// What it keeps beside a name: all of "Ask for a change", or "What do you want to make?" where no buttons of the screen
/// stand beside the card, both a little smaller than usual.
pub const HINT_SHORT: u32 = 120;
pub const HINT_LONG: u32 = 168;

/// What is so at the moment.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[cfg_attr(not(kani), derive(uniffi::Record))]
#[cfg_attr(kani, derive(kani::Arbitrary))]
pub struct ComposerFacts {
    /// The whole window.
    pub window: u32,
    /// The row that the card shares with the screen's own buttons. 0 before it was laid out.
    pub row: u32,
    /// How many buttons of the screen's own there are.
    pub buttons: u32,
    /// How many names there are to show, the most important one first.
    pub names: u32,
    /// Text of a size for people who need it large.
    pub is_text_large: bool,
    /// The assistant works, and the row says what it does.
    pub is_working: bool,
    /// An answer or a problem has the place of the hint until it is put away.
    pub has_note: bool,
    /// Something else has the card: the project is paused, or somebody talks.
    pub is_taken: bool,
    /// The app gave the field the focus, as far as it knows.
    pub has_focus: bool,
    /// The system says that words are being written in the field.
    pub is_written_in: bool,
    /// Pictures are in the card, on their way or being picked.
    pub has_pictures: bool,
    /// A list of choices is open.
    pub is_choosing: bool,
    /// It was opened from the open card.
    pub chose_while_open: bool,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[cfg_attr(not(kani), derive(uniffi::Record))]
pub struct ComposerForm {
    /// Words above, and below them a row with every tool.
    pub is_open: bool,
    /// At rest: the plus menu is in the row. It has everything that the row has no room for.
    pub has_menu: bool,
    /// At rest: so many names are in the row.
    pub names: u32,
    /// No name is wider than this there.
    pub name_width: u32,
    /// At rest: the microphone is in the row.
    pub has_talk: bool,
    /// At rest: the hint would be cut short, so it is one word.
    pub is_hint_short: bool,
}

/// What the screen's buttons leave of the row for the card.
pub fn card_width(row: u32, buttons: u32) -> u32 {
    let beside = if buttons == 0 { 0 } else { buttons.saturating_mul(ROW).saturating_add(ROW_GAP) };
    row.saturating_sub(2 * MARGIN).saturating_sub(beside)
}

/// What the hint has of the card at rest beside the menu, the names and the microphone. Where the screen has no buttons of
/// its own, the one for a spoken conversation can stand there too.
pub fn hint_width(card: u32, buttons: u32, names: u32, has_talk: bool) -> u32 {
    let talk = if has_talk { TARGET } else { 0 };
    let converse = if buttons == 0 { TARGET } else { 0 };
    card.saturating_sub(3 * ROW_INSET + TARGET + talk + converse).saturating_sub(names.saturating_mul(NAME))
}

#[cfg_attr(not(kani), uniffi::export)]
pub fn composer_form(facts: ComposerFacts) -> ComposerForm {
    let card = card_width(facts.row, facts.buttons);
    // Two lines of a note need the room of a long hint. In less it stands alone, and putting it away brings the menu.
    let has_room = !facts.has_note || hint_width(card, facts.buttons, 0, true) >= HINT_LONG;
    let has_place = facts.window >= COMPOSER_WIDE && has_room;
    // A list that was opened from the row at rest leaves it at rest. Without the menu there, its button is in the open card.
    let opens_for_choice = facts.is_choosing && (facts.chose_while_open || !has_place);
    let is_open = !facts.is_taken && (facts.has_focus || facts.is_written_in || facts.has_pictures || opens_for_choice);
    let has_menu = has_place && !facts.is_taken && !is_open;
    if !has_menu {
        return ComposerForm { is_open, has_menu, names: 0, name_width: NAME, has_talk: true, is_hint_short: false };
    }
    let hint = if facts.buttons == 0 { HINT_LONG } else { HINT_SHORT };
    let fits = |names: u32| names <= facts.names && hint_width(card, facts.buttons, names, true) >= hint;
    let names = if facts.is_text_large || facts.is_working || facts.has_note {
        0
    } else if fits(2) {
        2
    } else if fits(1) {
        1
    } else {
        0
    };
    // The menu can start the microphone, and the microphone cannot open the menu.
    let has_talk = hint_width(card, facts.buttons, 0, true) >= HINT;
    let is_hint_short = facts.row > 0 && hint_width(card, facts.buttons, names, has_talk) < HINT_SHORT;
    ComposerForm { is_open, has_menu, names, name_width: NAME, has_talk, is_hint_short }
}

/// A finger or the pointer that came down and up again in one place, in points from a corner of the card.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[cfg_attr(not(kani), derive(uniffi::Record))]
#[cfg_attr(kani, derive(kani::Arbitrary))]
pub struct ComposerPress {
    pub x: i32,
    pub y: i32,
    /// The card. 0 before it was laid out.
    pub width: i32,
    pub height: i32,
    /// It was on something that the system has laid over the page of the card, such as an open menu.
    pub is_above: bool,
}

/// Whether the press puts the keyboard away. Whatever was pressed gets it as well, so a button needs no second tap.
#[cfg_attr(not(kani), uniffi::export)]
pub fn composer_left(facts: ComposerFacts, press: ComposerPress) -> bool {
    let is_laid_out = press.width > 0 && press.height > 0;
    let is_inside = press.x >= 0 && press.x < press.width && press.y >= 0 && press.y < press.height;
    (facts.has_focus || facts.is_written_in) && is_laid_out && !is_inside && !press.is_above
}

const _: () = assert!(HINT <= HINT_SHORT && HINT_SHORT <= HINT_LONG);
// A small button at the end of a name's room is still one that a finger finds.
const _: () = assert!(NAME >= TARGET);
