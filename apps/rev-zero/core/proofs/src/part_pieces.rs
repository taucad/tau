//! Four pieces and up to three joints between them: chains, stars, circles, and pieces that stand alone.

use crate::any_below;
use crate::protocol::{PartPiecesFault, part_is_open, part_is_whole, part_pieces_ok};

const MOST: usize = 4;
const JOINTS: usize = 3;

/// Whether no joint leads out of a set of pieces.
fn is_closed(set: u8, joints: &[[usize; 2]]) -> bool {
    joints.iter().all(|[one, other]| (set >> one & 1) == (set >> other & 1))
}

/// A part is taken exactly when no joint holds a piece to itself, and no set of pieces that is fast to nothing else is without a
/// seat. So no piece of a part that got in can be left in the air once the part's seats are fastened.
#[kani::proof]
#[kani::unwind(6)]
fn no_piece_is_left_in_the_air() {
    let seats: [bool; MOST] = kani::any();
    let all: [[usize; 2]; JOINTS] = std::array::from_fn(|_| [any_below(MOST), any_below(MOST)]);
    let joints = &all[..any_below(JOINTS + 1)];
    let set: u8 = kani::any();
    kani::assume(set > 0 && set < 1 << MOST && is_closed(set, joints));
    let has_seat = (0..MOST).any(|piece| seats[piece] && set >> piece & 1 == 1);
    match part_pieces_ok(&seats, joints) {
        Ok(()) => assert!(has_seat && joints.iter().all(|[one, other]| one != other)),
        Err(PartPiecesFault::SamePiece(at)) => assert!(joints[at][0] == joints[at][1]),
        // Every set with this piece in it that nothing leads out of holds the smallest one, so a seat there would be further out.
        Err(PartPiecesFault::Loose(piece)) => assert!(!seats[piece]),
    }
}

/// A part that is refused for a loose piece has a set of pieces round that one which no joint leaves and that has no seat.
#[kani::proof]
#[kani::unwind(6)]
fn what_is_refused_would_be_left_in_the_air() {
    let seats: [bool; MOST] = kani::any();
    let all: [[usize; 2]; JOINTS] = std::array::from_fn(|_| [any_below(MOST), any_below(MOST)]);
    let joints = &all[..any_below(JOINTS + 1)];
    let Err(PartPiecesFault::Loose(piece)) = part_pieces_ok(&seats, joints) else { return };
    // The smallest set that nothing leads out of, found by taking in the other side of each joint until nothing changes.
    let mut set = 1_u8 << piece;
    for _ in 0..MOST {
        for [one, other] in joints {
            if set >> one & 1 == 1 {
                set |= 1 << other;
            }
            if set >> other & 1 == 1 {
                set |= 1 << one;
            }
        }
    }
    assert!(is_closed(set, joints));
    assert!((0..MOST).all(|at| !seats[at] || set >> at & 1 == 0));
}

/// Of a part that got in and joins two things, and of which nothing is told, every piece hangs on one that is held. That is the hinge
/// whose two leaves are screwed on.
#[kani::proof]
#[kani::unwind(6)]
fn with_nothing_told_every_piece_is_held() {
    let (seats, held): ([bool; MOST], [bool; MOST]) = (kani::any(), kani::any());
    let all: [[usize; 2]; JOINTS] = std::array::from_fn(|_| [any_below(MOST), any_below(MOST)]);
    let joints = &all[..any_below(JOINTS + 1)];
    kani::assume(part_pieces_ok(&seats, joints).is_ok());
    kani::assume(seats.into_iter().filter(|is| *is).count() > 1);
    kani::assume((0..MOST).all(|piece| !part_is_open(&seats, &held, piece)));
    let set: u8 = kani::any();
    kani::assume(set > 0 && set < 1 << MOST && is_closed(set, joints));
    assert!((0..MOST).any(|piece| held[piece] && set >> piece & 1 == 1));
}

/// What is told is true, and a part with one seat, such as a motor, is never told about.
#[kani::proof]
#[kani::unwind(6)]
fn what_is_told_is_so() {
    let (seats, held, piece): ([bool; MOST], [bool; MOST], usize) = (kani::any(), kani::any(), kani::any());
    if part_is_open(&seats, &held, piece) {
        assert!(piece < MOST && seats[piece] && !held[piece]);
        assert!((0..MOST).any(|other| other != piece && seats[other]));
    }
}

/// A part that is fastened keeps its joints, and so do one that is open by itself and one that says what stands still.
#[kani::proof]
fn a_fastened_part_keeps_its_joints() {
    let (is_fastened, is_alone, has_places, stands_still) = (kani::any(), kani::any(), kani::any(), kani::any());
    if part_is_whole(is_fastened, is_alone, has_places, stands_still) {
        assert!(!is_fastened && !is_alone && !stands_still);
    } else {
        assert!(is_fastened || is_alone || stands_still || !has_places);
    }
}
