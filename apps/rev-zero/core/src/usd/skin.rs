//! Which corners the triangles of a cord's skin join. It is in a file of its own because its proofs include it.

/// Corners round the cord. Neighbours meet at less than the angle that shows as an edge.
pub const SIDES: usize = 16;
/// More rings than this could not be counted in a mesh.
pub const MOST_RINGS: usize = (u32::MAX as usize + 1) / SIDES;

/// How many triangles are round so many rings, with a lid at each end.
pub fn triangles(rings: usize) -> usize {
    rings.saturating_sub(1) * SIDES * 2 + (SIDES - 2) * 2
}

/// One of them, seen from outside with its corners against the clock. The corners of a ring follow each other, and the
/// rings do too.
pub fn triangle(rings: usize, index: usize) -> [u32; 3] {
    let corner = |ring: usize, side: usize| (ring * SIDES + side % SIDES) as u32;
    let wall = rings.saturating_sub(1) * SIDES * 2;
    if index < wall {
        let (ring, side) = (index / (SIDES * 2), index / 2 % SIDES);
        let across = corner(ring + 1, side + 1);
        return if index.is_multiple_of(2) {
            [corner(ring, side), corner(ring, side + 1), across]
        } else {
            [corner(ring, side), across, corner(ring + 1, side)]
        };
    }
    let (side, last) = ((index - wall) / 2 % (SIDES - 2) + 1, rings.saturating_sub(1));
    if (index - wall).is_multiple_of(2) {
        [corner(0, 0), corner(0, side + 1), corner(0, side)]
    } else {
        [corner(last, 0), corner(last, side), corner(last, side + 1)]
    }
}
