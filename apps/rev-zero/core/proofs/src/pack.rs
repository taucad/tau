//! The assistant always has a pack that works, never an older one than before, and a pause ends by itself.

use crate::protocol::*;

#[kani::proof]
fn only_a_whole_pack_counts() {
    let (bytes, schema, model, instructions): (u64, i64, bool, bool) = (kani::any(), kani::any(), kani::any(), kani::any());
    if pack_counts(bytes, schema, model, instructions) {
        assert!(schema == PACK_SCHEMA && model && instructions && bytes < PACK_MOST_BYTES);
    }
    assert!(pack_counts(PACK_MOST_BYTES - 1, PACK_SCHEMA, true, true));
}

/// However packs arrive, the version in use only rises, and the same pack is not taken twice.
#[kani::proof]
fn a_pack_never_goes_back() {
    let (in_use, first, second): (i64, i64, i64) = (kani::any(), kani::any(), kani::any());
    let after = |now, new| if pack_replaces(new, now) { new } else { now };
    let last = after(after(in_use, first), second);
    assert!(last >= in_use && last >= first && last >= second);
    assert!(!pack_replaces(in_use, in_use));
}

/// A look follows within the hour, also after the clock was set back.
#[kani::proof]
fn a_look_is_never_put_off_for_long() {
    let since: i64 = kani::any();
    assert!(pack_is_due(None));
    assert!(pack_is_due(Some(since)) == (since < 0 || since >= PACK_EVERY));
}

/// Four beginnings, each more repeats the step.
#[kani::proof]
#[kani::unwind(6)]
fn the_closest_beginning_counts() {
    let fits: [Option<u32>; 4] = kani::any();
    let probe: usize = kani::any();
    kani::assume(probe < 4);
    match longest_fit(&fits) {
        Some(place) => {
            assert!(fits[place].is_some() && fits[place] >= fits[probe]);
            assert!(probe >= place || fits[probe] < fits[place]);
        }
        None => assert!(fits[probe].is_none()),
    }
}

#[kani::proof]
fn a_pause_ends_and_stays_on_staging() {
    let (staging, until, now, later): (bool, i64, i64, i64) = (kani::any(), kani::any(), kani::any(), kani::any());
    kani::assume(later >= now);
    assert!(!pause_holds(false, until, now) && !pause_holds(staging, now, now));
    // Once over, it stays over.
    assert!(pause_holds(staging, until, now) || !pause_holds(staging, until, later));
}
