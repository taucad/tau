//! How far a straight side of a triangle can be from the exact edge it was made for, step by step as
//! `specs/geometry/Edges.lean` proves it. The edge may be of any form that is drawn by control points: straight, a part of a
//! circle or an ellipse, or a spline. Everything is in whole ticks, and what is too large is refused: `Geo.side_fits`.

use super::near::{FAR, P};

/// Of how many equal parts a place on a side is given.
pub const PARTS: i64 = 1 << 16;

/// A control point, and how many parts along the side it is matched with.
pub type Pin = (P, i64);

/// Does the edge that lies between these control points stay within `e` ticks of the side? Their places may never go back.
pub fn is_near(e: i64, a: P, b: P, pins: &[Pin]) -> bool {
    let small = |point: P| point.iter().all(|side| (-FAR..=FAR).contains(side));
    let mut at = 0;
    let is_met = |(point, share): &Pin| {
        let is_on = at <= *share && *share <= PARTS;
        at = *share;
        is_on && small(*point) && gap(a, b, *point, *share) <= (i128::from(PARTS) * i128::from(e)).pow(2)
    };
    (0..=FAR).contains(&e) && small(a) && small(b) && pins.first().is_some_and(|pin| pin.1 == 0) && pins.iter().all(is_met) && at == PARTS
}

/// The square of how far a control point is from its place, in parts of a tick.
pub fn gap(a: P, b: P, point: P, share: i64) -> i128 {
    let off = |axis: usize| i128::from(PARTS * (point[axis] - a[axis]) - share * (b[axis] - a[axis]));
    off(0) * off(0) + off(1) * off(1) + off(2) * off(2)
}
