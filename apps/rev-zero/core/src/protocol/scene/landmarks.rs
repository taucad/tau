//! Where a thing can stand beside another, worked out from their boxes.
//!
//! Boxes lie along the scene's axes, in whole micrometres, so that nothing here rounds. The host rounds the box of a shape
//! outwards. The sides are the scene's, however an item was turned: the front is the side towards -Y.

use super::list::List;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Solid {
    pub low: [i64; 3],
    pub high: [i64; 3],
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Side {
    Left,
    Right,
    Front,
    Behind,
    Top,
}

impl Side {
    /// The axis that goes out from the face, and whether it goes up along it.
    fn way(self) -> (usize, bool) {
        match self {
            Side::Left => (0, false),
            Side::Right => (0, true),
            Side::Front => (1, false),
            Side::Behind => (1, true),
            Side::Top => (2, true),
        }
    }
}

/// The room for one thing at one side of another: as wide and as high as the thing, and from the face out to the nearest
/// box that this meets.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Free {
    axis: usize,
    up: bool,
    /// Where the thing would stand if it touched the face.
    touching: Solid,
    /// Where the room ends, and the place in the list of the box that ends it. `None` when nothing is in the way.
    pub end: Option<(i64, usize)>,
}

/// The room at a `side` of `beside` for a thing whose box is `thing`, wherever that is now. `others` are the boxes of
/// everything else, without the thing's own.
pub fn free(beside: &Solid, thing: &Solid, side: Side, others: &List<Solid>) -> Free {
    let (axis, up) = side.way();
    let mut touching = *thing;
    for across in 0..3 {
        let size = thing.high[across] - thing.low[across];
        let low = if across == axis {
            if up { beside.high[across] } else { beside.low[across] - size }
        } else if across == 2 {
            // It stands on what the other one stands on.
            beside.low[across]
        } else {
            beside.low[across] + (beside.high[across] - beside.low[across] - size) / 2
        };
        touching.low[across] = low;
        touching.high[across] = low + size;
    }
    let mut free = Free { axis, up, touching, end: None };
    for (place, other) in others.iter().enumerate() {
        let is_across = |across: usize| {
            across == axis || (other.low[across] < touching.high[across] && touching.low[across] < other.high[across])
        };
        if !(is_across(0) && is_across(1) && is_across(2)) {
            continue;
        }
        let face = if up { beside.high[axis] } else { beside.low[axis] };
        let end = if up && other.high[axis] > face {
            other.low[axis].max(face)
        } else if !up && other.low[axis] < face {
            other.high[axis].min(face)
        } else {
            continue;
        };
        if free.end.is_none_or(|(nearest, _)| if up { end < nearest } else { end > nearest }) {
            free.end = Some((end, place));
        }
    }
    free
}

/// Where the thing's box comes to lie when it stands in the room with a `gap` to the face, or how much longer the room
/// would have to be.
pub fn stand(free: &Free, gap: i64) -> Result<Solid, i64> {
    let mut stands = free.touching;
    let shift = if free.up { gap } else { -gap };
    stands.low[free.axis] += shift;
    stands.high[free.axis] += shift;
    let lacks = match free.end {
        None => 0,
        Some((end, _)) if free.up => stands.high[free.axis] - end,
        Some((end, _)) => end - stands.low[free.axis],
    };
    if lacks > 0 { Err(lacks) } else { Ok(stands) }
}
