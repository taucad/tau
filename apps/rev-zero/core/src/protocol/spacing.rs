//! Where things stand in a conversation and in the card to write in, in points.
//!
//! One idea is behind all of it: what belongs together stands closer than what does not. The numbers here are the only
//! ones, and those that depend on each other are checked when this is compiled. So a change that breaks a rule does not
//! build. The app draws from `spacing`, `space` and `picture_side` and has no numbers of its own.

/// The smallest thing a finger is asked to hit. `Theme.target` reads it.
pub const TARGET: u32 = 44;
/// The edge of the screen.
pub const MARGIN: u32 = 16;

/// Between two things of one message.
pub const WITHIN: u32 = 8;
/// Between two messages from the same side.
pub const NEXT: u32 = 16;
/// Between what the person said and what others said, and around sessions.
pub const APART: u32 = 24;

/// The bubble: its corners, and the room around its words.
pub const BUBBLE_RADIUS: u32 = 22;
pub const BUBBLE_SIDE: u32 = 16;
pub const BUBBLE_TOP: u32 = 12;
/// In a list the words stand this far in, all lines of them below each other, and the mark stands in that room.
pub const LIST_WORDS: u32 = 24;
/// A mark before a line of words, such as a tick or a wheel that turns, stands in the middle of a square of this side,
/// whatever it is, and the words begin this far from it. So the words line up when one thing is done and the next goes on.
pub const MARK: u32 = 20;
pub const MARK_WORDS: u32 = 8;
/// What a long message of the person leaves free at the other side, so that it is seen at once whose it is.
pub const PERSON_FREE: u32 = 36;

/// The line that names the sessions of a message. Its words stand in the middle of the part that touches the bubble, and
/// the rest is room for the finger at the side away from it.
pub const SESSIONS_NEAR: u32 = 36;
pub const SESSIONS_FAR: u32 = 8;
/// One line of such a name is this high. Several names on one arc are read as one list, so they stand closer than the parts
/// of a message.
pub const SESSIONS_WORDS: u32 = 20;
pub const SESSIONS_BETWEEN: u32 = WITHIN / 2;
/// A quiet line is as high as a finger needs, and its small words leave this much of it empty above and below them.
pub const LINE_AIR: u32 = 12;
/// The arc at the bubble to those words, from the side of the bubble: an even quarter of a round, a little wider than high.
pub const ARC_START: u32 = 9;
pub const ARC_END: u32 = 23;
pub const ARC_WORDS: u32 = 32;
/// What the arc leaves free between itself and the bubble. It never touches it.
pub const ARC_FREE: u32 = 5;
/// It ends at the middle of the words.
pub const ARC_HEIGHT: u32 = SESSIONS_NEAR / 2 - ARC_FREE;
/// The same for each further name on it.
pub const ARM_HEIGHT: u32 = 12;

/// The card to write in, and a card of the conversation.
pub const CARD_RADIUS: u32 = 26;
/// One line in the card to write in is this high at rest, and so are the buttons beside it. The same corners then make its
/// ends round, and they stay as they are when it opens.
pub const ROW: u32 = CARD_RADIUS * 2;
/// A button in it has the same room on three sides.
pub const ROW_INSET: u32 = (ROW - TARGET) / 2;
/// The gap between the buttons and the card, which is narrower than the edge of the screen.
pub const ROW_GAP: u32 = WITHIN;
/// What is above and below a row at the bottom or the top of a column beside the model.
pub const ROW_AIR: u32 = 12 + WITHIN;
/// The card open in a low window: one line of words, with 12 around it, over the row of its buttons.
pub const ROW_OPEN: u32 = 38 + TARGET + ROW_INSET;
/// A column beside the model that is lower than this leaves out its title. With the keyboard up on a phone on its side,
/// there is room for the card to write in and not for both.
pub const TITLED: u32 = ROW_AIR + TARGET + ROW_AIR + ROW_OPEN + TARGET;
/// From the edge of a card of the conversation to its words.
pub const CARD_SIDE: u32 = 20;
/// An answer that can be tapped lies this far inside its card, and its corners follow those of the card.
pub const OPTION_INSET: u32 = 4;
pub const OPTION_RADIUS: u32 = CARD_RADIUS - OPTION_INSET;
/// A picture in the card to write in stands this far from its edge, and its corners follow those of the card.
pub const PICTURE_INSET: u32 = 8;
pub const PICTURE_RADIUS: u32 = CARD_RADIUS - PICTURE_INSET;
pub const PICTURE_GAP: u32 = 4;
/// The sides a picture may have, and the one it has when nothing speaks against it.
pub const PICTURE_LEAST: u32 = 72;
pub const PICTURE: u32 = 80;
pub const PICTURE_MOST: u32 = 88;
/// The button that takes a picture out, and how far it stands from the picture's corner.
pub const REMOVE: u32 = 24;
pub const REMOVE_INSET: u32 = 8;
/// From the pictures to the words.
pub const PICTURE_WORDS: u32 = 16;

/// Pictures of a message stand over its words in rows of two or three. A full row is always this wide, so it ends in line
/// with the one below it, and it fits beside the margins of the narrowest phone, which is 320 wide.
pub const SENT_WIDTH: u32 = 288;
pub const SENT_GAP: u32 = 6;
/// More rows than this would push the words off the screen. The last picture says how many more there are.
pub const SENT_ROWS: u32 = 3;

/// Of long words these many lines are seen at first, the last one fading: of what the person said, and of what sessions
/// said to each other.
pub const FOLD_PERSON: u32 = 6;
pub const FOLD_PASSED: u32 = 4;
/// And at least this many more have to be there, or opening them would not be worth a tap.
pub const FOLD_LEAST: u32 = 2;

/// The conversation is left further up than this when there is something to go down to.
pub const LEFT_BEHIND: u32 = 160;
/// And it is at its end again only this near to it. With one line for both, an answer that grows or a list that finds out
/// how high it is would make the ways up and down come and go at that line.
pub const AT_END: u32 = 80;
/// Someone who scrolls this far without turning round means that direction. Less is a finger that comes to rest.
pub const TURN: i32 = 24;

/// So many parts of a conversation are drawn at first, and so many more each time.
pub const DRAWN: u32 = 40;
/// With more than this an answer that is written would make the app stand still.
pub const DRAWN_MOST: u32 = 160;

const _: () = assert!(DRAWN * 2 <= DRAWN_MOST);
// What takes someone away from the end is more than a finger that comes to rest.
const _: () = assert!(AT_END + TURN as u32 <= LEFT_BEHIND);
// An arc starts within the bubble, its words stand clear of it, and a finger finds the line.
const _: () = assert!(ARC_START < ARC_END && ARC_END + 8 <= ARC_WORDS);
const _: () = assert!(ARC_FREE >= 4 && ARC_FREE < SESSIONS_NEAR / 2);
// It is wider than high, and by so little that it looks round.
const _: () = assert!(ARC_HEIGHT <= ARC_END - ARC_START && ARC_END - ARC_START <= ARC_HEIGHT + 2);
const _: () = assert!(SESSIONS_NEAR + SESSIONS_FAR >= TARGET);
// Names on one arc stand closer than a finger likes, but no closer than the 24 that WCAG 2.2 asks for, and as wide as the
// conversation. The first one still stands further from the bubble than from the next name, or as far.
const _: () = assert!(SESSIONS_WORDS + SESSIONS_BETWEEN >= 24 && SESSIONS_BETWEEN % 2 == 0);
const _: () = assert!((SESSIONS_NEAR - SESSIONS_WORDS) % 2 == 0 && (SESSIONS_NEAR - SESSIONS_WORDS) / 2 >= SESSIONS_BETWEEN);
// The round part of the next arm begins where its row does, or lower, and it looks as round as the first one.
const _: () = assert!(ARM_HEIGHT <= (SESSIONS_WORDS + SESSIONS_BETWEEN) / 2);
const _: () = assert!(ARM_HEIGHT <= ARC_END - ARC_START && ARC_END - ARC_START <= ARM_HEIGHT + 2);
// One line of footnote is 18 high.
const _: () = assert!(LINE_AIR * 2 + 18 <= TARGET);
// A message of one line has round ends, and no larger corners than it is high.
const _: () = assert!(BUBBLE_TOP * 2 + 20 >= BUBBLE_RADIUS * 2);
// Three buttons leave the card more room than they take, on a phone 393 wide, and a button in the card has room around it.
const _: () = assert!(ROW > TARGET && ROW_INSET * 2 + TARGET == ROW);
const _: () = assert!(3 * ROW < 393 - 2 * MARGIN - ROW_GAP - 3 * ROW);
// Above the keyboard, which leaves 116 below the bar of a phone on its side, the open card fits. A column reaches up beside
// that bar, which takes 62 more, and has no room for its title then. Without the keyboard the title is there, also on the
// lowest phone that has a column: 375, less the edge below.
const _: () = assert!(ROW_AIR + ROW_OPEN <= 116 && TITLED > 116 + 62 && TITLED <= 375 - 21);
// The words of a card start no further out than its corners allow.
const _: () = assert!(PICTURE_INSET < CARD_RADIUS);
// The words of an answer to tap stand below those of the question, and one of a single line has round ends.
const _: () = assert!(OPTION_INSET + BUBBLE_SIDE == CARD_SIDE && OPTION_RADIUS * 2 == TARGET);
const _: () = assert!(WITHIN < NEXT && NEXT < APART);
// There is room for a mark such as "10." before the words of a list.
const _: () = assert!(LIST_WORDS >= NEXT);
// The widest mark, a sign of warning, is 18 wide. The system's small wheel is about 15.
const _: () = assert!(MARK >= 18);
// The targets of two buttons side by side do not meet, though each is larger than what is seen of it.
const _: () = assert!(REMOVE + 2 * REMOVE_INSET <= TARGET && PICTURE_LEAST + PICTURE_GAP >= TARGET);
const _: () = assert!(PICTURE_LEAST <= PICTURE && PICTURE <= PICTURE_MOST);

const _: () = assert!(SENT_WIDTH + 2 * MARGIN <= 320);
const _: () = assert!((SENT_WIDTH - SENT_GAP) % 2 == 0 && (SENT_WIDTH - 2 * SENT_GAP) % 3 == 0);
const _: () = assert!((SENT_WIDTH - 2 * SENT_GAP) / 3 >= TARGET);

const _: () = assert!(FOLD_LEAST >= 2 && FOLD_PASSED > FOLD_LEAST && FOLD_PERSON > FOLD_LEAST);

/// What can stand in a conversation.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[cfg_attr(not(kani), derive(uniffi::Enum))]
#[cfg_attr(kani, derive(kani::Arbitrary))]
pub enum TalkPiece {
    /// Words of the person, sent or still waiting, with their pictures.
    Person,
    /// Words of the assistant, a session or the app.
    Answer,
    /// The sessions a message came from or went to.
    Sessions,
    /// One quiet line: what was done, or what passed between sessions.
    Line,
    /// Something larger than a line: work that goes on, or a question.
    Card,
}

/// What a piece leaves empty at its own edge, as room for the finger. It looks like space and counts as such.
pub fn air(piece: TalkPiece) -> u32 {
    match piece {
        TalkPiece::Sessions => SESSIONS_FAR,
        TalkPiece::Line => LINE_AIR,
        _ => 0,
    }
}

/// The room between two things that stand one below the other.
#[cfg_attr(not(kani), uniffi::export)]
pub fn space(above: TalkPiece, below: TalkPiece, is_one_message: bool) -> u32 {
    let has_sessions = above == TalkPiece::Sessions || below == TalkPiece::Sessions;
    let seen = if is_one_message {
        // The arc stands at the bubble, and its own height has the room between them.
        if has_sessions { 0 } else { WITHIN }
    } else if has_sessions || (above == TalkPiece::Person) != (below == TalkPiece::Person) {
        APART
    } else {
        NEXT
    };
    seen.saturating_sub(air(above) + air(below))
}

/// How large the pictures in the card are. When not all of them fit, the last one in sight is cut, and by enough to be
/// seen as cut: never at its edge, where the row would look complete. `width` is from the first picture to the edge of the
/// card.
#[cfg_attr(not(kani), uniffi::export)]
pub fn picture_side(width: u32, count: u32) -> u32 {
    if count == 0 || (count as u64) * (PICTURE + PICTURE_GAP) as u64 <= width as u64 + PICTURE_GAP as u64 {
        return PICTURE;
    }
    // The nearest to the usual size.
    let mut away = 0;
    while away <= PICTURE_MOST - PICTURE {
        if is_cut(width, PICTURE + away) {
            return PICTURE + away;
        }
        if is_cut(width, PICTURE - away) {
            return PICTURE - away;
        }
        away += 1;
    }
    PICTURE
}

/// Whether between a quarter and three quarters of the last picture in sight are seen.
pub fn is_cut(width: u32, side: u32) -> bool {
    let seen = width % (side + PICTURE_GAP);
    seen * 4 >= side && seen * 4 <= side * 3
}

/// How the pictures of a message are laid out.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[cfg_attr(not(kani), derive(uniffi::Record))]
pub struct SentLayout {
    pub columns: u32,
    pub side: u32,
    /// How many are shown.
    pub shown: u32,
}

/// Few pictures are large, and many are small. Two or four are rows of two, so that no picture stands alone below others.
#[cfg_attr(not(kani), uniffi::export)]
pub fn sent_layout(count: u32) -> SentLayout {
    let columns = if count <= 2 || count == 4 { 2 } else { 3 };
    SentLayout {
        columns,
        side: (SENT_WIDTH - (columns - 1) * SENT_GAP) / columns,
        shown: count.min(columns * SENT_ROWS),
    }
}

/// Whether the person has left the end of the conversation, which is `behind` below what they see.
#[cfg_attr(not(kani), uniffi::export)]
pub fn has_left_end(had_left: bool, behind: u32) -> bool {
    behind > if had_left { AT_END } else { LEFT_BEHIND }
}

/// How far the person has moved the list since they last turned round, below zero on the way up. `step` is how far it went now.
#[cfg_attr(not(kani), uniffi::export)]
pub fn moved_by(moved: i32, step: i32) -> i32 {
    if step == 0 || (step < 0) == (moved < 0) {
        moved.saturating_add(step)
    } else {
        step
    }
}

/// Whether the conversation stays at its end when more is said. It does for whoever is there, and for nobody else.
/// `followed` is what this said last. `below` is how far the end is below what is seen, less than zero when there is empty
/// room under it. Only a `step` up in a hand ends it: the end also moves away from someone who has not moved, and the system
/// moves a list by itself when a bar or a page over it comes.
#[cfg_attr(not(kani), uniffi::export)]
pub fn follows_end(followed: bool, below: i32, step: i32, is_held: bool) -> bool {
    below <= 1 || (followed && !(step < 0 && is_held))
}

/// Whether the list has to be brought to its end: it moved away from someone who `follows` it, or it got lower and left
/// empty room. Never out of a hand.
#[cfg_attr(not(kani), uniffi::export)]
pub fn goes_to_end(follows: bool, below: i32, is_held: bool, can_go_up: bool) -> bool {
    !is_held && ((follows && below > 1) || (below < -1 && can_go_up))
}

/// Whether the way to the start of the message before is offered. `moved` is from `moved_by` and `has_left` from
/// `has_left_end`. It is offered on the way up and goes on the way down, so it is never in the way of someone who only
/// reads on.
#[cfg_attr(not(kani), uniffi::export)]
pub fn offers_previous(is_offered: bool, moved: i32, has_left: bool, has_previous: bool) -> bool {
    if !has_previous || !has_left || moved >= TURN {
        return false;
    }
    is_offered || moved <= -TURN
}

/// Which part of a conversation of `count` is the first one drawn. All that are drawn are laid out, so that none has a height
/// that is guessed, and a long conversation begins with its last ones only. `first` is where it began, and it keeps that while
/// it `keeps` its place. Otherwise it begins again when more has been said than is laid out quickly.
#[cfg_attr(not(kani), uniffi::export)]
pub fn first_drawn(count: u32, first: Option<u32>, keeps: bool) -> u32 {
    match first {
        Some(first) if first < count && (keeps || count - first <= DRAWN_MOST) => first,
        _ => count.saturating_sub(DRAWN),
    }
}

/// Where it begins once earlier parts are drawn too. `first` is the first one that is needed.
#[cfg_attr(not(kani), uniffi::export)]
pub fn earlier_drawn(first: u32) -> u32 {
    first.saturating_sub(DRAWN)
}

/// Whether earlier parts are drawn now: what is above what is seen is less than one `room` high. Never in a hand, because the
/// list would lose its swing.
#[cfg_attr(not(kani), uniffi::export)]
pub fn draws_earlier(first: u32, above: i32, room: u32, is_held: bool) -> bool {
    first > 0 && !is_held && i64::from(above) < i64::from(room)
}

/// So many turns without another height, and the earlier parts are laid out.
pub const GROWTH_CALM: u32 = 6;
/// Nothing is waited for longer than so many turns.
pub const GROWTH_MOST: u32 = 200;

/// Whether the earlier parts have come, so that the list no longer has to be put right for them. The app waits a moment for
/// each turn. A busy device lays them out late, and time alone says nothing about it: the list `has_grown`, and has been
/// `calm` for some turns since.
#[cfg_attr(not(kani), uniffi::export)]
pub fn growth_is_over(has_grown: bool, calm: u32, turns: u32) -> bool {
    (has_grown && calm >= GROWTH_CALM) || turns >= GROWTH_MOST
}

/// The numbers above, for the app to draw with.
#[derive(Clone, Copy, Debug, PartialEq)]
#[cfg_attr(not(kani), derive(uniffi::Record))]
pub struct Spacing {
    pub target: f64,
    pub margin: f64,
    pub within: f64,
    pub bubble_radius: f64,
    pub bubble_side: f64,
    pub bubble_top: f64,
    pub list_words: f64,
    pub mark: f64,
    pub mark_words: f64,
    pub person_free: f64,
    pub sessions_near: f64,
    pub sessions_far: f64,
    pub sessions_words: f64,
    pub sessions_between: f64,
    pub line_air: f64,
    pub arc_start: f64,
    pub arc_end: f64,
    pub arc_words: f64,
    pub arc_free: f64,
    pub arc_height: f64,
    pub arm_height: f64,
    pub card_radius: f64,
    pub row: f64,
    pub row_inset: f64,
    pub row_gap: f64,
    pub titled: f64,
    pub card_side: f64,
    pub option_inset: f64,
    pub option_radius: f64,
    pub picture_inset: f64,
    pub picture_radius: f64,
    pub picture_gap: f64,
    pub picture_most: f64,
    pub picture_words: f64,
    pub sent_gap: f64,
    pub remove: f64,
    pub remove_inset: f64,
    pub fold_person: u32,
    pub fold_passed: u32,
    pub fold_least: u32,
}

#[cfg_attr(not(kani), uniffi::export)]
pub fn spacing() -> Spacing {
    Spacing {
        target: TARGET.into(),
        margin: MARGIN.into(),
        within: WITHIN.into(),
        bubble_radius: BUBBLE_RADIUS.into(),
        bubble_side: BUBBLE_SIDE.into(),
        bubble_top: BUBBLE_TOP.into(),
        list_words: LIST_WORDS.into(),
        mark: MARK.into(),
        mark_words: MARK_WORDS.into(),
        person_free: PERSON_FREE.into(),
        sessions_near: SESSIONS_NEAR.into(),
        sessions_far: SESSIONS_FAR.into(),
        sessions_words: SESSIONS_WORDS.into(),
        sessions_between: SESSIONS_BETWEEN.into(),
        line_air: LINE_AIR.into(),
        arc_start: ARC_START.into(),
        arc_end: ARC_END.into(),
        arc_words: ARC_WORDS.into(),
        arc_free: ARC_FREE.into(),
        arc_height: ARC_HEIGHT.into(),
        arm_height: ARM_HEIGHT.into(),
        card_radius: CARD_RADIUS.into(),
        row: ROW.into(),
        row_inset: ROW_INSET.into(),
        row_gap: ROW_GAP.into(),
        titled: TITLED.into(),
        card_side: CARD_SIDE.into(),
        option_inset: OPTION_INSET.into(),
        option_radius: OPTION_RADIUS.into(),
        picture_inset: PICTURE_INSET.into(),
        picture_radius: PICTURE_RADIUS.into(),
        picture_gap: PICTURE_GAP.into(),
        picture_most: PICTURE_MOST.into(),
        picture_words: PICTURE_WORDS.into(),
        sent_gap: SENT_GAP.into(),
        remove: REMOVE.into(),
        remove_inset: REMOVE_INSET.into(),
        fold_person: FOLD_PERSON,
        fold_passed: FOLD_PASSED,
        fold_least: FOLD_LEAST,
    }
}
