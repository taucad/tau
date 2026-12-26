use crate::{any_below, cubes};

/// Two cubes side by side draw the same lines on the face they share, the opposite way round, so
/// the surface has no hole between any two cubes of any grid.
#[kani::proof]
#[kani::solver(minisat)]
#[kani::unwind(9)]
fn neighbouring_cubes_agree() {
    let (axis, near, far): (usize, u8, u8) = (any_below(3), kani::any(), kani::any());
    let corner = any_below(8);
    let bit = 1 << axis;
    // The far cube starts where the near one ends: its low side is the near one's high side.
    for c in 0..8 {
        kani::assume(c & bit == 0 || near >> c & 1 == far >> (c ^ bit) & 1);
    }
    let (here, there) = (cubes::lines(near, axis, 1), cubes::lines(far, axis, 0));
    let moved = |index: usize| {
        let edge = cubes::edge(index);
        assert!(edge.axis != axis && edge.corner & bit != 0);
        cubes::index(cubes::Edge { corner: edge.corner ^ bit, ..edge })
    };
    let count = |lines: &[Option<(usize, usize)>; 2]| lines.iter().flatten().count();
    assert!(count(&here) == count(&there));
    for (from, to) in here.into_iter().flatten() {
        assert!(there.contains(&Some((moved(to), moved(from)))));
    }
    // The numbering of edges goes both ways.
    let edge = cubes::Edge { axis, corner: corner & !bit };
    assert!(cubes::edge(cubes::index(edge)) == edge);
}

/// On each face, a line starts at every edge where the solid is entered, ends at every edge where
/// it is left, and there are no others.
#[kani::proof]
#[kani::unwind(9)]
fn lines_join_every_crossing() {
    let (inside, axis, side): (u8, usize, usize) = (kani::any(), any_below(3), any_below(2));
    let corners = cubes::face(axis, side);
    let i = any_below(4);
    let (a, b) = (corners[i], corners[(i + 1) % 4]);
    let (enters, leaves) = (inside >> a & 1 < inside >> b & 1, inside >> a & 1 > inside >> b & 1);
    let edge = cubes::index(cubes::Edge { axis: (a ^ b).trailing_zeros() as usize, corner: a & b });
    let lines = cubes::lines(inside, axis, side);
    assert!(lines.iter().flatten().filter(|(from, _)| *from == edge).count() == usize::from(enters));
    assert!(lines.iter().flatten().filter(|(_, to)| *to == edge).count() == usize::from(leaves));
}

/// Each edge is on two faces, and they go along it in opposite directions. With the rule above,
/// every crossed edge has one line in and one line out, so the lines of a cube close into rings.
#[kani::proof]
#[kani::unwind(7)]
fn faces_meet_in_opposite_directions() {
    let cubes::Edge { axis, corner } = cubes::edge(any_below(12));
    let (low, high) = (corner, corner | 1 << axis);
    let (mut up, mut down) = (0, 0);
    for face in 0..6 {
        let corners = cubes::face(face / 2, face % 2);
        for i in 0..4 {
            let along = (corners[i], corners[(i + 1) % 4]);
            up += u8::from(along == (low, high));
            down += u8::from(along == (high, low));
        }
    }
    assert!(low != high && up == 1 && down == 1);
}
