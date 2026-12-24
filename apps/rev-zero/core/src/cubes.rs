//! How a surface passes through one cube of a grid. No dependencies, so the prover can read it.
//!
//! The usual way is a table of 256 cases copied from a paper, and a famous one had holes in it.
//! Here every case follows from one rule for a face: going round it, the surface joins the edge
//! where the solid is entered to the next edge where it is left. Two cubes that share a face go
//! round it in opposite directions, so they draw the same lines the opposite way, and no hole can
//! open between them. `core/proofs` shows it for every case.
//!
//! Corners are numbered by their place: 1 for x, 2 for y, 4 for z.

/// An edge joins `corner` to the next corner along `axis`.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Edge {
    pub axis: usize,
    pub corner: usize,
}

/// Edges along x, then y, then z.
pub fn edge(index: usize) -> Edge {
    let axis = index / 4;
    let (low, high) = (index & 1, index >> 1 & 1);
    let corner = match axis {
        0 => low << 1 | high << 2,
        1 => low | high << 2,
        _ => low | high << 1,
    };
    Edge { axis, corner }
}

pub fn index(edge: Edge) -> usize {
    let bit = |axis: usize| edge.corner >> axis & 1;
    edge.axis * 4
        + match edge.axis {
            0 => bit(1) | bit(2) << 1,
            1 => bit(0) | bit(2) << 1,
            _ => bit(0) | bit(1) << 1,
        }
}

/// The corners of a face, anticlockwise when looked at from outside the cube.
pub fn face(axis: usize, side: usize) -> [usize; 4] {
    let (u, v) = (1 << ((axis + 1) % 3), 1 << ((axis + 2) % 3));
    let base = side << axis;
    if side == 1 { [base, base | u, base | u | v, base | v] } else { [base, base | v, base | u | v, base | u] }
}

fn between(a: usize, b: usize) -> usize {
    let axis = match a ^ b {
        1 => 0,
        2 => 1,
        _ => 2,
    };
    index(Edge { axis, corner: a & b })
}

/// The lines on one face, as pairs of edges from where the solid is entered to where it is left.
/// Bit `c` of `inside` says that corner `c` is in the solid.
pub fn lines(inside: u8, axis: usize, side: usize) -> [Option<(usize, usize)>; 2] {
    let corners = face(axis, side);
    let solid = |i: usize| inside >> corners[i % 4] & 1 == 1;
    let mut found = [None; 2];
    let mut count = 0;
    let mut i = 0;
    while i < 4 {
        if !solid(i) && solid(i + 1) && count < 2 {
            let mut last = i + 1;
            while last < i + 4 && solid(last + 1) {
                last += 1;
            }
            found[count] = Some((between(corners[i], corners[(i + 1) % 4]), between(corners[last % 4], corners[(last + 1) % 4])));
            count += 1;
        }
        i += 1;
    }
    found
}

/// For each edge, the edge that follows it around the piece of surface that crosses it.
pub fn next(inside: u8) -> [Option<usize>; 12] {
    let mut next = [None; 12];
    let mut i = 0;
    while i < 6 {
        for (from, to) in lines(inside, i / 2, i % 2).into_iter().flatten() {
            next[from] = Some(to);
        }
        i += 1;
    }
    next
}

/// Whether two edges lie on one face. A line between them would lie on it too, where the
/// neighbour may already have one.
pub fn share_face(a: usize, b: usize) -> bool {
    let (a, b) = (edge(a), edge(b));
    (0..3).any(|axis| axis != a.axis && axis != b.axis && (a.corner ^ b.corner) >> axis & 1 == 0)
}
