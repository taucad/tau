use crate::protocol::*;

/// From the words that name sessions to the other thing, when they stand at `is_near` side of their line.
fn from_the_words(space: u32, is_near: bool) -> u32 {
    space + SESSIONS_NEAR / 2 + if is_near { 0 } else { SESSIONS_FAR }
}

/// What the eye sees as empty between two things: the room between them, and what each leaves free for the finger.
fn seen(above: TalkPiece, below: TalkPiece, is_one_message: bool) -> u32 {
    space(above, below, is_one_message) + air(above) + air(below)
}

/// Two lines cannot come closer than their targets allow, whether they belong together or not.
fn are_lines(a: TalkPiece, b: TalkPiece) -> bool {
    a == TalkPiece::Line && b == TalkPiece::Line
}

/// Two things of one message are always closer than the same two of different messages. And those without room of their own
/// are closer than any two of different messages.
#[kani::proof]
fn what_belongs_together_stands_closer() {
    let (a, b, c, d): (TalkPiece, TalkPiece, TalkPiece, TalkPiece) = (kani::any(), kani::any(), kani::any(), kani::any());
    assert!(space(a, b, true) <= space(a, b, false));
    if air(a) + air(b) < APART {
        assert!(space(a, b, true) < space(a, b, false));
    }
    if air(a) == 0 && air(b) == 0 {
        assert!(seen(a, b, true) < seen(c, d, false));
    }
}

/// The names of sessions stand nearer to their own message than to any other, so an arc is never read the wrong way.
#[kani::proof]
fn sessions_are_nearest_to_their_message() {
    let (own, other): (TalkPiece, TalkPiece) = (kani::any(), kani::any());
    let own_below = from_the_words(space(own, TalkPiece::Sessions, true), true);
    let other_below = from_the_words(space(TalkPiece::Sessions, other, false), false);
    assert!(own_below < other_below);
    let own_above = from_the_words(space(TalkPiece::Sessions, own, true), true);
    let other_above = from_the_words(space(other, TalkPiece::Sessions, false), false);
    assert!(own_above < other_above);
}

/// The arc stands at its message, with nothing between them, whatever that is.
#[kani::proof]
fn an_arc_stands_at_its_message() {
    let own: TalkPiece = kani::any();
    assert!(space(own, TalkPiece::Sessions, true) == 0 && space(TalkPiece::Sessions, own, true) == 0);
}

/// Who speaks is seen from the space alone: a change of side is never as close as the same side going on. What each leaves
/// free for the finger is taken off, so that a line does not stand in a hole.
#[kani::proof]
fn a_change_of_side_is_wider() {
    let (a, b): (TalkPiece, TalkPiece) = (kani::any(), kani::any());
    kani::assume(a != TalkPiece::Sessions && b != TalkPiece::Sessions && !are_lines(a, b));
    let changes = (a == TalkPiece::Person) != (b == TalkPiece::Person);
    assert!(seen(a, b, false) == if changes { APART } else { NEXT });
    // And the same both ways.
    assert!(space(a, b, false) == space(b, a, false));
}

/// Pictures keep a usual size, and as many as there are.
#[kani::proof]
#[kani::unwind(10)]
fn a_picture_keeps_a_usual_size() {
    let side = picture_side(kani::any(), kani::any());
    assert!((PICTURE_LEAST..=PICTURE_MOST).contains(&side));
}

/// When the row goes on past the edge, it is seen: the last picture in sight is neither whole nor a sliver. That holds from
/// the narrowest phone to the widest the card gets, `Theme.barWidth`.
#[kani::proof]
#[kani::unwind(10)]
fn a_row_that_goes_on_looks_so() {
    let (width, count): (u32, u32) = (kani::any(), kani::any());
    kani::assume((260..=640).contains(&width));
    kani::assume(count <= 16 && count * (PICTURE + PICTURE_GAP) > width + PICTURE_GAP);
    let side = picture_side(width, count);
    assert!(is_cut(width, side));
}

/// Pictures of a message always end in line and fit the narrowest phone, a finger finds each, and no row but the last has
/// a gap. Nothing is hidden before there are more than the rows hold.
#[kani::proof]
fn sent_pictures_stand_in_full_rows() {
    let count: u32 = kani::any();
    let SentLayout { columns, side, shown } = sent_layout(count);
    assert!(columns * side + (columns - 1) * SENT_GAP == SENT_WIDTH);
    assert!(side >= TARGET);
    assert!(shown.div_ceil(columns) <= SENT_ROWS);
    assert!(shown == count || shown == columns * SENT_ROWS);
    // One picture alone in a row is the only one there is, or follows two full rows.
    assert!(count > 4 || count <= 1 || shown % columns != 1);
}

/// The way back is only offered when there is somewhere to go, never at the end of the conversation and never on the way
/// down. A finger at rest changes nothing.
#[kani::proof]
fn the_way_back_comes_on_the_way_up() {
    let (is_offered, moved, has_left, has_previous): (bool, i32, bool, bool) = kani::any();
    let offers = offers_previous(is_offered, moved, has_left, has_previous);
    let can = has_previous && has_left;
    assert!(!offers || (can && moved < TURN));
    if can && moved <= -TURN {
        assert!(offers);
    }
    if can && -TURN < moved && moved < TURN {
        assert!(offers == is_offered);
    }
}

/// The ways up and down do not flicker at the end: once one has come or gone there, the list has to move by more than a
/// finger at rest does before it changes back.
#[kani::proof]
fn the_end_is_left_and_reached_once() {
    let (had_left, before, now): (bool, u32, u32) = kani::any();
    let has_left = has_left_end(had_left, before);
    if has_left != had_left && has_left_end(has_left, now) != has_left {
        assert!(before.abs_diff(now) >= TURN as u32);
    }
    // Far away it is always left, and at the end never.
    assert!(before <= LEFT_BEHIND || has_left);
    assert!(before > AT_END || !has_left);
}

/// The list putting its own place right never turns the person round, and so never takes the way back away or brings it.
#[kani::proof]
fn only_the_person_turns_round() {
    let (is_offered, before, step, drawn, has_left, has_previous): (bool, i32, i32, i32, bool, bool) = kani::any();
    let moved = moved_by(before, step, drawn);
    let agree = step != 0 && drawn != 0 && (step < 0) == (drawn < 0);
    if agree {
        // It goes their way, by no more than either says, and by all of it once they have turned.
        assert!((moved < 0) == (step < 0));
        assert!(moved.abs_diff(before) <= step.unsigned_abs().min(drawn.unsigned_abs()) || (before < 0) != (step < 0));
        assert!(moved.unsigned_abs() >= step.unsigned_abs().min(drawn.unsigned_abs()));
    } else {
        assert!(moved == before);
        let offers = offers_previous(is_offered, before, has_left, has_previous);
        assert!(offers_previous(offers, moved, has_left, has_previous) == offers);
    }
}

/// Whoever has scrolled up is never pulled down, whatever is said meanwhile and however often. Only a list they left at its
/// end follows it.
#[kani::proof]
fn nobody_is_pulled_down() {
    let (followed, below, up): (bool, i32, bool) = kani::any();
    let (step, drawn): (i32, i32) = kani::any();
    let (next, is_held, can_go_up): (i32, bool, bool) = kani::any();
    kani::assume(below > 1);
    // One step of their own up, and it no longer follows.
    kani::assume(step < 0);
    assert!(!follows_end(followed, below, goes_up(step, drawn, true, false)));
    assert!(drawn >= 0 || !follows_end(followed, below, goes_up(step, drawn, false, false)));
    // From then on no new words bring it back, as long as the end is out of sight.
    let follows = follows_end(false, below, up);
    assert!(!follows && !goes_to_end(follows, below, is_held, can_go_up));
    // It follows again once they are at the end, and stays there when more is said.
    assert!(follows_end(false, 0, up));
    // Neither more words nor a list that puts its place right takes them away from it.
    if next > 1 {
        assert!(goes_to_end(follows_end(true, next, goes_up(step, drawn, false, true)), next, false, can_go_up));
        assert!(drawn < 0 || goes_to_end(follows_end(true, next, goes_up(step, drawn, false, false)), next, false, can_go_up));
    }
}

/// A list in a hand is left alone, and one that stands at its end has nowhere to go, so bringing it there comes to rest.
#[kani::proof]
fn the_way_to_the_end_comes_to_rest() {
    let (follows, below, is_held, can_go_up): (bool, i32, bool, bool) = kani::any();
    let goes = goes_to_end(follows, below, is_held, can_go_up);
    assert!(!goes || !is_held);
    assert!(!goes || !(-1..=1).contains(&below));
}
