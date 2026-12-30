//! How a triangle is cut where its sides are halved. It is in a file of its own because its proofs include it.

/// The triangles that take the place of `[a, b, c]`, and how many of them count. `halves` are the corners in the middle of
/// `a` to `b`, `b` to `c` and `c` to `a`, for the sides that have one.
pub fn cut([a, b, c]: [u32; 3], halves: [Option<u32>; 3]) -> ([[u32; 3]; 4], usize) {
    const NONE: [u32; 3] = [0; 3];
    match halves {
        [None, None, None] => ([[a, b, c], NONE, NONE, NONE], 1),
        [Some(ab), Some(bc), Some(ca)] => ([[a, ab, ca], [ab, b, bc], [ca, bc, c], [ab, bc, ca]], 4),
        [Some(ab), None, None] => ([[a, ab, c], [ab, b, c], NONE, NONE], 2),
        [None, Some(bc), None] => ([[b, bc, a], [bc, c, a], NONE, NONE], 2),
        [None, None, Some(ca)] => ([[c, ca, b], [ca, a, b], NONE, NONE], 2),
        [Some(ab), Some(bc), None] => ([[ab, b, bc], [a, ab, bc], [a, bc, c], NONE], 3),
        [None, Some(bc), Some(ca)] => ([[bc, c, ca], [b, bc, ca], [b, ca, a], NONE], 3),
        [Some(ab), None, Some(ca)] => ([[ca, a, ab], [c, ca, ab], [c, ab, b], NONE], 3),
    }
}
