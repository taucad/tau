use crate::protocol::*;

/// From the words that name sessions to the other thing, when they stand at `is_near` side of their line.
fn from_the_words(space: u32, is_near: bool) -> u32 {
    space + SESSIONS_NEAR / 2 + if is_near { 0 } else { SESSIONS_FAR }
}

/// Two things of one message are always closer than any two of different messages, as they are seen: the room for the
/// finger beside the names of sessions looks empty and counts.
#[kani::proof]
fn what_belongs_together_stands_closer() {
    let (a, b, c, d): (TalkPiece, TalkPiece, TalkPiece, TalkPiece) = (kani::any(), kani::any(), kani::any(), kani::any());
    let seen = |above: TalkPiece, below: TalkPiece| {
        let sessions = (above == TalkPiece::Sessions) as u32 + (below == TalkPiece::Sessions) as u32;
        space(above, below, false) + sessions * SESSIONS_FAR
    };
    assert!(space(a, b, true) < seen(c, d));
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

/// The arc touches its message, whatever that is.
#[kani::proof]
fn an_arc_touches_its_message() {
    let own: TalkPiece = kani::any();
    assert!(space(own, TalkPiece::Sessions, true) == 0 && space(TalkPiece::Sessions, own, true) == 0);
}

/// Who speaks is seen from the space alone: a change of side is never as close as the same side going on.
#[kani::proof]
fn a_change_of_side_is_wider() {
    let (a, b): (TalkPiece, TalkPiece) = (kani::any(), kani::any());
    kani::assume(a != TalkPiece::Sessions && b != TalkPiece::Sessions);
    let changes = (a == TalkPiece::Person) != (b == TalkPiece::Person);
    assert!(space(a, b, false) == if changes { APART } else { NEXT });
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
