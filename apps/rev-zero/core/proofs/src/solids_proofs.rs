use crate::any_below;
use crate::solids::{Corner, Side, Verdict, inside, judge};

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
