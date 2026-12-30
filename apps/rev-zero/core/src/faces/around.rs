//! How much space can lie within a distance of a triangle, step by step as `specs/geometry/Around.lean` has it and
//! `mathlib/RealMoved.lean` proves it to be enough. An exact solid holds as much as its triangles go round, less or more what
//! these add up to. Everything is in whole ticks, and what is too large is refused: `Geo.round_fits`.

use super::near::{P, cross, mul, square};

/// No corner is further out than this, about a metre.
const FAR: i64 = 1 << 28;
/// Nor any face further off than this, about 4 mm.
const OFF: i64 = 1 << 20;
const LONG: i64 = 1 << 30;
const WIDE: i128 = 1 << 61;

/// What shows a number for one triangle: twice its area from below and from above, and the lengths of its sides from above.
#[derive(Clone, Copy, Debug, Default, PartialEq)]
pub struct Around {
    pub low: i128,
    pub high: i128,
    pub sides: [i64; 3],
}

/// Is no more than `most`, in cubic ticks, within `e` of the triangle?
pub fn is_enough(e: i64, most: i128, shown: &Around, corners: [P; 3]) -> bool {
    let Around { low, high, sides } = *shown;
    let small = |numbers: &[i64], from: i64, to: i64| numbers.iter().all(|number| (from..=to).contains(number));
    let fits = small(corners.as_flattened(), -FAR, FAR)
        && small(&sides, 0, LONG)
        && (0..=OFF).contains(&e)
        && [low, high].iter().all(|wide| (0..=WIDE).contains(wide))
        && (0..=1 << 126).contains(&most)
        && most.checked_mul(low).is_some_and(|all| all <= 1 << 126);
    if !fits {
        return false;
    }
    let [a, b, c] = corners;
    let way = |p: P, q: P| -> P { std::array::from_fn(|axis| q[axis] - p[axis]) };
    let ways = [way(a, b), way(b, c), way(a, c)];
    let flat = square(cross(ways[0], ways[2]));
    let is_long = ways.iter().zip(sides).all(|(way, side)| mul(*way, *way) <= i128::from(side).pow(2));
    let e = i128::from(e);
    let around = e * sides.iter().map(|side| i128::from(*side)).sum::<i128>();
    // What is left for the corners, once there is room for both sides of the triangle and along its three sides.
    let rest = most - e * high - 2 * (e * around);
    0 < low && low * low <= flat && flat <= high * high && is_long && 0 <= rest && e * (around * around) <= rest * low
}
