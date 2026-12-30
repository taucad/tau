use crate::any_below;
use crate::solids::{CROSSED, Corner, Side, Verdict, around, crossed, halves, inside, judge, number};

/// One look at the middle of a ball answers for every point of it: no other is further from it than the radius, and
/// going some way never changes the distance to the shape by more than that way.
#[kani::proof]
fn one_look_answers_for_the_whole_ball() {
    let (out, reach, most, there): (i64, i64, i64, i64) = (kani::any(), kani::any(), kani::any(), kani::any());
    kani::assume(reach >= 0);
    kani::assume(there.abs_diff(out) <= reach as u64);
    match judge(out, reach, most) {
        Verdict::Within => assert!(there <= most),
        Verdict::Beyond => assert!(out > most),
        Verdict::Unsettled => assert!(out <= most),
    }
}

fn any_side() -> Side {
    [Side::Inside, Side::On, Side::Outside][any_below(3)]
}

/// Only the order of the numbers counts, so five of them stand for all.
fn any_corners() -> [(u32, Side); 4] {
    let ids: [u32; 4] = std::array::from_fn(|_| any_below(5) as u32);
    for i in 0..4 {
        for j in 0..i {
            kani::assume(ids[i] != ids[j]);
        }
    }
    ids.map(|id| (id, any_side()))
}

/// Whether a corner lies on the face across from `apex`.
fn is_on_face(corner: Corner, apex: u32) -> bool {
    match corner {
        Corner::Old(a) => a != apex,
        Corner::Between(a, b) => a != apex && b != apex,
    }
}

/// The triangle that a tetrahedron has on that face, with its corners in order.
fn on_face(tetrahedron: [Corner; 4], apex: u32) -> Option<[Corner; 3]> {
    let away = tetrahedron.iter().filter(|corner| !is_on_face(**corner, apex)).count();
    if away != 1 {
        return None;
    }
    let mut found = [Corner::Old(0); 3];
    let mut count = 0;
    for corner in tetrahedron {
        if is_on_face(corner, apex) {
            found[count] = corner;
            count += 1;
        }
    }
    for (i, j) in [(0, 1), (1, 2), (0, 1)] {
        if found[i] > found[j] {
            found.swap(i, j);
        }
    }
    Some(found)
}

/// Two tetrahedra that share a face split it into the same triangles, wherever their fourth corners are and in whatever
/// order the corners come. So the grid has no gap and no overlap between any two of them.
#[kani::proof]
#[kani::unwind(5)]
#[kani::solver(cadical)]
fn neighbours_split_their_face_the_same_way() {
    let near = any_corners();
    let mut far = near;
    let apex = any_below(4);
    far[apex] = (any_below(5) as u32, any_side());
    for i in 0..4 {
        kani::assume(i == apex || far[apex].0 != near[i].0);
    }
    let (i, j) = (any_below(4), any_below(4));
    far.swap(i, j);
    let other = near[apex].0;
    let new = if i == apex { far[j].0 } else if j == apex { far[i].0 } else { far[apex].0 };
    let (here, there) = (inside(near), inside(far));
    let one = here[any_below(3)].and_then(|tetrahedron| on_face(tetrahedron, other));
    if let Some(triangle) = one {
        // Where the face has a triangle, there is something inside beyond it too, or the surface lies in the face.
        let is_there = there.iter().flatten().any(|t| on_face(*t, new) == Some(triangle));
        let is_flat = there == [None; 3];
        assert!(is_there || is_flat);
        // It is empty beyond only when no corner there is inside.
        assert!(!is_flat || far.iter().all(|(_, side)| *side != Side::Inside));
    }
}

/// The pieces use no corner that is outside, cross the surface only between one inside and one outside, and fill what is
/// inside exactly: with every crossing half-way, their volumes add up to that of the part.
#[kani::proof]
#[kani::unwind(5)]
fn pieces_fill_what_is_inside() {
    // Which number a corner has decides how faces are split, so every order of the four is tried.
    let mut ids = [0u32, 1, 2, 3];
    for i in [3, 2, 1] {
        ids.swap(i, any_below(i + 1));
    }
    let corners = ids.map(|id| (id, any_side()));
    let side = |id: u32| corners[ids.iter().position(|other| *other == id).unwrap()].1;
    // Twice the corners of the simplest tetrahedron, so that half-way is whole. Small numbers, because the prover multiplies.
    let spot = |id: u32| -> [i8; 3] { std::array::from_fn(|axis| if id as usize == axis + 1 { 2 } else { 0 }) };
    let place = |corner: Corner| -> [i8; 3] {
        match corner {
            Corner::Old(id) => {
                assert!(side(id) != Side::Outside);
                spot(id)
            }
            Corner::Between(a, b) => {
                assert!(side(a) == Side::Inside && side(b) == Side::Outside);
                std::array::from_fn(|axis| (spot(a)[axis] + spot(b)[axis]) / 2)
            }
        }
    };
    let mut volume = 0i8;
    for tetrahedron in inside(corners).into_iter().flatten() {
        let [a, b, c, d] = tetrahedron.map(place);
        let way = |p: [i8; 3]| -> [i8; 3] { std::array::from_fn(|axis| p[axis] - a[axis]) };
        let (u, v, w) = (way(b), way(c), way(d));
        let six = u[0] * (v[1] * w[2] - v[2] * w[1]) - u[1] * (v[0] * w[2] - v[2] * w[0]) + u[2] * (v[0] * w[1] - v[1] * w[0]);
        assert!(six != 0);
        volume += six.abs();
    }
    let count = |wanted: Side| corners.iter().filter(|(_, side)| *side == wanted).count();
    let expected = match (count(Side::Inside), count(Side::Outside)) {
        (0, _) => 0,
        (_, 0) => 8,
        (1, outside) => 8 >> outside,
        (2, 1) => 6,
        (2, _) => 4,
        _ => 7,
    };
    assert!(volume == expected);
}

/// Six times the volume of a tetrahedron, with a sign.
fn six(corners: [[i8; 3]; 4]) -> i8 {
    let way = |to: usize| -> [i8; 3] { std::array::from_fn(|axis| corners[to][axis] - corners[0][axis]) };
    let (u, v, w) = (way(1), way(2), way(3));
    u[0] * (v[1] * w[2] - v[2] * w[1]) - u[1] * (v[0] * w[2] - v[2] * w[0]) + u[2] * (v[0] * w[1] - v[1] * w[0])
}

/// The crossed pieces fill the box and do not overlap. Each holds a twenty-fourth of it, and only places that are furthest
/// from the middle in one of six directions and second furthest in one of the four beside it. No two pieces have the same
/// two directions, and a place has only one such pair but on the planes between pieces.
#[kani::proof]
#[kani::unwind(5)]
fn crossed_pieces_fill_a_box() {
    let piece = any_below(CROSSED);
    // Seen from the middle.
    let corners = crossed(piece).map(|spot| spot.map(|half| half as i8 - 1));
    // A box is two halves long each way, so six times its volume is 48.
    assert!(six(corners).abs() == 2);
    let (axis, up) = (piece / 8, piece / 4 % 2 == 1);
    let (beside, beside_up) = match piece % 4 {
        0 => ((axis + 2) % 3, false),
        1 => ((axis + 1) % 3, true),
        2 => ((axis + 2) % 3, true),
        _ => ((axis + 1) % 3, false),
    };
    // Each number of a piece gives other directions.
    assert!(piece == 8 * axis + 4 * usize::from(up) + [[3, 1], [0, 2]][usize::from(beside == (axis + 2) % 3)][usize::from(beside_up)]);
    for corner in corners {
        let along = |axis: usize, up: bool| if up { corner[axis] } else { -corner[axis] };
        assert!(along(axis, up) >= along(beside, beside_up));
        assert!(along(beside, beside_up) >= corner[3 - axis - beside].abs());
    }
}

/// Two boxes side by side cut the side between them into the same triangles.
#[kani::proof]
#[kani::unwind(5)]
fn crossed_boxes_fit() {
    let piece = any_below(CROSSED);
    let axis = piece / 8;
    let mut here = crossed(piece);
    // The same side, seen from the box beyond it, is its other end.
    let beyond = if piece / 4 % 2 == 0 { piece + 4 } else { piece - 4 };
    let there = crossed(beyond);
    for corner in 1..4 {
        assert!(here[corner][axis] == 2 * (piece / 4 % 2) as u8);
        here[corner][axis] = 2 - here[corner][axis];
        assert!(here[corner] == there[corner]);
    }
}

/// Every place has a number of its own, and the same one from every box that it belongs to.
#[kani::proof]
#[kani::unwind(5)]
fn places_have_numbers_of_their_own() {
    let count: [usize; 3] = std::array::from_fn(|_| 2 + any_below(4));
    let any = || {
        let low: [usize; 3] = std::array::from_fn(|axis| any_below(count[axis] - 1));
        (low, crossed(any_below(CROSSED))[any_below(4)])
    };
    let place = |(low, spot): ([usize; 3], [u8; 3])| -> [usize; 3] { std::array::from_fn(|axis| 2 * low[axis] + usize::from(spot[axis])) };
    let (one, other) = (any(), any());
    let (here, there) = (place(one), place(other));
    let is_same = here[0] == there[0] && here[1] == there[1] && here[2] == there[2];
    assert!((number(count, one.0, one.1) == number(count, other.0, other.1)) == is_same);
    assert!(number(count, one.0, one.1) < 5 * count[0] * count[1] * count[2]);
}

/// A place where the grid of a sheet can have a square: a grid of up to six boxes each way, and an edge inside it.
fn any_edge(count: [usize; 3]) -> (usize, [usize; 3]) {
    let axis = any_below(3);
    let at = [any_below(6), any_below(6), any_below(6)];
    let (u, v) = ((axis + 1) % 3, (axis + 2) % 3);
    kani::assume(at[0] < count[axis] && at[1] >= 1 && at[1] < count[u] && at[2] >= 1 && at[2] < count[v]);
    (axis, at)
}

fn any_count() -> [usize; 3] {
    std::array::from_fn(|_| 1 + any_below(6))
}

/// Every corner of a square is a box that is there, the diagonal of both its triangles runs from the lowest box to the
/// highest, and together they have each corner. Turned round, they are the same two.
#[kani::proof]
#[kani::unwind(5)]
fn every_diagonal_goes_the_same_way() {
    let count = any_count();
    let (axis, at) = any_edge(count);
    let square = around(count, axis, at);
    let whole = count[0] * count[1] * count[2];
    for i in 0..4 {
        assert!(square[i] < whole);
        for j in 0..i {
            assert!(square[i] != square[j]);
        }
    }
    // One step up along both ways across the edge.
    let step = [1, count[0], count[0] * count[1]];
    assert!(square[2] == square[0] + step[(axis + 1) % 3] + step[(axis + 2) % 3]);
    let [a, b, c, d] = square.map(|name| name as u32);
    assert!(a < b && a < d && b < c && d < c);
    let leaves: bool = kani::any();
    let [one, other] = halves([a, b, c, d], leaves);
    assert!(one.contains(&a) && one.contains(&c) && one.contains(&b));
    assert!(other.contains(&a) && other.contains(&c) && other.contains(&d));
    // Both look the same way: they run along the diagonal against each other.
    let runs = |t: [u32; 3], from: u32, to: u32| (0..3).any(|i| t[i] == from && t[(i + 1) % 3] == to);
    assert!(runs(one, a, c) != runs(other, a, c));
    assert!(runs(one, a, b) == leaves);
}

/// Two places of the grid never have the same four boxes, so a square that is laid once for its boxes is there once.
#[kani::proof]
#[kani::unwind(5)]
fn no_square_is_there_twice() {
    let count = any_count();
    let (first, second) = (any_edge(count), any_edge(count));
    kani::assume(first.0 != second.0 || (0..3).any(|i| first.1[i] != second.1[i]));
    let (one, other) = (around(count, first.0, first.1), around(count, second.0, second.1));
    assert!((0..4).any(|i| one[i] != other[i]));
}
