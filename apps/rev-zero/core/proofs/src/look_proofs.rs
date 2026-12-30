use crate::look::{CLOSEST, Look, look};

/// Whatever the numbers do, a number that is called settled changed by no more than was asked, and one that did not is
/// never called settled. That includes changes that are no number at all.
#[kani::proof]
fn settled_means_within_what_was_asked() {
    let looks: u32 = kani::any();
    let (change, good): (f64, f64) = (kani::any(), kani::any());
    let is_within = change <= good;
    assert!(matches!(look(looks, change, good), Look::Settled) == is_within);
}

/// Every place is looked at closely so many times at most: a look that asks for another one is one of the first, and
/// the count goes up by one each time. So the search ends.
#[kani::proof]
fn every_search_ends() {
    let looks: u32 = kani::any();
    if let Look::Closer(next) = look(looks, kani::any(), kani::any()) {
        assert!(next == looks + 1);
        assert!(next < CLOSEST);
    }
}
