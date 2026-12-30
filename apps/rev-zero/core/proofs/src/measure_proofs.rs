//! Proofs of `core/src/measure.rs`.

use crate::measure::*;

/// A picture that came within half a refresh of its time missed nothing, and an unknown refresh rate counts nothing.
#[kani::proof]
fn a_picture_in_time_misses_nothing() {
    let (gap, refresh): (u32, u32) = (kani::any(), kani::any());
    kani::assume(u64::from(gap) * 2 < u64::from(refresh) * 3);
    assert!(missed_refreshes(gap, refresh) == 0);
    assert!(missed_refreshes(gap, 0) == 0);
}

/// Pictures and missed refreshes together account for the time that passed, to within half a refresh for each gap.
/// So the share of missed ones is neither flattered nor made worse.
///
/// A gap is `whole * refresh + rest`, so what is left over depends on the rest alone. The prover is not asked to divide.
#[kani::proof]
fn missed_refreshes_account_for_the_time() {
    let (whole, rest, refresh): (u32, u32, u32) = (kani::any(), kani::any(), kani::any());
    // What a division by `refresh` gives.
    kani::assume(rest < refresh && (whole < u32::MAX || rest == 0));
    let (counted, twice) = (nearest(whole, rest, refresh), u64::from(rest) * 2);
    if counted == whole {
        assert!(twice <= u64::from(refresh));
    } else {
        assert!(counted == whole + 1 && twice >= u64::from(refresh));
    }
}

/// The place is in the list, enough values are at or before it, and no earlier place would do.
#[kani::proof]
fn a_percentile_is_the_first_place_that_covers_its_share() {
    let (count, percent): (u16, u8) = (kani::any(), kani::any());
    kani::assume(percent <= 100);
    match percentile_place(count, percent) {
        None => assert!(count == 0),
        Some(place) => {
            let share = u32::from(count) * u32::from(percent);
            assert!(place < count);
            assert!((u32::from(place) + 1) * 100 >= share);
            assert!(place == 0 || u32::from(place) * 100 < share);
        }
    }
}

/// A time that is no number, or no wait at all, is never counted, and a stutter is always one that is.
#[kani::proof]
fn only_a_real_wait_counts() {
    let gap: f64 = kani::any();
    assert!(!is_wait(gap) || (gap.is_finite() && (gap * 1_000_000.0) as u32 <= 60_000_000));
    assert!(!is_wait(gap) || is_stutter(gap) == (gap > 0.05));
    assert!(picture_wait(gap, 0).is_none());
}

/// The newest times are kept: a new one takes the place that was written the longest time ago.
#[kani::proof]
fn the_oldest_time_makes_room() {
    let count: u64 = kani::any();
    let place = time_place(count);
    assert!(place < MOST_TIMES);
    assert!(count >= u64::from(MOST_TIMES) || u64::from(place) == count);
    assert!(count < u64::from(MOST_TIMES) || time_place(count - u64::from(MOST_TIMES)) == place);
}
