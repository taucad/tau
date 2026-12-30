use crate::protocol::*;

/// Twice the place of a corner or a middle along two sides, so that all are whole.
fn place(corner: u8) -> (i32, i32) {
    [(0, 0), (2, 0), (0, 2), (1, 0), (1, 1), (0, 1)][corner as usize]
}

/// How many of the pieces have a side from one point to the other, in this direction.
fn sides(pieces: &TrianglePieces, from: u8, to: u8) -> usize {
    let mut found = 0;
    let mut piece = 0;
    while piece < pieces.count {
        let [a, b, c] = pieces.corners[piece];
        found += usize::from((a, b) == (from, to)) + usize::from((b, c) == (from, to)) + usize::from((c, a) == (from, to));
        piece += 1;
    }
    found
}

/// The pieces face the way the triangle does, and are as large as it together. Inside, each side of one is a side of
/// exactly one other. Outside, a halved side has its two halves and any other is whole. So nothing is missing, nothing is
/// there twice, and the next triangle fits.
#[kani::proof]
#[kani::unwind(5)]
fn the_pieces_are_the_triangle() {
    let halved: [bool; 3] = kani::any();
    let pieces = triangle_pieces(halved);
    let mut area = 0;
    for piece in &pieces.corners[..pieces.count] {
        let [a, b, c] = piece.map(place);
        let twice = (b.0 - a.0) * (c.1 - a.1) - (c.0 - a.0) * (b.1 - a.1);
        assert!(twice > 0);
        area += twice;
    }
    assert!(area == 4);

    let side = crate::any_below(3) as u8;
    let (from, to, middle) = (side, (side + 1) % 3, 3 + side);
    let is_halved = halved[side as usize];
    assert!(sides(&pieces, from, to) == usize::from(!is_halved));
    assert!(sides(&pieces, from, middle) == usize::from(is_halved));
    assert!(sides(&pieces, middle, to) == usize::from(is_halved));

    let (one, other) = (crate::any_below(6) as u8, crate::any_below(6) as u8);
    let is_outside = |one: u8, other: u8| {
        (0..3u8).any(|side| [(side, (side + 1) % 3), (side, 3 + side), (3 + side, (side + 1) % 3)].contains(&(one, other)))
    };
    if !is_outside(one, other) {
        assert!(sides(&pieces, one, other) <= 1);
        assert!(is_outside(other, one) || sides(&pieces, one, other) == sides(&pieces, other, one));
    }
}
