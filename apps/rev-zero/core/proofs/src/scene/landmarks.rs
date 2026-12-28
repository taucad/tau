use crate::protocol::scene::*;

/// A kilometre in micrometres, far more than any model measures.
const FAR: i64 = 1_000_000_000;

fn any_solid() -> Solid {
    let (low, high): ([i64; 3], [i64; 3]) = (kani::any(), kani::any());
    for axis in 0..3 {
        kani::assume(-FAR <= low[axis] && low[axis] <= high[axis] && high[axis] <= FAR);
    }
    Solid { low, high }
}

fn any_side() -> Side {
    match kani::any::<u8>() % 5 {
        0 => Side::Left,
        1 => Side::Right,
        2 => Side::Front,
        3 => Side::Behind,
        _ => Side::Top,
    }
}

/// Whether two boxes have a point of their insides in common. A box without a thickness has no inside.
fn meet(one: &Solid, other: &Solid) -> bool {
    (0..3).all(|axis| one.low[axis].max(other.low[axis]) < one.high[axis].min(other.high[axis]))
}

/// What stands beside another meets neither it nor anything else, keeps its size and the gap, is on its side, and stands on
/// its level. It is refused only when something is in the room that it needs.
#[kani::proof]
#[kani::unwind(5)]
fn what_stands_beside_another_meets_nothing() {
    let (beside, thing, side) = (any_solid(), any_solid(), any_side());
    let gap: i64 = kani::any();
    kani::assume(0 <= gap && gap <= FAR);
    let mut others = List::new();
    let other = [any_solid(), any_solid()];
    let count = crate::any_below(3);
    for index in 0..count {
        others.push(other[index]);
    }
    let room = free(&beside, &thing, side, &others);
    let (axis, up) = match side {
        Side::Left => (0, false),
        Side::Right => (0, true),
        Side::Front => (1, false),
        Side::Behind => (1, true),
        Side::Top => (2, true),
    };
    match stand(&room, gap) {
        Ok(stands) => {
            assert!(!meet(&stands, &beside));
            assert!((0..count).all(|index| !meet(&stands, &other[index])));
            let any = crate::any_below(3);
            assert!(stands.high[any] - stands.low[any] == thing.high[any] - thing.low[any]);
            if up {
                assert!(stands.low[axis] == beside.high[axis] + gap);
            } else {
                assert!(stands.high[axis] == beside.low[axis] - gap);
            }
            if any != axis && any == 2 {
                assert!(stands.low[2] == beside.low[2]);
            } else if any != axis {
                let off = (stands.low[any] + stands.high[any]) - (beside.low[any] + beside.high[any]);
                assert!(-1 <= off && off <= 1);
            }
        }
        Err(lacks) => {
            assert!(lacks > 0);
            // Without anything else the thing always fits, so what ends the room is one of the others.
            let Some((end, place)) = room.end else { unreachable!() };
            assert!(place < count);
            let blocks = &other[place];
            assert!(if up { blocks.low[axis] <= end } else { blocks.high[axis] >= end });
            let need = gap + thing.high[axis] - thing.low[axis];
            let has = if up { end - beside.high[axis] } else { beside.low[axis] - end };
            assert!(0 <= has && need - has == lacks);
        }
    }
}
