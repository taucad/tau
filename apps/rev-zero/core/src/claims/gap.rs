//! Whether two parts keep their distance, step by step as `specs/geometry/Gap.lean` proves it. Every sum fits in 128 bits:
//! `Geo.apart_fits`, `Geo.tight_fits`.
//!
//! Proved in `specs/geometry/Gap.lean`, and compared by the example `triangles`.

use super::triangles::{FAR, Mesh, P, dot, sub};

/// Directions, widths and shares are no larger than this, or nothing is shown.
pub const LONGEST: i64 = 1 << 26;
pub const WIDEST: i128 = 1 << 60;
pub const WHOLE: i64 = 1 << 20;

/// How the pairs of triangles are told apart.
pub enum Pairs {
    /// Seen along `n`, the first ones end at `end` and the second ones begin `wide` further.
    Apart { n: P, end: i128, wide: i128 },
    /// The first list is cut at a place, and the second one is whole in both.
    First(usize, Box<[Self; 2]>),
    Second(usize, Box<[Self; 2]>),
}

/// A step over the skin of one part.
pub enum Walk {
    /// From a point right beside the first corner of a triangle, a ray tells that it is outside the other part.
    Start { face: usize, at: P, along: P },
    /// A triangle with a corner that is known makes its other corners known.
    Go(usize),
}

/// A place on a triangle, as shares of its corners.
#[derive(Clone, Copy, Debug)]
pub struct Spot {
    pub face: usize,
    pub shares: [i64; 3],
}

pub fn is_short(n: P) -> bool {
    n.iter().all(|x| (-LONGEST..=LONGEST).contains(x))
}

impl Pairs {
    fn hold(&self, a: &Mesh, b: &Mesh, gap: i64, first: &[[u32; 3]], second: &[[u32; 3]]) -> bool {
        match self {
            Self::Apart { n, end, wide } => {
                is_short(*n)
                    && (-WIDEST..=WIDEST).contains(end)
                    && (1..=WIDEST).contains(wide)
                    && i128::from(gap) * i128::from(gap) * dot(*n, *n) <= wide * wide
                    && first.iter().all(|face| a.corners_of(*face).iter().all(|corner| dot(*n, *corner) <= *end))
                    && second.iter().all(|face| b.corners_of(*face).iter().all(|corner| end + wide <= dot(*n, *corner)))
            }
            Self::First(at, halves) => {
                let (low, high) = first.split_at((*at).min(first.len()));
                halves[0].hold(a, b, gap, low, second) && halves[1].hold(a, b, gap, high, second)
            }
            Self::Second(at, halves) => {
                let (low, high) = second.split_at((*at).min(second.len()));
                halves[0].hold(a, b, gap, first, low) && halves[1].hold(a, b, gap, first, high)
            }
        }
    }
}

/// Every triangle of `a` hangs together with a place outside `b`.
pub fn is_outside(a: &Mesh, b: &Mesh, gap: i64, walk: &[Walk]) -> bool {
    let mut known = vec![false; a.corners.len()];
    for step in walk {
        match step {
            Walk::Start { face, at, along } => {
                let Some([corner, ..]) = a.faces.get(*face) else { return false };
                let off = sub(*at, a.corners[*corner as usize]);
                if dot(off, off) >= i128::from(gap) * i128::from(gap) || !b.winds(*along, *at).is_some_and(|winds| winds <= 0) {
                    return false;
                }
                known[*corner as usize] = true;
            }
            Walk::Go(face) => {
                let Some(corners) = a.faces.get(*face) else { return false };
                if !corners.iter().any(|corner| known[*corner as usize]) {
                    return false;
                }
                corners.iter().for_each(|corner| known[*corner as usize] = true);
            }
        }
    }
    a.faces.iter().all(|face| known[face[0] as usize])
}

/// Whether the evidence shows that no point of the one is nearer than `gap` to a point of the other. Both have to be closed.
pub fn keeps(a: &Mesh, b: &Mesh, gap: i64, pairs: &Pairs, over: &[Walk], under: &[Walk]) -> bool {
    (1..=FAR).contains(&gap) && pairs.hold(a, b, gap, &a.faces, &b.faces) && is_outside(a, b, gap, over) && is_outside(b, a, gap, under)
}

impl Spot {
    pub fn is_sane(&self, mesh: &Mesh) -> bool {
        self.face < mesh.faces.len() && self.shares.iter().all(|share| (0..=WHOLE).contains(share)) && (1..=WHOLE).contains(&self.all())
    }

    pub fn all(&self) -> i64 {
        self.shares.iter().sum()
    }

    /// The place, as often as its shares have parts.
    pub fn times(&self, mesh: &Mesh) -> P {
        let corners = mesh.corners_of(mesh.faces[self.face]);
        [0, 1, 2].map(|axis| (0..3).map(|corner| self.shares[corner] * corners[corner][axis]).sum())
    }
}

/// The two places show that the gap is too small.
pub fn is_tight(a: &Mesh, b: &Mesh, gap: i64, p: Spot, q: Spot) -> bool {
    if !p.is_sane(a) || !q.is_sane(b) || p.all() != q.all() {
        return false;
    }
    let off = sub(p.times(a), q.times(b));
    let all = i128::from(gap) * i128::from(p.all());
    dot(off, off) < all * all
}

/// The point is in both.
pub fn is_shared(a: &Mesh, b: &Mesh, gap: i64, at: P, along: P) -> bool {
    gap > 0 && [a, b].iter().all(|mesh| mesh.winds(along, at).is_some_and(|winds| winds > 0))
}
