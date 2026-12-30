use crate::protocol::softs::*;

/// Points of the longest wire that is looked at. What becomes of a point rests on the two beside it, and on those beside them.
const MOST: usize = 6;

/// Where a place is along the wire, in shares of a piece.
fn along(place: Place) -> i64 {
    let way = if place.from < place.to { 1 } else { -1 };
    place.from as i64 * i64::from(PIECE) + way * i64::from(place.share)
}

/// The points come in the order of the wire and never closer than a twentieth of a piece, and nothing longer than that is
/// lost at an end. So no piece is without a length, whatever holds the wire.
#[kani::proof]
#[kani::unwind(8)]
fn a_clamped_wire_stays_in_order() {
    let (held, far): ([bool; MOST], [u32; MOST]) = (kani::any(), kani::any());
    let count = crate::any_below(MOST + 1);
    kani::assume(count >= 2);
    // One reach for each piece, whichever end of it is held.
    let reach = |one: usize, other: usize| far[one.min(other)];
    kani::assume(far.iter().all(|far| *far <= PIECE));
    let (mut first, mut last, mut taken) = (None, 0, 0);
    clamped(count, |point| held[point], reach, |place| {
        let at = along(place);
        assert!(place.from < count && place.to < count);
        assert!(first.is_none() || at >= last + i64::from(BEHIND));
        first = first.or(Some(at));
        last = at;
        taken += 1;
    });
    assert!(taken >= 2);
    let (near, end) = (i64::from(BEHIND), (count as i64 - 1) * i64::from(PIECE));
    assert!(first.is_some_and(|first| first.abs() <= near) && (last - end).abs() <= near);
}

/// Where a body lets go of a wire that it holds by more than one point, there is a point, and one a twentieth of a piece
/// behind it, unless the next body takes hold at once.
#[kani::proof]
#[kani::unwind(8)]
fn a_clamp_is_where_the_body_ends() {
    let (held, far): ([bool; MOST], [u32; MOST]) = (kani::any(), kani::any());
    let piece = crate::any_below(MOST - 1);
    kani::assume(far.iter().all(|far| *far <= PIECE));
    kani::assume(held[piece] != held[piece + 1]);
    let (from, to) = if held[piece] { (piece, piece + 1) } else { (piece + 1, piece) };
    let is_held = |point: usize| held[point];
    kani::assume(!(from > 0 && from + 1 < MOST && !held[from - 1] && !held[from + 1]));
    let is_closed = to > 0 && to + 1 < MOST && held[to - 1] && held[to + 1] && far[to - 1] + far[to] > 2 * PIECE - BEHIND;
    let (mut edges, mut behind) = (0, 0);
    clamped(MOST, is_held, |one, other| far[one.min(other)], |place| {
        if place.from == from && place.to == to {
            edges += usize::from(place.share == far[piece] as i32);
            behind += usize::from(place.share == far[piece] as i32 - BEHIND as i32);
        }
    });
    assert!(behind == 1 && edges == usize::from(!is_closed));
}

/// Without a holder nothing changes.
#[kani::proof]
#[kani::unwind(8)]
fn a_wire_that_nothing_ends_in_stays() {
    let (count, all) = (crate::any_below(MOST + 1), kani::any::<bool>());
    let mut next = 0;
    clamped(count, |_| all, |_, _| PIECE, |place| {
        assert!(place == Place { from: next, to: next, share: 0 });
        next += 1;
    });
    assert!(next == count);
}

/// Every stretch between two ends that hold it or end it, with nothing held inside: where it is and how long.
fn stretches(count: usize, held: &[bool; MOST], long: &[u8; MOST], mut tell: impl FnMut(u32, bool)) {
    for from in 0..count {
        let mut length = 0;
        for to in from + 1..count {
            length += u32::from(long[to - 1]);
            let is_end = held[to] || to + 1 == count;
            let is_inside = to == from + 1 && held[from] && held[to];
            if (held[from] || from == 0) && is_end && !is_inside {
                tell(length, held[from] && held[to]);
            }
            if held[to] {
                break;
            }
        }
    }
}

/// The longest free piece is one that there is, no other is longer, and it says rightly what holds its ends.
#[kani::proof]
#[kani::unwind(8)]
#[kani::solver(cadical)]
fn no_free_piece_is_longer() {
    let (held, long): ([bool; MOST], [u8; MOST]) = (kani::any(), kani::any());
    let count = crate::any_below(MOST + 1);
    let (found, is_held_twice) = longest_free(count, 0_u32, |point| held[point], |piece| u32::from(long[piece]));
    let mut is_there = found == 0 && !is_held_twice;
    stretches(count, &held, &long, |length, both| {
        assert!(length <= found);
        is_there |= length == found && both == is_held_twice;
    });
    assert!(is_there);
}

/// No soft part is of the rigid kind, and as many as there are kinds are told apart.
#[kani::proof]
fn kinds_are_told_apart() {
    let (one, other): (usize, usize) = (kani::any(), kani::any());
    assert!(kind(one).count_ones() == 1 && kind(one) != 1);
    kani::assume(one < KINDS && other < KINDS && one != other);
    assert!(kind(one) != kind(other));
}

/// A body never touches a soft part that it holds, also when kinds are shared. While they are not, it touches just those that
/// are wanted.
#[kani::proof]
#[kani::unwind(34)]
fn what_is_held_is_not_touched() {
    const SOFTS: usize = KINDS + 3;
    let (held, wanted): ([bool; SOFTS], [bool; SOFTS]) = (kani::any(), kani::any());
    let (count, one) = (crate::any_below(SOFTS + 1), crate::any_below(SOFTS));
    let kinds = kinds_touched(count, |soft| held[soft], |soft| wanted[soft]);
    kani::assume(one < count);
    let is_touched = kinds & kind(one) != 0;
    assert!(kinds & 1 == 0);
    assert!(!held[one] || !is_touched);
    assert!(held[one] || count > KINDS || is_touched == wanted[one]);
}

/// Every side of a box has a cell, and there are never too many.
#[kani::proof]
fn cells_are_few() {
    let (size, cell): ([u32; 3], u32) = (kani::any(), kani::any());
    if let Some([x, y, z]) = cells_of(size, cell) {
        assert!(x >= 1 && y >= 1 && z >= 1);
        assert!(u64::from(x) * u64::from(y) * u64::from(z) <= u64::from(CELLS));
    }
}

/// Lengths grow with each try until they fit, so the search ends: a cell of more than twice the longest side always does.
#[kani::proof]
fn some_cells_always_fit() {
    let (size, cell): ([u32; 3], u32) = (kani::any(), kani::any());
    assert!(longer(cell) > cell || cell == u32::MAX);
    kani::assume(size.iter().all(|long| *long < cell.div_ceil(2)) || cell == u32::MAX);
    assert!(cells_of(size, cell).is_some());
}

/// The points along a side weigh six for each cell together, so what the held ones weigh is never more than all.
#[kani::proof]
#[kani::unwind(98)]
fn a_grid_weighs_as_much_as_its_part() {
    let cells: u32 = kani::any();
    kani::assume(cells >= 1 && cells <= CELLS);
    let mut all = 0;
    for at in 0..=2 * cells {
        all += weighs(at, cells);
    }
    assert!(all == 6 * cells);
}

/// The pieces of a part stand off from it by a tenth to six tenths of a millimetre, whatever its size is said to be.
#[kani::proof]
fn pieces_stand_off_a_little() {
    let long: f64 = kani::any();
    let off = stands_off(long);
    assert!(off >= LEAST_OFF && off <= MOST_OFF);
}

/// What fills its hull is full, and what has no volume, or none that is known, is not.
#[kani::proof]
fn what_is_empty_is_cut() {
    let hull: f64 = kani::any();
    kani::assume(hull > 0.0 && hull.is_finite());
    assert!(is_full(hull, hull));
    assert!(!is_full(0.0, hull) && !is_full(f64::NAN, hull));
}

/// Pieces that are as close as was asked are, and those that are twice as far off, or that nothing is known of, are not.
#[kani::proof]
fn what_is_far_off_is_told() {
    let asked: f64 = kani::any();
    kani::assume(asked >= LEAST_OFF && asked <= MOST_OFF);
    assert!(is_close(asked, asked) && !is_close(2.0 * asked, asked) && !is_close(f64::NAN, asked));
}

/// The solver never gets a damping that adds to a swing, or one that is no number.
#[kani::proof]
fn damping_never_drives() {
    let time = damps_for(kani::any(), kani::any());
    assert!(time >= 0.0 && time.is_finite());
}

/// A solid never gives way later than its yield stress over its stiffness, nor at less than two thirds of that.
#[kani::proof]
fn a_solid_yields_in_time() {
    let poisson: f64 = kani::any();
    kani::assume((0.0..=0.49).contains(&poisson));
    // The share alone, because it is multiplied with the strain once.
    let share = yields_at(1.0, 1.0, poisson);
    assert!((0.666..=1.0).contains(&share));
}
