//! An agent gets what the person wrote once, and the newest of it.

use crate::protocol::*;

/// Nobody gets the same message twice, five are the most, and where one goes on, every newer one does or is there already.
#[kani::proof]
fn the_newest_go_on_and_none_twice() {
    let (place, newer, asked): (usize, usize, i64) = kani::any();
    let (has, has_newer): (bool, bool) = kani::any();
    assert!(!goes_on(place, asked, has) || (!has && place < 5));
    assert!(!goes_on(place, asked, has) || newer >= place || has_newer || goes_on(newer, asked, has_newer));
    // The newest always reaches the one that it is meant for.
    assert!(has || goes_on(0, asked, has));
}
