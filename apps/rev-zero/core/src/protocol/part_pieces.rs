//! Which pieces a part may have that move against each other (docs/decisions/moving-parts.md).

/// Why a part with joints in it is not sound.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum PartPiecesFault {
    /// The joint holds a piece to itself.
    SamePiece(usize),
    /// Neither this piece nor one that it hangs together with can be fastened to anything.
    Loose(usize),
}

/// Whether every piece stays with what the part is fastened to: it has a place to be held by, or joints lead from
/// it to a piece that has one. `seats` says it of each piece, and a joint is the two pieces that it holds. Every joint is to name pieces that are there.
pub fn part_pieces_ok(seats: &[bool], joints: &[[usize; 2]]) -> Result<(), PartPiecesFault> {
    if let Some(at) = joints.iter().position(|[one, other]| one == other) {
        return Err(PartPiecesFault::SamePiece(at));
    }
    (0..seats.len()).find(|piece| !is_held(seats, joints, *piece)).map_or(Ok(()), |piece| Err(PartPiecesFault::Loose(piece)))
}

/// Goes from a piece along the joints as far as they lead.
fn is_held(seats: &[bool], joints: &[[usize; 2]], piece: usize) -> bool {
    // A part has at most as many pieces as a number has bits, and one with more is refused.
    if piece >= 64 || seats.len() > 64 {
        return false;
    }
    let mut met = 1_u64 << piece;
    for _ in 0..seats.len() {
        for [one, other] in joints {
            if met >> one & 1 == 1 || met >> other & 1 == 1 {
                met |= 1 << one | 1 << other;
            }
        }
    }
    (0..seats.len()).any(|at| seats[at] && met >> at & 1 == 1)
}

/// Whether a part with joints in it moves as one with what it is in: nothing is fastened to it or by it, it says where something
/// would be (`has_places`), and none of its pieces stands still by itself. The one that is open on its own (`is_alone`) has nothing
/// to move with.
pub fn part_is_whole(is_fastened: bool, is_alone: bool, has_places: bool, stands_still: bool) -> bool {
    has_places && !is_fastened && !is_alone && !stands_still
}

/// Whether the person is to be told that nothing holds a piece. A part with seats on two or more pieces joins two things, and then each
/// of these is to be held. `seats` and `held` say it of each piece.
pub fn part_is_open(seats: &[bool], held: &[bool], piece: usize) -> bool {
    let is = |all: &[bool]| all.get(piece) == Some(&true);
    is(seats) && !is(held) && seats.iter().filter(|is_seat| **is_seat).count() > 1
}
