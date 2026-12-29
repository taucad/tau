//! The rules that shapes for physics rest on. No dependencies, so the prover can read them.

/// What is known of all of a small ball after a look at its middle.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Verdict {
    /// No point of it is further from the shape than is allowed.
    Within,
    /// Its middle is too far away.
    Beyond,
    /// Smaller balls have to say.
    Unsettled,
}

/// `out` is how far the middle is from the shape, below zero inside it, and `reach` is the ball's radius. Going some
/// way never changes the distance by more than that way, so one look answers for the whole ball. In nanometres.
pub fn judge(out: i64, reach: i64, most: i64) -> Verdict {
    if out.saturating_add(reach) <= most {
        Verdict::Within
    } else if out > most {
        Verdict::Beyond
    } else {
        Verdict::Unsettled
    }
}

/// Where a corner of a tetrahedron is.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Side {
    Inside,
    /// On the surface itself.
    On,
    Outside,
}

/// A corner that was there, or the place where the surface crosses the edge from one inside to one outside.
#[derive(Clone, Copy, Debug, PartialEq, Eq, PartialOrd, Ord, Hash)]
pub enum Corner {
    Old(u32),
    Between(u32, u32),
}

type Tetrahedron = [Corner; 4];

/// The part of a tetrahedron that is inside, as tetrahedra. Corners go by numbers that differ all through the grid.
///
/// A four-sided face is split from its lowest corner. Both tetrahedra at that face do so, so they fit together.
pub fn inside(corners: [(u32, Side); 4]) -> [Option<Tetrahedron>; 3] {
    let mut c = corners;
    // Inside before on before outside, and the lower number first.
    let rank = |(id, side): (u32, Side)| (side as u8, id);
    let mut end = 3;
    while end > 0 {
        let mut i = 0;
        while i < end {
            if rank(c[i]) > rank(c[i + 1]) {
                c.swap(i, i + 1);
            }
            i += 1;
        }
        end -= 1;
    }
    let count = |side: Side| c.iter().filter(|(_, s)| *s == side).count();
    let old = |i: usize| Corner::Old(c[i].0);
    let cut = |i: usize, o: usize| Corner::Between(c[i].0, c[o].0);
    match (count(Side::Inside), count(Side::Outside)) {
        (0, _) => [None; 3],
        (_, 0) => [Some([old(0), old(1), old(2), old(3)]), None, None],
        (1, 1) => [Some([old(0), old(1), old(2), cut(0, 3)]), None, None],
        (1, 2) => [Some([old(0), old(1), cut(0, 2), cut(0, 3)]), None, None],
        (1, _) => [Some([old(0), cut(0, 1), cut(0, 2), cut(0, 3)]), None, None],
        (2, 1) => [Some([old(2), old(0), old(1), cut(1, 3)]), Some([old(2), old(0), cut(1, 3), cut(0, 3)]), None],
        (2, _) => [
            Some([old(0), cut(0, 2), cut(0, 3), cut(1, 3)]),
            Some([old(0), cut(0, 2), cut(1, 2), cut(1, 3)]),
            Some([old(0), old(1), cut(1, 2), cut(1, 3)]),
        ],
        _ => [
            Some([old(0), old(1), old(2), cut(2, 3)]),
            Some([old(0), old(1), cut(1, 3), cut(2, 3)]),
            Some([old(0), cut(0, 3), cut(1, 3), cut(2, 3)]),
        ],
    }
}
