//! How a triangle is cut into smaller ones, so that a large flat face has enough points to carry colours and to bend.

/// Which corners the pieces have. 0, 1 and 2 are those of the triangle, and 3, 4 and 5 the middles of its sides 0-1, 1-2
/// and 2-0. Only the first `count` are meant.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct TrianglePieces {
    pub corners: [[u8; 3]; 4],
    pub count: usize,
}

/// The pieces of a triangle whose sides are halved where `halved` says so. A side is halved or not for its own length,
/// and so the triangle beyond it meets the same points, and nothing opens between the two.
pub fn triangle_pieces(halved: [bool; 3]) -> TrianglePieces {
    let whole = [0, 1, 2];
    // Turned until the pattern is one of the first sides.
    let (turned, count, corners) = match halved {
        [false, false, false] => (0, 1, [whole; 4]),
        [true, true, true] => (0, 4, [[0, 3, 5], [3, 1, 4], [5, 4, 2], [3, 4, 5]]),
        [true, false, false] => (0, 2, ONE),
        [false, true, false] => (1, 2, ONE),
        [false, false, true] => (2, 2, ONE),
        [true, true, false] => (0, 3, TWO),
        [false, true, true] => (1, 3, TWO),
        [true, false, true] => (2, 3, TWO),
    };
    let turn = |corner: u8| if corner < 3 { (corner + turned) % 3 } else { 3 + (corner - 3 + turned) % 3 };
    TrianglePieces { corners: corners.map(|piece| piece.map(turn)), count }
}

const ONE: [[u8; 3]; 4] = [[0, 3, 2], [3, 1, 2], [0, 1, 2], [0, 1, 2]];
const TWO: [[u8; 3]; 4] = [[3, 1, 4], [0, 3, 4], [0, 4, 2], [0, 1, 2]];
